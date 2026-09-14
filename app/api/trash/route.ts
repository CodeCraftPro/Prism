import { NextRequest, NextResponse } from 'next/server';
import trash from 'trash';

export async function POST(request: NextRequest) {
  try {
    const { paths } = await request.json();

    if (!Array.isArray(paths) || paths.length === 0) {
      return NextResponse.json({ error: 'Paths must be a non-empty array' }, { status: 400 });
    }

    // The trash package automatically moves the specified files to the macOS Bin
    await trash(paths);

    return NextResponse.json({ success: true, trashedCount: paths.length });
  } catch (error: any) {
    console.error('Error trashing files:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
