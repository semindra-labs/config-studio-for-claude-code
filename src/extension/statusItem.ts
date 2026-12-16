import * as vscode from 'vscode';
import { plural } from '../core/ladder';
import type { ConfigStore } from './store';

export function createStatusItem(store: ConfigStore): vscode.Disposable {
  const item = vscode.window.createStatusBarItem('configStudio.status', vscode.StatusBarAlignment.Left);
  item.name = 'Claude Code Config Studio';
  item.command = 'workbench.view.extension.configStudio';
  const update = async () => {
    const state = await store.get().catch(() => undefined);
    if (!state) return item.hide();
    const files = new Set([state.snapshot.shared, ...state.snapshot.projects].flatMap((l) => l.files.map((f) => f.path))).size;
    item.text = `$(settings-gear) Claude Code Config Studio: ${plural(files, 'file')}`;
    item.tooltip = `${plural(files, 'Claude Code configuration file')} found. ${problemCounts(state.problems)}`;
    item.show();
  };
  return vscode.Disposable.from(item, store.onDidChange(() => void update()));
}

export function problemCounts(problems: readonly { severity: string }[]): string {
  const count = (severity: string) => problems.filter((p) => p.severity === severity).length;
  return `${plural(count('error'), 'error')}, ${plural(count('warning'), 'warning')}, ${plural(count('info'), 'note')}.`;
}
