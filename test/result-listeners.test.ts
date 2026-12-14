import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { client, drift, generate, types } from '../src/index.ts';

const out = join(dirname(fileURLToPath(import.meta.url)), '.tmp', 'result-listeners');
let api: any;
let watch: any;

// Every answer drifts from the spec: `id` should be an integer and `name` is missing.
const fetch = async () =>
  new Response(JSON.stringify({ id: 'x', kind: 'cat' }), { headers: { 'content-type': 'application/json' } });
const call = (target = api) => target.getPet({ path: { petId: 1 } });

before(async () => {
  await generate({
    input: 'test/fixtures/petshop.yaml',
    output: out,
    importExtension: '.ts',
    plugins: [types(), client(), drift()],
  });
  api = await import(pathToFileURL(join(out, 'index.ts')).href);
  watch = await import(pathToFileURL(join(out, 'drift.ts')).href);
  api.configure({ baseUrl: 'http://api.test', fetch });
});

test('drift detection and a configured onResult both hear every result, whichever is set first', async () => {
  const seen: string[] = [];
  api.configure({ onResult: (event: any) => seen.push(`own ${event.op.id}`) });
  const stop = watch.enableDriftDetection((report: any) => seen.push(`drift ${report.operation}`));
  await call();
  // Setting onResult again replaces only the previous onResult, not drift detection.
  api.configure({ onResult: (event: any) => seen.push(`new ${event.op.id}`) });
  await call();
  stop();
  api.configure({ onResult: undefined });
  assert.deepEqual(seen, ['own getPet', 'drift getPet', 'new getPet', 'drift getPet']);
});

test('enableDriftDetection returns a function that turns it off again', async () => {
  const reports: unknown[] = [];
  const stop = watch.enableDriftDetection((report: unknown) => reports.push(report));
  await call();
  stop();
  stop(); // a second call does nothing
  await call();
  assert.equal(reports.length, 1);
});

test('drift detection hears a client made with createClient, even one with its own onResult', async () => {
  const seen: string[] = [];
  const stop = watch.enableDriftDetection((report: any) => seen.push(`drift ${report.operation}`));
  const own = api.createClient({ baseUrl: 'http://other.test', fetch, onResult: () => seen.push('client') });
  await call(own);
  await call(api.createClient({ baseUrl: 'http://other.test', fetch }));
  stop();
  assert.deepEqual(seen, ['client', 'drift getPet', 'drift getPet']);
});

test('addResultListener is exported for other tools to listen in the same way', async () => {
  const ids: string[] = [];
  const remove = api.addResultListener((event: any) => ids.push(`${event.op.id} ${event.status}`));
  await call();
  remove();
  await call();
  assert.deepEqual(ids, ['getPet 200']);
});
