import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import crypto from 'crypto';

interface DupeInputFile {
  path: string;
  size?: number;
}

const PREFIX_BYTES = 65536;
const HASH_CONCURRENCY = 16;

async function readPrefixHash(filePath: string): Promise<string | null> {
  let handle: fs.promises.FileHandle | null = null;
  try {
    handle = await fs.promises.open(filePath, 'r');
    const buf = Buffer.allocUnsafe(PREFIX_BYTES);
    const { bytesRead } = await handle.read(buf, 0, PREFIX_BYTES, 0);
    return crypto.createHash('sha256').update(buf.subarray(0, bytesRead)).digest('hex');
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function computeFullSha256(filePath: string): Promise<string | null> {
  return new Promise((resolve) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', () => resolve(null));
  });
}

async function mapConcurrent<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const current = idx++;
      results[current] = await fn(items[current]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as { files?: DupeInputFile[] };
    const files = Array.isArray(body?.files) ? body.files : [];

    // 1) Group by exact byte size — zero disk I/O for unique sizes
    const bySize = new Map<number, DupeInputFile[]>();
    for (const file of files) {
      if (!file?.path || !Number.isFinite(file.size) || (file.size ?? 0) <= 0) continue;
      const size = file.size as number;
      const bucket = bySize.get(size);
      if (bucket) bucket.push(file);
      else bySize.set(size, [file]);
    }

    const sizeCandidates: Array<{ path: string; size: number }> = [];
    for (const [size, bucket] of bySize.entries()) {
      if (bucket.length < 2) continue;
      for (const f of bucket) sizeCandidates.push({ path: f.path, size });
    }

    if (sizeCandidates.length === 0) {
      return NextResponse.json({
        duplicateCount: 0,
        groupCount: 0,
        reclaimableBytes: 0,
        dupePaths: [],
      });
    }

    // 2) Fast 64KB prefix hash pre-filter
    const prefixResults = await mapConcurrent(sizeCandidates, HASH_CONCURRENCY, async (f) => ({
      ...f,
      prefix: await readPrefixHash(f.path),
    }));

    const bySizeAndPrefix = new Map<string, Array<{ path: string; size: number }>>();
    for (const item of prefixResults) {
      if (!item.prefix) continue;
      const key = `${item.size}_${item.prefix}`;
      const bucket = bySizeAndPrefix.get(key);
      if (bucket) bucket.push({ path: item.path, size: item.size });
      else bySizeAndPrefix.set(key, [{ path: item.path, size: item.size }]);
    }

    const fullCandidates: Array<{ path: string; size: number }> = [];
    for (const bucket of bySizeAndPrefix.values()) {
      if (bucket.length < 2) continue;
      fullCandidates.push(...bucket);
    }

    if (fullCandidates.length === 0) {
      return NextResponse.json({
        duplicateCount: 0,
        groupCount: 0,
        reclaimableBytes: 0,
        dupePaths: [],
      });
    }

    // 3) Full SHA-256 verification on surviving collisions
    const fullResults = await mapConcurrent(fullCandidates, HASH_CONCURRENCY, async (f) => ({
      ...f,
      sha256: await computeFullSha256(f.path),
    }));

    const byFullHash = new Map<string, Array<{ path: string; size: number }>>();
    for (const item of fullResults) {
      if (!item.sha256) continue;
      const key = `${item.size}_${item.sha256}`;
      const bucket = byFullHash.get(key);
      if (bucket) bucket.push({ path: item.path, size: item.size });
      else byFullHash.set(key, [{ path: item.path, size: item.size }]);
    }

    let duplicateCount = 0;
    let groupCount = 0;
    let reclaimableBytes = 0;
    const dupePaths: string[] = [];

    for (const group of byFullHash.values()) {
      if (group.length < 2) continue;
      // Keep the shortest path/filename as original, mark remaining copies as duplicates
      const sorted = [...group].sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path));
      groupCount += 1;
      for (let i = 1; i < sorted.length; i += 1) {
        duplicateCount += 1;
        reclaimableBytes += sorted[i].size;
        dupePaths.push(sorted[i].path);
      }
    }

    return NextResponse.json({
      duplicateCount,
      groupCount,
      reclaimableBytes,
      dupePaths,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to analyze duplicates';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
