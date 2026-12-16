import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { findProblems } from '../../src/core/check/problems';
import { buildOverview, buildSection, countItems, type Section } from '../../src/core/overview';
import { scan } from '../../src/core/scan';
import type { TreeNode } from '../../src/core/tree';
import type { ConfigSnapshot, Problem } from '../../src/core/types';
import { find, fixtureDir, GuardedFs, names, ofKind, tempDir, testRoots, writeFiles } from '../helpers';

function flatten(nodes: TreeNode[]): TreeNode[] {
  return nodes.flatMap((n) => [n, ...flatten(n.children ?? [])]);
}

const SECTIONS: Section[] = ['agents', 'skills', 'commands', 'hooks', 'mcp', 'permissions', 'files', 'memory', 'plugins'];

function section(name: Section, snapshot: ConfigSnapshot, problems: Problem[] = []): TreeNode {
  return { id: name, label: name, children: buildSection(name, snapshot, problems) };
}

function everything(snapshot: ConfigSnapshot, problems: Problem[] = []): TreeNode[] {
  return SECTIONS.flatMap((s) => buildSection(s, snapshot, problems));
}

function child(nodes: TreeNode[] | undefined, label: string): TreeNode {
  const node = nodes?.find((n) => n.label === label);
  if (!node) throw new Error(`No "${label}" in: ${nodes?.map((n) => n.label).join(', ')}`);
  return node;
}

function rows(node: TreeNode): string[] {
  return (node.children ?? []).map((n) => `${n.label} | ${n.description}`);
}

/** Finds files below a folder the way the extension's search does. */
async function everyFile(dir: string): Promise<{ files: string[]; limited: boolean }> {
  const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true });
  return { files: files.filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name)), limited: false };
}

describe('overview of the fixtures', () => {
  let fixtures: { dir: string; remove: () => void };
  let shop: ConfigSnapshot;
  let both: ConfigSnapshot;

  before(async () => {
    fixtures = fixtureDir();
    const work = (name: string) => path.join(fixtures.dir, 'work', name);
    const roots = testRoots(fixtures.dir);
    shop = await scan(new GuardedFs(fixtures.dir), roots, [work('shop')], everyFile);
    both = await scan(new GuardedFs(fixtures.dir), roots, [work('shop'), work('broken')], everyFile);
  });
  after(() => fixtures.remove());

  test('one group for each type, each with an icon', () => {
    const groups = buildOverview(both, [{ file: both.shared.files[0]!.path, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, severity: 'warning', code: 'x', message: 'x' }]);
    assert.deepEqual(
      groups.map((n) => `${n.label} ${n.icon}`),
      ['Needs attention warning', 'Settings files settings-gear', 'Permission rules shield', 'Hooks zap', 'MCP servers plug', 'Agents hubot', 'Skills mortar-board', 'Commands terminal', 'CLAUDE.md and rules book', 'Plugins extensions', 'What these views can\'t see info'],
    );
    const ids = flatten(groups).map((n) => n.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  test('each section counts what it lists', () => {
    for (const name of SECTIONS) assert.ok(section(name, shop).children!.length, name);
    assert.equal(countItems('agents', shop), section('agents', shop).children!.length);
    assert.equal(countItems('permissions', shop), 9);
    assert.equal(countItems('files', shop), 6);
  });

  test('settings sit below their file, strongest file first', () => {
    const files = section('files', shop);
    assert.deepEqual(rows(files), [
      'Managed settings | managed-settings.json',
      'Managed settings | 10-retention.json',
      'Local settings | settings.local.json',
      'Project settings | settings.json',
      'User settings | settings.json',
      '.claude.json | User',
    ]);
    assert.deepEqual(rows(child(files.children, 'Local settings')), ['model | haiku']);
  });

  test('rows open their file at the right line', () => {
    for (const node of flatten(everything(both)).filter((n) => n.open)) {
      const text = fs.readFileSync(node.open!.file, 'utf8').split(/\r?\n/)[node.open!.range.start.line];
      assert.ok(text !== undefined, node.id);
      if (node.icon === 'settings-gear') assert.ok(text.includes(`"${node.label.split('.').pop()}"`), `${node.label}: ${text}`);
    }
  });

  test('rules are grouped by what they do, and hooks show event and matcher', () => {
    assert.deepEqual(rows(section('permissions', shop)), ['Deny | 2 rules', 'Ask | 1 rule', 'Allow | 6 rules']);
    assert.match(child(section('hooks', shop).children, 'PostToolUse').description!, /^Edit\|Write · User/);
  });

  test('unrecognised settings and skipped items say so', () => {
    const unknown = flatten(everything(shop)).find((n) => n.label === 'someBrandNewSetting')!;
    assert.equal(unknown.description, 'unrecognised · true');
    assert.equal(unknown.icon, 'question');
    const readme = child(section('agents', shop).children, 'README');
    assert.match(readme.description!, /^User · not loaded/);
    assert.match(readme.tooltip!, /treats it as documentation/);
  });

  test('plugins say whether they are enabled', () => {
    const plugins = section('plugins', shop);
    assert.deepEqual(rows(plugins), ['formatter@acme-tools | User · enabled', 'old-linter@acme-tools | User · disabled']);
  });

  test('files in subfolders say when they load', () => {
    assert.ok(rows(section('memory', shop)).includes('CLAUDE.md | Project, in api/'));
    assert.match(child(section('skills', shop).children, 'api-docs').tooltip!, /Loads once Claude works on files in api\//);
    // Agents in subfolders don't load, so they aren't listed.
    assert.ok(!flatten(everything(shop)).some((n) => n.label === 'api-helper'));
  });

  test('files with problems open at the problem', async () => {
    const problems = await findProblems(both, new GuardedFs(fixtures.dir), testRoots(fixtures.dir), { lookUpPaths: true });
    const settings = section('files', both, problems).children!.find((n) => n.description === 'settings.json · broken · skipped')!;
    assert.equal(settings.open!.range.start.line, 1);
  });

  test('with several folders open, rows name their folder', () => {
    const files = rows(section('files', both));
    assert.ok(files.includes('Project settings | settings.json · shop'));
    assert.ok(files.includes('User settings | settings.json'));
  });

  test('ids are unique, and the same after another scan', async () => {
    for (const name of SECTIONS) {
      const ids = flatten(section(name, both).children!).map((n) => n.id);
      assert.equal(new Set(ids).size, ids.length);
    }
    const dirs = both.projects.map((p) => p.dir);
    const again = await scan(new GuardedFs(fixtures.dir), testRoots(fixtures.dir), dirs, everyFile);
    assert.deepEqual(everything(again), everything(both));
  });

  test('rows with problems are marked, and so are the headings above them', async () => {
    const problems = await findProblems(shop, new GuardedFs(fixtures.dir), testRoots(fixtures.dir), { lookUpPaths: true });
    const at = (name: Section) => section(name, shop, problems).children!;
    assert.equal(child(at('permissions'), 'Allow').problem, 'warning');
    assert.equal(child(at('permissions'), 'Deny').problem, undefined);
    const hooks = at('hooks').filter((n) => n.problem);
    assert.ok(hooks.some((n) => n.problem === 'error' && /Hook script not found: missing.sh/.test(n.tooltip!)));
    assert.ok(!hooks.some((n) => /hooks\/check\.sh/.test(n.description!)));
    assert.equal(child(at('files'), 'Project settings').problem, 'error');
  });

  test('what needs attention comes first, errors before warnings, and opens at the problem', async () => {
    const problems = await findProblems(both, new GuardedFs(fixtures.dir), testRoots(fixtures.dir), { lookUpPaths: true });
    const [first] = buildOverview(both, problems);
    assert.equal(first!.label, 'Needs attention');
    assert.equal(first!.expanded, true);
    const list = first!.children!;
    assert.equal(list.length, problems.filter((p) => p.severity !== 'info').length);
    assert.ok(list.map((n) => n.icon).join().match(/^(error,?)+(warning,?)+$/));
    const script = list.find((n) => n.label === 'Hook script not found: missing.sh')!;
    assert.ok(list.some((n) => n.label === 'reviewer: this agent isn\'t used here'));
    assert.match(script.description!, /^\w+ settings( · \w+)?, line \d+$/);
    assert.ok(problems.some((p) => p.file === script.open!.file && p.range === script.open!.range));
    assert.ok(!JSON.stringify(buildOverview(both, problems)).includes('CANARY'));
  });

  test('without problems, and with notes only, nothing needs attention', () => {
    const note = { file: both.shared.files[0]!.path, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, severity: 'info' as const, code: 'x', message: 'x' };
    assert.equal(buildOverview(both, [note])[0]!.label, 'Settings files');
  });

  test('no secret is in any row', async () => {
    const problems = await findProblems(both, new GuardedFs(fixtures.dir), testRoots(fixtures.dir), { lookUpPaths: true });
    assert.ok(!JSON.stringify([everything(both, problems), problems]).includes('CANARY'));
  });
});

async function scanFiles(files: Record<string, string>, starts: string[], limited = false): Promise<ConfigSnapshot> {
  const temp = tempDir();
  try {
    writeFiles(temp.dir, files);
    const dirs = starts.map((s) => path.join(temp.dir, s));
    return await scan(new GuardedFs(temp.dir), testRoots(temp.dir), dirs, async (dir) => ({ ...(await everyFile(dir)), limited }));
  } finally {
    temp.remove();
  }
}

test('with nothing found the tree is empty, so the welcome text shows', async () => {
  assert.deepEqual(buildOverview(await scanFiles({ 'p/x.txt': '' }, ['p']), []), []);
});

test('says that hook scripts were not looked up', async () => {
  const snapshot = await scanFiles({ 'p/CLAUDE.md': '' }, ['p']);
  const notes = (lookedUp: boolean) => child(buildOverview(snapshot, [], lookedUp), 'What these views can\'t see').children!.map((n) => n.label).join();
  assert.match(notes(false), /Missing hook scripts/);
  assert.doesNotMatch(notes(true), /hook scripts/);
});

test('two open folders of one repository list a shared file once', async () => {
  const snapshot = await scanFiles({ 'r/.git/HEAD': '', 'r/CLAUDE.md': '', 'r/a/x': '', 'r/b/x': '' }, ['r/a', 'r/b']);
  assert.deepEqual(rows(section('memory', snapshot)), ['CLAUDE.md | Project (a, b) · ../CLAUDE.md']);
});

test('only real instruction files and skills count in subfolders, and none twice', async () => {
  const snapshot = await scanFiles(
    {
      'p/CLAUDE.md': '',
      'p/.claude/CLAUDE.md': '',
      'p/.claude/skills/top/SKILL.md': '',
      'p/pkg/.claude/CLAUDE.md': '',
      'p/pkg/CLAUDE.local.md': '',
      'p/pkg/.claude/skills/deep/SKILL.md': '---\nhooks:\n  Stop:\n    - hooks:\n        - type: command\n          command: x\n---\n',
      'p/pkg/docs/SKILL.md': '',
      'p/pkg/README.md': '',
    },
    ['p'],
  );
  const project = snapshot.projects[0]!;
  assert.deepEqual(ofKind(project, 'memory').map((i) => [i.name, i.origin.scope, i.onDemand]), [
    ['CLAUDE.md', 'project', undefined],
    ['CLAUDE.md', 'project', undefined],
    ['CLAUDE.md', 'project', 'pkg'],
    ['CLAUDE.local.md', 'local', 'pkg'],
  ]);
  assert.deepEqual(names(ofKind(project, 'skill')), ['top', 'deep']);
  assert.equal(find(project, 'skill', 'deep').onDemand, 'pkg');
  assert.equal(find(project, 'hook', 'Stop').onDemand, 'pkg');
});

test('says when there were too many files to list', async () => {
  const snapshot = await scanFiles({ 'p/CLAUDE.md': '' }, ['p'], true);
  assert.ok(section('memory', snapshot).children!.some((n) => /too many/.test(n.description ?? '')));
});
