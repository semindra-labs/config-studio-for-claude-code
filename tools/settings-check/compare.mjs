// Compares our settings merge with Claude Code's own, on made-up files. See README.md.
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { dir, home, project, resolve } from './resolve.mjs';

const core = (name) => createRequire(import.meta.url)(`../../out-test/src/core/${name}.js`);
const { scan } = core('scan');
const { NodeFs } = core('fs');
const { resolveRoots } = core('roots');
const { settingsLayers } = core('effective');
const { mergeRules, mergeSettings } = core('merge');

async function ours() {
  const roots = resolveRoots({ platform: process.platform, home, managedDir: path.join(dir, 'managed'), walkCeiling: dir });
  const snapshot = await scan(new NodeFs(), roots, [project]);
  const layers = settingsLayers(snapshot.shared, snapshot.projects[0]);
  const result = {};
  const put = (keys, value) => {
    let at = result;
    for (const key of keys.slice(0, -1)) at = at[key] ??= {};
    at[keys.at(-1)] = value;
  };
  for (const s of mergeSettings(layers)) if (s.text !== undefined) put(s.path, s.raw.reveal());
  for (const r of mergeRules(layers)) {
    result.permissions ??= {};
    (result.permissions[r.behavior] ??= []).push(r.raw.reveal());
  }
  return result;
}

/** Hooks aren't merged by us, and the order of rules has no meaning. */
function comparable(settings) {
  const copy = structuredClone(settings);
  delete copy.hooks;
  delete copy.$schema;
  for (const b of ['allow', 'ask', 'deny']) copy.permissions?.[b]?.sort();
  const tidy = (v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tidy(x)]).filter(([, x]) => !(x && typeof x === 'object' && !Object.keys(x).length)));
  };
  return tidy(copy);
}

const repo = (name) => ({ source: { source: 'github', repo: name } });
const CASES = {
  lists: { user: { permissions: { allow: ['Read', 'Bash'], deny: ['WebSearch'] }, companyAnnouncements: ['u', 's'] }, project: { permissions: { allow: ['Bash', 'Edit'] }, companyAnnouncements: ['p', 's'] }, local: { permissions: { allow: ['Glob', 'Read'] } } },
  nested: { user: { attribution: { commit: 'u', pr: 'u' }, statusLine: { type: 'command', command: 'u', padding: 2 } }, project: { attribution: { commit: 'p' }, statusLine: { type: 'command', command: 'p' } } },
  'objects in lists': { user: { allowedMcpServers: [{ serverName: 'a' }] }, project: { allowedMcpServers: [{ serverName: 'a' }, { serverName: 'b' }] } },
  fallbackModel: { user: { fallbackModel: ['a', 'b'] }, project: { fallbackModel: ['c'] } },
  marketplaces: { user: { extraKnownMarketplaces: { m: { ...repo('u/m'), autoUpdate: true }, n: repo('u/n') } }, project: { extraKnownMarketplaces: { m: repo('p/m') } } },
  'byte order mark': { user: '\ufeff{"model":"a"}' },
  'repeated key': { user: '{"model":"a","model":"b","env":{"A":"1"},"env":{"B":"2"}}' },
  'trailing comma': { user: '{"model":"a",}', project: { model: 'p' } },
  comment: { user: '{/*x*/"model":"a"}', project: { language: 'p' } },
  'empty file': { user: '', project: { model: 'p' } },
  'not an object': { user: '[]', project: { model: 'p' } },
  'unknown keys': { user: { brandNew: { a: 1, l: [1] } }, project: { brandNew: { b: 2, l: [2, 1] } } },
};

// resolveSettings() reports the plain merge. The docs describe these as extra steps on top of it.
const DOCUMENTED = {
  'stricter value wins': { user: { disableClaudeAiConnectors: true }, project: { disableClaudeAiConnectors: false } },
  'lowest effort cap wins': { user: { maxEffortLevel: 'low' }, project: { maxEffortLevel: 'high' } },
  'bypass mode in a project': { user: { permissions: { defaultMode: 'plan' } }, project: { permissions: { defaultMode: 'bypassPermissions' } } },
  'project sets CLAUDE_CONFIG_DIR': { project: { env: { CLAUDE_CONFIG_DIR: 'x', A: '1' } } },
  'user-only key in a project': { project: { spellcheck: { enabled: true } } },
};

function random(seed) {
  let s = seed;
  // mulberry32
  const next = (n) => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  const some = (make) => (next(2) ? make() : undefined);
  const pick = (...values) => values[next(values.length)];
  const list = (...values) => values.filter(() => next(2));
  const settings = () => ({
    model: some(() => pick('opus', 'sonnet', 'haiku')),
    verbose: some(() => pick(true, false)),
    cleanupPeriodDays: some(() => 1 + next(50)),
    companyAnnouncements: some(() => list('a', 'b', 'c', 'd')),
    fallbackModel: some(() => list('x', 'y').concat('z')),
    env: some(() => ({ A: some(() => pick('1', '2')), B: some(() => pick('1', '2')) })),
    enabledPlugins: some(() => ({ 'a.b@m': some(() => pick(true, false)), 'c@m': some(() => pick(true, false)) })),
    permissions: some(() => ({ allow: some(() => list('Read', 'Bash(ls *)', 'Edit')), deny: some(() => list('Bash(rm *)', 'WebSearch')), additionalDirectories: some(() => list('/a', '/b')) })),
    sandbox: some(() => ({ enabled: some(() => pick(true, false)), network: some(() => ({ allowedDomains: some(() => list('a.com', 'b.com')), allowLocalBinding: some(() => pick(true, false)) })) })),
    extraKnownMarketplaces: some(() => ({ m: some(() => ({ ...repo(pick('a/a', 'b/b')), autoUpdate: some(() => true) })) })),
    someNewKey: some(() => ({ deep: some(() => ({ x: some(() => next(3)), l: some(() => list(1, '1', true)) })) })),
  });
  return { user: settings(), project: settings(), local: settings() };
}

let failed = 0;
async function compare(name, files) {
  const theirs = comparable((await resolve(files)).effective);
  const mine = comparable(await ours());
  return isDeepStrictEqual(mine, theirs) ? undefined : { name, files, theirs, mine };
}
for (const [name, files] of Object.entries(CASES)) {
  const difference = await compare(name, files);
  console.log(`${difference ? 'DIFFERENT' : 'same     '}  ${name}`);
  if (difference) failed++, console.log(JSON.stringify(difference, null, 1));
}
let same = 0;
for (let seed = 1; seed <= 300; seed++) {
  const difference = await compare(`random ${seed}`, random(seed * 7919));
  if (!difference) same++;
  else if (++failed <= 3) console.log(JSON.stringify(difference, null, 1));
}
console.log(`same       ${same} of 300 random sets`);
for (const [name, files] of Object.entries(DOCUMENTED)) {
  const difference = await compare(name, files);
  console.log(`${difference ? 'differs as documented' : 'NO LONGER DIFFERENT  '}  ${name}`);
}
process.exitCode = failed ? 1 : 0;
