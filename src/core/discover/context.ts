import * as path from 'node:path';
import { isNetworkPath, type ReadFs } from '../fs';
import type { ParsedDoc } from '../parse/json';
import { samePath, type Roots } from '../roots';
import type { ConfigItem, ConfigLayer, FileKind, ItemStatus, Range, Scope, SourceFile } from '../types';

export interface ScanContext {
  fs: ReadFs;
  roots: Roots;
}

/** Whether Claude Code loads something, as far as one file can tell. */
export interface LoadState {
  status: ItemStatus;
  reason?: string;
  issue?: ConfigItem['issue'];
}

export interface Loaded<T> {
  file: SourceFile;
  doc: T;
}

export const FILE_START: Range = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };

export function emptyLayer(): ConfigLayer {
  return { files: [], items: [] };
}

const UNREADABLE = {
  network: 'This is a link to a network path. Config Studio for Claude Code does not follow it.',
  tooLarge: 'This file is too large to read.',
  denied: 'This file could not be read.',
} as const;

/** Reads and parses one file, and records it in the layer. undefined when there is nothing to list from it. */
export async function load<T extends ParsedDoc>(
  ctx: ScanContext,
  layer: ConfigLayer,
  file: { path: string; kind: FileKind; scope: Scope },
  parse: (text: string) => T,
): Promise<Loaded<T> | undefined> {
  const read = await ctx.fs.readText(file.path);
  if (!read.ok) {
    if (read.reason === 'missing') return undefined;
    layer.files.push({ ...file, state: 'unreadable', issues: [{ code: 'file-unreadable', message: UNREADABLE[read.reason], range: FILE_START }] });
    return undefined;
  }
  const doc = parse(read.text);
  const source: SourceFile = { ...file, state: doc.valid ? 'ok' : 'invalid', issues: doc.issues };
  layer.files.push(source);
  return { file: source, doc };
}

/** Status for items in a JSON file: Claude Code skips the whole file when it is invalid. */
export function jsonState(file: SourceFile): LoadState {
  if (file.state === 'ok') return { status: 'unknown' };
  const reason =
    file.scope === 'managed'
      ? 'This managed file is invalid, so Claude Code refuses to start.'
      : 'This file is invalid, so Claude Code skips all of it.';
  return { status: 'ignored', reason };
}

/** The folder and its parents, closest first, up to and including `until` or the search ceiling. */
export function parentsOf(dir: string, roots: Roots, until?: string): string[] {
  const result: string[] = [];
  let current = path.resolve(dir);
  for (;;) {
    result.push(current);
    if (until && samePath(current, until, roots.platform)) break;
    if (roots.walkCeiling && samePath(current, roots.walkCeiling, roots.platform)) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return result;
}

export async function findRepoRoot(ctx: ScanContext, dir: string): Promise<string | undefined> {
  for (const candidate of parentsOf(dir, ctx.roots)) {
    if ((await ctx.fs.kind(path.join(candidate, '.git'))) !== 'missing') return candidate;
  }
  return undefined;
}

/**
 * Resolves a path written inside a config or repository file. undefined when looking it up could
 * contact another machine.
 */
export function resolveWritten(base: string, written: string): string | undefined {
  return isNetworkPath(written) ? undefined : path.resolve(base, written);
}

/** True when `<dir>/.claude` is the user's own configuration folder, so it isn't project config. */
export function isUserConfigParent(dir: string, roots: Roots): boolean {
  return samePath(path.join(dir, '.claude'), roots.configDir, roots.platform);
}

const MAX_FOLDER_DEPTH = 12;

/** Every file with the extension below a folder, safe against link loops. */
export async function listFiles(ctx: ScanContext, dir: string, extension: string): Promise<string[]> {
  const found: string[] = [];
  const visited = new Set<string>();
  const visit = async (current: string, depth: number): Promise<void> => {
    const real = await ctx.fs.realPath(current);
    if (!real || visited.has(real) || depth > MAX_FOLDER_DEPTH) return;
    visited.add(real);
    for (const entry of await ctx.fs.readDir(current)) {
      const full = path.join(current, entry.name);
      if (entry.kind === 'dir') await visit(full, depth + 1);
      else if (entry.name.toLowerCase().endsWith(extension)) found.push(full);
    }
  };
  await visit(dir, 0);
  return found;
}

/** Shortens text for a one-line label. */
export function oneLine(text: string, max = 200): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
