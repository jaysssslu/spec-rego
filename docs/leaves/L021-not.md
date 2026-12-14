# L021-not: Negation

`not expr` holds exactly when `expr` does not: when it is undefined, and when its value is `false`. Every
other value holds, so its negation does not. The inside is evaluated under the environment as it stands and
only its first success is asked for; the environment that continues is the original one, so a variable the
inside bound is not bound after it. An error thrown inside — a builtin error under `--strict-builtin-errors`,
a rule conflict — propagates; a builtin error set aside in non-strict mode leaves the inside undefined, so
the negation holds and the error remains set aside.

The parse function registered for the `not` literal builds:

- for `not expr`, the `Expr` literal the parser core would build for `expr` (a term, a `k, v in xs`, or a
  term with `=`/`:=` and a second term), with `negated` set — so `with` modifiers and `and`/`or` after it
  are the core's, and a negated assignment is refused by the `locals` stage as OPA refuses it;
- for an explicit body `not { ... }` or a parenthesised body `not (a; b)`, a `Not` literal holding the body,
  whose locals are its own. A `{` that opens no body (`not {1, 2}`) falls back to the expression reading, a
  set term. `not (x = 1)` is the negated expression; an assignment in parentheses is a body's.

The evaluator is registered as the `Not` node and stands in front of the evaluation core's own negated-literal
handling through `intercept('literal', 'Not', ...)`, as the landed leaves stand in front of the core. The
core's resolver does not walk an explicit body's literals, so a finisher (`afterStages`) resolves the calls
and rule references inside one in the package context of the containing rule or query, and reports a call of
an undefined function there.
