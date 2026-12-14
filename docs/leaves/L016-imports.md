# L016-imports

Imports: `import data.…` and `import input.…`, with and without `as`, the no-op imports
(`rego.v1`, `rego.v2`, `future.keywords`, `future.keywords.*`), and their compile errors.

The leaf registers the `imports` compile stage (`resolveImports(program)` in
`src/compiler/imports.js`), which runs before `modules`:

- Each module's imports are validated. A `rego`/`future` import that is not a known no-op
  (`rego.v1`, `rego.v2`, `future.keywords`, `future.keywords.<keyword>` for `in`, `every`,
  `if`, `contains`, `and`, `or`, `not`) is a parse error, as is a non-ground import path.
  No-op imports bind no name and may repeat and combine.
- A data/input import binds its alias, or its last segment when it has no alias (the root
  itself for a bare `import data` / `import input`). Binding `data` or `input`, or a name
  another import of the same module already binds, is a compile error:
  `import must not shadow data`, `import must not shadow import data.lib as x`, in
  file-name module order, then source order.
- Every use of a bound name in the module's rules is rewritten to the imported ref
  (`src/compiler/imports/rewrite.js`): a bare name, a ref head, and a call's function ref
  alike, in rule heads' segments, keys, values, bodies, `with` modifiers and nested
  bodies. A local declaration of the same name — a function argument, `:=`, `some`,
  `some … in`, `every`, a comprehension local, a rule-head variable segment — shadows the
  import in its scope; the import shadows a rule of the same name in the package. The
  `modules` stage then resolves the resulting data/input refs as usual.
