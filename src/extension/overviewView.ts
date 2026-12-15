import * as vscode from 'vscode';
import { buildOverview, type OverviewNode } from '../core/overview';
import type { ConfigStore } from './store';

/** Draws the Overview tree. What it contains is decided in the core. */
export class OverviewProvider implements vscode.TreeDataProvider<OverviewNode>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private shown: string | undefined;
  private readonly subscription: vscode.Disposable;

  constructor(private readonly store: ConfigStore) {
    this.subscription = store.onDidChange(() => void this.update());
  }

  async getChildren(node?: OverviewNode): Promise<OverviewNode[]> {
    if (node) return node.children ?? [];
    const nodes = await this.load();
    this.shown = JSON.stringify(nodes);
    return nodes;
  }

  getTreeItem(node: OverviewNode): vscode.TreeItem {
    const item = new vscode.TreeItem(node.label, node.children ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.id = node.id;
    item.description = node.description ?? '';
    item.tooltip = node.tooltip ?? node.label;
    if (node.icon) item.iconPath = new vscode.ThemeIcon(node.icon);
    if (node.open) {
      const { start, end } = node.open.range;
      const selection = new vscode.Range(start.line, start.character, end.line, end.character);
      item.command = {
        command: 'vscode.open',
        title: 'Open File',
        arguments: [vscode.Uri.file(node.open.file), { selection, preview: true } satisfies vscode.TextDocumentShowOptions],
      };
    }
    return item;
  }

  /** Redraws only when something visible changed, so the tree doesn't flicker. */
  private async update(): Promise<void> {
    if (this.shown !== undefined && JSON.stringify(await this.load()) !== this.shown) this.changed.fire();
  }

  private async load(): Promise<OverviewNode[]> {
    try {
      return buildOverview(await this.store.get());
    } catch {
      // The error isn't shown or logged: it could quote a file.
      return [{ id: 'failed', label: 'The configuration could not be read. Try Refresh.', icon: 'error' }];
    }
  }

  dispose(): void {
    vscode.Disposable.from(this.subscription, this.changed).dispose();
  }
}
