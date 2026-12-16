import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { applyForm, buildForm, formFiles, readChanges, settingNotes, skillNames, splitList, type FieldView, type FormTarget } from '../../src/core/edit/form';
import { removeField, setField } from '../../src/core/edit/frontmatterEdit';
import { EditError } from '../../src/core/edit/jsonEdit';
import { afterRemoval, buildEffective } from '../../src/core/effective';
import { buildLenses } from '../../src/core/lenses';
import { ignoredReason } from '../../src/core/settingRules';
import { buildOverview } from '../../src/core/overview';
import { parseFrontmatter } from '../../src/core/parse/frontmatter';
import { toValue } from '../../src/core/parse/node';
import { AGENT_FORM, SETTINGS_FORM } from '../../src/core/registry/formFields';
import { isRecognised } from '../../src/core/registry/settings';
import registry from '../../src/core/registry/settings-types.json';
import { scan } from '../../src/core/scan';
import type { TreeNode } from '../../src/core/tree';
import { fixtureDir, GuardedFs, REPO, tempDir, testRoots, writeFiles } from '../helpers';

const AGENT: FormTarget = { file: '/p/.claude/agents/a.md', kind: 'agent', scope: 'project' };
const SETTINGS: FormTarget = { file: '/p/.claude/settings.json', kind: 'settings', scope: 'project' };
const USER: FormTarget = { file: '/h/.claude/settings.json', kind: 'settings', scope: 'user' };

function field(target: FormTarget, text: string, key: string): FieldView {
  const found = buildForm(target, text).groups.flatMap((g) => g.fields).find((f) => f.key === key);
  assert.ok(found, key);
  return found;
}

/** Changes fields the way the page does: with the value it was shown. */
function edit(target: FormTarget, text: string, values: Record<string, string>): string {
  const result = applyForm(target, text, Object.fromEntries(Object.entries(values).map(([key, to]) => [key, { from: field(target, text, key).value, to }])));
  assert.ok('text' in result, JSON.stringify(result));
  return result.text;
}

function problem(target: FormTarget, text: string, key: string, to: string): string | undefined {
  const result = applyForm(target, text, { [key]: { from: field(target, text, key).value, to } });
  return 'problems' in result ? result.problems[key] : undefined;
}

describe('agent form', () => {
  const text = '---\nname: reviewer\ndescription: Reviews code\ntools: Read, Bash(git diff, git log)\nmodel: opus # fast enough\nhooks:\n  Stop: []\n---\n\nBody\n---\nMore\n';

  test('shows every field, and names what it leaves out', () => {
    const form = buildForm(AGENT, text, { servers: ['github', 'bad name'], skills: ['deploy'] });
    const fields = form.groups.flatMap((g) => g.fields);
    assert.equal(fields.length, AGENT_FORM.flatMap((g) => g.fields).length);
    assert.equal(field(AGENT, text, 'tools').value, 'Read\nBash(git diff, git log)');
    assert.equal(field(AGENT, text, 'maxTurns').value, '');
    assert.deepEqual(form.other, ['hooks']);
    const tools = fields.find((f) => f.key === 'tools')?.options?.map((o) => o.value) ?? [];
    assert.ok(tools.includes('Read') && tools.includes('mcp__github__*'));
    assert.ok(!tools.some((t) => t.includes('bad name')));
    assert.deepEqual(fields.find((f) => f.key === 'skills')?.suggestions, ['deploy']);
    assert.deepEqual(fields.find((f) => f.key === 'disallowedTools')?.suggestions, tools);
  });

  test('tools are in groups, and each group is in one place', () => {
    const groups = field(AGENT, text, 'tools').options!.map((o) => o.group);
    assert.ok(groups.every(Boolean));
    assert.equal(groups.filter((g, n) => g !== groups[n - 1]).length, new Set(groups).size);
  });

  test('changes, adds and removes fields, and leaves the rest alone', () => {
    assert.equal(
      edit(AGENT, text, { model: 'haiku', tools: 'Read\nGrep', maxTurns: '20', background: 'true' }),
      '---\nname: reviewer\ndescription: Reviews code\ntools: Read, Grep\nmodel: haiku # fast enough\nhooks:\n  Stop: []\nmaxTurns: 20\nbackground: true\n---\n\nBody\n---\nMore\n',
    );
    assert.equal(edit(AGENT, text, { model: '', tools: '' }), '---\nname: reviewer\ndescription: Reviews code\nhooks:\n  Stop: []\n---\n\nBody\n---\nMore\n');
    assert.equal(edit(AGENT, text, {}), text);
  });

  test('keeps the way a list is written', () => {
    const block = '---\r\nname: a\r\ndescription: b\r\ntools:\r\n  - Read\r\n  - Grep\r\nskills: [x, y]\r\n---\r\n';
    assert.equal(edit(AGENT, block, { tools: 'Read\nBash\n*' }), block.replace('  - Grep', '  - Bash\r\n  - "*"'));
    assert.equal(edit(AGENT, block, { skills: 'x\nz: 1' }), block.replace('[x, y]', '[x, "z: 1"]'));
    assert.equal(edit(AGENT, block, { tools: '' }), block.replace('tools:\r\n  - Read\r\n  - Grep\r\n', ''));
    const none = '---\nname: a\ndescription: b\n---\n';
    assert.equal(edit(AGENT, none, { skills: 'x\nz', disallowedTools: 'Bash, Edit' }), '---\nname: a\ndescription: b\nskills:\n  - x\n  - z\ndisallowedTools: Bash, Edit\n---\n');
  });

  test('replaces and removes text on several lines', () => {
    const folded = '---\nname: a\ndescription: >-\n  one\n  two\n\nmodel: opus\n---\nBody';
    assert.equal(field(AGENT, folded, 'description').value, 'one two');
    assert.equal(edit(AGENT, folded, { description: 'three' }), '---\nname: a\ndescription: three\n\nmodel: opus\n---\nBody');
    const doc = parseFrontmatter(edit(AGENT, folded, { description: 'one\ntwo: #3' }));
    assert.deepEqual(toValue(doc.root!), { name: 'a', description: 'one\ntwo: #3', model: 'opus' });
    assert.equal(field(AGENT, '---\nname: a\ndescription: "x\\ny"\n---\n', 'description').type, 'long');
    assert.equal(removeField(folded, 'description').text, '---\nname: a\n\nmodel: opus\n---\nBody');
    assert.equal(removeField(folded, 'color').changed, false);
  });

  test('checks what was typed', () => {
    assert.match(problem(AGENT, text, 'name', '  ')!, /empty/);
    assert.match(problem(AGENT, text, 'name', 'a:b')!, /":"/);
    assert.match(problem(AGENT, text, 'name', 'a\nb')!, /one line/);
    assert.match(problem(AGENT, text, 'model', 'my model')!, /spaces/);
    assert.match(problem(AGENT, text, 'maxTurns', '0')!, /1 or more/);
    assert.match(problem(AGENT, text, 'maxTurns', '1.5')!, /whole/);
    assert.match(problem(AGENT, text, 'effort', 'huge')!, /Choose/);
    assert.equal(problem(AGENT, text, 'disallowedTools', ' , \n,'), undefined);
  });

  test('only known fields, with the value that was shown, can change', () => {
    assert.throws(() => applyForm(AGENT, text, { hooks: { from: '', to: 'x' } }), EditError);
    assert.throws(() => applyForm(AGENT, text, { constructor: { from: '', to: 'x' } }), EditError);
    assert.throws(() => applyForm(AGENT, text, { model: { from: 'sonnet', to: 'haiku' } }), /in the meantime/);
    assert.throws(() => buildForm(AGENT, 'No block'), EditError);
    assert.throws(() => buildForm(AGENT, '---\na: b: c\n---\n'), EditError);
  });

  test('a secret or an unusual value is never sent to the page', () => {
    const odd = '---\nname: a\ndescription: curl --token CANARY-1\nmodel: 5\ntools:\n  - a: b\nbackground: "true"\neffort: extreme\n---\n';
    for (const key of ['description', 'model', 'tools', 'background']) {
      assert.ok(field(AGENT, odd, key).locked, key);
      assert.throws(() => applyForm(AGENT, odd, { [key]: { from: '', to: 'x' } }), /only be changed in the file/);
    }
    assert.ok(!JSON.stringify(buildForm(AGENT, odd)).includes('CANARY'));
    const effort = field(AGENT, odd, 'effort');
    assert.equal(effort.value, 'extreme');
    assert.equal(effort.options?.at(-1)?.value, 'extreme');
  });

  test('a list entry keeps the commas in its brackets', () => {
    assert.deepEqual(splitList('Read, Bash(a, b(c, d)), , Grep'), ['Read', 'Bash(a, b(c, d))', 'Grep']);
    assert.deepEqual(splitList('a), b'), ['a)', 'b']);
  });

  test('a field with a comment and no value can be filled', () => {
    assert.equal(setField('---\nname: a\nmodel: # later\n---\n', 'model', 'opus').text, '---\nname: a\nmodel: opus # later\n---\n');
  });
});

describe('settings form', () => {
  test('the list of fields fits the settings registry', () => {
    const types = registry.types as Record<string, string>;
    const wanted = { text: 'string', long: 'string', number: 'number', list: 'array', tools: 'array' };
    for (const f of SETTINGS_FORM.flatMap((g) => g.fields)) {
      assert.ok(isRecognised(f.key), f.key);
      for (const type of f.type === 'choice' ? f.options!.map((o) => typeof o.value) : [wanted[f.type]]) assert.ok(!types[f.key] || types[f.key] === type, f.key);
    }
    const keys = [...AGENT_FORM.flatMap((g) => g.fields.map((f) => f.key)), ''].concat(SETTINGS_FORM.flatMap((g) => g.fields.map((f) => `settings.${f.key}`)));
    assert.equal(new Set(keys).size, keys.length);
  });

  test('changes values in place, makes sections, and removes keys', () => {
    const text = '{\n  "model": "opus",\n  "permissions": { "allow": ["Read"] },\n  "cleanupPeriodDays": 30\n}\n';
    assert.equal(
      edit(SETTINGS, text, { model: '', 'permissions.defaultMode': 'plan', 'sandbox.enabled': 'false', cleanupPeriodDays: '60' }),
      '{\n  "permissions": { "allow": ["Read"], "defaultMode": "plan" },\n  "cleanupPeriodDays": 60,\n  "sandbox": {\n    "enabled": false\n  }\n}\n',
    );
    assert.equal(edit(SETTINGS, '', { claudeMdExcludes: 'a\n\n b \na' }), '{\n  "claudeMdExcludes": [\n    "a",\n    "b"\n  ]\n}\n');
  });

  test('offers only what counts in the file', () => {
    const modes = (target: FormTarget, text: string) => field(target, text, 'permissions.defaultMode').options!.map((o) => o.value);
    assert.ok(!modes(SETTINGS, '').includes('bypassPermissions'));
    assert.ok(modes(SETTINGS, '{"permissions":{"defaultMode":"auto"}}').includes('auto'));
    assert.ok(modes(USER, '').includes('bypassPermissions'));
    for (const f of buildForm(SETTINGS, '').groups.flatMap((g) => g.fields)) assert.equal(ignoredReason(f.key.split('.'), 'project', undefined), undefined);
    assert.match(problem(SETTINGS, '', 'permissions.defaultMode', 'bypassPermissions')!, /Choose/);
    const result = applyForm(USER, '', { 'permissions.defaultMode': { from: '', to: 'bypassPermissions' } });
    assert.match(('warning' in result && result.warning) || '', /stops asking/);
  });

  test('names other keys without their values', () => {
    const text = '{"$schema":"x","env":{"A":"CANARY"},"permissions":{"allow":["Bash(CANARY)"],"defaultMode":"plan"},"hooks":{},"model":"sk-abcdefghijklmnop"}';
    const form = buildForm(SETTINGS, text);
    assert.deepEqual(form.other, ['env', 'permissions.allow', 'hooks']);
    assert.ok(!/CANARY|abcdefgh/.test(JSON.stringify(form)));
    assert.ok(field(SETTINGS, text, 'model').locked);
    assert.throws(() => buildForm(SETTINGS, '{"a":1,}'), /not valid JSON/);
  });

  test('only a set of changes is accepted from the page', () => {
    assert.deepEqual({ ...readChanges({ a: { from: '', to: 'x', more: 1 } }) }, { a: { from: '', to: 'x' } });
    for (const bad of [undefined, null, 'x', [], { a: 1 }, { a: null }, { a: { from: 1, to: '' } }]) assert.equal(readChanges(bad), undefined);
    const odd = readChanges(JSON.parse('{"__proto__":{"from":"","to":"x"}}'));
    assert.throws(() => applyForm(SETTINGS, '', odd!), EditError);
  });
});

describe('with other files', () => {
  async function withFiles(files: Record<string, string>, folders: string[], run: (snapshot: Awaited<ReturnType<typeof scan>>, dir: string) => void): Promise<void> {
    const temp = tempDir();
    try {
      writeFiles(temp.dir, files);
      run(await scan(new GuardedFs(temp.dir), testRoots(temp.dir), folders.map((f) => path.join(temp.dir, f))), temp.dir);
    } finally {
      temp.remove();
    }
  }
  const files = {
    'home/.claude/settings.json': '{"model":"opus","language":"french","disableArtifact":false}',
    'p/.claude/settings.json': '{"model":"sonnet","disableArtifact":true}',
    'p/.claude/settings.local.json': '{"model":"haiku","claudeMdExcludes":["a"]}',
    'q/.claude/settings.json': '{}',
  };
  const flat = (nodes: TreeNode[]): TreeNode[] => nodes.flatMap((n) => [n, ...flat(n.children ?? [])]);

  test('notes say which file wins', async () => {
    await withFiles(files, ['p'], (snapshot, dir) => {
      const notes = (name: string, scope: FormTarget['scope']) => settingNotes(snapshot, { file: path.join(dir, name), kind: 'settings', scope });
      const project = notes('p/.claude/settings.json', 'project');
      assert.equal(project.get('model'), 'Not in effect. Local settings win: haiku');
      assert.equal(project.get('language'), 'Set in User settings: french');
      assert.match(project.get('claudeMdExcludes')!, /Combined/);
      assert.equal(notes('p/.claude/settings.local.json', 'local').get('model'), undefined);
      const user = notes('home/.claude/settings.json', 'user');
      assert.match(user.get('claudeMdExcludes')!, /Local/);
      // Any file can turn this on, so it isn't said that a value has no effect.
      assert.match(user.get('disableArtifact')!, /Project settings win: true/);
    });
    await withFiles(files, ['p', 'q'], (snapshot, dir) => {
      assert.equal(settingNotes(snapshot, { file: path.join(dir, 'home/.claude/settings.json'), kind: 'settings', scope: 'user' }).size, 0);
      assert.equal(settingNotes(snapshot, { file: path.join(dir, 'p/.claude/settings.json'), kind: 'settings', scope: 'project' }).get('language'), 'Set in User settings: french');
    });
  });

  test('offers skills once, without those in subfolders', async () => {
    const skill = '---\nname: x\ndescription: y\n---\n';
    await withFiles({ 'p/.claude/skills/b/SKILL.md': skill, 'home/.claude/skills/b/SKILL.md': skill, 'home/.claude/skills/a/SKILL.md': skill, 'p/sub/.claude/skills/c/SKILL.md': skill }, ['p'], (snapshot) => {
      assert.ok(skillNames(snapshot).length);
      assert.equal(new Set(skillNames(snapshot)).size, skillNames(snapshot).length);
      assert.ok(!skillNames(snapshot).includes('c'));
    });
  });

  test('a new file gets notes from the files that exist', async () => {
    await withFiles({ 'p/.claude/settings.local.json': '{"model":"haiku"}' }, ['p'], (snapshot, dir) => {
      const notes = settingNotes(snapshot, { file: path.join(dir, 'p/.claude/settings.json'), kind: 'settings', scope: 'project' });
      assert.equal(notes.get('model'), 'Set in Local settings: haiku. A value here would have no effect.');
    });
  });

  test('an override can be removed, and the question says what counts then', async () => {
    await withFiles(files, ['p'], (snapshot, dir) => {
      const rows = flat(buildEffective(snapshot)).filter((n) => n.edit);
      assert.equal(rows.filter((n) => n.open?.file.endsWith('settings.local.json')).length, 2);
      const local = path.join(dir, 'p/.claude/settings.local.json');
      const lens = buildLenses(snapshot, []).get(local)?.find((l) => l.key === 'model');
      assert.equal(lens?.override, true);
      assert.equal(afterRemoval(snapshot, local, lens!.range.start), 'The value from Project settings then counts: sonnet');
      const project = path.join(dir, 'p/.claude/settings.json');
      assert.equal(buildLenses(snapshot, []).get(project)?.find((l) => l.key === 'model')?.override, undefined);
      const strict = buildLenses(snapshot, []).get(project)?.find((l) => l.key === 'disableArtifact');
      assert.equal(afterRemoval(snapshot, project, strict!.range.start), 'It is also set in User settings.');
      assert.equal(afterRemoval(snapshot, project, { line: 9, character: 0 }), '');
    });
  });

  test('forms are offered for usable files only', async () => {
    const temp = fixtureDir();
    try {
      const snapshot = await scan(new GuardedFs(temp.dir), testRoots(temp.dir), ['shop', 'broken'].map((f) => path.join(temp.dir, 'work', f)));
      const forms = formFiles(snapshot);
      const names = [...forms.keys()].map((f) => path.relative(temp.dir, f).split(path.sep).join('/'));
      assert.ok(names.includes('work/shop/.claude/settings.local.json') && names.includes('home/.claude/agents/reviewer.md') && names.includes('work/broken/.claude/agents/no-description.md'));
      for (const bad of ['managed/', 'README', 'broken-yaml', '.claude.json', 'work/broken/.claude/settings.json']) assert.ok(!names.some((n) => n.includes(bad)), bad);
      for (const target of forms.values()) assert.ok(!JSON.stringify(buildForm(target, fs.readFileSync(target.file, 'utf8'), {}, settingNotes(snapshot, target))).includes('CANARY'), target.file);
      const rows = new Set(flat(buildOverview(snapshot, [])).filter((n) => n.form).map((n) => n.open?.file));
      assert.deepEqual([...rows].sort(), [...forms.keys()].sort());
      assert.ok(flat(buildEffective(snapshot)).every((n) => !n.edit || !n.open?.file.includes('managed')));
    } finally {
      temp.remove();
    }
  });
});

test('the form page never reads text as HTML, and loads nothing', () => {
  const script = fs.readFileSync(path.join(REPO, 'media', 'form.js'), 'utf8');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\b|new Function|\bfetch\b|XMLHttpRequest|WebSocket|https?:|import\s*\(/.test(script));
  assert.ok(!/url\(|@import/.test(fs.readFileSync(path.join(REPO, 'media', 'form.css'), 'utf8')));
});
