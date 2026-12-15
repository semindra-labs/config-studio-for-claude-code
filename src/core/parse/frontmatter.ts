import { isAlias, isMap, isScalar, isSeq, parseDocument, visit, type Document, type Node } from 'yaml';
import type { ParseIssue } from '../types';
import type { ParsedDoc } from './json';
import { LineIndex, type Entry, type ValueNode } from './node';

export interface Frontmatter extends ParsedDoc {
  /** False when the file doesn't open with `---` on its first line, or the block is never closed. */
  present: boolean;
}

const MAX_DEPTH = 50;

const MESSAGES: Record<string, string> = {
  BAD_INDENT: 'Wrong indentation.',
  BLOCK_AS_IMPLICIT_KEY: 'A value contains ": ". Put the value in quotes.',
  DUPLICATE_KEY: 'This field appears more than once.',
  MISSING_CHAR: 'A character is missing, such as a closing quote or bracket.',
  TAB_AS_INDENT: 'Tabs are not allowed as indentation.',
  MULTILINE_IMPLICIT_KEY: 'Expected "field: value".',
};

/** Reads the YAML block at the top of a Markdown file. Positions are relative to the whole file. */
export function parseFrontmatter(text: string): Frontmatter {
  const lines = new LineIndex(text);
  const none: Frontmatter = { present: false, lines, root: undefined, valid: true, issues: [] };

  const open = /^---[ \t]*(\r\n|\n|\r)/.exec(text);
  if (!open) return none;
  const start = open[0].length;
  const close = /^---[ \t]*$/m.exec(text.slice(start));
  if (!close) return none;

  const doc = parseDocument(text.slice(start, start + close.index), {
    prettyErrors: false, // pretty errors quote the source line, which may hold a secret
    logLevel: 'silent',
  });
  const issues: ParseIssue[] = doc.errors.map((e) => ({
    code: 'yaml-syntax',
    message: MESSAGES[e.code] ?? 'Invalid YAML.',
    range: lines.range(start + e.pos[0], start + e.pos[1]),
  }));
  for (const node of undefinedAliases(doc)) {
    issues.push({
      code: 'yaml-syntax',
      message: 'A value that starts with * must be in quotes.',
      range: lines.range(start + (node.range?.[0] ?? 0), start + (node.range?.[1] ?? 0)),
    });
  }
  let root = doc.contents ? convert(doc.contents, start, 0) : undefined;
  if (!issues.length && root && root.kind !== 'object' && !(root.kind === 'scalar' && root.value === null)) {
    issues.push({ code: 'yaml-not-map', message: 'Expected "field: value" lines between the --- markers.', range: lines.range(root.start, root.end) });
    root = undefined;
  }
  return { present: true, lines, root, valid: issues.length === 0, issues };
}

/** `paths: *.ts` is YAML for "the value named .ts". The library only notices when it builds the result. */
function undefinedAliases(doc: Document): Node[] {
  const anchors = new Set<string>();
  const found: Node[] = [];
  visit(doc, (_key, node) => {
    if (isAlias(node)) {
      if (!anchors.has(node.source)) found.push(node);
    } else if ((isMap(node) || isSeq(node) || isScalar(node)) && node.anchor) {
      anchors.add(node.anchor);
    }
  });
  return found;
}

function convert(node: Node, base: number, depth: number): ValueNode {
  const start = base + (node.range?.[0] ?? 0);
  const end = base + (node.range?.[1] ?? 0);
  if (depth > MAX_DEPTH) return { kind: 'scalar', start, end, value: null };
  if (isAlias(node)) {
    // Aliases aren't expanded: nested ones can grow without limit.
    return { kind: 'scalar', start, end, value: null };
  }
  if (isMap(node)) {
    const entries: Entry[] = [];
    for (const pair of node.items) {
      const key = pair.key as Node | null;
      if (!isScalar(key)) continue;
      const keyStart = base + (key.range?.[0] ?? 0);
      const keyEnd = base + (key.range?.[1] ?? 0);
      const value = pair.value
        ? convert(pair.value as Node, base, depth + 1)
        : ({ kind: 'scalar', start: keyEnd, end: keyEnd, value: null } as const);
      entries.push({ key: String(key.value), keyStart, keyEnd, value });
    }
    return { kind: 'object', start, end, entries };
  }
  if (isSeq(node)) return { kind: 'array', start, end, items: node.items.map((i) => convert(i as Node, base, depth + 1)) };
  const value = isScalar(node) ? node.value : null;
  const simple = value === null || ['string', 'number', 'boolean'].includes(typeof value);
  return { kind: 'scalar', start, end, value: simple ? (value as string | number | boolean | null) : String(value) };
}
