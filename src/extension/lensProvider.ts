import * as vscode from 'vscode';
import { buildLenses, type Lens } from '../core/lenses';
import { pathKey, type Platform } from '../core/roots';
import { toRange } from './convert';
import type { ConfigStore } from './store';

/** Says above a value whether another file overrides it. Never changes the file. */
export class LensProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;
  private lenses = new Map<string, Lens[]>();
  private platform: Platform = 'linux';
  private readonly subscription: vscode.Disposable;

  constructor(store: ConfigStore) {
    this.subscription = vscode.Disposable.from(
      store.onDidChange(async () => {
        const state = await store.get().catch(() => undefined);
        const found = state ? buildLenses(state.snapshot, state.problems) : new Map<string, Lens[]>();
        if (state) this.platform = state.platform;
        this.lenses = new Map([...found].map(([file, list]) => [pathKey(file, this.platform), list]));
        this.changed.fire();
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('configStudio.codeLens')) this.changed.fire();
      }),
      vscode.languages.registerCodeLensProvider([{ scheme: 'file', pattern: '**/*.json' }, { scheme: 'file', pattern: '**/*.md' }], this),
    );
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    // Positions come from the saved file, so they are wrong while there are unsaved changes.
    if (document.isDirty || !vscode.workspace.getConfiguration('configStudio').get<boolean>('codeLens', true)) return [];
    return (this.lenses.get(pathKey(document.uri.fsPath, this.platform)) ?? []).map((lens) => new vscode.CodeLens(toRange(lens.range), toCommand(lens)));
  }

  dispose(): void {
    vscode.Disposable.from(this.subscription, this.changed).dispose();
  }
}

function toCommand(lens: Lens): vscode.Command {
  if (lens.key !== undefined) return { title: `${lens.title} | Show effective value`, command: 'configStudio.showEffectiveValue', arguments: [lens.key] };
  if (!lens.open) return { title: lens.title, command: '' };
  return { title: lens.title, command: 'vscode.open', arguments: [vscode.Uri.file(lens.open.file), { selection: toRange(lens.open.range), preview: true }] };
}
