import { isDeepStrictEqual } from 'node:util';
import { parseFrontmatter } from '../parse/frontmatter';
import { getEntry, toValue, type ValueNode } from '../parse/node';
import { EditError, type Edit } from './jsonEdit';

export type FieldValue = string | number | boolean | string[];

/** Sets one field in the block at the top of an agent, skill, command or rule. Everything else stays as it is. */
export function setField(text: string, key: string, value: FieldValue): Edit {
  const { root, eol } = open(text);
  const entry = getEntry(root, key);
  let after: string;
  let saved: unknown = value;
  if (entry) {
    // "description:" with nothing after it has no value to replace.
    const gap = /^[ \t]*:[ \t]*/.exec(text.slice(entry.keyEnd))?.[0] ?? '';
    const empty = entry.value.end <= entry.keyEnd + gap.length;
    const start = empty ? entry.keyEnd + gap.length : entry.value.start;
    const end = empty ? start : valueEnd(text, entry.value);
    const isList = Array.isArray(value) && entry.value.kind === 'array';
    if (Array.isArray(value) && !isList) saved = value.join(', ');
    const written = isList ? yamlList(value, entry.value, text, eol) : yamlValue(value);
    after = `${text.slice(0, start)}${empty && !/[ \t]$/.test(gap) ? ' ' : ''}${written}${text[end] === '#' ? ' ' : ''}${text.slice(end)}`;
  } else {
    // The docs write skills as a list, and tools on one line.
    const isList = Array.isArray(value) && key === 'skills';
    if (Array.isArray(value) && !isList) saved = value.join(', ');
    const written = isList ? value.map((v) => `${eol}  - ${yamlText(v)}`).join('') : ` ${yamlValue(value)}`;
    // The name comes first and the description below it. Anything else goes at the end of the block.
    const name = key === 'description' ? getEntry(root, 'name') : undefined;
    const top = lineEnd(text, 0);
    const at = name ? lineEnd(text, valueEnd(text, name.value)) : key === 'name' || key === 'description' ? top : blockEnd(text);
    after = `${text.slice(0, at)}${key}:${written}${eol}${text.slice(at)}`;
  }
  return verified(root, text, after, (fields) => {
    fields[key] = saved;
  });
}

/** Removes one field, with the lines its value takes up. */
export function removeField(text: string, key: string): Edit {
  const { root } = open(text);
  const entry = getEntry(root, key);
  if (!entry) return { text, changed: false };
  const after = text.slice(0, lineStart(text, entry.keyStart)) + text.slice(lineEnd(text, Math.max(entry.keyEnd, valueEnd(text, entry.value))));
  return verified(root, text, after, (fields) => {
    delete fields[key];
  });
}

/** Puts the value on one line in quotes, for text that YAML would read as something else. undefined when that wouldn't help. */
export function quoteValue(text: string, line: number): Edit | undefined {
  const parts = text.split(/(\r\n|\n|\r)/);
  const found = /^(\s*(?:-[ \t]+)?[\w-]+:[ \t]+|\s*-[ \t]+)(\S.*?)([ \t]*)$/.exec(parts[line * 2] ?? '');
  // With these, the value already has a form of its own, or a comment after it.
  if (!found || /^["'[{|>&!]|\s#/.test(found[2]!)) return undefined;
  parts[line * 2] = found[1]! + JSON.stringify(found[2]) + found[3]!;
  const after = parts.join('');
  const count = (t: string) => {
    const doc = parseFrontmatter(t);
    return doc.present ? doc.issues.length : Infinity;
  };
  return count(after) < count(text) ? { text: after, changed: true } : undefined;
}

/** Plain when YAML reads it back as the same text, in quotes otherwise. */
export function yamlText(value: string): string {
  const root = /[\r\n]/.test(value) || /^(y|n|yes|no|on|off)$/i.test(value) ? undefined : parseFrontmatter(`---\nk: ${value}\n---\n`);
  const read = root?.valid ? getEntry(root.root, 'k')?.value : undefined;
  return read?.kind === 'scalar' && read.value === value && !/^["']/.test(value) ? value : JSON.stringify(value);
}

function open(text: string): { root: ValueNode | undefined; eol: string } {
  const doc = parseFrontmatter(text);
  if (!doc.present) throw new EditError('This file has no block between --- lines at the top.');
  if (!doc.valid) throw new EditError('The block at the top of this file is not valid YAML. Fix that first.');
  return { root: doc.root, eol: /\r\n|\n|\r/.exec(text)![0] };
}

/** The last check before anything is written: the new text must mean exactly what was asked for. */
function verified(root: ValueNode | undefined, text: string, after: string, change: (fields: Record<string, unknown>) => void): Edit {
  const expected = { ...((root && toValue(root)) as Record<string, unknown> | null | undefined) };
  change(expected);
  const result = parseFrontmatter(after);
  const now = result.root ? (toValue(result.root) ?? {}) : {};
  if (!result.present || !result.valid || !isDeepStrictEqual(now, expected) || after.slice(blockEnd(after)) !== text.slice(blockEnd(text))) {
    throw new EditError('The change could not be made safely, so nothing was changed.');
  }
  return { text: after, changed: after !== text };
}

/** Where the closing --- line starts. */
function blockEnd(text: string): number {
  const top = lineEnd(text, 0);
  return top + text.slice(top).search(/^---[ \t]*$/m);
}

/** Lists and long text on lines of their own end after their last line break. */
function valueEnd(text: string, value: ValueNode): number {
  return Math.max(value.start, text.slice(0, value.end).trimEnd().length);
}

function lineStart(text: string, offset: number): number {
  return offset ? Math.max(text.lastIndexOf('\n', offset - 1), text.lastIndexOf('\r', offset - 1)) + 1 : 0;
}

/** Where the next line starts. */
function lineEnd(text: string, offset: number): number {
  const next = /\r\n|\n|\r/.exec(text.slice(offset));
  return next ? offset + next.index + next[0].length : text.length;
}

function yamlValue(value: FieldValue): string {
  if (Array.isArray(value)) return yamlText(value.join(', '));
  return typeof value === 'string' ? yamlText(value) : String(value);
}

/** In the form the list already has: "[a, b]", or one entry on each line. */
function yamlList(items: string[], now: ValueNode, text: string, eol: string): string {
  if (text[now.start] === '[') return `[${items.map((i) => (/^[\w*-]+$/.test(i) ? yamlText(i) : JSON.stringify(i))).join(', ')}]`;
  const indent = text.slice(lineStart(text, now.start), now.start);
  return items.map((i) => `- ${yamlText(i)}`).join(eol + indent);
}
