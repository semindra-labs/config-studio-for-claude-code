import * as vscode from 'vscode';

const SCHEME = 'config-studio';

/** A made-up address for a row with a problem. Only used to colour it and to add a mark at its right. */
export function problemUri(id: string, problem: 'error' | 'warning'): vscode.Uri {
  return vscode.Uri.from({ scheme: SCHEME, path: `/${problem}`, query: id });
}

export class ProblemDecorations implements vscode.FileDecorationProvider, vscode.Disposable {
  private readonly registration = vscode.window.registerFileDecorationProvider(this);

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== SCHEME) return undefined;
    return uri.path === '/error'
      ? new vscode.FileDecoration('✖', 'Has an error', new vscode.ThemeColor('list.errorForeground'))
      : new vscode.FileDecoration('⚠', 'Has a warning', new vscode.ThemeColor('list.warningForeground'));
  }

  dispose(): void {
    this.registration.dispose();
  }
}
