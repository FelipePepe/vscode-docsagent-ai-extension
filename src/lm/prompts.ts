import { basename } from 'node:path';
import type { DocTypeId } from '../core/docTypes';
import type { GitContext } from '../collectors/git';
import { groupByTag } from '../collectors/git';
import type { WorkspaceContext } from '../collectors/workspace';
import type { Schema, Table } from '../collectors/schema';
import type { CodeContext } from '../collectors/code';
import { renderOutline, templateFor, type Evidence } from '../core/templates';
import { fitToBudget } from './client';

/** DocContext is everything collected about the repository. */
export interface DocContext {
  projectName: string;
  workspace: WorkspaceContext;
  git: GitContext | undefined;
  schema: Schema;
  /** The declared surface of the code: exports, routes, commands, config. */
  code: CodeContext;
  /** Contents of key manifests, keyed by path relative to the root. */
  manifestContents: Map<string, string>;
}

/**
 * Token budget for the evidence section of one prompt.
 *
 * A model writes a thin document when it is given thin evidence, so this is
 * generous: every mainstream model now offers a window many times larger, and
 * the cost of a fuller brief is a slower request rather than a failed one.
 * The budget exists to keep the prompt bounded on a huge repository, not to
 * economise on a normal one.
 */
const EVIDENCE_BUDGET_TOKENS = 24_000;

const SHARED_RULES = `
How to write it:
- English, Markdown, no preamble and no closing commentary. Start at heading level 1.
- Be specific and concrete. Name the actual modules, functions, tables, commands and files from the evidence. A sentence that would be true of any project is not worth writing.
- Explain mechanism and reasoning, not just inventory: what a thing does, why it exists, what depends on it, what happens when it fails.
- Use tables for anything enumerable, fenced code for commands and signatures, and Mermaid for structure.
- Prefer full prose paragraphs over bullet fragments. Bullets are for genuine lists.
- Cross-reference: link related sections and cite file paths as \`path/to/file.ts\` so a reader can go and look.

What must be true:
- State only what the evidence supports. Do not invent file paths, commands, versions, table names, endpoints, or people.
- **Never pad a section.** If the evidence for a section is thin, write the one or two sentences it supports and stop. If there is no evidence for it at all, write a single sentence saying so and move to the next section. A short honest section is correct; a long hedged one is a defect.
- **Nothing generic.** Do not write what would be true of any project of this kind. "The application likely uses a driver or ORM", "read and write operations", "this may impact performance" — none of these say anything about *this* repository, and a table of them is worse than no table. If you find yourself describing what such a system typically does, delete it.
- Hedging is not a licence to speculate. Marking a guess as "likely" or "appears to" does not make it evidence. Inference is only permitted where you are reasoning from something concrete in the evidence, and you must name that something.
- Where two parts of the evidence conflict, say so. Never resolve a conflict by picking one and writing as though the other did not exist.
- Do not wrap the whole document in a code fence.

Length: let the evidence decide. Where there is a lot to say, say it — this is reference documentation, and a reader should not need to open the code to understand what the project does. Where there is little, the document is short, and that is the right outcome. Never write to fill a page.
`.trim();

/** buildPrompt assembles the instruction and evidence for one document. */
export function buildPrompt(docType: DocTypeId, context: DocContext): string {
  const template = templateFor(docType);
  const outline = renderOutline(template, context.projectName, availableEvidence(context));
  const evidence = fitToBudget(buildEvidence(docType, context), EVIDENCE_BUDGET_TOKENS);

  return [
    `Write the ${template.purpose.toLowerCase().replace(/\.$/, '')} document for the repository "${context.projectName}", following the outline exactly.`,
    '',
    outline,
    '',
    SHARED_RULES,
    '',
    '---',
    '',
    evidence,
  ].join('\n');
}

/**
 * availableEvidence reports which kinds of fact the collectors actually found.
 *
 * The template uses this to drop sections nothing can fill, so a repository
 * with no database does not receive a document with an empty schema chapter.
 */
export function availableEvidence(context: DocContext): Set<Evidence> {
  const available = new Set<Evidence>();

  if (context.git && context.git.commits.length > 0) {
    available.add('git');
  }
  if (context.schema.tables.length > 0) {
    available.add('tables');
  }
  if (context.schema.plsqlPackages.length > 0) {
    available.add('routines');
  }
  // A declared driver counts as persistence even with no schema in the
  // repository: the database exists, its definition simply lives elsewhere.
  // A repository with none of the three has no database to document.
  if (
    context.schema.tables.length > 0 ||
    context.schema.plsqlPackages.length > 0 ||
    context.schema.packages.some((p) => p.kind === 'driver' || p.kind === 'orm')
  ) {
    available.add('persistence');
  }
  if (context.code.routes.length > 0) {
    available.add('routes');
  }
  if (context.code.commands.length > 0) {
    available.add('commands');
  }
  if (context.code.envVars.length > 0) {
    available.add('envVars');
  }
  if (context.code.scripts.length > 0) {
    available.add('scripts');
  }
  if (context.code.modules.some((m) => m.symbols.length > 0)) {
    available.add('symbols');
  }
  if (context.code.testFiles.length > 0) {
    available.add('tests');
  }

  return available;
}

/* --------------------------------------------------------------- evidence */

function buildEvidence(docType: DocTypeId, context: DocContext): string {
  const sections: string[] = [`# Evidence for ${context.projectName}`];

  switch (docType) {
    case 'readme':
      sections.push(
        overviewSection(context),
        layoutSection(context),
        commandSection(context),
        routeSection(context),
        scriptSection(context),
        envSection(context),
        manifestSection(context),
      );
      break;
    case 'architecture':
      sections.push(
        overviewSection(context),
        layoutSection(context),
        entryPointSection(context),
        apiSurfaceSection(context, 60),
        moduleGraphSection(context),
        schemaSummarySection(context),
        dependencySection(context),
      );
      break;
    case 'c4':
      sections.push(
        overviewSection(context),
        layoutSection(context),
        entryPointSection(context),
        moduleGraphSection(context),
        routeSection(context),
        commandSection(context),
        dependencySection(context),
        schemaSummarySection(context),
        externalDependencySection(context),
      );
      break;
    case 'adr':
      sections.push(overviewSection(context), decisionCommitSection(context));
      break;
    case 'changelog':
      sections.push(overviewSection(context), releaseSection(context));
      break;
    case 'technical':
      sections.push(
        overviewSection(context),
        manifestSection(context),
        scriptSection(context),
        envSection(context),
        layoutSection(context),
        apiSurfaceSection(context, 80),
        testSection(context),
        dependencySection(context),
        schemaSummarySection(context),
      );
      break;
    case 'functional':
      sections.push(
        overviewSection(context),
        commandSection(context),
        routeSection(context),
        apiSurfaceSection(context, 40),
        envSection(context),
        entryPointSection(context),
        recentWorkSection(context),
      );
      break;
    case 'database':
      sections.push(
        overviewSection(context),
        schemaDetailSection(context),
        dependencySection(context),
      );
      break;
  }

  return sections.filter((s) => s.trim() !== '').join('\n\n');
}

/**
 * apiSurfaceSection lists what the code declares.
 *
 * This is the difference between a document describing a repository and one
 * describing a directory listing: without the exported names and their doc
 * comments, a model has nothing to say about behaviour and falls back to
 * counting files.
 */
function apiSurfaceSection(context: DocContext, maxModules: number): string {
  const modules = context.code.modules.filter((m) => m.symbols.length > 0).slice(0, maxModules);
  if (modules.length === 0) {
    return '';
  }

  const lines = ['## Declared API surface'];

  const totals = Object.entries(context.code.totals)
    .sort((a, b) => b[1] - a[1])
    .map(([kind, count]) => `${count} ${kind}${count === 1 ? '' : 's'}`)
    .join(', ');
  if (totals) {
    lines.push(`Across the repository: ${totals}.`, '');
  }

  for (const module of modules) {
    lines.push(`### ${module.file}`);
    if (module.header) {
      lines.push(module.header);
    }
    if (module.imports.length > 0) {
      lines.push(`Imports: ${module.imports.slice(0, 12).join(', ')}`);
    }
    lines.push('');

    for (const symbol of module.symbols.slice(0, 30)) {
      const doc = symbol.doc ? ` — ${symbol.doc}` : '';
      lines.push(`- \`${symbol.signature}\` (${symbol.kind}, line ${symbol.line})${doc}`);
    }
    if (module.symbols.length > 30) {
      lines.push(`- … ${module.symbols.length - 30} more in this file`);
    }
    lines.push('');
  }

  const omitted = context.code.modules.filter((m) => m.symbols.length > 0).length - modules.length;
  if (omitted > 0) {
    lines.push(`… ${omitted} further modules were omitted from this listing.`);
  }

  return lines.join('\n');
}

/** moduleGraphSection reports which modules import which. */
function moduleGraphSection(context: DocContext): string {
  const internal = context.code.modules
    .map((module) => ({
      file: module.file,
      // Only imports that resolve inside the repository describe its own
      // structure; a package name says what it depends on, not how it is
      // arranged.
      deps: module.imports.filter((i) => i.startsWith('.')),
    }))
    .filter((m) => m.deps.length > 0)
    .slice(0, 60);

  if (internal.length === 0) {
    return '';
  }

  const lines = ['## Internal dependencies', '', '| Module | Imports |', '| --- | --- |'];
  for (const module of internal) {
    lines.push(`| \`${module.file}\` | ${module.deps.slice(0, 10).join(', ')} |`);
  }
  return lines.join('\n');
}

/** routeSection lists the HTTP endpoints found. */
function routeSection(context: DocContext): string {
  const { routes } = context.code;
  if (routes.length === 0) {
    return '';
  }

  const lines = ['## HTTP routes', '', '| Method | Path | Handler | Declared in |', '| --- | --- | --- | --- |'];
  for (const route of routes.slice(0, 120)) {
    lines.push(
      `| ${route.method} | \`${route.path}\` | ${route.handler ?? ''} | ${route.file}:${route.line} |`,
    );
  }
  if (routes.length > 120) {
    lines.push('', `… ${routes.length - 120} more routes.`);
  }
  return lines.join('\n');
}

/** commandSection lists the commands the program accepts. */
function commandSection(context: DocContext): string {
  const { commands } = context.code;
  if (commands.length === 0) {
    return '';
  }

  const lines = ['## Commands', '', '| Command | Description | Declared in |', '| --- | --- | --- |'];
  for (const command of commands.slice(0, 80)) {
    lines.push(`| \`${command.name}\` | ${command.description ?? ''} | ${command.file}:${command.line} |`);
  }
  return lines.join('\n');
}

/** envSection lists the environment variables the code reads. */
function envSection(context: DocContext): string {
  const { envVars } = context.code;
  if (envVars.length === 0) {
    return '';
  }

  const lines = ['## Environment variables', '', '| Variable | Default | Read in |', '| --- | --- | --- |'];
  for (const variable of envVars.slice(0, 60)) {
    lines.push(
      `| \`${variable.name}\` | ${variable.fallback ?? '—'} | ${variable.files.slice(0, 4).join(', ')} |`,
    );
  }
  return lines.join('\n');
}

/** scriptSection lists the build and task commands. */
function scriptSection(context: DocContext): string {
  const { scripts } = context.code;
  if (scripts.length === 0) {
    return '';
  }

  const lines = ['## Scripts and tasks', '', '| Name | Command | Source |', '| --- | --- | --- |'];
  for (const script of scripts.slice(0, 40)) {
    lines.push(`| \`${script.name}\` | \`${script.command}\` | ${script.source} |`);
  }
  return lines.join('\n');
}

/** testSection reports how the repository is tested. */
function testSection(context: DocContext): string {
  const { testFiles } = context.code;
  if (testFiles.length === 0) {
    return '';
  }

  const lines = [
    '## Tests',
    `${testFiles.length} test file${testFiles.length === 1 ? '' : 's'}:`,
    '',
  ];
  for (const file of testFiles.slice(0, 40)) {
    lines.push(`- ${file}`);
  }
  if (testFiles.length > 40) {
    lines.push(`- … ${testFiles.length - 40} more`);
  }
  return lines.join('\n');
}

/** externalDependencySection lists third-party packages the code imports. */
function externalDependencySection(context: DocContext): string {
  const counts = new Map<string, number>();
  for (const module of context.code.modules) {
    for (const dep of module.imports) {
      if (dep.startsWith('.') || dep.startsWith('/')) {
        continue;
      }
      // A scoped or nested import belongs to its package, not to its path.
      const pkg = dep.startsWith('@') ? dep.split('/').slice(0, 2).join('/') : dep.split('/')[0]!;
      counts.set(pkg, (counts.get(pkg) ?? 0) + 1);
    }
  }

  if (counts.size === 0) {
    return '';
  }

  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30);
  const lines = ['## External packages imported', '', '| Package | Imported by |', '| --- | --- |'];
  for (const [pkg, count] of ranked) {
    lines.push(`| ${pkg} | ${count} module${count === 1 ? '' : 's'} |`);
  }
  return lines.join('\n');
}

function overviewSection(context: DocContext): string {
  const { workspace, git } = context;
  const lines = [
    '## Repository overview',
    `- Name: ${context.projectName}`,
    `- Files scanned: ${workspace.totalFiles}`,
  ];

  if (workspace.languages.length > 0) {
    const top = workspace.languages
      .slice(0, 6)
      .map((l) => `${l.language} (${l.files} files)`)
      .join(', ');
    lines.push(`- Languages: ${top}`);
  }

  if (git) {
    lines.push(`- Branch: ${git.branch || 'detached HEAD'}`);
    lines.push(`- Commits read: ${git.commits.length}`);
    if (git.firstCommitDate && git.lastCommitDate) {
      lines.push(
        `- History: ${git.firstCommitDate.toISOString().slice(0, 10)} to ${git.lastCommitDate.toISOString().slice(0, 10)}`,
      );
    }
    if (git.contributors.length > 0) {
      const top = git.contributors
        .slice(0, 5)
        .map((c) => `${c.name} (${c.commits})`)
        .join(', ');
      lines.push(`- Main contributors: ${top}`);
    }
    if (git.tags.length > 0) {
      lines.push(`- Latest tags: ${git.tags.slice(0, 5).map((t) => t.name).join(', ')}`);
    }
  } else {
    lines.push('- No Git history is available for this folder.');
  }

  return lines.join('\n');
}

function layoutSection(context: DocContext): string {
  const { workspace } = context;
  const lines = ['## Source layout', '```'];

  // Directory counts convey shape without listing thousands of paths.
  const counts = new Map<string, number>();
  for (const file of workspace.files) {
    const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '.';
    counts.set(dir, (counts.get(dir) ?? 0) + 1);
  }

  const ranked = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 40)
    .sort((a, b) => a[0].localeCompare(b[0]));

  for (const [dir, count] of ranked) {
    lines.push(`${dir}/  (${count} files)`);
  }
  lines.push('```');

  if (workspace.topLevelDirs.length > 0) {
    lines.push('', `Top-level directories: ${workspace.topLevelDirs.join(', ')}`);
  }
  return lines.join('\n');
}

function entryPointSection(context: DocContext): string {
  const { workspace } = context;
  if (workspace.entryPoints.length === 0) {
    return '';
  }
  return ['## Entry points', ...workspace.entryPoints.map((p) => `- ${p}`)].join('\n');
}

function manifestSection(context: DocContext): string {
  if (context.manifestContents.size === 0) {
    return '';
  }

  const lines = ['## Manifests'];
  for (const [path, content] of context.manifestContents) {
    lines.push('', `### ${path}`, '```', content.trim(), '```');
  }
  return lines.join('\n');
}

function dependencySection(context: DocContext): string {
  const { packages } = context.schema;
  if (packages.length === 0) {
    return '';
  }

  const lines = ['## Persistence dependencies', '', '| Package | Version | Role | Database |', '| --- | --- | --- | --- |'];
  for (const pkg of packages) {
    lines.push(`| ${pkg.name} | ${pkg.version} | ${pkg.kind} | ${pkg.dialect ?? '—'} |`);
  }
  return lines.join('\n');
}

function schemaSummarySection(context: DocContext): string {
  const { schema } = context;
  if (schema.tables.length === 0 && schema.plsqlPackages.length === 0) {
    return '';
  }

  const lines = ['## Persistence summary', `- Dialect: ${schema.dialect}`, `- Tables: ${schema.tables.length}`];
  if (schema.plsqlPackages.length > 0) {
    lines.push(`- Stored packages: ${schema.plsqlPackages.length}`);
  }
  if (schema.tables.length > 0) {
    lines.push(`- Table names: ${schema.tables.map((t) => t.name).join(', ')}`);
  }
  return lines.join('\n');
}

function schemaDetailSection(context: DocContext): string {
  const { schema } = context;
  if (schema.tables.length === 0 && schema.plsqlPackages.length === 0) {
    return '## Database schema\n\nNo schema definitions were found in this repository.';
  }

  const lines = ['## Database schema', `Dialect: ${schema.dialect}`];

  if (schema.sources.length > 0) {
    lines.push(`Declared in: ${schema.sources.join(', ')}`);
  }

  for (const table of schema.tables) {
    lines.push('', `### Table \`${table.name}\``);
    lines.push(`Declared in ${table.source.file}:${table.source.line} (${table.origin}).`);
    lines.push('', '| Column | Type | Key | Nullable | Default | References |');
    lines.push('| --- | --- | --- | --- | --- | --- |');

    for (const column of table.columns) {
      const key = column.primary ? 'PK' : column.unique ? 'unique' : '';
      const ref = column.references ? `${column.references.table}.${column.references.column}` : '';
      lines.push(
        `| ${column.name} | ${column.type} | ${key} | ${column.nullable ? 'yes' : 'no'} | ${column.default ?? ''} | ${ref} |`,
      );
    }

    const referencedBy = tablesReferencing(schema.tables, table.name);
    if (referencedBy.length > 0) {
      lines.push('', `Referenced by: ${referencedBy.join(', ')}`);
    }

    if (table.usages.length > 0) {
      lines.push('', 'Used by:');
      for (const usage of table.usages.slice(0, 20)) {
        lines.push(`- ${usage.file}:${usage.line} (${usage.kind}) — ${usage.excerpt}`);
      }
      if (table.usages.length > 20) {
        lines.push(`- … ${table.usages.length - 20} more call sites`);
      }
    }
  }

  for (const pkg of schema.plsqlPackages) {
    lines.push('', `### Package \`${pkg.name}\``);
    lines.push(
      `Declared in ${pkg.source.file}:${pkg.source.line}. Body ${pkg.hasBody ? 'present' : 'not found'}.`,
    );
    for (const routine of pkg.routines) {
      const params = routine.parameters
        .map((p) => `${p.name} ${p.mode} ${p.type}`)
        .join(', ');
      const returns = routine.returns ? ` returns ${routine.returns}` : '';
      lines.push(`- ${routine.kind} \`${routine.name}(${params})\`${returns}`);
    }
  }

  return lines.join('\n');
}

function tablesReferencing(tables: readonly Table[], tableName: string): string[] {
  const target = tableName.toLowerCase();
  return tables
    .filter((t) => t.foreignKeys.some((fk) => fk.referencesTable.toLowerCase() === target))
    .map((t) => t.name);
}

/** Commit subjects that suggest a decision worth recording. */
const DECISION_PATTERNS = [
  /\b(introduce|adopt|migrate|switch|replace|move|rewrite|redesign|restructure)\b/i,
  /\b(architecture|architectural|design|approach|strategy|convention)\b/i,
  /\b(add|remove|drop)\s+(dependency|library|framework|service|database)\b/i,
  /^(feat|refactor|perf|build)(\(.+\))?!?:/i,
];

/** Paths whose change usually marks a structural decision. */
const STRUCTURAL_PATHS =
  /(^|\/)(go\.mod|package\.json|Dockerfile|docker-compose\.ya?ml|Cargo\.toml|pom\.xml|requirements\.txt|pyproject\.toml|schema\.prisma|\.github\/workflows\/)/i;

function decisionCommitSection(context: DocContext): string {
  const git = context.git;
  if (!git || git.commits.length === 0) {
    return '## Commits\n\nNo commit history is available.';
  }

  const scored = git.commits
    .map((commit) => {
      let score = 0;
      for (const pattern of DECISION_PATTERNS) {
        if (pattern.test(commit.subject)) {
          score += 2;
        }
      }
      // A body is where a real rationale gets written down, and length is a
      // decent proxy for someone having bothered to explain themselves.
      if (commit.body.length > 120) {
        score += 3;
      }
      if (commit.files.some((f) => STRUCTURAL_PATHS.test(f.path))) {
        score += 2;
      }
      if (commit.files.length > 8) {
        score += 1;
      }
      return { commit, score };
    })
    .filter((entry) => entry.score >= 3)
    .sort((a, b) => b.score - a.score || b.commit.date.getTime() - a.commit.date.getTime())
    .slice(0, 25);

  if (scored.length === 0) {
    return '## Commits\n\nNo commits in the history look like architectural decisions.';
  }

  const lines = ['## Candidate decisions from the history'];
  for (const { commit } of scored) {
    lines.push('', `### ${commit.shortHash} — ${commit.subject}`);
    lines.push(`Date: ${commit.date.toISOString().slice(0, 10)} · Author: ${commit.author}`);
    if (commit.body) {
      lines.push('', commit.body);
    }
    if (commit.files.length > 0) {
      const shown = commit.files.slice(0, 12).map((f) => `${f.status} ${f.path}`);
      const extra = commit.files.length - shown.length;
      lines.push('', 'Files:', ...shown.map((f) => `- ${f}`));
      if (extra > 0) {
        lines.push(`- … ${extra} more`);
      }
    }
  }
  return lines.join('\n');
}

function releaseSection(context: DocContext): string {
  const git = context.git;
  if (!git || git.commits.length === 0) {
    return '## Releases\n\nNo commit history is available.';
  }

  const groups = groupByTag(git.commits, git.tags);
  const lines = ['## Releases and their commits'];

  for (const group of groups.slice(0, 12)) {
    const when = group.date ? ` (${group.date.toISOString().slice(0, 10)})` : '';
    lines.push('', `### ${group.tag}${when}`);
    for (const commit of group.commits.slice(0, 60)) {
      lines.push(`- ${commit.shortHash} ${commit.subject}`);
    }
    if (group.commits.length > 60) {
      lines.push(`- … ${group.commits.length - 60} more commits`);
    }
  }
  return lines.join('\n');
}

function recentWorkSection(context: DocContext): string {
  const git = context.git;
  if (!git || git.commits.length === 0) {
    return '';
  }
  const lines = ['## Recent work'];
  for (const commit of git.commits.slice(0, 40)) {
    lines.push(`- ${commit.subject}`);
  }
  return lines.join('\n');
}

/** projectNameFrom derives a display name for the repository. */
export function projectNameFrom(root: string, manifests: ReadonlyMap<string, string>): string {
  const packageJson = manifests.get('package.json');
  if (packageJson) {
    try {
      const parsed = JSON.parse(packageJson) as { name?: unknown };
      if (typeof parsed.name === 'string' && parsed.name.trim() !== '') {
        return parsed.name;
      }
    } catch {
      // Falling through to the directory name is better than failing here.
    }
  }

  const goMod = manifests.get('go.mod');
  if (goMod) {
    const module = /^module\s+(\S+)/m.exec(goMod)?.[1];
    if (module) {
      return basename(module);
    }
  }

  return basename(root);
}
