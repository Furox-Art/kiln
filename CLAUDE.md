# kiln

## Comments

- The only comments allowed in code are TSDoc blocks, written the way https://tsdoc.org/ shows them: a block of several lines directly above a top-level function, class, interface, type, enum or constant, or a member of one.

  ```ts
  /**
   * Loads a spec from a path or URL, pulling in any other files or URLs it references.
   *
   * @param input - Path or http(s) URL of the spec.
   * @returns The bundled document.
   */
  ```

- TSDoc says what the declaration is or does, for someone using it. A note on why the code is written a certain way is not TSDoc, even inside `/** */`.
- Not allowed: one-line `/** ... */` blocks, file headers, TSDoc inside a function body, `//` comments, plain `/* */` blocks, and any comment in `.py`, `.sh`, `.css`, `.html` or `.githooks/*` files.
- Never turn a removed comment into TSDoc to keep it. Delete it.
- Allowed exceptions are tool directives only: `// @ts-expect-error`, `// @ts-ignore`, `// biome-ignore <rule>: <reason>`, `/// <reference>`, and a `#!` shebang.
- Strings the generators emit into generated code are output, not comments, and are not covered by this rule.
- `node scripts/check-comments.ts` checks this. It runs in `npm run lint`, the `pre-commit` hook and CI. `npm run fix` deletes the TypeScript comments it reports.
