import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { buildEffective } from '../core/effective';
import { buildSection, countItems, type Section } from '../core/overview';
import { resolveRoots, type Roots } from '../core/roots';
import { summarise } from '../core/scan';
import { openSettingsFile, showEffectiveValue, validateAll } from './commands';
import { ProblemDecorations } from './decorations';
import { LensProvider } from './lensProvider';
import { publishProblems } from './problems';
import { createStatusItem } from './statusItem';
import { ConfigStore } from './store';
import { ConfigTreeProvider } from './treeProvider';

const SECTIONS: Section[] = ['agents', 'skills', 'commands', 'hooks', 'mcp', 'permissions', 'files', 'memory', 'plugins'];

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Config Studio');
  const store = new ConfigStore(() => currentRoots(context));
  context.subscriptions.push(output, store, new ProblemDecorations(), publishProblems(store), createStatusItem(store), new LensProvider(store));

  for (const section of SECTIONS) {
    const provider = new ConfigTreeProvider(store, ({ snapshot, problems }) => buildSection(section, snapshot, problems));
    const view = vscode.window.createTreeView(`configStudio.${section}`, { treeDataProvider: provider, showCollapseAll: true });
    const count = async () => {
      const state = await store.get().catch(() => undefined);
      view.description = state ? String(countItems(section, state.snapshot)) : '';
    };
    context.subscriptions.push(provider, view, store.onDidChange(() => void count()));
  }
  const effective = new ConfigTreeProvider(store, ({ snapshot }) => buildEffective(snapshot));
  context.subscriptions.push(effective, vscode.window.createTreeView('configStudio.effective', { treeDataProvider: effective, showCollapseAll: true }));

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
