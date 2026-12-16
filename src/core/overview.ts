import * as path from 'node:path';
import { oneLine } from './discover/context';
import { needsAttention, problemLine } from './check/problems';
import { formFiles } from './edit/form';
import { plural } from './ladder';
import { compare, group, location, projectNames, SCOPE_LABELS, SCOPE_ORDER, withIds, type TreeNode } from './tree';
import type { ConfigItem, ConfigLayer, ConfigSnapshot, FileKind, ItemKind, Position, Problem, Scope, SourceFile } from './types';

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

export type Section = 'agents' | 'skills' | 'commands' | 'hooks' | 'mcp' | 'permissions' | 'files' | 'memory' | 'plugins';

/** In the order they are listed. */
const SECTIONS: Record<Section, { label: string; kind: ItemKind; files: FileKind[] }> = {
  files: { label: 'Settings files', kind: 'setting', files: ['settings', 'globalConfig'] },
  permissions: { label: 'Permission rules', kind: 'permission', files: [] },
  hooks: { label: 'Hooks', kind: 'hook', files: [] },
  mcp: { label: 'MCP servers', kind: 'mcpServer', files: ['mcp'] },
  agents: { label: 'Agents', kind: 'agent', files: ['agent'] },
  skills: { label: 'Skills', kind: 'skill', files: ['skill'] },
  commands: { label: 'Commands', kind: 'command', files: ['command'] },
  memory: { label: 'CLAUDE.md and rules', kind: 'memory', files: ['memory'] },
  plugins: { label: 'Plugins', kind: 'plugin', files: [] },
};

/**
 * One group for each type. They are rows of one tree because VS Code doesn't show icons on the headers of
 * separate sidebar sections.
 */
export function buildOverview(snapshot: ConfigSnapshot, problems: readonly Problem[], pathsLookedUp = true): TreeNode[] {
  const groups = (Object.keys(SECTIONS) as Section[]).flatMap((section) => {
    const rows = buildSection(section, snapshot, problems);
    if (!rows.length) return [];
    const { label, kind } = SECTIONS[section];
    const node = marked({ ...group(`section/${section}`, label, ICONS[kind], rows), description: String(countItems(section, snapshot)) });
    if (section === 'permissions' || section === 'hooks' || section === 'mcp' || section === 'agents' || section === 'skills') node.add = section;
    return [kind === 'plugin' ? { ...node, tooltip: 'Plugins named in settings files. What a plugin contains is not listed.' } : node];
  });
  // With nothing found, the view shows its welcome text instead.
  if (groups.length) groups.push(notShown(snapshot, pathsLookedUp));
  return [...attention(snapshot, problems), ...groups];
}

/** Every problem to fix, above everything else. */
function attention(snapshot: ConfigSnapshot, problems: readonly Problem[]): TreeNode[] {
  const list = needsAttention(problems);
  if (!list.length) return [];
  const files = new Map(collect(snapshot, (l) => l.files, (f) => [f.path]).map((f) => [f.value.path, f]));
  const items = allLayers(snapshot).flatMap((l) => l.items);
  const rows = withIds('attention', list, (p) => [p.file, p.range.start.line, p.range.start.character, p.code].join('|'), (id, p): TreeNode => {
    const found = files.get(p.file);
    const place = found ? [fileName(found.value), ...found.projects].join(' · ') : path.basename(p.file);
    return {
      id,
      label: problemTitle(p, items),
      description: `${place}, line ${p.range.start.line + 1}`,
      tooltip: `${problemLine(p)}\n${location(p.file, p.range)}`,
      icon: p.severity,
      open: { file: p.file, range: p.range },
    };
  });
  return [{ ...group('attention', 'Needs attention', list[0]!.severity, rows), expanded: true }];
}

/** The first sentence, with a name when it only says "this rule". The rest is in the tooltip. */
function problemTitle(p: Problem, items: ConfigItem[]): string {
  const text = oneLine((/^(.+?)[.]\s+(?=["A-Z])/.exec(p.message)?.[1] ?? p.message).replace(/\.$/, ''));
  if (!/^(This|It|Its|Claude Code) /.test(text)) return text;
  const own = items.filter((i) => i.origin.file === p.file);
  const item =
    own.find((i) => i.origin.range.start.line === p.range.start.line && i.origin.range.start.character === p.range.start.character) ??
    own.find((i) => i.kind === 'agent' || i.kind === 'skill' || i.kind === 'command');
  return item ? `${oneLine(item.name, 40)}: ${text.replace(/^(This|It|Its) /, (word) => word.toLowerCase())}` : text;
}

/** Files that share a name get one that tells them apart. */
function fileName(file: SourceFile): string {
  if (file.kind === 'settings') return `${SCOPE_LABELS[file.scope]} settings`;
  const name = path.basename(file.path);
  return file.kind === 'skill' ? `${path.basename(path.dirname(file.path))}/${name}` : name;
}

/** The rows of one type. Says what exists and where, and marks what is wrong. */
export function buildSection(section: Section, snapshot: ConfigSnapshot, problems: readonly Problem[]): TreeNode[] {
  const { kind, files: fileKinds } = SECTIONS[section];
  const all = collect(snapshot, (l) => l.items, (i) => [i.kind, i.origin.file, JSON.stringify(i.origin.range), i.name, i.onDemand]);
  const items = all.filter((f) => f.value.kind === kind);
  const files = collect(snapshot, (l) => l.files, (f) => [f.path]).filter((f) => fileKinds.includes(f.value.kind));
  const context = contextOf(snapshot, problems);

  const rows = section === 'files' ? fileRows(files, items, context) : kindRows(kind, items, context);
  if (section !== 'files') {
    // A file that gives no rows would otherwise go unnoticed.
    const listed = new Set(items.map((f) => f.value.origin.file));
    const hidden = files.filter(({ value: f }) => f.state !== 'ok' && (f.kind === 'mcp' || !listed.has(f.path)));
    rows.push(...withIds(`${section}/file`, hidden, (f) => f.value.path, (id, f) => fileNode(id, f, context)));
  }
  if (rows.length && (section === 'memory' || section === 'skills') && snapshot.projects.some((p) => p.nestedLimited)) {
    rows.push({ id: `${section}/limited`, label: 'Some subfolders are not listed', description: 'too many files', icon: 'info' });
  }
  return rows;
}

/** How many things a section lists, without its headings. */
export function countItems(section: Section, snapshot: ConfigSnapshot): number {
  if (section === 'files') return new Set(allLayers(snapshot).flatMap((l) => l.files.filter((f) => SECTIONS.files.files.includes(f.kind)).map((f) => f.path))).size;
  return collect(snapshot, (l) => l.items.filter((i) => i.kind === SECTIONS[section].kind), (i) => [i.origin.file, JSON.stringify(i.origin.range), i.name, i.onDemand]).length;
}

interface Context {
  byFile: Map<string, Problem[]>;
  forms: ReadonlyMap<string, unknown>;
}

function contextOf(snapshot: ConfigSnapshot, problems: readonly Problem[]): Context {
  return { byFile: groupByFile(problems), forms: formFiles(snapshot) };
}

function kindRows(kind: ItemKind, items: Found<ConfigItem>[], context: Context): TreeNode[] {
  const nodes = (id: string, list: Found<ConfigItem>[]) => withIds(id, list, itemKey, (rowId, f) => itemNode(rowId, f, context));
  if (kind === 'permission') {
    const sorted = [...items].sort(byScope);
    return BEHAVIORS.flatMap(([behavior, title]) => {
      const rules = sorted.filter((f) => f.value.behavior === behavior);
      if (!rules.length) return [];
      const id = `permission/${behavior}`;
      return [marked({ ...group(id, title, undefined, nodes(id, rules)), description: plural(rules.length, 'rule') })];
    });
  }
  // Instruction files stay in the order Claude Code loads them. The rest put equal names together.
  return nodes(kind, kind === 'memory' ? items : [...items].sort((a, b) => compare(rowName(a.value), rowName(b.value)) || byScope(a, b)));
}

function fileRows(files: Found<SourceFile>[], items: Found<ConfigItem>[], context: Context): TreeNode[] {
  const sorted = [...files].sort((a, b) => SCOPE_ORDER.indexOf(a.value.scope) - SCOPE_ORDER.indexOf(b.value.scope));
  return withIds('files', sorted, (f) => f.value.path, (id, file) => {
    const own = items.filter((i) => i.value.origin.file === file.value.path);
    const children = withIds(id, own, itemKey, (rowId, f) => itemNode(rowId, f, context, false));
    const row = fileNode(id, file, context);
    return children.length ? { ...row, children } : row;
  });
}

function itemKey({ value: i }: Found<ConfigItem>): string {
  return [i.origin.scope, i.origin.file, i.onDemand ?? '', i.name].join('|');
}

/** A heading shows the worst problem below it. */
function marked(node: TreeNode): TreeNode {
  const below = (node.children ?? []).map((c) => c.problem);
  const problem = below.includes('error') ? 'error' : below.includes('warning') ? 'warning' : undefined;
  return problem ? { ...node, problem } : node;
}

function groupByFile(problems: readonly Problem[]): Map<string, Problem[]> {
  const result = new Map<string, Problem[]>();
  for (const p of problems) result.set(p.file, [...(result.get(p.file) ?? []), p]);
  return result;
}

/** The problems of one item. Agents, skills and the like have a file of their own. */
function problemsOf(item: ConfigItem, { byFile }: Context): Problem[] {
  const all = byFile.get(item.origin.file) ?? [];
  if (['agent', 'skill', 'command', 'memory'].includes(item.kind)) return all;
  const { start, end } = item.span ?? item.origin.range;
  return all.filter((p) => !before(p.range.start, start) && before(p.range.start, end));
}

function before(a: Position, b: Position): boolean {
  return a.line < b.line || (a.line === b.line && a.character < b.character);
}

function mark(problems: Problem[]): Pick<TreeNode, 'problem'> {
  const worst = problems.some((p) => p.severity === 'error') ? 'error' : problems.some((p) => p.severity === 'warning') ? 'warning' : undefined;
  return worst ? { problem: worst } : {};
}

function allLayers(snapshot: ConfigSnapshot): ConfigLayer[] {
  return [snapshot.shared, ...snapshot.projects];
}

function itemNode(id: string, found: Found<ConfigItem>, context: Context, showScope = true): TreeNode {
  const { value: item, projects, dir } = found;
  const problems = problemsOf(item, context);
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
    ignored && !item.issue ? `Not loaded: ${item.reason ?? ''}` : undefined,
    unrecognised && item.kind === 'setting' ? 'Unrecognised: not in the list of settings Config Studio for Claude Code knows. Claude Code adds settings often, so this may be fine.' : undefined,
    ...problems.map(problemLine),
  ];
  return {
    id,
    label: oneLine(rowName(item)),
    description: [item.kind === 'hook' ? matcherText(item) : undefined, showScope ? scope : undefined, ignored ? 'not loaded' : undefined, unrecognised ? 'unrecognised' : undefined, detail].filter(Boolean).join(' · '),
    tooltip: [oneLine(item.name), item.detail, ...notes, `${scope}: ${location(item.origin.file, item.origin.range)}`].filter(Boolean).join('\n'),
    icon: ignored ? 'circle-slash' : unrecognised ? 'question' : ICONS[item.kind],
    open: { file: item.origin.file, range: item.origin.range },
    ...editable(item),
    ...(item.kind === 'agent' && context.forms.has(item.origin.file) ? { form: true as const } : {}),
    ...mark(problems),
  };
}

function editable(item: ConfigItem): Pick<TreeNode, 'edit'> {
  const kinds: Partial<Record<ItemKind, TreeNode['edit']>> = { permission: 'rule', setting: 'setting', hook: 'hook', mcpServer: 'server' };
  const edit = kinds[item.kind];
  const brokenFile = item.status === 'ignored' && !item.issue;
  const ours = (edit === 'server' ? /^\.mcp\.json$/ : /^settings(\.local)?\.json$/).test(path.basename(item.origin.file));
  return edit && ours && !brokenFile && item.origin.scope !== 'managed' ? { edit } : {};
}

/** A hook shows its event as the name, and its matcher after it. */
function rowName(item: ConfigItem): string {
  return item.event ?? item.name;
}

function matcherText(item: ConfigItem): string | undefined {
  return item.event && item.name !== item.event ? oneLine(item.name.slice(item.event.length + 2, -1)) : undefined;
}

function fileNode(id: string, { value: file, projects }: Found<SourceFile>, context: Context): TreeNode {
  const problems = context.byFile.get(file.path) ?? [];
  const first = problems.find((p) => p.severity === 'error') ?? problems[0];
  const range = first?.range ?? { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
  const scope = scopeText(file.scope, projects);
  // The scope leads for settings files, because most of them are called settings.json.
  const named = file.kind === 'settings' ? [path.basename(file.path), ...(projects.length ? [projects.join(', ')] : [])] : [scope];
  return {
    id,
    label: file.kind === 'settings' ? fileName(file) : path.basename(file.path),
    description: [...named, file.state !== 'ok' && (file.kind === 'settings' && file.scope !== 'managed' ? 'skipped' : 'has errors')].filter(Boolean).join(' · '),
    tooltip: [`${scope}: ${file.path}`, ...problems.map((p) => `Line ${p.range.start.line + 1}. ${problemLine(p)}`)].join('\n'),
    icon: file.scope === 'managed' ? 'lock' : 'json',
    open: { file: file.path, range },
    ...(context.forms.has(file.path) ? { form: true as const } : {}),
    ...mark(problems),
  };
}

/** The limits of both views, said once. */
function notShown(snapshot: ConfigSnapshot, pathsLookedUp: boolean): TreeNode {
  const notes = [
    'The contents of plugins',
    'Managed settings from the registry, macOS policy or a server',
    'Command line options, and environment variables set outside these files',
    'Defaults of settings that no file sets',
  ];
  if (!snapshot.projects.length) notes.unshift('Project and Local files, because no folder is open');
  if (!pathsLookedUp) notes.unshift('Missing hook scripts, until you trust this folder in VS Code');
  return { ...group('notShown', 'What these views can\'t see', 'info', notes.map((label, n) => ({ id: `notShown/${n}`, label }))), description: '' };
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
