# Contributing to kiln

Thanks for helping. This page covers what makes a pull request easy to merge, so your time goes into the fix rather than back-and-forth.

## 1. Claim an issue first

- Pick an open issue. [`good first issue`](https://github.com/drfarr/kiln/labels/good%20first%20issue) is a good place to start.
- **Comment on the issue to say you're working on it.** It then gets assigned to you, and nobody else, maintainer included, starts the same fix.
- If the issue is already assigned, or a pull request already links to it, pick another one, or ask on the issue whether help is wanted.
- For a change that has no issue yet, open one first. Agreeing on the approach up front saves you rework.

## 2. Set up

You need Node 22.18 or later.

```bash
npm install
```

`npm install` also turns on two git hooks. `pre-commit` runs the lint and comment checks on your staged files, and `commit-msg` checks your commit message. They catch most review comments before you push.

## 3. Before you open the pull request

Rebase onto the latest `main`, because the rules below sometimes change.

```bash
git fetch origin && git rebase origin/main
```

Then run all four checks. CI runs the same ones.

```bash
npm run typecheck
```

```bash
npm run lint
```

```bash
npm test
```

```bash
npm run build
```

The Python client tests need Python 3.10+ with `pydantic` 2 and `httpx`, and skip without them. See [Development](README.md#development).

## 4. House rules

- **One fix, with its test.** Add a test that fails without your change and passes with it. Keep unrelated changes for another pull request.
- **Comments are TSDoc only.** No `//` or plain `/* */` comments. A note on _why_ the code is written a certain way belongs in the pull request description, not the code. See [Comments](README.md#comments). `npm run lint` checks this.
- **Commit messages follow Conventional Commits**, for example `fix(parse): keep anyOf when oneOf is present`. See [Commit messages](README.md#commit-messages).
- **Generated code must work where it runs.** The TypeScript client sends every request through the standard `fetch`, in browsers and in Node. The Python client uses `httpx`. If a spec feature can't work there, raise it on the issue instead of generating code that throws. The HTTP `TRACE` method is one example: OpenAPI allows it, but `fetch` refuses it.

## 5. Using AI tools

That's fine. Say so in the pull request, and run and read everything yourself before you open it. You are the author, and reviews go to you.

## 6. Review

Reviews are comments, not verdicts. Most pull requests need a round of small changes, and that's normal. Push fixes as new commits to the same branch. There's no need to open a new pull request.
