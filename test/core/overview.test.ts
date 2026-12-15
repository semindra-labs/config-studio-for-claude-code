import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { buildOverview } from '../../src/core/overview';
import { scan } from '../../src/core/scan';
import type { TreeNode } from '../../src/core/tree';
import type { ConfigSnapshot } from '../../src/core/types';
import { find, fixtureDir, GuardedFs, names, ofKind, tempDir, testRoots, writeFiles } from '../helpers';

function flatten(nodes: TreeNode[]): TreeNode[] {
  return nodes.flatMap((n) => [n, ...flatten(n.children ?? [])]);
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

  test('one group for each type', () => {
    assert.deepEqual(
      buildOverview(shop).map((n) => n.label),
      ['Settings', 'Permission rules', 'Hooks', 'MCP servers', 'Agents', 'Skills', 'Commands', 'CLAUDE.md and rules', 'Plugins', 'Not included'],
    );
  });

  test('the same setting from several scopes sits together, strongest scope first', () => {
    const models = rows(child(buildOverview(shop), 'Settings')).filter((r) => r.startsWith('model |'));
    assert.deepEqual(models, ['model | Local · haiku', 'model | Project · sonnet', 'model | User · opus']);
  });

  test('rows open their file at the right line', () => {
    for (const node of flatten(buildOverview(both)).filter((n) => n.open)) {
      const text = fs.readFileSync(node.open!.file, 'utf8').split(/\r?\n/)[node.open!.range.start.line];
      assert.ok(text !== undefined, node.id);
      if (node.id.startsWith('setting/')) assert.ok(text.includes(`"${node.label.split('.').pop()}"`), `${node.label}: ${text}`);
    }
  });

  test('rules are grouped by what they do, and hooks by event', () => {
    const overview = buildOverview(shop);
    assert.deepEqual(child(overview, 'Permission rules').children!.map((n) => n.label), ['Deny', 'Ask', 'Allow']);
    const hooks = child(overview, 'Hooks').children!;
    assert.deepEqual([...new Set(hooks.map((n) => n.label))], hooks.map((n) => n.label));
    assert.equal(child(hooks, 'PostToolUse').children![0]!.label, 'Edit|Write');
  });

  test('unrecognised settings and skipped items say so', () => {
    const overview = buildOverview(shop);
    const unknown = child(child(overview, 'Settings').children, 'someBrandNewSetting');
    assert.equal(unknown.description, 'User · unrecognised · true');
    assert.equal(unknown.icon, 'question');
    const readme = child(child(overview, 'Agents').children, 'README');
    assert.match(readme.description!, /^User · not loaded/);
    assert.match(readme.tooltip!, /treats it as documentation/);
  });

  test('plugins are listed with a note', () => {
    const plugins = child(buildOverview(shop), 'Plugins');
    assert.deepEqual(rows(plugins), ['formatter@acme-tools | User · enabled', 'old-linter@acme-tools | User · disabled']);
    assert.match(plugins.tooltip!, /not listed/);
  });

  test('files in subfolders say when they load', () => {
    const overview = buildOverview(shop);
    assert.ok(rows(child(overview, 'CLAUDE.md and rules')).includes('CLAUDE.md | Project, in api/'));
    assert.match(child(child(overview, 'Skills').children, 'api-docs').tooltip!, /Loads once Claude works on files in api\//);
    // Agents in subfolders don't load, so they aren't listed.
    assert.ok(!flatten(overview).some((n) => n.label === 'api-helper'));
  });

  test('files with problems open at the problem', () => {
    const bad = child(buildOverview(both), 'Files with problems');
    const settings = child(bad.children, 'settings.json');
    assert.equal(settings.open!.range.start.line, 1);
    assert.match(settings.description!, /^Project \(broken\) · /);
  });

  test('with several folders open, rows name their folder', () => {
    const settings = rows(child(buildOverview(both), 'Settings'));
    assert.ok(settings.includes('model | Project (shop) · sonnet'));
    assert.ok(settings.includes('model | User · opus'));
  });

  test('ids are unique, and the same after another scan', async () => {
    const ids = flatten(buildOverview(both)).map((n) => n.id);
    assert.equal(new Set(ids).size, ids.length);
    const dirs = both.projects.map((p) => p.dir);
    const again = await scan(new GuardedFs(fixtures.dir), testRoots(fixtures.dir), dirs, everyFile);
    assert.deepEqual(buildOverview(again), buildOverview(both));
  });

  test('no secret is in any row', () => {
    assert.ok(!JSON.stringify(buildOverview(both)).includes('CANARY'));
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
  assert.deepEqual(buildOverview(await scanFiles({ 'p/x.txt': '' }, ['p'])), []);
});

test('two open folders of one repository list a shared file once', async () => {
  const snapshot = await scanFiles({ 'r/.git/HEAD': '', 'r/CLAUDE.md': '', 'r/a/x': '', 'r/b/x': '' }, ['r/a', 'r/b']);
  assert.deepEqual(rows(child(buildOverview(snapshot), 'CLAUDE.md and rules')), ['CLAUDE.md | Project (a, b) · ../CLAUDE.md']);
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
  assert.ok(child(buildOverview(snapshot), 'Not included').children!.some((n) => /too many/.test(n.label)));
});
