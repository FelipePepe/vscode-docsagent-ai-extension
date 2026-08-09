import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectPackages, inferDialect } from '../src/collectors/packages';

describe('packages collector', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'docsagent-pkg-'));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const write = (name: string, content: string) =>
    writeFileSync(join(dir, name), content, 'utf8');

  it('finds Oracle driver and ORM in package.json', async () => {
    write(
      'package.json',
      JSON.stringify({
        dependencies: { oracledb: '^6.3.0', typeorm: '^0.3.20', express: '^4.19.0' },
      }),
    );

    const found = await collectPackages(dir);
    expect(found.map((p) => p.name).sort()).toEqual(['oracledb', 'typeorm']);
    expect(found.find((p) => p.name === 'oracledb')?.dialect).toBe('oracle');
    expect(found.find((p) => p.name === 'typeorm')?.kind).toBe('orm');
  });

  it('ignores dependencies it does not recognise', async () => {
    write('package.json', JSON.stringify({ dependencies: { lodash: '^4.0.0' } }));
    expect(await collectPackages(dir)).toEqual([]);
  });

  it('does not match a package by substring', async () => {
    // pg-boss is a job queue. Treating it as the pg driver would report a
    // PostgreSQL database that the repository may not have.
    write('package.json', JSON.stringify({ dependencies: { 'pg-boss': '^9.0.0' } }));
    expect(await collectPackages(dir)).toEqual([]);
  });

  it('reads devDependencies too', async () => {
    write('package.json', JSON.stringify({ devDependencies: { prisma: '^5.0.0' } }));
    const found = await collectPackages(dir);
    expect(found.map((p) => p.name)).toEqual(['prisma']);
  });

  it('survives a malformed package.json', async () => {
    write('package.json', '{ this is not json');
    expect(await collectPackages(dir)).toEqual([]);
  });

  it('reads a go.mod require block', async () => {
    write(
      'go.mod',
      [
        'module example.com/app',
        '',
        'go 1.24',
        '',
        'require (',
        '\tgithub.com/godror/godror v0.44.0',
        '\tgorm.io/gorm v1.25.0',
        '\tgithub.com/spf13/cobra v1.8.0',
        ')',
      ].join('\n'),
    );

    const found = await collectPackages(dir);
    expect(found.map((p) => p.name).sort()).toEqual([
      'github.com/godror/godror',
      'gorm.io/gorm',
    ]);
    expect(found.find((p) => p.name === 'github.com/godror/godror')?.version).toBe('v0.44.0');
  });

  it('reads a single-line go.mod require', async () => {
    write('go.mod', 'module x\n\nrequire github.com/lib/pq v1.10.9\n');
    const found = await collectPackages(dir);
    expect(found.map((p) => p.name)).toEqual(['github.com/lib/pq']);
  });

  it('reads requirements.txt with version specifiers', async () => {
    write(
      'requirements.txt',
      ['# comment', 'cx_Oracle==8.3.0', 'sqlalchemy>=2.0', '-r other.txt', 'requests==2.31.0'].join(
        '\n',
      ),
    );

    const found = await collectPackages(dir);
    expect(found.map((p) => p.name).sort()).toEqual(['cx_Oracle', 'sqlalchemy']);
    expect(found.find((p) => p.name === 'cx_Oracle')?.version).toBe('==8.3.0');
  });

  it('reads pyproject dependencies', async () => {
    write(
      'pyproject.toml',
      [
        '[tool.poetry.dependencies]',
        'python = "^3.12"',
        'psycopg2 = "^2.9"',
        'alembic = "^1.13"',
      ].join('\n'),
    );

    const found = await collectPackages(dir);
    expect(found.map((p) => p.name).sort()).toEqual(['alembic', 'psycopg2']);
  });

  it('combines manifests from several ecosystems', async () => {
    write('package.json', JSON.stringify({ dependencies: { pg: '^8.0.0' } }));
    write('go.mod', 'module x\n\nrequire gorm.io/gorm v1.25.0\n');

    const found = await collectPackages(dir);
    expect(found.map((p) => p.file).sort()).toEqual(['go.mod', 'package.json']);
  });

  it('returns nothing when there is no manifest at all', async () => {
    expect(await collectPackages(dir)).toEqual([]);
  });
});

describe('inferDialect', () => {
  it('prefers a driver over an ORM', async () => {
    const dialect = inferDialect([
      { name: 'typeorm', version: '0.3', file: 'package.json', kind: 'orm' },
      { name: 'oracledb', version: '6', file: 'package.json', kind: 'driver', dialect: 'oracle' },
    ]);
    expect(dialect).toBe('oracle');
  });

  it('falls back to any package carrying a dialect', () => {
    const dialect = inferDialect([
      { name: 'mongoose', version: '8', file: 'package.json', kind: 'orm', dialect: 'mongodb' },
    ]);
    expect(dialect).toBe('mongodb');
  });

  it('reports unknown when nothing implies a database', () => {
    expect(inferDialect([])).toBe('unknown');
    expect(
      inferDialect([{ name: 'knex', version: '3', file: 'package.json', kind: 'orm' }]),
    ).toBe('unknown');
  });
});
