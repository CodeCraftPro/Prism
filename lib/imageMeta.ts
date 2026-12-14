import fs from 'fs';
import path from 'path';
import exifr from 'exifr';

export const HEADER_READ_BYTES = 65536;
export const PREVIEW_HEAD_BYTES = 256 * 1024;
const PREVIEW_MIN_BYTES = 1024;
const PREVIEW_MAX_BYTES = 24 * 1024 * 1024;

export type ImageQuality = 'Very Poor' | 'Poor' | 'Fair' | 'Good' | 'Excellent';

export const IMAGE_EXTS = new Set([
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'ico', 'cur', 'icns',
  'tif', 'tiff', 'psd', 'raw', 'dng', 'cr2', 'cr3', 'crw', 'nef', 'nefx', 'nrw',
  'arw', 'orf', 'rw2', 'rwl', 'raf', 'pef', 'srw', 'erf', '3fr', 'fff', 'dcr',
  'mrw', 'mos', 'iiq', 'heif', 'heic', 'hif', 'jp2', 'jpx', 'apng', 'svg', 'jxl',
  'tga', 'exr', 'sgi', 'pict', 'pct',
]);

export const VIDEO_EXTS = new Set([
  'mp4', 'avi', 'mov', 'qt', 'wmv', 'mkv', 'webm', 'flv', 'mpg', 'mpeg',
  'mpe', 'mpv', '3gp', '3g2', 'gifv', 'mts', 'm2ts',
]);

export const ALL_EXTS = new Set([...IMAGE_EXTS, ...VIDEO_EXTS]);

const EMBEDDED_PREVIEW_EXTS = new Set([
  'jpg', 'jpeg', 'arw', 'cr2', 'cr3', 'nef', 'nrw', 'dng', 'orf', 'rw2', 'raf', 'pef', 'srw',
]);

export interface FileInfo {
  path: string;
  size: number;
  mtimeMs: number;
  createdMs?: number;
  width?: number;
  height?: number;
  quality?: ImageQuality;
  tags?: string[];
  enriched?: boolean;
  sortCategory?: string;
  aiCategory?: string;
  aiReason?: string;
  isJunk?: boolean;
}

export function extractHeaderDimensions(buf: Buffer): { width: number; height: number } {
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
      return {
        width: 1 + (((b1 & 0x3f) << 8) | b0),
        height: 1 + (((b3 & 0xf) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
      };
    }
  }
  // JPEG SOF markers
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker === 0xd8 || marker === 0xd9) { i += 2; continue; }
      if (marker === 0xda) break; // SOS: image data begins
      if (i + 3 >= buf.length) break;
      const segLen = buf.readUInt16BE(i + 2);
      if (segLen < 2) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (i + 8 < buf.length) {
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        }
      }
      i += 2 + segLen;
    }
  }
  return { width: 0, height: 0 };
}

export function parseExifDateMs(val: unknown): number | null {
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

export function parseFilenameDateMs(filePath: string): number | null {
  const base = path.basename(filePath);
  const m = base.match(/(?:^|[^\d])(19\d{2}|20\d{2})[-_]?([01]\d)[-_]?([0-3]\d)(?:[^\d]|$)/);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const ms = new Date(y, mo - 1, d, 12, 0, 0).getTime();
  return Number.isFinite(ms) && ms <= Date.now() + 86400000 ? ms : null;
}

export function computeQuality(filePath: string, size: number, width: number, height: number): ImageQuality {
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

export async function readFastHeaderMeta(fullPath: string): Promise<{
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

function readU16(buf: Buffer, off: number, le: boolean): number {
  return le ? buf.readUInt16LE(off) : buf.readUInt16BE(off);
}

function readU32(buf: Buffer, off: number, le: boolean): number {
  return le ? buf.readUInt32LE(off) : buf.readUInt32BE(off);
}

/**
 * Reads EXIF Orientation (1..8) from a TIFF header (tag 0x0112 in IFD0).
 */
function readTiffOrientation(tiff: Buffer): number {
  if (tiff.length < 8) return 1;
  const le = tiff[0] === 0x49 && tiff[1] === 0x49;
  const be = tiff[0] === 0x4d && tiff[1] === 0x4d;
  if (!le && !be) return 1;
  if (readU16(tiff, 2, le) !== 42) return 1;
  const ifd0 = readU32(tiff, 4, le);
  if (!ifd0 || ifd0 + 2 > tiff.length) return 1;
  const count = readU16(tiff, ifd0, le);
  if (count > 512 || ifd0 + 2 + count * 12 > tiff.length) return 1;
  for (let i = 0; i < count; i++) {
    const e = ifd0 + 2 + i * 12;
    if (readU16(tiff, e, le) === 0x0112) {
      const val = readU16(tiff, e + 8, le);
      return val >= 1 && val <= 8 ? val : 1;
    }
  }
  return 1;
}

/**
 * Parses TIFF IFD offsets for embedded JPEG previews (IFD1 thumbnail or SubIFD previews).
 */
function findTiffEmbeddedJpegs(tiff: Buffer): Array<{ offset: number; length: number }> {
  if (tiff.length < 8) return [];
  const le = tiff[0] === 0x49 && tiff[1] === 0x49;
  const be = tiff[0] === 0x4d && tiff[1] === 0x4d;
  if (!le && !be) return [];
  if (readU16(tiff, 2, le) !== 42) return [];

  const results: Array<{ offset: number; length: number }> = [];
  const visited = new Set<number>();
  const queue = [readU32(tiff, 4, le)];

  while (queue.length > 0 && visited.size < 16) {
    const ifdOff = queue.shift()!;
    if (!ifdOff || visited.has(ifdOff) || ifdOff + 2 > tiff.length) continue;
    visited.add(ifdOff);

    const count = readU16(tiff, ifdOff, le);
    if (count > 512 || ifdOff + 2 + count * 12 + 4 > tiff.length) continue;

    let jpegOffset = 0;
    let jpegLength = 0;

    for (let idx = 0; idx < count; idx++) {
      const entry = ifdOff + 2 + idx * 12;
      const tag = readU16(tiff, entry, le);
      const type = readU16(tiff, entry + 2, le);
      const valCount = readU32(tiff, entry + 4, le);
      const valOrOff = readU32(tiff, entry + 8, le);

      if (tag === 0x0201 || tag === 0x0111) { // JPEGInterchangeFormat or StripOffsets
        if (valCount === 1) jpegOffset = valOrOff;
      } else if (tag === 0x0202 || tag === 0x0117) { // JPEGInterchangeFormatLength or StripByteCounts
        if (valCount === 1) jpegLength = valOrOff;
      } else if (tag === 0x014a && type === 4) { // SubIFDs
        if (valCount === 1) {
          queue.push(valOrOff);
        } else if (valCount > 1 && valCount <= 8 && valOrOff + valCount * 4 <= tiff.length) {
          for (let s = 0; s < valCount; s++) {
            queue.push(readU32(tiff, valOrOff + s * 4, le));
          }
        }
      }
    }

    if (jpegOffset > 0 && jpegLength >= PREVIEW_MIN_BYTES) {
      results.push({ offset: jpegOffset, length: jpegLength });
    }

    const nextIfd = readU32(tiff, ifdOff + 2 + count * 12, le);
    if (nextIfd > 0) queue.push(nextIfd);
  }

  return results;
}

/**
 * Extracts MPF (Multi-Picture Format) embedded JPEG previews from APP2 "MPF\0" block.
 */
function findMpfEmbeddedJpegs(mpf: Buffer, mpfBaseInFile: number): Array<{ offset: number; length: number }> {
  if (mpf.length < 8) return [];
  const le = mpf[0] === 0x49 && mpf[1] === 0x49;
  const be = mpf[0] === 0x4d && mpf[1] === 0x4d;
  if (!le && !be) return [];
  if (readU16(mpf, 2, le) !== 42) return [];

  const ifdOff = readU32(mpf, 4, le);
  if (!ifdOff || ifdOff + 2 > mpf.length) return [];
  const count = readU16(mpf, ifdOff, le);
  if (count > 128 || ifdOff + 2 + count * 12 > mpf.length) return [];

  let entryCount = 0;
  let entryOffset = 0;
  for (let i = 0; i < count; i++) {
    const e = ifdOff + 2 + i * 12;
    const tag = readU16(mpf, e, le);
    if (tag === 0xb001) {
      entryCount = readU32(mpf, e + 8, le);
    } else if (tag === 0xb002) {
      entryOffset = readU32(mpf, e + 8, le);
    }
  }

  if (entryCount <= 1 || entryCount > 16 || !entryOffset || entryOffset + entryCount * 16 > mpf.length) {
    return [];
  }

  const out: Array<{ offset: number; length: number }> = [];
  // Entry 0 is the primary image; entries 1..N are previews
  for (let i = 1; i < entryCount; i++) {
    const pos = entryOffset + i * 16;
    const size = readU32(mpf, pos + 4, le);
    const relOff = readU32(mpf, pos + 8, le);
    if (size >= PREVIEW_MIN_BYTES && relOff > 0) {
      out.push({ offset: mpfBaseInFile + relOff, length: size });
    }
  }
  return out;
}

function sameAspect(mainW: number, mainH: number, prevW: number, prevH: number): boolean {
  if (mainW <= 0 || mainH <= 0 || prevW <= 0 || prevH <= 0) return false;
  const a = mainW / mainH;
  const b = prevW / prevH;
  return Math.abs(a - b) / a < 0.03;
}

/**
 * Fast embedded JPEG preview extractor (inspired by rustyfiles `embedded_thumb.rs`).
 * Reads only the file head (<= 256 KB) and selects the smallest embedded preview whose
 * long side is >= `minSide` (default 320px) and matches the main image aspect ratio.
 */
export async function extractEmbeddedJpegPreview(
  fullPath: string,
  fileSize: number,
  minSide = 320
): Promise<{ jpeg: Buffer; orientation: number; previewHasOrientation: boolean } | null> {
  const ext = path.extname(fullPath).toLowerCase().replace('.', '');
  if (!EMBEDDED_PREVIEW_EXTS.has(ext) || fileSize < 64 * 1024) return null;

  let fh: fs.promises.FileHandle | null = null;
  try {
    fh = await fs.promises.open(fullPath, 'r');
    const headLen = Math.min(PREVIEW_HEAD_BYTES, fileSize);
    const head = Buffer.allocUnsafe(headLen);
    const { bytesRead } = await fh.read(head, 0, headLen, 0);
    if (bytesRead < 64) return null;
    const slice = head.subarray(0, bytesRead);

    const candidates: Array<{ offset: number; length: number }> = [];
    let mainDims: { width: number; height: number } | null = null;
    let orientation = 1;

    if (slice[0] === 0xff && slice[1] === 0xd8) {
      mainDims = extractHeaderDimensions(slice);
      let i = 2;
      while (i + 4 <= slice.length && slice[i] === 0xff) {
        const marker = slice[i + 1];
        if (marker === 0xda) break;
        if (marker === 0xd8 || marker === 0xd9) { i += 2; continue; }
        const segLen = slice.readUInt16BE(i + 2);
        if (segLen < 2) break;
        const segEnd = Math.min(i + 2 + segLen, slice.length);

        if (marker === 0xe1 && slice.subarray(i + 4, i + 10).toString('ascii') === 'Exif\0\0') {
          const base = i + 10;
          const tiff = slice.subarray(base, segEnd);
          orientation = readTiffOrientation(tiff);
          for (const c of findTiffEmbeddedJpegs(tiff)) {
            candidates.push({ offset: base + c.offset, length: c.length });
          }
        } else if (marker === 0xe2 && slice.subarray(i + 4, i + 8).toString('ascii') === 'MPF\0') {
          const base = i + 8;
          const mpf = slice.subarray(base, segEnd);
          candidates.push(...findMpfEmbeddedJpegs(mpf, base));
        }
        i += 2 + segLen;
      }
    } else {
      // TIFF-based RAW (ARW, CR2, NEF, DNG)
      orientation = readTiffOrientation(slice);
      candidates.push(...findTiffEmbeddedJpegs(slice));
    }

    if (candidates.length === 0) return null;

    let best: { side: number; offset: number; length: number; previewHasOrientation: boolean } | null = null;
    const probeBuf = Buffer.allocUnsafe(16 * 1024);

    for (const c of candidates) {
      if (c.length < PREVIEW_MIN_BYTES || c.length > PREVIEW_MAX_BYTES) continue;
      if (c.offset + c.length > fileSize) continue;

      const probeLen = Math.min(c.length, probeBuf.length);
      const { bytesRead: pRead } = await fh.read(probeBuf, 0, probeLen, c.offset);
      if (pRead < 24 || probeBuf[0] !== 0xff || probeBuf[1] !== 0xd8) continue;

      const probeSlice = probeBuf.subarray(0, pRead);
      const dims = extractHeaderDimensions(probeSlice);
      if (dims.width <= 0 || dims.height <= 0) continue;
      if (mainDims && mainDims.width > 0 && mainDims.height > 0 && !sameAspect(mainDims.width, mainDims.height, dims.width, dims.height)) {
        continue;
      }
      const side = Math.max(dims.width, dims.height);
      if (side >= minSide && (!best || side < best.side)) {
        // Check if preview already embeds its own APP1 Exif block
        const previewHasOrientation = probeSlice.includes(Buffer.from('Exif\0\0', 'ascii'));
        best = { side, offset: c.offset, length: c.length, previewHasOrientation };
      }
    }

    if (!best) return null;
    const out = Buffer.allocUnsafe(best.length);
    const { bytesRead: fullRead } = await fh.read(out, 0, best.length, best.offset);
    if (fullRead !== best.length) return null;
    return { jpeg: out, orientation, previewHasOrientation: best.previewHasOrientation };
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}
