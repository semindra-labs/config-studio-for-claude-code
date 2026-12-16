import { SERVER_GROUP, serverPrefix, TOOLS, type Tool } from './registry/tools';
import type { Position } from './types';

export interface ToolCompletion {
  /** Where the name being typed starts. It ends at the cursor. */
  start: number;
  tools: Tool[];
}

const FIELD = /^(tools|disallowedTools|allowed-tools|disallowed-tools):/;

/** Tool names for the cursor's place in an agent, skill or command. undefined anywhere else. */
export function completeTools(lines: readonly string[], { line, character }: Position, servers: readonly string[]): ToolCompletion | undefined {
  if (!/^---[ \t]*$/.test(lines[0] ?? '') || line < 1) return undefined;
  if (lines.slice(1, line + 1).some((l) => /^---[ \t]*$/.test(l))) return undefined;
  // The field is on this line, or above a list: "tools:" and then "  - Read".
  let top = line;
  while (top > 0 && /^\s*-(\s|$)/.test(lines[top]!)) top--;
  const field = FIELD.exec(lines[top]!);
  if (!field) return undefined;
  const before = lines[line]!.slice(0, character);
  const open = top === line ? (before.length < field[0].length ? undefined : before.slice(field[0].length)) : /^\s*-\s(.*)$/.exec(before)?.[1];
  // Inside "Bash(git *)" a command is being written, not a tool name. After "#" it is a comment.
  if (open === undefined || /\([^)]*$/.test(open) || /(^|\s)#/.test(open)) return undefined;
  const typed = /[\w*-]*$/.exec(open)![0];

  let bottom = top + 1;
  while (bottom < lines.length && /^\s*-(\s|$)/.test(lines[bottom]!)) bottom++;
  const list = [...lines.slice(top, line), before.slice(0, before.length - typed.length), lines[line]!.slice(character).replace(/^[\w*-]+/, ''), ...lines.slice(line + 1, bottom)];
  const used = new Set(list.join('\n').replace(FIELD, '').match(/[\w*-]+/g) ?? []);
  const own = servers.flatMap((server) => {
    const prefix = serverPrefix(server);
    return prefix ? [{ name: `${prefix}__*`, about: `Every tool of the MCP server ${server}`, group: SERVER_GROUP }] : [];
  });
  return { start: character - typed.length, tools: [...TOOLS, ...own].filter((t) => !used.has(t.name)) };
}
