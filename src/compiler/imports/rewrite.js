// Alias rewriting for L016-imports: every use of an imported name in a module becomes the
// data/input ref it was imported from, unless a local declaration of the same name shadows it
// (a function argument, a `:=` or `some` declaration, a `some … in` / `every` variable, a
// comprehension local, or a variable segment of a rule head). The `modules` stage then sees
// only data/input refs and resolves rule names and call targets as usual.

function refFrom(path, extraPath, text) {
  return {
    kind: 'Ref',
    text,
    head: { kind: 'Var', name: path.head.name, text: path.head.name },
    path: [...path.path, ...extraPath],
  };
}

/** The variables a pattern term declares: a Var, or Vars nested in arrays, sets and objects. */
export function collectPatternVars(node, out) {
  if (!node || typeof node !== 'object') return;
  if (node.kind === 'Var') out.add(node.name);
  else if (node.kind === 'ArrayTerm' || node.kind === 'SetTerm') {
    for (const item of node.items) collectPatternVars(item, out);
  } else if (node.kind === 'ObjectTerm') {
    for (const [k, v] of node.entries) {
      collectPatternVars(k, out);
      collectPatternVars(v, out);
    }
  }
}

function isAssign(node) {
  return node.kind === 'Call' && (node.infix === ':=' || node.fn?.head?.name === 'assign');
}

/** Locals a body declares at its top level: `:=` left sides, `some` vars, `some … in` vars. */
function collectBodyLocals(body, out) {
  for (const lit of body) {
    if (lit.kind === 'Expr' && isAssign(lit.term)) collectPatternVars(lit.term.args[0], out);
    else if (lit.kind === 'Some') for (const v of lit.vars) out.add(v.name);
    else if (lit.kind === 'SomeIn') {
      if (lit.key) collectPatternVars(lit.key, out);
      collectPatternVars(lit.value, out);
    }
  }
}

function rewritePattern(node, aliases, locals) {
  if (!node || typeof node !== 'object' || node.kind === 'Var') return node;
  if (node.kind === 'ArrayTerm' || node.kind === 'SetTerm') {
    return { ...node, items: node.items.map((x) => rewritePattern(x, aliases, locals)) };
  }
  if (node.kind === 'ObjectTerm') {
    const entries = node.entries.map(([k, v]) => [
      rewritePattern(k, aliases, locals),
      rewritePattern(v, aliases, locals),
    ]);
    return { ...node, entries };
  }
  return rewriteTerm(node, aliases, locals);
}

function rewriteCompr(node, aliases, locals) {
  const inner = new Set(locals);
  collectBodyLocals(node.body, inner);
  const body = rewriteBody(node.body, aliases, inner);
  if (node.kind === 'ObjectCompr') {
    return {
      ...node,
      key: rewriteTerm(node.key, aliases, inner),
      value: rewriteTerm(node.value, aliases, inner),
      body,
    };
  }
  return { ...node, term: rewriteTerm(node.term, aliases, inner), body };
}

function rewriteCall(node, aliases, locals) {
  const fn = rewriteTerm(node.fn, aliases, locals);
  const args = node.args.map((arg, i) => (isAssign(node) && i === 0
    ? rewritePattern(arg, aliases, locals)
    : rewriteTerm(arg, aliases, locals)));
  return { ...node, fn, args };
}

export function rewriteTerm(node, aliases, locals) {
  if (!node || typeof node !== 'object') return node;
  switch (node.kind) {
    case 'Var': {
      const path = locals.has(node.name) ? undefined : aliases.get(node.name);
      return path === undefined ? node : refFrom(path, [], node.text);
    }
    case 'Ref': {
      const path = node.path.map((s) => rewriteTerm(s, aliases, locals));
      if (node.head.kind === 'Var' && !locals.has(node.head.name)) {
        const target = aliases.get(node.head.name);
        if (target !== undefined) return refFrom(target, path, node.text);
      }
      return { ...node, head: rewriteTerm(node.head, aliases, locals), path };
    }
    case 'Call':
      return rewriteCall(node, aliases, locals);
    case 'ArrayTerm':
    case 'SetTerm':
      return { ...node, items: node.items.map((x) => rewriteTerm(x, aliases, locals)) };
    case 'ObjectTerm':
      return {
        ...node,
        entries: node.entries.map(([k, v]) => [rewriteTerm(k, aliases, locals), rewriteTerm(v, aliases, locals)]),
      };
    case 'ArrayCompr':
    case 'SetCompr':
    case 'ObjectCompr':
      return rewriteCompr(node, aliases, locals);
    case 'Template':
      return {
        ...node,
        parts: node.parts.map((p) => (typeof p === 'string' ? p : rewriteTerm(p, aliases, locals))),
      };
    default:
      return node;
  }
}

function rewriteWith(mods, aliases, locals) {
  return mods.map((m) => ({
    target: rewriteTerm(m.target, aliases, locals),
    value: rewriteTerm(m.value, aliases, locals),
  }));
}

function rewriteLiteral(lit, aliases, locals) {
  const withMods = lit.with?.length > 0 ? rewriteWith(lit.with, aliases, locals) : lit.with;
  switch (lit.kind) {
    case 'Expr':
      return { ...lit, term: rewriteTerm(lit.term, aliases, locals), with: withMods };
    case 'Some':
      return { ...lit, with: withMods };
    case 'SomeIn': {
      // The domain is read outside the declaration: `some bar in bar` iterates the import.
      const outer = new Set(locals);
      const own = new Set();
      if (lit.key) collectPatternVars(lit.key, own);
      collectPatternVars(lit.value, own);
      for (const name of own) outer.delete(name);
      return {
        ...lit,
        key: lit.key ? rewritePattern(lit.key, aliases, locals) : lit.key,
        value: rewritePattern(lit.value, aliases, locals),
        domain: rewriteTerm(lit.domain, aliases, outer),
        with: withMods,
      };
    }
    case 'Every': {
      const inner = new Set(locals);
      if (lit.key) collectPatternVars(lit.key, inner);
      collectPatternVars(lit.value, inner);
      return {
        ...lit,
        key: lit.key ? rewritePattern(lit.key, aliases, locals) : lit.key,
        value: rewritePattern(lit.value, aliases, locals),
        domain: rewriteTerm(lit.domain, aliases, locals),
        body: rewriteBody(lit.body, aliases, inner),
        with: withMods,
      };
    }
    case 'And':
    case 'Or':
      return {
        ...lit,
        left: rewriteBody(lit.left, aliases, locals),
        right: rewriteBody(lit.right, aliases, locals),
        with: withMods,
      };
    default: {
      const out = { ...lit, with: withMods };
      if (Array.isArray(lit.body)) out.body = rewriteBody(lit.body, aliases, locals);
      if (lit.term) out.term = rewriteTerm(lit.term, aliases, locals);
      return out;
    }
  }
}

export function rewriteBody(body, aliases, baseLocals) {
  const locals = new Set(baseLocals);
  collectBodyLocals(body, locals);
  return body.map((lit) => rewriteLiteral(lit, aliases, locals));
}

function rewriteRule(rule, aliases) {
  const locals = new Set();
  if (rule.args) for (const arg of rule.args) collectPatternVars(arg, locals);
  for (const seg of rule.ref.path) if (seg.kind !== 'Scalar') collectPatternVars(seg, locals);
  if (rule.kind === 'object' && rule.key) collectPatternVars(rule.key, locals);
  // A head term's variable is the body's local when the body declares it
  // (`p := q if { q := 1 }` reads the local, not an imported q).
  collectBodyLocals(rule.body, locals);

  if (rule.args) rule.args = rule.args.map((arg) => rewritePattern(arg, aliases, locals));
  rule.ref = { ...rule.ref, path: rule.ref.path.map((s) => rewriteTerm(s, aliases, locals)) };
  if (rule.key) {
    rule.key = rule.kind === 'object'
      ? rewritePattern(rule.key, aliases, locals)
      : rewriteTerm(rule.key, aliases, locals);
  }
  if (rule.value) rule.value = rewriteTerm(rule.value, aliases, locals);
  rule.body = rewriteBody(rule.body, aliases, locals);
  if (rule.else) rewriteRule(rule.else, aliases);
}

/** Rewrite every imported-name use in `mod`'s rules to the ref `aliases` maps it to. */
export function rewriteModule(mod, aliases) {
  if (aliases.size === 0) return;
  for (const rule of mod.rules) rewriteRule(rule, aliases);
}
