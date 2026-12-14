// The parse function of template strings (L036-interpolation): the token's literal parts stand
// as strings and each template expression's source is read as the single expression it must be,
// so the Template node's parts are strings and terms (DESIGN.md "The AST").
//
// A template expression may carry `with` modifiers, and may be negated; neither fits a bare
// term, so such a part is a Template node of one part, the term, with the modifiers (or the
// negation) on it. That shape is one the rest of the program already walks: the modules stage
// resolves a Template's parts, and a literal's `with` entries are walked wherever they stand.
// Its value is the term's value under the modifiers, which the evaluator reads back.

import { parseQuery } from '../../parser/parser.js';

// The term of one template expression's source, wrapped when it is negated or modified.
function parsePart(p, source) {
  const literals = parseQuery(source);
  if (literals.length !== 1 || literals[0].kind !== 'Expr') {
    p.fail('expected a single expression in template string');
  }
  const literal = literals[0];
  if (!literal.negated && literal.with.length === 0) return literal.term;
  const node = { kind: 'Template', text: source, parts: [literal.term], multiline: false };
  if (literal.negated) node.negated = true;
  if (literal.with.length > 0) node.with = literal.with;
  return node;
}

/** The Template node of the template token `token`, already consumed by the parser core. */
export function parseTemplate(p, token) {
  const parts = token.value.map((part) => (typeof part === 'string' ? part : parsePart(p, part.expr)));
  return { kind: 'Template', text: token.text, parts, multiline: token.text[1] === '`' };
}
