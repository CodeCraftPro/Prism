import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import exifr from 'exifr';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  let payload;
  try {
    payload = await request.json();
  } catch (e) {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { paths, destination, template, customTemplate, action, dupAction = 'rename', dupAppend = '_1', dateLogic = 'exif_fallback_ctime', dryRun = false } = payload;

  if (!paths || !Array.isArray(paths) || !destination || !template || !action) {
    return NextResponse.json({ error: 'Missing required parameters' }, { status: 400 });
  }

  const stream = new ReadableStream({
    async start(controller) {
      const send = (data: any) => {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`));
      };

      try {
        let processed = 0;
        let success = 0;
        
        for (const file of paths) {
          if (request.signal.aborted) {
            send({ type: 'error', message: 'Organization stopped by user' });
            break;
          }

          try {
            let dateTaken: Date | null = null;
            let stat = await fs.promises.stat(file);
            
            // Handle Date Logic
            if (dateLogic === 'exif_fallback_ctime') {
              try {
                const exifData = await exifr.parse(file, { tiff: true, exif: true });
                if (exifData && exifData.DateTimeOriginal) {
                  dateTaken = new Date(exifData.DateTimeOriginal);
                }
              } catch (e) {
                // Ignore EXIF errors
              }
            }

            // Fallback to stat if EXIF fails or is bypassed
            if (!dateTaken || isNaN(dateTaken.getTime())) {
              dateTaken = stat.birthtime || stat.mtime;
            }

            const year = dateTaken.getFullYear().toString();
            const monthNames = ["01-Jan", "02-Feb", "03-Mar", "04-Apr", "05-May", "06-Jun", "07-Jul", "08-Aug", "09-Sep", "10-Oct", "11-Nov", "12-Dec"];
            const month = monthNames[dateTaken.getMonth()];
            const day = dateTaken.getDate().toString().padStart(2, '0');
            const mm = (dateTaken.getMonth() + 1).toString().padStart(2, '0');
            const yyyy_mm_dd = `${year}-${mm}-${day}`;
            const basename = path.basename(file);
            const ext = path.extname(file).toLowerCase();
            const isVideo = ['.mp4', '.mov', '.avi', '.mkv', '.webm', '.qt'].includes(ext);
            const mediaType = isVideo ? 'Videos' : 'Photos';
            
            // Build target directory based on template
            let targetDir = destination;
            
            if (template === 'timeline_basic' || template === 'timeline1') {
              targetDir = path.join(destination, year);
            } else if (template === 'timeline_standard' || template === 'timeline2') {
              targetDir = path.join(/*turbopackIgnore: true*/ destination, year, month);
            } else if (template === 'timeline_deep') {
              targetDir = path.join(destination, year, month, yyyy_mm_dd);
            } else if (template === 'media') {
              targetDir = path.join(destination, mediaType, year);
            } else if (template === 'custom' && customTemplate) {
              let customPath = customTemplate
                .replace(/{YYYY}/g, year)
                .replace(/{MM}/g, mm)
                .replace(/{MonthName}/g, month.split('-')[1])
                .replace(/{FileName}/g, path.basename(basename, ext));
                
              targetDir = path.join(destination, customPath);
            }

            let finalDestPath = path.join(targetDir, basename);
            let actionType = action === 'move' ? 'MOVE' : 'COPY';
            let fileSkipped = false;

            // Handle Duplicates
            if (fs.existsSync(finalDestPath) && finalDestPath !== file) {
              if (dupAction === 'skip') {
                fileSkipped = true;
                actionType = 'SKIP';
              } else if (dupAction === 'rename') {
                let counter = 1;
                while (fs.existsSync(finalDestPath)) {
                  const name = path.basename(basename, ext);
                  // Use the custom append string, if counter > 1 then append the counter too
                  const suffix = counter === 1 ? dupAppend : `${dupAppend}_${counter}`;
                  finalDestPath = path.join(targetDir, `${name}${suffix}${ext}`);
                  counter++;
                }
              }
              // If 'overwrite', keep finalDestPath as is.
            }

            if (dryRun) {
              // Send top 500 logs to prevent UI lag, but still process all to give accurate preview
              if (processed < 500) {
                send({ 
                  type: 'dry_run_log', 
                  log: { old: file, new: finalDestPath, action: actionType }
                });
              } else if (processed === 500) {
                send({
                  type: 'dry_run_log',
                  log: { old: '...', new: '...', action: `... and ${paths.length - 500} more files` }
                });
              }
              success += (fileSkipped ? 0 : 1);
            } else {
              if (!fileSkipped) {
                await fs.promises.mkdir(path.dirname(finalDestPath), { recursive: true });
                
                if (action === 'move') {
                  try {
                    await fs.promises.rename(file, finalDestPath);
                  } catch (err: any) {
                    if (err.code === 'EXDEV') {
                      await fs.promises.copyFile(file, finalDestPath);
                      await fs.promises.unlink(file);
                    } else {
                      throw err;
                    }
                  }
                } else {
                  await fs.promises.copyFile(file, finalDestPath);
                }
                success++;
              }
            }
          } catch (err: any) {
            console.error(`Failed to organize ${file}:`, err);
          }

          processed++;
          const percent = Math.floor((processed / paths.length) * 100);
          send({ type: 'progress', percent, processed, total: paths.length });
        }

        send({ type: 'done', success, total: paths.length });
      } catch (err: any) {
        send({ type: 'error', message: err.message });
      } finally {
        controller.close();
      }
    }
  });

  return new NextResponse(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
    }
  });
}
