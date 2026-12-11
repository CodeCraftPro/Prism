import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import exifr from 'exifr';
import { logOperationEvent } from '@/lib/opLogger';

const HEADER_READ_BYTES = 65536;
const SCAN_BATCH_SIZE = 250;

export type ImageQuality = 'Very Poor' | 'Poor' | 'Fair' | 'Good' | 'Excellent';

// Expanded list of exhaustive extensions
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'ico', 'cur', 'tif', 'tiff', 'psd', 'raw', 'heif', 'heic', 'jp2', 'jpx', 'apng', 'svg', 'jxl']);
const VIDEO_EXTS = new Set(['mp4', 'avi', 'mov', 'qt', 'wmv', 'mkv', 'webm', 'flv', 'mpg', 'mpeg', 'mpe', 'mpv', '3gp', '3g2', 'gifv', 'mts', 'm2ts']);
const ALL_EXTS = new Set([...IMAGE_EXTS, ...VIDEO_EXTS]);

export interface FileInfo {
  path: string;
  size: number;
  mtimeMs: number;
  createdMs?: number;
  width?: number;
  height?: number;
  quality?: ImageQuality;
  tags?: string[];
}

function extractHeaderDimensions(buf: Buffer): { width: number; height: number } {
  if (buf.length < 24) return { width: 0, height: 0 };
  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf.length >= 24) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // GIF
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf.length >= 10) {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  // BMP
  if (buf[0] === 0x42 && buf[1] === 0x4d && buf.length >= 26) {
    return { width: Math.abs(buf.readInt32LE(18)), height: Math.abs(buf.readInt32LE(22)) };
  }
  // WebP
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP' && buf.length >= 30) {
    const chunk = buf.subarray(12, 16).toString('ascii');
    if (chunk === 'VP8X') {
      const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return { width: w, height: h };
    }
    if (chunk === 'VP8 ' && buf.length >= 30) {
      return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
    if (chunk === 'VP8L' && buf.length >= 25) {
      const b0 = buf[21], b1 = buf[22], b2 = buf[23], b3 = buf[24];
      return { width: 1 + (((b1 & 0x3f) << 8) | b0), height: 1 + (((b3 & 0xf) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) };
    }
  }
  // JPEG SOF markers
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker === 0xd8 || marker === 0xd9) { i += 2; continue; }
      if (i + 3 >= buf.length) break;
      const segLen = buf.readUInt16BE(i + 2);
      if (segLen < 2) break;
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        if (i + 8 < buf.length) {
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        }
      }
      i += 2 + segLen;
    }
  }
  return { width: 0, height: 0 };
}

async function readFastHeaderMeta(fullPath: string): Promise<{
  tags: string[];
  width: number;
  height: number;
  createdMs: number | null;
}> {
  let fh: fs.promises.FileHandle | null = null;
  try {
    fh = await fs.promises.open(fullPath, 'r');
    const buf = Buffer.allocUnsafe(HEADER_READ_BYTES);
    const { bytesRead } = await fh.read(buf, 0, HEADER_READ_BYTES, 0);
    if (bytesRead <= 0) return { tags: [], width: 0, height: 0, createdMs: null };
    const slice = buf.subarray(0, bytesRead);

    const dims = extractHeaderDimensions(slice);
    let width = dims.width;
    let height = dims.height;
    let fileTags: string[] = [];
    let createdMs: number | null = null;

    const tagsObj = await exifr.parse(slice, {
      iptc: true,
      xmp: true,
      exif: true,
      tiff: true,
      translateValues: false,
    }).catch(() => null);

    if (tagsObj) {
      const rawTags = tagsObj.Keywords ?? tagsObj.subject ?? tagsObj.Subject ?? tagsObj.TagsList ?? tagsObj.XPKeywords;
      if (rawTags) {
        if (typeof rawTags === 'string') {
          fileTags = rawTags.split(',').map((s: string) => s.trim()).filter(Boolean);
        } else if (Array.isArray(rawTags)) {
          fileTags = rawTags.map((x: unknown) => String(x).trim()).filter(Boolean);
        }
      }
      if (!width) width = Number(tagsObj.ImageWidth || tagsObj.ExifImageWidth || 0) || 0;
      if (!height) height = Number(tagsObj.ImageHeight || tagsObj.ExifImageHeight || 0) || 0;
      createdMs =
        parseExifDateMs(tagsObj.DateTimeOriginal) ??
        parseExifDateMs(tagsObj.CreateDate) ??
        parseExifDateMs(tagsObj.MediaCreateDate) ??
        parseExifDateMs(tagsObj.DateCreated);
    }

    return { tags: fileTags, width, height, createdMs };
  } catch {
    return { tags: [], width: 0, height: 0, createdMs: null };
  } finally {
    await fh?.close().catch(() => {});
  }
}

function parseExifDateMs(val: unknown): number | null {
  if (!val) return null;
  if (val instanceof Date) {
    const ms = val.getTime();
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  if (typeof val === 'object' && val !== null) {
    const anyVal = val as { toDate?: () => Date; rawValue?: string };
    if (typeof anyVal.toDate === 'function') {
      try {
        const ms = anyVal.toDate().getTime();
        if (Number.isFinite(ms) && ms > 0) return ms;
      } catch {}
    }
    if (typeof anyVal.rawValue === 'string') val = anyVal.rawValue;
  }
  if (typeof val === 'string') {
    const normalized = val.trim().replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3');
    const ms = Date.parse(normalized);
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return null;
}

function parseFilenameDateMs(filePath: string): number | null {
  const base = path.basename(filePath);
  const m = base.match(/(?:^|[^\d])(19\d{2}|20\d{2})[-_]?([01]\d)[-_]?([0-3]\d)(?:[^\d]|$)/);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const ms = new Date(y, mo - 1, d, 12, 0, 0).getTime();
  return Number.isFinite(ms) && ms <= Date.now() + 86400000 ? ms : null;
}

function computeQuality(filePath: string, size: number, width: number, height: number): ImageQuality {
  if (size <= 0) return 'Very Poor';
  const ext = path.extname(filePath).toLowerCase();
  const isModernCodec = ext === '.webp' || ext === '.avif' || ext === '.heic' || ext === '.heif';
  const vpBpp = isModernCodec ? 0.008 : 0.016;
  const pBpp = isModernCodec ? 0.014 : 0.026;
  const fBpp = isModernCodec ? 0.022 : 0.042;

  if (width > 0 && height > 0) {
    const maxDim = Math.max(width, height);
    const mp = (width * height) / 1_000_000;
    const bpp = size / (width * height);
    if (maxDim < 200 || mp < 0.05 || bpp < vpBpp) return 'Very Poor';
    if (maxDim < 480 || mp < 0.20 || bpp < pBpp) return 'Poor';
    let tier: ImageQuality = 'Fair';
    if (maxDim >= 1400 && mp >= 1.50) tier = 'Excellent';
    else if (maxDim >= 768 || mp >= 0.50) tier = 'Good';
    if (bpp < fBpp && tier === 'Excellent') tier = 'Good';
    return tier;
  }
  if (size < 5 * 1024) return 'Very Poor';
  if (size < 20 * 1024) return 'Poor';
  if (size < 60 * 1024) return 'Fair';
  if (size < 250 * 1024) return 'Good';
  return 'Excellent';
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

  let streamClosed = false;
  // Create a Server-Sent Events (SSE) stream
  const stream = new ReadableStream({
    async start(controller) {
      const sendEvent = (type: string, data: any) => {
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
                    let width = 0;
                    let height = 0;
                    let createdMs: number | null = null;
                    if (stats.size > 0) {
                      const meta = await readFastHeaderMeta(fullPath);
                      fileTags = meta.tags;
                      width = meta.width;
                      height = meta.height;
                      createdMs = meta.createdMs;
                    }

                    if (!createdMs) {
                      createdMs = parseFilenameDateMs(fullPath);
                    }
                    if (!createdMs) {
                      const fsBirth = stats.birthtimeMs && stats.birthtimeMs > 0 ? stats.birthtimeMs : stats.mtimeMs;
                      createdMs = Math.min(fsBirth, stats.mtimeMs);
                    }

                    batchFiles.push({
                      path: fullPath,
                      size: stats.size,
                      mtimeMs: stats.mtimeMs,
                      createdMs,
                      ...(width > 0 && height > 0 ? { width, height } : {}),
                      quality: computeQuality(fullPath, stats.size, width, height),
                      tags: fileTags
                    });

                    if (batchFiles.length >= SCAN_BATCH_SIZE) {
                      sendEvent('batch', { files: batchFiles });
                      batchFiles = [];
                    }
                  }
                } catch {}

                processed++;
                const percent = totalFiles > 0 ? Math.floor((processed / totalFiles) * 100) : 100;
                if (percent > lastReportedProgress || (processed - lastSentProcessed) >= SCAN_BATCH_SIZE || processed === totalFiles) {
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
        const durationMs = Date.now() - scanStartedAt;
        logOperationEvent({
          operation: 'scan',
          status: request.signal.aborted ? 'aborted' : 'end',
          total: totalFiles,
          processed,
          durationMs,
        });
        sendEvent('done', { durationMs });
        controller.close();
      } catch (error: any) {
        logOperationEvent({
          operation: 'scan',
          status: 'error',
          durationMs: Date.now() - scanStartedAt,
          details: { error: error.message },
        });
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
