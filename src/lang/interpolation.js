// L036-interpolation: Template strings `$"…{expr}…"` and `` $`…` ``: values as text, escapes,
// undefined parts. Its row is in DESIGN.md "Leaves".
//
// The lexeme reads a whole template string as one token of literal and expression-source parts
// (interpolation/lex.js), the syntax entry reads each expression source as a term
// (interpolation/parse.js), and the node evaluator renders the parts as OPA's compiled form
// does, each expression collected as a set comprehension's values are, so an undefined part is
// `<undefined>` and the string itself is always defined (interpolation/render.js). The matcher
// lets a template string stand as a function argument's pattern.

import { defineBuiltin, defineLexeme, defineMatch, defineNode, defineSyntax } from '../core/registry.js';
import { lexTemplate } from './interpolation/lex.js';
import { parseTemplate } from './interpolation/parse.js';
import { evalTemplate, matchTemplate, templateString } from './interpolation/render.js';

defineLexeme('$', lexTemplate);
defineSyntax('term', 'template', parseTemplate);
defineNode('Template', evalTemplate);
defineMatch('Template', matchTemplate);
defineBuiltin('internal.template_string', { fn: templateString });
