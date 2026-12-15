import type { Behavior } from '../merge';
import type { Scope } from '../types';

// Permission rules: docs/config-reference.md, section 5. Which rules Claude Code skips was tried on the Agent SDK.

interface Rule {
  tool: string;
  /** undefined when the rule covers every use of the tool. */
  spec?: string;
}

/** What is needed to compare two rules. */
export interface PlacedRule {
  text: string;
  scope: Scope;
}

const MAIN_FIELD: Record<string, string> = {
  Bash: 'command',
  PowerShell: 'command',
  Read: 'file_path',
  Edit: 'file_path',
  Write: 'file_path',
  Grep: 'path',
  Glob: 'path',
  NotebookEdit: 'notebook_path',
  WebFetch: 'url',
};
/** Tools whose paths are checked against the rules of another tool. */
const CHECKED_AS: Record<string, string> = { Write: 'Edit', NotebookEdit: 'Edit', MultiEdit: 'Edit', Glob: 'Read', Grep: 'Read' };

function lookup(table: Record<string, string>, key: string): string | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

function parse(text: string): Rule | undefined {
  const found = /^([^()\s]+)(?:\(([\s\S]+)\))?$/.exec(text);
  if (!found) return undefined;
  const [, tool, spec] = found;
  // Read(*) and Edit(*) are path patterns, which can stop at the working folders. Elsewhere (*) is the whole tool.
  return spec === undefined || (spec === '*' && tool !== 'Read' && tool !== 'Edit') ? { tool: tool! } : { tool: tool!, spec };
}

/** Why Claude Code skips this rule when it loads the file. undefined when it accepts it. */
export function skippedReason(text: string, behavior: Behavior): string | undefined {
  const rule = parse(text);
  if (!rule) return 'A rule must look like Tool or Tool(pattern), with nothing after the closing bracket.';
  if (rule.tool.startsWith('mcp__')) {
    if (text.includes('(')) return 'An MCP rule in a settings file can\'t have brackets.';
  } else if (/^[a-z]/.test(rule.tool)) return 'A tool name starts with a capital letter, such as Bash or Read.';
  if (behavior === 'allow' && rule.tool.includes('*') && !/^mcp__[^*]+?__/.test(rule.tool)) {
    return 'An allow rule must name its tool. Only deny and ask rules can use * there.';
  }
  return rule.spec === ':*' ? 'The pattern has nothing before ":*".' : undefined;
}

/** Why an accepted rule never matches anything. */
export function noEffectReason(text: string): string | undefined {
  const rule = parse(text);
  if (rule?.spec === undefined) return undefined;
  const instead = lookup(CHECKED_AS, rule.tool);
  if (instead) return `Claude Code doesn't check paths against ${rule.tool} rules. Use ${instead}(...) instead.`;
  const field = lookup(MAIN_FIELD, rule.tool);
  if (field && new RegExp(`^${field}\\s*:`).test(rule.spec)) return `Claude Code ignores "${field}:" in a rule. Write the pattern without it.`;
  return undefined;
}

/**
 * Whether every call that `allow` matches is also matched by `other`, a deny or ask rule. Only true when
 * that is certain. There is no official test for this, so anything unclear gives false.
 */
export function covers(other: PlacedRule, allow: PlacedRule): boolean {
  const a = parse(other.text);
  const b = parse(allow.text);
  if (!a || !b || noEffectReason(other.text) || noEffectReason(allow.text)) return false;
  if (a.spec === undefined) return toolCovers(a.tool, b.tool);
  if (b.spec === undefined || a.tool !== b.tool) return false;
  switch (a.tool) {
    case 'Bash':
      return commandCovers(a.spec, b.spec);
    case 'PowerShell':
      return commandCovers(a.spec.toLowerCase(), b.spec.toLowerCase());
    case 'Read':
    case 'Edit':
      return pathCovers(a.spec, b.spec, anchor(other.scope) === anchor(allow.scope));
    case 'WebFetch':
      return hostCovers(a.spec.toLowerCase(), b.spec.toLowerCase());
    default:
      return a.spec === b.spec;
  }
}

/** Rules that start with "!" take something out of the path rules before them. */
export function isException(text: string): boolean {
  return /^(Read|Edit)\(!/.test(text);
}

function toolCovers(a: string, b: string): boolean {
  const server = (tool: string) => (/^mcp__[^*]+$/.test(tool) && !/^mcp__.+?__/.test(tool) ? `${tool}__*` : tool);
  return globCovers(server(a), server(b));
}

/**
 * Whether pattern `a` matches everything pattern `b` does. A `*` in `b` can be any text, so only
 * a `*` in `a` may stand for it.
 */
function globCovers(a: string, b: string): boolean {
  const parts = a.split('*');
  if (parts.length === 1) return a === b;
  const first = parts[0]!;
  const last = parts[parts.length - 1]!;
  if (b.length < first.length + last.length || !b.startsWith(first) || !b.endsWith(last)) return false;
  let at = first.length;
  for (const part of parts.slice(1, -1)) {
    const found = b.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return at <= b.length - last.length;
}

function commandCovers(a: string, b: string): boolean {
  if (a === b) return !isParameter(a);
  // A backslash may escape what follows, and "name:value" matches a parameter instead of the command.
  if (/\\/.test(a + b) || isParameter(a)) return false;
  return commandForms(b).every((form) => commandForms(a).some((pattern) => globCovers(pattern, form)));
}

function isParameter(spec: string): boolean {
  return /^\w+\s*:/.test(spec) && !spec.endsWith(':*');
}

/** "ls *" also matches a bare "ls", when that is its only wildcard. "ls:*" means the same. */
function commandForms(spec: string): string[] {
  const pattern = spec.replace(/:\*$/, ' *');
  const bare = pattern.slice(0, -2);
  return pattern.endsWith(' *') && !bare.includes('*') ? [pattern, bare] : [pattern];
}

/** Where "/path" starts from: user rules use ~/.claude, project and local rules the project folder. */
function anchor(scope: Scope): string {
  return scope === 'local' ? 'project' : scope;
}

function pathCovers(a: string, b: string, sameAnchor: boolean): boolean {
  // Case, "..", "!" and escapes all need more than comparing text.
  if (a.startsWith('!') || b.startsWith('!') || /\\|(^|\/)\.\.(\/|$)/.test(`${a}/${b}`)) return false;
  if (/^\/(?!\/)/.test(a) && !sameAnchor) return false;
  const deny = a.replace(/^\.\//, '');
  const allow = b.replace(/^\.\//, '');
  if (a === b || (deny === allow && a.startsWith('./') === b.startsWith('./'))) return true;
  const relative = !/^[/~]/.test(allow);
  // ".env" and "**/.env" match at any depth.
  const name = /^(?:\*\*\/)?([^/*?[\]]+)$/.exec(a)?.[1];
  if (name) return relative && allow.split('/').pop() === name;
  const folder = /^([^*?[\]]+)\/\*\*$/.exec(deny)?.[1];
  return folder !== undefined && allow.startsWith(`${folder}/`);
}

function hostCovers(a: string, b: string): boolean {
  if (a === b) return true;
  const domain = /^domain:\*(\.[^*]+)$/.exec(a)?.[1];
  return domain !== undefined && b.startsWith('domain:') && b.endsWith(domain) && b.length > 'domain:'.length + domain.length;
}
