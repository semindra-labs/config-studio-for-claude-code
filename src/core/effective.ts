import * as path from 'node:path';
import { oneLine } from './discover/context';
import type { EffectiveRule, EffectiveSetting, Source } from './merge';
import { isRecognised } from './registry/settings';
import { sessions, type Session } from './session';
import { strictRule } from './settingRules';
import { compare, group, isEditableSettings, location, projectNames, SCOPE_LABELS, SCOPE_NAMES, withIds, type TreeNode } from './tree';
import type { ConfigLayer, ConfigSnapshot, Position, ProjectLayer, Scope, SourceFile } from './types';

const BEHAVIORS = [
  ['deny', 'Deny', 'checked first'],
  ['ask', 'Ask', 'checked second'],
  ['allow', 'Allow', 'checked last'],
] as const;

/** The final value of each setting, where it comes from, and what it overrides. */
export function buildEffective(snapshot: ConfigSnapshot): TreeNode[] {
  const { projects } = snapshot;
  const all = sessions(snapshot);
  if (all.length < 2) return sessionNodes('', all[0]!);
  // Each folder has its own project files, so each has its own result.
  const names = projectNames(projects.map((p) => p.dir));
  return projects.flatMap((project, n) => {
    const children = sessionNodes(`${project.dir}|`, all[n]!);
    return children.length ? [{ ...group(`project/${project.dir}`, names[n]!, 'folder', children), description: '', tooltip: project.dir }] : [];
  });
}

/** What happens to a setting when its value in this file goes. Safe to show, and empty when no other file sets it. */
export function afterRemoval(snapshot: ConfigSnapshot, file: string, at: Position): string {
  const texts = sessions(snapshot).flatMap(({ settings }) =>
    settings.flatMap((setting) => {
      const here = setting.sources.find((s) => s.file === file && s.range.start.line === at.line && s.range.start.character === at.character);
      const others = setting.sources.filter((s) => s.state === 'overridden');
      const [next] = others;
      if (here?.state !== 'used' || setting.items) return [];
      if (!next) return [''];
      // With these, the strongest file doesn't simply win.
      if (strictRule(setting.path.join('.'))) return [`It is also set in ${[...new Set(others.map((s) => SCOPE_NAMES[s.scope]))].join(' and ')} settings.`];
      return [`The value from ${SCOPE_NAMES[next.scope]} settings then counts: ${oneLine(next.text, 60)}`];
    }),
  );
  // With several folders open, a user setting can be replaced by something else in each.
  return new Set(texts).size === 1 ? texts[0]! : '';
}

function sessionNodes(prefix: string, session: Session): TreeNode[] {
  const { shared, project, layers, rules, skipped } = session;
  const settings = [...session.settings, ...globalSettings(shared)].sort((a, b) => compare(a.path.join('.'), b.path.join('.')));
  noteArtifact(settings);

  const nodes: TreeNode[] = skipped.map((file) => skippedNode(prefix, file));
  if (settings.length) nodes.push(group(`${prefix}settings`, 'Settings', 'settings-gear', withIds(`${prefix}settings`, settings, (s) => s.path.join('.'), settingNode)));
  if (rules.length) nodes.push(rulesNode(prefix, rules));
  if (project?.trusted === false && layers.some((l) => l.scope === 'project')) {
    nodes.push({
      id: `${prefix}trust`,
      label: 'This folder isn\'t trusted in Claude Code yet',
      tooltip: 'Until you accept the trust question in Claude Code, some project settings wait: allow rules, extra directories, plugin marketplaces and most environment variables. Deny and ask rules apply right away.',
      icon: 'workspace-untrusted',
    });
  }
  if (nodes.length) nodes.push(notIncluded(prefix, project));
  return nodes;
}

function settingNode(id: string, setting: EffectiveSetting): TreeNode {
  const name = setting.path.join('.');
  const recognised = isRecognised(name) || (setting.path.length > 1 && isRecognised(setting.path[0]!));
  const { sources, text } = setting;
  const used = sources.filter((s) => s.state === 'used');
  const overridden = sources.filter((s) => s.state === 'overridden');
  const from = scopeNames(used.length ? used : sources);
  const description = [
    text === undefined ? 'not applied' : oneLine(text),
    overridden.length && used.length ? `${from}, overrides ${overriddenNames(used, overridden)}` : from,
    recognised ? undefined : 'unrecognised',
  ];
  const notes = [
    setting.note,
    ...used.map((s) => s.note),
    recognised ? undefined : 'Unrecognised: not in the list of settings Claude Code Config Studio knows. Claude Code adds settings often, so this may be fine.',
  ];
  const result: TreeNode = {
    id,
    label: oneLine(name),
    description: description.filter(Boolean).join(' · '),
    icon: text === undefined ? 'circle-slash' : recognised ? 'settings-gear' : 'question',
    tooltip: [`${oneLine(name)}: ${text === undefined ? 'not applied' : oneLine(text)}`, ...sources.map(sourceLine), ...new Set(notes)].filter(Boolean).join('\n'),
  };
  if (setting.items?.length) {
    const items = withIds(`${id}/item`, setting.items, (i) => i.text, (itemId, item) => listNode(itemId, item.text, item.sources, 'setting'));
    const ignored = sources.filter((s) => s.state === 'ignored');
    return { ...result, children: [...items, ...withIds(`${id}/source`, ignored, (s) => s.file, (rowId, s) => sourceNode(rowId, s, 'setting'))] };
  }
  const [only] = sources;
  if (sources.length === 1 && only) return { ...result, ...openSource(only, 'setting') };
  return { ...result, children: withIds(`${id}/source`, sources, (s) => s.file, (rowId, s) => sourceNode(rowId, s, 'setting')) };
}

function openSource(source: Source, kind: 'setting' | 'rule'): Pick<TreeNode, 'open' | 'edit'> {
  return { open: { file: source.file, range: source.range }, ...(isEditableSettings(source.file, source.scope) ? { edit: kind } : {}) };
}

/** One file that sets a value. */
function sourceNode(id: string, source: Source, kind: 'setting' | 'rule'): TreeNode {
  const icons = { used: 'check', overridden: 'circle-outline', ignored: 'circle-slash' };
  return {
    id,
    label: SCOPE_LABELS[source.scope],
    description: [oneLine(source.text), source.state, path.basename(source.file)].join(' · '),
    tooltip: [sourceLine(source), source.note].filter(Boolean).join('\n'),
    icon: icons[source.state],
    ...openSource(source, kind),
  };
}

/** A list entry or a permission rule. With several sources, each can be opened. */
function listNode(id: string, text: string, sources: Source[], kind: 'setting' | 'rule'): TreeNode {
  const used = sources.filter((s) => s.state === 'used');
  const notes = new Set(sources.map((s) => s.note));
  const result: TreeNode = {
    id,
    label: oneLine(text),
    description: [scopeNames(used.length ? used : sources), used.length ? undefined : 'ignored'].filter(Boolean).join(' · '),
    tooltip: [oneLine(text), ...sources.map(sourceLine), ...notes].filter(Boolean).join('\n'),
    ...(used.length ? {} : { icon: 'circle-slash' }),
  };
  const [first] = sources;
  if (sources.length === 1 && first) return { ...result, ...openSource(first, kind) };
  return { ...result, children: withIds(`${id}/source`, sources, (s) => s.file, (rowId, s) => sourceNode(rowId, s, kind)) };
}

function rulesNode(prefix: string, rules: EffectiveRule[]): TreeNode {
  const id = `${prefix}rules`;
  const children = BEHAVIORS.flatMap(([behavior, label, order]) => {
    const own = rules.filter((r) => r.behavior === behavior);
    if (!own.length) return [];
    const rows = withIds(`${id}/${behavior}`, own, (r) => r.text, (rowId, r) => listNode(rowId, r.text, r.sources, 'rule'));
    return [{ ...group(`${id}/${behavior}`, label, undefined, rows), description: `${own.length} · ${order}` }];
  });
  return {
    ...group(id, 'Permission rules', 'shield', children),
    description: String(rules.length),
    tooltip: 'Rules from all files are combined. Claude Code checks deny, then ask, then allow, and the first match decides. Which file a rule is in, and how specific it is, make no difference.',
  };
}

function skippedNode(prefix: string, file: SourceFile): TreeNode {
  const first = file.issues[0];
  const managed = file.scope === 'managed';
  return {
    id: `${prefix}skipped/${file.path}`,
    label: `${path.basename(file.path)} ${managed ? 'stops Claude Code from starting' : 'is skipped'}`,
    description: `${SCOPE_LABELS[file.scope]} · ${first?.message ?? 'It could not be read.'}`,
    tooltip: [managed ? 'A managed file with errors stops Claude Code from starting.' : 'Claude Code skips the whole file, so nothing in it counts below.', first?.message, file.path].filter(Boolean).join('\n'),
    icon: 'error',
    ...(first ? { open: { file: file.path, range: first.range } } : {}),
  };
}

function notIncluded(prefix: string, project?: ProjectLayer): TreeNode {
  const notes = [
    'Command line options, and environment variables set outside these files',
    'Managed settings from the registry, macOS policy or a server',
    'Hooks, MCP servers, agents and skills. See Overview',
    'Defaults of settings that no file sets',
    'Some values of the wrong type. Claude Code can skip a whole file that has one',
  ];
  if (!project) notes.unshift('Project and local settings, because no folder is open');
  const children = notes.map((label, n) => ({ id: `${prefix}notIncluded/${n}`, label }));
  return { ...group(`${prefix}notIncluded`, 'Not included', 'info', children), description: '' };
}

/** The few settings that live in ~/.claude.json. Nothing can override them. */
function globalSettings(shared: ConfigLayer): EffectiveSetting[] {
  const files = new Set(shared.files.filter((f) => f.kind === 'globalConfig' && f.state === 'ok').map((f) => f.path));
  return shared.items.flatMap((item) => {
    if (item.kind !== 'setting' || !files.has(item.origin.file) || !item.raw) return [];
    const text = item.detail ?? '';
    return [{ path: [item.name], text, sources: [{ ...item.origin, text, state: 'used' as const }], raw: item.raw }];
  });
}

/** Two keys switch the same tool, and either can turn it off. */
function noteArtifact(settings: EffectiveSetting[]): void {
  const off = settings.find((s) => s.path.join('.') === 'disableArtifact' && s.text === 'true');
  const on = settings.find((s) => s.path.join('.') === 'enableArtifact' && s.text === 'true');
  if (off && on) on.note = 'The tool is still off, because disableArtifact is true.';
}

function scopeNames(sources: Source[]): string {
  return [...new Set(sources.map((s) => s.scope))].map((s: Scope) => SCOPE_LABELS[s]).join(', ');
}

/** Managed settings can come from several files, so one can override another. */
function overriddenNames(used: Source[], overridden: Source[]): string {
  const own = used.map((s) => s.scope);
  const names = overridden.map((s) => (own.includes(s.scope) ? `another ${SCOPE_LABELS[s.scope]} file` : SCOPE_LABELS[s.scope]));
  return [...new Set(names)].join(', ');
}

function sourceLine(source: Source): string {
  return `${SCOPE_LABELS[source.scope]}, ${source.state}: ${location(source.file, source.range)}${source.reason ? `. ${source.reason}` : ''}`;
}
