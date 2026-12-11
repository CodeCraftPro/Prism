import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import crypto from 'crypto';
import sharp from 'sharp';

// Prevent libvips/sharp from hoarding hundreds of MB in Node.js RAM on 8GB machines
sharp.cache(false);
sharp.concurrency(2);

const MAX_MEM_THUMBS = 150;
const thumbCache = new Map<string, Buffer>();

function putThumbCache(key: string, buf: Buffer) {
  if (thumbCache.size >= MAX_MEM_THUMBS) {
    const oldest = thumbCache.keys().next().value;
    if (oldest) thumbCache.delete(oldest);
  }
  thumbCache.set(key, buf);
}

export async function GET(request: NextRequest) {
  const path = request.nextUrl.searchParams.get('path');
  const isThumbnail = request.nextUrl.searchParams.get('thumbnail') === 'true';
  
  if (!path) {
    return new NextResponse('Path is required', { status: 400 });
  }
  
  try {
    const stat = fs.statSync(path);
    let contentType = 'application/octet-stream';
    const ext = path.split('.').pop()?.toLowerCase();
    
    const imageTypes = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'tiff', 'tif', 'heic', 'heif']);
    const isImage = ext && imageTypes.has(ext);
    
    const types: Record<string, string> = {
      // Images
      jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
      avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', cur: 'image/x-icon',
      tif: 'image/tiff', tiff: 'image/tiff', svg: 'image/svg+xml', apng: 'image/apng',
      heic: 'image/heic', heif: 'image/heif', jxl: 'image/jxl', jp2: 'image/jp2', jpx: 'image/jpx',
      psd: 'image/vnd.adobe.photoshop', raw: 'image/x-adobe-dng',
      // Videos
      mp4: 'video/mp4', mov: 'video/quicktime', qt: 'video/quicktime', avi: 'video/x-msvideo',
      wmv: 'video/x-ms-wmv', mkv: 'video/x-matroska', webm: 'video/webm', flv: 'video/x-flv',
      mpg: 'video/mpeg', mpeg: 'video/mpeg', mpe: 'video/mpeg', mpv: 'video/mpeg',
      '3gp': 'video/3gpp', '3g2': 'video/3gpp2', mts: 'video/mp2t', m2ts: 'video/mp2t', gifv: 'video/mp4'
    };
    
    if (ext && types[ext]) {
      contentType = types[ext];
    }

    // Thumbnail Handling for Images (in-memory LRU + browser HTTP cache, zero disk clutter)
    if (isThumbnail && isImage) {
      const cacheKey = crypto.createHash('sha256').update(`${path}_${stat.mtimeMs}`).digest('hex');
      let thumbBuf = thumbCache.get(cacheKey);

      if (!thumbBuf) {
        try {
          thumbBuf = await sharp(path, { limitInputPixels: false })
            .rotate()
            .resize({ width: 360, height: 360, fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 78 })
            .toBuffer();
          putThumbCache(cacheKey, thumbBuf);
        } catch (sharpError) {
          console.error(`Failed to generate thumbnail for ${path}:`, sharpError);
          const stream = fs.createReadStream(path);
          let closed = false;
          const readable = new ReadableStream({
            start(controller) {
              stream.on('data', (chunk) => {
                if (closed) return;
                try { controller.enqueue(chunk); } catch { closed = true; stream.destroy(); }
              });
              stream.on('end', () => {
                if (closed) return;
                closed = true;
                try { controller.close(); } catch {}
              });
              stream.on('error', (err) => {
                if (closed) return;
                closed = true;
                try { controller.error(err); } catch {}
              });
            },
            cancel() {
              closed = true;
              stream.destroy();
            }
          });
          return new NextResponse(readable, {
            headers: {
              'Content-Type': contentType,
              'Content-Length': stat.size.toString(),
              'Cache-Control': 'public, max-age=86400, immutable',
            },
          });
        }
      } else {
        // Refresh LRU order
        thumbCache.delete(cacheKey);
        thumbCache.set(cacheKey, thumbBuf);
      }

      return new NextResponse(new Uint8Array(thumbBuf), {
        headers: {
          'Content-Type': 'image/webp',
          'Content-Length': thumbBuf.length.toString(),
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      });
    }

    // Support Range requests (Crucial for video thumbnails and streaming)
    const range = request.headers.get('range');
    
    if (range) {
      const parts = range.replace(/bytes=/, "").split("-");
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
      
      if (start >= stat.size || end >= stat.size) {
        return new NextResponse(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${stat.size}` }
        });
      }

      const chunksize = (end - start) + 1;
      const stream = fs.createReadStream(path, { start, end });
      
      const readable = new ReadableStream({
        start(controller) {
          stream.on('data', (chunk) => controller.enqueue(chunk));
          stream.on('end', () => controller.close());
          stream.on('error', (err) => controller.error(err));
        }
      });

      return new NextResponse(readable, {
        status: 206, // Partial Content
        headers: {
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunksize.toString(),
          'Content-Type': contentType,
        },
      });
    }

    // Full file stream (for images)
    const stream = fs.createReadStream(path);
    const readable = new ReadableStream({
      start(controller) {
        stream.on('data', (chunk) => controller.enqueue(chunk));
        stream.on('end', () => controller.close());
        stream.on('error', (err) => controller.error(err));
      }
    });

    return new NextResponse(readable, {
      headers: {
        'Content-Type': contentType,
        'Content-Length': stat.size.toString(),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    });
  } catch (error: any) {
    return new NextResponse(error.message, { status: 500 });
  }
}

