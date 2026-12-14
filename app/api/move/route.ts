import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import { runFastMove } from '@/lib/fileTransfer';

export const runtime = 'nodejs';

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

    const { succeeded: moved, errors } = await runFastMove(paths, destination, 4);
    return NextResponse.json({ moved, errors });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Move failed';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
