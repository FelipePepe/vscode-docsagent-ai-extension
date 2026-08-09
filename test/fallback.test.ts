import { describe, expect, it } from 'vitest';
import { renderFallback } from '../src/core/fallback';
import { allDocTypes } from '../src/core/docTypes';
import { makeContext, makeGit } from './helpers/context';

describe('renderFallback', () => {
  it('produces something for every document type', () => {
    const context = makeContext();
    for (const docType of allDocTypes()) {
      const output = renderFallback(docType.id, context);
      expect(output.startsWith('# ')).toBe(true);
      expect(output).toContain('demo');
    }
  });

  it('says the document was produced without a model', () => {
    expect(renderFallback('readme', makeContext())).toContain('without a language model');
  });

  it('renders an ER diagram from the schema', () => {
    const context = makeContext({
      schema: {
        dialect: 'postgresql',
        packages: [],
        plsqlPackages: [],
        sources: ['db/schema.sql'],
        tables: [
          {
            name: 'users',
            columns: [{ name: 'id', type: 'int', primary: true, unique: true, nullable: false }],
            foreignKeys: [],
            source: { file: 'db/schema.sql', line: 1 },
            origin: 'sql',
            usages: [],
          },
          {
            name: 'orders',
            columns: [
              { name: 'id', type: 'int', primary: true, unique: true, nullable: false },
              {
                name: 'user_id',
                type: 'int',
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

    const output = renderFallback('database', context);
    expect(output).toContain('```mermaid');
    expect(output).toContain('erDiagram');
    expect(output).toContain('users ||--o{ orders');
    expect(output).toContain('**Referenced by:** `orders`');
  });

  it('includes a table that has no relationships at all', () => {
    const context = makeContext({
      schema: {
        dialect: 'sqlite',
        packages: [],
        plsqlPackages: [],
        sources: [],
        tables: [
          {
            name: 'settings',
            columns: [{ name: 'k', type: 'text', primary: true, unique: true, nullable: false }],
            foreignKeys: [],
            source: { file: 'db.sql', line: 1 },
            origin: 'sql',
            usages: [],
          },
        ],
      },
    });

    const output = renderFallback('database', context);
    expect(output).toContain('settings {');
  });

  it('normalises a quoted table name for Mermaid', () => {
    const context = makeContext({
      schema: {
        dialect: 'postgresql',
        packages: [],
        plsqlPackages: [],
        sources: [],
        tables: [
          {
            name: 'order items',
            columns: [],
            foreignKeys: [
              { columns: ['o'], referencesTable: 'orders', referencesColumns: ['id'] },
            ],
            source: { file: 'db.sql', line: 1 },
            origin: 'sql',
            usages: [],
          },
        ],
      },
    });

    const output = renderFallback('database', context);
    // A space would break the diagram; the identifier is normalised while the
    // heading keeps the real name.
    expect(output).toContain('orders ||--o{ order_items');
    expect(output).toContain('### `order items`');
  });

  it('reduces the database document to one sentence when there is no database', () => {
    // The failure this prevents: a repository with no schema receiving four
    // hundred words of hedged prose about the database it might have had.
    const output = renderFallback('database', makeContext());
    expect(output).toContain('# Database: demo');
    expect(output).toContain('nothing to document here');
    expect(output).not.toContain('## Overview');
    expect(output).not.toContain('## Access patterns');
    expect(output).not.toContain('## Entity relationships');
    expect(output.length).toBeLessThan(200);
  });

  it('keeps the same headings as the written version', () => {
    // Both paths render from one template, so a reader meets the same
    // structure whether or not a model was involved.
    const context = makeContext({
      schema: {
        dialect: 'postgresql',
        packages: [],
        plsqlPackages: [],
        sources: ['db.sql'],
        tables: [
          {
            name: 'users',
            columns: [{ name: 'id', type: 'int', primary: true, unique: true, nullable: false }],
            foreignKeys: [],
            source: { file: 'db.sql', line: 1 },
            origin: 'sql',
            usages: [],
          },
        ],
      },
    });

    const output = renderFallback('database', context);
    expect(output).toContain('## Overview');
    expect(output).toContain('## Entity relationships');
    expect(output).toContain('## Tables');
    expect(output).toContain('## Relationships');
  });

  it('names what a prose section would have covered', () => {
    // A section needing a model is announced rather than silently dropped,
    // so the reader can see what the written version adds.
    expect(renderFallback('architecture', makeContext())).toContain('Needs a language model');
  });

  it('renders stored packages', () => {
    const context = makeContext({
      schema: {
        dialect: 'oracle',
        tables: [],
        packages: [],
        sources: [],
        plsqlPackages: [
          {
            name: 'order_mgmt',
            hasBody: false,
            source: { file: 'db/pkg.sql', line: 3 },
            routines: [
              {
                name: 'total',
                kind: 'FUNCTION',
                parameters: [{ name: 'p_id', type: 'NUMBER', mode: 'IN' }],
                returns: 'NUMBER',
              },
            ],
          },
        ],
      },
    });

    const output = renderFallback('database', context);
    expect(output).toContain('### `order_mgmt`');
    expect(output).toContain('Body not found');
    expect(output).toContain('| `total` | FUNCTION | p_id IN NUMBER | NUMBER |');
  });

  it('groups the changelog by release', () => {
    const context = makeContext({
      git: makeGit({
        tags: [{ name: 'v1.0.0', date: new Date('2026-01-02'), hash: 't' }],
        commits: [
          {
            hash: 'a'.repeat(40),
            shortHash: 'aaaaaaa',
            author: 'Dev',
            email: 'd@e.com',
            date: new Date('2026-01-03'),
            subject: 'feat: newer',
            body: '',
            files: [],
          },
          {
            hash: 'b'.repeat(40),
            shortHash: 'bbbbbbb',
            author: 'Dev',
            email: 'd@e.com',
            date: new Date('2026-01-01'),
            subject: 'feat: older',
            body: '',
            files: [],
          },
        ],
      }),
    });

    const output = renderFallback('changelog', context);
    expect(output).toContain('### Unreleased');
    expect(output).toContain('### v1.0.0');
    expect(output).toContain('feat: newer (`aaaaaaa`, Dev)');
  });

  it('produces only the title when there is no history at all', () => {
    const output = renderFallback('changelog', makeContext());
    expect(output).toContain('# Changelog: demo');
    expect(output).not.toContain('### Unreleased');
  });
});
