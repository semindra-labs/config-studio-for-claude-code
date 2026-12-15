import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { buildEffective } from '../core/effective';
import { buildOverview } from '../core/overview';
import { resolveRoots, type Roots } from '../core/roots';
import { summarise } from '../core/scan';
import { ConfigStore } from './store';
import { ConfigTreeProvider } from './treeProvider';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Config Studio');
  const store = new ConfigStore(() => currentRoots(context));
  const overview = new ConfigTreeProvider(store, buildOverview);
  const effective = new ConfigTreeProvider(store, buildEffective);
  context.subscriptions.push(
    output,
    store,
    overview,
    effective,
    vscode.window.createTreeView('configStudio.overview', { treeDataProvider: overview, showCollapseAll: true }),
    vscode.window.createTreeView('configStudio.effective', { treeDataProvider: effective, showCollapseAll: true }),
    vscode.commands.registerCommand('configStudio.refresh', () => store.refresh()),
    vscode.commands.registerCommand('configStudio.showSummary', async () => {
      await store.refresh();
      const snapshot = await store.get();
      output.clear();
      output.appendLine(summarise(snapshot));
      output.appendLine(`User configuration folder: ${currentRoots(context).configDir}`);
      output.appendLine('Not checked: the contents of plugins, and managed settings from the registry, macOS policy or a server.');
      output.show(true);
    }),
  );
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
