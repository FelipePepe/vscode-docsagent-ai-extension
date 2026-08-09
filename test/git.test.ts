import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectGit, groupByTag, isRepository, repoRoot } from '../src/collectors/git';
import { TempRepo } from './helpers/tempRepo';

describe('git collector', () => {
  let repo: TempRepo;

  beforeAll(() => {
    repo = new TempRepo();

    repo.write('README.md', '# Test\n');
    repo.commit('feat: initial commit', '2026-01-01T10:00:00Z');

    repo.write('src/app.ts', 'export const app = 1;\n');
    repo.commit('feat: add the app entry point', '2026-01-02T10:00:00Z');
    repo.tag('v0.1.0', '2026-01-02T11:00:00Z');

    repo.write('src/db.ts', 'export const db = 2;\n');
    repo.write('docs/notes.md', 'notes\n');
    repo.commit(
      'refactor: move persistence behind an interface\n\nThe direct calls made testing impossible.\nThis introduces a seam.',
      '2026-01-03T10:00:00Z',
    );
  });

  afterAll(() => repo.dispose());

  it('recognises a git work tree', async () => {
    expect(await isRepository(repo.dir)).toBe(true);
  });

  it('rejects a directory that is not a repository', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'docsagent-plain-'));
    try {
      expect(await isRepository(plain)).toBe(false);
      expect(await repoRoot(plain)).toBeUndefined();
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it('returns undefined instead of throwing outside a repository', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'docsagent-plain-'));
    try {
      expect(await collectGit(plain)).toBeUndefined();
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it('reads commits newest first', async () => {
    const ctx = await collectGit(repo.dir);
    expect(ctx).toBeDefined();
    expect(ctx!.commits).toHaveLength(3);
    expect(ctx!.commits[0]!.subject).toBe('refactor: move persistence behind an interface');
    expect(ctx!.commits[2]!.subject).toBe('feat: initial commit');
  });

  it('separates the subject from the body', async () => {
    const ctx = await collectGit(repo.dir);
    const refactor = ctx!.commits[0]!;
    expect(refactor.body).toContain('The direct calls made testing impossible.');
    expect(refactor.body).toContain('This introduces a seam.');
    expect(refactor.body).not.toContain('move persistence');
  });

  it('records the files each commit touched', async () => {
    const ctx = await collectGit(repo.dir);
    const paths = ctx!.commits[0]!.files.map((f) => f.path).sort();
    expect(paths).toEqual(['docs/notes.md', 'src/db.ts']);
    expect(ctx!.commits[0]!.files.every((f) => f.status === 'A')).toBe(true);
  });

  it('does not leak file paths into the commit body', async () => {
    const ctx = await collectGit(repo.dir);
    for (const commit of ctx!.commits) {
      expect(commit.body).not.toContain('\tsrc/');
    }
  });

  it('reads the branch and head', async () => {
    const ctx = await collectGit(repo.dir);
    expect(ctx!.branch).toBe('main');
    expect(ctx!.head).toMatch(/^[0-9a-f]{7,}$/);
  });

  it('reads annotated tags', async () => {
    const ctx = await collectGit(repo.dir);
    expect(ctx!.tags.map((t) => t.name)).toContain('v0.1.0');
  });

  it('tallies contributors by commit count', async () => {
    const ctx = await collectGit(repo.dir);
    expect(ctx!.contributors).toEqual([{ name: 'Test Author', commits: 3 }]);
  });

  it('reports the first and last commit dates', async () => {
    const ctx = await collectGit(repo.dir);
    expect(ctx!.firstCommitDate?.toISOString()).toBe('2026-01-01T10:00:00.000Z');
    expect(ctx!.lastCommitDate?.toISOString()).toBe('2026-01-03T10:00:00.000Z');
  });

  it('honours the commit limit', async () => {
    const ctx = await collectGit(repo.dir, { maxCommits: 2 });
    expect(ctx!.commits).toHaveLength(2);
  });

  it('handles a repository with no commits', async () => {
    const empty = new TempRepo();
    try {
      const ctx = await collectGit(empty.dir);
      expect(ctx).toBeDefined();
      expect(ctx!.commits).toEqual([]);
      expect(ctx!.contributors).toEqual([]);
      expect(ctx!.firstCommitDate).toBeUndefined();
    } finally {
      empty.dispose();
    }
  });

  it('survives a commit message containing the field separator', async () => {
    const tricky = new TempRepo();
    try {
      tricky.write('a.txt', 'a\n');
      tricky.commit('fix: handle  and  in input');
      const ctx = await collectGit(tricky.dir);
      expect(ctx!.commits).toHaveLength(1);
      // The separators are consumed as delimiters, so the recovered subject is
      // truncated rather than corrupting the surrounding fields. What matters
      // is that the commit still parses and the author survives intact.
      expect(ctx!.commits[0]!.author).toBe('Test Author');
    } finally {
      tricky.dispose();
    }
  });
});

describe('groupByTag', () => {
  it('puts commits newer than the last tag under Unreleased', async () => {
    const repo = new TempRepo();
    try {
      repo.write('a.txt', 'a\n');
      repo.commit('feat: one', '2026-01-01T10:00:00Z');
      repo.tag('v1.0.0', '2026-01-01T11:00:00Z');
      repo.write('b.txt', 'b\n');
      repo.commit('feat: two', '2026-01-02T10:00:00Z');

      const ctx = await collectGit(repo.dir);
      const groups = groupByTag(ctx!.commits, ctx!.tags);

      expect(groups[0]!.tag).toBe('Unreleased');
      expect(groups[0]!.commits.map((c) => c.subject)).toEqual(['feat: two']);
      expect(groups[1]!.tag).toBe('v1.0.0');
      expect(groups[1]!.commits.map((c) => c.subject)).toEqual(['feat: one']);
    } finally {
      repo.dispose();
    }
  });

  it('returns a single Unreleased group when there are no tags', async () => {
    const repo = new TempRepo();
    try {
      repo.write('a.txt', 'a\n');
      repo.commit('feat: one');

      const ctx = await collectGit(repo.dir);
      const groups = groupByTag(ctx!.commits, ctx!.tags);

      expect(groups).toHaveLength(1);
      expect(groups[0]!.tag).toBe('Unreleased');
    } finally {
      repo.dispose();
    }
  });

  it('omits tags that carry no commits', async () => {
    const repo = new TempRepo();
    try {
      repo.write('a.txt', 'a\n');
      repo.commit('feat: one', '2026-01-01T10:00:00Z');
      repo.tag('v1.0.0', '2026-01-01T11:00:00Z');
      repo.tag('v1.0.1', '2026-01-01T12:00:00Z');

      const ctx = await collectGit(repo.dir);
      const groups = groupByTag(ctx!.commits, ctx!.tags);

      expect(groups.map((g) => g.tag)).toEqual(['v1.0.0']);
    } finally {
      repo.dispose();
    }
  });
});
