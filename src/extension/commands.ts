import * as path from 'node:path';
import * as vscode from 'vscode';
import { explain, explainableKeys, type Part, type Step } from '../core/ladder';
import { sessions, type Session } from '../core/session';
import { projectNames, SCOPE_LABELS, SCOPE_ORDER } from '../core/tree';
import type { Range } from '../core/types';
import { openAt } from './convert';
import { problemCounts } from './statusItem';
import type { ConfigStore, State } from './store';

type Item = vscode.QuickPickItem & { open?: { file: string; range: Range } };

const PARTS: Record<Part, string> = { used: 'In effect', notUsed: 'Not in effect', unset: 'Other levels' };

/** Shows every level that can set a value, and which one wins. Choosing a line opens its file. */
export async function showEffectiveValue(store: ConfigStore, wanted?: string): Promise<void> {
  const state = await load(store);
  const session = state && (await pickSession(state));
  if (!session) return;
  const key = wanted ?? (await pickKey(session));
  if (key === undefined) return;
  const found = explain(session, key);
  if (!found) {
    void vscode.window.showInformationMessage(`No settings file sets "${key}" now.`);
    return;
  }
  // The list starts on the value that counts.
  const items: Item[] = (Object.keys(PARTS) as Part[]).flatMap((part) => {
    const steps = found.steps.filter((s) => s.part === part);
    return steps.length ? [separator(PARTS[part]), ...steps.map(toItem)] : [];
  });
  if (found.entries.length) items.push(separator('Combined result'), ...found.entries.map(toItem));
  const picked = await vscode.window.showQuickPick(items, { title: `${key}: ${found.result}`, placeHolder: found.rule, matchOnDescription: true });
  if (picked?.open) await openAt(picked.open);
}

export async function validateAll(store: ConfigStore): Promise<void> {
  await store.refresh();
  const state = await load(store);
  if (!state) return;
  const note = state.pathsLookedUp ? '' : ' Hook scripts are not checked until you trust this folder in VS Code.';
  if (!state.problems.length) {
    void vscode.window.showInformationMessage(`Config Studio for Claude Code found no problems.${note}`);
    return;
  }
  await vscode.commands.executeCommand('workbench.actions.view.problems');
  void vscode.window.showInformationMessage(`Config Studio for Claude Code found ${problemCounts(state.problems)}${note}`);
}

export async function openSettingsFile(store: ConfigStore): Promise<void> {
  const state = await load(store);
  if (!state) return;
  const { shared, projects } = state.snapshot;
  const names = projectNames(projects.map((p) => p.dir));
  const items = [...projects.flatMap((p, n) => p.files.map((file) => ({ file, name: names[n] }))), ...shared.files.map((file) => ({ file, name: undefined }))]
    .filter(({ file }) => file.kind === 'settings')
    .sort((a, b) => SCOPE_ORDER.indexOf(a.file.scope) - SCOPE_ORDER.indexOf(b.file.scope))
    .map(({ file, name }): Item => ({
      label: `${SCOPE_LABELS[file.scope]} settings`,
      description: [path.basename(file.path), projects.length > 1 ? name : undefined, file.state === 'ok' ? undefined : 'has errors'].filter(Boolean).join(' · '),
      detail: file.path,
      open: { file: file.path, range: file.issues[0]?.range ?? { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } },
    }));
  if (!items.length) {
    void vscode.window.showInformationMessage('No Claude Code settings files found.');
    return;
  }
  const picked = await vscode.window.showQuickPick(items, { title: 'Open Settings File', placeHolder: 'Strongest first. Only files that exist are listed.' });
  if (picked?.open) await openAt(picked.open);
}

async function load(store: ConfigStore): Promise<State | undefined> {
  try {
    return await store.get();
  } catch {
    // The error isn't shown or logged: it could quote a file.
    void vscode.window.showErrorMessage('The configuration could not be read. Try Refresh.');
    return undefined;
  }
}

async function pickSession({ snapshot }: State): Promise<Session | undefined> {
  const all = sessions(snapshot);
  if (all.length < 2) return all[0];
  const names = projectNames(snapshot.projects.map((p) => p.dir));
  const items = all.map((session, n) => ({ label: names[n]!, description: session.project?.dir ?? '', session }));
  return (await vscode.window.showQuickPick(items, { title: 'Effective Value', placeHolder: 'Each folder has its own result. Choose one.' }))?.session;
}

async function pickKey(session: Session): Promise<string | undefined> {
  const items = explainableKeys(session).map(({ key, result }) => ({ label: key, description: result }));
  if (!items.length) {
    void vscode.window.showInformationMessage('No Claude Code settings found.');
    return undefined;
  }
  return (await vscode.window.showQuickPick(items, { title: 'Effective Value', placeHolder: 'Search for a setting', matchOnDescription: true }))?.label;
}

function toItem(step: Step): Item {
  return {
    label: `${step.icon ? `$(${step.icon}) ` : ''}${plain(step.label)}`,
    description: plain(step.description),
    ...(step.detail ? { detail: plain(step.detail) } : {}),
    ...(step.open ? { open: step.open } : {}),
  };
}

/** "$(name)" would be drawn as an icon, and a rule can contain it. */
function plain(text: string): string {
  return text.replace(/\$\(/g, '$\u200b(');
}

function separator(label: string): Item {
  return { label, kind: vscode.QuickPickItemKind.Separator };
}
