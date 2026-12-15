import * as path from 'node:path';
import { isNetworkPath } from '../fs';
import type { Platform } from '../roots';

export interface ScriptPath {
  /** As written, for the message. */
  written: string;
  /** Absolute. */
  file: string;
  /** Depends on the project: it uses the project folder, or it is relative. */
  inProject: boolean;
  /** Claude Code looks it up from the session's current folder, which can change. */
  relative: boolean;
}

interface Word {
  text: unknown;
  quoted: boolean;
}

const RUNNERS = new Set(['node', 'bun', 'deno', 'python', 'python3', 'py', 'ruby', 'perl', 'php', 'bash', 'sh', 'zsh', 'pwsh', 'powershell']);

/**
 * The script a command hook runs, or undefined when that isn't clear. Nothing is run: this only reads the
 * text. It stays quiet on pipes, substitutions, unknown variables and plain program names.
 */
export function hookScript(handler: unknown, projectDir: string | undefined, home: string, platform: Platform): ScriptPath | undefined {
  if (typeof handler !== 'object' || handler === null) return undefined;
  const { command, args, shell } = handler as Record<string, unknown>;
  if (typeof command !== 'string' || (typeof shell === 'string' && shell !== 'bash')) return undefined;
  const direct = Array.isArray(args);
  const words: Word[] | undefined = direct ? [command, ...(args as unknown[])].map((text) => ({ text, quoted: true })) : splitWords(command);
  const [first, second] = words ?? [];
  if (typeof first?.text !== 'string') return undefined;
  const isRunner = RUNNERS.has(first.text);
  const word = isRunner ? second : first;
  if (typeof word?.text !== 'string' || word.text.startsWith('-')) return undefined;

  // The known start is replaced last: a folder name can hold any character.
  let base = '';
  let rest = word.text;
  const variable = /^\$(?:\{CLAUDE_PROJECT_DIR\}|CLAUDE_PROJECT_DIR\b)/.exec(rest)?.[0];
  if (variable) {
    if (!projectDir || (direct && !variable.startsWith('${'))) return undefined;
    base = projectDir;
    rest = rest.slice(variable.length);
  } else if (rest.startsWith('~/')) {
    if (word.quoted) return undefined;
    base = home;
    rest = rest.slice(1);
  }
  if (/[$%*?`]/.test(rest)) return undefined;
  const text = base + rest;
  // A name without a folder is looked up on PATH. Without an extension, Windows may find it under another name.
  if ((!isRunner && !/[\\/]/.test(text)) || !/\.\w+$/.test(text)) return undefined;
  // "/c/tools/x.sh" and "/usr/x.sh" are Git Bash paths on Windows.
  if (isNetworkPath(text, platform) || (platform === 'win32' && /^[\\/]/.test(text))) return undefined;
  const relative = !path.isAbsolute(text);
  if (relative && !projectDir) return undefined;
  return { written: word.text, file: relative ? path.resolve(projectDir!, text) : path.normalize(text), inProject: variable !== undefined || relative, relative };
}

/** Splits a simple shell command into words. undefined when it does more than run one program. */
function splitWords(command: string): { text: string; quoted: boolean }[] | undefined {
  const words: { text: string; quoted: boolean }[] = [];
  let current: { text: string; quoted: boolean } | undefined;
  let quote = '';
  for (const c of command.trim()) {
    if (quote) {
      if (c === quote) quote = '';
      else if (quote === "'" && c === '$') return undefined;
      else if (c === '`') return undefined;
      else current!.text += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      current ??= { text: '', quoted: true };
    } else if (/\s/.test(c)) {
      if (c === '\n') return undefined;
      if (current) words.push(current);
      current = undefined;
    } else if (/[|&;<>()`\\#]/.test(c)) return undefined;
    else {
      current ??= { text: '', quoted: false };
      current.text += c;
    }
  }
  if (quote) return undefined;
  if (current) words.push(current);
  // "NAME=value program" sets a variable first.
  return /^\w+=/.test(words[0]?.text ?? '') ? undefined : words;
}
