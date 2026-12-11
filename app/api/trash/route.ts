import { NextRequest, NextResponse } from 'next/server';
import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import trash from 'trash';
import { logOperationEvent } from '@/lib/opLogger';

const execFileAsync = promisify(execFile);
const TRASH_CHUNK_SIZE = 100;
const UNLINK_CHUNK_SIZE = 200;

async function clearImmutableAndReadOnly(filePath: string): Promise<void> {
  try {
    await execFileAsync('chflags', ['-h', 'nouchg', filePath]);
  } catch {
    // chflags may not be supported on some network/virtual filesystems
  }
  try {
    const st = await fs.promises.lstat(filePath);
    await fs.promises.chmod(filePath, st.mode | 0o200);
  } catch {
    // chmod is a no-op on some exFAT/FAT mounts
  }
}

async function tryDeleteSingle(
  filePath: string,
  permanent: boolean
): Promise<{ status: 'trashed' | 'missing' | 'skipped'; unlocked: boolean; size: number; error?: string }> {
  let fileSize = 0;
  try {
    const st = await fs.promises.lstat(filePath);
    fileSize = st.size || 0;
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      return { status: 'missing', unlocked: false, size: 0 };
    }
  }

  const doDelete = async () => {
    if (permanent) {
      await fs.promises.unlink(filePath);
    } else {
      await trash([filePath]);
    }
  };

  try {
    await doDelete();
    return { status: 'trashed', unlocked: false, size: fileSize };
  } catch (firstErr: any) {
    const code = firstErr?.code || '';
    const msg = String(firstErr?.message || '');
    const isPermissionIssue =
      code === 'EPERM' ||
      code === 'EACCES' ||
      msg.includes('EPERM') ||
      msg.includes('operation not permitted') ||
      msg.includes('Permission denied');

    if (isPermissionIssue) {
      await clearImmutableAndReadOnly(filePath);
      try {
        await doDelete();
        return { status: 'trashed', unlocked: true, size: fileSize };
      } catch (retryErr: any) {
        return {
          status: 'skipped',
          unlocked: false,
          size: 0,
          error: retryErr?.message || firstErr?.message || 'Permission denied',
        };
      }
    }

    return {
      status: 'skipped',
      unlocked: false,
      size: 0,
      error: firstErr?.message || 'Failed to delete file',
    };
  }
}

export async function POST(request: NextRequest) {
  let paths: unknown;
  let permanent = false;
  try {
    const body = await request.json();
    paths = body?.paths;
    permanent = Boolean(body?.permanent);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
  }

  if (!Array.isArray(paths) || paths.length === 0) {
    return NextResponse.json({ error: 'Paths must be a non-empty array' }, { status: 400 });
  }

  const validPaths = paths.filter((p): p is string => typeof p === 'string' && p.length > 0);
  if (validPaths.length === 0) {
    return NextResponse.json({ error: 'No valid file paths provided' }, { status: 400 });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const sendEvent = (type: string, data: Record<string, unknown> = {}) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type, ...data })}\n\n`));
        } catch {
          // Stream already closed by client abort
        }
      };

      let processed = 0;
      let trashedCount = 0;
      let unlockedCount = 0;
      let freedBytes = 0;
      const skippedAll: Array<{ path: string; error: string }> = [];
      const startedAt = Date.now();
      const chunkSize = permanent ? UNLINK_CHUNK_SIZE : TRASH_CHUNK_SIZE;
      logOperationEvent({ operation: 'trash', status: 'start', total: validPaths.length, details: { permanent } });

      try {
        sendEvent('status', {
          message: permanent
            ? `Permanently deleting ${validPaths.length} files...`
            : `Moving ${validPaths.length} files to Trash...`,
        });

        for (let i = 0; i < validPaths.length; i += chunkSize) {
          if (request.signal.aborted) break;

          const chunk = validPaths.slice(i, i + chunkSize);
          const chunkTrashed: string[] = [];
          const chunkSkipped: Array<{ path: string; error: string }> = [];
          let chunkFreedBytes = 0;

          if (permanent) {
            const results = await Promise.all(chunk.map((fp) => tryDeleteSingle(fp, true)));
            for (let idx = 0; idx < chunk.length; idx++) {
              const res = results[idx];
              processed += 1;
              if (res.status === 'trashed' || res.status === 'missing') {
                chunkTrashed.push(chunk[idx]);
                trashedCount += 1;
                chunkFreedBytes += res.size;
                if (res.unlocked) unlockedCount += 1;
              } else {
                const entry = { path: chunk[idx], error: res.error || 'Unknown error' };
                chunkSkipped.push(entry);
                skippedAll.push(entry);
              }
            }
          } else {
            const sizes = await Promise.all(
              chunk.map((fp) => fs.promises.lstat(fp).then((s) => s.size || 0).catch(() => 0))
            );
            try {
              await trash(chunk);
              chunkTrashed.push(...chunk);
              trashedCount += chunk.length;
              processed += chunk.length;
              chunkFreedBytes = sizes.reduce((acc, s) => acc + s, 0);
            } catch {
              for (const filePath of chunk) {
                if (request.signal.aborted) break;
                const res = await tryDeleteSingle(filePath, false);
                processed += 1;

                if (res.status === 'trashed' || res.status === 'missing') {
                  chunkTrashed.push(filePath);
                  trashedCount += 1;
                  chunkFreedBytes += res.size;
                  if (res.unlocked) unlockedCount += 1;
                } else {
                  const entry = { path: filePath, error: res.error || 'Unknown error' };
                  chunkSkipped.push(entry);
                  skippedAll.push(entry);
                }
              }
            }
          }

          freedBytes += chunkFreedBytes;

          if (chunkTrashed.length > 0 || chunkSkipped.length > 0) {
            sendEvent('chunk', {
              trashedPaths: chunkTrashed,
              skipped: chunkSkipped,
              freedBytes: chunkFreedBytes,
            });
          }

          sendEvent('progress', {
            current: processed,
            total: validPaths.length,
            trashed: trashedCount,
            unlocked: unlockedCount,
            skipped: skippedAll.length,
            freedBytes,
            path: chunk[chunk.length - 1],
          });
        }

        const durationMs = Date.now() - startedAt;
        logOperationEvent({
          operation: 'trash',
          status: request.signal.aborted ? 'aborted' : 'end',
          total: validPaths.length,
          processed,
          durationMs,
          details: { trashedCount, unlockedCount, skippedCount: skippedAll.length, freedBytes, permanent },
        });
        sendEvent('done', {
          trashedCount,
          unlockedCount,
          skippedCount: skippedAll.length,
          skipped: skippedAll,
          freedBytes,
          permanent,
          durationMs,
        });
      } catch (error: any) {
        logOperationEvent({
          operation: 'trash',
          status: 'error',
          total: validPaths.length,
          processed,
          durationMs: Date.now() - startedAt,
          details: { error: error?.message },
        });
        sendEvent('error', { message: error?.message || 'Unexpected error during trash operation' });
      } finally {
        try {
          controller.close();
        } catch {
          // Ignore double-close
        }
      }
    },
  });

  return new NextResponse(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
