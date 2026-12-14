import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Change, diffModels, findCallSites, formatChanges, loadSpec, parseSpec } from '../src/index.ts';

type Doc = any;

const raw = await loadSpec('test/fixtures/petshop.yaml');
const base = parseSpec(raw);
const changed = (edit: (doc: Doc) => void): Change[] => {
  const doc: Doc = structuredClone(raw);
  edit(doc);
  return diffModels(base, parseSpec(doc));
};
const has = (changes: Change[], level: string, operation: string, pattern: RegExp) =>
  assert.ok(
    changes.some((c) => c.level === level && c.operation === operation && pattern.test(`${c.where}: ${c.message}`)),
    `expected ${level} for ${operation} matching ${pattern}\n${formatChanges(changes)}`,
  );

test('identical specs have no changes', () => {
  assert.deepEqual(
    changed(() => {}),
    [],
  );
});

test('removing a response property is breaking for every operation that returns it', () => {
  const changes = changed((doc) => delete doc.components.schemas.PetBase.properties.meta);
  has(changes, 'breaking', 'getPet', /response 200 → meta: property removed/);
  has(changes, 'breaking', 'listPets', /response 200 → \[\]\.meta: property removed/);
  has(changes, 'breaking', 'updatePet', /body → meta: property removed/);
});

test('direction matters: the same edit is breaking one way and safe the other', () => {
  const changes = changed((doc) => doc.components.schemas.Status.enum.push('pending'));
  has(changes, 'warning', 'getPet', /response 200 → status: enum value added: "pending"/);
  has(changes, 'info', 'listPets', /query\.status: enum value added/);
  assert.ok(!changes.some((c) => c.level === 'breaking'));

  const required = changed((doc) => doc.components.schemas.NewPet.required.push('tag'));
  has(required, 'breaking', 'createPet', /body → tag: now required/);

  const optional = changed((doc) => (doc.components.schemas.Problem.required = []));
  has(optional, 'breaking', 'getPet', /response 404 → title: may now be missing/);
});

test('parameters, bodies and responses', () => {
  const changes = changed((doc) => {
    doc.paths['/pets'].get.parameters.push({ name: 'shop', in: 'query', required: true, schema: { type: 'string' } });
    doc.paths['/pets'].get.parameters[0].schema.type = 'string';
    delete doc.paths['/pets/{petId}'].get.responses['404'];
    doc.paths['/health'].get.responses['200'].content = { 'application/json': { schema: { type: 'object' } } };
    doc.components.schemas.Owner.properties.name.nullable = true;
  });
  has(changes, 'breaking', 'listPets', /query\.shop: new required parameter/);
  has(changes, 'breaking', 'listPets', /query\.limit: type changed: integer → string/);
  has(changes, 'warning', 'getPet', /response 404: response removed/);
  has(changes, 'breaking', 'getHealth', /response 200: content changed: text → json/);
  has(changes, 'breaking', 'getPet', /response 200 → owner\.name: can now be null/);
});

test('renames, removals and additions of operations', () => {
  const changes = changed((doc) => {
    doc.paths['/pets/{petId}'].get.operationId = 'fetchPet';
    delete doc.paths['/tree'];
    doc.paths['/shops'] = { get: { operationId: 'listShops', responses: { '200': { description: 'OK' } } } };
  });
  has(changes, 'breaking', 'getPet', /GET \/pets\/\{petId\}: renamed to fetchPet/);
  has(changes, 'breaking', 'getTree', /operation removed/);
  has(changes, 'info', 'listShops', /operation added/);
  assert.ok(!changes.some((c) => c.operation === 'fetchPet'), 'a rename is reported once, on the old name');
});

test('restructuring a schema without changing its shape is not a change', () => {
  const changes = changed((doc) => {
    const { PetBase } = doc.components.schemas;
    doc.components.schemas.Named = {
      type: 'object',
      required: ['name'],
      properties: { name: PetBase.properties.name },
    };
    delete PetBase.properties.name;
    PetBase.required = ['id'];
    doc.components.schemas.PetBase = { allOf: [{ $ref: '#/components/schemas/Named' }, PetBase] };
  });
  assert.deepEqual(changes, []);
});

const triggers = (): Doc => {
  const text = {
    type: 'object',
    required: ['type'],
    properties: {
      type: { type: 'string', enum: ['string'] },
      enum: { type: 'array', items: { type: 'string' } },
      minLength: { type: 'integer' },
    },
  };
  const list = {
    type: 'object',
    required: ['type', 'items'],
    properties: {
      type: { type: 'string', enum: ['array'] },
      items: structuredClone(text),
      minItems: { type: 'integer' },
      maxItems: { type: 'integer' },
    },
  };
  const whole = {
    type: 'object',
    required: ['type'],
    properties: {
      type: { type: 'string', enum: ['integer'] },
      enum: { type: 'array', items: { type: 'integer' } },
      minimum: { type: 'integer' },
    },
  };
  const field = {
    type: 'object',
    required: ['id', 'schema'],
    properties: { id: { type: 'string' }, schema: { anyOf: [text, list, whole] } },
  };
  return {
    openapi: '3.0.3',
    info: { title: 'Triggers', version: '1' },
    paths: {
      '/triggers': {
        get: {
          operationId: 'listTriggers',
          responses: {
            '200': { description: 'OK', content: { 'application/json': { schema: { type: 'array', items: field } } } },
          },
        },
      },
    },
  };
};
const variants = (doc: Doc): Doc[] =>
  doc.paths['/triggers'].get.responses['200'].content['application/json'].schema.items.properties.schema.anyOf;
const triggersChanged = (edit: (doc: Doc) => void): string[] => {
  const doc = triggers();
  edit(doc);
  return diffModels(parseSpec(triggers()), parseSpec(doc)).map((c) => `${c.level} ${c.where}: ${c.message}`);
};

test('a union of unnamed objects compared with itself has no changes', () => {
  const model = parseSpec(triggers());
  assert.deepEqual(diffModels(model, model), []);
  assert.deepEqual(diffModels(JSON.parse(JSON.stringify(model)), model), []);
});

test('a change inside one unnamed union variant is reported for that variant only', () => {
  assert.deepEqual(
    triggersChanged((doc) => delete variants(doc)[0].properties.minLength),
    ['breaking response 200 → [].schema.minLength: property removed'],
  );
  assert.deepEqual(
    triggersChanged((doc) => delete variants(doc)[2].properties.minimum),
    ['breaking response 200 → [].schema.minimum: property removed'],
  );
  assert.deepEqual(
    triggersChanged((doc) => variants(doc).reverse()),
    [],
  );
});

test('unnamed union variants are still reported as added and removed', () => {
  const flag = { type: 'object', required: ['type'], properties: { type: { type: 'string', enum: ['boolean'] } } };
  assert.deepEqual(
    triggersChanged((doc) => variants(doc).unshift(flag)),
    ['warning response 200 → [].schema: variant added: object'],
  );
  assert.deepEqual(
    triggersChanged((doc) => variants(doc).splice(1, 1)),
    ['info response 200 → [].schema: variant removed: object'],
  );
  assert.deepEqual(
    triggersChanged((doc) => {
      delete variants(doc)[0].properties.minLength;
      variants(doc).unshift(flag);
    }),
    [
      'breaking response 200 → [].schema.minLength: property removed',
      'warning response 200 → [].schema: variant added: object',
    ],
  );
});

test('call sites of broken operations are found and reported', async () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '.tmp', 'app');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'node_modules', 'x'), { recursive: true });
  writeFileSync(
    join(dir, 'page.ts'),
    "import { getPet } from './api';\n\nconst pet = await getPet({ path: { petId: 1 } });\nconst getPets = 1;\n",
  );
  writeFileSync(join(dir, 'node_modules', 'x', 'index.js'), 'getPet()');

  const changes = changed((doc) => delete doc.components.schemas.PetBase.properties.meta);
  const sites = await findCallSites(dir, ['getPet']);
  assert.deepEqual(
    sites.get('getPet')?.map((site) => site.line),
    [1, 3],
  );

  const report = formatChanges(changes, sites, dir);
  assert.match(report, /^\d+ breaking, 0 warning, 0 info/);
  assert.match(report, /Call sites to check for getPet \(2\):\n {2}page\.ts:1 /);
});

/** An API whose `Item` is `Base` and one of two shapes, which cannot be merged into one object. */
const mixed = (): Doc => ({
  openapi: '3.1.0',
  info: { title: 'Mixed', version: '1' },
  paths: {
    '/item': {
      get: {
        operationId: 'getItem',
        responses: {
          200: {
            description: 'ok',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Item' } } },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Base: {
        type: 'object',
        required: ['id', 'name'],
        properties: { id: { type: 'integer' }, name: { type: 'string' } },
      },
      Item: {
        allOf: [
          { $ref: '#/components/schemas/Base' },
          {
            oneOf: [
              { type: 'object', required: ['size'], properties: { size: { type: 'integer' } } },
              { type: 'object', required: ['color'], properties: { color: { type: 'string' } } },
            ],
          },
        ],
      },
    },
  },
});
const mixedChanges = (edit: (doc: Doc) => void): Change[] => {
  const doc = mixed();
  edit(doc);
  return diffModels(parseSpec(mixed()), parseSpec(doc));
};

test('changes inside an intersection that cannot be merged are reported part by part', () => {
  assert.deepEqual(
    mixedChanges(() => {}),
    [],
  );
  has(
    mixedChanges((doc) => delete doc.components.schemas.Base.properties.name),
    'breaking',
    'getItem',
    /response 200 → name: property removed/,
  );
  has(
    mixedChanges((doc) => {
      doc.components.schemas.Item.allOf[1].oneOf[0].properties.size = { type: 'string' };
    }),
    'breaking',
    'getItem',
    /response 200 → size: type changed: integer → string/,
  );
  has(
    mixedChanges((doc) =>
      doc.components.schemas.Item.allOf.push({ type: 'object', properties: { tag: { type: 'string' } } }),
    ),
    'warning',
    'getItem',
    /response 200: part added: object/,
  );
});
