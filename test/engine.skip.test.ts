import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { generate } from '../src/core/engine';

/**
 * The engine declining to write a document it has no subject for.
 *
 * These run without a language model, which is the path that proves the
 * decision happens before any model is consulted: a document skipped here
 * costs no request and produces no file.
 */
describe('generate: documents with no subject', () => {
  let dir: string;

  const noCancel = {
    isCancellationRequested: false,
    onCancellationRequested: () => ({ dispose: () => undefined }),
  } as never;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'docsagent-engine-'));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const write = (relPath: string, content: string) => {
    const full = join(dir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  };

  const run = async (docTypes: ('database' | 'readme')[]) =>
    generate(
      {
        root: dir,
        outputDir: 'docs',
        docTypes,
        modelFamily: '',
        incremental: false,
        packagesDir: '',
        overwriteEdited: true,
      },
      () => undefined,
      noCancel,
    );

  it('skips the database document for a repository with no persistence', async () => {
    write('src/index.ts', 'export const app = 1;');
    write('package.json', JSON.stringify({ name: 'no-db', dependencies: { express: '^4.0.0' } }));

    const result = await run(['database']);
    const database = result.results.find((r) => r.docType.id === 'database')!;

    expect(database.outcome).toBe('skipped');
    expect(database.detail).toContain('nothing of this kind');
    expect(existsSync(join(dir, 'docs', 'database.md'))).toBe(false);
  });

  it('writes the database document once a schema exists', async () => {
    write('db/schema.sql', 'CREATE TABLE users (id INT PRIMARY KEY, email TEXT NOT NULL);');

    const result = await run(['database']);
    const database = result.results.find((r) => r.docType.id === 'database')!;

    expect(database.outcome).toBe('fallback');
    expect(existsSync(join(dir, 'docs', 'database.md'))).toBe(true);
  });

  it('accepts a declared driver as persistence even with no schema in the repository', async () => {
    // The database exists; its definition simply lives somewhere this scan
    // cannot see. That is worth documenting, and worth saying.
    write('package.json', JSON.stringify({ dependencies: { pg: '^8.0.0' } }));

    const result = await run(['database']);
    expect(result.results[0]!.outcome).toBe('fallback');
  });

  it('reports an existing file as out of date when the subject disappears', async () => {
    // A document from an earlier run, when the schema still existed, now
    // describes a database the repository no longer has.
    write('docs/database.md', '# Database\n\nOld content from a previous run.\n');
    write('src/index.ts', 'export const app = 1;');

    const result = await run(['database']);
    expect(result.results[0]!.detail).toContain('out of date');
  });

  it('still writes documents whose subject is always present', async () => {
    write('src/index.ts', 'export const app = 1;');

    const result = await run(['readme']);
    expect(result.results[0]!.outcome).toBe('fallback');
    expect(existsSync(join(dir, 'docs', 'README.md'))).toBe(true);
  });
});
