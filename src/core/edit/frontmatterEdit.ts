import { isDeepStrictEqual } from 'node:util';
import { parseFrontmatter } from '../parse/frontmatter';
import { getEntry, toValue } from '../parse/node';
import { EditError, type Edit } from './jsonEdit';

/** Sets one field in the block at the top of an agent, skill, command or rule. Everything else stays as it is. */
export function setField(text: string, key: string, value: string): Edit {
  const doc = parseFrontmatter(text);
  if (!doc.present) throw new EditError('This file has no block between --- lines at the top.');
  if (!doc.valid) throw new EditError('The block at the top of this file is not valid YAML. Fix that first.');
  const entry = getEntry(doc.root, key);
  const written = yamlText(value);
  const eol = /\r\n|\n|\r/.exec(text)![0];
  const lineEnd = (offset: number) => {
    const next = text.slice(offset).search(/\r\n|\n|\r/);
    return offset + next + eol.length;
  };
  let after: string;
  if (entry) {
    // "description:" with nothing after it has no value to replace.
    const gap = /^[ \t]*:[ \t]*/.exec(text.slice(entry.keyEnd))?.[0] ?? '';
    const empty = entry.value.end <= entry.keyEnd + gap.length;
    const start = empty ? entry.keyEnd + gap.length : entry.value.start;
    after = `${text.slice(0, start)}${empty && !/[ \t]$/.test(gap) ? ' ' : ''}${written}${text.slice(empty ? start : entry.value.end)}`;
  } else {
    const name = key === 'name' ? undefined : getEntry(doc.root, 'name');
    const at = lineEnd(name ? name.value.end : 0);
    after = `${text.slice(0, at)}${key}: ${written}${eol}${text.slice(at)}`;
  }
  const expected = { ...((doc.root && toValue(doc.root)) as Record<string, unknown> | null | undefined), [key]: value };
  const result = parseFrontmatter(after);
  if (!result.valid || !result.root || !isDeepStrictEqual(toValue(result.root), expected)) {
    throw new EditError('The change could not be made safely, so nothing was changed.');
  }
  return { text: after, changed: after !== text };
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
