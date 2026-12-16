import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { buildEffective } from '../core/effective';
import { buildOverview } from '../core/overview';
import { resolveRoots, type Roots } from '../core/roots';
import { summarise } from '../core/scan';
import { registerCompletions } from './completions';
import { openSettingsFile, showEffectiveValue, validateAll } from './commands';
import { Creating } from './creating';
import { ProblemDecorations } from './decorations';
import { Editing, QuickFixes } from './editing';
import { Forms } from './forms';
import { LensProvider } from './lensProvider';
import { publishProblems } from './problems';
import { createStatusItem, showBadge } from './statusItem';
import { ConfigStore } from './store';
import { ConfigTreeProvider } from './treeProvider';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Config Studio for Claude Code');
  const store = new ConfigStore(() => currentRoots(context));
  context.subscriptions.push(output, store, new ProblemDecorations(), publishProblems(store), createStatusItem(store), new LensProvider(store));
  const editing = new Editing(store, () => currentRoots(context), context.globalStorageUri);
  context.subscriptions.push(editing, new Creating(editing, store, () => currentRoots(context)), new Forms(editing, store, () => currentRoots(context), context.extensionUri), new QuickFixes(store), registerCompletions(store));

  const overview = new ConfigTreeProvider(store, ({ snapshot, problems, pathsLookedUp }) => buildOverview(snapshot, problems, pathsLookedUp));
  const effective = new ConfigTreeProvider(store, ({ snapshot }) => buildEffective(snapshot));
  const overviewView = vscode.window.createTreeView('configStudio.overview', { treeDataProvider: overview, showCollapseAll: true });
  context.subscriptions.push(
    overview,
    effective,
    overviewView,
    showBadge(overviewView, store),
    vscode.window.createTreeView('configStudio.effective', { treeDataProvider: effective, showCollapseAll: true }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('configStudio.refresh', () => store.refresh()),
    vscode.commands.registerCommand('configStudio.showEffectiveValue', (key?: unknown) => showEffectiveValue(store, typeof key === 'string' ? key : undefined)),
    vscode.commands.registerCommand('configStudio.validateAll', () => validateAll(store)),
    vscode.commands.registerCommand('configStudio.openSettingsFile', () => openSettingsFile(store)),
    vscode.commands.registerCommand('configStudio.showSummary', async () => {
      await store.refresh();
      const { snapshot } = await store.get();
      output.clear();
      output.appendLine(summarise(snapshot));
      output.appendLine(`User configuration folder: ${currentRoots(context).configDir}`);
      output.appendLine('Not checked: the contents of plugins, and managed settings from the registry, macOS policy or a server.');
      output.show(true);
    }),
  );
  // The Problems panel and CodeLens work without opening the sidebar.
  store.get().catch(() => undefined);
}

function currentRoots(context: vscode.ExtensionContext): Roots {
  // Set by the "fixtures" launch configuration. Never used by an installed extension.
  const fixtures = process.env.CONFIG_STUDIO_FIXTURES;
  if (fixtures && context.extensionMode !== vscode.ExtensionMode.Production) {
    const root = path.resolve(fixtures);
    return resolveRoots({
      platform: process.platform,
      home: path.join(root, 'home'),
      managedDir: path.join(root, 'managed'),
      walkCeiling: root,
    });
  }
  const setting = vscode.workspace.getConfiguration('configStudio').get<string>('configDir')?.trim();
  return resolveRoots({
    platform: process.platform,
    home: os.homedir(),
    configDir: setting || process.env.CLAUDE_CONFIG_DIR,
  });
}
