import { join } from 'node:path';
import { readTextFile } from './workspace';

/** PackageKind is the role a dependency plays. */
export type PackageKind = 'driver' | 'orm' | 'migration' | 'dependency';

/** PackageRef is one declared dependency. */
export interface PackageRef {
  name: string;
  version: string;
  /** Manifest it was declared in, relative to the repository root. */
  file: string;
  kind: PackageKind;
  /** Database dialect this package implies, when it implies one. */
  dialect?: Dialect;
}

/** Dialect is the database a repository talks to. */
export type Dialect = 'postgresql' | 'mysql' | 'sqlite' | 'oracle' | 'mssql' | 'mongodb' | 'unknown';

/**
 * Packages that reveal which database is in use, and in what role.
 *
 * Matching is by exact package name: a substring match turns `pg-boss`, a job
 * queue, into evidence of PostgreSQL, and `sqlite-parser` into evidence of an
 * SQLite database that may not exist.
 */
const KNOWN: ReadonlyMap<string, { kind: PackageKind; dialect?: Dialect }> = new Map([
  // Node — drivers
  ['oracledb', { kind: 'driver', dialect: 'oracle' }],
  ['pg', { kind: 'driver', dialect: 'postgresql' }],
  ['postgres', { kind: 'driver', dialect: 'postgresql' }],
  ['mysql', { kind: 'driver', dialect: 'mysql' }],
  ['mysql2', { kind: 'driver', dialect: 'mysql' }],
  ['better-sqlite3', { kind: 'driver', dialect: 'sqlite' }],
  ['sqlite3', { kind: 'driver', dialect: 'sqlite' }],
  ['tedious', { kind: 'driver', dialect: 'mssql' }],
  ['mssql', { kind: 'driver', dialect: 'mssql' }],
  ['mongodb', { kind: 'driver', dialect: 'mongodb' }],
  // Node — ORMs
  ['typeorm', { kind: 'orm' }],
  ['prisma', { kind: 'orm' }],
  ['@prisma/client', { kind: 'orm' }],
  ['sequelize', { kind: 'orm' }],
  ['drizzle-orm', { kind: 'orm' }],
  ['knex', { kind: 'orm' }],
  ['mikro-orm', { kind: 'orm' }],
  ['@mikro-orm/core', { kind: 'orm' }],
  ['mongoose', { kind: 'orm', dialect: 'mongodb' }],
  // Node — migrations
  ['node-pg-migrate', { kind: 'migration', dialect: 'postgresql' }],
  ['db-migrate', { kind: 'migration' }],
  ['umzug', { kind: 'migration' }],
  // Go — drivers
  ['github.com/godror/godror', { kind: 'driver', dialect: 'oracle' }],
  ['github.com/sijms/go-ora', { kind: 'driver', dialect: 'oracle' }],
  ['github.com/sijms/go-ora/v2', { kind: 'driver', dialect: 'oracle' }],
  ['github.com/mattn/go-oci8', { kind: 'driver', dialect: 'oracle' }],
  ['github.com/lib/pq', { kind: 'driver', dialect: 'postgresql' }],
  ['github.com/jackc/pgx', { kind: 'driver', dialect: 'postgresql' }],
  ['github.com/jackc/pgx/v5', { kind: 'driver', dialect: 'postgresql' }],
  ['github.com/go-sql-driver/mysql', { kind: 'driver', dialect: 'mysql' }],
  ['github.com/mattn/go-sqlite3', { kind: 'driver', dialect: 'sqlite' }],
  ['modernc.org/sqlite', { kind: 'driver', dialect: 'sqlite' }],
  ['go.mongodb.org/mongo-driver', { kind: 'driver', dialect: 'mongodb' }],
  // Go — ORMs
  ['gorm.io/gorm', { kind: 'orm' }],
  ['gorm.io/driver/postgres', { kind: 'driver', dialect: 'postgresql' }],
  ['gorm.io/driver/mysql', { kind: 'driver', dialect: 'mysql' }],
  ['gorm.io/driver/sqlite', { kind: 'driver', dialect: 'sqlite' }],
  ['entgo.io/ent', { kind: 'orm' }],
  ['github.com/jmoiron/sqlx', { kind: 'orm' }],
  // Go — migrations
  ['github.com/golang-migrate/migrate/v4', { kind: 'migration' }],
  ['github.com/pressly/goose/v3', { kind: 'migration' }],
  // Python — drivers
  ['cx_Oracle', { kind: 'driver', dialect: 'oracle' }],
  ['oracledb-python', { kind: 'driver', dialect: 'oracle' }],
  ['psycopg2', { kind: 'driver', dialect: 'postgresql' }],
  ['psycopg2-binary', { kind: 'driver', dialect: 'postgresql' }],
  ['psycopg', { kind: 'driver', dialect: 'postgresql' }],
  ['asyncpg', { kind: 'driver', dialect: 'postgresql' }],
  ['pymysql', { kind: 'driver', dialect: 'mysql' }],
  ['mysqlclient', { kind: 'driver', dialect: 'mysql' }],
  ['pymongo', { kind: 'driver', dialect: 'mongodb' }],
  // Python — ORMs
  ['sqlalchemy', { kind: 'orm' }],
  ['django', { kind: 'orm' }],
  ['peewee', { kind: 'orm' }],
  ['tortoise-orm', { kind: 'orm' }],
  // Python — migrations
  ['alembic', { kind: 'migration' }],
]);

/**
 * collectPackages reads the manifests and reports the dependencies that say
 * something about persistence.
 *
 * Only recognised packages are returned. A full dependency dump would be
 * longer than the documents themselves and would tell the model nothing it can
 * act on.
 */
export async function collectPackages(
  root: string,
  manifests: readonly string[] = [],
): Promise<PackageRef[]> {
  const found: PackageRef[] = [];

  // The root manifest is read whether or not the caller listed it, so a
  // caller with no file list still gets the common single-package layout.
  const paths = new Set<string>([
    'package.json',
    'go.mod',
    'requirements.txt',
    'pyproject.toml',
    ...manifests,
  ]);

  for (const relPath of paths) {
    const name = relPath.split('/').at(-1);
    switch (name) {
      case 'package.json':
        found.push(...(await fromPackageJson(root, relPath)));
        break;
      case 'go.mod':
        found.push(...(await fromGoMod(root, relPath)));
        break;
      case 'requirements.txt':
        found.push(...(await fromRequirements(root, relPath)));
        break;
      case 'pyproject.toml':
        found.push(...(await fromPyProject(root, relPath)));
        break;
      default:
        break;
    }
  }

  return dedupe(found);
}

async function fromPackageJson(root: string, relPath: string): Promise<PackageRef[]> {
  const raw = await readTextFile(join(root, relPath));
  if (!raw) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // A malformed manifest is the repository's problem to fix; documenting the
    // rest of it is still useful.
    return [];
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return [];
  }

  const manifest = parsed as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

  const out: PackageRef[] = [];
  for (const section of [manifest.dependencies, manifest.devDependencies]) {
    for (const [name, version] of Object.entries(section ?? {})) {
      const known = KNOWN.get(name);
      if (known) {
        out.push({
          name,
          version: String(version),
          file: relPath,
          kind: known.kind,
          ...(known.dialect ? { dialect: known.dialect } : {}),
        });
      }
    }
  }
  return out;
}

async function fromGoMod(root: string, relPath: string): Promise<PackageRef[]> {
  const raw = await readTextFile(join(root, relPath));
  if (!raw) {
    return [];
  }

  const out: PackageRef[] = [];
  for (const line of raw.split('\n')) {
    // Both `require path v1.2.3` and the indented form inside a require block
    // reduce to the same two leading tokens once the keyword is dropped.
    const cleaned = line.trim().replace(/^require\s+/, '');
    const match = /^([^\s()]+)\s+(v[^\s/]+)/.exec(cleaned);
    if (!match) {
      continue;
    }
    const [, name, version] = match as unknown as [string, string, string];
    const known = KNOWN.get(name);
    if (known) {
      out.push({
        name,
        version,
        file: relPath,
        kind: known.kind,
        ...(known.dialect ? { dialect: known.dialect } : {}),
      });
    }
  }
  return out;
}

async function fromRequirements(root: string, relPath: string): Promise<PackageRef[]> {
  const raw = await readTextFile(join(root, relPath));
  if (!raw) {
    return [];
  }

  const out: PackageRef[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith('-')) {
      continue;
    }
    const match = /^([A-Za-z0-9._-]+)\s*([<>=!~]=?\s*[^\s;]+)?/.exec(trimmed);
    if (!match) {
      continue;
    }
    const name = match[1] as string;
    const known = KNOWN.get(name) ?? KNOWN.get(name.toLowerCase());
    if (known) {
      out.push({
        name,
        version: (match[2] ?? '').trim() || '*',
        file: relPath,
        kind: known.kind,
        ...(known.dialect ? { dialect: known.dialect } : {}),
      });
    }
  }
  return out;
}

async function fromPyProject(root: string, relPath: string): Promise<PackageRef[]> {
  const raw = await readTextFile(join(root, relPath));
  if (!raw) {
    return [];
  }

  const out: PackageRef[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    // Covers both `name = "^1.0"` under [tool.poetry.dependencies] and the
    // quoted `"name>=1.0",` entries of PEP 621 dependency arrays.
    const match = /^"?([A-Za-z0-9._-]+)"?\s*(?:=\s*"([^"]+)"|[<>=!~]=?\s*([^",\s]+))/.exec(trimmed);
    if (!match) {
      continue;
    }
    const name = match[1] as string;
    const known = KNOWN.get(name) ?? KNOWN.get(name.toLowerCase());
    if (known) {
      out.push({
        name,
        version: match[2] ?? match[3] ?? '*',
        file: relPath,
        kind: known.kind,
        ...(known.dialect ? { dialect: known.dialect } : {}),
      });
    }
  }
  return out;
}

function dedupe(refs: readonly PackageRef[]): PackageRef[] {
  const seen = new Map<string, PackageRef>();
  for (const ref of refs) {
    const key = `${ref.file}::${ref.name}`;
    if (!seen.has(key)) {
      seen.set(key, ref);
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * inferDialect picks the database a repository most likely uses.
 *
 * Drivers outrank ORMs because an ORM name says how the code talks to a
 * database, not which one: a TypeORM project is Postgres or Oracle depending
 * entirely on the driver sitting next to it.
 */
export function inferDialect(packages: readonly PackageRef[]): Dialect {
  const drivers = packages.filter((p) => p.kind === 'driver' && p.dialect);
  if (drivers.length > 0) {
    return drivers[0]!.dialect!;
  }
  const any = packages.find((p) => p.dialect);
  return any?.dialect ?? 'unknown';
}
