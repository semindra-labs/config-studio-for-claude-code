import * as path from 'node:path';
import { oneLine } from './discover/context';
import { KIND_LABELS } from './scan';
import { compare, group, location, projectNames, SCOPE_LABELS, SCOPE_ORDER, withIds, type TreeNode } from './tree';
import type { ConfigItem, ConfigLayer, ConfigSnapshot, ItemKind, Scope, SourceFile } from './types';

const ICONS: Record<ItemKind, string> = {
  setting: 'settings-gear',
  permission: 'shield',
  hook: 'zap',
  mcpServer: 'plug',
  agent: 'hubot',
  skill: 'mortar-board',
  command: 'terminal',
  memory: 'book',
  plugin: 'extensions',
};

const BEHAVIORS = [
  ['deny', 'Deny'],
  ['ask', 'Ask'],
  ['allow', 'Allow'],
] as const;

/** Something found once, with every open project it applies to. */
interface Found<T> {
  value: T;
  projects: string[];
  /** The start folder it was found from. */
  dir?: string;
}

/** Groups everything by type. Says what exists and where, not which one wins. */
export function buildOverview(snapshot: ConfigSnapshot): TreeNode[] {
  const items = collect(snapshot, (l) => l.items, (i) => [i.kind, i.origin.file, JSON.stringify(i.origin.range), i.name, i.onDemand]);
  const groups: TreeNode[] = [];
  for (const kind of Object.keys(KIND_LABELS) as ItemKind[]) {
    const ofKind = items.filter((f) => f.value.kind === kind);
    if (ofKind.length) groups.push(kindGroup(kind, ofKind));
  }
  const bad = collect(snapshot, (l) => l.files, (f) => [f.path]).filter((f) => f.value.state !== 'ok' || f.value.issues.length);
  if (bad.length) groups.push(group('files', 'Files with problems', 'warning', withIds('files', bad, (f) => f.value.path, fileNode)));
  // With nothing found, the view shows its welcome text instead.
  if (groups.length) groups.push(notIncluded(snapshot));
  return groups;
}

function kindGroup(kind: ItemKind, items: Found<ConfigItem>[]): TreeNode {
  const nodes = (id: string, list: Found<ConfigItem>[]) =>
    withIds(id, list, ({ value: i }) => [i.origin.scope, i.origin.file, i.onDemand ?? '', i.name].join('|'), itemNode);
  const label = KIND_LABELS[kind];
  if (kind === 'permission') {
    const sorted = [...items].sort(byScope);
    const children = BEHAVIORS.flatMap(([behavior, title]) => {
      const rules = sorted.filter((f) => f.value.behavior === behavior);
      return rules.length ? [group(`permission/${behavior}`, title, undefined, nodes(`permission/${behavior}`, rules))] : [];
    });
    return { ...group(kind, label, ICONS[kind], children), description: String(items.length) };
  }
  if (kind === 'hook') {
    const events = [...new Set(items.map((f) => f.value.event ?? ''))].sort();
    const children = events.map((event) => {
      const id = `hook/${event}`;
      return group(id, oneLine(event), undefined, nodes(id, items.filter((f) => (f.value.event ?? '') === event)));
    });
    return { ...group(kind, label, ICONS[kind], children), description: String(items.length) };
  }
  // Instruction files stay in the order Claude Code loads them. The rest put equal names together.
  const sorted = kind === 'memory' ? items : [...items].sort((a, b) => compare(a.value.name, b.value.name) || byScope(a, b));
  const result = group(kind, label, ICONS[kind], nodes(kind, sorted));
  if (kind === 'plugin') result.tooltip = 'Plugins named in settings files. What a plugin contains is not listed.';
  return result;
}

function itemNode(id: string, found: Found<ConfigItem>): TreeNode {
  const { value: item, projects, dir } = found;
  const ignored = item.status === 'ignored';
  const unrecognised = item.recognised === false;
  let scope = scopeText(item.origin.scope, projects);
  if (item.onDemand) scope += `, in ${item.onDemand}/`;

  let detail = item.detail;
  if (item.kind === 'memory' && !detail && !item.onDemand && dir) {
    // Tells apart the CLAUDE.md files of the start folder and its parents.
    const relative = path.relative(dir, item.origin.file).split(path.sep).join('/');
    if (relative !== item.name && relative !== `.claude/${item.name}`) detail = relative;
  }

  const notes = [
    item.names && item.names.length > 1 ? `Runs as ${item.names.map((n) => `/${n}`).join(' or ')}` : undefined,
    item.onDemand ? `Loads once Claude works on files in ${item.onDemand}/.` : undefined,
    ignored ? `Not loaded: ${item.reason ?? ''}` : undefined,
    unrecognised ? 'Unrecognised: not in the list of settings Config Studio knows. Claude Code adds settings often, so this may be fine.' : undefined,
  ];
  return {
    id,
    label: oneLine(rowName(item)),
    description: [scope, ignored ? 'not loaded' : undefined, unrecognised ? 'unrecognised' : undefined, detail].filter(Boolean).join(' · '),
    tooltip: [oneLine(item.name), item.detail, ...notes, `${scope}: ${location(item.origin.file, item.origin.range)}`].filter(Boolean).join('\n'),
    icon: ignored ? 'circle-slash' : unrecognised ? 'question' : ICONS[item.kind],
    open: { file: item.origin.file, range: item.origin.range },
  };
}

/** Hooks already sit under their event, so only the matcher is left to show. */
function rowName(item: ConfigItem): string {
  if (item.kind !== 'hook' || !item.event) return item.name;
  return item.name === item.event ? 'Always' : item.name.slice(item.event.length + 2, -1);
}

function fileNode(id: string, { value: file, projects }: Found<SourceFile>): TreeNode {
  const first = file.issues[0];
  const range = first?.range ?? { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
  const scope = scopeText(file.scope, projects);
  return {
    id,
    label: path.basename(file.path),
    description: [scope, first?.message].filter(Boolean).join(' · '),
    tooltip: [...file.issues.map((i) => `Line ${i.range.start.line + 1}: ${i.message}`), `${scope}: ${file.path}`].join('\n'),
    icon: file.state === 'ok' ? 'warning' : 'error',
    open: { file: file.path, range },
  };
}

function notIncluded(snapshot: ConfigSnapshot): TreeNode {
  const notes = ['The contents of plugins', 'Managed settings from the registry, macOS policy or a server', 'Command line options of a running session'];
  if (snapshot.projects.some((p) => p.nestedLimited)) notes.push('Some CLAUDE.md files and skills in subfolders, because there are too many');
  return { ...group('notIncluded', 'Not included', 'info', notes.map((label, n) => ({ id: `notIncluded/${n}`, label }))), description: '' };
}

function scopeText(scope: Scope, projects: string[]): string {
  return projects.length ? `${SCOPE_LABELS[scope]} (${projects.join(', ')})` : SCOPE_LABELS[scope];
}

/** Lists everything once. Two open folders of one repository share the files of their parents. */
function collect<T>(snapshot: ConfigSnapshot, pick: (layer: ConfigLayer) => T[], key: (value: T) => unknown[]): Found<T>[] {
  const result: Found<T>[] = pick(snapshot.shared).map((value) => ({ value, projects: [] }));
  const names = projectNames(snapshot.projects.map((p) => p.dir));
  const byKey = new Map<string, Found<T>>();
  snapshot.projects.forEach((project, n) => {
    for (const value of pick(project)) {
      const id = JSON.stringify(key(value));
      let found = byKey.get(id);
      if (!found) {
        found = { value, projects: [], dir: project.dir };
        byKey.set(id, found);
        result.push(found);
      }
      // With one folder open, naming it on every row is noise.
      const name = names[n]!;
      if (names.length > 1 && !found.projects.includes(name)) found.projects.push(name);
    }
  });
  return result;
}

function byScope(a: Found<ConfigItem>, b: Found<ConfigItem>): number {
  return SCOPE_ORDER.indexOf(a.value.origin.scope) - SCOPE_ORDER.indexOf(b.value.origin.scope);
}
