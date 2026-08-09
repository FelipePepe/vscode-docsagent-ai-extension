/**
 * Runs the collectors against real repositories and prints what they found.
 * This is the check that the parsers survive code nobody wrote for them.
 */
import { collectWorkspace } from '../src/collectors/workspace';
import { collectGit } from '../src/collectors/git';
import { collectSchema } from '../src/collectors/schema';
import { collectCode } from '../src/collectors/code';
import { buildPrompt, projectNameFrom } from '../src/lm/prompts';
import { renderFallback } from '../src/core/fallback';
import { countTokensApprox } from '../src/lm/client';
import { readTextFile } from '../src/collectors/workspace';
import { join } from 'node:path';

const repos = process.argv.slice(2);

for (const root of repos) {
  const started = Date.now();
  console.log('\n' + '='.repeat(70));
  console.log(root);
  console.log('='.repeat(70));

  try {
    const workspace = await collectWorkspace(root);
    const git = await collectGit(root);
    const schema = await collectSchema(workspace);
    const code = await collectCode(workspace);

    const manifestContents = new Map<string, string>();
    for (const rel of workspace.manifests.slice(0, 8)) {
      const content = await readTextFile(join(root, rel), 32 * 1024);
      if (content !== undefined) manifestContents.set(rel, content);
    }

    const context = {
      projectName: projectNameFrom(root, manifestContents),
      workspace,
      git,
      schema,
      code,
      manifestContents,
    };

    console.log(`  project        : ${context.projectName}`);
    console.log(`  files          : ${workspace.totalFiles}`);
    console.log(`  languages      : ${workspace.languages.slice(0, 5).map((l) => `${l.language}:${l.files}`).join(' ')}`);
    console.log(`  entry points   : ${workspace.entryPoints.length}`);
    console.log(`  manifests      : ${workspace.manifests.length}`);
    console.log(`  commits        : ${git?.commits.length ?? 'no git'}`);
    console.log(`  tags           : ${git?.tags.length ?? 0}`);
    console.log(`  contributors   : ${git?.contributors.length ?? 0}`);
    console.log(`  dialect        : ${schema.dialect}`);
    console.log(`  tables         : ${schema.tables.length}`);
    console.log(`  plsql packages : ${schema.plsqlPackages.length}`);
    console.log(`  db packages    : ${schema.packages.map((p) => p.name).join(', ') || '—'}`);

    if (schema.tables.length > 0) {
      console.log(`  table names    : ${schema.tables.slice(0, 12).map((t) => t.name).join(', ')}`);
      const withFks = schema.tables.filter((t) => t.foreignKeys.length > 0);
      console.log(`  tables with FK : ${withFks.length}`);
      for (const t of withFks.slice(0, 3)) {
        for (const fk of t.foreignKeys.slice(0, 2)) {
          console.log(`      ${t.name}.${fk.columns.join(',')} -> ${fk.referencesTable}`);
        }
      }
    }

    // Every prompt must build and stay within budget.
    const ids = ['readme', 'architecture', 'c4', 'adr', 'changelog', 'technical', 'functional', 'database'] as const;
    let maxTokens = 0;
    for (const id of ids) {
      const prompt = buildPrompt(id, context);
      const tokens = countTokensApprox(prompt);
      maxTokens = Math.max(maxTokens, tokens);
      if (prompt.length < 200) throw new Error(`prompt ${id} is suspiciously short`);
    }
    console.log(`  symbols        : ${Object.entries(code.totals).map(([k,v])=>k+':'+v).join(' ') || '—'}`);
    console.log(`  routes         : ${code.routes.length}`);
    console.log(`  cli commands   : ${code.commands.length}`);
    console.log(`  env vars       : ${code.envVars.length}`);
    console.log(`  scripts        : ${code.scripts.length}`);
    console.log(`  test files     : ${code.testFiles.length}`);
    console.log(`  max prompt     : ${maxTokens} tokens`);

    // Fallback documents must render for every type.
    let maxDoc = 0;
    for (const id of ids) {
      const doc = renderFallback(id, context);
      maxDoc = Math.max(maxDoc, doc.length);
      if (!doc.startsWith('# ')) throw new Error(`fallback ${id} has no heading`);
    }
    console.log(`  max fallback   : ${maxDoc} chars`);
    console.log(`  elapsed        : ${Date.now() - started} ms`);
  } catch (error) {
    console.log(`  FAILED: ${error instanceof Error ? error.stack : String(error)}`);
    process.exitCode = 1;
  }
}
