import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';

export async function POST(request: NextRequest) {
  try {
    const { paths, destination } = await request.json();
    if (!paths || !Array.isArray(paths) || !destination) {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }

    const stat = await fs.promises.stat(destination).catch(() => null);
    if (!stat || !stat.isDirectory()) {
      return NextResponse.json({ error: 'Destination is not a valid directory' }, { status: 400 });
    }

    const copied = [];
    const errors = [];

    for (const file of paths) {
      try {
        const basename = path.basename(file);
        const destPath = path.join(destination, basename);
        
        // Handle name collisions
        let finalDestPath = destPath;
        let counter = 1;
        while (fs.existsSync(finalDestPath)) {
          const ext = path.extname(basename);
          const name = path.basename(basename, ext);
          finalDestPath = path.join(destination, `${name}_${counter}${ext}`);
          counter++;
        }

        // Just copy the file
        await fs.promises.copyFile(file, finalDestPath);
        
        copied.push(file);
      } catch (err: any) {
        errors.push({ file, error: err.message });
      }
    }

    return NextResponse.json({ copied, errors });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
