import { NextRequest, NextResponse } from 'next/server';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { logOperationEvent } from '@/lib/opLogger';
import {
  ALL_EXTS,
  IMAGE_EXTS,
  VIDEO_EXTS,
  FileInfo,
  computeQuality,
  parseFilenameDateMs,
} from '@/lib/imageMeta';
import { CachedFileMeta, loadPrefixCache } from '@/lib/scanCache';

export const runtime = 'nodejs';

const SCAN_BATCH_SIZE = 500;
const DIR_CONCURRENCY = 16;
const STAT_CONCURRENCY = 48;
const RUST_BIN_PATH = path.join(
  /*turbopackIgnore: true*/ process.cwd(),
  'native',
  'prism-scanner',
  'target',
  'release',
  'prism-scanner'
);

const SKIP_SCAN_NAMES = new Set([
  '.DS_Store',
  '.Spotlight-V100',
  '.Trashes',
  '.fseventsd',
  '.TemporaryItems',
  '.git',
  '.svn',
  '.hg',
  '.prism-cache',
  'node_modules',
]);

function shouldSkipEntry(name: string): boolean {
  return name.startsWith('._') || name.endsWith('.d.mts') || SKIP_SCAN_NAMES.has(name);
}

function patternToRegex(pattern: string): RegExp | null {
  if (!pattern) return null;
  let escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  escaped = escaped.replace(/%/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

function buildFileInfo(
  fullPath: string,
  size: number,
  mtimeMs: number,
  birthtimeMs: number,
  cachedMap: Map<string, CachedFileMeta>
): { item: FileInfo; cacheHit: boolean } {
  const cached = cachedMap.get(fullPath);
  if (cached && cached.size === size && Math.abs(cached.mtimeMs - mtimeMs) <= 1 && cached.enriched) {
    return {
      cacheHit: true,
      item: {
        path: fullPath,
        size,
        mtimeMs,
        createdMs: cached.createdMs ?? undefined,
        ...(cached.width > 0 && cached.height > 0 ? { width: cached.width, height: cached.height } : {}),
        quality: cached.quality,
        tags: cached.tags,
        enriched: true,
      },
    };
  }

  let createdMs = parseFilenameDateMs(fullPath);
  if (!createdMs) {
    const fsBirth = birthtimeMs > 0 ? birthtimeMs : mtimeMs;
    createdMs = Math.min(fsBirth, mtimeMs);
  }

  return {
    cacheHit: false,
    item: {
      path: fullPath,
      size,
      mtimeMs,
      createdMs,
      quality: computeQuality(fullPath, size, 0, 0),
      tags: cached?.tags || [],
      enriched: false,
    },
  };
}

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const folder = searchParams.get('folder');

  if (!folder) {
    return NextResponse.json({ error: 'Folder parameter is required' }, { status: 400 });
  }

  const typeFilter = searchParams.get('types') || 'all';
  const minSizeBytes = parseInt(searchParams.get('minSize') || '0', 10);
  const maxSizeBytes = parseInt(searchParams.get('maxSize') || '1099511627776', 10);
  const namePattern = searchParams.get('namePattern') || '';
  const customExtsRaw = searchParams.get('extensions') || '';

  const nameRegex = patternToRegex(namePattern);

  let exts = ALL_EXTS;
  if (typeFilter === 'images') exts = IMAGE_EXTS;
  else if (typeFilter === 'videos') exts = VIDEO_EXTS;

  if (customExtsRaw) {
    const requestedExts = new Set(
      customExtsRaw
        .toLowerCase()
        .split(',')
        .map((e) => e.trim())
        .filter(Boolean)
    );
    exts = new Set([...exts].filter((x) => requestedExts.has(x)));
  }

  const encoder = new TextEncoder();
  let streamClosed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const sendEvent = (type: string, data: Record<string, unknown>) => {
        if (streamClosed || request.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type, ...data })}\n\n`));
        } catch {
          streamClosed = true;
        }
      };

      const scanStartedAt = Date.now();
      logOperationEvent({ operation: 'scan', status: 'start', details: { folder } });

      try {
        sendEvent('status', { message: 'Loading scan cache & walking directory...' });
        const cachedMap = loadPrefixCache(folder);

        let batchFiles: FileInfo[] = [];
        let processed = 0;
        let cacheHits = 0;
        let needsEnrich = 0;
        let lastProgressAt = 0;

        const flushBatch = () => {
          if (batchFiles.length === 0) return;
          sendEvent('batch', { files: batchFiles });
          batchFiles = [];
        };

        const pushItem = (item: FileInfo, hit: boolean) => {
          processed += 1;
          if (hit) cacheHits += 1;
          else if (item.size > 0) needsEnrich += 1;

          batchFiles.push(item);
          if (batchFiles.length >= SCAN_BATCH_SIZE) {
            flushBatch();
          }
          const now = Date.now();
          if (now - lastProgressAt >= 120) {
            lastProgressAt = now;
            sendEvent('progress', { processed, discovered: processed, cacheHits, needsEnrich });
          }
        };

        const useRust = fs.existsSync(/*turbopackIgnore: true*/ RUST_BIN_PATH);

        if (useRust) {
          await new Promise<void>((resolve, reject) => {
            const extArg = Array.from(exts).join(',');
            const args = [
              'scan',
              folder,
              '--exts',
              extArg,
              '--min-size',
              String(minSizeBytes),
              '--max-size',
              String(maxSizeBytes),
            ];
            if (namePattern) args.push('--pattern', namePattern);

            const child = spawn(RUST_BIN_PATH, args, { stdio: ['ignore', 'pipe', 'pipe'] });
            const onAbort = () => {
              try { child.kill('SIGKILL'); } catch {}
              resolve();
            };
            request.signal.addEventListener('abort', onAbort, { once: true });

            let buf = '';
            let errText = '';
            child.stdout.on('data', (chunk: Buffer) => {
              buf += chunk.toString('utf8');
              const lines = buf.split('\n');
              buf = lines.pop() || '';
              for (const line of lines) {
                if (!line) continue;
                try {
                  const rec = JSON.parse(line) as { p: string; s: number; m: number; b: number };
                  if (nameRegex && !nameRegex.test(path.basename(rec.p))) continue;
                  const { item, cacheHit } = buildFileInfo(rec.p, rec.s, rec.m, rec.b, cachedMap);
                  pushItem(item, cacheHit);
                } catch {}
              }
            });
            child.stderr.on('data', (chunk: Buffer) => {
              errText += chunk.toString('utf8');
            });
            child.on('error', (err) => {
              request.signal.removeEventListener('abort', onAbort);
              reject(err);
            });
            child.on('close', (code) => {
              request.signal.removeEventListener('abort', onAbort);
              if (buf.trim()) {
                try {
                  const rec = JSON.parse(buf.trim()) as { p: string; s: number; m: number; b: number };
                  if (!nameRegex || nameRegex.test(path.basename(rec.p))) {
                    const { item, cacheHit } = buildFileInfo(rec.p, rec.s, rec.m, rec.b, cachedMap);
                    pushItem(item, cacheHit);
                  }
                } catch {}
              }
              if (code !== 0 && !request.signal.aborted) {
                reject(new Error(errText.trim() || `prism-scanner exited with code ${code}`));
                return;
              }
              resolve();
            });
          });
        } else {
          // Single-pass parallel traversal (no upfront countFiles pass, no file opens)
          const dirQueue: string[] = [folder];
          let activeDirs = 0;

          await new Promise<void>((resolve) => {
            const schedule = () => {
              if (request.signal.aborted || (dirQueue.length === 0 && activeDirs === 0)) {
                if (activeDirs === 0 || request.signal.aborted) resolve();
                return;
              }
              while (activeDirs < DIR_CONCURRENCY && dirQueue.length > 0 && !request.signal.aborted) {
                const dir = dirQueue.shift()!;
                activeDirs += 1;
                processDir(dir)
                  .catch(() => {})
                  .finally(() => {
                    activeDirs -= 1;
                    schedule();
                  });
              }
            };

            const processDir = async (dir: string) => {
              if (request.signal.aborted) return;
              const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => null);
              if (!entries) return;

              const filePaths: string[] = [];
              for (const entry of entries) {
                if (shouldSkipEntry(entry.name)) continue;
                const fullPath = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                  dirQueue.push(fullPath);
                } else if (entry.isFile()) {
                  const ext = path.extname(entry.name).toLowerCase().replace('.', '');
                  if (exts.has(ext) && (!nameRegex || nameRegex.test(entry.name))) {
                    filePaths.push(fullPath);
                  }
                }
              }

              if (filePaths.length === 0) return;

              let cursor = 0;
              const workerCount = Math.min(STAT_CONCURRENCY, filePaths.length);
              await Promise.all(
                Array.from({ length: workerCount }, async () => {
                  while (cursor < filePaths.length && !request.signal.aborted) {
                    const fullPath = filePaths[cursor++];
                    try {
                      const stats = await fs.promises.stat(fullPath);
                      if (stats.size >= minSizeBytes && stats.size <= maxSizeBytes) {
                        const birth = stats.birthtimeMs && stats.birthtimeMs > 0 ? stats.birthtimeMs : stats.mtimeMs;
                        const { item, cacheHit } = buildFileInfo(fullPath, stats.size, stats.mtimeMs, birth, cachedMap);
                        pushItem(item, cacheHit);
                      }
                    } catch {
                      // Skip unreadable/vanished files
                    }
                  }
                })
              );
            };

            schedule();
          });
        }

        flushBatch();
        const durationMs = Date.now() - scanStartedAt;
        logOperationEvent({
          operation: 'scan',
          status: request.signal.aborted ? 'aborted' : 'end',
          total: processed,
          processed,
          durationMs,
          details: { cacheHits, needsEnrich, engine: useRust ? 'rust' : 'node' },
        });
        sendEvent('progress', { processed, discovered: processed, percent: 100, cacheHits, needsEnrich });
        sendEvent('done', {
          durationMs,
          totalFiles: processed,
          cacheHits,
          needsEnrich,
          engine: useRust ? 'rust' : 'node',
        });
        if (!streamClosed) controller.close();
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Scan failed';
        logOperationEvent({
          operation: 'scan',
          status: 'error',
          durationMs: Date.now() - scanStartedAt,
          details: { error: message },
        });
        sendEvent('error', { message });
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
