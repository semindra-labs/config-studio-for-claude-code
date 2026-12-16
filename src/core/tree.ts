import * as path from 'node:path';
import type { Range, Scope } from './types';

/** One row of a tree. Every text is safe to show. */
export interface TreeNode {
  /** Stable between refreshes, so VS Code keeps rows expanded. */
  id: string;
  label: string;
  description?: string;
  /** Plain text. */
  tooltip?: string;
  /** A codicon name. */
  icon?: string;
  open?: { file: string; range: Range };
  /** The worst problem at this place or in a row below it. */
  problem?: 'error' | 'warning';
  children?: TreeNode[];
  /** What can be removed at `open`. Not set for files that Claude Code Config Studio doesn't change. */
  edit?: 'rule' | 'setting' | 'hook' | 'server';
  /** Set on a heading when Claude Code Config Studio can add something below it. */
  add?: 'permissions' | 'hooks' | 'mcp' | 'agents' | 'skills';
  /** Set when the file at `open` can be edited in a form. */
  form?: true;
}

export const SCOPE_LABELS: Record<Scope, string> = { managed: 'Managed', local: 'Local', project: 'Project', user: 'User' };
/** The longer names, for text without a tree around it. */
export const SCOPE_NAMES: Record<Scope, string> = { managed: 'Managed', local: 'Project local', project: 'Shared project', user: 'User' };
/** Strongest first. */
export const SCOPE_ORDER: Scope[] = ['managed', 'local', 'project', 'user'];

export function group(id: string, label: string, icon: string | undefined, children: TreeNode[]): TreeNode {
  return { id, label, description: String(children.length), ...(icon ? { icon } : {}), children };
}

export function location(file: string, range: Range): string {
  return `${file}:${range.start.line + 1}`;
}

/** Folder names, or whole paths when two are the same. */
export function projectNames(dirs: string[]): string[] {
  const short = dirs.map((d) => path.basename(d) || d);
  return short.map((name, n) => (short.filter((s) => s === name).length > 1 ? dirs[n]! : name));
}

/** Settings files that Claude Code Config Studio changes. */
export function isEditableSettings(file: string, scope: Scope): boolean {
  return scope !== 'managed' && /^settings(\.local)?\.json$/.test(path.basename(file));
}

/** Builds rows with ids that stay unique when two rows have the same key. */
export function withIds<T>(prefix: string, list: T[], key: (value: T) => string, build: (id: string, value: T) => TreeNode): TreeNode[] {
  const used = new Map<string, number>();
  return list.map((value) => {
    const base = `${prefix}/${key(value)}`;
    const count = used.get(base) ?? 0;
    used.set(base, count + 1);
    return build(`${base}#${count}`, value);
  });
}

/** Not localeCompare: the order must not depend on the machine's language. */
export function compare(a: string, b: string): number {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
}
