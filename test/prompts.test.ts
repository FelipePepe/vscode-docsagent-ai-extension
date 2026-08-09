import { describe, expect, it } from 'vitest';
import { buildPrompt, projectNameFrom } from '../src/lm/prompts';
import { allDocTypes } from '../src/core/docTypes';
import { countTokensApprox, fitToBudget, stripCodeFence } from '../src/lm/client';
import { makeContext, makeGit } from './helpers/context';

describe('buildPrompt', () => {
  it('produces a prompt for every document type', () => {
    const context = makeContext();
    for (const docType of allDocTypes()) {
      const prompt = buildPrompt(docType.id, context);
      expect(prompt.length).toBeGreaterThan(200);
      expect(prompt).toContain('demo');
    }
  });

  it('always carries the shared rules', () => {
    const prompt = buildPrompt('readme', makeContext());
    expect(prompt).toContain('State only what the evidence supports');
    expect(prompt).toContain('Do not invent file paths');
  });

  it('says plainly when there is no git history', () => {
    const prompt = buildPrompt('readme', makeContext());
    expect(prompt).toContain('No Git history is available');
  });

  it('includes the schema in the database prompt', () => {
    const context = makeContext({
      schema: {
        dialect: 'oracle',
        sources: ['db/schema.sql'],
        packages: [],
        plsqlPackages: [],
        tables: [
          {
            name: 'users',
            columns: [
              { name: 'id', type: 'NUMBER', primary: true, unique: true, nullable: false },
              { name: 'email', type: 'VARCHAR2(255)', primary: false, unique: true, nullable: false },
            ],
            foreignKeys: [],
            source: { file: 'db/schema.sql', line: 1 },
            origin: 'sql',
            usages: [],
          },
          {
            name: 'orders',
            columns: [
              { name: 'id', type: 'NUMBER', primary: true, unique: true, nullable: false },
              {
                name: 'user_id',
                type: 'NUMBER',
                primary: false,
                unique: false,
                nullable: false,
                references: { table: 'users', column: 'id' },
              },
            ],
            foreignKeys: [
              { columns: ['user_id'], referencesTable: 'users', referencesColumns: ['id'] },
            ],
            source: { file: 'db/schema.sql', line: 10 },
            origin: 'sql',
            usages: [],
          },
        ],
      },
    });

    const prompt = buildPrompt('database', context);
    expect(prompt).toContain('Dialect: oracle');
    expect(prompt).toContain('`users`');
    expect(prompt).toContain('VARCHAR2(255)');
    // The reverse relationship is what answers "who uses this table".
    expect(prompt).toContain('Referenced by: orders');
  });

  it('reports stored packages in the database prompt', () => {
    const context = makeContext({
      schema: {
        dialect: 'oracle',
        tables: [],
        packages: [],
        sources: [],
        plsqlPackages: [
          {
            name: 'order_mgmt',
            hasBody: true,
            source: { file: 'db/pkg.sql', line: 1 },
            routines: [
              {
                name: 'place',
                kind: 'PROCEDURE',
                parameters: [{ name: 'p_id', type: 'NUMBER', mode: 'IN' }],
              },
            ],
          },
        ],
      },
    });

    const prompt = buildPrompt('database', context);
    expect(prompt).toContain('order_mgmt');
    expect(prompt).toContain('PROCEDURE `place(p_id IN NUMBER)`');
  });

  it('says so when there is no schema at all', () => {
    expect(buildPrompt('database', makeContext())).toContain('No schema definitions were found');
  });

  it('scores commits with a body as decision candidates', () => {
    const context = makeContext({
      git: makeGit({
        commits: [
          {
            hash: 'a'.repeat(40),
            shortHash: 'aaaaaaa',
            author: 'Dev',
            email: 'dev@example.com',
            date: new Date('2026-01-01'),
            subject: 'refactor: move persistence behind an interface',
            body: 'x'.repeat(200),
            files: [{ status: 'M', path: 'src/db.ts' }],
          },
          {
            hash: 'b'.repeat(40),
            shortHash: 'bbbbbbb',
            author: 'Dev',
            email: 'dev@example.com',
            date: new Date('2026-01-02'),
            subject: 'chore: fix a typo',
            body: '',
            files: [{ status: 'M', path: 'README.md' }],
          },
        ],
      }),
    });

    const prompt = buildPrompt('adr', context);
    expect(prompt).toContain('aaaaaaa');
    expect(prompt).not.toContain('bbbbbbb');
  });

  it('reports when no commit looks like a decision', () => {
    const context = makeContext({
      git: makeGit({
        commits: [
          {
            hash: 'c'.repeat(40),
            shortHash: 'ccccccc',
            author: 'Dev',
            email: 'dev@example.com',
            date: new Date('2026-01-01'),
            subject: 'docs: tidy wording',
            body: '',
            files: [{ status: 'M', path: 'README.md' }],
          },
        ],
      }),
    });

    expect(buildPrompt('adr', context)).toContain('No commits in the history look like');
  });

  it('groups commits by release in the changelog prompt', () => {
    const context = makeContext({
      git: makeGit({
        tags: [{ name: 'v1.0.0', date: new Date('2026-01-02'), hash: 'tag1' }],
        commits: [
          {
            hash: 'd'.repeat(40),
            shortHash: 'ddddddd',
            author: 'Dev',
            email: 'dev@example.com',
            date: new Date('2026-01-03'),
            subject: 'feat: after the tag',
            body: '',
            files: [],
          },
          {
            hash: 'e'.repeat(40),
            shortHash: 'eeeeeee',
            author: 'Dev',
            email: 'dev@example.com',
            date: new Date('2026-01-01'),
            subject: 'feat: before the tag',
            body: '',
            files: [],
          },
        ],
      }),
    });

    const prompt = buildPrompt('changelog', context);
    expect(prompt).toContain('### Unreleased');
    expect(prompt).toContain('### v1.0.0');
  });

  it('keeps a prompt within a workable size for a large repository', () => {
    const files = Array.from({ length: 5000 }, (_, i) => `src/module${i}/file${i}.ts`);
    const context = makeContext({
      workspace: {
        root: '/repo',
        files,
        topLevelDirs: ['src'],
        languages: [{ language: 'TypeScript', files: 5000, bytes: 5_000_000 }],
        entryPoints: ['src/index.ts'],
        manifests: ['package.json'],
        totalFiles: files.length,
        totalBytes: 5_000_000,
      },
    });

    const prompt = buildPrompt('architecture', context);
    // Comfortably inside any current model's window, which is the point of
    // the budget: the prompt must not scale with repository size.
    expect(countTokensApprox(prompt)).toBeLessThan(8000);
  });
});

describe('projectNameFrom', () => {
  it('prefers the package.json name', () => {
    const manifests = new Map([['package.json', JSON.stringify({ name: 'my-app' })]]);
    expect(projectNameFrom('/repo/folder', manifests)).toBe('my-app');
  });

  it('falls back to the go.mod module', () => {
    const manifests = new Map([['go.mod', 'module github.com/acme/service\n\ngo 1.24\n']]);
    expect(projectNameFrom('/repo/folder', manifests)).toBe('service');
  });

  it('falls back to the directory name', () => {
    expect(projectNameFrom('/repo/my-folder', new Map())).toBe('my-folder');
  });

  it('falls back to the directory name when package.json is malformed', () => {
    const manifests = new Map([['package.json', '{ broken']]);
    expect(projectNameFrom('/repo/my-folder', manifests)).toBe('my-folder');
  });
});

describe('stripCodeFence', () => {
  it('removes a wrapping markdown fence', () => {
    expect(stripCodeFence('```markdown\n# Title\n\nBody\n```')).toBe('# Title\n\nBody');
  });

  it('removes an unlabelled fence', () => {
    expect(stripCodeFence('```\n# Title\n```')).toBe('# Title');
  });

  it('leaves an inner fence alone', () => {
    const text = '# Title\n\n```mermaid\ngraph TD\n```\n\nEnd';
    expect(stripCodeFence(text)).toBe(text);
  });
});

describe('fitToBudget', () => {
  it('returns short text unchanged', () => {
    expect(fitToBudget('one\ntwo', 100)).toBe('one\ntwo');
  });

  it('truncates and says how much was dropped', () => {
    const text = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n');
    const fitted = fitToBudget(text, 50);

    expect(countTokensApprox(fitted)).toBeLessThanOrEqual(60);
    expect(fitted).toMatch(/more lines omitted for length$/);
  });
});
