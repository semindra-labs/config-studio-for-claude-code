import * as vscode from 'vscode';
import type { Problem, Severity } from '../core/types';
import { toRange } from './convert';
import type { ConfigStore } from './store';

const SEVERITY: Record<Severity, vscode.DiagnosticSeverity> = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  info: vscode.DiagnosticSeverity.Information,
};

/** Keeps the Problems panel up to date. */
export function publishProblems(store: ConfigStore): vscode.Disposable {
  const collection = vscode.languages.createDiagnosticCollection('configStudio');
  const update = async () => {
    const state = await store.get().catch(() => undefined);
    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const p of state?.problems ?? []) byFile.set(p.file, [...(byFile.get(p.file) ?? []), toDiagnostic(p)]);
    collection.clear();
    collection.set([...byFile].map(([file, list]) => [vscode.Uri.file(file), list]));
  };
  return vscode.Disposable.from(collection, store.onDidChange(() => void update()));
}

function toDiagnostic(p: Problem): vscode.Diagnostic {
  const result = new vscode.Diagnostic(toRange(p.range), p.message, SEVERITY[p.severity]);
  result.source = 'Config Studio for Claude Code';
  result.code = p.code;
  if (p.related) {
    result.relatedInformation = [new vscode.DiagnosticRelatedInformation(new vscode.Location(vscode.Uri.file(p.related.file), toRange(p.related.range)), p.related.message)];
  }
  return result;
}
