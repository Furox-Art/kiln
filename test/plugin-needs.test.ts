import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { client, drift, generate, mocks, type Plugin, pages, python, query, types, zod } from '../src/index.ts';

const out = join(dirname(fileURLToPath(import.meta.url)), '.tmp', 'plugin-needs');
const run = (plugins: Plugin[]) =>
  generate({ input: 'test/fixtures/petshop.yaml', output: out, plugins }, { check: true });

test('a plugin run without the plugins it needs fails before anything is written', async () => {
  const cases: Array<[Plugin[], RegExp]> = [
    [[query()], /Plugin "query" needs "client"\. Add it to the plugins\./],
    [[types(), pages()], /Plugin "pages" needs "client"/],
    [[client()], /Plugin "client" needs "types"/],
    [[types(), client(), mocks()], /Plugin "mocks" needs "drift"/],
    [[zod()], /Plugin "zod" needs "types"/],
    [[types(), drift()], /Plugin "drift" needs "client"/],
    // Every missing plugin is named at once.
    [[mocks()], /Plugin "mocks" needs "client", "drift"/],
  ];
  for (const [plugins, message] of cases) await assert.rejects(run(plugins), message);
});

test('plugins with what they need, in any order, generate as before', async () => {
  await run([types(), client(), drift(), query(), pages(), zod(), mocks()]);
  await run([mocks(), drift(), query(), client(), types()]);
  await run([python()]);
});

test('a custom plugin can say what it needs', async () => {
  const routes: Plugin = { name: 'routes', needs: ['client'], generate: () => [] };
  await assert.rejects(run([types(), routes]), /Plugin "routes" needs "client"/);
  await run([types(), client(), routes]);
});
