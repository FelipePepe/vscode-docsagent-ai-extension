import { basename, extname, join } from 'node:path';
import { collectPackages, inferDialect, type Dialect } from '../packages';
import { readTextFile, type WorkspaceContext } from '../workspace';
import { parseDjango, parseDrizzle, parseGorm, parsePrisma, parseTypeOrm } from './orm';
import { looksLikeOracle, parsePlSqlPackages, parseSqlTables } from './sql';
import {
  emptySchema,
  type PlSqlPackage,
  type Schema,
  type Table,
  type UsageKind,
} from './types';

export * from './types';
export { findReferencingTables, findTable } from './types';

/** CollectOptions tunes the scan. */
export interface CollectSchemaOptions {
  /**
   * Extra directory to scan for Oracle package files, absolute or relative to
   * the repository root. For repositories that keep PL/SQL outside the tree
   * the walker covers.
   */
  packagesDir?: string;
  /** Stop after parsing this many files. Defaults to 400. */
  maxFiles?: number;
}

/**
 * collectSchema recovers the persistence layer from the repository.
 *
 * Every source is read: a repository can declare tables in SQL migrations and
 * in an ORM at the same time, and reporting only the first one found would
 * silently drop half the schema.
 */
export async function collectSchema(
  workspace: WorkspaceContext,
  options: CollectSchemaOptions = {},
): Promise<Schema> {
  // Manifests come from the walk rather than only the root: a monorepo keeps
  // its database driver in `backend/package.json`, and reading only the root
  // reports such a repository as having no persistence at all.
  const packages = await collectPackages(workspace.root, workspace.manifests);
  const maxFiles = options.maxFiles ?? 400;

  const tables: Table[] = [];
  const plsqlPackages: PlSqlPackage[] = [];
  const sources = new Set<string>();
  let sawOracleSyntax = false;
  let parsed = 0;

  for (const relPath of workspace.files) {
    if (parsed >= maxFiles) {
      break;
    }

    const kind = classify(relPath);
    if (!kind) {
      continue;
    }

    const content = await readTextFile(join(workspace.root, relPath));
    if (content === undefined) {
      continue;
    }
    parsed += 1;

    const found = parseByKind(kind, content, relPath);
    if (found.tables.length > 0 || found.plsql.length > 0) {
      tables.push(...found.tables);
      plsqlPackages.push(...found.plsql);
      sources.add(relPath);
    }
    if (kind === 'sql' && looksLikeOracle(content)) {
      sawOracleSyntax = true;
    }
  }

  // An explicitly configured directory is scanned even when it sits outside
  // the walked tree, which is the whole reason the setting exists.
  if (options.packagesDir) {
    const extra = await scanPackagesDir(workspace.root, options.packagesDir);
    plsqlPackages.push(...extra.packages);
    for (const source of extra.sources) {
      sources.add(source);
    }
    if (extra.packages.length > 0) {
      sawOracleSyntax = true;
    }
  }

  const resolved = dedupeTables(tables);
  linkReferences(resolved);
  await findUsages(workspace, resolved, maxFiles);

  return {
    dialect: resolveDialect(packages, sawOracleSyntax || plsqlPackages.length > 0),
    tables: resolved,
    plsqlPackages: dedupePackages(plsqlPackages),
    packages,
    sources: [...sources].sort(),
  };
}

type SourceKind = 'sql' | 'prisma' | 'typescript' | 'python' | 'go';

/**
 * isTestPath reports whether a file is test material.
 *
 * Test fixtures declare tables that do not exist in any database — a repo's
 * own parser tests are full of them. Counting those as schema turns the
 * database document into a description of the test suite.
 */
function isTestPath(relPath: string): boolean {
  return (
    /(^|\/)(test|tests|__tests__|spec|fixtures?|testdata|mocks?)\//i.test(relPath) ||
    /[._-](test|spec)\.\w+$/i.test(relPath)
  );
}

/** classify decides which parser, if any, a file is worth handing to. */
function classify(relPath: string): SourceKind | undefined {
  if (isTestPath(relPath)) {
    return undefined;
  }

  const name = basename(relPath);
  const ext = extname(relPath).toLowerCase();

  // Oracle tooling splits a package across its own extensions: .pks for the
  // specification, .pkb for the body. A scanner that only knows .sql misses
  // every stored package in a repository that follows that convention.
  if (ext === '.sql' || ext === '.pks' || ext === '.pkb' || ext === '.pls' || ext === '.plsql') {
    return 'sql';
  }
  if (ext === '.prisma') {
    return 'prisma';
  }
  if (ext === '.ts' || ext === '.tsx' || ext === '.js' || ext === '.mjs') {
    // Only files that plausibly hold a schema are read: parsing every module
    // of a large front-end costs seconds and finds nothing.
    if (
      /\.entity\.[jt]sx?$/.test(name) ||
      /schema/i.test(relPath) ||
      /entit(y|ies)/i.test(relPath) ||
      /(^|\/)(db|database|models?|migrations?|store)\b/i.test(relPath)
    ) {
      return 'typescript';
    }
    return undefined;
  }
  if (ext === '.py') {
    return name === 'models.py' || /models?\//i.test(relPath) ? 'python' : undefined;
  }
  if (ext === '.go') {
    return /model|entit|schema|store|repositor/i.test(relPath) ? 'go' : undefined;
  }
  return undefined;
}

function parseByKind(
  kind: SourceKind,
  content: string,
  relPath: string,
): { tables: Table[]; plsql: PlSqlPackage[] } {
  switch (kind) {
    case 'sql':
      return { tables: parseSqlTables(content, relPath), plsql: parsePlSqlPackages(content, relPath) };
    case 'prisma':
      return { tables: parsePrisma(content, relPath), plsql: [] };
    case 'typescript': {
      // A file can hold any of these, and trying all three costs one extra
      // pass over text already in memory. Embedded DDL is the common shape
      // for SQLite and for migrations written as code: the schema is a string
      // handed to the driver, not a .sql file the scanner would find.
      const typeorm = parseTypeOrm(content, relPath);
      const drizzle = parseDrizzle(content, relPath);
      const embedded = parseSqlTables(content, relPath);
      return { tables: [...typeorm, ...drizzle, ...embedded], plsql: [] };
    }
    case 'python':
      return { tables: parseDjango(content, relPath), plsql: [] };
    case 'go':
      return { tables: parseGorm(content, relPath), plsql: [] };
  }
}

/** scanPackagesDir reads .sql and .pks/.pkb files from a configured directory. */
async function scanPackagesDir(
  root: string,
  packagesDir: string,
): Promise<{ packages: PlSqlPackage[]; sources: string[] }> {
  const { readdir } = await import('node:fs/promises');
  const { isAbsolute, relative } = await import('node:path');

  const dir = isAbsolute(packagesDir) ? packagesDir : join(root, packagesDir);

  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true, recursive: true });
  } catch {
    // A misconfigured path is worth ignoring quietly here; the caller reports
    // an empty package list, which is the observable outcome either way.
    return { packages: [], sources: [] };
  }

  const packages: PlSqlPackage[] = [];
  const sources: string[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    if (!/\.(sql|pks|pkb|plsql|pls)$/i.test(entry.name)) {
      continue;
    }

    const full = join(entry.parentPath ?? dir, entry.name);
    const content = await readTextFile(full);
    if (content === undefined) {
      continue;
    }

    const relPath = relative(root, full);
    const found = parsePlSqlPackages(content, relPath);
    if (found.length > 0) {
      packages.push(...found);
      sources.push(relPath);
    }
  }

  return { packages, sources };
}

/**
 * resolveDialect settles on one database.
 *
 * Oracle syntax in the SQL outranks the manifests: a repository can keep a
 * driver dependency it no longer uses, but PL/SQL packages and VARCHAR2
 * columns only appear where Oracle is actually the target.
 */
function resolveDialect(
  packages: Parameters<typeof inferDialect>[0],
  sawOracle: boolean,
): Dialect {
  if (sawOracle) {
    return 'oracle';
  }
  return inferDialect(packages);
}

/**
 * findUsages records where the code reads from and writes to each table.
 *
 * This answers the question a foreign-key list cannot: which parts of the
 * application touch this table. Most code that uses a table does so without
 * any relationship being involved, so relationships alone leave the reader
 * with no idea what would break if the table changed.
 *
 * Matching is on SQL statements naming the table, not on the bare name: the
 * word "orders" appears in comments, variables and prose throughout a
 * codebase, and reporting all of those would bury the real call sites.
 */
async function findUsages(
  workspace: WorkspaceContext,
  tables: readonly Table[],
  maxFiles: number,
): Promise<void> {
  if (tables.length === 0) {
    return;
  }

  const byName = new Map<string, Table>();
  for (const table of tables) {
    byName.set(table.name.toLowerCase(), table);
  }

  // A table name may be quoted, bracketed or schema-qualified at the call
  // site even when it was declared bare.
  const names = [...byName.keys()].map(escapeRegExp).join('|');
  const statement = new RegExp(
    String.raw`\b(FROM|JOIN|INTO|UPDATE|DELETE\s+FROM|CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?|ALTER\s+TABLE|REFERENCES)\s+["'\`\[]?(?:\w+\.)?(${names})["'\`\]]?\b`,
    'gi',
  );

  const candidates = workspace.files.filter((f) => USAGE_EXTENSIONS.has(extname(f).toLowerCase()));

  let read = 0;
  for (const relPath of candidates) {
    if (read >= maxFiles) {
      break;
    }
    if (isTestPath(relPath)) {
      continue;
    }

    const content = await readTextFile(join(workspace.root, relPath));
    if (content === undefined) {
      continue;
    }
    read += 1;

    statement.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = statement.exec(content)) !== null) {
      const table = byName.get((match[2] as string).toLowerCase());
      if (!table) {
        continue;
      }

      const kind = usageKindOf(match[1] as string);
      const line = lineNumberOf(content, match.index);

      // The statement that declares the table is already reported as its
      // origin; repeating it as a usage adds a row that says nothing.
      if (kind === 'define' && relPath === table.source.file) {
        continue;
      }

      // One entry per file and kind: a query repeated in a loop is one place
      // in the code, not twenty.
      const already = table.usages.some((u) => u.file === relPath && u.kind === kind);
      if (already) {
        continue;
      }

      table.usages.push({ file: relPath, line, kind, excerpt: excerptAt(content, match.index) });
    }
  }

  for (const table of tables) {
    table.usages.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  }
}

/** Extensions worth scanning for SQL that names a table. */
const USAGE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.go',
  '.py',
  '.rb',
  '.java',
  '.cs',
  '.php',
  '.rs',
  '.sql',
  '.pks',
  '.pkb',
]);

function usageKindOf(keyword: string): UsageKind {
  const word = keyword.toUpperCase().replace(/\s+/g, ' ');
  if (word.startsWith('CREATE') || word.startsWith('ALTER')) {
    return 'define';
  }
  if (word.startsWith('DELETE')) {
    return 'delete';
  }
  if (word === 'INTO' || word === 'UPDATE') {
    return 'write';
  }
  if (word === 'REFERENCES') {
    return 'reference';
  }
  return 'read';
}

function lineNumberOf(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i += 1) {
    if (content[i] === '\n') {
      line += 1;
    }
  }
  return line;
}

/** excerptAt returns the statement around an offset, on one line. */
function excerptAt(content: string, offset: number): string {
  const start = content.lastIndexOf('\n', offset) + 1;
  const end = content.indexOf('\n', offset);
  const raw = content.slice(start, end === -1 ? content.length : end);
  const text = raw.replace(/\s+/g, ' ').trim();
  return text.length > 160 ? text.slice(0, 157) + '…' : text;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * linkReferences rewrites relation targets to the table names they resolve to.
 *
 * ORMs name the other side of a relation by its model class — `Customer`,
 * `Product` — while SQL names the table, `customers`. Left as they are, the
 * same entity appears twice in the schema: once as the table that exists and
 * once as a dangling name nothing declares, which then draws two unconnected
 * boxes in the diagram.
 *
 * A target that resolves to nothing is left untouched. It is a genuine fact
 * about the repository — a table declared somewhere this scan cannot see — and
 * rewriting it to a guess would turn a visible gap into a plausible error.
 */
function linkReferences(tables: readonly Table[]): void {
  const byName = new Map<string, string>();
  for (const table of tables) {
    byName.set(table.name.toLowerCase(), table.name);
  }

  /** resolve maps a declared target to a real table name, if one matches. */
  const resolve = (target: string): string | undefined => {
    const direct = byName.get(target.toLowerCase());
    if (direct) {
      return direct;
    }
    // Model classes are singular where table names are usually plural, and
    // the naming conventions differ per framework, so the likely spellings
    // are tried rather than assumed.
    for (const candidate of pluralCandidates(target)) {
      const found = byName.get(candidate);
      if (found) {
        return found;
      }
    }
    return undefined;
  };

  for (const table of tables) {
    for (const fk of table.foreignKeys) {
      const resolved = resolve(fk.referencesTable);
      if (resolved) {
        fk.referencesTable = resolved;
      }
    }
    for (const column of table.columns) {
      if (column.references) {
        const resolved = resolve(column.references.table);
        if (resolved) {
          column.references.table = resolved;
        }
      }
    }
  }
}

/** pluralCandidates lists the table names a model class might map to. */
function pluralCandidates(name: string): string[] {
  const lower = name.toLowerCase();
  const snake = lower.replace(/([a-z0-9])([A-Z])/g, '$1_$2');

  const candidates = new Set<string>([lower, snake]);
  for (const base of [lower, snake]) {
    candidates.add(`${base}s`);
    candidates.add(`${base}es`);
    if (base.endsWith('y')) {
      candidates.add(`${base.slice(0, -1)}ies`);
    }
    // A name already plural should also match its singular table.
    if (base.endsWith('s')) {
      candidates.add(base.slice(0, -1));
    }
  }
  return [...candidates];
}

/**
 * dedupeTables collapses the same table declared in several places.
 *
 * A migration directory rewrites the same CREATE TABLE across versions, and
 * the definition carrying the most columns is the one closest to the current
 * shape of the database.
 */
function dedupeTables(tables: readonly Table[]): Table[] {
  const best = new Map<string, Table>();

  for (const table of tables) {
    const key = `${table.schema ?? ''}.${table.name}`.toLowerCase();
    const existing = best.get(key);
    if (!existing || table.columns.length > existing.columns.length) {
      best.set(key, table);
    }
  }

  return [...best.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** dedupePackages merges specifications and bodies of the same package. */
function dedupePackages(packages: readonly PlSqlPackage[]): PlSqlPackage[] {
  const merged = new Map<string, PlSqlPackage>();

  for (const pkg of packages) {
    const key = pkg.name.toLowerCase();
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, { ...pkg });
      continue;
    }
    existing.hasBody = existing.hasBody || pkg.hasBody;
    if (pkg.routines.length > existing.routines.length) {
      existing.routines = pkg.routines;
      existing.source = pkg.source;
    }
  }

  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export { emptySchema };
