import * as vscode from 'vscode';
import { needsAttention } from '../core/check/problems';
import { plural } from '../core/ladder';
import type { ConfigStore } from './store';

export function createStatusItem(store: ConfigStore): vscode.Disposable {
  const item = vscode.window.createStatusBarItem('configStudio.status', vscode.StatusBarAlignment.Left);
  item.name = 'Config Studio for Claude Code';
  item.command = 'workbench.view.extension.configStudio';
  const update = async () => {
    const state = await store.get().catch(() => undefined);
    if (!state) return item.hide();
    const files = new Set([state.snapshot.shared, ...state.snapshot.projects].flatMap((l) => l.files.map((f) => f.path))).size;
    const count = needsAttention(state.problems).length;
    item.text = `$(settings-gear) Config Studio for Claude Code: ${count ? plural(count, 'problem') : 'no problems'}`;
    item.tooltip = `${plural(files, 'Claude Code configuration file')} found. ${problemCounts(state.problems)}`;
    item.show();
  };
  return vscode.Disposable.from(item, store.onDidChange(() => void update()));
}

/** The number of problems, on the icon in the activity bar. */
export function showBadge(view: vscode.TreeView<unknown>, store: ConfigStore): vscode.Disposable {
  return store.onDidChange(async () => {
    const state = await store.get().catch(() => undefined);
    const value = needsAttention(state?.problems ?? []).length;
    view.badge = value ? { value, tooltip: `${plural(value, 'problem')} in your Claude Code configuration` } : undefined;
  });
}

export function problemCounts(problems: readonly { severity: string }[]): string {
  const count = (severity: string) => problems.filter((p) => p.severity === severity).length;
  return `${plural(count('error'), 'error')}, ${plural(count('warning'), 'warning')}, ${plural(count('info'), 'note')}.`;
}
