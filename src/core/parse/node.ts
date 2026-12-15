import type { Position, Range } from '../types';

/** One shape for parsed JSON and YAML, with offsets into the text. */
export type ValueNode = ObjectNode | ArrayNode | ScalarNode;

export interface ObjectNode {
  kind: 'object';
  start: number;
  end: number;
  entries: Entry[];
}

export interface Entry {
  key: string;
  keyStart: number;
  keyEnd: number;
  value: ValueNode;
}

export interface ArrayNode {
  kind: 'array';
  start: number;
  end: number;
  items: ValueNode[];
}

export interface ScalarNode {
  kind: 'scalar';
  start: number;
  end: number;
  value: string | number | boolean | null;
}

/** The last entry wins when a key is repeated, as in JSON.parse. */
export function getEntry(node: ValueNode | undefined, key: string): Entry | undefined {
  if (node?.kind !== 'object') return undefined;
  for (let i = node.entries.length - 1; i >= 0; i--) {
    const entry = node.entries[i]!;
    if (entry.key === key) return entry;
  }
  return undefined;
}

export function getNode(node: ValueNode | undefined, ...keys: string[]): ValueNode | undefined {
  let current = node;
  for (const key of keys) current = getEntry(current, key)?.value;
  return current;
}

export function getString(node: ValueNode | undefined, ...keys: string[]): string | undefined {
  const found = getNode(node, ...keys);
  return found?.kind === 'scalar' && typeof found.value === 'string' ? found.value : undefined;
}

/** The entries that count: later duplicates replace earlier ones. */
export function effectiveEntries(node: ValueNode | undefined): Entry[] {
  if (node?.kind !== 'object') return [];
  return node.entries.filter((entry) => getEntry(node, entry.key) === entry);
}

export function toValue(node: ValueNode): unknown {
  if (node.kind === 'scalar') return node.value;
  if (node.kind === 'array') return node.items.map(toValue);
  const result: Record<string, unknown> = {};
  for (const entry of effectiveEntries(node)) {
    // Plain assignment to "__proto__" would change the prototype instead of adding a key.
    Object.defineProperty(result, entry.key, { value: toValue(entry.value), enumerable: true, configurable: true, writable: true });
  }
  return result;
}

/** Turns offsets into line and character positions. */
export class LineIndex {
  private readonly starts: number[] = [0];

  constructor(private readonly text: string) {
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c === 10 || (c === 13 && text.charCodeAt(i + 1) !== 10)) this.starts.push(i + 1);
    }
  }

  position(offset: number): Position {
    const at = Math.max(0, Math.min(offset, this.text.length));
    let low = 0;
    let high = this.starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (this.starts[mid]! <= at) low = mid;
      else high = mid - 1;
    }
    return { line: low, character: at - this.starts[low]! };
  }

  range(start: number, end: number): Range {
    return { start: this.position(start), end: this.position(end) };
  }
}
