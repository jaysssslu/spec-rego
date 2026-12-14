// L016-imports: `import data.…` / `import input.…` with and without `as`, the no-op imports
// and their compile errors (DESIGN.md "Compile stages"). Expected outcomes are OPA v1.23.0's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const value = (modules, query = 'data.t.p = x', extra = {}) => {
  const rows = JSON.parse(rego({ modules, query, ...extra }));
  return rows.length === 0 ? undefined : rows[0].bindings.x;
};

function error(modules, code, message) {
  assert.throws(() => rego({ modules, query: '1' }), (err) => {
    assert.deepEqual([err.name, err.code, err.message], ['RegoError', code, message]);
    return true;
  });
}

const compileError = (modules, message) => error(modules, 'rego_compile_error', message);

test('import data.… binds its last segment, and `as` renames it', () => {
  const lib = 'package lib\nq := 42\nr := 7';
  assert.equal(value([lib, 'package t\nimport data.lib\np := lib.q']), 42);
  assert.equal(value([lib, 'package t\nimport data.lib.q\np := q']), 42);
  assert.equal(value([lib, 'package t\nimport data.lib as l\np := l.r']), 7);
  assert.equal(value([lib, 'package t\nimport data.lib.q as answer\np := answer']), 42);
  // A keyword segment is imported by alias, or passed through to a plain last segment.
  assert.equal(value(['package foo.if\nbar := 42', 'package t\nimport data.foo.if as my_if\np := my_if.bar']), 42);
  assert.equal(value(['package foo.if.bar\nbaz := 42', 'package t\nimport data.foo.if.bar\np := bar.baz']), 42);
});

test('import input.… binds its last segment, and `as` renames it', () => {
  const input = '{"user":{"name":"ada"},"n":3}';
  assert.equal(value(['package t\nimport input.user\np := user.name'], 'data.t.p = x', { input }), 'ada');
  assert.equal(value(['package t\nimport input.n as count\np := count'], 'data.t.p = x', { input }), 3);
  assert.equal(value(['package t\nimport input as doc\np := doc.n'], 'data.t.p = x', { input }), 3);
  assert.equal(value(['package t\nimport data as doc\np := doc.t.q\nq := 1']), 1);
});

test('an imported function is called by its imported name', () => {
  const lib = 'package lib\nf(x) := x';
  assert.equal(value([lib, 'package t\nimport data.lib.f\np := f(2)']), 2);
  assert.equal(value([lib, 'package t\nimport data.lib\np := lib.f(2)']), 2);
});

test('the no-op imports bind nothing and are accepted together', () => {
  const mod = 'package t\nimport rego.v1\nimport future.keywords.in\nimport future.keywords\np := 1';
  assert.equal(value([mod]), 1);
  assert.equal(value(['package t\nimport future.keywords.every\nimport future.keywords.contains\np := 1']), 1);
  assert.equal(value(['package t\nimport rego.v1\nimport rego.v1\np := 1']), 1);
});

test('a local declaration shadows the import; the import shadows a rule', () => {
  const lib = 'package lib\nq := 42';
  assert.equal(value([lib, 'package t\nimport data.lib.q\np := q if { q := 1 }']), 1);
  assert.equal(value([lib, 'package t\nimport data.lib.q\nq := 7\np := q']), 42);
  assert.equal(value([lib, 'package t\nimport data.lib.q\nf(q) := q\np := f(5)']), 5);
});

test('imports are scoped to their module', () => {
  const mods = ['package lib\nq := 42', 'package t\nimport data.lib.q\np := q', 'package u\nq := 7\nr := q'];
  assert.equal(value(mods), 42);
  assert.equal(value(mods, 'data.u.r = x'), 7);
});

test('an import must not shadow another import', () => {
  compileError(['package t\nimport data.lib\nimport data.lib\np := 1'], 'import must not shadow import data.lib');
  compileError(
    ['package t\nimport data.lib as x\nimport input.lib as x\np := 1'],
    'import must not shadow import data.lib as x',
  );
  compileError(
    ['package t\nimport input.lib\nimport data.other.lib\np := 1'],
    'import must not shadow import input.lib',
  );
  compileError(
    ['package t\nimport data.foo.if as x\nimport data.bar as x\np := 1'],
    'import must not shadow import data.foo["if"] as x',
  );
});

test('an import must not shadow data or input', () => {
  compileError(['package t\nimport data\np := 1'], 'import must not shadow data');
  compileError(['package t\nimport input\np := 1'], 'import must not shadow input');
  compileError(['package t\nimport data.lib as input\np := 1'], 'import must not shadow input');
  compileError(['package t\nimport input.lib as data\np := 1'], 'import must not shadow data');
});

test('an invalid rego/future import is a parse error', () => {
  for (const imp of ['import rego', 'import rego.foo', 'import future', 'import future.keywords.foo', 'import future.foo']) {
    assert.throws(
      () => rego({ modules: [`package t\n${imp}\np := 1`], query: '1' }),
      (err) => err.code === 'rego_parse_error',
      imp,
    );
  }
});
