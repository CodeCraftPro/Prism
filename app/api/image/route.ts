import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as sharpNs from 'sharp';
import { IMAGE_EXTS, VIDEO_EXTS, extractEmbeddedJpegPreview } from '@/lib/imageMeta';

const execFileAsync = promisify(execFile);

interface SharpInstance {
  rotate(angle?: number): SharpInstance;
  flop(): SharpInstance;
  flip(): SharpInstance;
  resize(options: {
    width?: number;
    height?: number;
    fit?: 'inside' | 'cover' | 'contain' | 'fill' | 'outside';
    withoutEnlargement?: boolean;
  }): SharpInstance;
  webp(options?: { quality?: number }): SharpInstance;
  jpeg(options?: { quality?: number; mozjpeg?: boolean }): SharpInstance;
  toBuffer(): Promise<Buffer>;
}

interface SharpFactory {
  (
    input: string | Buffer,
    options?: { limitInputPixels?: boolean; failOn?: 'none' | 'truncated' | 'error' | 'warning' }
  ): SharpInstance;
  cache(options: boolean): void;
  concurrency(n: number): void;
}

const sharp = ((sharpNs as unknown as { default?: unknown }).default ?? sharpNs) as SharpFactory;

// Prevent libvips/sharp from hoarding hundreds of MB in Node.js RAM on 8GB machines
sharp.cache(false);
sharp.concurrency(2);

const MAX_MEM_THUMBS = 300;
const thumbCache = new Map<string, Buffer>();
const DISK_THUMB_DIR = path.join(/*turbopackIgnore: true*/ process.cwd(), '.prism-cache', 'thumbs');
const DISK_CONVERTED_DIR = path.join(/*turbopackIgnore: true*/ process.cwd(), '.prism-cache', 'converted');
const VENV_PYTHON = path.join(/*turbopackIgnore: true*/ process.cwd(), '.venv', 'bin', 'python3');
const inFlightTranscodes = new Map<string, Promise<Buffer>>();

// Bounded concurrency semaphore for external sips/ffmpeg/qlmanage subprocesses so 320+ orb loads don't saturate macOS CoreImage
const MAX_SUBPROCESS_DECODES = 4;
let activeSubprocessDecodes = 0;
const decodeWaiters: Array<() => void> = [];

async function withDecodeSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeSubprocessDecodes >= MAX_SUBPROCESS_DECODES) {
    await new Promise<void>((resolve) => decodeWaiters.push(resolve));
  }
  activeSubprocessDecodes += 1;
  try {
    return await fn();
  } finally {
    activeSubprocessDecodes -= 1;
    const next = decodeWaiters.shift();
    if (next) next();
  }
}

// Formats Chromium <img> renders natively when magic bytes are valid
const BROWSER_NATIVE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'apng', 'svg']);

const MIME_TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', cur: 'image/x-icon', icns: 'image/icns',
  tif: 'image/tiff', tiff: 'image/tiff', svg: 'image/svg+xml', apng: 'image/apng',
  heic: 'image/heic', heif: 'image/heif', hif: 'image/heif', jxl: 'image/jxl', jp2: 'image/jp2', jpx: 'image/jpx',
  psd: 'image/vnd.adobe.photoshop', raw: 'image/x-adobe-dng', dng: 'image/x-adobe-dng',
  cr2: 'image/x-canon-cr2', cr3: 'image/x-canon-cr3', nef: 'image/x-nikon-nef', arw: 'image/x-sony-arw',
  orf: 'image/x-olympus-orf', rw2: 'image/x-panasonic-rw2', raf: 'image/x-fuji-raf', pef: 'image/x-pentax-pef',
  mp4: 'video/mp4', mov: 'video/quicktime', qt: 'video/quicktime', avi: 'video/x-msvideo',
  wmv: 'video/x-ms-wmv', mkv: 'video/x-matroska', webm: 'video/webm', flv: 'video/x-flv',
  mpg: 'video/mpeg', mpeg: 'video/mpeg', mpe: 'video/mpeg', mpv: 'video/mpeg',
  '3gp': 'video/3gpp', '3g2': 'video/3gpp2', mts: 'video/mp2t', m2ts: 'video/mp2t', gifv: 'video/mp4',
};

function putThumbCache(key: string, buf: Buffer) {
  if (thumbCache.size >= MAX_MEM_THUMBS) {
    const oldest = thumbCache.keys().next().value;
    if (oldest) thumbCache.delete(oldest);
  }
  thumbCache.set(key, buf);
}

function diskThumbPath(key: string): string {
  return path.join(/*turbopackIgnore: true*/ DISK_THUMB_DIR, key.slice(0, 2), `${key}.webp`);
}

function diskFailPath(key: string): string {
  return `${diskThumbPath(key)}.fail`;
}

async function isLikelyPlainTextFile(filePath: string): Promise<boolean> {
  try {
    const fh = await fs.promises.open(filePath, 'r');
    try {
      const buf = Buffer.alloc(512);
      const { bytesRead } = await fh.read(buf, 0, 512, 0);
      if (bytesRead === 0) return true;
      for (let i = 0; i < bytesRead; i += 1) {
        const b = buf[i];
        if (b !== 9 && b !== 10 && b !== 13 && (b < 32 || b > 126)) {
          return false;
        }
      }
      return true;
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}

function diskConvertedPath(key: string): string {
  return path.join(/*turbopackIgnore: true*/ DISK_CONVERTED_DIR, key.slice(0, 2), `${key}.jpg`);
}

function applyExifOrientation(pipeline: SharpInstance, orientation: number): SharpInstance {
  switch (orientation) {
    case 2: return pipeline.flop();
    case 3: return pipeline.rotate(180);
    case 4: return pipeline.flip();
    case 5: return pipeline.rotate(90).flop();
    case 6: return pipeline.rotate(90);
    case 7: return pipeline.rotate(270).flop();
    case 8: return pipeline.rotate(270);
    default: return pipeline;
  }
}

type MagicKind = 'jpeg' | 'png' | 'gif' | 'webp' | 'avif' | 'heic' | 'svg' | 'non_native' | 'unknown';

async function detectMagicKind(filePath: string): Promise<MagicKind> {
  let fh: fs.promises.FileHandle | null = null;
  try {
    fh = await fs.promises.open(filePath, 'r');
    const buf = Buffer.allocUnsafe(64);
    const { bytesRead } = await fh.read(buf, 0, 64, 0);
    if (bytesRead < 4) return 'unknown';
    const b = buf.subarray(0, bytesRead);

    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'gif';
    if (bytesRead >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP') {
      return 'webp';
    }
    if (bytesRead >= 12 && b.subarray(4, 8).toString('ascii') === 'ftyp') {
      const brand = b.subarray(8, 12).toString('ascii').toLowerCase();
      if (brand === 'avif' || brand === 'avis') return 'avif';
      if (brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'hevx' || brand === 'mif1' || brand === 'msf1') {
        return 'heic';
      }
      return 'non_native';
    }
    // TIFF / RAW / BMP / PSD / JXL / EXR
    if (
      (b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00) ||
      (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 && b[3] === 0x2a) ||
      (b[0] === 0x42 && b[1] === 0x4d) ||
      (b[0] === 0x38 && b[1] === 0x42 && b[2] === 0x50 && b[3] === 0x53) ||
      (b[0] === 0xff && b[1] === 0x0a) ||
      (b[0] === 0x76 && b[1] === 0x2f && b[2] === 0x31 && b[3] === 0x01)
    ) {
      return 'non_native';
    }
    const textHead = b.toString('utf8').replace(/^\uFEFF/, '').trimStart().toLowerCase();
    if (textHead.startsWith('<svg') || textHead.startsWith('<?xml')) return 'svg';
    return 'unknown';
  } catch {
    return 'unknown';
  } finally {
    await fh?.close().catch(() => {});
  }
}

async function decodeViaSips(filePath: string, tmpStem: string, maxDim?: number): Promise<Buffer | null> {
  if (!fs.existsSync('/usr/bin/sips')) return null;
  return withDecodeSlot(async () => {
    const outPath = `${tmpStem}_sips.jpg`;
    try {
      const args = ['-s', 'format', 'jpeg', '-s', 'formatOptions', maxDim ? '88' : '92'];
      if (maxDim && maxDim > 0) args.push('-Z', String(maxDim));
      args.push(filePath, '--out', outPath);
      await execFileAsync('/usr/bin/sips', args, { timeout: 25000 });
      const buf = await fs.promises.readFile(outPath);
      return buf.length > 0 ? buf : null;
    } catch {
      return null;
    } finally {
      void fs.promises.unlink(outPath).catch(() => {});
    }
  });
}

async function decodeViaFfmpeg(filePath: string, tmpStem: string, maxDim?: number, seekSeconds = 0): Promise<Buffer | null> {
  const ffmpegBin = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';
  return withDecodeSlot(async () => {
    const outPath = `${tmpStem}_ff.png`;
    try {
      const args = ['-y', '-v', 'error'];
      if (seekSeconds > 0) {
        args.push('-ss', String(seekSeconds));
      }
      args.push('-i', filePath, '-frames:v', '1');
      if (maxDim && maxDim > 0) {
        args.push('-vf', `scale='min(${maxDim},iw)':'min(${maxDim},ih)':force_original_aspect_ratio=decrease`);
      }
      args.push('-f', 'image2', '-vcodec', 'png', outPath);
      await execFileAsync(ffmpegBin, args, { timeout: 25000 });
      const buf = await fs.promises.readFile(outPath);
      return buf.length > 0 ? buf : null;
    } catch {
      return null;
    } finally {
      void fs.promises.unlink(outPath).catch(() => {});
    }
  });
}

async function decodeViaQuickLook(filePath: string, tmpStem: string, maxDim?: number): Promise<Buffer | null> {
  if (!fs.existsSync('/usr/bin/qlmanage')) return null;
  return withDecodeSlot(async () => {
    const outDir = `${tmpStem}_ql`;
    try {
      await fs.promises.mkdir(outDir, { recursive: true });
      const size = String(maxDim && maxDim > 0 ? maxDim : 2048);
      await execFileAsync('/usr/bin/qlmanage', ['-t', '-s', size, '-o', outDir, filePath], { timeout: 20000 });
      const entries = await fs.promises.readdir(outDir);
      const pngName = entries.find((e) => e.toLowerCase().endsWith('.png'));
      if (!pngName) return null;
      const buf = await fs.promises.readFile(path.join(outDir, pngName));
      return buf.length > 0 ? buf : null;
    } catch {
      return null;
    } finally {
      void fs.promises.rm(outDir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

async function decodeViaPythonPil(filePath: string, tmpStem: string, maxDim?: number): Promise<Buffer | null> {
  const pyBin = fs.existsSync(VENV_PYTHON) ? VENV_PYTHON : 'python3';
  const script = `
import sys
from PIL import Image, ImageOps
try:
    import pillow_heif
    pillow_heif.register_heif_opener()
except Exception:
    pass
src, dst, max_dim = sys.argv[1], sys.argv[2], int(sys.argv[3])
with Image.open(src) as im:
    rgb = ImageOps.exif_transpose(im).convert("RGB")
    if max_dim > 0:
        rgb.thumbnail((max_dim, max_dim))
    rgb.save(dst, format="JPEG", quality=92)
`;
  return withDecodeSlot(async () => {
    const outPath = `${tmpStem}_pil.jpg`;
    try {
      await execFileAsync(pyBin, ['-c', script, filePath, outPath, String(maxDim ?? 0)], { timeout: 20000 });
      const buf = await fs.promises.readFile(outPath);
      return buf.length > 0 ? buf : null;
    } catch {
      return null;
    } finally {
      void fs.promises.unlink(outPath).catch(() => {});
    }
  });
}

async function transcodeToJpegUniversal(filePath: string, cacheKey: string): Promise<Buffer | null> {
  const flightKey = `full_${cacheKey}`;
  const existing = inFlightTranscodes.get(flightKey);
  if (existing) return existing;

  const task = (async () => {
    const cachedPath = diskConvertedPath(cacheKey);
    try {
      return await fs.promises.readFile(/*turbopackIgnore: true*/ cachedPath);
    } catch {
      // Cache miss
    }

    const tmpStem = path.join(os.tmpdir(), `prism_conv_${cacheKey}_${Date.now()}`);
    let outBuf: Buffer | null = null;

    // 1) sharp
    try {
      outBuf = await sharp(filePath, { limitInputPixels: false, failOn: 'none' })
        .rotate()
        .jpeg({ quality: 92, mozjpeg: true })
        .toBuffer();
    } catch {
      outBuf = null;
    }

    // 2) sips (macOS ImageIO: HEIC, RAW, PSD, TIFF, BMP, EXR, JP2)
    if (!outBuf) {
      outBuf = await decodeViaSips(filePath, tmpStem);
    }

    // 3) ffmpeg -> sharp JPEG
    if (!outBuf) {
      const ffBuf = await decodeViaFfmpeg(filePath, tmpStem);
      if (ffBuf) {
        try {
          outBuf = await sharp(ffBuf, { limitInputPixels: false, failOn: 'none' })
            .jpeg({ quality: 92 })
            .toBuffer();
        } catch {
          outBuf = null;
        }
      }
    }

    // 4) Apple QuickLook -> sharp JPEG
    if (!outBuf) {
      const qlBuf = await decodeViaQuickLook(filePath, tmpStem);
      if (qlBuf) {
        try {
          outBuf = await sharp(qlBuf, { limitInputPixels: false, failOn: 'none' })
            .jpeg({ quality: 92 })
            .toBuffer();
        } catch {
          outBuf = null;
        }
      }
    }

    // 5) Python PIL + pillow_heif fallback
    if (!outBuf) {
      outBuf = await decodeViaPythonPil(filePath, tmpStem);
    }

    if (outBuf && outBuf.length > 0) {
      void fs.promises
        .mkdir(path.dirname(cachedPath), { recursive: true })
        .then(() => fs.promises.writeFile(cachedPath, outBuf as Buffer))
        .catch(() => {});
      return outBuf;
    }
    throw new Error(`All decoders failed for ${filePath}`);
  })().finally(() => {
    inFlightTranscodes.delete(flightKey);
  });

  inFlightTranscodes.set(flightKey, task);
  return task.catch(() => null);
}

export async function GET(request: NextRequest) {
  const filePath = request.nextUrl.searchParams.get('path');
  const isThumbnail = request.nextUrl.searchParams.get('thumbnail') === 'true';
  const isHd = request.nextUrl.searchParams.get('hd') === 'true';

  if (!filePath) {
    return new NextResponse('Path is required', { status: 400 });
  }

  try {
    const stat = await fs.promises.stat(filePath);
    const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const isImage = Boolean(ext && IMAGE_EXTS.has(ext));
    const isVideo = Boolean(ext && VIDEO_EXTS.has(ext));

    // Thumbnail / HD Preview Handling for BOTH Photos and Videos (RAM LRU -> Disk cache -> Universal Decoder -> WebP)
    if ((isThumbnail || isHd) && (isImage || isVideo)) {
      const targetDim = isHd ? 1080 : 360;
      const targetQual = isHd ? 90 : 78;
      const cacheKey = crypto
        .createHash('sha256')
        .update(`${filePath}_${stat.size}_${stat.mtimeMs}${isHd ? '_hd' : ''}`)
        .digest('hex');

      let thumbBuf = thumbCache.get(cacheKey);
      if (thumbBuf) {
        thumbCache.delete(cacheKey);
        thumbCache.set(cacheKey, thumbBuf);
      } else {
        try {
          thumbBuf = await fs.promises.readFile(/*turbopackIgnore: true*/ diskThumbPath(cacheKey));
          putThumbCache(cacheKey, thumbBuf);
        } catch {
          if (fs.existsSync(/*turbopackIgnore: true*/ diskFailPath(cacheKey))) {
            return new NextResponse('Unsupported or corrupt media', { status: 415 });
          }
        }
      }

      if (!thumbBuf) {
        const flightKey = `thumb_${cacheKey}`;
        let pending = inFlightTranscodes.get(flightKey);
        if (!pending) {
          pending = (async () => {
            const encodeWebp = (input: string | Buffer, orientation = 0, previewHasOrient = false) => {
              let p = sharp(input, { limitInputPixels: false, failOn: 'none' });
              if (previewHasOrient || orientation === 0) {
                p = p.rotate();
              } else if (orientation > 1) {
                p = applyExifOrientation(p, orientation);
              }
              return p
                .resize({ width: targetDim, height: targetDim, fit: 'inside', withoutEnlargement: true })
                .webp({ quality: targetQual })
                .toBuffer();
            };

            let generatedBuf: Buffer | null = null;
            const tmpStem = path.join(os.tmpdir(), `prism_th_${cacheKey}_${Date.now()}`);

            if (isVideo) {
              // Video thumbnail: fast keyframe via ffmpeg (0.5s, fallback 0s), then QuickLook
              let frameBuf = await decodeViaFfmpeg(filePath, tmpStem, targetDim, 0.5);
              if (!frameBuf) {
                frameBuf = await decodeViaFfmpeg(filePath, tmpStem, targetDim, 0);
              }
              if (!frameBuf) {
                frameBuf = await decodeViaQuickLook(filePath, tmpStem, targetDim);
              }
              if (frameBuf) {
                try {
                  generatedBuf = await encodeWebp(frameBuf);
                } catch {
                  generatedBuf = null;
                }
              }
            } else {
              // Tier 0: Fast embedded EXIF/MPF JPEG preview (JPEGs & Camera RAW)
              const preview = await extractEmbeddedJpegPreview(filePath, stat.size, isHd ? 720 : 320);
              if (preview) {
                try {
                  generatedBuf = await encodeWebp(preview.jpeg, preview.orientation, preview.previewHasOrientation);
                } catch {
                  generatedBuf = null;
                }
              }

              // Tier 1: Direct sharp decode
              if (!generatedBuf) {
                try {
                  generatedBuf = await encodeWebp(filePath);
                } catch {
                  generatedBuf = null;
                }
              }

              // Tier 2: macOS /usr/bin/sips (HEIC, RAW, PSD, TIFF, BMP, EXR, JP2)
              if (!generatedBuf) {
                const sipsBuf = await decodeViaSips(filePath, tmpStem, targetDim);
                if (sipsBuf) {
                  try {
                    generatedBuf = await encodeWebp(sipsBuf);
                  } catch {
                    generatedBuf = null;
                  }
                }
              }

              // Tier 3: ffmpeg (JXL, unusual bit depths, legacy codecs)
              if (!generatedBuf) {
                const ffBuf = await decodeViaFfmpeg(filePath, tmpStem, targetDim);
                if (ffBuf) {
                  try {
                    generatedBuf = await encodeWebp(ffBuf);
                  } catch {
                    generatedBuf = null;
                  }
                }
              }

              // Tier 4: Apple QuickLook (qlmanage)
              if (!generatedBuf) {
                const qlBuf = await decodeViaQuickLook(filePath, tmpStem, targetDim);
                if (qlBuf) {
                  try {
                    generatedBuf = await encodeWebp(qlBuf);
                  } catch {
                    generatedBuf = null;
                  }
                }
              }

              // Tier 5: Python PIL + pillow_heif fallback
              if (!generatedBuf) {
                const pilBuf = await decodeViaPythonPil(filePath, tmpStem, targetDim);
                if (pilBuf) {
                  try {
                    generatedBuf = await encodeWebp(pilBuf);
                  } catch {
                    generatedBuf = null;
                  }
                }
              }
            }

            if (await isLikelyPlainTextFile(filePath)) {
              const failP = diskFailPath(cacheKey);
              void fs.promises
                .mkdir(path.dirname(failP), { recursive: true })
                .then(() => fs.promises.writeFile(failP, 'text'))
                .catch(() => {});
              throw new Error(`Skipped plain-text file: ${filePath}`);
            }

            if (!generatedBuf) {
              const failP = diskFailPath(cacheKey);
              void fs.promises
                .mkdir(path.dirname(failP), { recursive: true })
                .then(() => fs.promises.writeFile(failP, '1'))
                .catch(() => {});
              throw new Error(`All thumbnail decoders failed for ${filePath}`);
            }

            putThumbCache(cacheKey, generatedBuf);
            const diskPath = diskThumbPath(cacheKey);
            void fs.promises
              .mkdir(path.dirname(diskPath), { recursive: true })
              .then(() => fs.promises.writeFile(diskPath, generatedBuf as Buffer))
              .catch(() => {});
            return generatedBuf;
          })().finally(() => {
            inFlightTranscodes.delete(flightKey);
          });
          inFlightTranscodes.set(flightKey, pending);
        }

        try {
          thumbBuf = await pending;
        } catch (err) {
          console.error(`Failed to generate thumbnail for ${filePath}:`, err);
        }
      }

      if (thumbBuf) {
        return new NextResponse(new Uint8Array(thumbBuf), {
          headers: {
            'Content-Type': 'image/webp',
            'Content-Length': thumbBuf.length.toString(),
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        });
      }

      // If all thumbnail decoders failed (e.g. corrupt payload / 0-byte file), return 422 instead of streaming raw non-image binary
      return new NextResponse('Unable to decode media thumbnail', { status: 422 });
    }

    // Full-view image handling:
    // Any non-browser-native format (HEIC/HEIF/RAW/CR2/NEF/ARW/DNG/PSD/TIFF/BMP/JXL/JP2/TGA/EXR)
    // OR misnamed file (e.g. a .jpg whose magic header is actually HEIC/TIFF/BMP/PSD)
    // is universally transcoded + cached as browser-native JPEG.
    if (isImage && ext !== 'svg') {
      const magic = await detectMagicKind(filePath);
      const extClaimsNative = BROWSER_NATIVE_EXTS.has(ext);
      const magicIsNative =
        magic === 'jpeg' ||
        magic === 'png' ||
        magic === 'gif' ||
        magic === 'webp' ||
        magic === 'avif' ||
        magic === 'unknown';

      if (!extClaimsNative || !magicIsNative) {
        const convKey = crypto
          .createHash('sha256')
          .update(`${filePath}_${stat.size}_${stat.mtimeMs}`)
          .digest('hex');
        const jpegBuf = await transcodeToJpegUniversal(filePath, convKey);
        if (jpegBuf) {
          return new NextResponse(new Uint8Array(jpegBuf), {
            headers: {
              'Content-Type': 'image/jpeg',
              'Content-Length': jpegBuf.length.toString(),
              'Cache-Control': 'public, max-age=31536000, immutable',
            },
          });
        }
      }
    }

    // Support Range requests (Crucial for video thumbnails and streaming)
    const range = request.headers.get('range');
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;

      if (start >= stat.size || end >= stat.size) {
        return new NextResponse(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${stat.size}` },
        });
      }

      const chunksize = end - start + 1;
      const stream = fs.createReadStream(filePath, { start, end });
      const readable = new ReadableStream({
        start(controller) {
          stream.on('data', (chunk) => controller.enqueue(chunk));
          stream.on('end', () => controller.close());
          stream.on('error', (err) => controller.error(err));
        },
      });

      return new NextResponse(readable, {
        status: 206,
        headers: {
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunksize.toString(),
          'Content-Type': contentType,
        },
      });
    }

    // Full file stream (browser-native images & videos)
    const stream = fs.createReadStream(filePath);
    const readable = new ReadableStream({
      start(controller) {
        stream.on('data', (chunk) => controller.enqueue(chunk));
        stream.on('end', () => controller.close());
        stream.on('error', (err) => controller.error(err));
      },
    });

    return new NextResponse(readable, {
      headers: {
        'Content-Type': contentType,
        'Content-Length': stat.size.toString(),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to load media';
    return new NextResponse(message, { status: 500 });
  }
}
