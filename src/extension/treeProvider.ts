import * as vscode from 'vscode';
import type { TreeNode } from '../core/tree';
import { toRange } from './convert';
import { problemUri } from './decorations';
import type { ConfigStore, State } from './store';

/** Draws a tree. What it contains is decided in the core. */
export class ConfigTreeProvider implements vscode.TreeDataProvider<TreeNode>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private shown: string | undefined;
  private readonly subscription: vscode.Disposable;

  constructor(
    private readonly store: ConfigStore,
    private readonly build: (state: State) => TreeNode[],
  ) {
    this.subscription = store.onDidChange(() => void this.update());
  }

  async getChildren(node?: TreeNode): Promise<TreeNode[]> {
    if (node) return node.children ?? [];
    const nodes = await this.load();
    this.shown = JSON.stringify(nodes);
    return nodes;
  }

  getTreeItem(node: TreeNode): vscode.TreeItem {
    const item = new vscode.TreeItem(node.label, state(node));
    item.id = node.id;
    item.description = node.description ?? '';
    item.tooltip = node.tooltip ?? node.label;
    if (node.icon) item.iconPath = new vscode.ThemeIcon(node.icon, iconColor(node.icon));
    if (node.edit) item.contextValue = `configStudio.edit.${node.edit}`;
    if (node.form) item.contextValue = 'configStudio.form';
    if (node.add) item.contextValue = `configStudio.add.${node.add}`;
    if (node.problem) item.resourceUri = problemUri(node.id, node.problem);
    if (node.open) {
      const selection = toRange(node.open.range);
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

  private async load(): Promise<TreeNode[]> {
    try {
      return this.build(await this.store.get());
    } catch {
      // The error isn't shown or logged: it could quote a file.
      return [{ id: 'failed', label: 'The configuration could not be read. Try Refresh.', icon: 'error' }];
    }
  }

  dispose(): void {
    vscode.Disposable.from(this.subscription, this.changed).dispose();
  }
}

function state(node: TreeNode): vscode.TreeItemCollapsibleState {
  if (!node.children) return vscode.TreeItemCollapsibleState.None;
  return node.expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed;
}

function iconColor(icon: string): vscode.ThemeColor | undefined {
  return icon === 'error' || icon === 'warning' ? new vscode.ThemeColor(`list.${icon}Foreground`) : undefined;
}
