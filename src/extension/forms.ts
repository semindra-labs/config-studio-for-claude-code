import * as path from 'node:path';
import * as vscode from 'vscode';
import { applyForm, buildForm, formFiles, readChanges, settingNotes, skillNames, type FormTarget } from '../core/edit/form';
import { EditError } from '../core/edit/jsonEdit';
import { pathKey, type Roots } from '../core/roots';
import { projectNames, SCOPE_LABELS, type TreeNode } from '../core/tree';
import type { ConfigSnapshot } from '../core/types';
import { serverNames } from './creating';
import { newFileNote, type Editing } from './editing';
import type { ConfigStore } from './store';

/**
 * Tabs with a form for one agent or settings file. The page only shows fields and sends back what was typed.
 * Changes are made here, and end in the same preview as everything else.
 */
export class Forms implements vscode.Disposable {
  private readonly panels = new Map<string, vscode.WebviewPanel>();
  private readonly registration: vscode.Disposable;

  constructor(
    private readonly editing: Editing,
    private readonly store: ConfigStore,
    private readonly getRoots: () => Roots,
    private readonly extension: vscode.Uri,
  ) {
    this.registration = vscode.Disposable.from(
      vscode.commands.registerCommand('configStudio.editInForm', (argument?: unknown) => this.openFile(argument)),
      vscode.commands.registerCommand('configStudio.editSettings', (scope?: unknown) => this.pickSettings(scope === 'user')),
      vscode.commands.registerCommand('configStudio.editAgent', () => this.pickAgent()),
    );
  }

  dispose(): void {
    this.registration.dispose();
    for (const panel of [...this.panels.values()]) panel.dispose();
  }

  /** From a tree row or a line above a file. */
  private async openFile(argument: unknown): Promise<void> {
    const { open, file = open?.file } = (argument ?? {}) as Partial<TreeNode> & { file?: string };
    const snapshot = await this.snapshot();
    const target = file && snapshot && formFiles(snapshot).get(file);
    if (target) this.show(target);
    else void vscode.window.showInformationMessage('This file can\'t be edited in a form. Check that it has no errors.');
  }

  private async pickSettings(user: boolean): Promise<void> {
    if (!(await this.snapshot())) return;
    const picked = user ? { file: path.join(this.getRoots().configDir, 'settings.json'), scope: 'user' as const } : await this.editing.pickScope('Edit Settings in Form');
    if (picked) this.show({ file: picked.file, scope: picked.scope, kind: 'settings' });
  }

  private async pickAgent(): Promise<void> {
    const snapshot = await this.snapshot();
    if (!snapshot) return;
    const forms = formFiles(snapshot);
    const names = projectNames(snapshot.projects.map((p) => p.dir));
    const items = [...snapshot.projects.map((layer, n) => ({ layer, project: names[n] })), { layer: snapshot.shared, project: undefined }].flatMap(({ layer, project }) =>
      layer.items.flatMap((item) => {
        const target = item.kind === 'agent' ? forms.get(item.origin.file) : undefined;
        const where = [SCOPE_LABELS[item.origin.scope], names.length > 1 ? project : undefined].filter(Boolean).join(' · ');
        return target ? [{ label: item.name, description: where, detail: target.file, target }] : [];
      }),
    );
    if (!items.length) {
      void vscode.window.showInformationMessage('There are no agents yet. Use "New Agent..." to make one.');
      return;
    }
    const picked = await vscode.window.showQuickPick(items, { title: 'Edit Agent in Form', matchOnDescription: true });
    if (picked) this.show(picked.target);
  }

  private async snapshot(): Promise<ConfigSnapshot | undefined> {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage('Trust this folder in VS Code before changing its configuration.');
      return undefined;
    }
    try {
      return (await this.store.get()).snapshot;
    } catch {
      void vscode.window.showErrorMessage('The configuration could not be read. Try Refresh.');
      return undefined;
    }
  }

  private show(target: FormTarget): void {
    const key = pathKey(target.file, this.getRoots().platform);
    const existing = this.panels.get(key);
    if (existing) {
      existing.reveal();
      return;
    }
    const media = vscode.Uri.joinPath(this.extension, 'media');
    const panel = vscode.window.createWebviewPanel('configStudio.form', `${target.kind === 'settings' ? `${SCOPE_LABELS[target.scope]} settings` : path.basename(target.file)} (form)`, vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [media],
      // Keeps what was typed while the preview is in front.
      retainContextWhenHidden: true,
    });
    panel.iconPath = vscode.Uri.joinPath(media, 'icon.png');
    this.panels.set(key, panel);
    let last = '';
    const post = async (message: Record<string, unknown>) => {
      await panel.webview.postMessage(message);
    };
    const update = async () => {
      const message = await this.describe(target);
      const text = JSON.stringify(message);
      if (text === last || this.panels.get(key) !== panel) return;
      last = text;
      await post(message);
    };
    const subscription = vscode.Disposable.from(
      this.store.onDidChange(() => void update()),
      panel.onDidChangeViewState(() => {
        if (panel.visible) void update();
      }),
      panel.webview.onDidReceiveMessage(async (message: { type?: unknown; changes?: unknown } | undefined) => {
        if (message?.type === 'ready') {
          last = '';
          await update();
        } else if (message?.type === 'open') {
          await vscode.window.showTextDocument(vscode.Uri.file(target.file)).then(undefined, () => vscode.window.showInformationMessage('This file doesn\'t exist yet.'));
        } else if (message?.type === 'save') {
          const changes = message.changes;
          await this.editing.guard(() => this.save(target, changes, post));
          await post({ type: 'idle' });
        }
      }),
    );
    panel.onDidDispose(() => {
      this.panels.delete(key);
      subscription.dispose();
    });
    panel.webview.html = page(panel.webview, media);
  }

  private async describe(target: FormTarget): Promise<Record<string, unknown>> {
    const { file, kind, scope } = target;
    const shown = { type: 'form', file, scope: SCOPE_LABELS[scope], kind };
    try {
      const text = await this.editing.read(file);
      if (text === undefined && kind === 'agent') return { ...shown, error: 'This file no longer exists.' };
      const state = await this.store.get();
      const notes = kind === 'settings' ? settingNotes(state.snapshot, target) : undefined;
      return { ...shown, isNew: text === undefined, view: buildForm(target, text ?? '', { servers: serverNames(state), skills: skillNames(state.snapshot) }, notes) };
    } catch (e) {
      // Other errors can quote a file, so only our own text is shown.
      return { ...shown, error: e instanceof EditError ? e.message : 'This file could not be read.' };
    }
  }

  private async save(target: FormTarget, sent: unknown, post: (message: Record<string, unknown>) => Promise<void>): Promise<void> {
    const changes = readChanges(sent);
    if (!changes) return;
    const { file, kind, scope } = target;
    const before = await this.editing.read(file);
    if (before === undefined && kind === 'agent') throw new EditError('This file no longer exists.');
    const result = applyForm(target, before ?? '', changes);
    await post({ type: 'problems', problems: 'problems' in result ? result.problems : {} });
    if ('problems' in result) return;
    const name = kind === 'agent' ? path.basename(file) : `${SCOPE_LABELS[scope]} settings`;
    const question = [`Save these changes to ${name}?${newFileNote(before, scope)}`, result.warning].filter(Boolean).join(' ');
    if (result.changed && !(await this.editing.propose(`Edit ${path.basename(file)}`, [{ file, before, after: result.text }], question))) return;
    await post({ type: 'saved' });
  }
}

/** No inline script or style, and nothing from outside the extension's own folder. */
function page(webview: vscode.Webview, media: vscode.Uri): string {
  const uri = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(media, name)).toString();
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src ${webview.cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${uri('form.css')}">
<title>Config Studio for Claude Code</title>
</head>
<body>
<main id="form"></main>
<script src="${uri('form.js')}"></script>
</body>
</html>`;
}
