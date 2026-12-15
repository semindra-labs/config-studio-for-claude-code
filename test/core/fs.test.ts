import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import disk = require('node:fs/promises');
import * as path from 'node:path';
import { test } from 'node:test';
import { isNetworkPath, NodeFs } from '../../src/core/fs';
import { containsPath, pathKey, resolveRoots, samePath } from '../../src/core/roots';
import { tempDir, writeFiles } from '../helpers';

const WINDOWS = process.platform === 'win32';

test('default folders on each platform', () => {
  const windows = resolveRoots({ platform: 'win32', home: 'C:\\Users\\me' });
  assert.equal(windows.configDir, 'C:\\Users\\me\\.claude');
  assert.equal(windows.globalConfigFile, 'C:\\Users\\me\\.claude.json');
  assert.equal(windows.managedDir, 'C:\\Program Files\\ClaudeCode');
  assert.equal(resolveRoots({ platform: 'darwin', home: '/Users/me' }).managedDir, '/Library/Application Support/ClaudeCode');
  assert.equal(resolveRoots({ platform: 'linux', home: '/home/me' }).managedDir, '/etc/claude-code');
});

test('CLAUDE_CONFIG_DIR also moves .claude.json', () => {
  const roots = resolveRoots({ platform: 'linux', home: '/home/me', configDir: '/srv/claude' });
  assert.equal(roots.configDir, '/srv/claude');
  assert.equal(roots.globalConfigFile, '/srv/claude/.claude.json');
});

test('a config folder that is not absolute is ignored', () => {
  for (const configDir of ['', 'claude', '~/.claude-work']) {
    assert.equal(resolveRoots({ platform: 'linux', home: '/home/me', configDir }).configDir, '/home/me/.claude');
  }
});

test('paths are compared the way each platform does', () => {
  assert.ok(samePath('D:\\Work\\Shop\\', 'd:/work/shop', 'win32'));
  assert.ok(!samePath('/Work', '/work', 'linux'));
  assert.equal(pathKey('/', 'linux'), '/');
});

test('containsPath needs a whole folder name to match', () => {
  assert.ok(containsPath('C:\\', 'c:/Users/me', 'win32'));
  assert.ok(containsPath('/', '/home/me', 'linux'));
  assert.ok(containsPath('/home/me/', '/home/me', 'linux'));
  assert.ok(!containsPath('/home/me', '/home/mel', 'linux'));
  assert.ok(!containsPath('/home/me/app', '/home/me', 'linux'));
});

test('network paths are recognised', () => {
  for (const p of ['\\\\server\\share\\x', '//server/share', '\\\\?\\UNC\\server\\share', '\\/server/share']) assert.ok(isNetworkPath(p, 'win32'), p);
  for (const p of ['C:\\x', '\\\\?\\C:\\x', '\\\\wsl$\\Ubuntu\\x', '\\\\wsl.localhost\\Ubuntu', './x', '/x']) assert.ok(!isNetworkPath(p, 'win32'), p);
  for (const p of ['/net/server/x', '/Network/Servers']) assert.ok(isNetworkPath(p, 'darwin'), p);
  for (const p of ['/network', '/home/net/x', '/nets']) assert.ok(!isNetworkPath(p, 'linux'), p);
});

test('reads text without its byte order mark, and reports missing files', async () => {
  const { dir, remove } = tempDir();
  try {
    writeFiles(dir, { 'a.json': '\ufeff{}', 'sub/b.txt': 'b' });
    const reader = new NodeFs();
    assert.deepEqual(await reader.readText(path.join(dir, 'a.json')), { ok: true, text: '{}' });
    assert.deepEqual(await reader.readText(path.join(dir, 'nope')), { ok: false, reason: 'missing' });
    assert.deepEqual(await reader.readText(path.join(dir, 'sub')), { ok: false, reason: 'missing' });
    assert.deepEqual(await reader.readDir(dir), [{ name: 'a.json', kind: 'file' }, { name: 'sub', kind: 'dir' }]);
    assert.deepEqual(await reader.readDir(path.join(dir, 'nope')), []);
  } finally {
    remove();
  }
});

test('follows local folder links, and survives loops', async () => {
  const { dir, remove } = tempDir();
  try {
    writeFiles(dir, { 'real/deep/a.md': 'hello' });
    // Junctions need no special rights on Windows; elsewhere the type is ignored.
    fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'link'), 'junction');
    fs.symlinkSync(path.join(dir, 'loop-b'), path.join(dir, 'loop-a'), 'junction');
    fs.symlinkSync(path.join(dir, 'loop-a'), path.join(dir, 'loop-b'), 'junction');
    const reader = new NodeFs();
    assert.deepEqual(await reader.readText(path.join(dir, 'link', 'deep', 'a.md')), { ok: true, text: 'hello' });
    assert.equal(await reader.realPath(path.join(dir, 'link')), path.join(dir, 'real'));
    assert.equal(await reader.kind(path.join(dir, 'loop-a')), 'missing');
    assert.deepEqual((await reader.readDir(dir)).map((e) => e.name), ['link', 'real']);
  } finally {
    remove();
  }
});

test('never follows a link to a network path', async (t) => {
  // Simulated, because creating such a link needs admin rights on Windows.
  const { dir, remove } = tempDir();
  try {
    writeFiles(dir, { 'remote': '' });
    const link = path.join(dir, 'remote');
    const target = WINDOWS ? '\\\\config-studio.invalid\\share' : '/net/config-studio.invalid/share';
    const touched: string[] = [];
    const real = { ...disk };
    const isLink = { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false };
    t.mock.method(disk, 'lstat', async (p: string) => (touched.push(p), p === link ? isLink : real.lstat(p)));
    t.mock.method(disk, 'readlink', async (p: string) => (touched.push(p), target));
    t.mock.method(disk, 'readFile', async (p: string) => (touched.push(p), ''));
    t.mock.method(disk, 'readdir', async (p: string) => (touched.push(p), [{ name: 'remote', ...isLink }]));

    const reader = new NodeFs();
    assert.deepEqual(await reader.readText(path.join(link, 'CLAUDE.md')), { ok: false, reason: 'network' });
    assert.equal(await reader.kind(link), 'missing');
    assert.equal(await reader.realPath(link), undefined);
    assert.deepEqual(await reader.readDir(link), []);
    assert.deepEqual(await reader.readDir(dir), []);
    assert.ok(touched.includes(link), 'the simulated link was used');
    assert.deepEqual(touched.filter((p) => isNetworkPath(p)), []);
  } finally {
    remove();
  }
});
