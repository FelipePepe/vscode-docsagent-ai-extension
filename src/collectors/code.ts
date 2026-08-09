import { extname, join } from 'node:path';
import { readTextFile, type WorkspaceContext } from './workspace';

/**
 * Extraction of what the code actually offers.
 *
 * Directory counts describe a repository's shape; they say nothing about what
 * it does. Documents written from shape alone read like a table of contents,
 * which is exactly the complaint they earn. These extractors recover the
 * declared surface — exported symbols, routes, commands, configuration — so a
 * document can describe behaviour instead of layout.
 *
 * Everything here reads declarations as text. Code that builds its surface at
 * runtime is missed, and that is the accepted limit of not running a compiler.
 */

/** SymbolKind is the sort of declaration found. */
export type SymbolKind =
  | 'function'
  | 'class'
  | 'interface'
  | 'type'
  | 'constant'
  | 'method'
  | 'struct'
  | 'enum';

/** CodeSymbol is one exported declaration. */
export interface CodeSymbol {
  name: string;
  kind: SymbolKind;
  /** Signature as written, trimmed to one line. */
  signature: string;
  /** First sentence of the doc comment, when there is one. */
  doc?: string;
  file: string;
  line: number;
}

/** Route is one HTTP endpoint. */
export interface Route {
  method: string;
  path: string;
  file: string;
  line: number;
  /** Handler name, when the declaration names one. */
  handler?: string;
}

/** CliCommand is one command a program accepts. */
export interface CliCommand {
  name: string;
  description?: string;
  file: string;
  line: number;
}

/** EnvVar is one environment variable the code reads. */
export interface EnvVar {
  name: string;
  /** Files that read it, relative to the root. */
  files: string[];
  /** Default the code falls back to, when one is visible. */
  fallback?: string;
}

/** ModuleSummary is one source file and what it declares. */
export interface ModuleSummary {
  file: string;
  /** Doc comment at the top of the file, when there is one. */
  header?: string;
  symbols: CodeSymbol[];
  /** Modules this one imports, resolved to repository paths where possible. */
  imports: string[];
  lines: number;
}

/** CodeContext is the declared surface of the repository. */
export interface CodeContext {
  modules: ModuleSummary[];
  routes: Route[];
  commands: CliCommand[];
  envVars: EnvVar[];
  /** Scripts declared in package.json or a Makefile. */
  scripts: { name: string; command: string; source: string }[];
  /** Test files found, relative to the root. */
  testFiles: string[];
  /** Count of symbols by kind, across the repository. */
  totals: Record<string, number>;
}

/** CollectCodeOptions bounds the scan. */
export interface CollectCodeOptions {
  /** Stop after reading this many source files. Defaults to 600. */
  maxFiles?: number;
  /** Skip files larger than this. Defaults to 200 KB. */
  maxFileBytes?: number;
}

const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.go',
  '.py',
  '.rs',
  '.java',
  '.cs',
  '.rb',
  '.php',
]);

/**
 * collectCode reads the repository's source and reports what it declares.
 *
 * Files are ranked before reading so that a repository larger than the budget
 * contributes its most informative files rather than whichever ones sort
 * first alphabetically.
 */
export async function collectCode(
  workspace: WorkspaceContext,
  options: CollectCodeOptions = {},
): Promise<CodeContext> {
  const maxFiles = options.maxFiles ?? 600;
  const maxFileBytes = options.maxFileBytes ?? 200 * 1024;

  const candidates = rankSourceFiles(workspace.files).slice(0, maxFiles);

  const modules: ModuleSummary[] = [];
  const routes: Route[] = [];
  const commands: CliCommand[] = [];
  const envVarFiles = new Map<string, { files: Set<string>; fallback?: string }>();
  const testFiles: string[] = [];

  for (const relPath of candidates) {
    const content = await readTextFile(join(workspace.root, relPath), maxFileBytes);
    if (content === undefined) {
      continue;
    }

    if (isTestFile(relPath)) {
      testFiles.push(relPath);
      // Nothing else is taken from a test file. Its environment reads and
      // routes are fixtures: reporting them as configuration would tell a
      // reader to set variables the application never looks at.
      continue;
    }

    const summary = summariseModule(content, relPath);
    // A module with no exports still shows what it depends on, which is what
    // a dependency map is drawn from.
    if (summary.symbols.length > 0 || summary.header || summary.imports.length > 0) {
      modules.push(summary);
    }

    routes.push(...findRoutes(content, relPath));
    commands.push(...findCommands(content, relPath));
    collectEnvVars(content, relPath, envVarFiles);
  }

  const scripts = await findScripts(workspace);

  const totals: Record<string, number> = {};
  for (const module of modules) {
    for (const symbol of module.symbols) {
      totals[symbol.kind] = (totals[symbol.kind] ?? 0) + 1;
    }
  }

  return {
    modules: modules.sort((a, b) => b.symbols.length - a.symbols.length),
    routes: dedupeRoutes(routes),
    commands,
    envVars: [...envVarFiles.entries()]
      .map(([name, info]) => ({
        name,
        files: [...info.files].sort(),
        ...(info.fallback ? { fallback: info.fallback } : {}),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    scripts,
    testFiles: testFiles.sort(),
    totals,
  };
}

/**
 * rankSourceFiles orders files by how much they are likely to explain.
 *
 * Shallow files near the root, and names like `index` or `main`, tend to hold
 * the public surface; files buried deep under `internal` or `util` tend to
 * hold detail. When the budget forces a choice, the former are worth more.
 */
function rankSourceFiles(files: readonly string[]): string[] {
  const scored = files
    .filter((f) => SOURCE_EXTENSIONS.has(extname(f).toLowerCase()))
    .map((file) => {
      const depth = file.split('/').length;
      let score = 100 - depth * 5;

      if (/(^|\/)(index|main|app|server|extension|mod)\.\w+$/.test(file)) {
        score += 30;
      }
      if (/(^|\/)(api|routes?|handlers?|controllers?|commands?|cmd)\//.test(file)) {
        score += 20;
      }
      if (/(^|\/)(core|domain|services?|models?)\//.test(file)) {
        score += 15;
      }
      if (isTestFile(file)) {
        score -= 40;
      }
      if (/(^|\/)(util|utils|helpers?|internal)\//.test(file)) {
        score -= 10;
      }
      return { file, score };
    });

  return scored.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file)).map((s) => s.file);
}

function isTestFile(file: string): boolean {
  return /(^|\/)(test|tests|__tests__|spec)\//.test(file) || /[._-](test|spec)\.\w+$/.test(file);
}

/* ------------------------------------------------------------- per module */

function summariseModule(content: string, file: string): ModuleSummary {
  const ext = extname(file).toLowerCase();
  const lines = content.split('\n').length;

  const summary: ModuleSummary = {
    file,
    symbols: [],
    imports: findImports(content, ext),
    lines,
  };

  const header = fileHeader(content, ext);
  if (header) {
    summary.header = header;
  }

  if (ext === '.go') {
    summary.symbols = goSymbols(content, file);
  } else if (ext === '.py') {
    summary.symbols = pythonSymbols(content, file);
  } else if (['.ts', '.tsx', '.js', '.jsx', '.mjs'].includes(ext)) {
    summary.symbols = tsSymbols(content, file);
  } else {
    summary.symbols = genericSymbols(content, file);
  }

  return summary;
}

/** fileHeader returns the leading doc comment of a file. */
function fileHeader(content: string, ext: string): string | undefined {
  if (ext === '.py') {
    const docstring = /^\s*(?:"""|''')([\s\S]*?)(?:"""|''')/.exec(content);
    return docstring ? firstSentence(docstring[1] as string) : undefined;
  }

  // A block comment or a run of line comments at the very top of the file.
  const block = /^\s*\/\*\*?([\s\S]*?)\*\//.exec(content);
  if (block) {
    return firstSentence(stripCommentMarkers(block[1] as string));
  }

  const lineRun = /^((?:\s*\/\/.*\n)+)/.exec(content);
  if (lineRun) {
    const text = (lineRun[1] as string)
      .split('\n')
      .map((l) => l.replace(/^\s*\/\/\s?/, ''))
      .join(' ');
    return firstSentence(text);
  }

  return undefined;
}

/**
 * docCommentBefore returns the doc comment immediately above an offset.
 *
 * "Immediately" is the whole point: only whitespace may sit between the
 * comment and the declaration. Without that, a symbol with no comment of its
 * own inherits the file header, and every undocumented export in the file
 * ends up described as whatever the file is about.
 */
function docCommentBefore(content: string, offset: number): string | undefined {
  const before = content.slice(Math.max(0, offset - 1200), offset);

  // A blank line between comment and declaration means the comment belongs to
  // whatever came before, not to this symbol.
  if (/\n[ \t]*\n[ \t]*$/.test(before)) {
    return undefined;
  }

  // The comment is found by walking back from the end rather than matching
  // forward: a lazy pattern anchored at the end still starts at the first
  // "/**" in the window, which is the file header, not the nearest comment.
  const trailing = before.replace(/[ \t\n]*$/, '');
  if (trailing.endsWith('*/')) {
    const open = trailing.lastIndexOf('/**');
    if (open !== -1) {
      const body = trailing.slice(open + 3, trailing.length - 2);
      return firstSentence(stripCommentMarkers(body));
    }
  }

  const lineRun = /((?:^[ \t]*(?:\/\/|#)[^\n]*\n)+)[ \t]*$/m.exec(before);
  if (lineRun) {
    const text = (lineRun[1] as string)
      .split('\n')
      .map((l) => l.replace(/^\s*(?:\/\/|#)\s?/, ''))
      .join(' ');
    return firstSentence(text);
  }

  return undefined;
}

function stripCommentMarkers(raw: string): string {
  return raw
    .split('\n')
    .map((l) => l.replace(/^\s*\*\s?/, ''))
    .join(' ');
}

function firstSentence(raw: string): string | undefined {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (text === '') {
    return undefined;
  }
  const stop = /(?<=[.!?])\s/.exec(text);
  const sentence = stop ? text.slice(0, stop.index + 1) : text;
  return sentence.length > 300 ? sentence.slice(0, 297) + '…' : sentence;
}

function lineOf(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i += 1) {
    if (content[i] === '\n') {
      line += 1;
    }
  }
  return line;
}

/** oneLine collapses a multi-line signature into a single readable line. */
function oneLine(raw: string): string {
  const text = raw.replace(/\s+/g, ' ').trim();
  return text.length > 200 ? text.slice(0, 197) + '…' : text;
}

/* --------------------------------------------------------------- symbols */

function tsSymbols(content: string, file: string): CodeSymbol[] {
  const symbols: CodeSymbol[] = [];

  const patterns: { re: RegExp; kind: SymbolKind }[] = [
    {
      re: /export\s+(?:async\s+)?function\s+(\w+)\s*(\([^)]*\))?\s*(?::\s*([^{;\n]+))?/g,
      kind: 'function',
    },
    { re: /export\s+(?:abstract\s+)?class\s+(\w+)([^{]*)/g, kind: 'class' },
    { re: /export\s+interface\s+(\w+)([^{]*)/g, kind: 'interface' },
    { re: /export\s+type\s+(\w+)\s*(?:<[^>]*>)?\s*=\s*([^;\n]{0,160})/g, kind: 'type' },
    { re: /export\s+enum\s+(\w+)/g, kind: 'enum' },
    {
      re: /export\s+const\s+(\w+)\s*(?::\s*([^=\n]{0,80}))?=\s*(?:async\s*)?(\([^)]*\)\s*(?::[^=>]+)?=>)?/g,
      kind: 'constant',
    },
  ];

  for (const { re, kind } of patterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(content)) !== null) {
      const name = match[1] as string;
      const signature = oneLine(match[0]);
      const doc = docCommentBefore(content, match.index);

      symbols.push({
        name,
        // An exported const whose value is an arrow function is a function to
        // every caller, and listing it as a constant hides the API.
        kind: kind === 'constant' && match[3] ? 'function' : kind,
        signature,
        ...(doc ? { doc } : {}),
        file,
        line: lineOf(content, match.index),
      });
    }
  }

  return dedupeSymbols(symbols);
}

function goSymbols(content: string, file: string): CodeSymbol[] {
  const symbols: CodeSymbol[] = [];

  const funcRe = /^func\s+(?:\(([^)]*)\)\s*)?([A-Z]\w*)\s*(\([^{]*)/gm;
  let match: RegExpExecArray | null;
  while ((match = funcRe.exec(content)) !== null) {
    const receiver = match[1];
    const doc = docCommentBefore(content, match.index);
    symbols.push({
      name: match[2] as string,
      kind: receiver ? 'method' : 'function',
      signature: oneLine(match[0].replace(/\s*\{$/, '')),
      ...(doc ? { doc } : {}),
      file,
      line: lineOf(content, match.index),
    });
  }

  const typeRe = /^type\s+([A-Z]\w*)\s+(struct|interface|[\w\[\].*]+)/gm;
  while ((match = typeRe.exec(content)) !== null) {
    const declared = match[2] as string;
    const doc = docCommentBefore(content, match.index);
    symbols.push({
      name: match[1] as string,
      kind: declared === 'struct' ? 'struct' : declared === 'interface' ? 'interface' : 'type',
      signature: oneLine(match[0]),
      ...(doc ? { doc } : {}),
      file,
      line: lineOf(content, match.index),
    });
  }

  return dedupeSymbols(symbols);
}

function pythonSymbols(content: string, file: string): CodeSymbol[] {
  const symbols: CodeSymbol[] = [];

  // Only module-level declarations: an indented def is a method, and its
  // class already stands for it in the summary.
  const defRe = /^(?:async\s+)?def\s+(\w+)\s*(\([^)]*\))\s*(->\s*[^:]+)?:/gm;
  let match: RegExpExecArray | null;
  while ((match = defRe.exec(content)) !== null) {
    const name = match[1] as string;
    if (name.startsWith('_')) {
      continue;
    }
    const doc = pythonDocstringAfter(content, match.index + match[0].length);
    symbols.push({
      name,
      kind: 'function',
      signature: oneLine(match[0].replace(/:$/, '')),
      ...(doc ? { doc } : {}),
      file,
      line: lineOf(content, match.index),
    });
  }

  const classRe = /^class\s+(\w+)\s*(\([^)]*\))?\s*:/gm;
  while ((match = classRe.exec(content)) !== null) {
    const doc = pythonDocstringAfter(content, match.index + match[0].length);
    symbols.push({
      name: match[1] as string,
      kind: 'class',
      signature: oneLine(match[0].replace(/:$/, '')),
      ...(doc ? { doc } : {}),
      file,
      line: lineOf(content, match.index),
    });
  }

  return dedupeSymbols(symbols);
}

function pythonDocstringAfter(content: string, offset: number): string | undefined {
  const after = content.slice(offset, offset + 800);
  const match = /^\s*(?:"""|''')([\s\S]*?)(?:"""|''')/.exec(after);
  return match ? firstSentence(match[1] as string) : undefined;
}

/** genericSymbols is a last resort for languages with no dedicated reader. */
function genericSymbols(content: string, file: string): CodeSymbol[] {
  const symbols: CodeSymbol[] = [];
  const re = /^\s*(?:public|export)\s+(?:static\s+)?(?:class|interface|enum|struct)\s+(\w+)/gm;

  let match: RegExpExecArray | null;
  while ((match = re.exec(content)) !== null) {
    symbols.push({
      name: match[1] as string,
      kind: 'class',
      signature: oneLine(match[0]),
      file,
      line: lineOf(content, match.index),
    });
  }
  return symbols;
}

function dedupeSymbols(symbols: readonly CodeSymbol[]): CodeSymbol[] {
  const seen = new Map<string, CodeSymbol>();
  for (const symbol of symbols) {
    const key = `${symbol.kind}:${symbol.name}:${symbol.line}`;
    if (!seen.has(key)) {
      seen.set(key, symbol);
    }
  }
  return [...seen.values()].sort((a, b) => a.line - b.line);
}

/* --------------------------------------------------------------- imports */

function findImports(content: string, ext: string): string[] {
  const found = new Set<string>();

  if (ext === '.go') {
    const block = /import\s*\(([\s\S]*?)\)/.exec(content);
    if (block) {
      for (const line of (block[1] as string).split('\n')) {
        const path = /"([^"]+)"/.exec(line)?.[1];
        if (path) {
          found.add(path);
        }
      }
    }
    const single = /^import\s+(?:\w+\s+)?"([^"]+)"/gm;
    let match: RegExpExecArray | null;
    while ((match = single.exec(content)) !== null) {
      found.add(match[1] as string);
    }
    return [...found];
  }

  if (ext === '.py') {
    const re = /^(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/gm;
    let match: RegExpExecArray | null;
    while ((match = re.exec(content)) !== null) {
      found.add((match[1] ?? match[2]) as string);
    }
    return [...found];
  }

  const re = /(?:^import\s[^'"]*from\s*|^import\s*|\brequire\(\s*)['"]([^'"]+)['"]/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content)) !== null) {
    found.add(match[1] as string);
  }
  return [...found];
}

/* ---------------------------------------------------------------- routes */

/**
 * findRoutes recognises the common ways an HTTP endpoint is declared.
 *
 * Frameworks differ in spelling but agree in shape: a verb and a path
 * literal. Matching that shape covers Express, Fastify, Koa, Gin, Echo,
 * Flask and FastAPI without a rule for each.
 */
function findRoutes(content: string, file: string): Route[] {
  const routes: Route[] = [];

  // app.get('/path', handler) — Express, Fastify, Koa, Gin, Echo.
  const verbCall =
    /\b(?:app|router|r|e|api|server|fastify)\s*\.\s*(get|post|put|patch|delete|head|options|all)\s*\(\s*['"`]([^'"`]+)['"`]\s*(?:,\s*([\w.]+))?/gi;
  let match: RegExpExecArray | null;
  while ((match = verbCall.exec(content)) !== null) {
    routes.push({
      method: (match[1] as string).toUpperCase(),
      path: match[2] as string,
      ...namedHandler(match[3]),
      file,
      line: lineOf(content, match.index),
    });
  }

  // @app.route('/path', methods=['GET']) and @router.get('/path') — Flask,
  // FastAPI.
  const decorator =
    /@\w+\.(get|post|put|patch|delete|route)\s*\(\s*['"]([^'"]+)['"]([^)]*)\)/gi;
  while ((match = decorator.exec(content)) !== null) {
    const declared = (match[1] as string).toUpperCase();
    const methods = /methods\s*=\s*\[([^\]]+)\]/i.exec(match[3] as string)?.[1];
    const verbs = methods
      ? methods.split(',').map((m) => m.replace(/['"\s]/g, '').toUpperCase())
      : [declared === 'ROUTE' ? 'GET' : declared];

    for (const method of verbs) {
      routes.push({ method, path: match[2] as string, file, line: lineOf(content, match.index) });
    }
  }

  // path('route/', view) and re_path(...) — Django URL configuration.
  const djangoPath = /\bpath\s*\(\s*['"]([^'"]*)['"]\s*,\s*([\w.]+)/g;
  while ((match = djangoPath.exec(content)) !== null) {
    routes.push({
      method: 'ANY',
      path: '/' + (match[1] as string).replace(/^\//, ''),
      handler: match[2] as string,
      file,
      line: lineOf(content, match.index),
    });
  }

  return routes;
}

/** Words that can precede an inline handler but do not name one. */
const NOT_A_HANDLER = new Set(['async', 'function', 'await', 'new']);

/**
 * namedHandler keeps a handler name only when there is a real one.
 *
 * An inline handler starts with `async` or `function`, and the capture picks
 * up that keyword as though it were an identifier — a route table listing
 * "async" as its handler tells the reader nothing and looks like a bug.
 */
function namedHandler(candidate: string | undefined): { handler?: string } {
  if (!candidate || NOT_A_HANDLER.has(candidate)) {
    return {};
  }
  return { handler: candidate };
}

function dedupeRoutes(routes: readonly Route[]): Route[] {
  const seen = new Map<string, Route>();
  for (const route of routes) {
    const key = `${route.method} ${route.path}`;
    if (!seen.has(key)) {
      seen.set(key, route);
    }
  }
  return [...seen.values()].sort(
    (a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method),
  );
}

/* -------------------------------------------------------------- commands */

/** findCommands recognises CLI command declarations. */
function findCommands(content: string, file: string): CliCommand[] {
  const commands: CliCommand[] = [];

  // VS Code contributes commands through registerCommand.
  const vscodeRe = /registerCommand\s*\(\s*['"`]([^'"`]+)['"`]/g;
  let match: RegExpExecArray | null;
  while ((match = vscodeRe.exec(content)) !== null) {
    commands.push({ name: match[1] as string, file, line: lineOf(content, match.index) });
  }

  // Cobra, in Go: Use: "name", Short: "description".
  const cobraRe = /Use:\s*"([^"]+)"(?:[\s\S]{0,200}?Short:\s*"([^"]+)")?/g;
  while ((match = cobraRe.exec(content)) !== null) {
    commands.push({
      name: match[1] as string,
      ...(match[2] ? { description: match[2] } : {}),
      file,
      line: lineOf(content, match.index),
    });
  }

  // Commander, in JavaScript: .command('name').description('text').
  const commanderRe = /\.command\s*\(\s*['"`]([^'"`]+)['"`]\s*\)(?:[\s\S]{0,120}?\.description\s*\(\s*['"`]([^'"`]+)['"`]\s*\))?/g;
  while ((match = commanderRe.exec(content)) !== null) {
    commands.push({
      name: match[1] as string,
      ...(match[2] ? { description: match[2] } : {}),
      file,
      line: lineOf(content, match.index),
    });
  }

  // A switch over the first argument is how a CLI without a framework
  // dispatches, and each case is a command. Go omits the parentheses that C
  // and JavaScript require, so both spellings have to be accepted.
  if (/switch\s*\(?\s*(?:command|args\[0\]|cmd|subcommand)\s*\)?\s*\{/.test(content)) {
    // Go allows several values per case: `case "help", "--help", "-h":`.
    const caseRe = /case\s+((?:['"`][^'"`]+['"`]\s*,?\s*)+):/g;
    while ((match = caseRe.exec(content)) !== null) {
      for (const raw of (match[1] as string).split(',')) {
        const name = raw.trim().replace(/^['"`]|['"`]$/g, '');
        // Flag aliases are the same command spelled differently; listing them
        // separately would triple the length of the command table.
        if (name === '' || name.startsWith('-')) {
          continue;
        }
        commands.push({ name, file, line: lineOf(content, match.index) });
      }
    }
  }

  return commands;
}

/* ----------------------------------------------------------- environment */

/**
 * stripCommentLines removes whole-line comments.
 *
 * A comment explaining how configuration is read names variables that the
 * code does not actually read — this extractor's own documentation was
 * reported as a setting of the project before this existed. Only full-line
 * comments are removed, which is enough for prose while leaving code that
 * happens to have a trailing comment intact.
 */
function stripCommentLines(content: string): string {
  return content
    .split('\n')
    .map((line) => (/^\s*(\/\/|#|\*|\/\*)/.test(line) ? '' : line))
    .join('\n');
}

function collectEnvVars(
  rawContent: string,
  file: string,
  into: Map<string, { files: Set<string>; fallback?: string }>,
): void {
  const content = stripCommentLines(rawContent);
  const patterns = [
    // process.env.NAME and process.env['NAME'], with an optional ?? fallback.
    /process\.env(?:\.(\w+)|\[\s*['"](\w+)['"]\s*\])(?:\s*(?:\?\?|\|\|)\s*['"]([^'"]*)['"])?/g,
    // os.environ.get('NAME', 'default') and os.getenv('NAME', 'default').
    /os\.(?:environ\.get|getenv)\s*\(\s*['"](\w+)['"](?:\s*,\s*['"]([^'"]*)['"])?/g,
    // os.Getenv("NAME") in Go.
    /os\.Getenv\s*\(\s*"(\w+)"\s*\)/g,
  ];

  for (const [index, re] of patterns.entries()) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(content)) !== null) {
      const name = index === 0 ? ((match[1] ?? match[2]) as string) : (match[1] as string);
      const fallback = index === 0 ? match[3] : index === 1 ? match[2] : undefined;
      if (!name) {
        continue;
      }

      // A variable name is conventionally SCREAMING_SNAKE_CASE. Requiring
      // that filters out the placeholders in documentation and, notably, the
      // capture-group names inside code that manipulates env vars itself —
      // this extractor matched its own regex before the rule existed.
      if (!/^[A-Z][A-Z0-9_]*$/.test(name) || name.length < 2) {
        continue;
      }

      const entry = into.get(name) ?? { files: new Set<string>() };
      entry.files.add(file);
      if (fallback !== undefined && entry.fallback === undefined) {
        entry.fallback = fallback;
      }
      into.set(name, entry);
    }
  }
}

/* --------------------------------------------------------------- scripts */

async function findScripts(
  workspace: WorkspaceContext,
): Promise<{ name: string; command: string; source: string }[]> {
  const scripts: { name: string; command: string; source: string }[] = [];

  const packageJson = await readTextFile(join(workspace.root, 'package.json'));
  if (packageJson) {
    try {
      const parsed = JSON.parse(packageJson) as { scripts?: Record<string, string> };
      for (const [name, command] of Object.entries(parsed.scripts ?? {})) {
        scripts.push({ name, command, source: 'package.json' });
      }
    } catch {
      // A malformed manifest costs the scripts section, nothing more.
    }
  }

  const makefile = await readTextFile(join(workspace.root, 'Makefile'));
  if (makefile) {
    // A target is a name at column zero followed by a colon; .PHONY and
    // pattern rules are declarations about targets, not targets themselves.
    const re = /^([a-zA-Z][\w-]*)\s*:(?!=)/gm;
    let match: RegExpExecArray | null;
    while ((match = re.exec(makefile)) !== null) {
      scripts.push({ name: match[1] as string, command: 'make ' + match[1], source: 'Makefile' });
    }
  }

  return scripts;
}
