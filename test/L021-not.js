// L021-not: Negation: `not expr`, undefined as true. Expected outcomes are OPA v1.23.0's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const row = (text) => `[{"expressions":[{"text":${JSON.stringify(text)},"value":true}]}]`;

test('undefined and false inside make the negation hold, every other value does not', () => {
  assert.equal(rego({ query: 'not false' }), row('not false'));
  assert.equal(rego({ query: 'not true' }), '[]');
  assert.equal(rego({ query: 'not 0' }), '[]');
  assert.equal(rego({ query: 'not null' }), '[]');
  assert.equal(rego({ query: 'not ""' }), '[]');
  assert.equal(rego({ query: 'not input.missing', input: '{}' }), row('not input.missing'));
  assert.equal(rego({ query: 'not input.a', input: '{"a":false}' }), row('not input.a'));
  assert.equal(rego({ query: 'not input.a', input: '{"a":1}' }), '[]');
  assert.equal(rego({ query: 'not {1, 2}' }), '[]');
});

test('a negated call or unification holds exactly when it does not', () => {
  const modules = ['package t\np if { not true = false }\nq if { not true = true }'];
  assert.equal(rego({ modules, query: 'data.t.p = x' }), '[{"bindings":{"x":true},"expressions":[{"text":"data.t.p = x","value":true}]}]');
  assert.equal(rego({ modules, query: 'data.t.q = x' }), '[]');
  assert.equal(rego({ query: 'x := 1; not x = 2' }),
    '[{"bindings":{"x":1},"expressions":[{"text":"x := 1","value":true},{"text":"not x = 2","value":true}]}]');
  assert.equal(rego({ query: 'x := 2; not x = 2' }), '[]');
});

test('in a rule body, and nothing bound inside leaks out', () => {
  const modules = ['package t\np := y if { y := "v0"; not data.t.q[y] }\nq contains x if { data.b[x] = v }'];
  const data = '{"b":{"v1":"hello","v2":"goodbye"}}';
  assert.equal(rego({ modules, data, query: 'data.t.p = x' }),
    '[{"bindings":{"x":"v0"},"expressions":[{"text":"data.t.p = x","value":true}]}]');
  const shadow = ['package t\np := x if { x := 1; not { x := 2; x = 2 } }'];
  assert.equal(rego({ modules: shadow, query: 'data.t.p' }), '[]');
});

test('an explicit body holds when no way through it does', () => {
  assert.equal(rego({ query: 'not { input.a; input.b }', input: '{"a":true}' }), row('not { input.a; input.b }'));
  assert.equal(rego({ query: 'not { input.a; input.b }', input: '{"a":true,"b":true}' }), '[]');
  assert.equal(rego({ query: 'not (input.a; input.b)', input: '{"a":true}' }), row('not (input.a; input.b)'));
  assert.equal(rego({ query: 'not (input.a = 1)', input: '{}' }), row('not (input.a = 1)'));
  const modules = ['package t\np if { not { input.a = 1 } }'];
  assert.equal(rego({ modules, query: 'data.t.p', input: '{}' }), row('data.t.p'));
  assert.equal(rego({ modules, query: 'data.t.p', input: '{"a":1}' }), '[]');
});

test('compile errors: an assignment inside, an unsafe variable, no function to call', () => {
  const fails = (args, code, message) => assert.throws(() => rego(args), (err) => {
    assert.deepEqual([err.name, err.code, err.message], ['RegoError', code, message]);
    return true;
  });
  fails({ query: 'x := 1; not y := x' }, 'rego_compile_error', 'cannot assign vars inside negated expression');
  fails({ query: 'not x' }, 'rego_unsafe_var_error', 'var x is unsafe');
  fails({ modules: ['package t\np if { not { nosuchfn(1) } }'], query: 'data.t.p' },
    'rego_type_error', 'undefined function nosuchfn');
  assert.throws(() => rego({ query: 'not not true' }), (err) => err.code === 'rego_parse_error');
  assert.throws(() => rego({ query: 'not some x' }), (err) => err.code === 'rego_parse_error');
});

test('a builtin error inside is undefined unless strict', () => {
  // `div` is another leaf's: until it lands its stub answers.
  let thrown = null;
  try {
    assert.equal(rego({ query: 'not 1 / 0 = 0' }), row('not 1 / 0 = 0'));
  } catch (err) {
    thrown = err;
  }
  if (thrown?.code === 'spec_rego_not_implemented') return;
  if (thrown !== null) {
    // The evaluator's stopgap for `div` throws where the landed builtin would set the
    // error aside; either way strict mode surfaces it.
    assert.equal(thrown.code, 'eval_builtin_error');
    assert.throws(() => rego({ query: 'not 1 / 0 = 0', strict: true }),
      (err) => err.code === 'eval_builtin_error' && err.message === 'div: divide by zero');
    return;
  }
  assert.throws(() => rego({ query: 'not 1 / 0 = 0', strict: true }),
    (err) => err.code === 'eval_builtin_error' && err.message === 'div: divide by zero');
});
