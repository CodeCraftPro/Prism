import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { copyFileFast, createDestReserver } from '@/lib/fileTransfer';

export const runtime = 'nodejs';

interface CategoryAssignment {
  path: string;
  folderName: string;
}

interface OrganizeCategoriesPayload {
  assignments: CategoryAssignment[];
  destination: string;
  mode?: 'copy' | 'move';
  dryRun?: boolean;
}

const CONCURRENCY = 8;

export async function POST(request: NextRequest) {
  let payload: OrganizeCategoriesPayload;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { assignments, destination, mode = 'copy', dryRun = false } = payload;
  if (!Array.isArray(assignments) || assignments.length === 0 || !destination) {
    return NextResponse.json({ error: 'Missing assignments or destination folder' }, { status: 400 });
  }

  const destRoot = path.resolve(destination);
  const transferMode = mode === 'move' ? 'move' : 'copy';

  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();
      const send = (data: Record<string, unknown>) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
        } catch {
          // Stream already closed
        }
      };

      const mkdirPromises = new Map<string, Promise<void>>();
      const reservers = new Map<string, (basename: string) => Promise<string>>();

      const ensureDir = (dir: string) => {
        let p = mkdirPromises.get(dir);
        if (!p) {
          p = fs.promises.mkdir(dir, { recursive: true }).then(() => undefined);
          mkdirPromises.set(dir, p);
        }
        return p;
      };

      const getReserver = (dir: string) => {
        let r = reservers.get(dir);
        if (!r) {
          r = createDestReserver(dir);
          reservers.set(dir, r);
        }
        return r;
      };

      const total = assignments.length;
      let processed = 0;
      let success = 0;
      let failed = 0;
      const movedPaths: Array<{ from: string; to: string }> = [];
      let cursor = 0;

      const worker = async () => {
        while (true) {
          if (request.signal.aborted) break;
          const idx = cursor++;
          if (idx >= total) break;

          const item = assignments[idx];
          const srcPath = item?.path;
          const rawFolder = (item?.folderName || 'Uncategorized').replace(/^[\\/]+/, '').trim() || 'Uncategorized';
          const targetDir = path.resolve(destRoot, rawFolder);

          // Prevent directory traversal outside destRoot
          if (targetDir !== destRoot && !targetDir.startsWith(destRoot + path.sep)) {
            failed += 1;
            processed += 1;
            send({
              type: 'progress',
              processed,
              total,
              success,
              failed,
              currentFile: path.basename(srcPath || ''),
              error: `Invalid category folder path: ${rawFolder}`,
            });
            continue;
          }

          const basename = path.basename(srcPath);
          const plannedDest = path.join(/*turbopackIgnore: true*/ targetDir, basename);

          if (dryRun) {
            success += 1;
            processed += 1;
            send({
              type: 'dry_run_log',
              action: transferMode.toUpperCase(),
              source: srcPath,
              dest: plannedDest,
              folderName: rawFolder,
            });
            send({
              type: 'progress',
              processed,
              total,
              success,
              failed,
              currentFile: basename,
              destPath: plannedDest,
            });
            continue;
          }

          try {
            await ensureDir(targetDir);

            // If file is already inside the exact destination directory with that name, skip cleanly
            if (path.resolve(/*turbopackIgnore: true*/ srcPath) === path.resolve(/*turbopackIgnore: true*/ plannedDest)) {
              success += 1;
              processed += 1;
              send({
                type: 'progress',
                processed,
                total,
                success,
                failed,
                currentFile: basename,
                destPath: plannedDest,
              });
              continue;
            }

            const reserve = getReserver(targetDir);
            const finalDest = await reserve(basename);

            if (transferMode === 'move') {
              try {
                await fs.promises.rename(srcPath, finalDest);
              } catch (err) {
                if ((err as NodeJS.ErrnoException)?.code === 'EXDEV') {
                  await copyFileFast(srcPath, finalDest);
                  await fs.promises.unlink(srcPath);
                } else {
                  throw err;
                }
              }
              movedPaths.push({ from: srcPath, to: finalDest });
            } else {
              await copyFileFast(srcPath, finalDest);
            }

            success += 1;
            processed += 1;
            send({
              type: 'progress',
              processed,
              total,
              success,
              failed,
              currentFile: basename,
              destPath: finalDest,
            });
          } catch (err) {
            failed += 1;
            processed += 1;
            send({
              type: 'progress',
              processed,
              total,
              success,
              failed,
              currentFile: basename,
              error: err instanceof Error ? err.message : 'Transfer failed',
            });
          }
        }
      };

      try {
        const workers = Array.from({ length: Math.min(CONCURRENCY, total) }, () => worker());
        await Promise.all(workers);

        send({
          type: 'done',
          total,
          success,
          failed,
          dryRun,
          mode: transferMode,
          destination: destRoot,
          movedPaths,
        });
      } catch (err) {
        send({
          type: 'error',
          message: err instanceof Error ? err.message : 'Failed organizing sorted folders',
        });
      } finally {
        controller.close();
      }
    },
  });

  return new NextResponse(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
}
