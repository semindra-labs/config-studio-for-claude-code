import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { isRecognised, keyScope } from '../../src/core/registry/settings';
import { REPO } from '../helpers';

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? sources(full) : full.endsWith('.ts') ? [full] : [];
  });
}

function imports(file: string): string[] {
  const text = fs.readFileSync(file, 'utf8');
  return [...text.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)].map((m) => m[1]!.replace(/^node:/, ''));
}

test('the core never imports vscode', () => {
  for (const file of sources(path.join(REPO, 'src', 'core'))) assert.ok(!imports(file).includes('vscode'), file);
});

test('nothing can run a command or use the network', () => {
  const banned = ['child_process', 'cluster', 'worker_threads', 'vm', 'http', 'https', 'http2', 'net', 'tls', 'dgram', 'dns', 'inspector'];
  for (const file of sources(path.join(REPO, 'src'))) {
    const used = imports(file).filter((name) => banned.includes(name.split('/')[0]!));
    assert.deepEqual(used, [], file);
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!/\bfetch\s*\(|\bWebSocket\b|createTerminal|executeTask|\beval\s*\(/.test(text), file);
  }
});

test('only core/fs.ts reads the disk, and only core/edit/writer.ts writes to it', () => {
  const allowed = path.join(REPO, 'src', 'core', 'fs.ts');
  const writer = path.join(REPO, 'src', 'core', 'edit', 'writer.ts');
  for (const file of sources(path.join(REPO, 'src'))) {
    const usesDisk = imports(file).some((name) => name === 'fs' || name.startsWith('fs/'));
    assert.equal(usesDisk && file !== allowed && file !== writer, false, file);
    if (imports(file).some((name) => name.endsWith('/writer'))) assert.equal(path.basename(file), 'editing.ts');
    assert.ok(!/workspace\.fs|WorkspaceEdit/.test(fs.readFileSync(file, 'utf8')), file);
  }
  const statement = /import \{([^}]+)\} from 'node:fs\/promises'/.exec(fs.readFileSync(allowed, 'utf8'));
  assert.deepEqual(statement?.[1]?.split(',').map((s) => s.trim()), ['lstat', 'readdir', 'readFile', 'readlink']);
});

test('the key list knows documented keys and their scope', () => {
  assert.equal(keyScope('model'), 'any');
  assert.equal(keyScope('allowManagedHooksOnly'), 'managed');
  assert.equal(keyScope('autoConnectIde'), 'globalConfig');
  assert.equal(keyScope('toString'), undefined);
  assert.ok(isRecognised('subagentStatusLine'));
  assert.ok(!isRecognised('constructor'));
});
