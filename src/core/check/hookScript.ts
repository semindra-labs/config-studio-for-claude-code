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
  /** Where it is written in the hook: a part of the command, or one of the arguments. */
  place: { start: number; end: number } | { arg: number } | 'command';
}

interface Word {
  text: unknown;
  quoted: boolean;
  /** Position in a shell command. */
  start?: number;
  end?: number;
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
  return { written: word.text, file: relative ? path.resolve(projectDir!, text) : path.normalize(text), inProject: variable !== undefined || relative, relative, place: word.start !== undefined && word.end !== undefined ? { start: word.start, end: word.end } : isRunner ? { arg: 0 } : 'command' };
}

/**
 * The change that makes a hook run another script. Only the part of the command that names the script changes.
 * undefined when that can't be done safely.
 */
export function replaceScript(handler: unknown, file: string, projectDir: string | undefined, useVariable: boolean, home: string, platform: Platform): { path: string[]; value: string } | undefined {
  const old = hookScript(handler, projectDir, home, platform);
  if (!old) return undefined;
  const relative = projectDir && useVariable ? path.relative(projectDir, file) : undefined;
  const inside = relative && !relative.startsWith('..') && !path.isAbsolute(relative);
  const plain = inside ? relative : file;
  const name = platform === 'win32' ? plain.replace(/\\/g, '/') : plain;
  if (/["$`\\\r\n]/.test(name)) return undefined;
  const text = inside ? `\${CLAUDE_PROJECT_DIR}/${name}` : name;
  const { command, args } = handler as { command: string; args?: unknown[] };
  let change: { path: string[]; value: string };
  if (old.place === 'command') change = { path: ['command'], value: text };
  else if ('arg' in old.place) change = { path: ['args', String(old.place.arg)], value: text };
  else change = { path: ['command'], value: `${command.slice(0, old.place.start)}"${text}"${command.slice(old.place.end)}` };
  const edited = change.path[0] === 'args' ? { ...(handler as object), args: args!.map((a, n) => (String(n) === change.path[1] ? change.value : a)) } : { ...(handler as object), command: change.value };
  // Read back the same way, so a wrong replacement can't get through.
  const result = hookScript(edited, projectDir, home, platform);
  return result && path.normalize(result.file) === path.normalize(file) ? change : undefined;
}

/** The words of a command that runs one program, without their quotes. */
export function splitCommand(command: string): string[] | undefined {
  return splitWords(command)?.map((w) => w.text);
}

type ShellWord = { text: string; quoted: boolean; start: number; end: number };

/** Splits a simple shell command into words. undefined when it does more than run one program. */
function splitWords(written: string): ShellWord[] | undefined {
  const words: ShellWord[] = [];
  let current: ShellWord | undefined;
  let quote = '';
  const command = written.trimEnd();
  for (let n = command.length - command.trimStart().length; n < command.length; n++) {
    const c = command[n]!;
    if (quote) {
      if (c === quote) quote = '';
      else if (quote === "'" && c === '$') return undefined;
      else if (c === '`') return undefined;
      else current!.text += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      current ??= { text: '', quoted: true, start: n, end: n };
    } else if (/\s/.test(c)) {
      if (c === '\n') return undefined;
      if (current) words.push(current);
      current = undefined;
    } else if (/[|&;<>()`\\#]/.test(c)) return undefined;
    else {
      current ??= { text: '', quoted: false, start: n, end: n };
      current.text += c;
    }
    if (current) current.end = n + 1;
  }
  if (quote) return undefined;
  if (current) words.push(current);
  // "NAME=value program" sets a variable first.
  return /^\w+=/.test(words[0]?.text ?? '') ? undefined : words;
}
