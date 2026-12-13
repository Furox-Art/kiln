import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { client, generate, pages, types } from '../src/index.ts';

const out = join(dirname(fileURLToPath(import.meta.url)), '.tmp', 'create-client');
let api: any;
let walk: any;

/** A fetch that records what it was asked and answers with one named item. */
function recorder(name: string) {
  const seen: string[] = [];
  const fetch = async (input: unknown, init?: { headers?: Headers }) => {
    seen.push(`${name} ${String(input)} ${init?.headers?.get('authorization') ?? '-'}`);
    const body = String(input).includes('/people') ? { data: [], next_after: null } : { id: 1 };
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  };
  return { seen, fetch };
}

before(async () => {
  await generate({
    input: 'test/fixtures/pages.yaml',
    output: out,
    importExtension: '.ts',
    plugins: [types(), client(), pages()],
  });
  api = await import(pathToFileURL(join(out, 'index.ts')).href);
  walk = await import(pathToFileURL(join(out, 'pages.ts')).href);
});

test('two clients in one process keep their own address, headers and fetch, apart from configure()', async () => {
  const a = recorder('a');
  const b = recorder('b');
  const global = recorder('global');
  api.configure({ baseUrl: 'http://global.test', fetch: global.fetch, headers: { authorization: 'G' } });
  try {
    const one = api.createClient({ baseUrl: 'http://a.test/v1/', fetch: a.fetch, headers: { authorization: 'A' } });
    const two = api.createClient({
      baseUrl: 'http://b.test',
      fetch: b.fetch,
      headers: async () => ({ authorization: 'B' }),
    });

    assert.deepEqual((await one.getNamed({ path: { id: 7 } })).data, { id: 1 });
    await two.getNamed({ path: { id: 8 } });
    await one.listPeople();
    await api.getNamed({ path: { id: 9 } });

    assert.deepEqual(a.seen, ['a http://a.test/v1/named/7 A', 'a http://a.test/v1/people A']);
    assert.deepEqual(b.seen, ['b http://b.test/named/8 B']);
    assert.deepEqual(global.seen, ['global http://global.test/named/9 G']);
  } finally {
    api.configure({ baseUrl: '', fetch: undefined, headers: undefined });
  }
});

test('one call can still override its client, and every operation is on the client', async () => {
  const a = recorder('a');
  const other = recorder('other');
  const one = api.createClient({ baseUrl: 'http://a.test', fetch: a.fetch });
  await one.getNamed(
    { path: { id: 1 } },
    { baseUrl: 'http://other.test', fetch: other.fetch, headers: { authorization: 'once' } },
  );
  assert.deepEqual(a.seen, []);
  assert.deepEqual(other.seen, ['other http://other.test/named/1 once']);
  assert.deepEqual(Object.keys(one).sort(), ['getNamed', 'listOwners', 'listPeople', 'listVisits']);
});

test('a client reports results to its own onResult, and its configuration reaches the page iterators', async () => {
  const a = recorder('a');
  const results: string[] = [];
  const config = {
    baseUrl: 'http://a.test',
    fetch: a.fetch,
    onResult: (event: any) => results.push(`${event.op.id} ${event.status}`),
  };
  await api.createClient(config).getNamed({ path: { id: 1 } });
  for await (const _ of walk.listPeopleItems({}, { client: config })) void _;
  assert.deepEqual(results, ['getNamed 200', 'listPeople 200']);
  assert.deepEqual(a.seen, ['a http://a.test/named/1 -', 'a http://a.test/people -']);
});
