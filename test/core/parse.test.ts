import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseFrontmatter } from '../../src/core/parse/frontmatter';
import { parseJson } from '../../src/core/parse/json';
import { getEntry, getNode, LineIndex, toValue } from '../../src/core/parse/node';

test('LineIndex handles \\n, \\r\\n and \\r', () => {
  const lines = new LineIndex('a\nbc\r\nd\re');
  assert.deepEqual(lines.position(0), { line: 0, character: 0 });
  assert.deepEqual(lines.position(3), { line: 1, character: 1 });
  assert.deepEqual(lines.position(6), { line: 2, character: 0 });
  assert.deepEqual(lines.position(8), { line: 3, character: 0 });
  assert.deepEqual(lines.position(999), { line: 3, character: 1 });
});

test('valid JSON keeps values and positions', () => {
  const doc = parseJson('{\r\n  "a": [1, true, null],\r\n  "b": { "c": "x" }\r\n}');
  assert.equal(doc.valid, true);
  assert.deepEqual(toValue(doc.root!), { a: [1, true, null], b: { c: 'x' } });
  const entry = getEntry(doc.root, 'b')!;
  assert.deepEqual(doc.lines.range(entry.keyStart, entry.keyEnd), { start: { line: 2, character: 2 }, end: { line: 2, character: 5 } });
});

test('comments and trailing commas are errors, but the rest is still readable', () => {
  for (const text of ['{ "a": 1, }', '{ // note\n "a": 1 }', '{ "a": [1,] }', '{ "a": 1 } x', '{ a: 1 }', '{ "a": ']) {
    const doc = parseJson(text);
    assert.equal(doc.valid, false, text);
    assert.ok(doc.issues.length > 0, text);
  }
  assert.deepEqual(toValue(parseJson('{ "a": 1, }').root!), { a: 1 });
});

test('agrees with JSON.parse about what is valid', () => {
  const samples = ['{}', '{"a":"\\u00e9"}', '{"a":"\t"}', '{"a":01}', '{"a":1e5}', "{'a':1}", '{"a":"\\x"}', '{"a":NaN}', '{"a":-}', '{"a" 1}', '{"a":1 "b":2}', '{"a":.5}'];
  for (const text of samples) {
    let expected = true;
    try {
      JSON.parse(text);
    } catch {
      expected = false;
    }
    assert.equal(parseJson(text).valid, expected, text);
  }
});

test('an empty file is valid and has nothing in it', () => {
  assert.deepEqual(parseJson(' \n'), { ...parseJson(' \n'), valid: true, root: undefined, issues: [] });
});

test('a JSON file must hold an object', () => {
  assert.equal(parseJson('[1]').issues[0]?.code, 'json-not-object');
});

test('a repeated key is reported and the last one counts', () => {
  const doc = parseJson('{ "a": 1, "a": 2 }');
  assert.equal(doc.valid, true);
  assert.equal(doc.issues[0]?.code, 'json-repeated-key');
  assert.deepEqual(toValue(doc.root!), { a: 2 });
});

test('a "__proto__" key is data, not a prototype', () => {
  const value = toValue(parseJson('{ "__proto__": { "polluted": true } }').root!) as Record<string, unknown>;
  assert.equal(value.polluted, undefined);
  assert.ok(Object.hasOwn(value, '__proto__'));
});

test('frontmatter keeps values and whole-file positions', () => {
  const doc = parseFrontmatter('---\r\nname: reviewer\r\ntools:\r\n  - Read\r\n---\r\nBody');
  assert.equal(doc.present, true);
  assert.equal(doc.valid, true);
  assert.deepEqual(toValue(doc.root!), { name: 'reviewer', tools: ['Read'] });
  const entry = getEntry(doc.root, 'tools')!;
  assert.deepEqual(doc.lines.position(entry.keyStart), { line: 2, character: 0 });
});

test('frontmatter must start on the first line and be closed', () => {
  assert.equal(parseFrontmatter('\n---\nname: x\n---\n').present, false);
  assert.equal(parseFrontmatter('---\nname: x\n').present, false);
  assert.equal(parseFrontmatter('# Title\n\n---\n').present, false);
  assert.equal(parseFrontmatter('---\n---\nBody').present, true);
});

test('broken YAML is reported on the right line', () => {
  const doc = parseFrontmatter('---\nname: x\ntools: [Read\n---\n');
  assert.equal(doc.valid, false);
  assert.ok(doc.issues[0]!.range.start.line >= 2);
});

test('an unquoted glob is reported, and a real alias is not', () => {
  const glob = parseFrontmatter('---\npaths: *.ts\n---\n');
  assert.equal(glob.valid, false);
  assert.deepEqual(glob.issues[0]!.range.start, { line: 1, character: 7 });
  assert.equal(parseFrontmatter('---\npaths:\n  - **/*.ts\n---\n').valid, false);
  assert.equal(parseFrontmatter('---\na: &x 1\nb: *x\n---\n').valid, true);
});

test('YAML that is not a map is reported', () => {
  assert.equal(parseFrontmatter('---\njust text\n---\n').issues[0]?.code, 'yaml-not-map');
});

test('nested YAML aliases are not expanded', () => {
  const bomb = ['a: &a [x, x, x]', ...'bcdefghij'.split('').map((c, i) => `${c}: &${c} [${Array(9).fill(`*${'abcdefghij'[i]}`).join(', ')}]`)].join('\n');
  const doc = parseFrontmatter(`---\n${bomb}\n---\n`);
  assert.ok(JSON.stringify(toValue(doc.root!)).length < 5000);
  assert.ok(getNode(doc.root, 'j'));
});

test('parser messages never quote the file', () => {
  const secret = 'CANARY';
  const broken = [
    parseJson(`{ "a": "${secret}`),
    parseJson(`{ "a": ${secret} }`),
    parseJson(`{ "${secret}": 1, "${secret}": 2 }`),
    parseFrontmatter(`---\na: "${secret}\nb: [${secret}\n---\n`),
    parseFrontmatter(`---\na: *${secret}\n---\n`),
    parseFrontmatter(`---\n${secret}: 1\n${secret}: 2\n---\n`),
    parseFrontmatter(`---\na: ${secret}: ${secret}\n---\n`),
  ];
  for (const doc of broken) {
    assert.ok(doc.issues.length > 0);
    assert.ok(!JSON.stringify(doc.issues).includes(secret));
  }
});
