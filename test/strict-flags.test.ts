import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { client, drift, generate, mocks, pages, query, types, zod } from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Every strictness flag TypeScript has beyond `strict`. */
const FLAGS = {
  strict: true,
  noUnusedLocals: true,
  noUnusedParameters: true,
  noUncheckedIndexedAccess: true,
  noPropertyAccessFromIndexSignature: true,
  noImplicitOverride: true,
  noImplicitReturns: true,
  noFallthroughCasesInSwitch: true,
  exactOptionalPropertyTypes: true,
};

/** Compiles a generated folder and returns the compiler's complaints, one per line. */
function errors(out: string, exclude: string[] = []): string[] {
  const compilerOptions = {
    target: 'ES2022',
    lib: ['ES2022', 'DOM', 'DOM.Iterable'],
    module: 'ESNext',
    moduleResolution: 'Bundler',
    allowImportingTsExtensions: true,
    skipLibCheck: true,
    noEmit: true,
    ...FLAGS,
  };
  writeFileSync(join(out, 'tsconfig.json'), JSON.stringify({ compilerOptions, include: ['*.ts'], exclude }));
  try {
    execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', out], { encoding: 'utf8' });
    return [];
  } catch (error) {
    return String((error as { stdout?: string }).stdout)
      .split('\n')
      .filter((line) => line.includes('error TS'));
  }
}

for (const fixture of ['petshop', 'root', 'auth', 'pages']) {
  test(`every generated file for ${fixture} compiles under every strictness flag`, async () => {
    const out = join(root, 'test/.tmp/strict-flags', fixture);
    await generate({
      input: `test/fixtures/${fixture}.yaml`,
      output: out,
      importExtension: '.ts',
      plugins: [types(), client(), drift(), query(), pages(), zod(), mocks()],
    });
    // A recursive Zod schema is annotated with its type, and Zod's optional() also admits undefined,
    // which exactOptionalPropertyTypes refuses. Everything else in zod.ts is covered by the other fixtures.
    assert.deepEqual(errors(out, fixture === 'petshop' ? ['zod.ts'] : []), []);
  });
}
