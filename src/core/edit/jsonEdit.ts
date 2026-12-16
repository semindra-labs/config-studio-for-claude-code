import { isDeepStrictEqual } from 'node:util';
import { findWrongTypes } from '../check/valueTypes';
import { parseJson } from '../parse/json';
import { getEntry, getString, toValue, type Entry, type ValueNode } from '../parse/node';
import type { Position } from '../types';

// Changes only the characters that have to change, so comments on the side, spacing and order stay as they are.
// jsonc-parser's own edits aren't used: they reformat nearby lines, and can break a list written on one line.

type Path = (string | number)[];

/** A reason to show. Never quotes the file. */
export class EditError extends Error {}

export interface Edit {
  text: string;
  /** Whether there was anything to change. */
  changed: boolean;
}

/** Adds a value at the end of a list, and makes the list when there is none. */
export function addToList(text: string, path: string[], value: unknown): Edit {
  const source = open(text);
  const list = find(source.root, path);
  if (list && list.kind !== 'array') throw new EditError('This setting is not a list in this file.');
  if (list?.items.some((i) => isDeepStrictEqual(toValue(i), value))) return { text, changed: false };
  const after = list ? insert(source.text, list, { value }, source) : set(source, path, [value]);
  return verified(source, after, (root) => {
    const items = make(root, path.slice(0, -1));
    const key = path[path.length - 1]!;
    define(items, key, [...((items[key] as unknown[] | undefined) ?? []), value]);
  });
}

export function setValue(text: string, path: string[], value: unknown): Edit {
  const source = open(text);
  const existing = find(source.root, path);
  if (existing && isDeepStrictEqual(toValue(existing), value)) return { text, changed: false };
  return verified(source, set(source, path, value), (root) => define(make(root, path.slice(0, -1)), path[path.length - 1]!, value));
}

/** Adds a hook to the group with the same matcher, or in a new group. */
export function addHook(text: string, event: string, matcher: string, handler: Record<string, unknown>): Edit {
  const groups = find(open(text).root, ['hooks', event]);
  const items = groups?.kind === 'array' ? groups.items : [];
  const same = items.findIndex((g) => g.kind === 'object' && g.entries.every((e) => e.key === 'matcher' || e.key === 'hooks') && getEntry(g, 'hooks')?.value.kind === 'array' && (getEntry(g, 'matcher') ? getString(g, 'matcher') : '') === matcher);
  if (same >= 0) return addToList(text, ['hooks', event, String(same), 'hooks'], handler);
  return addToList(text, ['hooks', event], { ...(matcher ? { matcher } : {}), hooks: [handler] });
}

/** Removes a setting or a list entry. */
export function removeValue(text: string, path: Path): Edit {
  const source = open(text);
  const parent = find(source.root, path.slice(0, -1));
  const key = path[path.length - 1]!;
  const spans = parent ? children(parent) : [];
  const index = parent?.kind === 'object' ? parent.entries.findIndex((e) => e.key === key) : Number(key);
  const own = spans[index];
  if (!parent || !own) throw new EditError('This is no longer in the file.');
  let cut: [number, number];
  if (spans.length === 1) cut = [parent.start + 1, parent.end - 1];
  else if (index < spans.length - 1) cut = [own[0], spans[index + 1]![0]];
  else cut = [spans[index - 1]![1], own[1]];
  return verified(source, source.text.slice(0, cut[0]) + source.text.slice(cut[1]), (root) => {
    const target = path.slice(0, -1).reduce<unknown>((v, k) => (v as Record<string | number, unknown>)[k], root);
    if (Array.isArray(target)) target.splice(Number(key), 1);
    else delete (target as Record<string, unknown>)[key as string];
  });
}

/** Removes a hook, with the groups that would be left empty. `path` is the handler's own. */
export function removeHook(text: string, path: Path): Edit {
  const { root } = open(text);
  let target = path;
  // hooks > event > group > "hooks" > handler
  for (;;) {
    const parent = find(root, target.slice(0, -1));
    if (!parent || target.length <= 1) break;
    const isGroup = target.length === 4;
    if (!isGroup && children(parent).length > 1) break;
    target = target.slice(0, -1);
  }
  return removeValue(text, target);
}

/** Removes a comma with nothing after it. The only edit to a file that isn't valid JSON. */
export function removeTrailingComma(text: string, at: Position): Edit {
  const offset = offsetOf(text, at);
  if (!/^,\s*[}\]]/.test(text.slice(offset))) throw new EditError('This is no longer in the file.');
  const after = text.slice(0, offset) + text.slice(offset + 1);
  if (parseJson(after).issues.filter((i) => i.code === 'strict-json').length >= parseJson(text).issues.filter((i) => i.code === 'strict-json').length) {
    throw new EditError('Removing this comma would not fix the file.');
  }
  return { text: after, changed: true };
}

/** The keys and list positions that lead to a place in the file. */
export function pathAt(text: string, at: Position): Path {
  const { root } = open(text);
  const offset = offsetOf(text, at);
  const path: Path = [];
  let node: ValueNode | undefined = root;
  while (node) {
    if (node.kind === 'object') {
      const entry: Entry | undefined = node.entries.find((e) => offset >= e.keyStart && offset < e.value.end);
      if (!entry) return path;
      path.push(entry.key);
      if (offset < entry.value.start) return path;
      node = entry.value;
    } else if (node.kind === 'array') {
      const index = node.items.findIndex((i) => offset >= i.start && offset < i.end);
      if (index < 0) return path;
      path.push(index);
      node = node.items[index];
    } else return path;
  }
  return path;
}

export function valueAt(text: string, path: Path): unknown {
  const node = find(open(text).root, path);
  return node && toValue(node);
}

interface Source {
  text: string;
  root: ValueNode;
  eol: string;
  unit: string;
}

/** Only files that Claude Code loads can be edited. Anything else would be a guess. */
function open(original: string): Source {
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const text = original.trim() ? original : `{}${eol}`;
  const doc = parseJson(text);
  if (!doc.valid || !doc.root) throw new EditError('This file is not valid JSON. Fix that first.');
  if (doc.issues.length) throw new EditError('A key appears twice in this file. Fix that first.');
  return { text, root: doc.root, eol, unit: /\n([ \t]+)"/.exec(text)?.[1] ?? '  ' };
}

/** The last check before anything is written: the new text must mean exactly what was asked for. */
function verified(source: Source, after: string, change: (root: Record<string, unknown>) => void): Edit {
  const expected = toValue(source.root) as Record<string, unknown>;
  change(expected);
  const result = parseJson(after);
  if (!result.valid || result.issues.length || !result.root || !isDeepStrictEqual(toValue(result.root), expected)) {
    throw new EditError('The change could not be made safely, so nothing was changed.');
  }
  if (findWrongTypes(result.root).length) throw new EditError('A value in this file has the wrong type. Fix that first.');
  return { text: after, changed: true };
}

function find(root: ValueNode | undefined, path: Path): ValueNode | undefined {
  return path.reduce<ValueNode | undefined>((node, key) => (node?.kind === 'array' ? node.items[Number(key)] : getEntry(node, String(key))?.value), root);
}

function children(node: ValueNode): [number, number][] {
  if (node.kind === 'object') return node.entries.map((e) => [e.keyStart, e.value.end]);
  return node.kind === 'array' ? node.items.map((i) => [i.start, i.end]) : [];
}

function set(source: Source, path: string[], value: unknown): string {
  let depth = path.length;
  let node = find(source.root, path);
  if (node) return source.text.slice(0, node.start) + format(value, indentAt(source.text, node.start), source) + source.text.slice(node.end);
  while (!node) node = find(source.root, path.slice(0, --depth));
  if (node.kind !== 'object') throw new EditError('A value in this file has the wrong type. Fix that first.');
  const nested = path.slice(depth + 1).reduceRight<unknown>((v, key) => ({ [key]: v }), value);
  return insert(source.text, node, { key: path[depth]!, value: nested }, source);
}

/** Adds at the end, written the same way as what is there already. */
function insert(text: string, into: ValueNode, content: { key?: string; value: unknown }, source: Source): string {
  const render = (indent: string, short = false) => (content.key === undefined ? '' : `${JSON.stringify(content.key)}: `) + (short ? oneLine(content.value) : format(content.value, indent, source));
  const last = children(into).pop();
  if (!last) {
    const outer = indentAt(text, into.start);
    const inner = outer + source.unit;
    return `${text.slice(0, into.start + 1)}${source.eol}${inner}${render(inner)}${source.eol}${outer}${text.slice(into.end - 1)}`;
  }
  const lineStart = text.lastIndexOf('\n', last[0] - 1) + 1;
  const before = text.slice(lineStart, last[0]);
  const ownLine = /^[ \t]*$/.test(before) && lineStart > into.start;
  const separator = ownLine ? `,${source.eol}${before}` : ', ';
  const neighbour = text.slice(...last);
  const short = !ownLine || (/[}\]]$/.test(neighbour) && !/[\r\n]/.test(neighbour) && !/[[{]\s*[\]}]$/.test(neighbour));
  return text.slice(0, last[1]) + separator + render(ownLine ? before : '', short) + text.slice(last[1]);
}

function indentAt(text: string, offset: number): string {
  return /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', offset - 1) + 1))![0];
}

function format(value: unknown, indent: string, source: Source): string {
  return JSON.stringify(value, null, source.unit).split('\n').join(source.eol + indent);
}

/** `{ "a": [1, 2] }` */
function oneLine(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(oneLine).join(', ')}]`;
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  const entries = Object.entries(value);
  return entries.length ? `{ ${entries.map(([key, v]) => `${JSON.stringify(key)}: ${oneLine(v)}`).join(', ')} }` : '{}';
}

function make(root: Record<string, unknown>, path: string[]): Record<string, unknown> {
  return path.reduce((node, key) => {
    if (!Object.hasOwn(node, key)) define(node, key, {});
    return node[key] as Record<string, unknown>;
  }, root);
}

function define(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
}

function offsetOf(text: string, { line, character }: Position): number {
  let start = 0;
  for (let n = 0; n < line; n++) {
    const next = /\r\n|\n|\r/.exec(text.slice(start));
    if (!next) throw new EditError('This is no longer in the file.');
    start += next.index + next[0].length;
  }
  return start + character;
}
