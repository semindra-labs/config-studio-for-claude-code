import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { settingsFileFor } from '../../src/core/discover/settings';
import { addToList, EditError, pathAt, removeHook, removeTrailingComma, removeValue, setValue } from '../../src/core/edit/jsonEdit';
import { maskFile } from '../../src/core/edit/preview';
import { MASK } from '../../src/core/redact';
import { ConfigWriter } from '../../src/core/edit/writer';
import { GuardedFs, tempDir, testRoots, writeFiles } from '../helpers';

describe('editing JSON', () => {
  const ALLOW = ['permissions', 'allow'];

  test('adding keeps the way the file is written', () => {
    const cases: [string, string][] = [
      ['', '{\n  "permissions": {\n    "allow": [\n      "new"\n    ]\n  }\n}\n'],
      ['{ "permissions": { "allow": ["a"] } }', '{ "permissions": { "allow": ["a", "new"] } }'],
      ['{\n\t"permissions": {\n\t\t"allow": [\n\t\t\t"a"\n\t\t]\n\t}\n}\n', '{\n\t"permissions": {\n\t\t"allow": [\n\t\t\t"a",\n\t\t\t"new"\n\t\t]\n\t}\n}\n'],
      ['{\r\n    "model":   "x"\r\n}', '{\r\n    "model":   "x",\r\n    "permissions": {\r\n        "allow": [\r\n            "new"\r\n        ]\r\n    }\r\n}'],
      ['{\n  "permissions": { "allow": [] },\n  "z": [1,2]\n}', '{\n  "permissions": { "allow": [\n    "new"\n  ] },\n  "z": [1,2]\n}'],
    ];
    for (const [before, after] of cases) assert.equal(addToList(before, ALLOW, 'new').text, after);
    assert.equal(addToList('{"permissions":{"allow":["new"]}}', ALLOW, 'new').changed, false);
  });

  test('removing takes one comma and nothing else', () => {
    const text = '{\n  "a": ["x", "y", "z"],\n  "b": 1,\n  "c": {\n    "d": true\n  }\n}\n';
    assert.equal(removeValue(text, ['a', 2]).text, text.replace(', "z"', ''));
    assert.equal(removeValue(text, ['a', 0]).text, text.replace('"x", ', ''));
    assert.equal(removeValue(text, ['b']).text, text.replace('  "b": 1,\n', ''));
    assert.equal(removeValue(text, ['c', 'd']).text, text.replace('{\n    "d": true\n  }', '{}'));
    assert.equal(removeValue(text, ['c']).text, '{\n  "a": ["x", "y", "z"],\n  "b": 1\n}\n');
  });

  test('a hook takes its empty groups with it', () => {
    const hook = (command: string) => ({ type: 'command', command });
    const run = (hooks: object, place: (string | number)[]) => JSON.parse(removeHook(JSON.stringify({ model: 'x', hooks }), place).text) as object;
    assert.deepEqual(run({ Stop: [{ hooks: [hook('a')] }] }, ['hooks', 'Stop', 0, 'hooks', 0]), { model: 'x' });
    assert.deepEqual(run({ Stop: [{ hooks: [hook('a'), hook('b')] }] }, ['hooks', 'Stop', 0, 'hooks', 0]), { model: 'x', hooks: { Stop: [{ hooks: [hook('b')] }] } });
    const two = { Stop: [{ matcher: 'm', hooks: [hook('a')] }, { hooks: [hook('b')] }], Setup: [] };
    assert.deepEqual(run(two, ['hooks', 'Stop', 0, 'hooks', 0]), { model: 'x', hooks: { Stop: [{ hooks: [hook('b')] }], Setup: [] } });
  });

  test('finds a place from a line and column', () => {
    const text = '{\r\n  "permissions": { "allow": ["a", "b"] },\r\n  "model": "x"\r\n}';
    assert.deepEqual(pathAt(text, { line: 1, character: text.split('\r\n')[1]!.indexOf('"b"') }), ['permissions', 'allow', 1]);
    assert.deepEqual(pathAt(text, { line: 2, character: 2 }), ['model']);
    assert.deepEqual(pathAt(text, { line: 0, character: 0 }), []);
  });

  test('refuses files it could get wrong', () => {
    for (const text of ['{"a":1,}', '{"a":1,"a":2}', '[]', '{"permissions":{"allow":"x"}}', '{"sandbox":{"enabled":"x"}}']) {
      assert.throws(() => addToList(text, ALLOW, 'new'), EditError, text);
    }
    assert.throws(() => removeValue('{"a":[1]}', ['a', 1]), EditError);
  });

  test('trailing commas go one at a time', () => {
    const text = '{\n "a": [1,],\n "b": 2,\n}';
    const once = removeTrailingComma(text, { line: 1, character: 8 }).text;
    assert.equal(once, '{\n "a": [1],\n "b": 2,\n}');
    assert.equal(removeTrailingComma(once, { line: 2, character: 7 }).text, '{\n "a": [1],\n "b": 2\n}');
    assert.throws(() => removeTrailingComma(text, { line: 2, character: 1 }), EditError);
  });

  test('3000 random edits give the expected value and leave the rest of the text alone', () => {
    let seed = 7;
    const random = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % n;
    const value = (depth: number): unknown => {
      const kind = random(depth > 2 ? 3 : 5);
      if (kind === 3) return Array.from({ length: random(4) }, () => value(depth + 1));
      if (kind === 4) return Object.fromEntries(Array.from({ length: random(4) }, (_, n) => [`k${n}`, value(depth + 1)]));
      return [`t,]}"\\ ${random(99)}`, random(99), true][kind];
    };
    for (let n = 0; n < 3000; n++) {
      const root: Record<string, unknown> = { one: value(0), two: value(0), list: Array.from({ length: random(4) }, (_, i) => `i${i}`) };
      const text = JSON.stringify(root, null, [0, 2, '\t'][random(3)]).split('\n').join(random(2) ? '\n' : '\r\n');
      const key = ['one', 'two', 'list'][random(3)]!;
      const removed = removeValue(text, [key]).text;
      const { [key]: _, ...rest } = root;
      assert.deepEqual(JSON.parse(removed), rest);
      const added = addToList(text, ['list'], 'new').text;
      assert.deepEqual(JSON.parse(added), { ...root, list: [...(root.list as string[]), 'new'] });
      assert.ok(added.startsWith(text.slice(0, text.lastIndexOf('"list"'))));
      const set = setValue(text, ['deep', 'er'], value(1));
      assert.ok(set.text.startsWith(text.trimEnd().slice(0, -1).trimEnd()));
    }
  });
});

test('the preview masks secrets and keeps everything else', () => {
  const text = '{\r\n  "model": "x",\r\n  "env": { "A": "CANARY-1" },\r\n  "hooks": { "Stop": [{ "hooks": [{ "type": "http", "headers": { "X": "CANARY-2" } }] }] }\r\n}';
  const { text: shown, hidden } = maskFile(text);
  assert.equal(shown, text.replace(/CANARY-\d/g, MASK));
  // A change that only touches a secret can't be seen, so it is reported.
  assert.notEqual(maskFile(text.replace('CANARY-1', 'CANARY-3')).hidden, hidden);
  assert.equal(maskFile(text.replace('"x"', '"y"')).hidden, hidden);
  assert.ok(!maskFile('{ "env": { "A": "CANARY-1" }, "b": "--token CANARY-4",, }').text.includes('CANARY'));
});

describe('writing', () => {
  async function inTemp(run: (dir: string, writer: ConfigWriter, file: string) => Promise<void>): Promise<void> {
    const temp = tempDir();
    try {
      const file = path.join(temp.dir, 'p', '.claude', 'settings.json');
      await run(temp.dir, new ConfigWriter(path.join(temp.dir, 'backups')), file);
    } finally {
      temp.remove();
    }
  }
  const rest = (file: string) => fs.readdirSync(path.dirname(file));

  test('saves a copy, writes, and can be put back', async () => {
    await inTemp(async (dir, writer, file) => {
      writeFiles(dir, { 'p/.claude/settings.json': '\ufeff{"a":1}' });
      const before = await writer.read(file);
      assert.equal(before, '{"a":1}');
      await writer.apply([{ file, before, after: '{"a":2}' }]);
      assert.equal(fs.readFileSync(file, 'utf8'), '\ufeff{"a":2}');
      assert.deepEqual(rest(file), ['settings.json']);
      assert.deepEqual((await writer.backups()).map((b) => [b.file, b.text]), [[file, '{"a":1}']]);
    });
  });

  test('makes a new file and its folder', async () => {
    await inTemp(async (_dir, writer, file) => {
      assert.equal(await writer.read(file), undefined);
      await writer.apply([{ file, before: undefined, after: '{}' }]);
      assert.equal(fs.readFileSync(file, 'utf8'), '{}');
      assert.deepEqual(await writer.backups(), []);
    });
  });

  test('writes nothing when any file changed since the preview', async () => {
    await inTemp(async (dir, writer, file) => {
      writeFiles(dir, { 'p/.claude/settings.json': 'new', 'q/settings.json': 'same' });
      const other = path.join(dir, 'q', 'settings.json');
      await assert.rejects(writer.apply([{ file: other, before: 'same', after: 'x' }, { file, before: 'old', after: 'x' }]), EditError);
      await assert.rejects(writer.apply([{ file, before: undefined, after: 'x' }]), EditError);
      assert.equal(fs.readFileSync(other, 'utf8'), 'same');
      assert.equal(fs.readFileSync(file, 'utf8'), 'new');
    });
  });

  test('only touches settings files', async () => {
    await inTemp(async (dir, writer) => {
      for (const name of ['.claude.json', 'x.json', 'managed-settings.json', '.env']) {
        await assert.rejects(writer.apply([{ file: path.join(dir, name), before: undefined, after: 'x' }]), EditError);
      }
      await assert.rejects(writer.read('settings.json'), EditError);
      assert.deepEqual(fs.readdirSync(dir), []);
    });
  });

  test('keeps the last 20 copies of a file', async () => {
    await inTemp(async (dir, writer, file) => {
      writeFiles(dir, { 'p/.claude/settings.json': '0' });
      for (let n = 0; n < 23; n++) {
        await writer.apply([{ file, before: String(n), after: String(n + 1) }]);
        await new Promise((r) => setTimeout(r, 2));
      }
      const texts = (await writer.backups()).map((b) => b.text);
      assert.equal(texts.length, 20);
      assert.equal(texts[0], '22');
    });
  });

  test('keeps a link, and changes the file behind it', async (t) => {
    await inTemp(async (dir, writer, file) => {
      // A linked folder works on Windows without extra rights.
      writeFiles(dir, { 'dotfiles/settings.json': 'a', 'p/x': '' });
      try {
        fs.symlinkSync(path.join(dir, 'dotfiles'), path.dirname(file), 'junction');
      } catch {
        return t.skip('links are not allowed here');
      }
      await writer.apply([{ file, before: 'a', after: 'b' }]);
      assert.ok(fs.lstatSync(path.dirname(file)).isSymbolicLink());
      assert.equal(fs.readFileSync(path.join(dir, 'dotfiles', 'settings.json'), 'utf8'), 'b');
    });
  });

  test('knows where each settings file goes', async () => {
    await inTemp(async (dir) => {
      writeFiles(dir, { 'p/x': '', 'home/x': '' });
      const at = (scope: 'project' | 'local', folder: string) => settingsFileFor(new GuardedFs(dir), testRoots(dir), scope, path.join(dir, folder));
      assert.equal(await at('project', 'p'), path.join(dir, 'p', '.claude', 'settings.json'));
      assert.equal(await at('local', 'p'), path.join(dir, 'p', '.claude', 'settings.local.json'));
      // In the home folder that file is the user's own.
      assert.equal(await at('project', 'home'), undefined);
    });
  });
});
