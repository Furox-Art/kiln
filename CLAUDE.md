# kiln

## Comments

- The only comments allowed in code are TSDoc blocks (`/** ... */`) on a declaration: a function, class, interface, type, exported or top-level constant, or a member.
- TSDoc says what the declaration is or does, for someone using it: `/** Reads and parses one JSON or YAML document from a path or URL. */`. A note on why the code is written a certain way is not TSDoc, even inside `/** */`: `/** Raw Swagger is untyped input. */` is not allowed.
- Never write `//` comments, plain `/* */` blocks, or comments in `.py`, `.sh`, `.css`, `.html` or `.githooks/*` files. Never turn a removed comment into TSDoc to keep it. Delete it.
- Allowed exceptions are tool directives only: `// @ts-expect-error`, `// @ts-ignore`, `// biome-ignore <rule>: <reason>`, `/// <reference>`, and a `#!` shebang.
- Strings the generators emit into generated code are output, not comments, and are not covered by this rule.
- `node scripts/check-comments.ts` checks this. It runs in `npm run lint`, the `pre-commit` hook and CI.
