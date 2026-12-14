import { NextRequest, NextResponse } from 'next/server';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import {
  FileInfo,
  computeQuality,
  parseFilenameDateMs,
  readFastHeaderMeta,
} from '@/lib/imageMeta';
import { CachedFileMeta, getCachedMetaIfFresh, upsertCachedMetaBatch } from '@/lib/scanCache';

export const runtime = 'nodejs';

const ENRICH_CONCURRENCY = 16;
const ENRICH_BATCH_SIZE = 50;
const RUST_BIN_PATH = path.join(
  /*turbopackIgnore: true*/ process.cwd(),
  'native',
  'prism-scanner',
  'target',
  'release',
  'prism-scanner'
);

function runRustMetaBatch(paths: string[], signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(RUST_BIN_PATH, ['meta', '--stdin'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const onAbort = () => {
      try { child.kill('SIGKILL'); } catch {}
      resolve('');
    };
    signal.addEventListener('abort', onAbort, { once: true });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => { stdout += c.toString('utf8'); });
    child.stderr.on('data', (c: Buffer) => { stderr += c.toString('utf8'); });
    child.on('error', (err) => {
      signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (code !== 0 && !signal.aborted) reject(new Error(stderr.trim() || `prism-scanner meta exited ${code}`));
      else resolve(stdout);
    });
    child.stdin.write(JSON.stringify(paths));
    child.stdin.end();
  });
}

export async function POST(request: NextRequest) {
  let paths: string[] = [];
  try {
    const body = await request.json();
    if (!Array.isArray(body?.paths)) {
      return NextResponse.json({ error: 'Invalid payload: paths array required' }, { status: 400 });
    }
    paths = body.paths.filter((p: unknown): p is string => typeof p === 'string' && p.length > 0);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  if (paths.length === 0) {
    return NextResponse.json({ enriched: 0 });
  }

  const encoder = new TextEncoder();
  let streamClosed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const sendEvent = (data: Record<string, unknown>) => {
        if (streamClosed || request.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
        } catch {
          streamClosed = true;
        }
      };

      const startedAt = Date.now();
      let enrichedCount = 0;
      let pendingDb: CachedFileMeta[] = [];
      let pendingUi: FileInfo[] = [];

      const flush = () => {
        if (pendingDb.length > 0) {
          upsertCachedMetaBatch(pendingDb);
          pendingDb = [];
        }
        if (pendingUi.length > 0) {
          sendEvent({ type: 'batch', items: pendingUi });
          pendingUi = [];
        }
      };

      try {
        const useRust = fs.existsSync(/*turbopackIgnore: true*/ RUST_BIN_PATH);
        let rustFastResults: Map<string, { w: number; h: number; c: number | null; t: string[]; complete?: boolean }> | null = null;

        if (useRust) {
          try {
            const uncached: string[] = [];
            for (const p of paths) {
              if (request.signal.aborted) break;
              try {
                const st = await fs.promises.stat(p);
                const cached = getCachedMetaIfFresh(p, st.size, st.mtimeMs);
                if (!cached || !cached.enriched) {
                  uncached.push(p);
                }
              } catch {}
            }

            if (uncached.length > 0 && !request.signal.aborted) {
              const stdout = await runRustMetaBatch(uncached, request.signal);
              rustFastResults = new Map();
              for (const line of stdout.split('\n')) {
                if (!line.trim()) continue;
                try {
                  const rec = JSON.parse(line) as { p: string; w: number; h: number; c: number | null; t: string[]; complete?: boolean };
                  rustFastResults.set(rec.p, rec);
                } catch {}
              }
            }
          } catch {
            rustFastResults = null;
          }
        }

        let cursor = 0;
        const workers = Array.from({ length: Math.min(ENRICH_CONCURRENCY, paths.length) }, async () => {
          while (cursor < paths.length && !request.signal.aborted) {
            const fullPath = paths[cursor++];
            try {
              const stats = await fs.promises.stat(fullPath);
              const cached = getCachedMetaIfFresh(fullPath, stats.size, stats.mtimeMs);
              if (cached && cached.enriched) {
                pendingUi.push({
                  path: fullPath,
                  size: stats.size,
                  mtimeMs: stats.mtimeMs,
                  createdMs: cached.createdMs ?? undefined,
                  ...(cached.width > 0 && cached.height > 0 ? { width: cached.width, height: cached.height } : {}),
                  quality: cached.quality,
                  tags: cached.tags,
                  enriched: true,
                });
                enrichedCount += 1;
                if (pendingUi.length >= ENRICH_BATCH_SIZE) flush();
                continue;
              }

              let width = 0;
              let height = 0;
              let fileTags: string[] = [];
              let createdMs: number | null = null;

              const rustMeta = rustFastResults?.get(fullPath);
              if (rustMeta && rustMeta.complete !== false && rustMeta.w > 0 && rustMeta.h > 0) {
                width = rustMeta.w;
                height = rustMeta.h;
                createdMs = rustMeta.c ?? null;
                fileTags = Array.isArray(rustMeta.t) ? rustMeta.t : [];
              } else if (stats.size > 0) {
                // Fallback to exifr for formats Rust fast header parser doesn't cover (e.g. HEIC/AVIF/TIFF/XMP tags)
                const meta = await readFastHeaderMeta(fullPath);
                width = meta.width || rustMeta?.w || 0;
                height = meta.height || rustMeta?.h || 0;
                createdMs = meta.createdMs ?? rustMeta?.c ?? null;
                fileTags = meta.tags.length > 0 ? meta.tags : (rustMeta?.t || []);
              }

              if (!createdMs) {
                createdMs = parseFilenameDateMs(fullPath);
              }
              if (!createdMs) {
                const fsBirth = stats.birthtimeMs && stats.birthtimeMs > 0 ? stats.birthtimeMs : stats.mtimeMs;
                createdMs = Math.min(fsBirth, stats.mtimeMs);
              }

              const quality = computeQuality(fullPath, stats.size, width, height);

              const dbEntry: CachedFileMeta = {
                path: fullPath,
                size: stats.size,
                mtimeMs: stats.mtimeMs,
                createdMs,
                width,
                height,
                quality,
                tags: fileTags,
                enriched: true,
              };
              pendingDb.push(dbEntry);

              pendingUi.push({
                path: fullPath,
                size: stats.size,
                mtimeMs: stats.mtimeMs,
                createdMs,
                ...(width > 0 && height > 0 ? { width, height } : {}),
                quality,
                tags: fileTags,
                enriched: true,
              });
              enrichedCount += 1;

              if (pendingUi.length >= ENRICH_BATCH_SIZE) {
                flush();
              }
            } catch {
              // Skip unreadable/vanished files
            }
          }
        });

        await Promise.all(workers);
        flush();

        sendEvent({ type: 'done', enrichedCount, durationMs: Date.now() - startedAt });
        if (!streamClosed) controller.close();
      } catch (err: unknown) {
        flush();
        const message = err instanceof Error ? err.message : 'Enrichment failed';
        sendEvent({ type: 'error', message });
        if (!streamClosed) controller.close();
      }
    },
    cancel() {
      streamClosed = true;
    },
  });

  return new NextResponse(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
    },
  });
}
