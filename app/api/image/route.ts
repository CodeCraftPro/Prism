import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import pathModule from 'path';
import crypto from 'crypto';
import sharp from 'sharp';

const CACHE_DIR = pathModule.join(process.cwd(), '.picasa-cache');

// Ensure cache directory exists
if (!fs.existsSync(CACHE_DIR)) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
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

    // Thumbnail Handling for Images
    if (isThumbnail && isImage) {
      // Create a unique cache key based on path and modified time
      const hash = crypto.createHash('sha256').update(`${path}_${stat.mtimeMs}`).digest('hex');
      const cachePath = pathModule.join(CACHE_DIR, `${hash}.webp`);

      let servePath = cachePath;
      let serveStat = null;

      try {
        serveStat = fs.statSync(cachePath);
      } catch (err) {
        // Cache miss, generate thumbnail
        try {
          await sharp(path)
            .resize({ width: 400, height: 400, fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 80 })
            .toFile(cachePath);
          serveStat = fs.statSync(cachePath);
        } catch (sharpError) {
          console.error(`Failed to generate thumbnail for ${path}:`, sharpError);
          // Fallback to serving original if sharp fails
          servePath = path;
          serveStat = stat;
        }
      }

      const stream = fs.createReadStream(servePath);
      const readable = new ReadableStream({
        start(controller) {
          stream.on('data', (chunk) => controller.enqueue(chunk));
          stream.on('end', () => controller.close());
          stream.on('error', (err) => controller.error(err));
        }
      });

      return new NextResponse(readable, {
        headers: {
          'Content-Type': servePath === cachePath ? 'image/webp' : contentType,
          'Content-Length': serveStat.size.toString(),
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

