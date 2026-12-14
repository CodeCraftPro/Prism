import fs from 'fs';
import path from 'path';

export interface TransferResult {
  succeeded: string[];
  errors: Array<{ file: string; error: string }>;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.promises.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves a non-colliding destination path using a shared reserved set and async access checks.
 * A promise-chain lock serializes only the reservation check so parallel workers never claim the same name.
 */
export function createDestReserver(destination: string) {
  const reserved = new Set<string>();
  let lock: Promise<void> = Promise.resolve();

  return (basename: string): Promise<string> => {
    const next = lock.then(async () => {
      const ext = path.extname(basename);
      const name = path.basename(basename, ext);
      let candidate = path.join(destination, basename);
      let counter = 1;
      while (reserved.has(candidate.toLowerCase()) || (await pathExists(candidate))) {
        candidate = path.join(destination, `${name}_${counter}${ext}`);
        counter++;
      }
      reserved.add(candidate.toLowerCase());
      return candidate;
    });
    lock = next.then(() => undefined, () => undefined);
    return next;
  };
}

/**
 * Copies a file, using APFS copy-on-write clone (COPYFILE_FICLONE) when supported on the same volume,
 * and falling back to standard byte copy across filesystems or non-COW volumes.
 */
export async function copyFileFast(src: string, dst: string): Promise<void> {
  try {
    await fs.promises.copyFile(src, dst, fs.constants.COPYFILE_FICLONE);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOTSUP' || code === 'EXDEV' || code === 'EINVAL' || code === 'ENOSYS' || code === 'EOPNOTSUPP') {
      await fs.promises.copyFile(src, dst);
    } else {
      throw err;
    }
  }
}

export async function runParallelCopy(
  paths: string[],
  destination: string,
  concurrency = 6
): Promise<TransferResult> {
  const reserveDest = createDestReserver(destination);
  const succeeded: string[] = [];
  const errors: Array<{ file: string; error: string }> = [];

  let cursor = 0;
  const workerCount = Math.min(concurrency, Math.max(1, paths.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < paths.length) {
        const file = paths[cursor++];
        try {
          const finalDestPath = await reserveDest(path.basename(file));
          await copyFileFast(file, finalDestPath);
          succeeded.push(file);
        } catch (err: unknown) {
          errors.push({ file, error: err instanceof Error ? err.message : 'Copy failed' });
        }
      }
    })
  );

  return { succeeded, errors };
}

export async function runFastMove(
  paths: string[],
  destination: string,
  crossVolumeConcurrency = 4
): Promise<TransferResult> {
  const reserveDest = createDestReserver(destination);
  const succeeded: string[] = [];
  const errors: Array<{ file: string; error: string }> = [];
  const crossVolumeQueue: Array<{ src: string; dst: string }> = [];

  // Pass 1: Same-volume renames serialized (avoids directory lock contention, matching rustyfiles)
  for (const file of paths) {
    try {
      const finalDestPath = await reserveDest(path.basename(file));
      try {
        await fs.promises.rename(file, finalDestPath);
        succeeded.push(file);
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'EXDEV') {
          crossVolumeQueue.push({ src: file, dst: finalDestPath });
        } else {
          throw err;
        }
      }
    } catch (err: unknown) {
      errors.push({ file, error: err instanceof Error ? err.message : 'Move failed' });
    }
  }

  // Pass 2: Parallel cross-volume copy + quick size verification + unlink
  if (crossVolumeQueue.length > 0) {
    let cursor = 0;
    const workerCount = Math.min(crossVolumeConcurrency, crossVolumeQueue.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < crossVolumeQueue.length) {
          const { src, dst } = crossVolumeQueue[cursor++];
          try {
            const srcStat = await fs.promises.stat(src);
            await copyFileFast(src, dst);
            const dstStat = await fs.promises.stat(dst);
            if (dstStat.size !== srcStat.size) {
              await fs.promises.unlink(dst).catch(() => {});
              throw new Error('Destination size mismatch after cross-volume copy');
            }
            await fs.promises.unlink(src);
            succeeded.push(src);
          } catch (err: unknown) {
            errors.push({ file: src, error: err instanceof Error ? err.message : 'Cross-volume move failed' });
          }
        }
      })
    );
  }

  return { succeeded, errors };
}
