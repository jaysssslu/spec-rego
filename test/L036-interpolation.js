// L036-interpolation: template strings `$"…{expr}…"` and $`…`. Expected outcomes are OPA
// v1.23.0's, following examples/L036-interpolation.json; a part with no value is `<undefined>`,
// a part with several values is the set of them, and bindings a part makes stay inside it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const value = (query, extra = {}) => JSON.parse(rego({ query, ...extra }))[0].expressions.at(-1).value;
const rule = (body, extra = {}) => value('data.test.p', { modules: [`package test\n\n${body}\n`], ...extra });

test('a template string with no expression is its text', () => {
  assert.equal(value('$""'), '');
  assert.equal(value('$"foo bar baz"'), 'foo bar baz');
  assert.equal(value('$``'), '');
  assert.equal(value('$`foo\nbar\nbaz\n`'), 'foo\nbar\nbaz\n');
});

test('escapes in the double-quoted form, and \\{ in both', () => {
  assert.equal(value(String.raw`$"\t\n\""`), '\t\n"');
  assert.equal(rule(String.raw`p := $"\{42}"`), '{42}');
  assert.equal(rule(String.raw`p := $"foo \{42} bar \{43} baz"`), 'foo {42} bar {43} baz');
  assert.equal(rule(String.raw`p := $"\{{42}"`), '{42');
  assert.equal(rule(String.raw`p := $` + '`' + String.raw`\{42}` + '`'), '{42}');
  assert.equal(value(String.raw`$"\\{42}"`), '\\42');
});

test('primitive and collection values as text', () => {
  assert.equal(rule(String.raw`p := $"{42}, {13.37}, {true}, {\"foo\"}, {null}"`), '42, 13.37, true, foo, null');
  assert.equal(
    rule(String.raw`p := $"{[]}, {[42, 13.37, true, \"foo\", null]}, {set()}, {{42}}, {{}}, {{\"a\": \"b\"}}"`),
    '[], [42, 13.37, true, "foo", null], set(), {42}, {}, {"a": "b"}',
  );
  assert.equal(value('$`{42},\n{13.37},\n{true},\n{"foo"},\n{null}`'), '42,\n13.37,\ntrue,\nfoo,\nnull');
});

test('variables, refs and nested template strings', () => {
  assert.equal(rule('a := "foo"\nb := "bar"\np := $"{a} {b}"'), 'foo bar');
  assert.equal(
    rule('a := "foo"\np := $"{data.test.a} {data.b} {input.c}"', { data: '{"b":"bar"}', input: '{"c":"baz"}' }),
    'foo bar baz',
  );
  assert.equal(rule(String.raw`a := "foo"` + '\n' + String.raw`b := "bar"` + '\n' + String.raw`p := $"{$\"{a}\"} {$\"{$\"{b}\"} baz\"}"`), 'foo bar baz');
});

test('an undefined part is <undefined>, and the string is still defined', () => {
  assert.equal(value('$"{input.x}, {data.y}"'), '<undefined>, <undefined>');
  assert.equal(
    rule(String.raw`p := $"{$\"{data.a}\"} {$\"{$\"{data.b}\"} baz\"}"`, { data: '{"b":"bar"}' }),
    '<undefined> bar baz',
  );
  assert.equal(
    rule(String.raw`p := $"{$\"{data.a}\"} {$\"{$\"{data.b}\"} baz\"}"`, { data: '{"a":"foo"}' }),
    'foo <undefined> baz',
  );
});

test('iteration in a part, and a template string over a collection', () => {
  assert.equal(rule('a := [\"a\"]\np := $\"{a[_]}\"'), 'a');
  assert.equal(rule('a := [\"foo\", \"bar\"]\np := $\"{a[0]}-{a[1]}\"'), 'foo-bar');
  assert.equal(rule('a := [1, 2]\np := $\"{a}\"'), '[1, 2]');
});

test('a part with several values is the set of them, its bindings its own', () => {
  assert.equal(value('$"{input.a[_]}"', { input: '{"a":[1,2]}' }), '{1, 2}');
  assert.equal(value('$"{input.a[i]}"', { input: '{"a":[1,2]}' }), '{1, 2}');
  assert.equal(value('$"{1 in [2]} {1 in [1]}"'), 'false true');
});

test('with inside a part, and with outside the template string', () => {
  assert.equal(rule(String.raw`a := input.a` + '\np := x if {\n  x := $"foo {a with input as {\\"a\\" : 42}}"\n}'), 'foo 42');
  assert.equal(
    rule('a := input.a\nb := input.b\np := x if { x := $"foo {a} {b}" with input as {"a": 42, "b": "bar"} }'),
    'foo 42 bar',
  );
});

test('a template string as a function argument pattern', () => {
  const body = 'p := f("foo bar")\n\nf($"' + '{x} {input.y}") := 42 if {\n    x = "foo"\n}';
  assert.equal(rule(body, { input: '{"y":"bar"}' }), 42);
});

test('in a query, with variables and refs', () => {
  const rows = JSON.parse(rego({
    modules: ['package test\n\np if {\n  true\n}\n'],
    query: 'x = 42; y = $"{x} {data.test.p} {data.a} {input.b}"',
    data: '{"a":"foo"}',
    input: '{"b":"bar"}',
  }));
  assert.deepEqual(rows[0].bindings, { x: 42, y: '42 true foo bar' });
});

test('what does not parse', () => {
  for (const query of ['$"abc', '$`abc', '$"{x"', '$"{}"', String.raw`$"\q"`, '$"{x; y}"']) {
    assert.throws(() => rego({ query }), (err) => err.code === 'rego_parse_error', query);
  }
});
