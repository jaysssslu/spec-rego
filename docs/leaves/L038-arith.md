# L038-arith: Arithmetic

`+`, `-`, `*`, `/`, `%` (`plus`, `minus`, `mul`, `div`, `rem`) and unary minus, which the parser already
spells `minus(0, x)` (a negated numeric literal keeps its text, so `-0` is a scalar). `minus` of two sets is
set difference; every other operand is a number.

OPA v1.23.0 computes these in Go's `math/big.Float`: each operand's decimal text is parsed at precision 64,
the exact result is rounded once to 64 mantissa bits, to nearest, ties to even, and the result's text is
`FloatToNumber`'s — `Text('f', -1)` for an integer (always printed whole, however large), else `Text('g', -1)`,
the shortest decimal identifying the 64-bit value, in scientific form below `1e-4` and from `1e6`
(`1e-05`, `1.2345675e+06`). So `0.1 + 0.2` is `0.3`, `1 / 3` is `0.33333333333333333334`, and an integer past
64 bits keeps only its top 64. A float here is `{neg, mant, exp}` with `2^63 <= mant < 2^64`; every operation
forms its exact rational result with bigints and rounds it once, as `big.Float` does. Signed zero follows
`big.Float`: `-0 + -0` and `0 * -1` are `-0`, `0 - 0` is `0`.

Errors are OPA's: `div: divide by zero`, `rem: modulo by zero`, and `rem: modulo on floating-point number`
(a non-integer operand, judged after the 64-bit conversion, checked before the zero divisor); the remainder
takes the dividend's sign. A wrong operand type is an `eval_type_error` naming the position — for `minus`
the second operand must match the first (`{1} - 1`: operand 2 must be set; `1 - {1}`: must be number).

L005-eval answers these five names inside the evaluator (`eval/eval/builtins.js` `SIMPLE_BUILTINS`) as a
stopgap, with exact decimal arithmetic and no set difference or operand errors. This module retires the five
names from `SIMPLE_BUILTINS`, as L015-compare does for its six, so the evaluator's builtin-table path calls
the functions registered here. It also exports `add`/`subtract`/`multiply`/`divide` over `RegoNumber`s for
callers that need a sum, difference, product or quotient without the builtin table.
