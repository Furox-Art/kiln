import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { client, generate, types } from '../src/index.ts';

const out = join(dirname(fileURLToPath(import.meta.url)), '.tmp', 'body-content-type');

test('a request body goes out with the content type the spec declares for it', async () => {
  await generate({
    input: 'test/fixtures/body-types.yaml',
    output: out,
    importExtension: '.ts',
    plugins: [types(), client()],
  });
  const api = await import(pathToFileURL(join(out, 'index.ts')).href);

  const seen: Array<{ type: string | null; body: string }> = [];
  // A real Request applies the same content-type rules as fetch, so this sees what would be sent.
  const fetch = async (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    seen.push({ type: request.headers.get('content-type'), body: await request.text() });
    return new Response(null, { status: 204 });
  };
  api.configure({ baseUrl: 'http://api.test', fetch });

  await api.sendJson({ body: { a: 1 } });
  await api.mergePatch({ body: { name: null } });
  await api.uploadCsv({ body: 'a,b\n1,2' });
  await api.uploadRaw({ body: new Blob(['bytes'], { type: 'text/plain' }) });
  // A wildcard is not a content type: the blob's own type is sent.
  await api.uploadImage({ body: new Blob(['png'], { type: 'image/png' }) });
  // A content type the caller sets wins.
  await api.mergePatch({ body: { name: 'x' } }, { headers: { 'content-type': 'application/json' } });

  assert.deepEqual(seen, [
    { type: 'application/json', body: '{"a":1}' },
    { type: 'application/merge-patch+json', body: '{"name":null}' },
    { type: 'text/csv', body: 'a,b\n1,2' },
    { type: 'application/octet-stream', body: 'bytes' },
    { type: 'image/png', body: 'png' },
    { type: 'application/json', body: '{"name":"x"}' },
  ]);
});
