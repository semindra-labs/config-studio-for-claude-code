import { parseTree, ParseErrorCode, type Node, type ParseError } from 'jsonc-parser';
import type { ParseIssue } from '../types';
import { LineIndex, type ValueNode } from './node';

export interface ParsedDoc {
  lines: LineIndex;
  /** Best effort when `valid` is false, so broken files can still be listed. */
  root: ValueNode | undefined;
  valid: boolean;
  issues: ParseIssue[];
}

/** Our own text: a parser's message can quote the file, which may hold secrets. */
const MESSAGES: Partial<Record<ParseErrorCode, string>> = {
  [ParseErrorCode.InvalidSymbol]: 'Unexpected text. Strings need double quotes.',
  [ParseErrorCode.InvalidNumberFormat]: 'Invalid number.',
  [ParseErrorCode.PropertyNameExpected]: 'Expected a property name in double quotes. Check for a trailing comma.',
  [ParseErrorCode.ValueExpected]: 'Expected a value. Check for a trailing comma.',
  [ParseErrorCode.ColonExpected]: 'Expected a colon.',
  [ParseErrorCode.CommaExpected]: 'Expected a comma.',
  [ParseErrorCode.CloseBraceExpected]: 'Expected a closing brace.',
  [ParseErrorCode.CloseBracketExpected]: 'Expected a closing bracket.',
  [ParseErrorCode.EndOfFileExpected]: 'Unexpected text after the end of the JSON.',
  [ParseErrorCode.InvalidCommentToken]: 'Comments are not allowed in this file.',
  [ParseErrorCode.UnexpectedEndOfComment]: 'Comments are not allowed in this file.',
  [ParseErrorCode.UnexpectedEndOfString]: 'This string is not closed.',
  [ParseErrorCode.UnexpectedEndOfNumber]: 'Invalid number.',
  [ParseErrorCode.InvalidUnicode]: 'Invalid unicode escape in a string.',
  [ParseErrorCode.InvalidEscapeCharacter]: 'Invalid escape in a string. Write a backslash as \\\\.',
  [ParseErrorCode.InvalidCharacter]: 'Invalid character in a string.',
};

/** Strict JSON, as Claude Code requires: no comments, no trailing commas. */
export function parseJson(text: string): ParsedDoc {
  const lines = new LineIndex(text);
  if (!text.trim()) return { lines, root: undefined, valid: true, issues: [] };

  const errors: ParseError[] = [];
  const tree = parseTree(text, errors, { disallowComments: true, allowTrailingComma: false });
  const issues: ParseIssue[] = [];
  let comma = -1;
  for (const e of errors) {
    // The parser reports a trailing comma at the bracket after it, sometimes twice.
    const before = text.slice(0, e.offset).trimEnd().length - 1;
    if (text[before] === ',' && /[}\]]/.test(text[e.offset] ?? '')) {
      if (before !== comma) issues.push({ code: 'strict-json', message: 'Trailing comma. This file must be strict JSON.', range: lines.range(before, before + 1) });
      comma = before;
      continue;
    }
    issues.push({ code: 'strict-json', message: MESSAGES[e.error] ?? 'Invalid JSON.', range: lines.range(e.offset, e.offset + e.length) });
  }
  if (!issues.length && !parses(text)) {
    issues.push({ code: 'strict-json', message: 'Invalid JSON.', range: lines.range(0, 0) });
  }
  const valid = issues.length === 0;

  const root = tree && convert(tree);
  if (valid && root?.kind !== 'object') {
    issues.push({ code: 'json-not-object', message: 'This file must contain a JSON object.', range: lines.range(0, text.length) });
    return { lines, root, valid: false, issues };
  }
  if (root) findRepeatedKeys(root, lines, issues);
  return { lines, root, valid, issues };
}

function parses(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function convert(node: Node): ValueNode {
  const span = { start: node.offset, end: node.offset + node.length };
  if (node.type === 'object') {
    const entries = [];
    for (const property of node.children ?? []) {
      const [key, value] = property.children ?? [];
      if (!key || !value) continue; // half-written property in a broken file
      entries.push({ key: String(key.value), keyStart: key.offset, keyEnd: key.offset + key.length, value: convert(value) });
    }
    return { kind: 'object', ...span, entries };
  }
  if (node.type === 'array') return { kind: 'array', ...span, items: (node.children ?? []).map(convert) };
  return { kind: 'scalar', ...span, value: (node.value ?? null) as string | number | boolean | null };
}

function findRepeatedKeys(node: ValueNode, lines: LineIndex, issues: ParseIssue[]): void {
  if (node.kind === 'array') for (const item of node.items) findRepeatedKeys(item, lines, issues);
  if (node.kind !== 'object') return;
  const seen = new Set<string>();
  for (const entry of node.entries) {
    if (seen.has(entry.key)) {
      issues.push({
        code: 'json-repeated-key',
        message: 'This key appears more than once in the same object. Only the last one counts.',
        range: lines.range(entry.keyStart, entry.keyEnd),
      });
    }
    seen.add(entry.key);
    findRepeatedKeys(entry.value, lines, issues);
  }
}
