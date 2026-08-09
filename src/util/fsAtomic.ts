import { mkdir, rename, writeFile, unlink } from 'node:fs/promises';
import { dirname, join, basename } from 'node:path';

/**
 * writeAtomic writes a file so a reader never sees it half-written.
 *
 * The content goes to a temporary file in the same directory and is then
 * renamed over the target, which is atomic on the same filesystem. Writing in
 * place would leave a truncated document behind if the process were
 * interrupted, and a truncated document is worse than an outdated one: it
 * looks complete.
 */
export async function writeAtomic(path: string, content: string): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true });

  const temp = join(dir, `.${basename(path)}.${process.pid}.tmp`);
  try {
    await writeFile(temp, content, 'utf8');
    await rename(temp, path);
  } catch (error) {
    // A failed rename leaves the temporary file behind, which would otherwise
    // accumulate in the user's documentation directory.
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}
