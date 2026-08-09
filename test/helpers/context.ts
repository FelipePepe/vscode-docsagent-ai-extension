import type { DocContext } from '../../src/lm/prompts';
import type { GitContext } from '../../src/collectors/git';
import type { WorkspaceContext } from '../../src/collectors/workspace';
import type { Schema } from '../../src/collectors/schema';
import type { CodeContext } from '../../src/collectors/code';

/** makeContext builds a DocContext for tests, with sensible defaults. */
export function makeContext(overrides: Partial<DocContext> = {}): DocContext {
  const workspace: WorkspaceContext = {
    root: '/repo',
    files: ['src/index.ts', 'src/db.ts', 'README.md', 'package.json'],
    topLevelDirs: ['src'],
    languages: [{ language: 'TypeScript', files: 2, bytes: 2048 }],
    entryPoints: ['src/index.ts'],
    manifests: ['package.json'],
    totalFiles: 4,
    totalBytes: 4096,
    ...overrides.workspace,
  };

  const schema: Schema = {
    dialect: 'unknown',
    tables: [],
    plsqlPackages: [],
    packages: [],
    sources: [],
    ...overrides.schema,
  };

  const code: CodeContext = {
    modules: [],
    routes: [],
    commands: [],
    envVars: [],
    scripts: [],
    testFiles: [],
    totals: {},
    ...overrides.code,
  };

  // The nested objects are merged field by field above, so they are applied
  // after the spread; letting the spread win would replace a whole object
  // with a partial one and leave required fields undefined.
  const { workspace: _w, schema: _s, code: _c, ...rest } = overrides;

  return {
    projectName: 'demo',
    git: undefined,
    manifestContents: new Map(),
    ...rest,
    workspace,
    schema,
    code,
  };
}

/** makeGit builds a GitContext for tests. */
export function makeGit(overrides: Partial<GitContext> = {}): GitContext {
  return {
    root: '/repo',
    branch: 'main',
    head: 'abc1234',
    commits: [],
    tags: [],
    contributors: [],
    firstCommitDate: undefined,
    lastCommitDate: undefined,
    ...overrides,
  };
}
