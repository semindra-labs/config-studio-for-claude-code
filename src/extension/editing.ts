import * as path from 'node:path';
import * as vscode from 'vscode';
import { noEffectReason, skippedReason } from '../core/check/rules';
import { afterRemoval } from '../core/effective';
import { ignoredReason } from '../core/settingRules';
import { settingsFileFor } from '../core/discover/settings';
import { addToList, EditError, pathAt, removeHook, removeTrailingComma, removeValue, setValue, valueAt } from '../core/edit/jsonEdit';
import { maskFile } from '../core/edit/preview';
import { ConfigWriter, type FileChange } from '../core/edit/writer';
import { NodeFs } from '../core/fs';
import { MASK } from '../core/redact';
import { pathKey, type Platform, type Roots } from '../core/roots';
import { projectNames, SCOPE_LABELS, type TreeNode } from '../core/tree';
import { quoteValue } from '../core/edit/frontmatterEdit';
import { newScript } from '../core/edit/create';
import type { ConfigSnapshot, Position, Scope } from '../core/types';
import type { FixTarget } from './creating';
import type { ConfigStore, State } from './store';

/** A place in a settings file, as of the last scan. */
export interface Target {
  file: string;
  at: Position;
  kind: 'rule' | 'setting' | 'hook' | 'server';
}

const SCHEME = 'config-studio-preview';
const NOUNS = { rule: 'rule', setting: 'setting', hook: 'hook', server: 'MCP server' };

/** Every change goes through here: make the new text, show the difference, ask, save a copy, write. */
export class Editing implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly writer: ConfigWriter;
  private readonly previews = new Map<string, string>();
  private readonly registration: vscode.Disposable;
  private count = 0;
  private busy = false;

  constructor(private readonly store: ConfigStore, private readonly getRoots: () => Roots, storage: vscode.Uri) {
    this.writer = new ConfigWriter(path.join(storage.fsPath, 'backups'));
    const command = (name: string, run: (argument: unknown) => Promise<void>) => vscode.commands.registerCommand(`configStudio.${name}`, (argument?: unknown) => this.guard(() => run(argument)));
    this.registration = vscode.Disposable.from(
      vscode.workspace.registerTextDocumentContentProvider(SCHEME, this),
      command('addRule', () => this.addRule()),
      command('removeItem', (argument) => this.remove(toTarget(argument))),
      command('moveToUser', (argument) => this.moveToUser(toTarget(argument))),
      command('removeComma', (argument) => this.removeComma(toTarget(argument))),
      command('restoreBackup', () => this.restore()),
    );
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.previews.get(uri.query) ?? '';
  }

  dispose(): void {
    this.registration.dispose();
  }

  async guard(run: () => Promise<void>): Promise<void> {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage('Trust this folder in VS Code before changing its configuration.');
      return;
    }
    if (this.busy) {
      void vscode.window.showInformationMessage('Another change is waiting for your answer.');
      return;
    }
    this.busy = true;
    try {
      await run();
    } catch (e) {
      // Other errors can quote a file, so only our own text is shown.
      void vscode.window.showErrorMessage(e instanceof EditError ? e.message : 'The change could not be made.');
    } finally {
      this.busy = false;
    }
  }

  private async addRule(): Promise<void> {
    const behavior = await vscode.window.showQuickPick(
      [
        { label: 'Allow', description: 'Claude Code does this without asking', key: 'allow' as const },
        { label: 'Ask', description: 'Claude Code asks every time', key: 'ask' as const },
        { label: 'Deny', description: 'Claude Code never does this', key: 'deny' as const },
      ],
      { title: 'Add Permission Rule (1/3)', placeHolder: 'Deny is checked first, then ask, then allow' },
    );
    if (!behavior) return;
    const rule = await vscode.window.showInputBox({
      title: 'Add Permission Rule (2/3)',
      prompt: 'For example Bash(npm run test *), Read(./docs/**) or WebFetch(domain:example.com)',
      ignoreFocusOut: true,
      validateInput: (text) => (text.trim() ? (skippedReason(text.trim(), behavior.key) ?? noEffectReason(text.trim())) : undefined),
    });
    if (!rule?.trim()) return;
    const target = await this.pickScope('Add Permission Rule (3/3)');
    if (!target) return;
    const before = await this.read(target.file);
    const edit = addToList(before ?? '', ['permissions', behavior.key], rule.trim());
    if (!edit.changed) throw new EditError(`This ${behavior.key} rule is already in ${SCOPE_LABELS[target.scope]} settings.`);
    await this.propose(`Add ${behavior.key} rule`, [{ file: target.file, before, after: edit.text }], `Add this ${behavior.key} rule to ${SCOPE_LABELS[target.scope]} settings?${newFileNote(before, target.scope)}`);
  }

  private async remove(target: Target | undefined): Promise<void> {
    if (!target) return;
    const { before, place } = await this.locate(target);
    const edit = target.kind === 'hook' ? removeHook(before, place) : removeValue(before, place);
    const { snapshot } = await this.store.get();
    const next = target.kind === 'setting' ? afterRemoval(snapshot, fileIn(snapshot, target.file, this.getRoots().platform), target.at) : '';
    await this.propose(`Remove ${NOUNS[target.kind]}`, [{ file: target.file, before, after: edit.text }], `Remove this ${NOUNS[target.kind]} from ${path.basename(target.file)}?${next && ` ${next}`}`);
  }

  private async moveToUser(target: Target | undefined): Promise<void> {
    if (!target) return;
    const { before, place } = await this.locate(target);
    const keys = place.map(String);
    const value = valueAt(before, place);
    const reason = ignoredReason(keys, 'user', value);
    if (reason) throw new EditError(`User settings can't hold this either. ${reason}`);
    const file = path.join(this.getRoots().configDir, 'settings.json');
    const userBefore = await this.read(file);
    const edit = setValue(userBefore ?? '', keys, value);
    const changes: FileChange[] = [{ file: target.file, before, after: removeValue(before, place).text }];
    // Added first: if the second file can't be written, the value is in both places and not lost.
    if (edit.changed) changes.unshift({ file, before: userBefore, after: edit.text });
    const danger = keys.join('.') === 'permissions.defaultMode' && value === 'bypassPermissions' ? ' With this value, Claude Code stops asking for permission.' : '';
    await this.propose('Move to User settings', changes, `Move "${keys.join('.')}" to User settings? It will then apply in all your projects.${danger}`);
  }

  private async removeComma(target: Target | undefined): Promise<void> {
    if (!target) return;
    const before = await this.read(target.file);
    if (before === undefined) throw new EditError('This file no longer exists.');
    const edit = removeTrailingComma(before, target.at);
    await this.propose('Remove trailing comma', [{ file: target.file, before, after: edit.text }], `Remove this comma from ${path.basename(target.file)}?`);
  }

  private async restore(): Promise<void> {
    const backups = await this.writer.backups();
    if (!backups.length) throw new EditError('There are no backups yet. One is saved before each change.');
    const items = backups.map((backup) => ({ label: new Date(backup.time).toLocaleString(), description: path.basename(backup.file), detail: backup.file, backup }));
    const picked = await vscode.window.showQuickPick(items, { title: 'Restore Backup', placeHolder: 'Newest first. You see the difference before anything changes.', matchOnDetail: true });
    if (!picked) return;
    const { file, text } = picked.backup;
    const before = await this.read(file);
    if (before === text) throw new EditError('The file is already the same as this backup.');
    await this.propose('Restore backup', [{ file, before, after: text }], `Replace ${path.basename(file)} with this backup?`);
  }

  async pickScope(title: string): Promise<{ scope: Scope; file: string } | undefined> {
    const state: State = await this.store.get();
    const roots = this.getRoots();
    const { projects } = state.snapshot;
    const names = projectNames(projects.map((p) => p.dir));
    const items: (vscode.QuickPickItem & { scope: Scope; file: string })[] = [];
    for (const scope of ['project', 'local'] as const) {
      for (const [n, project] of projects.entries()) {
        const file = await settingsFileFor(new NodeFs(), roots, scope, project.dir, project.repoRoot);
        const description = scope === 'project' ? 'Shared with your team through git' : 'Only you, in this project';
        if (file) items.push({ label: SCOPE_LABELS[scope], description: projects.length > 1 ? `${names[n]} · ${description}` : description, detail: file, scope, file });
      }
    }
    items.push({ label: SCOPE_LABELS.user, description: 'Only you, in all your projects', detail: path.join(roots.configDir, 'settings.json'), scope: 'user', file: path.join(roots.configDir, 'settings.json') });
    return vscode.window.showQuickPick(items, { title, placeHolder: 'Where to save it. Managed settings are set by your organisation and can\'t be changed here.' });
  }

  /** Finds the place again in the file as it is now. */
  private async locate({ file, at, kind }: Target): Promise<{ before: string; place: (string | number)[] }> {
    const before = await this.read(file);
    if (before === undefined) throw new EditError('This file no longer exists.');
    const found = pathAt(before, at);
    const place = kind === 'hook' ? found.slice(0, 5) : found;
    const fits = kind === 'hook' ? place.length === 5 && place[0] === 'hooks' : kind === 'rule' ? place.length === 3 && place[0] === 'permissions' : kind === 'server' ? place.length === 2 && place[0] === 'mcpServers' : place.length > 0;
    if (!fits) throw new EditError('The file changed. Refresh and try again.');
    return { before, place };
  }

  async read(file: string): Promise<string | undefined> {
    const { platform } = this.getRoots();
    if (vscode.workspace.textDocuments.some((d) => d.isDirty && d.uri.scheme === 'file' && pathKey(d.uri.fsPath, platform) === pathKey(file, platform))) {
      throw new EditError(`${path.basename(file)} has unsaved changes. Save or undo them first.`);
    }
    return this.writer.read(file);
  }

  /** Shows the difference and writes it after Apply. True when it was written. */
  async propose(title: string, changes: FileChange[], question: string): Promise<boolean> {
    const keys: string[] = [];
    const preview = (file: string, text: string): vscode.Uri => {
      const key = String(++this.count);
      keys.push(key);
      this.previews.set(key, text);
      return vscode.Uri.file(file).with({ scheme: SCHEME, query: key });
    };
    let hiddenChange = false;
    const sides = changes.map((c) => {
      const isJson = c.file.endsWith('.json');
      const left = maskFile(c.before ?? '', isJson);
      const right = maskFile(c.after, isJson);
      hiddenChange ||= left.hidden !== right.hidden;
      return { file: vscode.Uri.file(c.file), left: preview(c.file, left.text), right: preview(c.file, right.text) };
    });
    const [only] = sides;
    const name = `${title} (preview)`;
    // In a tab of its own. A preview tab would replace the file the user has open.
    if (sides.length === 1 && only) await vscode.commands.executeCommand('vscode.diff', only.left, only.right, name, { preview: false });
    else await vscode.commands.executeCommand('vscode.changes', name, sides.map((s) => [s.file, s.left, s.right]));
    try {
      const answer = await vscode.window.showInformationMessage(hiddenChange ? `${question} Values shown as ${MASK} change too.` : question, 'Apply', 'Cancel');
      if (answer !== 'Apply') return false;
      for (const { file } of changes) await this.read(file); // stops when one has unsaved changes by now
      await this.writer.apply(changes);
      vscode.window.setStatusBarMessage(changes.some((c) => c.before !== undefined) ? 'Config Studio for Claude Code: saved. A backup was kept.' : 'Config Studio for Claude Code: created.', 5000);
      return true;
    } finally {
      const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.label.startsWith(name));
      await vscode.window.tabGroups.close(tabs);
      for (const key of keys) this.previews.delete(key);
      await this.store.refresh();
    }
  }
}

export function newFileNote(before: string | undefined, scope: Scope): string {
  if (before !== undefined) return '';
  return scope === 'local' ? ' This makes a new file. Check that git ignores it.' : ' This makes a new file.';
}

/** The path as the scan wrote it. VS Code can give the same path with another case for the drive. */
function fileIn({ shared, projects }: ConfigSnapshot, file: string, platform: Platform): string {
  const key = pathKey(file, platform);
  return [shared, ...projects].flatMap((l) => l.files).find((f) => pathKey(f.path, platform) === key)?.path ?? file;
}

/** From a tree row or a quick fix. */
function toTarget(argument: unknown): Target | undefined {
  const { edit, open } = (argument ?? {}) as Partial<TreeNode>;
  if (edit && open) return { file: open.file, at: open.range.start, kind: edit };
  const { file, at, kind } = (argument ?? {}) as Partial<Target>;
  return file && at && kind ? { file, at, kind } : undefined;
}

/** Quick fixes for Config Studio for Claude Code's own problems. They open the same preview as everything else. */
export class QuickFixes implements vscode.CodeActionProvider, vscode.Disposable {
  private readonly registration = vscode.languages.registerCodeActionsProvider(
    ['settings.json', 'settings.local.json', '.mcp.json', '{agents,commands,rules}/**/*.md', 'skills/*/SKILL.md'].map((name) => ({ scheme: 'file', pattern: `**/${name}` })),
    this,
    { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] },
  );

  constructor(private readonly store: ConfigStore) {}

  async provideCodeActions(document: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): Promise<vscode.CodeAction[]> {
    const own = context.diagnostics.filter((d) => d.source === 'Config Studio for Claude Code');
    if (!own.length || document.isDirty || !vscode.workspace.isTrusted) return [];
    const state = await this.store.get().catch(() => undefined);
    const key = pathKey(document.uri.fsPath, state?.platform ?? 'linux');
    const file = state && [state.snapshot.shared, ...state.snapshot.projects].flatMap((l) => l.files).find((f) => pathKey(f.path, state.platform) === key);
    if (!state || !file || file.scope === 'managed') return [];
    const isJson = file.path.endsWith('.json');
    return own.flatMap((diagnostic) => {
      const at = { line: diagnostic.range.start.line, character: diagnostic.range.start.character };
      const fix = (title: string, command: string, extra: Partial<Target & FixTarget> = {}) => {
        const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
        action.diagnostics = [diagnostic];
        action.command = { title, command: `configStudio.${command}`, arguments: [{ file: file.path, at, ...extra }] };
        return action;
      };
      switch (diagnostic.code) {
        case 'strict-json':
          return diagnostic.message.startsWith('Trailing comma') ? [fix('Remove this comma...', 'removeComma', { kind: 'setting' })] : [];
        case 'rule-conflict':
        case 'rule-invalid':
        case 'rule-no-effect':
          return [fix('Remove this rule...', 'removeItem', { kind: 'rule' })];
        case 'scope-ignored':
          return [fix('Move to User settings...', 'moveToUser', { kind: 'setting' }), fix('Remove this setting...', 'removeItem', { kind: 'setting' })];
        case 'yaml-syntax':
          return quoteValue(document.getText(), at.line) ? [fix('Put this value in quotes...', 'quoteValue')] : [];
        case 'hook-script': {
          const script = state.problems.find((p) => p.file === file.path && p.code === 'hook-script' && p.range.start.line === at.line && p.range.start.character === at.character)?.script;
          const create = script && newScript(script.file) ? [fix(`Create ${path.basename(script.file)}...`, 'createScript')] : [];
          return [...create, ...(isJson ? [fix('Choose another script...', 'chooseScript'), fix('Remove this hook...', 'removeItem', { kind: 'hook' })] : [])];
        }
        case 'invalid-name':
          return [fix('Change the name...', 'setField', { field: 'name' })];
        case 'missing-field':
          if (file.kind === 'mcp') return [...(diagnostic.message.includes('no "type"') ? [fix('Add "type": "http"...', 'addServerType')] : []), fix('Remove this server...', 'removeItem', { kind: 'server' })];
          if (file.kind === 'settings') return [fix('Remove this hook...', 'removeItem', { kind: 'hook' })];
          if (diagnostic.message.startsWith('It has no "name"')) return [fix('Add a name...', 'setField', { field: 'name' })];
          return diagnostic.message.startsWith('It has no "description"') ? [fix('Add a description...', 'setField', { field: 'description' })] : [];
        default:
          return [];
      }
    });
  }

  dispose(): void {
    this.registration.dispose();
  }
}
