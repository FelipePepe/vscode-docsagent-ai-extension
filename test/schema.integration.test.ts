import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { collectWorkspace } from '../src/collectors/workspace';
import { collectSchema, findReferencingTables, findTable } from '../src/collectors/schema';

describe('collectSchema', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'docsagent-schema-'));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const write = (relPath: string, content: string) => {
    const full = join(dir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  };

  const collect = async (options = {}) => {
    const workspace = await collectWorkspace(dir);
    return collectSchema(workspace, options);
  };

  it('returns an empty schema for a repository with no persistence', async () => {
    write('src/index.ts', 'export const x = 1;\n');
    const schema = await collect();
    expect(schema.tables).toEqual([]);
    expect(schema.plsqlPackages).toEqual([]);
    expect(schema.dialect).toBe('unknown');
  });

  it('finds tables in SQL migrations', async () => {
    write('migrations/001_users.sql', 'CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT);');
    write('migrations/002_posts.sql', 'CREATE TABLE posts (id SERIAL PRIMARY KEY, author_id INT REFERENCES users(id));');
    write('package.json', JSON.stringify({ dependencies: { pg: '^8.0.0' } }));

    const schema = await collect();
    expect(schema.tables.map((t) => t.name)).toEqual(['posts', 'users']);
    expect(schema.dialect).toBe('postgresql');
    expect(schema.sources).toEqual(['migrations/001_users.sql', 'migrations/002_posts.sql']);
  });

  it('finds tables declared in Prisma', async () => {
    write('prisma/schema.prisma', 'model User {\n  id Int @id\n  email String\n}');
    write('package.json', JSON.stringify({ dependencies: { '@prisma/client': '^5.0.0' } }));

    const schema = await collect();
    expect(schema.tables.map((t) => t.name)).toEqual(['User']);
  });

  it('combines SQL and ORM declarations', async () => {
    write('db/schema.sql', 'CREATE TABLE audit_log (id SERIAL PRIMARY KEY);');
    write('src/entities/user.entity.ts', "@Entity('users')\nexport class User {\n  @PrimaryGeneratedColumn()\n  id: number;\n}");

    const schema = await collect();
    expect(schema.tables.map((t) => t.name).sort()).toEqual(['audit_log', 'users']);
  });

  it('keeps the richest definition when a table is declared twice', async () => {
    write('migrations/001.sql', 'CREATE TABLE users (id INT);');
    write('migrations/002.sql', 'CREATE TABLE users (id INT, email TEXT, name TEXT);');

    const schema = await collect();
    expect(schema.tables).toHaveLength(1);
    expect(schema.tables[0]!.columns.map((c) => c.name)).toEqual(['id', 'email', 'name']);
  });

  it('detects Oracle from its SQL syntax even without a driver dependency', async () => {
    write('db/tables.sql', 'CREATE TABLE employees (id NUMBER(10) PRIMARY KEY, name VARCHAR2(100));');

    const schema = await collect();
    expect(schema.dialect).toBe('oracle');
  });

  it('lets Oracle syntax outrank a stale manifest dependency', async () => {
    write('package.json', JSON.stringify({ dependencies: { pg: '^8.0.0' } }));
    write('db/pkg.sql', 'CREATE OR REPLACE PACKAGE p AS PROCEDURE go; END;');

    const schema = await collect();
    expect(schema.dialect).toBe('oracle');
  });

  it('finds PL/SQL packages inside the tree', async () => {
    write(
      'db/packages/order_mgmt.sql',
      'CREATE OR REPLACE PACKAGE order_mgmt AS\n  PROCEDURE place(p IN NUMBER);\nEND;',
    );

    const schema = await collect();
    expect(schema.plsqlPackages.map((p) => p.name)).toEqual(['order_mgmt']);
    expect(schema.plsqlPackages[0]!.routines.map((r) => r.name)).toEqual(['place']);
  });

  it('reads Oracle .pks and .pkb files, not only .sql', async () => {
    // Oracle tooling names the specification .pks and the body .pkb. A
    // scanner limited to .sql finds no packages at all in such a repository.
    write('db/packages/order_mgmt.pks', 'CREATE OR REPLACE PACKAGE order_mgmt AS\n  PROCEDURE place(p IN NUMBER);\nEND;');
    write('db/packages/order_mgmt.pkb', 'CREATE OR REPLACE PACKAGE BODY order_mgmt AS BEGIN NULL; END;');

    const schema = await collect();
    expect(schema.plsqlPackages.map((p) => p.name)).toEqual(['order_mgmt']);
    expect(schema.plsqlPackages[0]!.hasBody).toBe(true);
    expect(schema.plsqlPackages[0]!.routines.map((r) => r.name)).toEqual(['place']);
    expect(schema.dialect).toBe('oracle');
  });

  it('merges a package specification with its body from another file', async () => {
    write('db/spec.sql', 'CREATE PACKAGE p AS PROCEDURE go; END;');
    write('db/body.sql', 'CREATE PACKAGE BODY p AS BEGIN NULL; END;');

    const schema = await collect();
    expect(schema.plsqlPackages).toHaveLength(1);
    expect(schema.plsqlPackages[0]!.hasBody).toBe(true);
    expect(schema.plsqlPackages[0]!.routines).toHaveLength(1);
  });

  it('reads an out-of-tree packages directory when configured', async () => {
    // node_modules is skipped by the workspace walk, which makes it a good
    // stand-in for a directory the scanner would never reach on its own.
    write('node_modules/legacy/pkg.pks', 'CREATE PACKAGE legacy_api AS PROCEDURE run; END;');

    const withoutSetting = await collect();
    expect(withoutSetting.plsqlPackages).toEqual([]);

    const withSetting = await collect({ packagesDir: 'node_modules/legacy' });
    expect(withSetting.plsqlPackages.map((p) => p.name)).toEqual(['legacy_api']);
    expect(withSetting.dialect).toBe('oracle');
  });

  it('ignores a packages directory that does not exist', async () => {
    write('src/a.ts', 'export const a = 1;');
    const schema = await collect({ packagesDir: 'nowhere' });
    expect(schema.plsqlPackages).toEqual([]);
  });

  it('finds a driver declared in a workspace package rather than the root', async () => {
    // A monorepo keeps its driver in backend/package.json. Reading only the
    // root reports such a repository as having no database at all.
    write('package.json', JSON.stringify({ name: 'monorepo', private: true }));
    write(
      'backend/package.json',
      JSON.stringify({ dependencies: { 'better-sqlite3': '^13.0.0', express: '^4.19.0' } }),
    );

    const schema = await collect();
    expect(schema.packages.map((p) => p.name)).toEqual(['better-sqlite3']);
    expect(schema.packages[0]!.file).toBe('backend/package.json');
    expect(schema.dialect).toBe('sqlite');
  });

  it('finds a schema embedded in application code', async () => {
    // SQLite schemas are usually a string handed to the driver at startup,
    // not a .sql file. A scanner that only reads .sql finds nothing here.
    write(
      'backend/src/db.js',
      `export function migrate(db) {
         db.exec(\`
           CREATE TABLE IF NOT EXISTS bookmarks (
             id INTEGER PRIMARY KEY AUTOINCREMENT,
             url TEXT NOT NULL UNIQUE,
             title TEXT,
             interesting INTEGER DEFAULT 0
           );
         \`);
       }`,
    );

    const schema = await collect();
    expect(schema.tables.map((t) => t.name)).toEqual(['bookmarks']);
    expect(schema.tables[0]!.columns.map((c) => c.name)).toEqual([
      'id',
      'url',
      'title',
      'interesting',
    ]);
    expect(schema.tables[0]!.columns[1]!.unique).toBe(true);
  });

  it('ignores schema declared in test fixtures', async () => {
    // A parser test declares tables that exist in no database. Counting them
    // turns the database document into a description of the test suite.
    write('db/schema.sql', 'CREATE TABLE real_table (id INT);');
    write('test/fixtures/schema.sql', 'CREATE TABLE fixture_table (id INT);');
    write('src/db.test.ts', "@Entity('spec_table')\nexport class Spec { @PrimaryGeneratedColumn() id: number; }");

    const schema = await collect();
    expect(schema.tables.map((t) => t.name)).toEqual(['real_table']);
  });

  it('does not parse unrelated TypeScript', async () => {
    write('src/components/Button.tsx', 'export const Button = () => null;');
    const schema = await collect();
    expect(schema.tables).toEqual([]);
  });

  it('resolves an ORM model name to the SQL table it refers to', async () => {
    // TypeORM names the other side of a relation by its class, "Customer",
    // while the migration creates "customers". Without resolution the schema
    // holds two entities for one table.
    write('db/schema.sql', 'CREATE TABLE customers (id INT PRIMARY KEY);');
    write(
      'src/entities/invoice.entity.ts',
      `@Entity('invoices')
       export class Invoice {
         @PrimaryGeneratedColumn()
         id: number;

         @ManyToOne(() => Customer)
         @JoinColumn({ name: 'customer_id' })
         customer: Customer;
       }`,
    );

    const schema = await collect();
    const invoices = findTable(schema, 'invoices')!;
    expect(invoices.foreignKeys[0]!.referencesTable).toBe('customers');
    expect(findReferencingTables(schema, 'customers').map((t) => t.name)).toEqual(['invoices']);
  });

  it('leaves an unresolvable reference as declared', async () => {
    // The target may be a table this scan cannot see. Rewriting it to a guess
    // would turn a visible gap into a plausible-looking error.
    write(
      'src/entities/a.entity.ts',
      `@Entity('a')
       export class A {
         @ManyToOne(() => Elsewhere)
         @JoinColumn({ name: 'elsewhere_id' })
         elsewhere: Elsewhere;
       }`,
    );

    const schema = await collect();
    expect(findTable(schema, 'a')!.foreignKeys[0]!.referencesTable).toBe('Elsewhere');
  });

  it('records which code reads from and writes to each table', async () => {
    // The question a foreign-key list cannot answer: which parts of the
    // application touch this table, and would break if it changed.
    write('db/schema.sql', 'CREATE TABLE bookmarks (id INTEGER PRIMARY KEY, url TEXT);');
    write('src/list.js', 'export const all = () => db.prepare("SELECT * FROM bookmarks").all();');
    write('src/save.js', 'db.prepare("INSERT INTO bookmarks (url) VALUES (?)").run(url);');
    write('src/purge.js', 'db.prepare("DELETE FROM bookmarks WHERE id = ?").run(id);');
    write('src/unrelated.js', '// the word bookmarks appears here but no query does');

    const schema = await collect();
    const table = findTable(schema, 'bookmarks')!;

    expect(table.usages.map((u) => `${u.file}:${u.kind}`)).toEqual([
      'src/list.js:read',
      'src/purge.js:delete',
      'src/save.js:write',
    ]);
    expect(table.usages[0]!.excerpt).toContain('SELECT * FROM bookmarks');
    expect(table.usages[0]!.line).toBe(1);
  });

  it('does not report a bare mention of the table name as a usage', async () => {
    // "orders" appears in comments, variables and prose throughout a
    // codebase; reporting all of them would bury the real call sites.
    write('db/schema.sql', 'CREATE TABLE orders (id INT);');
    write('src/notes.js', 'const orders = [];\n// orders are processed nightly\nexport { orders };');

    const schema = await collect();
    expect(findTable(schema, 'orders')!.usages).toEqual([]);
  });

  it('records one usage per file and operation, not per occurrence', async () => {
    // A query inside a loop is one place in the code, not twenty.
    write('db/schema.sql', 'CREATE TABLE items (id INT);');
    write(
      'src/repeat.js',
      ['db.prepare("SELECT * FROM items").all();', 'db.prepare("SELECT id FROM items").all();'].join(
        '\n',
      ),
    );

    const schema = await collect();
    expect(findTable(schema, 'items')!.usages).toHaveLength(1);
  });

  it('ignores usages in test files', async () => {
    write('db/schema.sql', 'CREATE TABLE users (id INT);');
    write('src/real.js', 'db.prepare("SELECT * FROM users").all();');
    write('test/users.test.js', 'db.prepare("SELECT * FROM users").all();');

    const schema = await collect();
    expect(findTable(schema, 'users')!.usages.map((u) => u.file)).toEqual(['src/real.js']);
  });

  it('answers which tables reference a given table', async () => {
    write(
      'db/schema.sql',
      `CREATE TABLE users (id SERIAL PRIMARY KEY);
       CREATE TABLE posts (id SERIAL PRIMARY KEY, author_id INT REFERENCES users(id));
       CREATE TABLE comments (id SERIAL PRIMARY KEY, author_id INT REFERENCES users(id));
       CREATE TABLE tags (id SERIAL PRIMARY KEY);`,
    );

    const schema = await collect();
    const referencing = findReferencingTables(schema, 'users');
    expect(referencing.map((t) => t.name).sort()).toEqual(['comments', 'posts']);

    expect(findReferencingTables(schema, 'tags')).toEqual([]);
  });

  it('finds a table by name regardless of case', async () => {
    write('db/schema.sql', 'CREATE TABLE Users (id INT);');
    const schema = await collect();
    expect(findTable(schema, 'users')?.name).toBe('Users');
    expect(findTable(schema, 'missing')).toBeUndefined();
  });

  it('records where each table was declared', async () => {
    write('migrations/001_users.sql', '\nCREATE TABLE users (id INT);');
    const schema = await collect();
    expect(schema.tables[0]!.source).toEqual({ file: 'migrations/001_users.sql', line: 2 });
    expect(schema.tables[0]!.origin).toBe('sql');
  });
});
