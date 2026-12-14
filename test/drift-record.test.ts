import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { client, drift as driftPlugin, generate, types } from '../src/index.ts';

const out = join(dirname(fileURLToPath(import.meta.url)), '.tmp', 'drift-record');

const responses: Record<string, [number, unknown]> = {
  'GET /pets': [200, [{ id: 1, name: 'Tom' }]],
  'GET /pets/1': [200, { id: 1, name: 'Tom' }],
  // Drifted: the id is a string and the name is missing.
  'GET /pets/2': [200, { id: 'two' }],
  'GET /pets/3': [404, { title: 'Gone' }],
  // Not in the spec at all.
  'GET /pets/4': [500, { oops: true }],
};

/** Answers like a real API would, with no server. */
const fakeFetch = async (url: string, init: RequestInit): Promise<Response> => {
  const key = `${init.method} ${new URL(url).pathname}`;
  if (key === 'DELETE /pets/1') return new Response(null, { status: 204 });
  const [status, body] = responses[key] ?? [404, { title: 'Not found' }];
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
};

let api: any;
let drift: any;

before(async () => {
  await generate({
    input: 'test/fixtures/drift-record.yaml',
    output: out,
    importExtension: '.ts',
    plugins: [types(), client(), driftPlugin()],
  });
  api = await import(pathToFileURL(join(out, 'index.ts')).href);
  drift = await import(pathToFileURL(join(out, 'drift.ts')).href);
  api.configure({ baseUrl: 'http://api.test', fetch: fakeFetch });
});

test('recordDrift collects drift, and assertNoDrift fails listing each issue once', async () => {
  const recording = drift.recordDrift();
  try {
    await api.getPet({ path: { id: '1' } });
    await api.listPets();
    assert.deepEqual(recording.reports, []);
    recording.assertNoDrift();

    await api.getPet({ path: { id: '2' } });
    await api.getPet({ path: { id: '2' } });
    await api.getPet({ path: { id: '4' } });
    assert.equal(recording.reports.length, 3);

    assert.throws(
      () => recording.assertNoDrift(),
      (error: any) => {
        assert.equal(error.name, 'DriftError');
        assert.equal(error.reports.length, 3);
        assert.equal(
          error.message,
          [
            'The API drifted from the spec in 3 responses:',
            '  getPet (status 200), 2 responses:',
            '    $.name: required by the spec but missing',
            '    $.id: expected number, got string',
            '  getPet (status 500):',
            '    $: status 500 is not in the spec for this operation',
          ].join('\n'),
        );
        return true;
      },
    );
  } finally {
    recording.stop();
  }
});

test('recordDrift reports which operations were called and which never were', async () => {
  const recording = drift.recordDrift();
  try {
    await api.getPet({ path: { id: '1' } });
    await api.getPet({ path: { id: '3' } });
    await api.listPets();
    await api.listPets();

    assert.deepEqual(recording.calls, { getPet: [200, 404], listPets: [200] });
    assert.deepEqual(recording.coverage(), {
      total: 3,
      called: ['getPet', 'listPets'],
      missing: ['deletePet'],
    });

    await api.deletePet({ path: { id: '1' } });
    assert.deepEqual(recording.coverage().missing, []);
    recording.assertNoDrift();
  } finally {
    recording.stop();
  }
});

test("drift runs alongside the app's own onResult, globally and on a client of its own", async () => {
  const global: string[] = [];
  const own: string[] = [];
  api.configure({ onResult: (event: any) => global.push(event.op.id) });
  const recording = drift.recordDrift();
  try {
    await api.getPet({ path: { id: '2' } });
    const bound = api.createClient({
      baseUrl: 'http://api.test',
      fetch: fakeFetch,
      onResult: (event: any) => own.push(event.op.id),
    });
    await bound.getPet({ path: { id: '2' } });

    assert.deepEqual(global, ['getPet']);
    assert.deepEqual(own, ['getPet']);
    assert.equal(recording.reports.length, 2, 'drift sees the bound client too');
  } finally {
    recording.stop();
    api.configure({ onResult: undefined });
  }
});

test('stopping drift detection stops it, and enabling it again replaces the earlier watcher', async () => {
  const first: unknown[] = [];
  const second: unknown[] = [];
  const stopFirst = drift.enableDriftDetection((report: unknown) => first.push(report));
  const stopSecond = drift.enableDriftDetection((report: unknown) => second.push(report));
  await api.getPet({ path: { id: '2' } });
  assert.deepEqual([first.length, second.length], [0, 1]);

  stopFirst();
  await api.getPet({ path: { id: '2' } });
  assert.equal(second.length, 2, 'stopping a watcher that was already replaced does nothing');

  stopSecond();
  const recording = drift.recordDrift();
  recording.stop();
  await api.getPet({ path: { id: '2' } });
  assert.deepEqual([second.length, recording.reports.length], [2, 0]);
});
