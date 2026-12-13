import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { client, drift, generate, mocks, types } from '../src/index.ts';

const out = join(dirname(fileURLToPath(import.meta.url)), '.tmp', 'write-only');

test('write-only properties are neither expected in responses nor put in mock responses', async () => {
  await generate({
    input: 'test/fixtures/write-only.yaml',
    output: out,
    importExtension: '.ts',
    plugins: [types(), client(), drift(), mocks()],
  });
  const load = (module: string): Promise<any> => import(pathToFileURL(join(out, module)).href);
  const [{ manifest }, { check }, mock] = await Promise.all([
    load('drift.ts'),
    load('drift-runtime.ts'),
    load('mocks.ts'),
  ]);
  const response = manifest.operations.getUser[200];

  // A live response that rightly leaves the password out is not drift.
  assert.deepEqual(check({ name: 'Jane' }, response, manifest.schemas), []);
  // A response that leaks it is: the spec says it is never returned.
  assert.deepEqual(check({ name: 'Jane', password: 'secret' }, response, manifest.schemas), [
    { path: '$.password', kind: 'undocumented', message: 'returned by the API but not in the spec' },
  ]);
  assert.deepEqual(mock.mockData('getUser'), { name: 'name' });
});
