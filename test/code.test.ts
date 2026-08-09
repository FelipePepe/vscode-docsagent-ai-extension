import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { collectWorkspace } from '../src/collectors/workspace';
import { collectCode } from '../src/collectors/code';

describe('collectCode', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'docsagent-code-'));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const write = (relPath: string, content: string) => {
    const full = join(dir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  };

  const collect = async () => collectCode(await collectWorkspace(dir));

  it('reads exported TypeScript declarations with their doc comments', async () => {
    write(
      'src/api.ts',
      `/**
 * Client for the billing service.
 */

/** Charges a customer and returns the receipt. */
export async function charge(customerId: string, cents: number): Promise<Receipt> {}

/** A receipt for a completed charge. */
export interface Receipt {
  id: string;
}

export class BillingClient {}

export type Currency = 'EUR' | 'USD';
`,
    );

    const code = await collect();
    const module = code.modules.find((m) => m.file === 'src/api.ts')!;

    expect(module.header).toBe('Client for the billing service.');
    expect(module.symbols.map((s) => s.name)).toEqual([
      'charge',
      'Receipt',
      'BillingClient',
      'Currency',
    ]);

    const charge = module.symbols.find((s) => s.name === 'charge')!;
    expect(charge.kind).toBe('function');
    expect(charge.doc).toBe('Charges a customer and returns the receipt.');
    expect(charge.signature).toContain('customerId: string');
  });

  it('treats an exported arrow constant as a function', async () => {
    write('src/f.ts', 'export const run = async (x: number) => x + 1;');
    const code = await collect();
    expect(code.modules[0]!.symbols[0]).toMatchObject({ name: 'run', kind: 'function' });
  });

  it('reads exported Go declarations and their comments', async () => {
    write(
      'internal/store/store.go',
      `// Package store persists orders.
package store

// Store keeps orders in a database.
type Store struct {
	db *sql.DB
}

// Save writes an order and returns its identifier.
func (s *Store) Save(ctx context.Context, o Order) (string, error) {
	return "", nil
}

// New opens a store.
func New(dsn string) (*Store, error) {
	return nil, nil
}

func unexported() {}
`,
    );

    const code = await collect();
    const module = code.modules[0]!;

    expect(module.symbols.map((s) => s.name).sort()).toEqual(['New', 'Save', 'Store']);
    expect(module.symbols.find((s) => s.name === 'Save')!.kind).toBe('method');
    expect(module.symbols.find((s) => s.name === 'Store')!.kind).toBe('struct');
    expect(module.symbols.find((s) => s.name === 'New')!.doc).toBe('New opens a store.');
  });

  it('skips unexported Go functions', async () => {
    write('internal/a/a.go', 'package a\n\nfunc helper() {}\nfunc Exported() {}\n');
    const code = await collect();
    expect(code.modules[0]!.symbols.map((s) => s.name)).toEqual(['Exported']);
  });

  it('reads Python declarations and docstrings', async () => {
    write(
      'services/api.py',
      `"""HTTP API for the service."""

def create_order(customer_id: int) -> Order:
    """Create an order for a customer."""
    pass

class OrderService:
    """Coordinates order placement."""
    def _internal(self):
        pass

def _private():
    pass
`,
    );

    const code = await collect();
    const module = code.modules[0]!;

    expect(module.header).toBe('HTTP API for the service.');
    expect(module.symbols.map((s) => s.name)).toEqual(['create_order', 'OrderService']);
    expect(module.symbols[0]!.doc).toBe('Create an order for a customer.');
  });

  it('finds Express-style routes', async () => {
    write(
      'src/server.ts',
      `app.get('/health', healthCheck);
       app.post('/orders', createOrder);
       router.delete('/orders/:id', removeOrder);`,
    );

    const code = await collect();
    expect(code.routes).toEqual([
      { method: 'GET', path: '/health', handler: 'healthCheck', file: 'src/server.ts', line: 1 },
      { method: 'POST', path: '/orders', handler: 'createOrder', file: 'src/server.ts', line: 2 },
      {
        method: 'DELETE',
        path: '/orders/:id',
        handler: 'removeOrder',
        file: 'src/server.ts',
        line: 3,
      },
    ]);
  });

  it('does not mistake an inline handler keyword for a handler name', async () => {
    // `app.post('/x', async (req, res) => …)` captures "async" as though it
    // named the handler. A route table listing "async" looks like a bug.
    write(
      'src/server.ts',
      `app.post('/sync', async (req, res) => { await run(); });
       app.get('/named', namedHandler);`,
    );

    const code = await collect();
    const sync = code.routes.find((r) => r.path === '/sync')!;
    const named = code.routes.find((r) => r.path === '/named')!;

    expect(sync.handler).toBeUndefined();
    expect(named.handler).toBe('namedHandler');
  });

  it('finds Flask routes including their declared methods', async () => {
    write(
      'app/routes.py',
      `@app.route('/users', methods=['GET', 'POST'])
def users():
    pass
`,
    );

    const code = await collect();
    expect(code.routes.map((r) => `${r.method} ${r.path}`).sort()).toEqual([
      'GET /users',
      'POST /users',
    ]);
  });

  it('finds FastAPI decorator routes', async () => {
    write('app/api.py', "@router.get('/items')\ndef items():\n    pass\n");
    const code = await collect();
    expect(code.routes[0]).toMatchObject({ method: 'GET', path: '/items' });
  });

  it('finds VS Code and switch-based commands', async () => {
    write(
      'src/extension.ts',
      `vscode.commands.registerCommand('ext.doThing', run);
       vscode.commands.registerCommand('ext.other', run);`,
    );
    write(
      'cmd/main.go',
      `switch (command) {
       case "install":
       case "rollback":
       }`,
    );

    const code = await collect();
    const names = code.commands.map((c) => c.name).sort();
    expect(names).toContain('ext.doThing');
    expect(names).toContain('install');
    expect(names).toContain('rollback');
  });

  it('reads a Go switch, which omits the parentheses', async () => {
    write(
      'cmd/app/main.go',
      `func run() {
	switch command {
	case "install":
		return install()
	case "help", "--help", "-h":
		return help()
	}
}`,
    );

    const code = await collect();
    const names = code.commands.map((c) => c.name);
    expect(names).toContain('install');
    expect(names).toContain('help');
    // A flag alias is the same command spelled differently, not another one.
    expect(names).not.toContain('--help');
    expect(names).not.toContain('-h');
  });

  it('finds environment variables with their fallbacks', async () => {
    write('src/config.ts', "const port = process.env.PORT ?? '3000';\nconst url = process.env['DB_URL'];");
    write('svc/conf.py', "host = os.environ.get('DB_HOST', 'localhost')");
    write('internal/env.go', 'v := os.Getenv("API_KEY")');

    const code = await collect();
    const byName = new Map(code.envVars.map((e) => [e.name, e]));

    expect(byName.get('PORT')?.fallback).toBe('3000');
    expect(byName.get('DB_URL')).toBeDefined();
    expect(byName.get('DB_HOST')?.fallback).toBe('localhost');
    expect(byName.get('API_KEY')).toBeDefined();
  });

  it('records every file that reads the same variable', async () => {
    write('src/a.ts', 'process.env.SHARED');
    write('src/b.ts', 'process.env.SHARED');

    const code = await collect();
    expect(code.envVars.find((e) => e.name === 'SHARED')!.files).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('reads scripts from package.json and Makefile targets', async () => {
    write('package.json', JSON.stringify({ scripts: { build: 'tsc', test: 'vitest' } }));
    write('Makefile', '.PHONY: all\n\nbuild:\n\tgo build ./...\n\ntest:\n\tgo test ./...\n');

    const code = await collect();
    expect(code.scripts.filter((s) => s.source === 'package.json').map((s) => s.name)).toEqual([
      'build',
      'test',
    ]);
    expect(code.scripts.filter((s) => s.source === 'Makefile').map((s) => s.name)).toEqual([
      'build',
      'test',
    ]);
  });

  it('separates test files from API surface', async () => {
    write('src/app.ts', 'export function run() {}');
    write('test/app.test.ts', 'export function helper() {}');

    const code = await collect();
    expect(code.testFiles).toEqual(['test/app.test.ts']);
    expect(code.modules.map((m) => m.file)).toEqual(['src/app.ts']);
  });

  it('does not report configuration read only by tests', async () => {
    // A variable a test sets up is a fixture. Listing it as configuration
    // tells a reader to set something the application never looks at.
    write('src/config.ts', 'const real = process.env.REAL_SETTING;');
    write('test/config.test.ts', 'process.env.TEST_ONLY = "x";');

    const code = await collect();
    expect(code.envVars.map((e) => e.name)).toEqual(['REAL_SETTING']);
  });

  it('ignores variables named only inside a comment', async () => {
    // A comment explaining how configuration is read names variables the code
    // does not read. This extractor's own documentation was reported as a
    // setting of the project before the rule existed.
    write(
      'src/doc.ts',
      ['// Reads os.environ.get("DOCUMENTED_ONLY", "x")', 'const real = process.env.ACTUALLY_READ;'].join(
        '\n',
      ),
    );

    const code = await collect();
    expect(code.envVars.map((e) => e.name)).toEqual(['ACTUALLY_READ']);
  });

  it('ignores a lowercase placeholder that is not a variable name', async () => {
    // Code that manipulates environment variables mentions the shape of a
    // name without naming one; this extractor matched its own regex before
    // the rule existed.
    write('src/meta.ts', 'const pattern = /process\\.env\\.(\\w+)/;\nconst real = process.env.ACTUAL;');

    const code = await collect();
    expect(code.envVars.map((e) => e.name)).toEqual(['ACTUAL']);
  });

  it('records imports per module', async () => {
    write('src/a.ts', "import { b } from './b';\nimport express from 'express';");
    const code = await collect();
    expect(code.modules[0]!.imports.sort()).toEqual(['./b', 'express']);
  });

  it('reads a Go import block', async () => {
    write(
      'internal/a/a.go',
      'package a\n\nimport (\n\t"context"\n\t"github.com/x/y"\n)\n\nfunc Exported() {}\n',
    );
    const code = await collect();
    expect(code.modules[0]!.imports.sort()).toEqual(['context', 'github.com/x/y']);
  });

  it('counts symbols by kind', async () => {
    write('src/a.ts', 'export function f() {}\nexport function g() {}\nexport interface I {}');
    const code = await collect();
    expect(code.totals.function).toBe(2);
    expect(code.totals.interface).toBe(1);
  });

  it('ranks entry points above buried utilities', async () => {
    write('src/util/helpers/deep.ts', 'export function deep() {}');
    write('index.ts', 'export function main() {}');

    const code = await collect();
    expect(code.modules[0]!.file).toBe('index.ts');
  });

  it('returns empty results for a repository with no source', async () => {
    write('README.md', '# Docs only');
    const code = await collect();
    expect(code.modules).toEqual([]);
    expect(code.routes).toEqual([]);
    expect(code.envVars).toEqual([]);
  });
});
