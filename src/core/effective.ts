import * as path from 'node:path';
import { oneLine } from './discover/context';
import { mergeRules, mergeSettings, type EffectiveRule, type EffectiveSetting, type SettingsLayer, type Source } from './merge';
import { isRecognised } from './registry/settings';
import { compare, group, location, projectNames, SCOPE_LABELS, SCOPE_ORDER, withIds, type TreeNode } from './tree';
import type { ConfigLayer, ConfigSnapshot, ProjectLayer, Scope, SourceFile } from './types';

const BEHAVIORS = [
  ['deny', 'Deny', 'checked first'],
  ['ask', 'Ask', 'checked second'],
  ['allow', 'Allow', 'checked last'],
] as const;

/** The final value of each setting, where it comes from, and what it overrides. */
export function buildEffective(snapshot: ConfigSnapshot): TreeNode[] {
  const { shared, projects } = snapshot;
  if (projects.length < 2) return sessionNodes('', shared, projects[0]);
  // Each folder has its own project files, so each has its own result.
  const names = projectNames(projects.map((p) => p.dir));
  return projects.flatMap((project, n) => {
    const children = sessionNodes(`${project.dir}|`, shared, project);
    return children.length ? [{ ...group(`project/${project.dir}`, names[n]!, 'folder', children), description: '', tooltip: project.dir }] : [];
  });
}

/** Settings files that load, strongest first. */
export function settingsLayers(shared: ConfigLayer, project?: ProjectLayer): SettingsLayer[] {
  const usable = [...shared.files, ...(project?.files ?? [])].filter((f) => f.kind === 'settings' && f.state === 'ok' && f.content);
  return SCOPE_ORDER.flatMap((scope) => {
    const files = usable.filter((f) => f.scope === scope);
    // Managed files are listed in load order, where a later one wins. Local files are listed strongest first.
    return (scope === 'managed' ? files.reverse() : files).map((f) => ({ scope, file: f.path, doc: f.content!.reveal() }));
  });
}

function sessionNodes(prefix: string, shared: ConfigLayer, project?: ProjectLayer): TreeNode[] {
  const layers = settingsLayers(shared, project);
  const settings = [...mergeSettings(layers, project?.trusted), ...globalSettings(shared)].sort((a, b) => compare(a.path.join('.'), b.path.join('.')));
  noteArtifact(settings);
  const rules = mergeRules(layers, project?.trusted);
  const skipped = [...shared.files, ...(project?.files ?? [])].filter((f) => f.kind === 'settings' && f.state !== 'ok');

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
    recognised ? undefined : 'Unrecognised: not in the list of settings Config Studio knows. Claude Code adds settings often, so this may be fine.',
  ];
  const result: TreeNode = {
    id,
    label: oneLine(name),
    description: description.filter(Boolean).join(' · '),
    icon: text === undefined ? 'circle-slash' : recognised ? 'settings-gear' : 'question',
    tooltip: [`${oneLine(name)}: ${text === undefined ? 'not applied' : oneLine(text)}`, ...sources.map(sourceLine), ...new Set(notes)].filter(Boolean).join('\n'),
  };
  if (setting.items?.length) {
    const items = withIds(`${id}/item`, setting.items, (i) => i.text, (itemId, item) => listNode(itemId, item.text, item.sources));
    const ignored = sources.filter((s) => s.state === 'ignored');
    return { ...result, children: [...items, ...withIds(`${id}/source`, ignored, (s) => s.file, sourceNode)] };
  }
  const [only] = sources;
  if (sources.length === 1 && only) return { ...result, open: { file: only.file, range: only.range } };
  return { ...result, children: withIds(`${id}/source`, sources, (s) => s.file, sourceNode) };
}

/** One file that sets a value. */
function sourceNode(id: string, source: Source): TreeNode {
  const icons = { used: 'check', overridden: 'circle-outline', ignored: 'circle-slash' };
  return {
    id,
    label: SCOPE_LABELS[source.scope],
    description: [oneLine(source.text), source.state, path.basename(source.file)].join(' · '),
    tooltip: [sourceLine(source), source.note].filter(Boolean).join('\n'),
    icon: icons[source.state],
    open: { file: source.file, range: source.range },
  };
}

/** A list entry or a permission rule. With several sources, each can be opened. */
function listNode(id: string, text: string, sources: Source[]): TreeNode {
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
  if (sources.length === 1 && first) return { ...result, open: { file: first.file, range: first.range } };
  return { ...result, children: withIds(`${id}/source`, sources, (s) => s.file, sourceNode) };
}

function rulesNode(prefix: string, rules: EffectiveRule[]): TreeNode {
  const id = `${prefix}rules`;
  const children = BEHAVIORS.flatMap(([behavior, label, order]) => {
    const own = rules.filter((r) => r.behavior === behavior);
    if (!own.length) return [];
    const rows = withIds(`${id}/${behavior}`, own, (r) => r.text, (rowId, r) => listNode(rowId, r.text, r.sources));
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
    'Values of the wrong type. Claude Code skips a whole file that has one',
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
