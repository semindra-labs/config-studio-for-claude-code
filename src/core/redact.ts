import type { ValueNode } from './parse/node';

export const MASK = '••••••';

/**
 * Holds a real value that must not be shown. Printing, logging or serialising it gives the mask,
 * so a mistake elsewhere doesn't leak it.
 */
export class Sensitive<T> {
  readonly #value: T;

  constructor(value: T) {
    this.#value = value;
  }

  /** For merging and validation only. */
  reveal(): T {
    return this.#value;
  }

  toString(): string {
    return MASK;
  }

  toJSON(): string {
    return MASK;
  }

  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return MASK;
  }
}

/** Names that usually hold a secret: apiKey, AUTH_TOKEN, client-secret. */
const SECRET_NAME = /(api[-_]?key|access[-_]?key|private[-_]?key|token|secret|passw(or)?d|passphrase|credential|authorization|cookie)s?$/i;
const SECRET_WORD = '(?:api[-_]?key|access[-_]?key|private[-_]?key|token|secret|password|passwd|passphrase|credentials?|authorization|cookie)';
/** A value as written in a command line: quoted, or up to the next space. */
const ARG = `(?:"[^"]*"|'[^']*'|[^\\s"'&|;)]+)`;

/** Parts of a setting where every value is treated as secret. `*` stands for one level. */
const SECRET_PATHS = [['env'], ['pluginConfigs'], ['sandbox', 'credentials'], ['mcpServers', '*', 'args'], ['managedMcpServers', '*', 'args']];

/** Hides anything in a piece of text that looks like a secret, and keeps the rest readable. */
export function maskText(text: string): string {
  return (
    text
      .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi, `$1${MASK}@`)
      .replace(/([?&][^=\s&"']+=)[^\s&"'#]+/g, `$1${MASK}`)
      .replace(/\b(Bearer|Basic)\s+[^\s"']+/gi, `$1 ${MASK}`)
      // "X-Api-Key: value" and "Authorization: value", as in curl -H
      .replace(new RegExp(`([\\w-]*${SECRET_WORD}\\s*:\\s*)(?!(?:Bearer|Basic) ${MASK})[^\\s"']+`, 'gi'), `$1${MASK}`)
      // --token value, --token=value, -api-key "value"
      .replace(new RegExp(`(--?[\\w-]*${SECRET_WORD}(?:=|\\s+))(?!-)${ARG}`, 'gi'), `$1${MASK}`)
      // MY_TOKEN=value
      .replace(new RegExp(`\\b(\\w*${SECRET_WORD}=)${ARG}`, 'gi'), `$1${MASK}`)
      // Well-known token shapes
      .replace(/\b(sk|pk|rk|ghp|gho|ghu|ghs|ghr|github_pat|glpat|npm|xox[a-z]|hf|pat)[-_][A-Za-z0-9_-]{8,}/g, MASK)
      .replace(/\b(AKIA|ASIA)[A-Z0-9]{12,}/g, MASK)
      .replace(/\bAIza[A-Za-z0-9_-]{20,}/g, MASK)
      .replace(/\beyJ[A-Za-z0-9_-]{8,}(\.[A-Za-z0-9_-]+)*/g, MASK)
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, MASK)
      // Any other long run of mixed letters and digits
      .replace(/[A-Za-z0-9+_=]{32,}/g, (run) => (/\d/.test(run) && /[A-Za-z]/.test(run) ? MASK : run))
  );
}

/** Only where a URL points. Paths are hidden too: some services put the secret there. */
export function maskUrl(url: string): string {
  const found = /^([a-z][a-z0-9+.-]*:\/\/)(?:[^/?#@]*@)?([^/?#]*)(.*)$/i.exec(url);
  if (!found) return maskText(url);
  const [, scheme, host, rest] = found;
  return `${scheme}${maskText(host ?? '')}${rest && rest !== '/' ? '/…' : ''}`;
}

/** A value that is safe to show. `path` is where it sits in the settings file. */
export function maskValue(node: ValueNode, path: readonly string[]): unknown {
  if (isSecretPath(path)) return maskAll(node);
  if (node.kind === 'array') {
    // ["--token", "value"]: the flag and its secret are separate items.
    return node.items.map((item, i) => (isSecretFlag(node.items[i - 1]) ? maskAll(item) : maskValue(item, path)));
  }
  if (node.kind === 'object') return Object.fromEntries(node.entries.map((e) => [e.key, maskValue(e.value, [...path, e.key])]));
  if (typeof node.value !== 'string') return node.value;
  if (SECRET_NAME.test(path[path.length - 1] ?? '')) return MASK;
  return maskText(node.value);
}

function isSecretFlag(node: ValueNode | undefined): boolean {
  return node?.kind === 'scalar' && typeof node.value === 'string' && /^--?[\w-]+$/.test(node.value) && SECRET_NAME.test(node.value);
}

/** One line of text for a value that is safe to show. */
export function describeValue(node: ValueNode, path: readonly string[]): string {
  const safe = maskValue(node, path);
  return typeof safe === 'string' ? safe : JSON.stringify(safe);
}

/** Keeps names, hides every value. */
function maskAll(node: ValueNode): unknown {
  if (node.kind === 'array') return node.items.map(maskAll);
  if (node.kind === 'object') return Object.fromEntries(node.entries.map((e) => [e.key, maskAll(e.value)]));
  return MASK;
}

function isSecretPath(path: readonly string[]): boolean {
  // "headers" and "env" hold secrets wherever they appear: HTTP hooks, MCP servers, agent files.
  const last = path[path.length - 1];
  if (last === 'headers' || last === 'env') return true;
  return SECRET_PATHS.some((secret) => path.length >= secret.length && secret.every((part, i) => part === '*' || part === path[i]));
}
