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

    const moved = [];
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

        try {
          // Attempt standard rename
          await fs.promises.rename(file, finalDestPath);
        } catch (err: any) {
          // EXDEV error means moving across filesystems/volumes (e.g. SSD to External Drive)
          if (err.code === 'EXDEV') {
            await fs.promises.copyFile(file, finalDestPath);
            await fs.promises.unlink(file);
          } else {
            throw err;
          }
        }
        
        moved.push(file);
      } catch (err: any) {
        errors.push({ file, error: err.message });
      }
    }

    return NextResponse.json({ moved, errors });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
