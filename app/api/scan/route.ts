import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { exiftool } from 'exiftool-vendored';

// Expanded list of exhaustive extensions
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'ico', 'cur', 'tif', 'tiff', 'psd', 'raw', 'heif', 'heic', 'jp2', 'jpx', 'apng', 'svg', 'jxl']);
const VIDEO_EXTS = new Set(['mp4', 'avi', 'mov', 'qt', 'wmv', 'mkv', 'webm', 'flv', 'mpg', 'mpeg', 'mpe', 'mpv', '3gp', '3g2', 'gifv', 'mts', 'm2ts']);
const ALL_EXTS = new Set([...IMAGE_EXTS, ...VIDEO_EXTS]);

export interface FileInfo {
  path: string;
  size: number;
  mtimeMs: number;
  tags?: string[];
}

function patternToRegex(pattern: string): RegExp | null {
  if (!pattern) return null;
  let escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  escaped = escaped.replace(/%/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

// Pass 1: Lightning fast recursive count
async function countFiles(
  dir: string,
  extensions: Set<string>,
  nameRegex: RegExp | null
): Promise<number> {
  let count = 0;
  try {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    
    const promises = entries.map(async (entry) => {
      if (entry.name.startsWith('.') && !entry.name.endsWith('.photoslibrary')) return 0;
      
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        return await countFiles(fullPath, extensions, nameRegex);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase().replace('.', '');
        if (extensions.has(ext)) {
          if (!nameRegex || nameRegex.test(entry.name)) {
            return 1;
          }
        }
      }
      return 0;
    });

    const results = await Promise.all(promises);
    count = results.reduce((a, b) => a + b, 0);
  } catch (error) {
    // Silently ignore directories without read permission
  }
  return count;
}

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const folder = searchParams.get('folder');
  
  if (!folder) {
    return NextResponse.json({ error: 'Folder parameter is required' }, { status: 400 });
  }

  const typeFilter = searchParams.get('types') || 'all'; 
  const minSizeBytes = parseInt(searchParams.get('minSize') || '0', 10);
  const maxSizeBytes = parseInt(searchParams.get('maxSize') || '1099511627776', 10); // 1TB default
  const namePattern = searchParams.get('namePattern') || '';
  const customExtsRaw = searchParams.get('extensions') || '';

  const nameRegex = patternToRegex(namePattern);
  
  let exts = ALL_EXTS;
  if (typeFilter === 'images') exts = IMAGE_EXTS;
  else if (typeFilter === 'videos') exts = VIDEO_EXTS;

  if (customExtsRaw) {
    const requestedExts = new Set(customExtsRaw.toLowerCase().split(',').map(e => e.trim()));
    exts = new Set([...exts].filter(x => requestedExts.has(x)));
  }

  const encoder = new TextEncoder();

  // Create a Server-Sent Events (SSE) stream
  const stream = new ReadableStream({
    async start(controller) {
      const sendEvent = (type: string, data: any) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type, ...data })}\n\n`));
      };

      try {
        sendEvent('status', { message: 'Counting files...' });
        
        // Pass 1: Count
        const totalFiles = await countFiles(folder, exts, nameRegex);
        
        sendEvent('status', { message: 'Extracting metadata...', totalFiles });
        sendEvent('progress', { percent: totalFiles === 0 ? 100 : 0, processed: 0, totalFiles });

        let batchFiles: FileInfo[] = [];
        let processed = 0;
        let lastReportedProgress = 0;
        let lastSentProcessed = 0;

        // Pass 2: Stat and Collect with bounded concurrency (prevents EMFILE/heap spikes on 10k+ flat folders)
        const SCAN_CONCURRENCY = 24;
        async function processDirectory(dir: string) {
          if (request.signal.aborted) return;
          try {
            const entries = await fs.promises.readdir(dir, { withFileTypes: true });
            const subdirs: string[] = [];
            const fileEntries: { fullPath: string }[] = [];

            for (const entry of entries) {
              if (entry.name.startsWith('.') && !entry.name.endsWith('.photoslibrary')) continue;
              const fullPath = path.join(dir, entry.name);
              if (entry.isDirectory()) {
                subdirs.push(fullPath);
              } else if (entry.isFile()) {
                const ext = path.extname(entry.name).toLowerCase().replace('.', '');
                if (exts.has(ext) && (!nameRegex || nameRegex.test(entry.name))) {
                  fileEntries.push({ fullPath });
                }
              }
            }

            let cursor = 0;
            const workers = Array.from({ length: Math.min(SCAN_CONCURRENCY, Math.max(1, fileEntries.length)) }, async () => {
              while (cursor < fileEntries.length && !request.signal.aborted) {
                const { fullPath } = fileEntries[cursor++];
                try {
                  const stats = await fs.promises.stat(fullPath);
                  if (stats.size >= minSizeBytes && stats.size <= maxSizeBytes) {
                    let fileTags: string[] = [];
                    if (stats.size > 0) {
                      try {
                        const tagsObj = await exiftool.read(fullPath).catch(() => null);
                        if (tagsObj) {
                          const rawTags = tagsObj.Keywords || tagsObj.Subject || tagsObj.TagsList || tagsObj.XPKeywords;
                          if (rawTags) {
                            if (typeof rawTags === 'string') {
                              fileTags = rawTags.split(',').map(s => s.trim()).filter(Boolean);
                            } else if (Array.isArray(rawTags)) {
                              fileTags = rawTags.map(String);
                            }
                          }
                        }
                      } catch {}
                    }

                    batchFiles.push({
                      path: fullPath,
                      size: stats.size,
                      mtimeMs: stats.mtimeMs,
                      tags: fileTags
                    });

                    if (batchFiles.length >= 25) {
                      sendEvent('batch', { files: batchFiles });
                      batchFiles = [];
                    }
                  }
                } catch {}

                processed++;
                const percent = totalFiles > 0 ? Math.floor((processed / totalFiles) * 100) : 100;
                if (percent > lastReportedProgress || (processed - lastSentProcessed) >= 25 || processed === totalFiles) {
                  lastReportedProgress = Math.max(lastReportedProgress, percent);
                  lastSentProcessed = processed;
                  sendEvent('progress', { percent, processed, totalFiles });
                }
              }
            });

            await Promise.all(workers);

            for (const sub of subdirs) {
              if (request.signal.aborted) break;
              await processDirectory(sub);
            }
          } catch (error) {}
        }

        await processDirectory(folder);

        // Finalize
        if (batchFiles.length > 0) {
          sendEvent('batch', { files: batchFiles });
        }
        sendEvent('done', {});
        controller.close();
      } catch (error: any) {
        sendEvent('error', { message: error.message });
        controller.close();
      }
    }
  });

  return new NextResponse(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive'
    }
  });
}
