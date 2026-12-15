import { parseJson } from '../parse/json';
import type { ValueNode } from '../parse/node';
import { maskText, maskValue } from '../redact';

export interface Preview {
  /** The file as it is written, with secrets masked. Only for showing, never for writing. */
  text: string;
  /** The real values behind the masks, joined, for comparing two versions. Never show it. */
  hidden: string;
}

export function maskFile(text: string): Preview {
  const { root, valid } = parseJson(text);
  const cuts: { start: number; end: number; safe: string }[] = [];
  const visit = (node: ValueNode, safe: unknown): void => {
    if (node.kind === 'array') node.items.forEach((item, n) => visit(item, (safe as unknown[])[n]));
    else if (node.kind === 'object') for (const e of node.entries) visit(e.value, (safe as Record<string, unknown>)[e.key]);
    else if (node.value !== safe) cuts.push({ start: node.start, end: node.end, safe: JSON.stringify(safe) });
  };
  if (root) visit(root, maskValue(root, []));
  let result = text;
  for (const { start, end, safe } of [...cuts].reverse()) result = result.slice(0, start) + safe + result.slice(end);
  // In a broken file some text belongs to no value, so anything that looks like a secret goes too.
  return { text: valid ? result : maskText(result), hidden: JSON.stringify(cuts.map((c) => text.slice(c.start, c.end))) };
}
