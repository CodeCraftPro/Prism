import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';

export async function POST(request: NextRequest) {
  try {
    const { dirPath, folderName } = await request.json();
    
    if (!dirPath || !folderName) {
      return NextResponse.json({ error: 'Missing path or folder name' }, { status: 400 });
    }

    // sanitize folder name slightly
    if (folderName.includes('/') || folderName.includes('\\')) {
      return NextResponse.json({ error: 'Invalid folder name' }, { status: 400 });
    }

    const fullPath = path.join(dirPath, folderName);
    
    if (fs.existsSync(fullPath)) {
      return NextResponse.json({ error: 'Folder already exists' }, { status: 400 });
    }

    await fs.promises.mkdir(fullPath, { recursive: true });

    return NextResponse.json({ success: true, path: fullPath });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
