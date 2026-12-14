import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, '..', 'src', 'cli.ts');
const work = join(here, '.tmp', 'cli-diff');

/** A spec with these operations, each a GET that returns a string. */
const spec = (...ids: string[]) =>
  JSON.stringify({
    openapi: '3.1.0',
    info: { title: 'Shop', version: '1' },
    paths: Object.fromEntries(
      ids.map((id) => [
        `/${id}`,
        {
          get: {
            operationId: id,
            tags: [id.startsWith('admin') ? 'admin' : 'pets'],
            responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'string' } } } } },
          },
        },
      ]),
    ),
  });

/** Runs `kiln diff` in `work` and returns the operations it reports and its exit code. */
function diff(...args: string[]) {
  const run = spawnSync(process.execPath, [cli, 'diff', 'old.json', 'new.json', '--json', ...args], {
    cwd: work,
    encoding: 'utf8',
  });
  assert.equal(run.stderr, '');
  const { changes } = JSON.parse(run.stdout) as { changes: Array<{ operation: string }> };
  return { operations: changes.map((change) => change.operation), status: run.status };
}

test('kiln diff names and filters operations the way the config does', () => {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, 'old.json'), spec('getPet', 'adminReset'));
  writeFileSync(join(work, 'new.json'), spec());
  writeFileSync(
    join(work, 'kiln.config.mjs'),
    `export default {
  input: 'new.json',
  output: 'api',
  transform: {
    operationName: (op) => 'fetch' + op.operationId[0].toUpperCase() + op.operationId.slice(1),
    filter: (op) => !op.tags.includes('admin'),
  },
};
`,
  );
  assert.deepEqual(
    diff(),
    { operations: ['fetchGetPet'], status: 1 },
    'the generated name; the filtered operation is left out',
  );

  writeFileSync(
    join(work, 'other.config.mjs'),
    "export default { transform: { filter: (op) => op.operationId !== 'getPet' } };\n",
  );
  assert.deepEqual(
    diff('--config', 'other.config.mjs'),
    { operations: ['adminReset'], status: 1 },
    '--config picks the file',
  );

  rmSync(join(work, 'kiln.config.mjs'));
  assert.deepEqual(
    diff().operations.sort(),
    ['adminReset', 'getPet'],
    'without a config, nothing is renamed or left out',
  );
});
