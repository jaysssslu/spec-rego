# L036-interpolation

Template strings `$"…{expr}…"` and `` $`…{expr}…` ``: values as text, escapes, undefined parts.

The `$` lexeme reads a whole template string as one `template` token whose value is its parts:
literal strings (decoded; `\{` is a plain `{` in both forms, the double-quoted form also reads
the string escapes, the raw form keeps its text as written) alternating with `{expr}` records
holding each template expression's source. In the double-quoted form a string inside an
expression is written with escaped quotes (`{\"foo\"}`); the source handed on writes those
quotes plainly again. The `term` syntax entry reads each expression source as the single
expression it must be, so a `Template` node's `parts` are strings and terms, with `multiline`
for the raw form. An expression carrying `with` modifiers, or a negated one, becomes a
one-part `Template` node with the modifiers (or the negation) on it, a shape the modules stage
and the AST walks already traverse.

Evaluation follows OPA's compiled form, where each template expression is collected as a set
comprehension's values are and handed to `internal.template_string`: a part with no value
renders `<undefined>` instead of making the string undefined, a part with several values
renders as the set of them, one value renders as itself when it is a string and as its Rego
text (`core/text.js`) otherwise, and no binding a part makes is seen outside it. Membership in
a part is a boolean value (`{1 in [2]}` is `"false"`). `internal.template_string(array)`
renders each element the same way: a string as itself, a set as the values it collected
(empty is `<undefined>`), anything else as its Rego text.

A `Template` matcher lets a template string stand as a function argument's pattern: literal
parts stand as written, a part that evaluates renders as it would, and an unbound variable
part takes the text between its neighbouring literals.
