// L038-arith: Arithmetic: `+ - * / %` and unary minus, exact over arbitrary-precision numbers, set difference, the
// text of a result. Expected outcomes are OPA v1.23.0's (math/big.Float at precision 64).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const value = (expr) => rego({ modules: [`package t\np := ${expr}`], query: 'data.t.p = x' });
const row = (json) => `[{"bindings":{"x":${json}},"expressions":[{"text":"data.t.p = x","value":true}]}]`;
const fails = (expr, code, message) => assert.throws(
  () => rego({ modules: [`package t\np := ${expr}`], query: 'data.t.p = x', strict: true }),
  (err) => {
    assert.deepEqual([err.name, err.code, err.message], ['RegoError', code, message]);
    return true;
  },
);

test('the five operators on integers and decimals', () => {
  assert.equal(value('1 + 2'), row('3'));
  assert.equal(value('49649733057 + 1'), row('49649733058'));
  assert.equal(value('9007199254740992 + 1'), row('9007199254740993'));
  assert.equal(value('0.1 + 0.2'), row('0.3'));
  assert.equal(value('0.3 - 0.1'), row('0.20000000000000000002')); // one 64-bit ulp above 0.2
  assert.equal(value('1.5 * 1.5'), row('2.25'));
  assert.equal(value('10 / 4'), row('2.5'));
  assert.equal(value('7 % 4'), row('3'));
  assert.equal(value('-7 % 4'), row('-3'));
  assert.equal(value('7 % -4'), row('3'));
  assert.equal(value('1.0 % 1'), row('0'));
});

test('unary minus is minus(0, x)', () => {
  const modules = ['package t\np := y if { x := 5; y := -x }'];
  assert.equal(rego({ modules, query: 'data.t.p = x' }), row('-5'));
  assert.equal(value('0 - 0'), row('0'));
});

test('64-bit mantissa rounding and the text of a result', () => {
  assert.equal(value('1 / 3'), row('0.33333333333333333334'));
  assert.equal(value('2 / 3'), row('0.6666666666666666667'));
  assert.equal(value('1 / 7'), row('0.14285714285714285714'));
  assert.equal(value('18446744073709551617 + 0'), row('18446744073709551616'));
  assert.equal(value('123456789 * 987654321'), row('121932631112635269'));
  assert.equal(value('0.0001 + 0'), row('0.0001'));
  assert.equal(value('0.00001 + 0'), row('1e-05'));
  assert.equal(value('1234567.5 + 0'), row('1.2345675e+06'));
  assert.equal(value('1000000 + 0'), row('1000000'));
});

test('set difference', () => {
  assert.equal(value('{1, 2, 3} - {2}'), row('[1,3]'));
  assert.equal(value('{1, 2} - {1.0}'), row('[2]'));
  assert.equal(value('set() - {1}'), row('[]'));
});

test('builtin errors, in OPA\'s words', () => {
  fails('1 / 0', 'eval_builtin_error', 'div: divide by zero');
  fails('1 / 0.0', 'eval_builtin_error', 'div: divide by zero');
  fails('7 % 0', 'eval_builtin_error', 'rem: modulo by zero');
  fails('1.1 % 1', 'eval_builtin_error', 'rem: modulo on floating-point number');
  fails('1.1 % 0', 'eval_builtin_error', 'rem: modulo on floating-point number');
});

test('operand type errors', () => {
  fails('{1} - 1', 'eval_type_error', 'minus: operand 2 must be set but got number');
  fails('1 - {1}', 'eval_type_error', 'minus: operand 2 must be number but got set');
  // Ground operands of the wrong type are the type checker's; a value only known at
  // evaluation time reaches the builtin, whose error names the operand.
  fails('"a" - 1', 'rego_type_error', 'minus: invalid argument(s)');
  fails('"a" + 1', 'rego_type_error', 'plus: invalid argument(s)');
  const failsInput = (expr, input, code, message) => assert.throws(
    () => rego({ modules: [`package t\np := ${expr}`], query: 'data.t.p = x', strict: true, input }),
    (err) => {
      assert.deepEqual([err.name, err.code, err.message], ['RegoError', code, message]);
      return true;
    },
  );
  failsInput('input.a - 1', '{"a":"s"}', 'eval_type_error',
    'minus: operand 1 must be one of {number, set} but got string');
  failsInput('1 * input.a', '{"a":"s"}', 'eval_type_error',
    'mul: operand 2 must be number but got string');
});
