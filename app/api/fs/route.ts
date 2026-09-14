import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import os from 'os';

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  let dirPath = searchParams.get('path');

  // If no path is provided, return some helpful macOS root directories
  if (!dirPath) {
    const home = os.homedir();
    return NextResponse.json({
      directories: [
        { name: 'Home', path: home },
        { name: 'Desktop', path: path.join(home, 'Desktop') },
        { name: 'Downloads', path: path.join(home, 'Downloads') },
        { name: 'Pictures', path: path.join(home, 'Pictures') },
        { name: 'Documents', path: path.join(home, 'Documents') },
        { name: 'Root (/)', path: '/' },
        { name: 'Volumes (External Drives)', path: '/Volumes' }
      ]
    });
  }

  try {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    
    const directories = [];
    for (const dirent of entries) {
      if (dirent.name.startsWith('.')) continue; // hide dot folders for cleaner UI
      
      let isDir = dirent.isDirectory();
      
      // macOS often mounts external drives or specific folders using symlinks
      if (dirent.isSymbolicLink()) {
        try {
          const stat = await fs.promises.stat(path.join(dirPath as string, dirent.name));
          isDir = stat.isDirectory();
        } catch (e) {
          // Ignore broken symlinks
        }
      }

      if (isDir) {
        directories.push({
          name: dirent.name,
          path: path.join(dirPath as string, dirent.name)
        });
      }
    }
    
    directories.sort((a, b) => a.name.localeCompare(b.name));

    return NextResponse.json({ 
      directories,
      parent: dirPath === '/' ? null : path.dirname(dirPath)
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
