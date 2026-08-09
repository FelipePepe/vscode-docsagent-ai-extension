import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  META_FILE,
  decide,
  emptyMeta,
  loadMeta,
  recordSection,
  saveMeta,
} from '../src/core/meta';
import { sha256 } from '../src/util/hash';
import { writeAtomic } from '../src/util/fsAtomic';

describe('meta record', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'docsagent-meta-'));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('returns an empty record when none exists', async () => {
    const meta = await loadMeta(dir);
    expect(meta.sections).toEqual({});
  });

  it('round-trips through save and load', async () => {
    const meta = emptyMeta();
    recordSection(meta, 'readme', 'inputs-1', '# Hello');
    meta.head = 'abc1234';
    await saveMeta(dir, meta);

    const loaded = await loadMeta(dir);
    expect(loaded.head).toBe('abc1234');
    expect(loaded.sections.readme?.inputsHash).toBe('inputs-1');
    expect(loaded.sections.readme?.outputHash).toBe(sha256('# Hello'));
  });

  it('falls back to an empty record when the file is corrupt', async () => {
    writeFileSync(join(dir, META_FILE), '{ not json', 'utf8');
    expect((await loadMeta(dir)).sections).toEqual({});
  });

  it('falls back to an empty record when the version is unknown', async () => {
    writeFileSync(join(dir, META_FILE), JSON.stringify({ version: 999, sections: {} }), 'utf8');
    expect((await loadMeta(dir)).sections).toEqual({});
  });
});

describe('decide', () => {
  const content = '# Doc';
  const meta = emptyMeta();
  recordSection(meta, 'readme', 'inputs-1', content);

  it('regenerates a document never generated before', () => {
    expect(decide(emptyMeta(), 'readme', 'inputs-1', content)).toEqual({
      regenerate: true,
      reason: 'never-generated',
    });
  });

  it('regenerates when the file is gone', () => {
    expect(decide(meta, 'readme', 'inputs-1', undefined)).toEqual({
      regenerate: true,
      reason: 'file-missing',
    });
  });

  it('reports a hand edit', () => {
    expect(decide(meta, 'readme', 'inputs-1', '# Doc, but edited')).toEqual({
      regenerate: true,
      reason: 'edited-by-hand',
    });
  });

  it('regenerates when the evidence changed', () => {
    expect(decide(meta, 'readme', 'inputs-2', content)).toEqual({
      regenerate: true,
      reason: 'inputs-changed',
    });
  });

  it('skips when nothing changed', () => {
    expect(decide(meta, 'readme', 'inputs-1', content)).toEqual({
      regenerate: false,
      reason: 'unchanged',
    });
  });

  it('checks the hand edit before the evidence', () => {
    // Both are true here. Reporting the edit is what lets the caller ask
    // before overwriting; reporting the evidence change would silently
    // discard the user's work.
    expect(decide(meta, 'readme', 'inputs-2', 'edited').reason).toBe('edited-by-hand');
  });
});

describe('writeAtomic', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'docsagent-write-'));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('creates missing directories', async () => {
    const target = join(dir, 'a', 'b', 'c.md');
    await writeAtomic(target, 'hello');
    expect(readFileSync(target, 'utf8')).toBe('hello');
  });

  it('overwrites an existing file', async () => {
    const target = join(dir, 'f.md');
    await writeAtomic(target, 'first');
    await writeAtomic(target, 'second');
    expect(readFileSync(target, 'utf8')).toBe('second');
  });

  it('leaves no temporary file behind', async () => {
    const { readdirSync } = await import('node:fs');
    await writeAtomic(join(dir, 'f.md'), 'x');
    expect(readdirSync(dir)).toEqual(['f.md']);
  });
});

describe('sha256', () => {
  it('is stable for the same input', () => {
    expect(sha256('abc')).toBe(sha256('abc'));
  });

  it('differs for different input', () => {
    expect(sha256('abc')).not.toBe(sha256('abd'));
  });

  it('returns a short hex digest', () => {
    expect(sha256('abc')).toMatch(/^[0-9a-f]{16}$/);
  });
});
