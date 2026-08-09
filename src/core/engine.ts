import * as vscode from 'vscode';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { collectGit } from '../collectors/git';
import { collectWorkspace, readTextFile } from '../collectors/workspace';
import { collectCode } from '../collectors/code';
import { collectSchema, emptySchema } from '../collectors/schema';
import { availableEvidence, buildPrompt, projectNameFrom, type DocContext } from '../lm/prompts';
import { isWorthWriting } from './templates';
import { selectModel, type LmClient } from '../lm/client';
import { renderFallback } from './fallback';
import { allDocTypes, resolveDocTypes, type DocType, type DocTypeId } from './docTypes';
import { decide, loadMeta, recordSection, saveMeta } from './meta';
import { writeAtomic } from '../util/fsAtomic';
import { sha256 } from '../util/hash';

/** Outcome is what happened to one document. */
export type Outcome = 'written' | 'skipped' | 'failed' | 'fallback';

/** DocResult reports the fate of one document. */
export interface DocResult {
  docType: DocType;
  outcome: Outcome;
  /** Human-readable explanation, shown in the summary. */
  detail: string;
  /** Absolute path written, when something was written. */
  path?: string;
}

/** RunResult is the outcome of a whole generation run. */
export interface RunResult {
  results: DocResult[];
  /** Model used, or undefined when documents were built without one. */
  model?: string;
  outputDir: string;
}

/** RunOptions controls one generation run. */
export interface RunOptions {
  root: string;
  outputDir: string;
  docTypes: readonly DocTypeId[];
  /** Preferred model family; empty means no preference. */
  modelFamily: string;
  /** Skip documents whose evidence has not changed. */
  incremental: boolean;
  /** Extra directory holding Oracle package files. */
  packagesDir: string;
  /** Overwrite documents the user has edited by hand. */
  overwriteEdited: boolean;
}

/** Progress reports a step to the caller. */
export type Progress = (message: string, increment?: number) => void;

/**
 * generate produces the requested documents.
 *
 * Collection happens once and is shared across documents: walking the tree and
 * reading the history are the slow parts, and each document needs a different
 * slice of the same evidence rather than evidence of its own.
 */
export async function generate(
  options: RunOptions,
  progress: Progress,
  token: vscode.CancellationToken,
): Promise<RunResult> {
  const outputDir = join(options.root, options.outputDir);
  const docTypes = resolveDocTypes(options.docTypes);
  const selected = docTypes.length > 0 ? docTypes : [...allDocTypes()];

  progress('Reading the workspace…');
  const context = await collectContext(options);
  if (token.isCancellationRequested) {
    return { results: [], outputDir };
  }

  progress('Selecting a language model…');
  const client = await selectModel(options.modelFamily);

  const meta = await loadMeta(outputDir);
  const results: DocResult[] = [];
  const step = 90 / Math.max(selected.length, 1);

  for (const docType of selected) {
    if (token.isCancellationRequested) {
      break;
    }

    progress(`Generating ${docType.label}…`, step);
    results.push(await generateOne(docType, context, client, options, meta, outputDir, token));
  }

  meta.generatedAt = new Date().toISOString();
  if (context.git?.head) {
    meta.head = context.git.head;
  }
  await saveMeta(outputDir, meta);

  return { results, ...(client ? { model: client.describe() } : {}), outputDir };
}

async function generateOne(
  docType: DocType,
  context: DocContext,
  client: LmClient | undefined,
  options: RunOptions,
  meta: Awaited<ReturnType<typeof loadMeta>>,
  outputDir: string,
  token: vscode.CancellationToken,
): Promise<DocResult> {
  const target = join(outputDir, docType.relPath);

  // A document whose subject is absent is not written at all. Asked for a
  // database guide, a model handed no schema will describe the schema such a
  // project would plausibly have — pages of hedged prose about tables that do
  // not exist. Not asking is the only reliable fix.
  if (!isWorthWriting(docType.id, availableEvidence(context))) {
    // A file left by an earlier run, when the subject did exist, is now
    // stale and says so about a repository that has changed. Naming it is
    // better than silently leaving it to be believed.
    const stale = (await readFileOrUndefined(target)) !== undefined;
    return {
      docType,
      outcome: 'skipped',
      detail: stale
        ? 'the repository has nothing of this kind to document; the existing file is out of date'
        : 'the repository has nothing of this kind to document',
      path: target,
    };
  }

  const prompt = buildPrompt(docType.id, context);
  const inputsHash = sha256(prompt);
  const existing = await readFileOrUndefined(target);

  if (options.incremental) {
    const decision = decide(meta, docType.id, inputsHash, existing);

    if (!decision.regenerate) {
      return { docType, outcome: 'skipped', detail: 'evidence unchanged', path: target };
    }
    if (decision.reason === 'edited-by-hand' && !options.overwriteEdited) {
      return {
        docType,
        outcome: 'skipped',
        detail: 'edited by hand since it was generated',
        path: target,
      };
    }
  }

  // Without a model the document is still worth producing from structured
  // evidence alone: tables, diagrams and history are facts, and a reader is
  // better served by those than by nothing.
  if (!client) {
    const content = renderFallback(docType.id, context);
    await writeAtomic(target, content);
    recordSection(meta, docType.id, inputsHash, content);
    return {
      docType,
      outcome: 'fallback',
      detail: 'no language model available; wrote structured data only',
      path: target,
    };
  }

  const response = await client.send(prompt, token);

  if (!response.ok) {
    // A refusal or an exhausted quota should not leave the user empty-handed
    // when there is structured evidence to write.
    if (response.reason === 'quota' || response.reason === 'blocked') {
      const content = renderFallback(docType.id, context);
      await writeAtomic(target, content);
      recordSection(meta, docType.id, inputsHash, content);
      return {
        docType,
        outcome: 'fallback',
        detail: `${response.detail}; wrote structured data only`,
        path: target,
      };
    }
    return { docType, outcome: 'failed', detail: response.detail };
  }

  if (response.text.trim() === '') {
    return { docType, outcome: 'failed', detail: 'the model returned nothing' };
  }

  const content = withFooter(response.text, context);
  await writeAtomic(target, content);
  recordSection(meta, docType.id, inputsHash, content);
  return { docType, outcome: 'written', detail: 'generated', path: target };
}

/**
 * collectContext gathers every source of evidence once.
 */
async function collectContext(options: RunOptions): Promise<DocContext> {
  const workspace = await collectWorkspace(options.root);
  const git = await collectGit(options.root);

  const manifestContents = new Map<string, string>();
  for (const relPath of workspace.manifests.slice(0, 8)) {
    const content = await readTextFile(join(options.root, relPath), 32 * 1024);
    if (content !== undefined) {
      manifestContents.set(relPath, content);
    }
  }

  let schema;
  try {
    schema = await collectSchema(workspace, {
      ...(options.packagesDir ? { packagesDir: options.packagesDir } : {}),
    });
  } catch {
    // A parser failure on one unusual file must not sink the whole run; the
    // other documents do not depend on the schema at all.
    schema = emptySchema();
  }

  let code;
  try {
    code = await collectCode(workspace);
  } catch {
    code = {
      modules: [],
      routes: [],
      commands: [],
      envVars: [],
      scripts: [],
      testFiles: [],
      totals: {},
    };
  }

  return {
    projectName: projectNameFrom(options.root, manifestContents),
    workspace,
    git,
    schema,
    code,
    manifestContents,
  };
}

async function readFileOrUndefined(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * withFooter marks the document as generated.
 *
 * A reader who does not know a file is generated will edit it, and the edit
 * will be reported as a hand edit on the next run — or lost. Saying so in the
 * file is the cheapest way to prevent that.
 */
function withFooter(content: string, context: DocContext): string {
  const when = new Date().toISOString().slice(0, 10);
  const head = context.git?.head ? ` from \`${context.git.head}\`` : '';
  return `${content.trimEnd()}\n\n---\n\n*Generated by DocsAgent on ${when}${head}. Edits here are replaced on the next run.*\n`;
}
