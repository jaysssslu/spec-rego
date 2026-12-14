// L021-not: Negation: `not expr`, undefined as true (DESIGN.md "Evaluation" and the leaf's row in "Leaves").
//
// A plain negated expression is the literal the parser core would build for it, with `negated` set: an `Expr`
// whose term may be a call of `eq` or `assign` (`not a = b`, `not y := x` -- the `locals` stage refuses the
// second, as OPA does). An explicit body, `not { ... }` or a parenthesised body `not (a; b)`, is a `Not`
// literal holding that body. Either way the literal holds exactly when what it negates does not: the inner
// literal or body is evaluated under the env as it stands, only its first success is asked for, and the env
// that goes on is the original one, so nothing the inside bound leaks out. Undefined and `false` inside are
// both "does not hold"; every other value holds. An error thrown inside (a builtin error in strict mode, a
// conflict) is thrown on, never turned into success; a builtin error set aside in non-strict mode leaves the
// inside undefined, so the negation succeeds and the error stays set aside for the strict check at the end.
//
// The evaluation core answers a negated literal itself, so this leaf's evaluator stands in front of it
// (core/eval.js intercept), as the landed leaves do. The core's resolver and checks do not walk a `Not`
// body's literals, so a finisher resolves the calls and rule refs inside one once compilation has passed,
// in the package context of the rule (or query) that holds it, and reports a call of no function there.

import { treeNodeAt } from '../compiler/modules.js';
import { collectBodyLocals, collectBoundNames, dottedNameOf, resolveBody } from '../compiler/modules/resolve.js';
import { walk } from '../core/ast-walk.js';
import { afterStages } from '../core/compile.js';
import { evalBody, evalLiteral, intercept } from '../core/eval.js';
import { CODES, regoError } from '../core/errors.js';
import { defineNode, defineSyntax } from '../core/registry.js';
import { ASSIGN, UNIFY } from '../core/syntax.js';
import { makeBuiltinRef, tryCommaIn } from '../parser/expr.js';

// The `Expr` literal of the expression at the parser's place: a term (a `k, v in xs` included), then
// optionally `=` or `:=` and a second term, as the parser core reads a plain literal.
function exprLiteral(p, start) {
  const term = tryCommaIn(p, p.parseTerm(0));
  if (!p.at('=') && !p.at(':=')) return { kind: 'Expr', text: p.text(start), term, negated: false, with: [] };
  const op = p.next();
  const args = [term, p.parseTerm(0)];
  const fn = makeBuiltinRef(op.value === ':=' ? ASSIGN : UNIFY);
  const call = { kind: 'Call', text: p.text(start), fn, args, target: null, infix: op.value };
  return { kind: 'Expr', text: p.text(start), term: call, negated: false, with: [] };
}

const isAssign = (lit) => lit.term.kind === 'Call' && lit.term.infix === ':=';

const bodyLiteral = (p, token, body) => ({ kind: 'Not', text: p.text(token), body, negated: true, with: [] });

// `not` is already consumed; `token` is it. A `{` opens an explicit body, unless what follows is no body at
// all (`not {1, 2}` is a set term), in which case the expression reading is tried from the same place. A
// `(` groups either one expression (`not (x = 1)`) or a body (`not (a; b)`); an assignment in parentheses
// is a body's, where it declares a local of that body, not a negated assignment.
function parseNot(p, token) {
  if (p.at('{')) {
    const mark = p.mark();
    try {
      p.next();
      return bodyLiteral(p, token, p.parseBody('}'));
    } catch (err) {
      if (err?.code !== CODES.parse) throw err;
      p.reset(mark);
    }
  } else if (p.at('(')) {
    const mark = p.mark();
    try {
      p.next();
      const lit = exprLiteral(p, token);
      p.expect(')');
      if (!isAssign(lit)) return { ...lit, negated: true, text: p.text(token) };
    } catch (err) {
      if (err?.code !== CODES.parse) throw err;
    }
    p.reset(mark);
    p.next();
    return bodyLiteral(p, token, p.parseBody(')'));
  }
  return { ...exprLiteral(p, token), negated: true, text: p.text(token) };
}

// The envs under which a negated literal holds: the original env, once, when the inside yields nothing.
function* evalNot(literal, env) {
  const inner = literal.kind === 'Not'
    ? evalBody(literal.body, env)
    : evalLiteral({ ...literal, negated: false }, env);
  const it = inner[Symbol.iterator]();
  let step;
  try {
    step = it.next();
  } finally {
    it.return?.();
  }
  if (step.done) yield env;
}

defineSyntax('literal', 'not', parseNot);
defineNode('Not', evalNot);
intercept('literal', 'Not', (literal, env) => evalNot(literal, env));

// ---- resolving explicit bodies, which the core's resolver does not walk ----

// The locals a body declares at its top level, scoped to that body: `:=` left sides, `some`
// variables, `some … in` variables. (`every` variables are scoped to the `every` body.)
function declaredIn(body) {
  const out = new Set();
  for (const lit of body) {
    if (lit.kind === 'Expr' && lit.term.kind === 'Call' && lit.term.infix === ':=') {
      collectBoundNames(lit.term.args[0], out);
    } else if (lit.kind === 'Some') {
      for (const v of lit.vars) out.add(v.name);
    } else if (lit.kind === 'SomeIn') {
      if (lit.key) collectBoundNames(lit.key, out);
      collectBoundNames(lit.value, out);
    }
  }
  return out;
}

const without = (map, names) => new Map([...map].filter(([name]) => !names.has(name)));

// Rename the variables `map` names wherever they occur under `node`, in place, respecting the
// scopes that redeclare a name: a nested explicit body, an `every`, a comprehension. A
// `some … in` domain and an assignment's right side read the scope outside their own
// declaration, so the names they declare are not renamed there.
function renameVars(node, map) {
  if (map.size === 0 || node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) renameVars(item, map);
    return;
  }
  if (node.kind === 'Var') {
    if (map.has(node.name)) node.name = map.get(node.name);
    return;
  }
  if (node.kind === 'Not') {
    renameVars(node.body, without(map, declaredIn(node.body)));
    renameVars(node.with, map);
    return;
  }
  if (node.kind === 'Every') {
    const own = new Set();
    if (node.key) collectBoundNames(node.key, own);
    collectBoundNames(node.value, own);
    renameVars(node.domain, map);
    renameVars(node.body, without(map, own));
    renameVars(node.with, map);
    return;
  }
  if (node.kind === 'ArrayCompr' || node.kind === 'SetCompr' || node.kind === 'ObjectCompr') {
    const inner = without(map, declaredIn(node.body));
    renameVars(node.term ?? node.key, inner);
    renameVars(node.value, inner);
    renameVars(node.body, inner);
    return;
  }
  if (node.kind === 'SomeIn') {
    const own = new Set();
    if (node.key) collectBoundNames(node.key, own);
    collectBoundNames(node.value, own);
    renameVars(node.key, map);
    renameVars(node.value, map);
    renameVars(node.domain, without(map, own));
    renameVars(node.with, map);
    return;
  }
  if (node.kind === 'Expr' && node.term.kind === 'Call' && node.term.infix === ':=') {
    const own = new Set();
    collectBoundNames(node.term.args[0], own);
    renameVars(node.term.args[0], map);
    renameVars(node.term.args[1], without(map, own));
    renameVars(node.with, map);
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key !== 'target') renameVars(value, map);
  }
}

let renameCounter = 0;

// A local declared inside an explicit body shadows an outer variable of the same name
// (`x := 1; not { x := 2; x = 2 }`): rename it apart, as the locals stage would have had it
// walked this body, so the assignment does not meet the outer binding.
function renameLocals(body) {
  const declared = declaredIn(body);
  if (declared.size === 0) return;
  const id = renameCounter;
  renameCounter += 1;
  renameVars(body, new Map([...declared].map((name) => [name, `$not${id}$${name}`])));
}

function aliasesOf(mod) {
  const aliases = new Map();
  for (const imp of mod.imports ?? []) {
    if (imp.path.head.name !== 'data') continue;
    const last = imp.path.path[imp.path.path.length - 1];
    const name = imp.alias ?? (typeof last?.value === 'string' ? last.value : null);
    if (name !== null && !aliases.has(name)) aliases.set(name, { ref: imp.path, text: imp.text });
  }
  return aliases;
}

function packageRules(program) {
  const byPackage = new Map();
  for (const mod of program.modules) {
    const key = mod.package.path.map((s) => s.value).join('\u0000');
    if (!byPackage.has(key)) byPackage.set(key, new Set());
    for (const rule of mod.rules) byPackage.get(key).add(rule.ref.head.name);
  }
  return byPackage;
}

// The names bound around a rule's body: its arguments and the locals its body declares at its top level.
function ruleLocals(rule) {
  const locals = new Set();
  for (let link = rule; link !== null && link !== undefined; link = link.else) {
    for (const arg of link.args ?? []) collectBoundNames(arg, locals);
    collectBodyLocals(link.body, locals);
  }
  return locals;
}

// A call inside an explicit body that resolution left with no target and no local of its name is a call of
// an undefined function, as the core's checks report one anywhere else.
function checkCalls(body, locals) {
  const bound = new Set(locals);
  collectBodyLocals(body, bound);
  walk(body, (node) => {
    if (node.kind === 'Not') return false; // a nested body is checked when it is resolved, a pass later
    if (node.kind !== 'Call' || node.target !== null) return undefined;
    const name = dottedNameOf(node.fn);
    if (name !== null && !bound.has(node.fn.head.name)) {
      throw regoError(CODES.type, `undefined function ${name}`);
    }
  });
}

function resolveNotBodies(program) {
  const packages = packageRules(program);
  const processed = new Set();
  // Resolving a body copies the literals in it, a nested `Not` included, so walk again until every `Not`
  // found has been resolved; each pass reaches one level deeper than the last.
  for (;;) {
    const found = [];
    const collect = (roots, ctx) => walk(roots, (node) => {
      if (node.kind === 'Not' && !processed.has(node)) found.push([node, ctx]);
    });
    for (const mod of program.modules) {
      const key = mod.package.path.map((s) => s.value).join('\u0000');
      const base = {
        tree: program.tree,
        lookupNode: treeNodeAt,
        pkgScalars: mod.package.path,
        pkgRules: packages.get(key) ?? new Set(),
        aliases: aliasesOf(mod),
      };
      for (const rule of mod.rules) collect([rule], { ...base, locals: ruleLocals(rule) });
    }
    collect(program.query, {
      tree: program.tree, lookupNode: treeNodeAt, pkgScalars: [], pkgRules: new Set(), aliases: new Map(), locals: new Set(),
    });
    if (found.length === 0) return;
    for (const [node, ctx] of found) {
      processed.add(node);
      renameLocals(node.body);
      node.body = resolveBody(node.body, ctx);
      checkCalls(node.body, ctx.locals);
    }
  }
}

afterStages(resolveNotBodies);
