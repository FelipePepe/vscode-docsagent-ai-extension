import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, extname, sep } from 'node:path';

/** LanguageStat is how much of the repository one language accounts for. */
export interface LanguageStat {
  language: string;
  files: number;
  bytes: number;
}

/** WorkspaceContext is the shape of the repository on disk. */
export interface WorkspaceContext {
  root: string;
  /** Every source file found, relative to the root, sorted. */
  files: string[];
  /** Top-level directories, sorted. */
  topLevelDirs: string[];
  languages: LanguageStat[];
  /** Files that look like an entry point, relative to the root. */
  entryPoints: string[];
  /** Well-known configuration and manifest files found at any depth. */
  manifests: string[];
  totalFiles: number;
  totalBytes: number;
}

/**
 * Directories never worth walking. Skipping them at the directory level rather
 * than filtering afterwards is what keeps this fast: node_modules alone can
 * hold hundreds of thousands of files that no document ever mentions.
 */
const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  'vendor',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  '.nuxt',
  '.cache',
  'coverage',
  '.idea',
  '.gradle',
  'bin',
  'obj',
  '.terraform',
  '.pytest_cache',
  '.mypy_cache',
]);

const LANGUAGES: ReadonlyMap<string, string> = new Map([
  ['.ts', 'TypeScript'],
  ['.tsx', 'TypeScript'],
  ['.js', 'JavaScript'],
  ['.jsx', 'JavaScript'],
  ['.mjs', 'JavaScript'],
  ['.cjs', 'JavaScript'],
  ['.go', 'Go'],
  ['.py', 'Python'],
  ['.rs', 'Rust'],
  ['.java', 'Java'],
  ['.kt', 'Kotlin'],
  ['.cs', 'C#'],
  ['.rb', 'Ruby'],
  ['.php', 'PHP'],
  ['.c', 'C'],
  ['.h', 'C'],
  ['.cpp', 'C++'],
  ['.hpp', 'C++'],
  ['.swift', 'Swift'],
  ['.scala', 'Scala'],
  ['.sh', 'Shell'],
  ['.sql', 'SQL'],
  ['.pks', 'PL/SQL'],
  ['.pkb', 'PL/SQL'],
  ['.pls', 'PL/SQL'],
  ['.plsql', 'PL/SQL'],
  ['.prisma', 'Prisma'],
  ['.vue', 'Vue'],
  ['.svelte', 'Svelte'],
  ['.md', 'Markdown'],
  ['.yml', 'YAML'],
  ['.yaml', 'YAML'],
  ['.json', 'JSON'],
]);

/** Manifests worth reporting, matched on the file name alone. */
const MANIFEST_NAMES = new Set([
  'package.json',
  'go.mod',
  'requirements.txt',
  'pyproject.toml',
  'Pipfile',
  'Cargo.toml',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'Gemfile',
  'composer.json',
  'Dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'Makefile',
  '.env.example',
  'tsconfig.json',
  'schema.prisma',
]);

/** File names that usually mark a program's starting point. */
const ENTRY_NAMES = new Set([
  'main.go',
  'main.py',
  'main.rs',
  'main.ts',
  'main.js',
  'index.ts',
  'index.js',
  'app.ts',
  'app.py',
  'app.js',
  'server.ts',
  'server.js',
  'extension.ts',
  '__main__.py',
  'Program.cs',
  'Application.java',
]);

/** CollectOptions bounds the walk. */
export interface CollectOptions {
  /** Stop after this many files. Defaults to 20000. */
  maxFiles?: number;
  /** Directory names to skip in addition to the built-in list. */
  extraSkipDirs?: readonly string[];
}

/**
 * collectWorkspace walks the repository and summarises its shape.
 *
 * The walk is bounded: a runaway monorepo or a symlink cycle must degrade into
 * a partial picture rather than hang the extension host.
 */
export async function collectWorkspace(
  root: string,
  options: CollectOptions = {},
): Promise<WorkspaceContext> {
  const maxFiles = options.maxFiles ?? 20_000;
  const skip = new Set([...SKIP_DIRS, ...(options.extraSkipDirs ?? [])]);

  const files: string[] = [];
  const manifests: string[] = [];
  const entryPoints: string[] = [];
  const byLanguage = new Map<string, { files: number; bytes: number }>();
  let totalBytes = 0;

  const visited = new Set<string>();

  async function walk(dir: string): Promise<void> {
    if (files.length >= maxFiles) {
      return;
    }

    // Resolving each directory to its real path catches symlink loops, which
    // otherwise recurse until the process runs out of stack.
    let real: string;
    try {
      real = await realPathOf(dir);
    } catch {
      return;
    }
    if (visited.has(real)) {
      return;
    }
    visited.add(real);

    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      // An unreadable directory is a permissions fact about the machine, not a
      // reason to abandon the rest of the tree.
      return;
    }

    for (const entry of entries) {
      if (files.length >= maxFiles) {
        return;
      }

      const full = join(dir, entry.name);

      if (entry.isDirectory()) {
        if (skip.has(entry.name) || entry.name.startsWith('.')) {
          continue;
        }
        await walk(full);
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      const rel = relative(root, full);
      files.push(rel);

      if (MANIFEST_NAMES.has(entry.name)) {
        manifests.push(rel);
      }
      if (ENTRY_NAMES.has(entry.name)) {
        entryPoints.push(rel);
      }

      const language = LANGUAGES.get(extname(entry.name).toLowerCase());
      let size = 0;
      try {
        size = (await stat(full)).size;
      } catch {
        size = 0;
      }
      totalBytes += size;

      if (language) {
        const current = byLanguage.get(language) ?? { files: 0, bytes: 0 };
        byLanguage.set(language, { files: current.files + 1, bytes: current.bytes + size });
      }
    }
  }

  await walk(root);

  const languages = [...byLanguage.entries()]
    .map(([language, stats]) => ({ language, ...stats }))
    .sort((a, b) => b.bytes - a.bytes || a.language.localeCompare(b.language));

  return {
    root,
    files: files.sort(),
    topLevelDirs: topLevelDirsOf(files),
    languages,
    entryPoints: entryPoints.sort(),
    manifests: manifests.sort(),
    totalFiles: files.length,
    totalBytes,
  };
}

async function realPathOf(dir: string): Promise<string> {
  const { realpath } = await import('node:fs/promises');
  return realpath(dir);
}

function topLevelDirsOf(files: readonly string[]): string[] {
  const dirs = new Set<string>();
  for (const file of files) {
    const first = file.split(sep)[0];
    // A file at the root has no directory component to record.
    if (first && first !== file) {
      dirs.add(first);
    }
  }
  return [...dirs].sort();
}

/**
 * readTextFile reads a file if it is small enough to be worth reading.
 *
 * Documents quote manifests and configuration, never generated bundles, and a
 * multi-megabyte lockfile would crowd out everything else in the model's
 * context window.
 */
export async function readTextFile(
  path: string,
  maxBytes = 256 * 1024,
): Promise<string | undefined> {
  try {
    const info = await stat(path);
    if (info.size > maxBytes) {
      return undefined;
    }
    return await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
}
