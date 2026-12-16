import * as path from 'node:path';
import { splitCommand } from '../check/hookScript';
import { yamlText } from './frontmatterEdit';

/** New files and entries. The text in them is complete, except for a line that says what to write there. */
export const AGENT_PLACEHOLDER = 'Write the instructions for this agent here: what to do, what to avoid, and what to report back.';
export const SKILL_PLACEHOLDER = 'Write the steps for Claude to follow here.';

/** Also keeps the name usable as a file name on every system. */
export function nameProblem(kind: 'agent' | 'skill', name: string): string | undefined {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return 'Use lowercase letters, digits and single hyphens, such as code-reviewer.';
  if (name.length > 64) return 'Use at most 64 characters.';
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/.test(name)) return 'Windows can\'t use this as a file name.';
  if (kind === 'skill' && (name === 'synced' || name === 'anthropic-skills')) return 'This name is reserved by Claude Code.';
  return undefined;
}

export function newAgent(claudeDir: string, name: string, description: string, tools: readonly string[]): { file: string; text: string } {
  const lines = ['---', `name: ${yamlText(name)}`, `description: ${yamlText(description)}`];
  if (tools.length) lines.push(`tools: ${tools.join(', ')}`);
  return { file: path.join(claudeDir, 'agents', `${name}.md`), text: [...lines, '---', '', AGENT_PLACEHOLDER, ''].join('\n') };
}

export function newSkill(claudeDir: string, name: string, description: string): { file: string; text: string } {
  const lines = ['---', `name: ${yamlText(name)}`, `description: ${yamlText(description)}`, '---', '', SKILL_PLACEHOLDER, ''];
  return { file: path.join(claudeDir, 'skills', name, 'SKILL.md'), text: lines.join('\n') };
}

const RESERVED_SERVERS = new Set(['workspace', 'claude-in-chrome', 'computer-use', 'anthropic-skills']);

export function serverNameProblem(name: string): string | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(name)) return 'Use only letters, digits, hyphens and underscores.';
  if (RESERVED_SERVERS.has(name)) return 'This name is reserved by Claude Code.';
  return name.includes('__') ? 'Two underscores in a row make tool names unclear. Use one.' : undefined;
}

/** A server from what was typed, or why it can't be one. */
export function newServer(type: 'stdio' | 'http' | 'sse', typed: string): { server: Record<string, unknown> } | { problem: string } {
  const text = typed.trim();
  if (type !== 'stdio') {
    // A variable can stand for any part of the address, so then only the start is checked.
    const variable = /^\$\{[A-Za-z_]\w*(:-[^}]*)?\}/.test(text);
    if (/\s/.test(text) || (!variable && !/^https?:\/\/[^/]/.test(text)) || (!text.includes('${') && !URL.canParse(text))) return { problem: 'Enter an address that starts with https:// or http://.' };
    return { server: { type, url: text } };
  }
  const words = splitCommand(text);
  if (!words?.length || !words[0]) return { problem: 'Enter one program and its arguments. Put paths with a backslash or other special characters in quotes.' };
  const [command, ...args] = words;
  return { server: args.length ? { command, args } : { command } };
}

const SCRIPTS: Record<string, string[]> = {
  '.sh': ['#!/usr/bin/env bash', '# Claude Code runs this hook and sends details about the event as JSON on stdin.', '# Exit with 0 to continue. On events that can be blocked, 2 blocks and shows stderr to Claude.', 'input=$(cat)', '', 'exit 0'],
  '.py': ['#!/usr/bin/env python3', '# Claude Code runs this hook and sends details about the event as JSON on stdin.', '# Exit with 0 to continue. On events that can be blocked, 2 blocks and shows stderr to Claude.', 'import json', 'import sys', '', 'event = json.load(sys.stdin)', '', 'sys.exit(0)'],
  '.js': ['#!/usr/bin/env node', '// Claude Code runs this hook and sends details about the event as JSON on stdin.', '// Exit with 0 to continue. On events that can be blocked, 2 blocks and shows stderr to Claude.', 'let input = \'\';', 'process.stdin.on(\'data\', (chunk) => (input += chunk));', 'process.stdin.on(\'end\', () => {', '  const event = JSON.parse(input);', '  process.exit(0);', '});'],
  '.ps1': ['# Claude Code runs this hook and sends details about the event as JSON on stdin.', '# Exit with 0 to continue. On events that can be blocked, 2 blocks and shows stderr to Claude.', '$hookEvent = [Console]::In.ReadToEnd() | ConvertFrom-Json', '', 'exit 0'],
};
SCRIPTS['.mjs'] = SCRIPTS['.cjs'] = SCRIPTS['.js']!;
SCRIPTS['.bash'] = SCRIPTS['.sh']!;

/** A script that does nothing yet. undefined for file types without one. */
export function newScript(file: string): string | undefined {
  const lines = SCRIPTS[path.extname(file).toLowerCase()];
  return lines && `${lines.join('\n')}\n`;
}
