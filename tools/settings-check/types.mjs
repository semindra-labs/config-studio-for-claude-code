// Finds settings where a value of the wrong type makes Claude Code drop the whole file, and writes them to
// src/core/registry/settings-types.json. Types come from the docs; each one is then tried on the SDK.
// Usage: node tools/settings-check/types.mjs <settings-reference.md>
import fs from 'node:fs';
import { resolve } from './resolve.mjs';

const text = fs.readFileSync(process.argv[2], 'utf8');
const found = {};
for (const part of text.split(/^### /m).slice(1)) {
  const key = /^`([^`]+)`/.exec(part)?.[1];
  const type = /^\* \*\*Type\*\*: (.+)$/m.exec(part)?.[1]?.toLowerCase();
  if (!key || !type) continue;
  const kind = /^boolean\b/.test(type) && !/ or /.test(type) ? 'boolean' : /^(array|list) of/.test(type) ? 'array' : /^object\b/.test(type) ? 'object' : /^string\b(?!.* or )/.test(type) ? 'string' : /^number\b/.test(type) ? 'number' : undefined;
  if (kind) found[key] = kind;
}

const WRONG = { boolean: ['x', 5, []], string: [5, true, {}], number: ['x', true, []], array: ['x', 5, {}], object: ['x', 5, []] };
const nest = (key, value) => key.split('.').reduceRight((v, k) => ({ [k]: v }), value);
const merge = (a, b) => ({ ...a, ...b });
const drops = async (key, value) => !(await resolve({ user: merge({ language: 'kept' }, nest(key, value)) })).sources.length;
const verified = {};
const nullAllowed = [];
const tolerated = [];
for (const [key, kind] of Object.entries(found)) {
  let dropped = 0;
  for (const value of WRONG[kind]) {
    if (await drops(key, value)) dropped++;
  }
  if (dropped === WRONG[kind].length) {
    verified[key] = kind;
    if (!(await drops(key, null))) nullAllowed.push(key);
  } else tolerated.push(`${key} (${kind})`);
}
const out = new URL('../../src/core/registry/settings-types.json', import.meta.url);
fs.writeFileSync(out, JSON.stringify({ source: 'Docs settings reference, each entry confirmed with Agent SDK 0.3.347', types: verified, nullAllowed }, null, 2) + '\n');
console.log(`documented ${Object.keys(found).length}, confirmed ${Object.keys(verified).length}`);
console.log('not dropped:', tolerated.join(', '));

// How it treats permission rules with unusual text. Used for src/core/check/rules.ts.
if (process.argv[3] === 'rules') {
  for (const rule of ['Bash(', 'Bash)', 'bash(x)', 'Bash()', 'Bash(a(b)c)', 'Bash(x) ', '', 'Bash(a) b', 'Foo', 'Foo(x)', '*', 'B*', 'mcp__*', 'mcp__a', 'mcp__a__b(x)', 'Write(x)', 'Edit(x)', 'Glob(x)', 'Bash(ls:*)', 'Bash(:*)', 'Bash(command:x)', 'Read', 'read']) {
    const r = {};
    for (const b of ['allow', 'deny']) r[b] = (await resolve({ user: { language: 'k', permissions: { [b]: [rule, 'Read(zz)'] } } })).effective.permissions?.[b]?.includes(rule) ?? 'file dropped';
    console.log(JSON.stringify(rule).padEnd(20), 'allow kept:', r.allow, ' deny kept:', r.deny);
  }
}
