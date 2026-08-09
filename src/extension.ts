import * as vscode from 'vscode';
import { DocsTreeProvider } from './ui/treeProvider';
import { findDocType, type DocTypeId } from './core/docTypes';
import { runGenerate, runGenerateOne, runRefresh } from './commands/generate';
import { checkConsistency, reportFindings } from './commands/checkConsistency';

/**
 * activate wires the commands and the tree view.
 *
 * Nothing here reaches the filesystem or a language model: activation runs on
 * every window that opens a folder, and work done at this point is work every
 * user pays for whether or not they ever run a command.
 */
export function activate(context: vscode.ExtensionContext): void {
  const tree = new DocsTreeProvider();
  const refreshTree = () => tree.refresh();

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('docsagent.docs', tree),

    vscode.commands.registerCommand('docsagent.generateAll', () =>
      withWorkspace((folder) => runGenerate(folder, refreshTree)),
    ),
    vscode.commands.registerCommand('docsagent.generateOne', (docTypeId?: DocTypeId) =>
      withWorkspace((folder) => runGenerateOne(folder, refreshTree, docTypeId)),
    ),
    vscode.commands.registerCommand('docsagent.refresh', () =>
      withWorkspace((folder) => runRefresh(folder, refreshTree)),
    ),
    vscode.commands.registerCommand('docsagent.checkConsistency', () =>
      withWorkspace(async (folder) => reportFindings(await checkConsistency(folder))),
    ),
    vscode.commands.registerCommand('docsagent.openPreview', (docTypeId?: string) =>
      openPreview(docTypeId),
    ),

    // A document written or deleted outside the extension still changes what
    // the tree should show, so the view follows the output directory rather
    // than only its own writes.
    watchOutputDir(tree),
  );
}

export function deactivate(): void {
  // Everything is registered through context.subscriptions, which VS Code
  // disposes for us.
}

/**
 * withWorkspace runs an action against the open folder.
 *
 * Errors are caught here rather than in each command: an unhandled rejection
 * in a command handler surfaces to the user as a bare stack trace in the
 * developer console, which they will never see.
 */
async function withWorkspace(
  action: (folder: vscode.WorkspaceFolder) => Promise<void>,
): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    void vscode.window.showErrorMessage(
      'DocsAgent needs an open folder: it documents the repository in the workspace.',
    );
    return;
  }

  try {
    await action(folder);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(`DocsAgent failed: ${message}`);
  }
}

async function openPreview(docTypeId?: string): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    return;
  }

  const docType = docTypeId ? findDocType(docTypeId) : undefined;
  if (!docType) {
    void vscode.window.showInformationMessage('DocsAgent: choose a document from the sidebar.');
    return;
  }

  const outputDir =
    vscode.workspace.getConfiguration('docsagent').get<string>('outputDir') ?? 'docs';
  const uri = vscode.Uri.joinPath(folder.uri, outputDir, docType.relPath);

  try {
    await vscode.workspace.fs.stat(uri);
  } catch {
    // Offering to generate it is more useful than reporting its absence: the
    // user clicked the document because they wanted to read it.
    const choice = await vscode.window.showInformationMessage(
      `${docType.label} has not been generated yet.`,
      'Generate It',
    );
    if (choice === 'Generate It') {
      await vscode.commands.executeCommand('docsagent.generateOne', docType.id);
    }
    return;
  }

  // Markdown has a built-in preview, and using it means Mermaid diagrams
  // render through whatever extension the user already trusts for that.
  await vscode.commands.executeCommand('markdown.showPreview', uri);
}

/** watchOutputDir refreshes the tree when generated documents change on disk. */
function watchOutputDir(tree: DocsTreeProvider): vscode.Disposable {
  const outputDir =
    vscode.workspace.getConfiguration('docsagent').get<string>('outputDir') ?? 'docs';
  const watcher = vscode.workspace.createFileSystemWatcher(`**/${outputDir}/**/*.md`);

  const refresh = () => tree.refresh();
  watcher.onDidCreate(refresh);
  watcher.onDidDelete(refresh);
  watcher.onDidChange(refresh);

  return watcher;
}
