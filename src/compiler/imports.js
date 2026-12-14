// L016-imports: Imports (DESIGN.md "Compile stages" and "Leaves"): `import data.…` and
// `import input.…`, with and without `as`, the no-op imports (`rego.v1`, `rego.v2`,
// `future.keywords`, `future.keywords.*`), and their compile errors. The `imports` stage
// runs first: it validates each module's imports and rewrites every use of an imported name
// to the ref it stands for (imports/rewrite.js), so the `modules` stage resolves rule names
// and call targets over plain data/input refs. A local declaration of the same name shadows
// the import; an import shadows a rule of the same name in its package.

import { CODES, compileErrors, regoError } from '../core/errors.js';
import { defineStage } from '../core/registry.js';
import { KEYWORDS } from '../core/syntax.js';
import { textOf } from '../core/text.js';
import { compareStrings, isNumber, isString } from '../core/value.js';
import { rewriteModule } from './imports/rewrite.js';

const KEYWORD_SET = new Set(KEYWORDS);
const FUTURE_KEYWORDS = new Set(['in', 'every', 'if', 'contains', 'and', 'or', 'not']);
const IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/** The scalar segment values of an import path, or null when a segment is not ground. */
function segmentValues(imp) {
  const values = [];
  for (const seg of imp.path.path) {
    if (seg.kind !== 'Scalar') return null;
    values.push(seg.value);
  }
  return values;
}

/** An import path as OPA's Ref String() writes it: plain identifiers dotted, the rest bracketed. */
function pathText(head, values) {
  let text = head;
  for (const value of values) {
    text += isString(value) && IDENT.test(value) && !KEYWORD_SET.has(value)
      ? `.${value}`
      : `[${textOf(value)}]`;
  }
  return text;
}

/** An import as OPA's Import String() writes it, the form the shadowing error quotes. */
function importText(imp, values) {
  const base = `import ${pathText(imp.path.head.name, values)}`;
  return imp.alias === null ? base : `${base} as ${imp.alias}`;
}

function dotted(head, values) {
  return [head, ...values.map((v) => (isString(v) ? v : textOf(v)))].join('.');
}

/**
 * Classify one import: 'noop' for a rego/future import (it binds no name; the parser has
 * already recorded any logic keywords it enables), 'ref' for a data/input import. An import
 * OPA's parser rejects outright throws its parse error here, as this stage is the first to
 * see the parsed module.
 */
function classify(imp, values) {
  const head = imp.path.head.name;
  if (values === null) {
    throw regoError(CODES.parse, `invalid import \`${head}\`, path must be ground`);
  }
  if (head === 'rego') {
    if (values.length === 1 && (values[0] === 'v1' || values[0] === 'v2')) return 'noop';
    throw regoError(CODES.parse, `invalid import \`${dotted(head, values)}\`, must be \`rego.v1\``);
  }
  if (head === 'future') {
    const ok = values[0] === 'keywords'
      && (values.length === 1 || (values.length === 2 && FUTURE_KEYWORDS.has(values[1])));
    if (ok) return 'noop';
    throw regoError(
      CODES.parse,
      `invalid import \`${dotted(head, values)}\`, must be \`future.keywords\` or \`future.keywords.<keyword>\``,
    );
  }
  if (head !== 'data' && head !== 'input') {
    throw regoError(
      CODES.parse,
      `unexpected import path, must begin with one of: {data, future, input, rego}, got: ${head}`,
    );
  }
  return 'ref';
}

/** The name an import binds: its alias, else its last segment (the root itself when bare). */
function boundName(imp, values) {
  if (imp.alias !== null) return imp.alias;
  if (values.length === 0) return imp.path.head.name;
  const last = values[values.length - 1];
  if (isString(last)) return last;
  return isNumber(last) ? last.text : String(last);
}

/** Modules in file-name order, as OPA sorts them (`module-10.rego` before `module-2.rego`). */
function orderedModules(modules) {
  return modules
    .map((mod, idx) => ({ mod, name: `module-${idx}.rego` }))
    .sort((a, b) => compareStrings(a.name, b.name))
    .map((entry) => entry.mod);
}

/**
 * Validate one module's imports, answering the alias map (name -> imported ref) it binds and
 * appending its compile errors to `errors`: an import must not shadow `data` or `input`,
 * and no two imports of a module may bind the same name.
 */
function moduleAliases(mod, errors) {
  const aliases = new Map();
  const seen = new Map();
  for (const imp of mod.imports ?? []) {
    const values = segmentValues(imp);
    if (classify(imp, values) === 'noop') continue;
    const name = boundName(imp, values);
    if (name === 'data' || name === 'input') {
      errors.push({ code: CODES.compile, message: `import must not shadow ${name}` });
      continue;
    }
    const first = seen.get(name);
    if (first !== undefined) {
      errors.push({ code: CODES.compile, message: `import must not shadow ${first}` });
      continue;
    }
    seen.set(name, importText(imp, values));
    // Only a plain identifier can be written as a variable; a keyword or non-identifier
    // last segment binds nothing usable, but still takes part in the shadowing check.
    if (IDENT.test(name) && !KEYWORD_SET.has(name)) aliases.set(name, imp.path);
  }
  return aliases;
}

/** resolveImports(program): the `imports` stage. */
export function resolveImports(program) {
  // OPA parses every module before compiling any, so an import its parser rejects is
  // reported (in the order the modules were given) before any compile error.
  for (const mod of program.modules) {
    for (const imp of mod.imports ?? []) classify(imp, segmentValues(imp));
  }
  const errors = [];
  const perModule = orderedModules(program.modules).map((mod) => [mod, moduleAliases(mod, errors)]);
  if (errors.length > 0) throw compileErrors(errors);
  for (const [mod, aliases] of perModule) rewriteModule(mod, aliases);
}

defineStage('imports', resolveImports);
