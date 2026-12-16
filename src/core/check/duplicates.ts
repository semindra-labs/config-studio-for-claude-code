import * as path from 'node:path';
import type { Session } from '../session';
import { SCOPE_LABELS } from '../tree';
import type { ConfigItem, ItemKind, Problem, Scope } from '../types';

/** Strongest first. Skills and commands go the other way round from agents: personal beats project. */
const ORDER: Partial<Record<ItemKind, { noun: string; scopes: Scope[] }>> = {
  agent: { noun: 'agent', scopes: ['managed', 'project', 'user'] },
  skill: { noun: 'skill', scopes: ['managed', 'user', 'project'] },
  command: { noun: 'command', scopes: ['managed', 'user', 'project'] },
  mcpServer: { noun: 'MCP server', scopes: ['managed', 'local', 'project', 'user'] },
};

/** Names used more than once, and which one Claude Code loads. */
export function findDuplicates({ shared, project }: Session): Problem[] {
  // Project items are listed closest folder first. A skill in a subfolder loads next to the others instead of replacing one.
  const items = [...(project?.items ?? []), ...shared.items].filter((i) => i.status !== 'ignored' && !i.onDemand);
  const result: Problem[] = [];
  for (const [kind, { noun, scopes }] of Object.entries(ORDER)) {
    const byName = new Map<string, ConfigItem[]>();
    for (const item of items.filter((i) => i.kind === kind)) {
      const name = item.names?.[0] ?? item.name;
      byName.set(name, [...(byName.get(name) ?? []), item]);
    }
    for (const [name, same] of byName) {
      if (same.length < 2) continue;
      const strongest = scopes.find((s) => same.some((i) => i.origin.scope === s))!;
      const top = same.filter((i) => i.origin.scope === strongest);
      const winner = top[0]!;
      const folder = baseFolder(winner);
      const tied = top.filter((i) => kind !== 'agent' || baseFolder(i) === folder);
      const unclear = tied.length > 1;
      for (const item of same) {
        if (unclear && tied.includes(item)) {
          const other = tied.find((i) => i !== item)!;
          result.push(problem(item, `${tied.length} ${noun}s here are called "${name}". Claude Code loads only one, and which one isn't documented.`, other, `The other ${noun}`));
        } else if (item !== winner) {
          const likely = kind === 'command' ? 'probably ' : '';
          result.push(problem(item, `This ${noun} isn't ${likely ? 'likely to be ' : ''}used here. "${name}" in ${place(winner, item)} wins.`, winner, `The ${noun} that ${likely}wins`));
        } else {
          const other = same.find((i) => i !== item && !tied.includes(i))!;
          result.push({ ...problem(item, `This ${noun} replaces "${name}" in ${place(other, item)}.`, other, `The ${noun} it replaces`), severity: 'info' });
        }
      }
    }
  }
  return [...result, ...nameClashes(items)];
}

/** A skill or command that can't be started by one of its names. */
function nameClashes(items: ConfigItem[]): Problem[] {
  const skills = items.filter((i) => i.kind === 'skill');
  return items.flatMap((item) => {
    if (item.kind === 'command') {
      const skill = skills.find((s) => s.names?.[0] === item.name);
      return skill ? [problem(item, `This command isn't used. The skill "${item.name}" has the same name and wins.`, skill, 'The skill that wins')] : [];
    }
    const alias = item.kind === 'skill' ? item.names?.[1] : undefined;
    const other = alias && skills.find((s) => s !== item && s.names?.[0] !== item.names?.[0] && s.names?.includes(alias));
    return other ? [problem(item, `Another skill also runs as "${alias}". Which one starts isn't documented.`, other, 'The other skill')] : [];
  });
}

function problem(item: ConfigItem, message: string, other: ConfigItem, label: string): Problem {
  const { file, range } = item.origin;
  return { file, range, severity: 'warning', code: 'duplicate-name', message, related: { file: other.origin.file, range: other.origin.range, message: label } };
}

/** The folder that holds `.claude`. Files below one agents folder have no order between them. */
function baseFolder(item: ConfigItem): string {
  const { scope, file } = item.origin;
  return scope === 'project' ? file.slice(0, file.lastIndexOf(`${path.sep}.claude${path.sep}`)) : scope;
}

function place(item: ConfigItem, from: ConfigItem): string {
  return item.origin.scope === from.origin.scope ? `another ${SCOPE_LABELS[item.origin.scope]} folder` : SCOPE_LABELS[item.origin.scope];
}
