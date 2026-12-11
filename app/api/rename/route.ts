import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import exifr from 'exifr';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const { paths, baseName, addDate, capitalize } = await request.json();
    if (!paths || !Array.isArray(paths) || !baseName) {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }

    const renamed = [];
    const errors = [];

    // Format the base name
    let formattedBase = baseName;
    if (capitalize) {
      formattedBase = baseName
        .replace(/[^a-zA-Z0-9\s]/g, ' ') // replace special chars with space
        .split(/\s+/)
        .filter(Boolean)
        .map((word: string) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
        .join('');
    } else {
      formattedBase = baseName.replace(/[^a-zA-Z0-9\s_-]/g, '');
    }

    for (let i = 0; i < paths.length; i++) {
      const file = paths[i];
      try {
        const dir = path.dirname(file);
        const ext = path.extname(file);
        
        let datePrefix = '';
        if (addDate) {
          let dateTaken: Date | null = null;
          try {
            const exifData = await exifr.parse(file, { tiff: true, exif: true });
            if (exifData?.DateTimeOriginal) dateTaken = new Date(exifData.DateTimeOriginal);
          } catch (e) {}
          
          if (!dateTaken || isNaN(dateTaken.getTime())) {
            const stat = await fs.promises.stat(file);
            const birthMs = stat.birthtimeMs && stat.birthtimeMs > 0 ? Math.min(stat.birthtimeMs, stat.mtimeMs) : stat.mtimeMs;
            dateTaken = new Date(birthMs);
          }
          
          const yy = dateTaken.getFullYear().toString().slice(-2);
          const mm = (dateTaken.getMonth() + 1).toString().padStart(2, '0');
          const dd = dateTaken.getDate().toString().padStart(2, '0');
          datePrefix = `${yy}${mm}${dd}_`;
        }

        const counterSuffix = paths.length > 1 ? `_${String(i + 1).padStart(2, '0')}` : '';
        const newName = `${datePrefix}${formattedBase}${counterSuffix}${ext}`;
        let newPath = path.join(dir, newName);
        
        // Handle unexpected collisions if needed
        let collisionCount = 1;
        while (fs.existsSync(newPath) && newPath !== file) {
          newPath = path.join(dir, `${datePrefix}${formattedBase}${counterSuffix}_${collisionCount}${ext}`);
          collisionCount++;
        }

        const preStat = await fs.promises.stat(file);
        await fs.promises.rename(file, newPath);
        // Update modified time on rename while preserving creation date (birthtime)
        await fs.promises.utimes(newPath, preStat.atime, new Date()).catch(() => {});
        renamed.push({ old: file, new: newPath });
      } catch (err: any) {
        errors.push({ file, error: err.message });
      }
    }

    return NextResponse.json({ renamed, errors });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
