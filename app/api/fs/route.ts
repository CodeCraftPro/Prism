import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import os from 'os';

const MAX_FILES_LISTED = 250;

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const dirPath = searchParams.get('path');
  const includeFiles = searchParams.get('includeFiles') === '1';

  // If no path is provided, return macOS root directories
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
        { name: 'Volumes (External Drives)', path: '/Volumes' },
      ],
      files: [],
    });
  }

  try {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });

    const directories: Array<{ name: string; path: string }> = [];
    const fileCandidates: Array<{ name: string; path: string }> = [];

    for (const dirent of entries) {
      if (dirent.name.startsWith('.')) continue;

      const fullPath = path.join(dirPath, dirent.name);
      let isDir = dirent.isDirectory();
      let isFile = dirent.isFile();

      if (dirent.isSymbolicLink()) {
        try {
          const stat = await fs.promises.stat(fullPath);
          isDir = stat.isDirectory();
          isFile = stat.isFile();
        } catch {
          // Ignore broken symlinks
        }
      }

      if (isDir) {
        directories.push({ name: dirent.name, path: fullPath });
      } else if (includeFiles && isFile) {
        fileCandidates.push({ name: dirent.name, path: fullPath });
      }
    }

    directories.sort((a, b) => a.name.localeCompare(b.name));

    let files: Array<{ name: string; path: string; size?: number }> = [];
    let totalFiles = 0;

    if (includeFiles && fileCandidates.length > 0) {
      fileCandidates.sort((a, b) => a.name.localeCompare(b.name));
      totalFiles = fileCandidates.length;
      const slice = fileCandidates.slice(0, MAX_FILES_LISTED);
      files = await Promise.all(
        slice.map(async (f) => {
          try {
            const st = await fs.promises.stat(f.path);
            return { ...f, size: st.size };
          } catch {
            return f;
          }
        })
      );
    }

    return NextResponse.json({
      directories,
      files,
      totalFiles,
      parent: dirPath === '/' ? null : path.dirname(dirPath),
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to read directory';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
