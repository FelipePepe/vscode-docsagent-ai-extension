import * as vscode from 'vscode';
import { join } from 'node:path';
import { allDocTypes, resolveDocTypes, type DocType } from '../core/docTypes';
import { loadMeta, type Meta } from '../core/meta';
import { sha256 } from '../util/hash';

/** DocState is where one document stands relative to the workspace. */
export type DocState = 'missing' | 'generated' | 'stale' | 'edited';

/** DocNode is one row in the tree. */
export class DocNode extends vscode.TreeItem {
  constructor(
    readonly docType: DocType,
    readonly state: DocState,
  ) {
    super(docType.label, vscode.TreeItemCollapsibleState.None);

    this.description = describeState(state);
    this.tooltip = docType.description;
    this.contextValue = `doc:${docType.id}`;
    this.iconPath = iconFor(state);
    this.command = {
      command: 'docsagent.openPreview',
      title: 'Open Preview',
      arguments: [docType.id],
    };
  }
}

function describeState(state: DocState): string {
  switch (state) {
    case 'generated':
      return 'up to date';
    case 'stale':
      return 'out of date';
    case 'edited':
      return 'edited by hand';
    case 'missing':
      return 'not generated';
  }
}

function iconFor(state: DocState): vscode.ThemeIcon {
  switch (state) {
    case 'generated':
      return new vscode.ThemeIcon('check', new vscode.ThemeColor('charts.green'));
    case 'stale':
      return new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.yellow'));
    case 'edited':
      return new vscode.ThemeIcon('edit', new vscode.ThemeColor('charts.blue'));
    case 'missing':
      return new vscode.ThemeIcon('circle-outline');
  }
}

/**
 * DocsTreeProvider lists the configured documents and how current each one is.
 *
 * State comes from the filesystem rather than from memory so the view stays
 * honest when documents are edited or deleted outside the extension.
 */
export class DocsTreeProvider implements vscode.TreeDataProvider<DocNode> {
  private readonly changed = new vscode.EventEmitter<DocNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;

  refresh(): void {
    this.changed.fire(undefined);
  }

  getTreeItem(element: DocNode): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: DocNode): Promise<DocNode[]> {
    // The tree is one level deep: documents have no children of their own.
    if (element) {
      return [];
    }

    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      return [];
    }

    const config = vscode.workspace.getConfiguration('docsagent');
    const enabledIds = config.get<string[]>('docTypes') ?? [];
    const selected = enabledIds.length > 0 ? resolveDocTypes(enabledIds) : [...allDocTypes()];
    const outputDir = config.get<string>('outputDir') ?? 'docs';

    // The record is read once for the whole tree rather than per row: it is
    // one small file, and eight reads of it would be eight chances to catch it
    // mid-write during a generation run.
    const meta = await loadMeta(join(folder.uri.fsPath, outputDir));

    const nodes: DocNode[] = [];
    for (const docType of selected) {
      const uri = vscode.Uri.joinPath(folder.uri, outputDir, docType.relPath);
      nodes.push(new DocNode(docType, await stateOf(uri, meta, docType.id)));
    }
    return nodes;
  }
}

/**
 * stateOf works out how current a document is.
 *
 * A file whose content no longer matches what was recorded has been edited by
 * hand, which is reported distinctly from being out of date: the two call for
 * opposite responses from the reader.
 */
async function stateOf(
  uri: vscode.Uri,
  meta: Meta,
  docTypeId: DocType['id'],
): Promise<DocState> {
  let content: string;
  try {
    content = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
  } catch {
    return 'missing';
  }

  const section = meta.sections[docTypeId];
  if (!section) {
    // The file exists but DocsAgent did not write it, so there is nothing to
    // compare it against.
    return 'edited';
  }

  return sha256(content) === section.outputHash ? 'generated' : 'edited';
}
