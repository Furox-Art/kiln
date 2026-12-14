import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { client, generate, python, types } from '../src/index.ts';

const work = join(dirname(fileURLToPath(import.meta.url)), '.tmp', 'param-styles');
/** In name order, as the Python client sends them. */
const args = {
  deep: { a: 'x' },
  fields: { a: 1, b: 2 },
  filter: { status: 'open', age: { gte: 3 } },
  ids: [1, 2],
  where: { name: 'Rex', tags: ['a'] },
};
/** What both clients must send for `args`, decoded. Object parameters follow the OpenAPI defaults. */
const QUERY = '/search?deep[a]=x&fields=a,1,b,2&status=open&age[gte]=3&ids=1,2&where={"name":"Rex","tags":["a"]}';
const WINDOW = 'from,1,to,5';

test('query, header and content-encoded parameters are written the OpenAPI way', async () => {
  const out = join(work, 'ts');
  await generate({
    input: 'test/fixtures/param-styles.yaml',
    output: out,
    importExtension: '.ts',
    plugins: [types(), client()],
  });
  const api = await import(pathToFileURL(join(out, 'index.ts')).href);
  const seen: Array<{ url: string; window: string | null }> = [];
  const fetch = async (url: string, init: RequestInit) => {
    seen.push({
      url: decodeURIComponent(new URL(url).pathname + new URL(url).search),
      window: new Headers(init.headers).get('x-window'),
    });
    return new Response(null, { status: 204 });
  };
  api.configure({ baseUrl: 'http://api.test', fetch });
  await api.search({ query: args, headers: { 'X-Window': { from: 1, to: 5 } } });
  assert.deepEqual(seen, [{ url: QUERY, window: WINDOW }]);
});

/** A Python with pydantic 2 and httpx, or undefined. */
const PYTHON = [process.env.KILN_PYTHON, 'python3', 'python'].find(
  (candidate) =>
    candidate &&
    spawnSync(candidate, ['-c', 'import sys, httpx, pydantic; sys.exit(sys.version_info < (3, 10))']).status === 0,
);

test(
  'the Python client writes them the same way',
  PYTHON ? {} : { skip: 'needs Python 3.10+ with pydantic 2 and httpx' },
  async () => {
    await generate({ input: 'test/fixtures/param-styles.yaml', output: join(work, 'styles'), plugins: [python()] });
    const script = `import json, sys
from urllib.parse import unquote
import httpx
from styles import Client

seen = []
def handler(request):
    seen.append({"url": unquote(request.url.raw_path.decode()), "window": request.headers.get("x-window")})
    return httpx.Response(204)

client = Client("http://api.test", http_client=httpx.Client(transport=httpx.MockTransport(handler)))
client.search(${Object.entries(args)
      .map(([key, value]) => `${key}=json.loads(${JSON.stringify(JSON.stringify(value))})`)
      .join(', ')}, x_window={"from": 1, "to": 5})
print(json.dumps(seen))
`;
    writeFileSync(join(work, 'run_styles.py'), script);
    const run = spawnSync(PYTHON!, ['run_styles.py'], { cwd: work, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), [{ url: QUERY, window: WINDOW }]);
  },
);
