// The evaluation of template strings (L036-interpolation) and of internal.template_string.
//
// A template expression is a closure, as OPA compiles it: the compiler rewrites each one into a
// set comprehension collecting its values and hands the sets to internal.template_string. So a
// part with no value renders `<undefined>` rather than making the string undefined, a part with
// several values renders as the set of them, and no binding a part makes is seen outside it.
// One value renders as itself when it is a string and as its Rego text (core/text.js) otherwise.

import { evalLiteral, evaluate } from '../../core/eval.js';
import { operandOf } from '../../core/operands.js';
import { textOf } from '../../core/text.js';
import { holds, isSet, keyOf, setOf } from '../../core/value.js';

const UNDEFINED = '<undefined>';
// The variable a `with` part's value is bound to while its modifiers are applied. No source
// name holds a `$`, so it cannot meet a variable of the program.
const CAPTURE = '$template';

const isMember = (term) => term.kind === 'Call' && term.target?.kind === 'builtin'
  && (term.target.name === 'internal.member_2' || term.target.name === 'internal.member_3');

// The distinct values among `values`, by value equality, first spelling standing.
function distinct(values) {
  const seen = new Set();
  const out = [];
  for (const value of values) {
    const key = keyOf(value);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(value);
    }
  }
  return out;
}

// The distinct values of `term` under `env`, its bindings left behind. Membership is a boolean
// value here (`{1 in [2]}` is "false"), where as a literal it only holds or not.
function valuesOf(term, env) {
  if (isMember(term)) {
    const literal = { kind: 'Expr', text: term.text, term, negated: false, with: [] };
    for (const _e of evalLiteral(literal, env)) return [true];
    return [false];
  }
  return distinct([...evaluate(term, env)].map(([value]) => value));
}

// The values of a part carrying `with` modifiers: the literal `CAPTURE := term` under them,
// which is the `with` evaluator's own reading, each value it binds the capture to.
function valuesWith(term, env, mods) {
  if (isMember(term)) {
    const literal = { kind: 'Expr', text: term.text, term, negated: false, with: mods };
    for (const _e of evalLiteral(literal, env)) return [true];
    return [false];
  }
  const capture = { kind: 'Var', name: CAPTURE, text: CAPTURE };
  const fn = { kind: 'Ref', text: 'assign', head: { kind: 'Var', name: 'assign', text: 'assign' }, path: [] };
  const call = { kind: 'Call', text: term.text, fn, args: [capture, term], target: { kind: 'builtin', name: 'assign' }, infix: ':=' };
  const literal = { kind: 'Expr', text: term.text, term: call, negated: false, with: mods };
  return distinct([...evalLiteral(literal, env)].map((e) => e.lookup(CAPTURE)));
}

// One value as a template renders it: a string as itself, anything else as its Rego text.
const shown = (value) => (typeof value === 'string' ? value : textOf(value));

// The text of a part's values: none is `<undefined>`, several are the set of them.
function shownValues(values) {
  if (values.length === 0) return UNDEFINED;
  if (values.length === 1) return shown(values[0]);
  return textOf(setOf(values));
}

// The string a Template node's parts make under `env`.
function renderParts(parts, env) {
  let out = '';
  for (const part of parts) out += typeof part === 'string' ? part : shownValues(valuesOf(part, env));
  return out;
}

/**
 * The [value, env] pairs of a Template node: the one string it makes, in the env it was given.
 * A part wrapped for its `with` modifiers or its negation (parse.js) answers the term's value
 * under them, or the negation's boolean, for the template around it to render.
 */
export function* evalTemplate(node, env) {
  if (node.with?.length > 0 || node.negated) {
    const values = node.with?.length > 0 ? valuesWith(node.parts[0], env, node.with) : valuesOf(node.parts[0], env);
    if (node.negated) yield [!values.some(holds), env];
    else yield [shownValues(values), env];
    return;
  }
  yield [renderParts(node.parts, env), env];
}

// One element of internal.template_string's array: a literal string as itself, a set as the
// values it collected (empty is `<undefined>`, one is that value, several are the set), and
// any other value as its Rego text.
function elementText(value) {
  if (typeof value === 'string') return value;
  if (isSet(value)) return shownValues(value.values());
  return textOf(value);
}

/** internal.template_string(array): the array's elements rendered and joined. */
export function templateString(args, bctx) {
  const parts = operandOf(bctx.name, 1, args[0], 'array');
  return parts.map(elementText).join('');
}

// The ends an unbound variable part may take in `value` from `pos`: where the literal after it
// next stands, or every end when no literal follows to bound it.
function candidateEnds(parts, index, value, pos) {
  const next = parts[index + 1];
  if (typeof next === 'string' && next !== '') {
    const ends = [];
    for (let at = value.indexOf(next, pos); at !== -1; at = value.indexOf(next, at + 1)) ends.push(at);
    return ends;
  }
  return Array.from({ length: value.length - pos + 1 }, (_, i) => pos + i);
}

function* matchParts(parts, index, value, pos, env) {
  if (index === parts.length) {
    if (pos === value.length) yield env;
    return;
  }
  const part = parts[index];
  if (typeof part === 'string') {
    if (value.startsWith(part, pos)) yield* matchParts(parts, index + 1, value, pos + part.length, env);
    return;
  }
  if (part.kind === 'Var' && !env.isBound(part.name)) {
    for (const end of candidateEnds(parts, index, value, pos)) {
      yield* matchParts(parts, index + 1, value, end, env.bind(part.name, value.slice(pos, end)));
    }
    return;
  }
  const text = shownValues(valuesOf(part, env));
  if (value.startsWith(text, pos)) yield* matchParts(parts, index + 1, value, pos + text.length, env);
}

/**
 * The envs under which a Template term matches the known `value`, as a function argument's
 * pattern must: literal parts stand as written, a part that evaluates renders as it would, and
 * an unbound variable part takes the text between its neighbouring literals, for the body
 * around it to hold it to (the template-string function argument of the examples).
 */
export function* matchTemplate(term, value, env) {
  if (typeof value !== 'string') return;
  yield* matchParts(term.parts, 0, value, 0, env);
}
