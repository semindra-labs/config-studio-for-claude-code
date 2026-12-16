import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { hookScript } from '../../src/core/check/hookScript';
import { findProblems } from '../../src/core/check/problems';
import { covers, noEffectReason, skippedReason } from '../../src/core/check/rules';
import { explain, explainableKeys } from '../../src/core/ladder';
import { buildLenses } from '../../src/core/lenses';
import { scan } from '../../src/core/scan';
import { sessions } from '../../src/core/session';
import type { ConfigSnapshot, Problem, Scope } from '../../src/core/types';
import { GuardedFs, tempDir, testRoots, writeFiles } from '../helpers';

const json = (value: unknown) => JSON.stringify(value, null, 1);
const USER = 'home/.claude/settings.json';
const PROJECT = 'p/.claude/settings.json';
const LOCAL = 'p/.claude/settings.local.json';

interface Checked {
  snapshot: ConfigSnapshot;
  problems: Problem[];
  /** "severity code file:line" */
  list: string[];
  asked: Set<string>;
  dir: string;
}

async function check(files: Record<string, string>, options: { dirs?: string[]; lookUpPaths?: boolean } = {}): Promise<Checked> {
  const temp = tempDir();
  try {
    writeFiles(temp.dir, { 'p/x': '', ...files });
    const fs = new GuardedFs(temp.dir);
    const roots = testRoots(temp.dir);
    const snapshot = await scan(fs, roots, (options.dirs ?? ['p']).map((d) => path.join(temp.dir, d)));
    const problems = await findProblems(snapshot, fs, roots, { lookUpPaths: options.lookUpPaths ?? true });
    const list = problems.map((p) => `${p.severity} ${p.code} ${path.relative(temp.dir, p.file).split(path.sep).join('/')}:${p.range.start.line + 1}`);
    return { snapshot, problems, list, asked: fs.asked, dir: temp.dir };
  } finally {
    temp.remove();
  }
}

describe('when one rule covers another', () => {
  const is = (expected: boolean, pairs: [string, string][], scopes: [Scope, Scope] = ['project', 'project']) => {
    for (const [other, allow] of pairs) {
      assert.equal(covers({ text: other, scope: scopes[0] }, { text: allow, scope: scopes[1] }), expected, `${other} over ${allow}`);
    }
  };

  test('commands', () => {
    is(true, [
      ['Bash', 'Bash(npm test)'],
      ['Bash(*)', 'Bash'],
      ['Bash(aws *)', 'Bash(aws s3 ls)'],
      ['Bash(git push *)', 'Bash(git push)'],
      ['Bash(git push *)', 'Bash(git push *)'],
      ['Bash(git push:*)', 'Bash(git push origin *)'],
      ['Bash(git *)', 'Bash(git push:*)'],
      ['Bash(ls*)', 'Bash(ls *)'],
      ['Bash(git * main)', 'Bash(git push origin main)'],
      ['PowerShell(Remove-Item *)', 'PowerShell(remove-item x)'],
    ]);
    is(false, [
      ['Bash(npm test)', 'Bash'],
      ['Bash(git push *)', 'Bash(git *)'],
      ['Bash(ls *)', 'Bash(ls*)'],
      ['Bash(ls *)', 'Bash(lsof)'],
      ['Bash(git * x *)', 'Bash(git a x)'],
      ['Bash(a*a)', 'Bash(a)'],
      ['Bash(run_in_background:true)', 'Bash(npm test)'],
      ['Bash(git push *)', 'PowerShell(git push *)'],
      ['Bash(a \\* *)', 'Bash(a \\* b)'],
    ]);
  });

  test('paths', () => {
    is(true, [
      ['Read(.env)', 'Read(./config/.env)'],
      ['Read(**/.env)', 'Read(.env)'],
      ['Read(secrets/**)', 'Read(secrets/a.txt)'],
      ['Read(~/.ssh/**)', 'Read(~/.ssh/config)'],
      ['Edit(/src/**)', 'Edit(/src/a/**)'],
      ['Read', 'Read(src/**)'],
    ]);
    is(false, [
      ['Read(.env)', 'Read(//etc/.env)'],
      ['Read(.env)', 'Read(.env.example)'],
      ['Read(secrets/**)', 'Read(secrets/../a)'],
      ['Read(secrets/**)', 'Read(**/secrets/**)'],
      ['Read(*)', 'Read(//etc/x)'],
      ['Read(.ENV)', 'Read(.env)'],
      // Accepted, but Claude Code never checks it.
      ['Write(src/**)', 'Write(src/a)'],
    ]);
    // The same text starts from ~/.claude in user settings.
    is(false, [['Edit(/src/**)', 'Edit(/src/a)']], ['user', 'project']);
    is(true, [['Edit(/src/**)', 'Edit(/src/a)']], ['project', 'local']);
  });

  test('other tools', () => {
    is(true, [
      ['mcp__github', 'mcp__github__create_issue'],
      ['mcp__github__*', 'mcp__github'],
      ['mcp__*', 'mcp__github__create_issue'],
      ['*', 'Bash(npm test)'],
      ['WebFetch(domain:*.example.com)', 'WebFetch(domain:docs.Example.com)'],
      ['Skill(deploy)', 'Skill(deploy)'],
    ]);
    is(false, [
      ['mcp__git', 'mcp__github'],
      ['mcp__github__create_issue', 'mcp__github'],
      ['WebFetch(domain:*.example.com)', 'WebFetch(domain:example.com)'],
      ['Agent(model:opus)', 'Agent(reviewer)'],
    ]);
  });
});

test('rules that Claude Code skips, as tried on the Agent SDK', () => {
  for (const text of ['Bash(', 'Bash)', 'bash(x)', 'Bash()', 'Bash(x) ', '', 'Bash(a) b', 'mcp__a__b(x)', 'Bash(:*)', 'read']) {
    assert.ok(skippedReason(text, 'allow') && skippedReason(text, 'deny'), text);
  }
  for (const text of ['*', 'B*', 'mcp__*']) assert.ok(skippedReason(text, 'allow') && !skippedReason(text, 'deny'), text);
  for (const text of ['Bash(a(b)c)', 'Foo', 'Foo(x)', 'mcp__a', 'Write(x)', 'Bash(ls:*)', 'Bash(command:x)', 'Read']) {
    assert.ok(!skippedReason(text, 'allow') && !skippedReason(text, 'deny'), text);
  }
  assert.ok(noEffectReason('Write(src/**)') && noEffectReason('Bash(command:rm *)'));
  assert.ok(!noEffectReason('Write') && !noEffectReason('Write(*)') && !noEffectReason('Edit(src/**)'));
});

describe('the script of a hook', () => {
  const dir = process.platform === 'win32' ? 'C:\\my $work\\p' : '/my $work/p';
  const script = (handler: object) => hookScript(handler, dir, path.join(dir, 'home'), process.platform as 'linux')?.file;

  test('clear cases', () => {
    const file = path.join(dir, 'h.sh');
    for (const command of ['"$CLAUDE_PROJECT_DIR"/h.sh', '"${CLAUDE_PROJECT_DIR}/h.sh" --fast', 'bash $CLAUDE_PROJECT_DIR/h.sh', './h.sh', 'sh h.sh']) {
      assert.equal(script({ command }), file, command);
    }
    assert.equal(script({ command: 'node', args: ['${CLAUDE_PROJECT_DIR}/h.sh', '$x'] }), file);
    assert.equal(script({ command: '~/h.sh' }), path.join(dir, 'home', 'h.sh'));
  });

  test('anything unclear is left alone', () => {
    const unclear = ['prettier --write x.js', 'a.sh', 'cat x | ./h.sh', '$HOME/h.sh', './h.sh && x', '$(which x)/h.sh', 'node -e x.js', './h', 'A=1 ./h.sh', "'$CLAUDE_PROJECT_DIR/h.sh'", '"./h.sh', ''];
    if (process.platform === 'win32') unclear.push('//server/share/h.sh', '/c/tools/h.sh');
    for (const command of unclear) assert.equal(script({ command }), undefined, command);
    assert.equal(script({ command: './h.sh', shell: 'powershell' }), undefined);
    assert.equal(script({ command: 'node', args: ['$CLAUDE_PROJECT_DIR/h.js'] }), undefined);
    assert.equal(script({ type: 'http', url: 'https://x' }), undefined);
  });
});

describe('problems', () => {
  test('a clean setup has none', async () => {
    const { list } = await check({
      [USER]: json({ model: 'opus', brandNew: 1, permissions: { allow: ['Bash(npm test)'], deny: ['Read(.env)'] } }),
      'p/.claude/agents/a.md': '---\nname: a\ndescription: x\n---\n',
      'home/.claude/agents/README.md': '# Notes',
    });
    assert.deepEqual(list, []);
  });

  test('a trailing comma is reported once, at the comma', async () => {
    const { list, problems } = await check({ [PROJECT]: '{\n "permissions": { "allow": ["Bash(x)",] },\n "hooks": {},\n}' });
    assert.deepEqual(list, [`error strict-json ${PROJECT}:2`, `error strict-json ${PROJECT}:3`]);
    assert.match(problems[1]!.message, /^Trailing comma.*skips this whole file/);
    assert.equal(problems[1]!.range.start.character, 12);
  });

  test('a value of the wrong type drops the file, except in managed settings', async () => {
    const wrong = json({ model: 'x', sandbox: { enabled: 'CANARY' } });
    const { list, problems, snapshot } = await check({ [USER]: wrong, 'managed/managed-settings.json': wrong });
    assert.deepEqual(list, ['warning wrong-type managed/managed-settings.json:4', `error wrong-type ${USER}:4`]);
    assert.match(problems[1]!.message, /"sandbox.enabled" must be true or false/);
    assert.ok(!JSON.stringify(problems).includes('CANARY'));
    assert.deepEqual(sessions(snapshot)[0]!.layers.map((l) => l.scope), ['managed']);
  });

  test('missing required fields', async () => {
    const hooks = {
      Stop: [{ hooks: [{ type: 'command' }, { type: 'prompt', prompt: 'x' }, { type: 'future' }, { command: 'x' }] }, { matcher: 'x' }],
      Stopp: [{ hooks: [{ type: 'command', command: 'x' }] }],
    };
    const { list } = await check({
      'p/.claude/agents/a.md': '---\nname: a\n---\n',
      'p/.claude/agents/b.md': '---\ndescription: b\n---\n',
      'p/.claude/agents/c.md': '---\nname: c\ndescription: Use when: x\n---\n',
      'p/.claude/skills/s/SKILL.md': '---\ndescription: [x\n---\n',
      'p/.mcp.json': json({ mcpServers: { a: { url: 'https://x' }, b: {}, c: { type: 'http' }, d: { command: 'x' }, e: { type: 'future' } } }),
      [PROJECT]: json({ hooks }),
    });
    const count = (text: string) => list.filter((l) => l.startsWith(text)).length;
    assert.equal(count('error missing-field p/.claude/agents/a.md'), 1);
    assert.equal(count('info missing-field p/.claude/agents/b.md'), 1);
    assert.equal(count('error yaml-syntax p/.claude/agents/c.md'), 1);
    assert.ok(count('warning yaml-syntax p/.claude/skills/s/SKILL.md') >= 1);
    assert.equal(count('error missing-field p/.mcp.json'), 3);
    assert.equal(count(`error missing-field ${PROJECT}`), 2);
    assert.equal(count(`warning hook-shape ${PROJECT}`), 1);
    assert.equal(count(`info unrecognised-event ${PROJECT}`), 1);
  });

  test('allow rules that another rule beats', async () => {
    const { problems } = await check({
      'managed/managed-settings.json': json({ permissions: { deny: ['Bash(git push *)'] } }),
      [USER]: json({ permissions: { allow: ['Bash(git push origin main)', 'Bash(npm publish)', 'Bash(ls)'] } }),
      [PROJECT]: json({ permissions: { ask: ['Bash(npm publish *)', 'Bash(git push *)'] } }),
    });
    assert.deepEqual(problems.map((p) => p.message), [
      'This allow rule never applies. The deny rule Bash(git push *) in Managed settings blocks it.',
      'Claude Code still asks. The ask rule Bash(npm publish *) in Project settings is checked before this allow rule.',
    ]);
    assert.match(problems[0]!.related!.file, /managed-settings\.json$/);
  });

  test('path rules are left alone when there is an exception', async () => {
    const files = (deny: string[]) => ({ [PROJECT]: json({ permissions: { allow: ['Read(secrets/a)'], deny } }) });
    assert.equal((await check(files(['Read(secrets/**)']))).list.length, 1);
    assert.equal((await check(files(['Read(secrets/**)', 'Read(!secrets/a)']))).list.length, 0);
  });

  test('settings in a file where they do not count, and rules that wait for trust', async () => {
    const { list, problems } = await check({
      'home/.claude.json': '{}',
      [PROJECT]: json({ permissions: { defaultMode: 'bypassPermissions', allow: ['Bash(a)', 'Bash(b)'] } }),
    });
    assert.deepEqual(list, [`warning scope-ignored ${PROJECT}:3`, `info needs-trust ${PROJECT}:4`]);
    assert.match(problems[1]!.message, /^These 2 allow rules apply once you trust/);
  });

  test('names used twice say which one wins', async () => {
    const agent = '---\nname: a\ndescription: x\n---\n';
    const { problems, list } = await check({
      'home/.claude/agents/a.md': agent,
      'p/.claude/agents/a.md': agent,
      'home/.claude/skills/s/SKILL.md': '',
      'p/.claude/skills/s/SKILL.md': '',
      'p/.claude/commands/s.md': '',
      'p/.claude/agents/x.md': agent.replace('name: a', 'name: x'),
      'p/.claude/agents/deep/y.md': agent.replace('name: a', 'name: x'),
    });
    assert.deepEqual(list.sort(), [
      'info duplicate-name home/.claude/skills/s/SKILL.md:1',
      'info duplicate-name p/.claude/agents/a.md:2',
      'warning duplicate-name home/.claude/agents/a.md:2',
      'warning duplicate-name p/.claude/agents/deep/y.md:2',
      'warning duplicate-name p/.claude/agents/x.md:2',
      'warning duplicate-name p/.claude/commands/s.md:1',
      'warning duplicate-name p/.claude/skills/s/SKILL.md:1',
    ]);
    const text = (file: string) => problems.find((p) => p.file.endsWith(path.normalize(file)))!.message;
    assert.equal(text('home/.claude/agents/a.md'), 'This agent isn\'t used here. "a" in Project wins.');
    assert.equal(text('p/.claude/skills/s/SKILL.md'), 'This skill isn\'t used here. "s" in User wins.');
    assert.match(text('p/.claude/agents/x.md'), /which one isn't documented/);
  });

  test('missing hook scripts, unless the folder is not trusted', async () => {
    const hook = (command: string) => json({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } });
    const files = { [PROJECT]: hook('"$CLAUDE_PROJECT_DIR"/.claude/gone.sh'), [LOCAL]: hook('./x.sh'), [USER]: hook('"$CLAUDE_PROJECT_DIR"/u.sh'), 'q/u.sh': '' };
    const places = (list: string[]) => list.map((l) => l.replace(/:\d+$/, '')).sort();
    assert.deepEqual(places((await check(files)).list), [`error hook-script ${PROJECT}`, `warning hook-script ${LOCAL}`, `warning hook-script ${USER}`].sort());
    // A user hook that works in one of the open folders is fine.
    assert.ok(!(await check(files, { dirs: ['p', 'q'] })).list.some((l) => l.includes(USER)));
    const untrusted = await check(files, { lookUpPaths: false });
    assert.deepEqual(untrusted.list, []);
    assert.ok(![...untrusted.asked].some((f) => f.endsWith('gone.sh')));
  });

  test('a problem in a shared file is listed once with several folders open', async () => {
    const { list } = await check({ 'q/x': '', [USER]: json({ permissions: { allow: ['Bash(a)'], deny: ['Bash(a)'] } }) }, { dirs: ['p', 'q'] });
    assert.deepEqual(list, [`warning rule-conflict ${USER}:4`]);
  });
});

describe('where a value comes from', () => {
  const files = {
    [USER]: json({ model: 'opus', env: { API_KEY: 'CANARY' }, permissions: { allow: ['Bash(a)'] } }),
    [PROJECT]: json({ model: 'sonnet', env: { API_KEY: 'CANARY2' }, permissions: { defaultMode: 'auto', allow: ['Bash(b)', 'bash(c)'] } }),
    [LOCAL]: json({ model: 'haiku' }),
  };

  test('lists every level, and is honest about the command line', async () => {
    const session = sessions((await check(files)).snapshot)[0]!;
    const model = explain(session, 'model')!;
    assert.equal(model.result, 'haiku');
    assert.deepEqual(model.steps.map((s) => `${s.label}: ${s.description}`), [
      'Local: haiku · In effect',
      'Project: sonnet · Overridden',
      'User: opus · Overridden',
      'Managed: Not set',
      'Command line: Not visible',
    ]);
    const rules = explain(session, 'permissions.allow')!;
    assert.equal(rules.result, '2 rules');
    assert.deepEqual(rules.entries.map((e) => `${e.label}: ${e.description}`), ['Bash(b): Project', 'bash(c): Project · Ignored', 'Bash(a): User']);
    assert.ok(explainableKeys(session).some((k) => k.key === 'env.API_KEY'));
    assert.ok(!JSON.stringify(explainableKeys(session).map((k) => explain(session, k.key))).includes('CANARY'));
  });

  test('a file with errors shows as skipped', async () => {
    const session = sessions((await check({ ...files, [LOCAL]: '{"model": "haiku",}' })).snapshot)[0]!;
    const model = explain(session, 'model')!;
    assert.equal(model.result, 'sonnet');
    assert.deepEqual(model.steps.slice(0, 2).map((s) => `${s.label}: ${s.description}`), ['Project: sonnet · In effect', 'Local: File skipped because of an error']);
  });

  test('lines above values in files', async () => {
    const { snapshot, problems, dir } = await check(files);
    const lenses = buildLenses(snapshot, problems);
    const titles = (file: string) => (lenses.get(path.join(dir, file)) ?? []).map((l) => l.title);
    assert.deepEqual(titles(PROJECT), ['Overridden by Local: haiku', 'In effect. Overrides User', 'Ignored in Project settings', 'Combined with 1 rule from User']);
    assert.deepEqual(titles(LOCAL), ['In effect. Overrides Project, User']);
    assert.ok(!JSON.stringify([...lenses]).includes('CANARY'));

    const broken = await check({ ...files, [PROJECT]: `${files[PROJECT].slice(0, -1)},}` });
    const list = buildLenses(broken.snapshot, broken.problems).get(path.join(broken.dir, PROJECT))!;
    assert.deepEqual(list.map((l) => l.title), ['Nothing in this file counts until its errors are fixed']);
  });

  test('with several folders open, user files get no lines that hold for one folder only', async () => {
    const { snapshot, problems, dir } = await check({ ...files, 'q/x': '' }, { dirs: ['p', 'q'] });
    const lenses = buildLenses(snapshot, problems);
    assert.equal(lenses.get(path.join(dir, USER)), undefined);
    assert.ok(lenses.get(path.join(dir, PROJECT)));
  });
});
