import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { client, generate, python, types } from '../src/index.ts';

const work = join(dirname(fileURLToPath(import.meta.url)), '.tmp', 'event-stream');
const bytes = (text: string) => new TextEncoder().encode(text);
/** Two events; the server closes straight after the second, with no blank line. */
const STREAM = 'data: {"type":"created","petId":1}\n\ndata: {"type":"deleted","petId":2}\n';

/** The generated TypeScript client, with `fetch` answering every request with `body`. */
async function tsClient(body: ReadableStream<Uint8Array>) {
  const out = join(work, 'ts');
  await generate({
    input: 'test/fixtures/petshop.yaml',
    output: out,
    importExtension: '.ts',
    plugins: [types(), client()],
  });
  const api = await import(pathToFileURL(join(out, 'index.ts')).href);
  api.configure({
    baseUrl: 'http://api.test',
    fetch: async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
  });
  return api;
}

/** A stream of these chunks, which records whether it was cancelled. */
function chunks(parts: Uint8Array[], forever = false) {
  const state = { cancelled: false };
  let next = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (next < parts.length) controller.enqueue(parts[next++]!);
      else if (forever) controller.enqueue(bytes('data: {"type":"created","petId":0}\n\n'));
      else controller.close();
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

test('an event the stream ends on, without a blank line, is read', async () => {
  const api = await tsClient(chunks([bytes(STREAM)]).stream);
  const seen: unknown[] = [];
  for await (const event of await api.unwrap(api.streamEvents())) seen.push(event);
  assert.deepEqual(seen, [
    { type: 'created', petId: 1 },
    { type: 'deleted', petId: 2 },
  ]);
});

test('the decoder is flushed when the stream ends inside a character', async () => {
  const cut = bytes('data: café').slice(0, -1);
  const api = await tsClient(chunks([cut]).stream);
  const seen: unknown[] = [];
  for await (const event of await api.unwrap(api.streamEvents())) seen.push(event);
  assert.deepEqual(seen, ['caf�'], 'the cut character is replaced, not dropped with its event');
});

test('leaving the loop early cancels the stream', async () => {
  const { stream, state } = chunks([], true);
  const api = await tsClient(stream);
  for await (const _ of await api.unwrap(api.streamEvents())) break;
  assert.equal(state.cancelled, true, 'the connection is closed, not left open');
});

/** A Python with pydantic 2 and httpx, or undefined. */
const PYTHON = [process.env.KILN_PYTHON, 'python3', 'python'].find(
  (candidate) =>
    candidate &&
    spawnSync(candidate, ['-c', 'import sys, httpx, pydantic; sys.exit(sys.version_info < (3, 10))']).status === 0,
);

test(
  'the Python client reads the last event too, blocking and async',
  PYTHON ? {} : { skip: 'needs Python 3.10+ with pydantic 2 and httpx' },
  async () => {
    await generate({ input: 'test/fixtures/petshop.yaml', output: join(work, 'shop'), plugins: [python()] });
    const script = `import asyncio, json
import httpx
from shop import AsyncClient, Client

body = ${JSON.stringify(STREAM)}.encode()
def handler(request):
    return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body)

blocking = Client("http://api.test", http_client=httpx.Client(transport=httpx.MockTransport(handler)))
seen = [event.pet_id for event in blocking.stream_events()]

async def main():
    client = AsyncClient("http://api.test", http_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    return [event.pet_id async for event in client.stream_events()]

print(json.dumps([seen, asyncio.run(main())]))
`;
    writeFileSync(join(work, 'run_events.py'), script);
    const run = spawnSync(PYTHON!, ['run_events.py'], { cwd: work, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), [
      [1, 2],
      [1, 2],
    ]);
  },
);
