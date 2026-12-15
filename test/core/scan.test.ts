import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { inspect } from 'node:util';
import type { Platform } from '../../src/core/roots';
import { scan, summarise } from '../../src/core/scan';
import type { ConfigSnapshot, ProjectLayer } from '../../src/core/types';
import { find, fixtureDir, GuardedFs, names, ofKind, tempDir, testRoots, writeFiles } from '../helpers';

describe('scanning the fixtures', () => {
  let fixtures: { dir: string; remove: () => void };
  let snapshot: ConfigSnapshot;
  let shop: ProjectLayer;
  let broken: ProjectLayer;

  before(async () => {
    fixtures = fixtureDir();
    const dirs = ['shop', 'broken'].map((name) => path.join(fixtures.dir, 'work', name));
    snapshot = await scan(new GuardedFs(fixtures.dir), testRoots(fixtures.dir), dirs);
    [shop, broken] = snapshot.projects as [ProjectLayer, ProjectLayer];
  });
  after(() => fixtures.remove());

  test('settings come from every scope, with their line', () => {
    const models = [...snapshot.shared.items, ...shop.items].filter((i) => i.kind === 'setting' && i.name === 'model');
    assert.deepEqual(models.map((m) => [m.origin.scope, m.detail]), [['user', 'opus'], ['project', 'sonnet'], ['local', 'haiku']]);
    assert.deepEqual(models[0]!.origin.range.start, { line: 2, character: 2 });
  });

  test('managed drop-ins are read after the main file, and hidden ones are skipped', () => {
    const retention = ofKind(snapshot.shared, 'setting').filter((i) => i.name === 'cleanupPeriodDays' && i.origin.scope === 'managed');
    assert.deepEqual(retention.map((i) => i.detail), ['14', '7']);
    assert.ok(!snapshot.shared.files.some((f) => f.path.includes('.hidden')));
  });

  test('a new setting is unrecognised, not an error', () => {
    assert.equal(find(snapshot.shared, 'setting', 'someBrandNewSetting').recognised, false);
    assert.equal(find(snapshot.shared, 'setting', 'model').recognised, true);
    assert.equal(find(snapshot.shared, 'setting', 'env.DISABLE_AUTO_COMPACT').recognised, true);
    assert.equal(find(snapshot.shared, 'setting', 'permissions.defaultMode').recognised, true);
    assert.equal(find(snapshot.shared, 'setting', 'apiKeyHelper').recognised, true);
  });

  test('permission rules keep their list and scope', () => {
    const rules = [...snapshot.shared.items, ...shop.items].filter((i) => i.kind === 'permission').map((i) => `${i.origin.scope} ${i.behavior} ${i.name}`);
    assert.ok(rules.includes('managed deny Bash(git push *)'));
    assert.ok(rules.includes('user allow Bash(npm run *)'));
    assert.ok(rules.includes('project ask Bash(npm publish *)'));
    assert.ok(rules.includes('local allow WebFetch(domain:example.com)'));
  });

  test('hooks come from settings and from agent files', () => {
    assert.deepEqual(names(ofKind(snapshot.shared, 'hook')), ['PostToolUse (Edit|Write)', 'PostToolUse (Edit|Write)']);
    const hooks = ofKind(shop, 'hook');
    assert.equal(hooks.length, 3);
    assert.equal(hooks[2]!.detail, './check-query.sh');
    assert.match(hooks[2]!.origin.file, /reviewer\.md$/);
  });

  test('MCP servers come from all four places', () => {
    const servers = [...snapshot.shared.items, ...shop.items].filter((i) => i.kind === 'mcpServer').map((i) => `${i.origin.scope} ${i.name}`);
    assert.deepEqual(servers, ['managed company-docs', 'user search', 'project search', 'project missing-type', 'local database']);
    assert.equal(find(shop, 'mcpServer', 'missing-type').status, 'ignored');
    assert.equal(find(shop, 'mcpServer', 'database').detail, 'stdio db-server (2 arguments hidden)');
    assert.equal(find(shop, 'mcpServer', 'search').detail, 'http https://project.example.com/…');
  });

  test('agents are found in subfolders, and notes are not agents', () => {
    const agents = ofKind(snapshot.shared, 'agent');
    assert.deepEqual(agents.map((a) => [a.name, a.status]), [['README', 'ignored'], ['security', 'unknown'], ['reviewer', 'unknown']]);
    assert.deepEqual(names(ofKind(shop, 'agent')), ['reviewer']);
  });

  test('broken agents say why, and a broken skill still loads', () => {
    const reasons = Object.fromEntries(ofKind(broken, 'agent').map((a) => [a.name, a.reason]));
    assert.match(reasons['bad:name'] ?? '', /not allowed/);
    assert.match(reasons['no-description'] ?? '', /no "description"/);
    assert.match(reasons['broken-yaml'] ?? '', /not valid YAML/);
    assert.deepEqual(ofKind(broken, 'skill').map((s) => [s.name, s.status]), [['bad-yaml', 'unknown']]);
  });

  test('a skill can be run by its folder name or its own name', () => {
    assert.deepEqual(find(shop, 'skill', 'notes').names, ['release-notes', 'notes']);
    assert.deepEqual(find(shop, 'skill', 'deploy').names, ['deploy']);
  });

  test('commands in subfolders get a prefix', () => {
    assert.deepEqual(names(ofKind(snapshot.shared, 'command')), ['frontend:component', 'standup']);
  });

  test('instruction files are listed in load order', () => {
    assert.deepEqual(ofKind(snapshot.shared, 'memory').map((i) => `${i.origin.scope} ${i.name}`), ['managed CLAUDE.md', 'user CLAUDE.md', 'user rules/typescript.md']);
    assert.equal(find(snapshot.shared, 'memory', 'rules/typescript.md').detail, 'Only for **/*.ts, **/*.tsx');
    assert.deepEqual(names(ofKind(shop, 'memory')), ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'rules/testing.md']);
  });

  test('items in an invalid JSON file are listed as not loaded', () => {
    const model = find(broken, 'setting', 'model');
    assert.equal(model.status, 'ignored');
    assert.match(model.reason ?? '', /skips all of it/);
    const file = broken.files.find((f) => f.kind === 'settings')!;
    assert.equal(file.state, 'invalid');
    assert.equal(file.issues[0]!.range.start.line, 1);
  });

  test('no secret can be shown or logged', () => {
    assert.ok(!JSON.stringify(snapshot).includes('CANARY'));
    assert.ok(!inspect(snapshot, { depth: 20, showHidden: true }).includes('CANARY'));
    assert.ok(!summarise(snapshot).includes('CANARY'));
  });

  test('account details and other projects in .claude.json are left out', () => {
    const global = snapshot.shared.items.filter((i) => i.origin.file.endsWith('.claude.json'));
    assert.deepEqual(names(global), ['search', 'autoConnectIde']);
  });

  test('the summary has counts and the broken file', () => {
    const text = summarise(snapshot);
    assert.match(text, /Agents +3 \(1 not loaded by Claude Code\)/);
    assert.match(text, /settings\.json:2 {2}Comments are not allowed/);
  });
});

async function scanFiles(files: Record<string, string>, start: string, platform: Platform = 'linux') {
  const temp = tempDir();
  try {
    writeFiles(temp.dir, files);
    const snapshot = await scan(new GuardedFs(temp.dir), testRoots(temp.dir, platform), [path.join(temp.dir, start)]);
    const relative = (file: string) => path.relative(temp.dir, file).split(path.sep).join('/');
    return { snapshot, project: snapshot.projects[0]!, relative };
  } finally {
    temp.remove();
  }
}

const LOCAL = '.claude/settings.local.json';

test('with no configuration at all, nothing is found', async () => {
  const { snapshot } = await scanFiles({ 'work/a/x.txt': '' }, 'work/a');
  assert.deepEqual(snapshot.shared, { files: [], items: [] });
  assert.deepEqual(snapshot.projects[0]!.items, []);
});

test('local settings sit at the repository root on macOS and Linux, and in the start folder on Windows', async () => {
  const files = { 'repo/.git/HEAD': '', [`repo/${LOCAL}`]: '{"model":"root"}', [`repo/app/${LOCAL}`]: '{"model":"app"}' };
  const models = async (platform: Platform) => {
    const { project } = await scanFiles(files, 'repo/app', platform);
    return ofKind(project, 'setting').map((i) => i.detail);
  };
  assert.deepEqual(await models('linux'), ['root', 'app']);
  assert.deepEqual(await models('win32'), ['app']);
});

test('in a git worktree, local settings come from the main checkout', async () => {
  const { project } = await scanFiles(
    {
      'main/.git/worktrees/wt/commondir': '../..\n',
      [`main/${LOCAL}`]: '{"model":"main"}',
      'wt/.git': 'gitdir: ../main/.git/worktrees/wt\n',
      'wt/.claude/settings.json': '{"model":"shared"}',
    },
    'wt',
  );
  assert.deepEqual(ofKind(project, 'setting').map((i) => i.detail), ['shared', 'main']);
});

test('project settings are not read from parent folders, but agents and skills are', async () => {
  const agent = (name: string) => `---\nname: ${name}\ndescription: d\n---\n`;
  const { project, relative } = await scanFiles(
    {
      'above/.claude/agents/outside.md': agent('outside'),
      'above/repo/.git/HEAD': '',
      'above/repo/.claude/settings.json': '{"model":"root"}',
      'above/repo/.claude/agents/a.md': agent('root-agent'),
      'above/repo/app/.claude/agents/b.md': agent('app-agent'),
      'above/repo/.claude/skills/s/SKILL.md': 'Hi',
      'above/CLAUDE.md': '',
      'above/repo/CLAUDE.md': '',
    },
    'above/repo/app',
  );
  assert.deepEqual(ofKind(project, 'setting'), []);
  assert.deepEqual(names(ofKind(project, 'agent')), ['app-agent', 'root-agent']);
  assert.deepEqual(names(ofKind(project, 'skill')), ['s']);
  assert.deepEqual(ofKind(project, 'memory').map((i) => relative(i.origin.file)), ['above/CLAUDE.md', 'above/repo/CLAUDE.md']);
});

test('starting in the home folder does not list user config twice', async () => {
  const { snapshot, project } = await scanFiles(
    {
      'home/.claude/settings.json': '{"model":"opus"}',
      'home/.claude/CLAUDE.md': '',
      'home/.claude/agents/a.md': '---\nname: a\ndescription: d\n---\n',
      [`home/${LOCAL}`]: '{"verbose":true}',
    },
    'home',
  );
  assert.deepEqual(names(snapshot.shared.items), ['model', 'a', 'CLAUDE.md']);
  assert.deepEqual(names(project.items), ['verbose']);
});

test('Windows project paths in .claude.json match whatever their slashes and case', async () => {
  const temp = tempDir();
  try {
    const dir = path.join(temp.dir, 'Shop');
    writeFiles(temp.dir, {
      'Shop/x.txt': '',
      'home/.claude.json': JSON.stringify({ projects: { [dir.replace(/\\/g, '/').toUpperCase()]: { mcpServers: { db: { command: 'x' } } } } }),
    });
    const snapshot = await scan(new GuardedFs(temp.dir), testRoots(temp.dir, 'win32'), [dir]);
    assert.deepEqual(names(ofKind(snapshot.projects[0]!, 'mcpServer')), ['db']);
  } finally {
    temp.remove();
  }
});

test('odd shapes are skipped without failing', async () => {
  const odd = JSON.stringify({
    permissions: { allow: 'Bash', deny: [1, null, {}], ask: [] },
    hooks: { PreToolUse: [null, {}, { hooks: 'x' }, { hooks: [1, {}] }], Stop: 'x' },
    env: [],
    model: null,
  });
  const { project } = await scanFiles({ 'p/.claude/settings.json': odd, 'p/.mcp.json': '{"mcpServers":{"a":null,"b":[1]}}' }, 'p');
  assert.deepEqual(names(ofKind(project, 'setting')), ['permissions.allow', 'env', 'model']);
  assert.deepEqual(ofKind(project, 'hook').map((h) => h.detail), ['unknown type']);
  assert.deepEqual(names(ofKind(project, 'mcpServer')), ['a', 'b']);
});

test('managed-mcp.json is read', async () => {
  const { snapshot } = await scanFiles({ 'managed/managed-mcp.json': '{"mcpServers":{"only":{"command":"x"}}}', 'p/x': '' }, 'p');
  assert.deepEqual(snapshot.shared.items.map((i) => `${i.origin.scope} ${i.name}`), ['managed only']);
});
