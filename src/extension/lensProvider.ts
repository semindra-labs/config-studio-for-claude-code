import * as vscode from 'vscode';
import { formFiles } from '../core/edit/form';
import { buildLenses, type Lens } from '../core/lenses';
import { pathKey, type Platform } from '../core/roots';
import { toRange } from './convert';
import type { ConfigStore } from './store';

/** Says above a value whether another file overrides it. Never changes the file. */
export class LensProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;
  private lenses = new Map<string, Lens[]>();
  /** Files with a form, by key. */
  private forms = new Map<string, string>();
  private platform: Platform = 'linux';
  private readonly subscription: vscode.Disposable;

  constructor(store: ConfigStore) {
    this.subscription = vscode.Disposable.from(
      store.onDidChange(async () => {
        const state = await store.get().catch(() => undefined);
        const found = state ? buildLenses(state.snapshot, state.problems) : new Map<string, Lens[]>();
        if (state) this.platform = state.platform;
        this.lenses = new Map([...found].map(([file, list]) => [pathKey(file, this.platform), list]));
        this.forms = new Map([...(state ? formFiles(state.snapshot).keys() : [])].map((file) => [pathKey(file, this.platform), file]));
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
    const key = pathKey(document.uri.fsPath, this.platform);
    const trusted = vscode.workspace.isTrusted;
    const form = trusted ? this.forms.get(key) : undefined;
    return [
      ...(form ? [new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), { title: 'Edit in Form', command: 'configStudio.editInForm', arguments: [{ file: form }] })] : []),
      ...(this.lenses.get(key) ?? []).flatMap((lens) => {
        const range = toRange(lens.range);
        const remove = { title: 'Remove override...', command: 'configStudio.removeItem', arguments: [{ file: document.uri.fsPath, at: lens.range.start, kind: 'setting' }] };
        return [new vscode.CodeLens(range, toCommand(lens)), ...(lens.override && trusted ? [new vscode.CodeLens(range, remove)] : [])];
      }),
    ];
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
