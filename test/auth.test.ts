import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { client, generate, types } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '.tmp', 'auth');
const out2 = join(here, '.tmp', 'auth2');
let api: any;
let api2: any;

/** A fetch that records each request as its path and the headers that carry credentials. */
function recorder() {
  const seen: string[] = [];
  const fetch = async (input: unknown, init?: { headers?: Headers }) => {
    const url = new URL(String(input));
    const sent = ['authorization', 'x-api-key', 'api_key', 'cookie']
      .map((name) => [name, init?.headers?.get(name)])
      .filter(([, value]) => value);
    seen.push([url.pathname + url.search, ...sent.map(([name, value]) => `${name}=${value}`)].join(' | '));
    return new Response(null, { status: 200 });
  };
  return { seen, fetch };
}
const made = (auth: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
  const { seen, fetch } = recorder();
  return { seen, api: api.createClient({ baseUrl: 'http://auth.test', fetch, auth, ...extra }) };
};

before(async () => {
  await generate({
    input: 'test/fixtures/auth.yaml',
    output: out,
    importExtension: '.ts',
    plugins: [types(), client()],
  });
  await generate({
    input: 'test/fixtures/auth2.yaml',
    output: out2,
    importExtension: '.ts',
    plugins: [types(), client()],
  });
  api = await import(pathToFileURL(join(out, 'index.ts')).href);
  api2 = await import(pathToFileURL(join(out2, 'index.ts')).href);
});

test('the spec-wide scheme is sent, and an operation that opts out sends nothing', async () => {
  const { api: one, seen } = made({ bearer: 'T', key: 'K' });
  await one.getMe();
  await one.getPublic();
  assert.deepEqual(seen, ['/me | authorization=Bearer T', '/public']);
});

test('of several alternatives, the first one with every credential is used', async () => {
  const basic = made({ basic: { username: 'u', password: 'p' } });
  await basic.api.getEither();
  assert.deepEqual(basic.seen, ['/either | authorization=Basic dTpw']);
  const both = made({ basic: { username: 'u', password: 'p' }, key: 'K' });
  await both.api.getEither();
  assert.deepEqual(both.seen, ['/either | x-api-key=K']);
});

test('schemes required together are sent together or not at all, in headers, the query and cookies', async () => {
  const full = made({ key: 'K', queryKey: 'Q k', session: 'S' });
  await full.api.getBoth({ query: { limit: 2 } });
  await full.api.getBoth();
  await full.api.getCookie();
  assert.deepEqual(full.seen, [
    '/both?limit=2&api_key=Q+k | x-api-key=K',
    '/both?api_key=Q+k | x-api-key=K',
    '/cookie | cookie=sid=S',
  ]);
  const half = made({ key: 'K' });
  await half.api.getBoth();
  assert.deepEqual(half.seen, ['/both']);
});

test('a credential can be a function, OAuth sends a bearer token, and an unsupported scheme sends nothing', async () => {
  let calls = 0;
  const { api: one, seen } = made({ oauth: async () => `token${++calls}`, mtls: 'x' });
  await one.getOauth();
  await one.getOauth();
  await one.getMtls();
  assert.deepEqual(seen, ['/oauth | authorization=Bearer token1', '/oauth | authorization=Bearer token2', '/mtls']);
});

test('a header given for one call wins, a missing credential sends nothing, and configure() takes auth too', async () => {
  const { api: one, seen } = made({ bearer: 'T' });
  await one.getMe({ headers: { authorization: 'Custom' } });
  await made({}).api.getMe();
  assert.deepEqual(seen, ['/me | authorization=Custom']);

  const global = recorder();
  api.configure({ baseUrl: 'http://global.test', fetch: global.fetch, auth: { bearer: () => undefined, key: 'K' } });
  try {
    await api.getMe();
    await api.getEither();
    assert.deepEqual(global.seen, ['/me', '/either | x-api-key=K']);
  } finally {
    api.configure({ baseUrl: '', fetch: undefined, auth: undefined });
  }
});

test('Swagger 2.0 security definitions work the same way', async () => {
  const { seen, fetch } = recorder();
  const one = api2.createClient({
    baseUrl: 'http://auth.test',
    fetch,
    auth: { login: { username: 'u', password: 'p' }, petstore_auth: 'T' },
  });
  await one.getMe();
  await one.listPets();
  assert.deepEqual(seen, ['/me | authorization=Basic dTpw', '/pets | authorization=Bearer T']);
});

test('the scheme names are typed, and a spec with no schemes generates nothing for auth', async () => {
  const text = await readFile(join(out, 'client.ts'), 'utf8');
  assert.match(text, /export type Auth = \{/);
  for (const name of ['bearer', 'basic', 'key', 'queryKey', 'session', 'oauth'])
    assert.match(text, new RegExp(`\\n  ${name}\\?: `));
  assert.doesNotMatch(text, /\n {2}mtls\?: /);

  const plain = join(here, '.tmp', 'auth-none');
  await generate({
    input: 'test/fixtures/root.yaml',
    output: plain,
    importExtension: '.ts',
    plugins: [types(), client()],
  });
  const none = await readFile(join(plain, 'client.ts'), 'utf8');
  assert.doesNotMatch(none, /Auth|auth/);
});
