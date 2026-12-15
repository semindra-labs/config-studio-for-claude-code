import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { parseJson } from '../../src/core/parse/json';
import { describeValue, MASK, maskText, maskUrl, maskValue, Sensitive } from '../../src/core/redact';

function mask(value: unknown, path: string[] = []): string {
  return JSON.stringify(maskValue(parseJson(JSON.stringify({ value })).root!, path.slice(0, -1)));
}

test('Sensitive values print as a mask', () => {
  const secret = new Sensitive({ token: 'CANARY' });
  for (const text of [String(secret), `${secret}`, JSON.stringify({ secret }), inspect(secret), inspect({ deep: [secret] }, { depth: 9, showHidden: true })]) {
    assert.ok(!text.includes('CANARY'), text);
  }
  assert.deepEqual(secret.reveal(), { token: 'CANARY' });
});

test('text that holds a secret is masked', () => {
  const samples = [
    'curl -H "Authorization: Bearer CANARY" https://x.example',
    'curl -H "X-Api-Key: CANARY" https://x.example',
    'curl -u me https://me:CANARY@x.example/path',
    'curl "https://x.example/a?key=CANARY&b=CANARY"',
    'tool --token CANARY',
    'tool --token=CANARY',
    'tool --api-key "CANARY CANARY"',
    "tool --client-secret 'CANARY'",
    'GITHUB_TOKEN=CANARY npm publish',
    '$env:API_KEY="CANARY"; tool',
    'echo sk-CANARY-0000000000',
    'echo ghp_CANARY0000000000',
    'echo CANARY0123456789abcdefghijklmnopqrstuv',
    'echo eyJCANARYabcdefgh.CANARYabc.CANARYdef',
  ];
  for (const sample of samples) {
    const safe = maskText(sample);
    assert.ok(!safe.includes('CANARY'), `${sample} -> ${safe}`);
    assert.ok(safe.includes(MASK), safe);
  }
});

test('ordinary text is left alone', () => {
  const samples = [
    'Bash(npm run *)',
    'Read(~/.claude/projects/**)',
    'node "$CLAUDE_PROJECT_DIR"/.claude/hooks/check-style.sh --fix',
    'Edit|Write',
    'WebFetch(domain:docs.example.com)',
    'mcp__plugin_my-plugin_database-tools__query',
    'C:/Users/me/projects/a-very-long-folder-name/with/another/long/name/script.ps1',
    'git commit -m "fix"',
    'claude-opus-5-5',
  ];
  for (const sample of samples) assert.equal(maskText(sample), sample);
});

test('URLs show only where they point', () => {
  assert.equal(maskUrl('https://me:CANARY@x.example:8443/CANARY?key=CANARY#CANARY'), 'https://x.example:8443/…');
  assert.equal(maskUrl('https://x.example/'), 'https://x.example');
  assert.equal(maskUrl('${API_URL}/mcp'), '${API_URL}/mcp');
});

test('values are masked by where they sit', () => {
  const doc = (text: string) => parseJson(text).root!;
  assert.deepEqual(maskValue(doc('{"FOO":"1","BAR":"CANARY"}'), ['env']), { FOO: MASK, BAR: MASK });
  assert.deepEqual(maskValue(doc('{"p@m":{"options":{"x":"CANARY","n":5}}}'), ['pluginConfigs']), { 'p@m': { options: { x: MASK, n: MASK } } });
  assert.deepEqual(maskValue(doc('{"credentials":{"files":["CANARY"]},"enabled":true}'), ['sandbox']), { credentials: { files: [MASK] }, enabled: true });
  assert.deepEqual(maskValue(doc('{"s":{"command":"x","args":["CANARY"],"env":{"A":"CANARY"},"headers":{"B":"CANARY"}}}'), ['mcpServers']), {
    s: { command: 'x', args: [MASK], env: { A: MASK }, headers: { B: MASK } },
  });
});

test('values are masked by their name', () => {
  assert.ok(!mask({ clientSecret: 'CANARY', api_key: 'CANARY', nested: { accessToken: 'CANARY' } }).includes('CANARY'));
  assert.equal(mask({ maxTokens: 5, apiKeyHelper: '/bin/get-key' }), '{"value":{"maxTokens":5,"apiKeyHelper":"/bin/get-key"}}');
});

test('a secret after its flag in a list is masked', () => {
  assert.equal(mask(['--verbose', '--token', 'CANARY', 'build']), `{"value":["--verbose","--token","${MASK}","build"]}`);
});

test('describeValue gives plain text for strings and JSON for the rest', () => {
  const node = parseJson('{"a":"x","b":[1]}').root!;
  assert.equal(describeValue(node, []), '{"a":"x","b":[1]}');
  assert.equal(describeValue(node.kind === 'object' ? node.entries[0]!.value : node, ['a']), 'x');
});
