import * as vscode from 'vscode';
import { completeTools } from '../core/completeTools';
import { serverNames } from './creating';
import type { ConfigStore } from './store';

const FILES = ['**/agents/**/*.md', '**/skills/*/SKILL.md', '**/commands/**/*.md'];

/** Tool names in the `tools` fields of agents, skills and commands. */
export function registerCompletions(store: ConfigStore): vscode.Disposable {
  const provider: vscode.CompletionItemProvider = {
    async provideCompletionItems(document, position) {
      const state = await store.get().catch(() => undefined);
      // Markdown files in folders called "agents" exist elsewhere too.
      if (!/[\\/](agents|commands|skills)[\\/]/.test(document.uri.fsPath)) return undefined;
      const found = completeTools(document.getText().split(/\r\n|\n|\r/), position, state ? serverNames(state) : []);
      if (!found) return undefined;
      const range = new vscode.Range(position.line, found.start, position.line, position.character);
      return found.tools.map((tool, n) => {
        const item = new vscode.CompletionItem({ label: tool.name, description: tool.about }, vscode.CompletionItemKind.Function);
        item.range = range;
        item.sortText = String(n).padStart(3, '0');
        return item;
      });
    },
  };
  return vscode.languages.registerCompletionItemProvider(FILES.map((pattern) => ({ scheme: 'file', pattern })), provider, ' ', ',');
}
