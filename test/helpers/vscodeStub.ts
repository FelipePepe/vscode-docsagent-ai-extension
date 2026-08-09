/**
 * A minimal stand-in for the `vscode` module.
 *
 * The editor injects the real module at runtime, so it cannot be imported in a
 * plain Node test. Only the surface the pure helpers touch is provided here;
 * anything that genuinely needs the editor belongs in an integration test run
 * inside an Extension Development Host, not here.
 */

export class LanguageModelError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }

  static NoPermissions = { name: 'NoPermissions' };
  static Blocked = { name: 'Blocked' };
  static NotFound = { name: 'NotFound' };
}

export class CancellationError extends Error {}

export const LanguageModelChatMessage = {
  User: (content: string) => ({ role: 1, content }),
};

export const lm = {
  selectChatModels: async () => [],
};

export const workspace = {
  getConfiguration: () => ({ get: () => undefined }),
  workspaceFolders: undefined,
};

export const window = {
  showInformationMessage: async () => undefined,
  showWarningMessage: async () => undefined,
  showErrorMessage: async () => undefined,
};

export const commands = {
  executeCommand: async () => undefined,
};

export const Uri = {
  file: (path: string) => ({ fsPath: path, path }),
  joinPath: (base: { fsPath: string }, ...parts: string[]) => ({
    fsPath: [base.fsPath, ...parts].join('/'),
    path: [base.fsPath, ...parts].join('/'),
  }),
};

export const ProgressLocation = { Notification: 15 };

export class ThemeIcon {
  constructor(
    readonly id: string,
    readonly color?: unknown,
  ) {}
}

export class ThemeColor {
  constructor(readonly id: string) {}
}

export class EventEmitter<T> {
  private listeners: ((value: T) => void)[] = [];
  readonly event = (listener: (value: T) => void) => {
    this.listeners.push(listener);
    return { dispose: () => undefined };
  };
  fire(value: T): void {
    for (const listener of this.listeners) {
      listener(value);
    }
  }
}

export class TreeItem {
  description?: string;
  tooltip?: string;
  contextValue?: string;
  iconPath?: unknown;
  command?: unknown;
  constructor(
    readonly label: string,
    readonly collapsibleState?: number,
  ) {}
}

export const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 };
