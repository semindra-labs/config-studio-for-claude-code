import * as vscode from 'vscode';
import type { Range } from '../core/types';

export function toRange({ start, end }: Range): vscode.Range {
  return new vscode.Range(start.line, start.character, end.line, end.character);
}

export function openAt(target: { file: string; range: Range }): Thenable<unknown> {
  return vscode.window.showTextDocument(vscode.Uri.file(target.file), { selection: toRange(target.range), preview: true });
}
