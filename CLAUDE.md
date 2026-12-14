# kiln

## Comments

- The only comments allowed in code are TSDoc blocks (`/** ... */`) on a declaration: a function, class, interface, type, exported or top-level constant, or a member.
- Never write `//` comments, plain `/* */` blocks, or comments in `.py`, `.sh`, `.css`, `.html` or `.githooks/*` files. Put the reason in TSDoc on the nearest declaration, or leave it out.
- Allowed exceptions are tool directives only: `// @ts-expect-error`, `// @ts-ignore`, `// biome-ignore <rule>: <reason>`, `/// <reference>`, and a `#!` shebang.
- Strings the generators emit into generated code are output, not comments, and are not covered by this rule.
- `node scripts/check-comments.ts` checks this. It runs in `npm run lint`, the `pre-commit` hook and CI.
