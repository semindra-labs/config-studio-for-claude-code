import { effectiveEntries, type ValueNode } from '../parse/node';
import registry from '../registry/settings-types.json';

type Kind = 'boolean' | 'string' | 'number' | 'array' | 'object';

const types = new Map(Object.entries(registry.types as Record<string, Kind>));
const nullAllowed = new Set<string>(registry.nullAllowed);
const NAMES: Record<Kind, string> = { boolean: 'true or false', string: 'text in quotes', number: 'a number', array: 'a list', object: 'an object' };

export interface WrongType {
  node: ValueNode;
  message: string;
}

/** Values that make Claude Code reject the file. Only settings where that was confirmed are checked. */
export function findWrongTypes(root: ValueNode | undefined, path: string[] = []): WrongType[] {
  return effectiveEntries(root).flatMap((entry) => {
    const here = [...path, entry.key];
    const name = here.join('.');
    const wanted = types.get(name);
    const { value } = entry;
    const actual = value.kind !== 'scalar' ? value.kind : value.value === null ? 'null' : typeof value.value;
    if (wanted && actual !== wanted && !(actual === 'null' && nullAllowed.has(name))) {
      return [{ node: value, message: `"${name}" must be ${NAMES[wanted]}.` }];
    }
    return value.kind === 'object' ? findWrongTypes(value, here) : [];
  });
}
