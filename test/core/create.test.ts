import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { hookScript, replaceScript } from '../../src/core/check/hookScript';
import { findProblems } from '../../src/core/check/problems';
import { completeTools } from '../../src/core/completeTools';
import { nameProblem, newAgent, newScript, newServer, newSkill, serverNameProblem } from '../../src/core/edit/create';
import { quoteValue, setField, yamlText } from '../../src/core/edit/frontmatterEdit';
import { addHook, EditError, setValue } from '../../src/core/edit/jsonEdit';
import { maskFile } from '../../src/core/edit/preview';
import { ConfigWriter, editable } from '../../src/core/edit/writer';
import { parseFrontmatter } from '../../src/core/parse/frontmatter';
import { getString } from '../../src/core/parse/node';
import { matcherProblem } from '../../src/core/registry/hookEvents';
import { scan } from '../../src/core/scan';
import type { Platform } from '../../src/core/roots';
import { find, GuardedFs, tempDir, testRoots, writeFiles } from '../helpers';

const platform = process.platform as Platform;

describe('new files', () => {
  test('a new agent and skill load without problems', async () => {
    const temp = tempDir();
    try {
      const dir = path.join(temp.dir, 'p');
      const agent = newAgent(path.join(dir, '.claude'), 'code-reviewer', 'Use when: code changed # always', ['Read', 'mcp__github__*']);
      const skill = newSkill(path.join(dir, '.claude'), 'notes', '"Quoted" text');
      const writer = new ConfigWriter(path.join(temp.dir, 'backups'));
      await writer.apply([agent, skill].map(({ file, text }) => ({ file, before: undefined, after: text })));
      const files = new GuardedFs(temp.dir);
      const snapshot = await scan(files, testRoots(temp.dir), [dir]);
      const [project] = snapshot.projects;
      assert.equal(find(project!, 'agent', 'code-reviewer').detail, 'Use when: code changed # always');
      assert.equal(find(project!, 'skill', 'notes').detail, '"Quoted" text');
      assert.deepEqual(await findProblems(snapshot, files, testRoots(temp.dir), { lookUpPaths: true }), []);
    } finally {
      temp.remove();
    }
  });

  test('names', () => {
    for (const name of ['a', 'code-reviewer', 'v2']) assert.equal(nameProblem('agent', name), undefined, name);
    for (const name of ['A', 'a b', '-a', 'a--b', '../x', 'a/b', 'con', 'x'.repeat(65)]) assert.ok(nameProblem('agent', name), name);
    assert.ok(nameProblem('skill', 'synced'));
    assert.equal(serverNameProblem('My_server-1'), undefined);
    for (const name of ['a b', 'workspace', 'a__b']) assert.ok(serverNameProblem(name), name);
  });

  test('servers', () => {
    assert.deepEqual(newServer('stdio', 'npx -y @playwright/mcp "a b"'), { server: { command: 'npx', args: ['-y', '@playwright/mcp', 'a b'] } });
    assert.deepEqual(newServer('stdio', ' server '), { server: { command: 'server' } });
    assert.deepEqual(newServer('http', 'https://x.example/mcp'), { server: { type: 'http', url: 'https://x.example/mcp' } });
    assert.deepEqual(newServer('sse', '${URL:-https://x}/mcp'), { server: { type: 'sse', url: '${URL:-https://x}/mcp' } });
    for (const bad of ['a | b', 'C:\\x\\y.exe', 'A=1 b']) assert.ok('problem' in newServer('stdio', bad), bad);
    for (const bad of ['x.example', 'file:///x', 'https://', 'https://a b']) assert.ok('problem' in newServer('http', bad), bad);
  });
});

describe('hooks', () => {
  const handler = (command: string) => ({ type: 'command', command });

  test('joins a group with the same matcher', () => {
    const start = '{\n  "hooks": {\n    "PreToolUse": [\n      {\n        "matcher": "Bash",\n        "hooks": [\n          { "type": "command", "command": "a" }\n        ]\n      }\n    ]\n  }\n}\n';
    assert.equal(addHook(start, 'PreToolUse', 'Bash', handler('b')).text, start.replace('"a" }', '"a" },\n          { "type": "command", "command": "b" }'));
    assert.equal(addHook(start, 'PreToolUse', 'Bash', handler('a')).changed, false);
    const parsed = (text: string) => (JSON.parse(text) as { hooks: unknown }).hooks;
    const first = { matcher: 'Bash', hooks: [handler('a')] };
    assert.deepEqual(parsed(addHook(start, 'PreToolUse', '', handler('b')).text), { PreToolUse: [first, { hooks: [handler('b')] }] });
    assert.deepEqual(parsed(addHook(start, 'Stop', '', handler('b')).text), { PreToolUse: [first], Stop: [{ hooks: [handler('b')] }] });
  });

  test('one-line files stay on one line', () => {
    assert.equal(setValue('{"mcpServers":{"a":{"command":"x"}}}', ['mcpServers', 'b'], { command: 'y', args: ['[ 1 ]', ' ]'] }).text, '{"mcpServers":{"a":{"command":"x"}, "b": { "command": "y", "args": ["[ 1 ]", " ]"] }}}');
  });

  test('matchers', () => {
    for (const ok of ['', '*', 'Bash', 'Edit|Write', 'mcp__a__.*', 'mcp__a__b', '^Notebook']) assert.equal(matcherProblem('PreToolUse', ok), undefined, ok);
    assert.match(matcherProblem('PreToolUse', 'Bash|mcp__my-server')!, /mcp__my-server__\.\*/);
    assert.ok(matcherProblem('PreToolUse', '(Edit'));
    assert.equal(matcherProblem('FileChanged', 'a(.txt'), undefined);
  });

  test('another script can be chosen', () => {
    const dir = path.resolve('/work/my shop');
    const home = path.resolve('/home/me');
    const inside = path.join(dir, '.claude', 'hooks', 'new one.sh');
    const replace = (h: object, file = inside, variable = true) => replaceScript(h, file, dir, variable, home, platform);
    assert.deepEqual(replace(handler('"$CLAUDE_PROJECT_DIR"/old.sh --fast "x y"')), { path: ['command'], value: '"${CLAUDE_PROJECT_DIR}/.claude/hooks/new one.sh" --fast "x y"' });
    assert.deepEqual(replace(handler('  node ./old.js  ')), { path: ['command'], value: '  node "${CLAUDE_PROJECT_DIR}/.claude/hooks/new one.sh"  ' });
    assert.deepEqual(replace({ command: 'node', args: ['${CLAUDE_PROJECT_DIR}/old.js', 'a'] }), { path: ['args', '0'], value: '${CLAUDE_PROJECT_DIR}/.claude/hooks/new one.sh' });
    assert.deepEqual(replace({ command: '${CLAUDE_PROJECT_DIR}/old.sh', args: [] })?.path, ['command']);
    const outside = path.join(home, 'x.sh');
    for (const [file, variable] of [[outside, true], [inside, false]] as const) {
      const change = replace(handler('~/old.sh'), file, variable)!;
      assert.ok(!change.value.includes('CLAUDE_PROJECT_DIR'));
      assert.equal(hookScript(handler(change.value), dir, home, platform)?.file, file);
    }
    for (const bad of ['a$b.sh', 'a`b.sh', 'noextension']) assert.equal(replace(handler('./old.sh'), path.join(dir, bad)), undefined, bad);
    assert.equal(replace(handler('a | b')), undefined);
  });

  test('a missing script is reported with its place, and can be made', async () => {
    const temp = tempDir();
    try {
      const dir = path.join(temp.dir, 'p');
      writeFiles(dir, { '.claude/settings.json': JSON.stringify({ hooks: { Stop: [{ hooks: [handler('"$CLAUDE_PROJECT_DIR"/.claude/hooks/a.sh')] }] } }) });
      const check = async () => {
        const files = new GuardedFs(temp.dir);
        return findProblems(await scan(files, testRoots(temp.dir), [dir]), files, testRoots(temp.dir), { lookUpPaths: true });
      };
      const [problem] = await check();
      const file = path.join(dir, '.claude', 'hooks', 'a.sh');
      assert.deepEqual(problem?.script, { file, project: dir });
      await new ConfigWriter(path.join(temp.dir, 'b')).apply([{ file, before: undefined, after: newScript(file)! }]);
      if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o111, 0o111);
      assert.deepEqual(await check(), []);
    } finally {
      temp.remove();
    }
  });
});

describe('editing the block at the top', () => {
  test('sets a field and keeps the rest', () => {
    const text = '---\r\nname: a # note\r\ntools: [Read]\r\n---\r\n\r\nBody ---\r\n';
    assert.equal(setField(text, 'description', 'When: x').text, text.replace('# note\r\n', '# note\r\ndescription: "When: x"\r\n'));
    assert.equal(setField(text, 'name', 'b').text, text.replace('name: a', 'name: b'));
    assert.equal(setField('---\ndescription: x\n---\n', 'name', 'a').text, '---\nname: a\ndescription: x\n---\n');
    assert.equal(setField('---\nname: a\ndescription:\n---\n', 'description', 'x').text, '---\nname: a\ndescription: x\n---\n');
    assert.equal(setField('---\nname: a\ndescription: ""\n---\n', 'description', 'x').text, '---\nname: a\ndescription: x\n---\n');
    assert.equal(setField('---\n---\nBody', 'name', 'a').text, '---\nname: a\n---\nBody');
    for (const bad of ['Body', '---\nname: "a\n---\n', '---\n- a\n---\n']) assert.throws(() => setField(bad, 'name', 'x'), EditError, bad);
  });

  test('quotes only what YAML misreads', () => {
    const fix = (line: string) => quoteValue(`---\nname: a\n${line}\n---\n`, 2)?.text.split('\n')[2];
    assert.equal(fix('description: Use when: x'), 'description: "Use when: x"');
    assert.equal(fix('paths: *.ts'), 'paths: "*.ts"');
    assert.equal(fix('description: fine'), undefined);
    assert.equal(fix('description: "open'), undefined);
    assert.equal(fix('description: a: b # c'), undefined);
    assert.equal(quoteValue('---\npaths:\n  - *.ts\n---\n', 2)?.text, '---\npaths:\n  - "*.ts"\n---\n');
    // The problem is reported on the line that gets the quotes.
    const [issue] = parseFrontmatter('---\nname: a\ndescription: Use when: x\n---\n').issues;
    assert.equal(issue?.range.start.line, 2);
  });

  test('any text survives', () => {
    const parts = ['a', ' ', ':', '#', '"', "'", '\\', '-', '*', '&', '!', '%', '@', '`', '{', '}', '[', ']', ',', '|', '>', '?', 'é', '1', '~', 'true', '\t'];
    let seed = 3;
    const random = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % n;
    for (let n = 0; n < 5000; n++) {
      const value = Array.from({ length: 1 + random(7) }, () => parts[random(parts.length)]).join('').trim() || 'x';
      const { root } = parseFrontmatter(`---\nk: ${yamlText(value)}\n---\n`);
      assert.equal(getString(root, 'k'), value);
      assert.ok(setField('---\nname: a\n---\nBody', 'description', value).text.endsWith('\n---\nBody'), value);
    }
  });
});

test('tool names are offered only where they belong', () => {
  const at = (text: string) => {
    const lines = text.split('\n');
    const line = lines.findIndex((l) => l.includes('^'));
    const character = lines[line]!.indexOf('^');
    lines[line] = lines[line]!.replace('^', '');
    const found = completeTools(lines, { line, character }, ['github', 'has space']);
    return found && { typed: lines[line]!.slice(found.start, character), names: found.tools.map((t) => t.name) };
  };
  const first = at('---\ntools: Read, Gr^\n---');
  assert.equal(first?.typed, 'Gr');
  assert.ok(first?.names.includes('Grep') && first.names.includes('mcp__github__*') && !first.names.includes('Read'));
  assert.ok(!first?.names.some((n) => n.includes('has space')));
  const list = at('---\nname: a\ndisallowedTools:\n  - Bash\n  - ^\n  - Edit\n---');
  assert.ok(list && !list.names.includes('Bash') && !list.names.includes('Edit') && list.names.includes('Write'));
  assert.ok(at('---\nallowed-tools: [^\n---'));
  for (const no of ['tools: ^', '---\nname: ^\n---', '---\ntools: Bash(git ^\n---', '---\ntools: Read\n---\ntools: ^', '---\nto^ols: Read\n---', '---\ntools: Read # ^\n---', '---\nskills:\n  - ^\n---']) assert.equal(at(no), undefined, no);
});

test('previews of Markdown files mask secrets', () => {
  const text = '---\nname: a\nmcpServers:\n  x:\n    env:\n      KEY: CANARY-1\n---\ncurl -H "Authorization: CANARY-2"\n';
  const shown = maskFile(text, false);
  assert.ok(!shown.text.includes('CANARY') && shown.text.includes('name: a'));
  assert.notEqual(maskFile(text.replace('CANARY-2', 'CANARY-3'), false).hidden, shown.hidden);
  assert.equal(maskFile(text.replace('name: a', 'name: b'), false).hidden, shown.hidden);
});

test('which files can be written', async () => {
  const root = path.resolve('/x/.claude');
  const kind = (...parts: string[]) => editable(path.join(root, ...parts));
  assert.deepEqual([kind('settings.json'), kind('..', '.mcp.json'), kind('agents', 'b', 'a.md'), kind('skills', 'a', 'SKILL.md'), kind('rules', 'a.md'), kind('hooks', 'a.sh')], ['json', 'json', 'markdown', 'markdown', 'markdown', 'script']);
  for (const no of ['.claude.json', 'CLAUDE.md', 'skills/a/notes.md', 'skills/SKILL.md', 'a.txt', '.env', 'managed-settings.json', 'managed-mcp.json']) assert.equal(kind(no), undefined, no);
  const temp = tempDir();
  try {
    writeFiles(temp.dir, { 'a.sh': 'old' });
    const file = path.join(temp.dir, 'a.sh');
    await assert.rejects(new ConfigWriter(path.join(temp.dir, 'b')).apply([{ file, before: 'old', after: 'new' }]), EditError);
    assert.equal(fs.readFileSync(file, 'utf8'), 'old');
  } finally {
    temp.remove();
  }
});
