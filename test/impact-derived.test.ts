import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { client, findCallSites, findUsages, generate, pages, query, types } from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'test/.tmp/usages-derived');
const api = join(app, 'api');
const FILES: Record<string, string> = {
  'walk.ts':
    "import { listPetsItems, listPetsPages } from './api/pages';\n\n" +
    'export async function all() {\n' +
    '  for await (const page of listPetsPages()) void page;\n' +
    '  for await (const pet of listPetsItems()) void pet;\n' +
    '}\n',
  'infinite.ts':
    "import { listPetsInfiniteQuery } from './api/queries';\n\nexport const options = listPetsInfiniteQuery({});\n",
  // The operation listPetsItems, not listPets's item iterator.
  'other.ts': "import { listPetsItems } from './api';\n\nexport const load = () => listPetsItems();\n",
  'tsconfig.json': '{ "compilerOptions": { "module": "ESNext", "moduleResolution": "Bundler", "strict": true } }',
};

const lines = (sites: Map<string, { file: string; line: number }[]>, name: string) =>
  (sites.get(name) ?? []).map((site) => `${relative(app, site.file)}:${site.line}`);

test("uses of the pages and query plugins' functions count as uses of their operation", async () => {
  rmSync(app, { recursive: true, force: true });
  mkdirSync(app, { recursive: true });
  await generate(
    { input: 'test/fixtures/derived.yaml', output: api, plugins: [types(), client(), query(), pages()] },
    { cwd: root },
  );
  for (const [name, content] of Object.entries(FILES)) writeFileSync(join(app, name), content);

  const { sites, exact } = await findUsages(app, ['listPets'], api);
  assert.equal(exact, true);
  assert.deepEqual(lines(sites, 'listPets'), ['infinite.ts:1', 'infinite.ts:3', 'walk.ts:1', 'walk.ts:4', 'walk.ts:5']);

  // By symbol, the operation that shares a derived name is told apart from it.
  const other = await findUsages(app, ['listPetsItems'], api);
  assert.deepEqual(lines(other.sites, 'listPetsItems'), ['other.ts:1', 'other.ts:3']);

  // The text search cannot tell them apart, but it does find the derived names.
  const text = await findCallSites(app, ['listPets'], [api]);
  assert.ok(lines(text, 'listPets').includes('walk.ts:4'));
  assert.ok(lines(text, 'listPets').includes('walk.ts:5'));
});
