import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import { buildEffective } from '../../src/core/effective';
import { settingsLayers } from '../../src/core/session';
import { mergeRules, mergeSettings, type EffectiveRule, type EffectiveSetting } from '../../src/core/merge';
import type { Platform } from '../../src/core/roots';
import { scan } from '../../src/core/scan';
import type { TreeNode } from '../../src/core/tree';
import type { ConfigSnapshot } from '../../src/core/types';
import { fixtureDir, GuardedFs, tempDir, testRoots, writeFiles } from '../helpers';

type Files = { managed?: unknown; dropIn?: unknown; user?: unknown; project?: unknown; local?: unknown; global?: unknown };

const text = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));

async function load(files: Files, platform: Platform = 'win32'): Promise<ConfigSnapshot> {
  const temp = tempDir();
  try {
    const names = {
      managed: 'managed/managed-settings.json',
      dropIn: 'managed/managed-settings.d/10.json',
      user: 'home/.claude/settings.json',
      project: 'p/.claude/settings.json',
      local: 'p/.claude/settings.local.json',
      global: 'home/.claude.json',
    };
    const entries = Object.entries(files).map(([k, v]) => [names[k as keyof Files], text(v).replaceAll('__P__', temp.dir.replace(/\\/g, '/') + '/p')]);
    writeFiles(temp.dir, { 'p/x': '', ...Object.fromEntries(entries) });
    return await scan(new GuardedFs(temp.dir), testRoots(temp.dir, platform), [path.join(temp.dir, 'p')]);
  } finally {
    temp.remove();
  }
}

async function merge(files: Files): Promise<(name: string) => EffectiveSetting> {
  const snapshot = await load(files);
  const project = snapshot.projects[0]!;
  const settings = mergeSettings(settingsLayers(snapshot.shared, project), project.trusted);
  return (name) => {
    const found = settings.find((s) => s.path.join('.') === name);
    if (!found) throw new Error(`No ${name} in ${settings.map((s) => s.path.join('.')).join(', ')}`);
    return found;
  };
}

/** "user overridden, project used" */
const states = (s: EffectiveSetting | EffectiveRule) => s.sources.map((x) => `${x.scope} ${x.state}`).join(', ');

test('managed beats local, then project, then user', async () => {
  const get = await merge({ managed: { a: 1, b: undefined }, local: { a: 2, b: 2 }, project: { a: 3, b: 3, c: 3 }, user: { a: 4, b: 4, c: 4, d: 4 } });
  assert.deepEqual(['a', 'b', 'c', 'd'].map((k) => get(k).raw.reveal()), [1, 2, 3, 4]);
  assert.equal(states(get('a')), 'managed used, local overridden, project overridden, user overridden');
});

test('a later managed drop-in beats the main managed file', async () => {
  const get = await merge({ managed: { cleanupPeriodDays: 14 }, dropIn: { cleanupPeriodDays: 7 } });
  assert.equal(get('cleanupPeriodDays').text, '7');
  assert.match(get('cleanupPeriodDays').sources[0]!.file, /10\.json$/);
});

test('objects merge key by key, and each key has its own sources', async () => {
  const get = await merge({ user: { attribution: { commit: 'u', pr: 'u' } }, project: { attribution: { commit: 'p' } } });
  assert.equal(states(get('attribution.commit')), 'project used, user overridden');
  assert.equal(states(get('attribution.pr')), 'user used');
});

test('lists combine, weakest file first, without repeats', async () => {
  const get = await merge({ user: { companyAnnouncements: ['u', 'both'] }, project: { companyAnnouncements: ['both', 'p'] } });
  const list = get('companyAnnouncements');
  assert.equal(list.text, '3 values');
  assert.deepEqual(list.items!.map((i) => [i.text, i.sources.map((s) => s.scope)]), [['u', ['user']], ['both', ['project', 'user']], ['p', ['project']]]);
});

test('some values are taken whole', async () => {
  const get = await merge({
    managed: { spellcheck: { enabled: false } },
    user: { fallbackModel: ['a', 'b'], spellcheck: { enabled: true, language: 'en' }, extraKnownMarketplaces: { m: { source: 'x', autoUpdate: true } } },
    project: { fallbackModel: ['c'], extraKnownMarketplaces: { m: { source: 'y' } } },
  });
  assert.deepEqual(get('fallbackModel').raw.reveal(), ['c']);
  assert.deepEqual(get('spellcheck').raw.reveal(), { enabled: false });
  assert.deepEqual(get('extraKnownMarketplaces.m').raw.reveal(), { source: 'y' });
});

test('a managed model list applies alone, otherwise the lists combine', async () => {
  const alone = await merge({ managed: { availableModels: ['m'] }, user: { availableModels: ['u'] } });
  assert.deepEqual(alone('availableModels').raw.reveal(), ['m']);
  assert.equal(states(alone('availableModels')), 'managed used, user ignored');
  const both = await merge({ project: { availableModels: ['p'] }, user: { availableModels: ['u'] } });
  assert.deepEqual(both('availableModels').raw.reveal(), ['u', 'p']);
});

test('a stricter value beats a stronger file', async () => {
  const get = await merge({
    managed: { disableRemoteControl: false, enableArtifact: true, maxEffortLevel: 'high', useAutoModeDuringPlan: true },
    project: { enableArtifact: false, maxEffortLevel: 'xhigh', useAutoModeDuringPlan: false },
    user: { disableRemoteControl: true, maxEffortLevel: 'low' },
  });
  assert.equal(get('disableRemoteControl').text, 'true');
  assert.match(get('disableRemoteControl').sources[0]!.reason!, /stricter/);
  assert.equal(get('enableArtifact').text, 'false');
  assert.equal(get('maxEffortLevel').text, 'low');
  // A project file may not set this one at all.
  assert.equal(get('useAutoModeDuringPlan').text, 'true');
});

test('some project values count only when they are stricter', async () => {
  const looser = await merge({ user: { crossSessionInbound: 'hold' }, project: { crossSessionInbound: 'accept', remoteControlAtStartup: true } });
  assert.equal(looser('crossSessionInbound').text, 'hold');
  assert.equal(looser('remoteControlAtStartup').text, undefined);
  const stricter = await merge({ managed: { crossSessionInbound: 'hold' }, local: { crossSessionInbound: 'refuse', remoteControlAtStartup: false } });
  assert.equal(stricter('crossSessionInbound').text, 'refuse');
  assert.equal(stricter('remoteControlAtStartup').text, 'false');
});

test('a value in a file that may not set it is ignored, with the reason', async () => {
  const get = await merge({
    user: { allowManagedHooksOnly: true, autoConnectIde: true, env: { CLAUDE_CONFIG_DIR: 'fine here' }, permissions: { defaultMode: 'plan' } },
    project: {
      autoMode: { classifyAllShell: true },
      env: { CLAUDE_CONFIG_DIR: 'x', OTEL_EXPORTER_OTLP_METRICS_HEADERS: 'x', OTEL_LOGS_EXPORTER: 'none', OTEL_METRICS_EXPORTER: 'otlp', NODE_ENV: 'x', CLAUDE_CODE_REMOTE: '1' },
      permissions: { defaultMode: 'bypassPermissions' },
    },
  });
  assert.match(get('allowManagedHooksOnly').sources[0]!.reason!, /only works in managed settings/);
  assert.match(get('autoConnectIde').sources[0]!.reason!, /~\/\.claude\.json/);
  assert.equal(states(get('autoMode.classifyAllShell')), 'project ignored');
  assert.equal(states(get('env.CLAUDE_CONFIG_DIR')), 'project ignored, user used');
  assert.equal(states(get('env.OTEL_EXPORTER_OTLP_METRICS_HEADERS')), 'project ignored');
  assert.equal(states(get('env.OTEL_LOGS_EXPORTER')), 'project used');
  assert.equal(states(get('env.OTEL_METRICS_EXPORTER')), 'project ignored');
  assert.equal(states(get('env.NODE_ENV')), 'project used');
  assert.equal(states(get('env.CLAUDE_CODE_REMOTE')), 'project ignored');
  assert.equal(get('permissions.defaultMode').text, 'plan');
});

test('managed locks leave only the managed list', async () => {
  const files = { managed: { allowManagedMcpServersOnly: true, allowedMcpServers: [{ serverName: 'm' }] }, user: { allowedMcpServers: [{ serverName: 'u' }] } };
  assert.equal(states((await merge(files))('allowedMcpServers')), 'managed used, user ignored');
  // The same key in a user file is not a lock.
  const fake = await merge({ user: { allowManagedMcpServersOnly: true, allowedMcpServers: [{ serverName: 'u' }] } });
  assert.equal(states(fake('allowedMcpServers')), 'user used');
});

test('mixed types fall back to the strongest value', async () => {
  const get = await merge({ user: { newKey: { a: 1 } }, project: { newKey: 'text' }, local: { other: {} } });
  assert.equal(get('newKey').text, 'text');
  assert.equal(get('other').text, '{}');
});

test('an invalid file counts for nothing, and the view says so', async () => {
  const snapshot = await load({ user: { model: 'u' }, project: '{ "model": "p", }' });
  const nodes = buildEffective(snapshot);
  assert.match(nodes[0]!.label, /^Project settings are skipped$/);
  assert.equal(find(nodes, 'model: u').description, 'from User');
});

async function rulesOf(files: Files): Promise<EffectiveRule[]> {
  const snapshot = await load(files);
  return mergeRules(settingsLayers(snapshot.shared, snapshot.projects[0]), snapshot.projects[0]!.trusted);
}

test('rules combine as deny, ask, allow, whatever file they are in', async () => {
  const rules = await rulesOf({ managed: { permissions: { allow: ['Read'] } }, user: { permissions: { deny: ['Bash(rm *)'], allow: ['Read', 'Edit'] } }, project: { permissions: { ask: ['Bash'] } } });
  assert.deepEqual(rules.map((r) => `${r.behavior} ${r.text}: ${states(r)}`), [
    'deny Bash(rm *): user used',
    'ask Bash: project used',
    'allow Read: managed used, user used',
    'allow Edit: user used',
  ]);
});

test('with the managed lock on, only managed rules count', async () => {
  const rules = await rulesOf({ managed: { allowManagedPermissionRulesOnly: true, permissions: { deny: ['WebSearch'] } }, user: { permissions: { deny: ['Read'], allow: ['Edit'] } } });
  assert.deepEqual(rules.map(states), ['managed used', 'user ignored', 'user ignored']);
});

test('project allow rules wait for trust in Claude Code', async () => {
  const project = { permissions: { allow: ['Edit'], deny: ['Read'] } };
  const note = async (global: unknown) => (await rulesOf({ project, ...(global ? { global } : {}) })).map((r) => r.sources[0]!.note !== undefined);
  assert.deepEqual(await note({ projects: {} }), [false, true]);
  assert.deepEqual(await note({ projects: { __P__: { hasTrustDialogAccepted: true } } }), [false, false]);
  // Without ~/.claude.json there is nothing to say.
  assert.deepEqual(await note(undefined), [false, false]);
});

function find(nodes: TreeNode[], label: string): TreeNode {
  const all = (list: TreeNode[]): TreeNode[] => list.flatMap((n) => [n, ...all(n.children ?? [])]);
  const node = all(nodes).find((n) => n.label === label);
  if (!node) throw new Error(`No "${label}"`);
  return node;
}

test('the fixtures: values, sources, order and no secrets', async () => {
  const fixtures = fixtureDir();
  try {
    const dirs = ['shop', 'broken'].map((n) => path.join(fixtures.dir, 'work', n));
    const one = buildEffective(await scan(new GuardedFs(fixtures.dir), testRoots(fixtures.dir), dirs.slice(0, 1)));
    assert.deepEqual(one.map((n) => n.label), ['Settings', 'Permission rules']);
    assert.equal(one[0]!.expanded, true);
    const model = find(one, 'model: haiku');
    assert.equal(model.description, 'from Local, overrides 2');
    assert.deepEqual(model.children!.map((n) => [n.label, n.description]), [
      ['Local', 'haiku · used · settings.local.json'],
      ['Project', 'sonnet · overridden · settings.json'],
      ['User', 'opus · overridden · settings.json'],
    ]);
    assert.equal(find(one, 'cleanupPeriodDays: 7').description, 'from Managed, overrides 2');
    assert.equal(find(one, 'env.CLAUDE_CONFIG_DIR').description, 'not applied · from Project');
    assert.equal(find(one, 'someBrandNewSetting: true').description, 'from User · unrecognised');
    assert.equal(find(one, 'autoConnectIde: true').description, 'from User');
    assert.deepEqual(find(one, 'Permission rules').children!.map((n) => n.description), ['2 · checked first', '1 · checked second', '6 · checked last']);

    const two = buildEffective(await scan(new GuardedFs(fixtures.dir), testRoots(fixtures.dir), dirs));
    assert.deepEqual(two.map((n) => n.label), ['shop', 'broken']);
    const ids = (list: TreeNode[]): string[] => list.flatMap((n) => [n.id, ...ids(n.children ?? [])]);
    assert.equal(new Set(ids(two)).size, ids(two).length);
    assert.ok(!JSON.stringify([one, two]).includes('CANARY'));
  } finally {
    fixtures.remove();
  }
});

test('secrets are masked in merged lists and whole values', async () => {
  const snapshot = await load({
    user: { env: { TOKEN: 'CANARY' }, pluginConfigs: { p: { options: { a: ['CANARY'] } } }, sandbox: { credentials: { files: ['CANARY'] } }, sshConfigs: [{ name: 'x', apiKey: 'CANARY' }], newList: ['--token', 'CANARY'] },
    project: { newList: ['https://me:CANARY@x.example'], permissions: { allow: ['Bash(x --token CANARY)'] } },
  });
  assert.ok(!JSON.stringify(buildEffective(snapshot)).includes('CANARY'));
});

test('with no settings at all the tree is empty', async () => {
  assert.deepEqual(buildEffective(await load({})), []);
});
