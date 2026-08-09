import { describe, expect, it } from 'vitest';
import {
  looksLikeOracle,
  parsePlSqlPackages,
  parseSqlTables,
  splitTopLevel,
  stripComments,
  unquoteIdentifier,
} from '../src/collectors/schema/sql';

describe('stripComments', () => {
  it('removes line comments', () => {
    expect(stripComments('SELECT 1; -- trailing\nSELECT 2;')).toBe('SELECT 1; \nSELECT 2;');
  });

  it('removes block comments but keeps line count', () => {
    const out = stripComments('A\n/* one\ntwo */\nB');
    expect(out).not.toContain('one');
    expect(out.split('\n')).toHaveLength(4);
  });

  it('leaves comment markers inside string literals alone', () => {
    const sql = "INSERT INTO t VALUES ('a -- not a comment');";
    expect(stripComments(sql)).toBe(sql);
  });

  it('handles escaped quotes inside literals', () => {
    const sql = "INSERT INTO t VALUES ('it''s -- fine');";
    expect(stripComments(sql)).toBe(sql);
  });
});

describe('unquoteIdentifier', () => {
  it.each([
    ['"users"', 'users'],
    ['`users`', 'users'],
    ['[users]', 'users'],
    ['users', 'users'],
    ['  users  ', 'users'],
  ])('unquotes %s', (input, expected) => {
    expect(unquoteIdentifier(input)).toBe(expected);
  });
});

describe('splitTopLevel', () => {
  it('ignores commas inside parentheses', () => {
    expect(splitTopLevel('a NUMERIC(10, 2), b INT')).toEqual(['a NUMERIC(10, 2)', 'b INT']);
  });

  it('ignores commas inside string literals', () => {
    expect(splitTopLevel("a TEXT DEFAULT 'x, y', b INT")).toEqual([
      "a TEXT DEFAULT 'x, y'",
      'b INT',
    ]);
  });
});

describe('parseSqlTables', () => {
  it('reads columns, types and nullability', () => {
    const [table] = parseSqlTables(
      `CREATE TABLE users (
         id SERIAL PRIMARY KEY,
         email VARCHAR(255) NOT NULL UNIQUE,
         bio TEXT,
         created_at TIMESTAMP NOT NULL DEFAULT now()
       );`,
      'schema.sql',
    );

    expect(table!.name).toBe('users');
    expect(table!.columns.map((c) => c.name)).toEqual(['id', 'email', 'bio', 'created_at']);

    const id = table!.columns[0]!;
    expect(id.primary).toBe(true);
    expect(id.nullable).toBe(false);

    const email = table!.columns[1]!;
    expect(email.type).toBe('VARCHAR(255)');
    expect(email.unique).toBe(true);
    expect(email.nullable).toBe(false);

    expect(table!.columns[2]!.nullable).toBe(true);
    expect(table!.columns[3]!.default).toBe('now()');
  });

  it('records the source file and line', () => {
    const [table] = parseSqlTables('\n\nCREATE TABLE t (id INT);', 'migrations/001.sql');
    expect(table!.source).toEqual({ file: 'migrations/001.sql', line: 3 });
  });

  it('reads a schema-qualified name', () => {
    const [table] = parseSqlTables('CREATE TABLE app.users (id INT);', 's.sql');
    expect(table!.schema).toBe('app');
    expect(table!.name).toBe('users');
  });

  it('handles IF NOT EXISTS and quoted names', () => {
    const [table] = parseSqlTables('CREATE TABLE IF NOT EXISTS "order items" (id INT);', 's.sql');
    expect(table!.name).toBe('order items');
  });

  it('reads an inline REFERENCES as a foreign key', () => {
    const [table] = parseSqlTables(
      'CREATE TABLE posts (id INT PRIMARY KEY, author_id INT REFERENCES users(id));',
      's.sql',
    );

    expect(table!.foreignKeys).toEqual([
      { columns: ['author_id'], referencesTable: 'users', referencesColumns: ['id'] },
    ]);
    expect(table!.columns[1]!.references).toEqual({ table: 'users', column: 'id' });
  });

  it('reads a table-level FOREIGN KEY constraint with its name', () => {
    const [table] = parseSqlTables(
      `CREATE TABLE posts (
         id INT,
         author_id INT,
         CONSTRAINT fk_author FOREIGN KEY (author_id) REFERENCES users (id)
       );`,
      's.sql',
    );

    expect(table!.foreignKeys[0]).toEqual({
      columns: ['author_id'],
      referencesTable: 'users',
      referencesColumns: ['id'],
      name: 'fk_author',
    });
  });

  it('reads a composite foreign key', () => {
    const [table] = parseSqlTables(
      `CREATE TABLE line_items (
         order_id INT,
         product_id INT,
         FOREIGN KEY (order_id, product_id) REFERENCES orders (id, product_id)
       );`,
      's.sql',
    );

    expect(table!.foreignKeys[0]!.columns).toEqual(['order_id', 'product_id']);
    expect(table!.foreignKeys[0]!.referencesColumns).toEqual(['id', 'product_id']);
  });

  it('applies a table-level PRIMARY KEY to its columns', () => {
    const [table] = parseSqlTables(
      'CREATE TABLE t (a INT, b INT, PRIMARY KEY (a, b));',
      's.sql',
    );
    expect(table!.columns.every((c) => c.primary)).toBe(true);
    expect(table!.columns.every((c) => !c.nullable)).toBe(true);
  });

  it('does not mark columns of a composite UNIQUE as individually unique', () => {
    const [table] = parseSqlTables(
      'CREATE TABLE t (a INT, b INT, UNIQUE (a, b));',
      's.sql',
    );
    expect(table!.columns.every((c) => !c.unique)).toBe(true);
  });

  it('does not mistake a constraint clause for a column', () => {
    const [table] = parseSqlTables(
      `CREATE TABLE t (
         id INT,
         CHECK (id > 0),
         UNIQUE (id)
       );`,
      's.sql',
    );
    expect(table!.columns.map((c) => c.name)).toEqual(['id']);
  });

  it('reads several tables from one file', () => {
    const tables = parseSqlTables(
      'CREATE TABLE a (id INT); CREATE TABLE b (id INT);',
      's.sql',
    );
    expect(tables.map((t) => t.name)).toEqual(['a', 'b']);
  });

  it('applies ALTER TABLE ADD COLUMN', () => {
    const [table] = parseSqlTables(
      'CREATE TABLE t (id INT); ALTER TABLE t ADD COLUMN email TEXT NOT NULL;',
      's.sql',
    );
    expect(table!.columns.map((c) => c.name)).toEqual(['id', 'email']);
    expect(table!.columns[1]!.nullable).toBe(false);
  });

  it('applies ALTER TABLE ADD CONSTRAINT FOREIGN KEY', () => {
    const [table] = parseSqlTables(
      `CREATE TABLE posts (id INT, author_id INT);
       ALTER TABLE posts ADD CONSTRAINT fk_author FOREIGN KEY (author_id) REFERENCES users (id);`,
      's.sql',
    );

    expect(table!.foreignKeys[0]).toMatchObject({
      columns: ['author_id'],
      referencesTable: 'users',
      name: 'fk_author',
    });
  });

  it('ignores an ALTER for a table it has never seen', () => {
    const tables = parseSqlTables('ALTER TABLE ghost ADD COLUMN x INT;', 's.sql');
    expect(tables).toEqual([]);
  });

  it('ignores commented-out DDL', () => {
    const tables = parseSqlTables('-- CREATE TABLE ghost (id INT);\nCREATE TABLE real (id INT);', 's.sql');
    expect(tables.map((t) => t.name)).toEqual(['real']);
  });

  it('parses Oracle types', () => {
    const [table] = parseSqlTables(
      `CREATE TABLE employees (
         id NUMBER(10) PRIMARY KEY,
         name VARCHAR2(100) NOT NULL,
         notes CLOB,
         hired DATE DEFAULT SYSDATE
       );`,
      'oracle.sql',
    );

    expect(table!.columns.map((c) => c.type)).toEqual([
      'NUMBER(10)',
      'VARCHAR2(100)',
      'CLOB',
      'DATE',
    ]);
    expect(table!.columns[3]!.default).toBe('SYSDATE');
  });

  it('parses MySQL backtick names', () => {
    const [table] = parseSqlTables(
      'CREATE TABLE `orders` (`id` INT AUTO_INCREMENT PRIMARY KEY, `total` DECIMAL(10,2));',
      'my.sql',
    );
    expect(table!.name).toBe('orders');
    expect(table!.columns.map((c) => c.name)).toEqual(['id', 'total']);
    expect(table!.columns[1]!.type).toBe('DECIMAL(10,2)');
  });

  it('keeps TIMESTAMP WITH TIME ZONE as one type', () => {
    const [table] = parseSqlTables(
      'CREATE TABLE t (at TIMESTAMP WITH TIME ZONE NOT NULL);',
      's.sql',
    );
    expect(table!.columns[0]!.type).toBe('TIMESTAMP WITH TIME ZONE');
    expect(table!.columns[0]!.nullable).toBe(false);
  });

  it('returns nothing for a file with no DDL', () => {
    expect(parseSqlTables('SELECT * FROM users;', 's.sql')).toEqual([]);
  });
});

describe('parsePlSqlPackages', () => {
  const spec = `
    CREATE OR REPLACE PACKAGE order_mgmt AS
      PROCEDURE place_order(p_customer_id IN NUMBER, p_total IN NUMBER, p_order_id OUT NUMBER);
      FUNCTION order_total(p_order_id IN NUMBER) RETURN NUMBER;
      PROCEDURE cancel_order(p_order_id IN NUMBER);
    END order_mgmt;
  `;

  it('reads the package name and routines', () => {
    const [pkg] = parsePlSqlPackages(spec, 'pkg.sql');
    expect(pkg!.name).toBe('order_mgmt');
    expect(pkg!.routines.map((r) => r.name)).toEqual([
      'place_order',
      'order_total',
      'cancel_order',
    ]);
  });

  it('distinguishes procedures from functions', () => {
    const [pkg] = parsePlSqlPackages(spec, 'pkg.sql');
    expect(pkg!.routines[0]!.kind).toBe('PROCEDURE');
    expect(pkg!.routines[1]!.kind).toBe('FUNCTION');
    expect(pkg!.routines[1]!.returns).toBe('NUMBER');
  });

  it('reads parameter names, types and modes', () => {
    const [pkg] = parsePlSqlPackages(spec, 'pkg.sql');
    expect(pkg!.routines[0]!.parameters).toEqual([
      { name: 'p_customer_id', type: 'NUMBER', mode: 'IN' },
      { name: 'p_total', type: 'NUMBER', mode: 'IN' },
      { name: 'p_order_id', type: 'NUMBER', mode: 'OUT' },
    ]);
  });

  it('reads IN OUT parameters', () => {
    const [pkg] = parsePlSqlPackages(
      'CREATE PACKAGE p AS PROCEDURE x(a IN OUT VARCHAR2); END;',
      'p.sql',
    );
    expect(pkg!.routines[0]!.parameters[0]!.mode).toBe('IN OUT');
  });

  it('strips a parameter default from the type', () => {
    const [pkg] = parsePlSqlPackages(
      'CREATE PACKAGE p AS PROCEDURE x(a IN NUMBER := 0); END;',
      'p.sql',
    );
    expect(pkg!.routines[0]!.parameters[0]!.type).toBe('NUMBER');
  });

  it('reports whether a body exists', () => {
    const withoutBody = parsePlSqlPackages(spec, 'pkg.sql');
    expect(withoutBody[0]!.hasBody).toBe(false);

    const withBody = parsePlSqlPackages(
      spec + '\nCREATE OR REPLACE PACKAGE BODY order_mgmt AS\n BEGIN NULL; END;',
      'pkg.sql',
    );
    expect(withBody[0]!.hasBody).toBe(true);
    expect(withBody).toHaveLength(1);
  });

  it('records a body whose specification is elsewhere', () => {
    const [pkg] = parsePlSqlPackages(
      'CREATE OR REPLACE PACKAGE BODY lonely AS BEGIN NULL; END;',
      'body.sql',
    );
    expect(pkg!.name).toBe('lonely');
    expect(pkg!.hasBody).toBe(true);
    expect(pkg!.routines).toEqual([]);
  });

  it('does not treat PACKAGE BODY as a specification', () => {
    const packages = parsePlSqlPackages(
      'CREATE PACKAGE BODY p AS BEGIN NULL; END;',
      'p.sql',
    );
    expect(packages).toHaveLength(1);
    expect(packages[0]!.name).toBe('p');
  });

  it('returns nothing when there are no packages', () => {
    expect(parsePlSqlPackages('CREATE TABLE t (id INT);', 's.sql')).toEqual([]);
  });
});

describe('looksLikeOracle', () => {
  it.each([
    'CREATE TABLE t (a VARCHAR2(10));',
    'SELECT SYSDATE FROM DUAL;',
    'CREATE OR REPLACE PACKAGE p AS END;',
    'CREATE SEQUENCE s;',
  ])('detects Oracle syntax in %s', (sql) => {
    expect(looksLikeOracle(sql)).toBe(true);
  });

  it('does not flag plain PostgreSQL', () => {
    expect(looksLikeOracle('CREATE TABLE t (a TEXT, b TIMESTAMPTZ DEFAULT now());')).toBe(false);
  });
});
