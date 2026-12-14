<p align="center">
  <img src=".github/logo.png" alt="kiln logo: a smiling brick kiln" width="180">
</p>

# kiln

[![npm](https://img.shields.io/npm/v/@dan.farr/kiln)](https://www.npmjs.com/package/@dan.farr/kiln)

Generate a typed TypeScript client from your OpenAPI spec, and know the moment the API changes underneath you.

- **See what a spec change breaks.** Every regeneration prints a changelog (breaking, warning, info) and the exact lines in your code that call anything that broke.
- **Catch drift between the spec and the live API.** One call in development and every JSON response is checked against the spec.

## Features

- Reads OpenAPI 3.0, 3.1 and Swagger 2.0, including multi-file specs.
- One standalone, tree-shakeable function per operation, with every documented status typed.
- A fetch runtime of 2.0 kB gzipped, with no dependencies.
- Optional generators for TanStack Query v5, pagination iterators, Zod schemas and a mock `fetch`.
- A Python generator: Pydantic models and httpx clients, blocking and asyncio.
- Deterministic output in a fixed number of files, however large the spec.
- A `--check` mode and a spec diff command for CI.
- A plugin API for generating anything else from the parsed spec.

## Quick start

```bash
npm install --save-dev @dan.farr/kiln
```

```bash
npx kiln generate --input openapi.yaml --output src/api
```

Needs Node 22.18 or later. The package is `@dan.farr/kiln`; the command it installs is `kiln`.

Then call the API with the generated functions:

```ts
import { configure, getPet, listPets, unwrap } from './api';

configure({ baseUrl: 'https://api.example.com', headers: () => ({ authorization: `Bearer ${token}` }) });

// Every documented status is typed. No try/catch needed.
const result = await getPet({ path: { petId: 1 } });
if (result.ok)
  result.data; // Pet
else if (result.status === 404) result.error; // Problem

// Or get the data and throw ApiError on any error response.
const pets = await unwrap(listPets({ query: { limit: 10 } }));
```

For more than one API address or token in the same process, give each client its own configuration:

```ts
import { createClient } from './api';

const api = createClient({ baseUrl: 'https://api.example.com', headers: () => ({ authorization: `Bearer ${token}` }) });
const pet = await api.getPet({ path: { petId: 1 } });
```

A client's methods are the same functions, with the same types. Nothing set on one client reaches another, or the functions you import directly. To use a client's configuration with the page iterators or query options, pass it as `{ client: config }` in the request options.

### Auth from the spec

When the spec declares security schemes, give your credentials by scheme name and every operation sends the ones it asks for:

```ts
import { createClient } from './api';

const api = createClient({
  baseUrl: 'https://api.example.com',
  auth: { bearerAuth: () => getToken(), apiKey: 'k_123' },
});
```

- The names are typed from the spec, so a scheme that is not there is a compile error. `configure({ auth })` takes the same object.
- HTTP bearer, OAuth 2 and OpenID Connect send `Authorization: Bearer <token>`. HTTP basic takes `{ username, password }`. API keys go in the header, query parameter or cookie the spec names.
- A credential can be a value or a function, called before each request that needs it.
- Where an operation accepts several schemes, the first one you have every credential for is sent. An operation that asks for none gets none, and a header passed for one call still wins.
- Swagger 2.0 `securityDefinitions` work the same way. Getting an OAuth token is left to you: kiln sends it.

## What a regeneration looks like

```text
API changes since the last generation: 2 breaking, 1 warning, 0 info

  BREAKING  getPet  response 200 → meta: property removed
  BREAKING  listPets  query.limit: now required
  WARNING   getPet  response 200 → status: enum value added: "pending"

Call sites to check for listPets (2):
  src/page.ts:1  import { getPet, listPets } from './api';
  src/page.ts:4  export const all = () => listPets({ query: { limit: 10 } });
```

With TypeScript installed in your project, call sites are found by symbol, not by text: renamed imports, `import * as api`, re-exports, the generated query options and the page iterators are followed, and comments or unrelated functions with the same name are left out. Without it, or in `.vue`, `.svelte` and `.astro` files, it is a text search.

Changes are judged from the caller's side, so direction matters: a new enum value is safe in a request and a warning in a response; a property becoming optional is safe in a request and breaking in a response.

## Generators

`types`, `client` and `drift` run by default. Add the others with `--plugins types,client,drift,query,pages,zod,mocks` or in the config.

### drift: is the API still what the spec says?

```ts
import { enableDriftDetection } from './api/drift';

if (import.meta.env.DEV) enableDriftDetection();
// [kiln] API drift in getPet (status 200):
//   $.id: expected number, got string
//   $.name: required by the spec but missing
//   $.secret: returned by the API but not in the spec
```

It checks responses from every client, `createClient` ones included, and it works alongside your own `onResult`. It returns a function that turns it off again. To hear every result yourself the same way, use `addResultListener(event => …)` from the generated client, which also returns a remover.

#### Contract tests in CI

Run your integration tests against a real API (staging, or the backend started in CI) and fail the build when a response disagrees with the spec:

```ts
import { after, before } from 'node:test'; // or Vitest's beforeAll / afterAll
import { recordDrift, type DriftRecording } from './api/drift';

let drift: DriftRecording;
before(() => {
  drift = recordDrift();
});
after(() => {
  drift.stop();
  console.log(drift.coverage()); // { total, called, missing }: the operations no test called
  drift.assertNoDrift();
});
```

`assertNoDrift()` throws a `DriftError` that lists each issue once:

```
The API drifted from the spec in 3 responses:
  getPet (status 200), 2 responses:
    $.name: required by the spec but missing
    $.id: expected number, got string
  getPet (status 500):
    $: status 500 is not in the spec for this operation
```

To require coverage too, add `assert.deepEqual(drift.coverage().missing, [])`. A recording sees the calls made in its own process, so with a runner that splits test files across workers, record in a setup file that every test file loads.

### query: TanStack Query v5

Plain option objects with no import from TanStack, so one file serves the React, Vue, Svelte and Solid adapters.

```ts
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { createPetMutation, getPetQuery, listOwnersInfiniteQuery } from './api/queries';

const pet = useQuery(getPetQuery({ path: { petId: 1 } }));
const owners = useInfiniteQuery(listOwnersInfiniteQuery());
const create = useMutation(createPetMutation());
```

Infinite queries are generated wherever the pagination style is recognisable from the spec: a `page` or `offset` parameter with a list response, a string or numeric cursor parameter with a `next_cursor`-style field, or Stripe's `starting_after` with `has_more`. On GitHub that is 169 operations, on Stripe 124.

### pages: every page, or every item, in a loop

For each operation with a recognisable pagination style (the same ones as above), an async iterator over its pages and one over its items. No dependencies.

```ts
import { listOwnersItems, listOwnersPages } from './api/pages';

for await (const owner of listOwnersItems()) console.log(owner.name);
for await (const page of listOwnersPages({ query: { limit: 50 } })) console.log(page.length);
```

A walk starts from the page or cursor in `args.query` when you pass one, keeps your other query parameters on every request, and throws `ApiError` on an error response.

### zod

```ts
import { Pet } from './api/zod';

const pet = Pet.parse(json); // typed as Pet
```

Schemas with read-only or write-only properties also get a request form, for validating forms before sending: `AccountWritable.parse(formValues)`.

`zod({ strict: true })` annotates every schema with its generated type, so the compiler proves they agree. It is off by default because it adds about 10 s of type-checking on Stripe. Zod itself needs `strict: true` in your tsconfig.

### mocks

A mock `fetch` that answers every operation with example data built from the spec. No service worker, no dependencies.

Values are realistic: a string uses the spec's `example` or `default`, then its `format`, then its property name, so `email` is `user@example.com` and `created_at` is a timestamp. Numbers and booleans use the spec's example too.

```ts
import { configure } from './api';
import { mockFetch } from './api/mocks';

configure({ fetch: mockFetch() });
configure({
  fetch: mockFetch({ getPet: ({ params }) => ({ status: 404, body: { title: `No pet ${params.petId}` } }) }),
});
```

Pass the client's base URL as the second argument and the mock matches only under it, so a path the spec does not have answers 404:

```ts
const baseUrl = 'https://api.example.com/v1';
configure({ baseUrl, fetch: mockFetch({}, { baseUrl }) });
```

### python: Pydantic models and an httpx client

The same spec as a Python package. It stands alone, so ask for it on its own:

```bash
npx kiln generate --input openapi.yaml --output src/petshop --plugins python
```

```python
from petshop import ApiError, Client, models

client = Client("https://api.example.com", headers=lambda: {"authorization": f"Bearer {token}"})

pet = client.get_pet(1)                                  # models.Pet
pets = client.list_pets(limit=10, status="available")    # list[models.Pet]
created = client.create_pet(models.NewPet(name="Rex", kind="dog"))

try:
    client.get_pet(404)
except ApiError as error:
    error.status  # 404
    error.error   # models.Problem: the error body the spec documents
```

`AsyncClient` has the same methods for asyncio: `pet = await client.get_pet(1)`.

- The generated code needs Python 3.10 or later, `pydantic` 2 and `httpx`. The output directory is the package, so its name must be a valid module name.
- Names are Python's: `petId` becomes `pet_id`, and is written back as `petId`. Path parameters are positional, everything else is by keyword.
- A property you did not set is not sent. One you set to `None` is sent as `null`.
- A `oneOf` with a discriminator is told apart by its tag, so `get_pet` returns a `Cat` or a `Dog`. `allOf` is flattened into one class. Read-only properties get a `…Writable` model for requests, as in TypeScript.
- A response that does not match the spec raises `pydantic.ValidationError`.
- For timeouts, proxies, retries or a test transport, pass your own `httpx.Client` as `http_client`.
- Server-sent events come back as an iterator: `for event in client.stream_events()`.

A regeneration prints the same changelog of API changes. Finding the call sites of a broken operation only covers TypeScript and JavaScript files for now.

## Commands

| Command                                   | What it does                                                                           |
| ----------------------------------------- | -------------------------------------------------------------------------------------- |
| `kiln generate`                           | Generate, then report API changes since the last run.                                  |
| `kiln generate --check`                   | Write nothing; exit 1 if the output is stale. For CI.                                  |
| `kiln diff old.yaml new.yaml [--src dir]` | Compare two specs, named and filtered by the config's `transform`; exit 1 if breaking. |

## Config

`kiln.config.ts` (optional; `--input` and `--output` are enough):

```ts
import { client, defineConfig, drift, query, types, zod } from '@dan.farr/kiln';

export default defineConfig({
  input: './openapi.yaml',
  output: './src/api',
  importExtension: '', // '.js' for Node ESM
  plugins: [types(), client(), drift(), query(), zod()],
  transform: {
    // Change one name without writing a plugin.
    operationName: (op) => (op.operationId === 'pets_list_v2' ? 'listPets' : undefined),
    filter: (op) => !op.tags.includes('internal'),
  },
});
```

## What it generates

A fixed number of files, however large the spec:

| File                           | From   | Contents                                                                                                                                                                                                    |
| ------------------------------ | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `types.ts`                     | types  | One type per schema, plus a `…Writable` form where read-only properties exist.                                                                                                                              |
| `client.ts`, `index.ts`        | client | One standalone function per operation (tree-shakeable).                                                                                                                                                     |
| `runtime.ts`                   | client | The fetch wrapper: 2.0 kB gzipped, no dependencies.                                                                                                                                                         |
| `drift.ts`, `drift-runtime.ts` | drift  | Drift detection. Not imported by the client, so it stays out of production bundles.                                                                                                                         |
| `queries.ts`                   | query  | Query, infinite-query and mutation options.                                                                                                                                                                 |
| `pages.ts`                     | pages  | Async iterators over the pages and items of paginated operations.                                                                                                                                           |
| `zod.ts`                       | zod    | One Zod schema per API schema.                                                                                                                                                                              |
| `mocks.ts`, `mock-runtime.ts`  | mocks  | The mock `fetch`. Reuses the drift schema table, so it adds little.                                                                                                                                         |
| `models.py`                    | python | One Pydantic model per schema. A spec the size of GitHub's is split over `_models_1.py`, `_models_2.py` and so on, which `models.py` re-exports, because type checkers give up on a single file that large. |
| `client.py`, `__init__.py`     | python | `Client` and `AsyncClient`, with one method per operation.                                                                                                                                                  |
| `runtime.py`, `py.typed`       | python | The httpx wrapper, and the marker that says the package has types.                                                                                                                                          |
| `kiln.snapshot.json`           | always | The parsed API. Commit it: the next run diffs against it.                                                                                                                                                   |

Output is deterministic: no timestamps, sorted, and reordering the spec changes nothing. Each client function compiles to about 270 bytes of JavaScript before minifying.

## Spec features handled

- OpenAPI 3.0 and 3.1: `nullable`, `type: [x, 'null']`, `const`, `anyOf` with null.
- Swagger 2.0: converted on load, including body and form parameters, file uploads and collection formats.
- Multi-file specs: `$ref`s and discriminator mappings to other files and URLs are pulled in, and their schemas become named types.
- `allOf`, including members that only list `required`.
- `oneOf`/`anyOf` with discriminators, with or without a mapping.
- `readOnly` and `writeOnly`: left out of request and response types respectively, through references too.
- Recursive schemas, `additionalProperties`, odd schema names.
- JSON, multipart, form, text and binary bodies; server-sent events as a typed async iterator.
- Parameter styles, as OpenAPI defines them. Query: repeated keys, comma, pipe and space separated; objects as their own properties (`status=x`), comma separated when `explode: false` (`filter=status,x`), or brackets for `deepObject` (`filter[status]=x`); JSON `content` as one JSON value. Headers: objects as `status,x`. Form bodies use brackets for objects (`address[city]=x`).

## Plugins

A plugin is a function from the parsed model to files:

```ts
import type { Plugin } from '@dan.farr/kiln';

export const routes = (): Plugin => ({
  name: 'routes',
  generate: ({ model }) => [
    { path: 'routes.txt', content: model.operations.map((op) => `${op.method} ${op.path}`).join('\n') },
  ],
});
```

A plugin that imports another's output says so with `needs: ['client']`. A run without them then fails with a clear error before anything is written. The built-in generators do this too: `client` and `zod` need `types`; `drift`, `query` and `pages` need `client`; `mocks` needs `client` and `drift`.

## Performance

Measured on two large public specs with all six generators on:

| Spec   | Operations | Schemas | Generate | Compile output (strict `tsc`) |
| ------ | ---------- | ------- | -------- | ----------------------------- |
| GitHub | 1,294      | 1,021   | 0.4 s    | 4.4 s, 0 errors               |
| Stripe | 612        | 1,538   | 0.3 s    | 3.0 s, 0 errors               |

- **Verified against a live API.** Calls to the GitHub API return typed data with no drift reported, the generated Zod schemas accept the live responses, and a generated infinite query pages through a real list.
- **Compiles under every strictness flag.** The output is clean with `noUnusedLocals`, `noUncheckedIndexedAccess`, `noPropertyAccessFromIndexSignature`, `exactOptionalPropertyTypes` and the rest switched on. One exception: with `exactOptionalPropertyTypes`, a Zod schema that refers to itself reports a type error on its annotation, because Zod's `optional()` also admits `undefined`.
- **Generators agree with each other.** Across the GitHub and Stripe specs, all 2,571 mock responses pass the drift checker and all 3,559 mock schema values are accepted by their Zod schema.

The Python generator on the same two specs:

| Spec   | Models | Generate | Import | pyright  |
| ------ | ------ | -------- | ------ | -------- |
| GitHub | 4,624  | 0.4 s    | 1.6 s  | 0 errors |
| Stripe | 4,817  | 0.3 s    | 1.1 s  | 0 errors |

Every model and every response type builds, and calls to the live GitHub API come back as validated models from both clients.

## Development

Needs Node 22.18 or later. To send a pull request, start with [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
npm test
```

The Python tests run the generated client and type-check it with pyright. They need a `python3` that is 3.10 or later with `pydantic` 2 and `httpx` installed, and are skipped without one. Name another interpreter in `KILN_PYTHON`, as CI does, and they fail instead of skipping if it cannot run them.

To repeat the real-spec runs, put OpenAPI JSON files in `test/.tmp/real/specs/`, then:

```bash
sh test/real.sh
```

```bash
node test/real-check.ts
```

```bash
node test/real-live.ts
```

### Formatting and linting

[Biome](https://biomejs.dev) formats the code, lints it and sorts the imports. Its rules are in `biome.jsonc`.

```bash
npm run lint
```

```bash
npm run fix
```

`npm run lint` reports and changes nothing. `npm run fix` deletes comments that are not TSDoc, then reformats and applies the safe fixes. `npm install` turns on a `pre-commit` hook that checks the staged files, and CI runs `biome ci` on every pull request.

### Comments

The only comments allowed are [TSDoc](https://tsdoc.org/) blocks of several lines, directly above a top-level declaration or a member of one, saying what it is or does. One-line `/** ... */` blocks, file headers, notes on why the code is written a certain way, line comments, plain block comments, and comments in the Python, shell, CSS and HTML files are not. The exceptions are the directives tools read: `// @ts-expect-error`, `// @ts-ignore`, `// biome-ignore` and `/// <reference>`. `scripts/check-comments.ts` enforces this as part of `npm run lint`, the `pre-commit` hook and CI, and `npm run fix` deletes what it reports in TypeScript files.

### Commit messages

Commits follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):

```
type(scope)!: subject
```

- The type is one of `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`, `style` or `test`.
- The scope is optional, and so is the `!` that marks a breaking change.
- The first line is at most 100 characters and has no full stop at the end. A body, if there is one, comes after a blank line.

For example, `fix(mocks): answer 404 outside the base URL`, or `chore(release): 0.2.0` for a version bump.

`npm install` turns on a `commit-msg` hook that rejects any other message, and CI checks every commit in a pull request. Merge and revert commits that git writes are let through. To check a branch by hand:

```bash
node scripts/check-commits.ts --range origin/main..HEAD
```

### The website

The marketing site is in `site/`. Its demo imports the parser and diff straight from `src/`, so it always shows what the current code reports.

```bash
npm --prefix site install
```

```bash
npm --prefix site run dev
```

`npm --prefix site run build` writes a static site to `site/dist`.

## Release

Releases are cut by CI. Bump the version in a pull request; when it merges to `main`, the Release workflow sees a version with no `v*` tag, runs the checks, publishes to npm, then tags the commit and publishes a GitHub release with generated notes and the tarball attached. Pushes that do not change the version release nothing.

```bash
npm version patch --no-git-tag-version
```

A version with a suffix, such as `1.0.0-rc.1`, goes to the npm `next` tag and is marked as a pre-release on GitHub.

CI publishes with the `NPM_TOKEN` repository secret, a granular npm token with "Bypass two-factor authentication" ticked. With a token that lacks it, the version is staged instead and becomes installable once a maintainer approves it, under Staged Packages on npmjs.com or with the stage id printed by the workflow's "Publish to npm" step:

```bash
npx -y npm@latest stage approve <stage-id>
```
