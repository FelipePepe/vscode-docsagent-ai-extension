import * as vscode from 'vscode';
import { generate, type RunResult } from '../core/engine';
import { allDocTypes, resolveDocTypes, type DocTypeId } from '../core/docTypes';

/** Settings is the resolved configuration for one run. */
interface Settings {
  outputDir: string;
  docTypes: DocTypeId[];
  modelFamily: string;
  incremental: boolean;
  packagesDir: string;
}

function readSettings(): Settings {
  const config = vscode.workspace.getConfiguration('docsagent');
  const configured = config.get<string[]>('docTypes') ?? [];
  const resolved = resolveDocTypes(configured);

  return {
    outputDir: config.get<string>('outputDir') ?? 'docs',
    docTypes: (resolved.length > 0 ? resolved : [...allDocTypes()]).map((d) => d.id),
    modelFamily: config.get<string>('model') ?? '',
    incremental: config.get<boolean>('incremental') ?? true,
    packagesDir: config.get<string>('oracle.packagesDir') ?? '',
  };
}

/** runGenerate generates every configured document. */
export async function runGenerate(
  folder: vscode.WorkspaceFolder,
  onDone: () => void,
): Promise<void> {
  const settings = readSettings();
  await runWithProgress(folder, settings, settings.docTypes, false, onDone);
}

/** runGenerateOne asks which document to generate, then generates only that. */
export async function runGenerateOne(
  folder: vscode.WorkspaceFolder,
  onDone: () => void,
  preselected?: DocTypeId,
): Promise<void> {
  const settings = readSettings();
  const available = resolveDocTypes(settings.docTypes);

  let chosen = preselected;
  if (!chosen) {
    const picked = await vscode.window.showQuickPick(
      available.map((d) => ({ label: d.label, detail: d.description, id: d.id })),
      { placeHolder: 'Which document should DocsAgent generate?' },
    );
    if (!picked) {
      return;
    }
    chosen = picked.id;
  }

  // Generating one document on request means generating it, not being told it
  // was already up to date.
  await runWithProgress(folder, settings, [chosen], true, onDone);
}

/** runRefresh regenerates only what the evidence says has changed. */
export async function runRefresh(
  folder: vscode.WorkspaceFolder,
  onDone: () => void,
): Promise<void> {
  const settings = { ...readSettings(), incremental: true };
  await runWithProgress(folder, settings, settings.docTypes, false, onDone);
}

async function runWithProgress(
  folder: vscode.WorkspaceFolder,
  settings: Settings,
  docTypes: readonly DocTypeId[],
  force: boolean,
  onDone: () => void,
): Promise<void> {
  const result = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'DocsAgent',
      cancellable: true,
    },
    async (progress, token) =>
      generate(
        {
          root: folder.uri.fsPath,
          outputDir: settings.outputDir,
          docTypes,
          modelFamily: settings.modelFamily,
          incremental: force ? false : settings.incremental,
          packagesDir: settings.packagesDir,
          overwriteEdited: force,
        },
        (message, increment) => progress.report({ message, ...(increment ? { increment } : {}) }),
        token,
      ),
  );

  onDone();
  await reportResult(result);
}

/**
 * reportResult summarises the run.
 *
 * Failures are surfaced as warnings with the reason attached rather than
 * folded into a count: a run that quietly reports "3 of 8 written" leaves the
 * user with no idea what went wrong or whether to retry.
 */
async function reportResult(result: RunResult): Promise<void> {
  if (result.results.length === 0) {
    void vscode.window.showInformationMessage('DocsAgent: nothing to do.');
    return;
  }

  const written = result.results.filter((r) => r.outcome === 'written');
  const fallback = result.results.filter((r) => r.outcome === 'fallback');
  const skipped = result.results.filter((r) => r.outcome === 'skipped');
  const failed = result.results.filter((r) => r.outcome === 'failed');

  const parts: string[] = [];
  if (written.length > 0) {
    parts.push(`${written.length} written`);
  }
  if (fallback.length > 0) {
    parts.push(`${fallback.length} without a model`);
  }
  if (skipped.length > 0) {
    parts.push(`${skipped.length} unchanged`);
  }
  if (failed.length > 0) {
    parts.push(`${failed.length} failed`);
  }

  const summary = `DocsAgent: ${parts.join(', ')}.`;

  if (failed.length > 0) {
    const detail = failed.map((r) => `${r.docType.label}: ${r.detail}`).join('; ');
    const choice = await vscode.window.showWarningMessage(`${summary} ${detail}`, 'Open Folder');
    if (choice === 'Open Folder') {
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(result.outputDir));
    }
    return;
  }

  const first = written[0] ?? fallback[0];
  const actions = first?.path ? ['Open'] : [];
  const choice = await vscode.window.showInformationMessage(summary, ...actions);
  if (choice === 'Open' && first?.path) {
    await vscode.window.showTextDocument(vscode.Uri.file(first.path), { preview: true });
  }
}
