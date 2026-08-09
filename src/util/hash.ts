import { createHash } from 'node:crypto';

/**
 * sha256 returns a short content hash.
 *
 * Sixteen hex characters is 64 bits: far too little for anything adversarial,
 * and far more than enough to notice that a file changed, which is all the
 * incremental check asks of it.
 */
export function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 16);
}
