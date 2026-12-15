import registry from './settings-keys.json';

/** Which files Claude Code reads a key from. */
export type KeyScope = 'any' | 'user' | 'userOrManaged' | 'userLocalOrManaged' | 'managed' | 'globalConfig';

const keys = new Map(Object.entries(registry.keys as Record<string, KeyScope>));
const schemaOnly = new Set<string>(registry.schemaOnly);

/** undefined: not in the docs index. New keys appear often, so that isn't an error. */
export function keyScope(key: string): KeyScope | undefined {
  return keys.get(key);
}

export function isRecognised(key: string): boolean {
  return key === '$schema' || keys.has(key) || schemaOnly.has(key);
}
