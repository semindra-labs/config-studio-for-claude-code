import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { NodeFs } from '../core/fs';
import { resolveRoots, type Roots } from '../core/roots';
import { scan, summarise } from '../core/scan';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Config Studio');
  context.subscriptions.push(
    output,
    vscode.commands.registerCommand('configStudio.showSummary', async () => {
      const roots = currentRoots(context);
      const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file');
      const snapshot = await scan(new NodeFs(), roots, folders.map((f) => f.uri.fsPath));
      output.clear();
      output.appendLine(summarise(snapshot));
      output.appendLine(`User configuration folder: ${roots.configDir}`);
      output.appendLine('Not checked: plugins, and managed settings from the registry, macOS policy or a server.');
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
