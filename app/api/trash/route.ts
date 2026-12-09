import { NextRequest, NextResponse } from 'next/server';
import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import trash from 'trash';

const execFileAsync = promisify(execFile);
const TRASH_CHUNK_SIZE = 5;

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

async function tryTrashSingle(
  filePath: string
): Promise<{ status: 'trashed' | 'missing' | 'skipped'; unlocked: boolean; error?: string }> {
  try {
    await fs.promises.lstat(filePath);
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      return { status: 'missing', unlocked: false };
    }
  }

  try {
    await trash([filePath]);
    return { status: 'trashed', unlocked: false };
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
        await trash([filePath]);
        return { status: 'trashed', unlocked: true };
      } catch (retryErr: any) {
        return {
          status: 'skipped',
          unlocked: false,
          error: retryErr?.message || firstErr?.message || 'Permission denied',
        };
      }
    }

    return {
      status: 'skipped',
      unlocked: false,
      error: firstErr?.message || 'Failed to move to trash',
    };
  }
}

export async function POST(request: NextRequest) {
  let paths: unknown;
  try {
    const body = await request.json();
    paths = body?.paths;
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
      const skippedAll: Array<{ path: string; error: string }> = [];

      try {
        sendEvent('status', { message: `Starting deletion of ${validPaths.length} files...` });

        for (let i = 0; i < validPaths.length; i += TRASH_CHUNK_SIZE) {
          if (request.signal.aborted) break;

          const chunk = validPaths.slice(i, i + TRASH_CHUNK_SIZE);
          const chunkTrashed: string[] = [];
          const chunkSkipped: Array<{ path: string; error: string }> = [];

          try {
            await trash(chunk);
            chunkTrashed.push(...chunk);
            trashedCount += chunk.length;
            processed += chunk.length;
          } catch {
            // Fall back to individual handling so locked/immutable files get unlocked or skipped cleanly
            for (const filePath of chunk) {
              if (request.signal.aborted) break;
              const res = await tryTrashSingle(filePath);
              processed += 1;

              if (res.status === 'trashed' || res.status === 'missing') {
                chunkTrashed.push(filePath);
                // If trash(chunk) already removed this file before throwing on another item in the chunk, count it as trashed
                trashedCount += 1;
                if (res.unlocked) unlockedCount += 1;
              } else {
                const entry = { path: filePath, error: res.error || 'Unknown error' };
                chunkSkipped.push(entry);
                skippedAll.push(entry);
              }
            }
          }

          if (chunkTrashed.length > 0 || chunkSkipped.length > 0) {
            sendEvent('chunk', {
              trashedPaths: chunkTrashed,
              skipped: chunkSkipped,
            });
          }

          sendEvent('progress', {
            current: processed,
            total: validPaths.length,
            trashed: trashedCount,
            unlocked: unlockedCount,
            skipped: skippedAll.length,
            path: chunk[chunk.length - 1],
          });
        }

        sendEvent('done', {
          trashedCount,
          unlockedCount,
          skippedCount: skippedAll.length,
          skipped: skippedAll,
        });
      } catch (error: any) {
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
