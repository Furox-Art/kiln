import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Runs the CLI from source, the way a user would.
 */
function kiln(...args: string[]) {
  return spawnSync(process.execPath, [join(root, 'src/cli.ts'), ...args], { cwd: root, encoding: 'utf8' });
}

const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

test('--version prints the version from package.json', () => {
  const result = kiln('--version');
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), version);
});

test('-v prints the version too', () => {
  const result = kiln('-v');
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), version);
});

test('--plugins skips empty entries', () => {
  const result = kiln(
    'generate',
    '--input',
    'test/fixtures/petshop.yaml',
    '--output',
    'test/.tmp/cli-plugins',
    '--plugins',
    'types,,client,',
  );
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.stderr, /Unknown plugin/);
});

test('--plugins with only empty entries is an error', () => {
  const result = kiln(
    'generate',
    '--input',
    'test/fixtures/petshop.yaml',
    '--output',
    'test/.tmp/cli-plugins',
    '--plugins',
    ' , ',
  );
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--plugins named no plugins/);
});

test('--plugins still rejects a name that is not a plugin', () => {
  const result = kiln(
    'generate',
    '--input',
    'test/fixtures/petshop.yaml',
    '--output',
    'test/.tmp/cli-plugins',
    '--plugins',
    'types,bogus',
  );
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Unknown plugin "bogus"/);
});
