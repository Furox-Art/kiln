import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Config, type GenerateResult, generate, python } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
/** The scripts live here; the generated package is the `petshop` directory inside it. */
const work = join(here, '.tmp', 'python');
const out = join(work, 'petshop');
const config: Config = { input: 'test/fixtures/petshop.yaml', output: out, plugins: [python()] };
/** The same API with the models split into parts, as a very large spec's are. */
const split: Config = { ...config, output: join(work, 'petshop_parts'), plugins: [python({ partSize: 40 })] };

/** A Python that can run the generated code, or undefined. Set KILN_PYTHON to choose one. */
const PYTHON = [process.env.KILN_PYTHON, 'python3', 'python'].find(
  (candidate) =>
    candidate &&
    spawnSync(candidate, [
      '-c',
      'import sys, httpx, pydantic; sys.exit(sys.version_info < (3, 10) or pydantic.VERSION[0] != "2")',
    ]).status === 0,
);
// Naming a Python is asking for these tests, so one that cannot run them is an error, not a reason to skip.
if (process.env.KILN_PYTHON && PYTHON !== process.env.KILN_PYTHON) {
  throw new Error(
    `KILN_PYTHON (${process.env.KILN_PYTHON}) must be Python 3.10 or later with pydantic 2 and httpx installed.`,
  );
}
const needsPython = PYTHON ? {} : { skip: 'needs Python 3.10+ with pydantic 2 and httpx installed' };
const pyright = join(root, 'node_modules', '.bin', 'pyright');

/** Run against the test server. Every assertion about what comes back lives here; what was sent is checked in Node. */
const USAGE = `import asyncio
import datetime
import sys

import pydantic

from petshop import ApiError, AsyncClient, Client, models

base = sys.argv[1]
client = Client(base, headers=lambda: {"authorization": "Bearer test-token"})

# The discriminator picks the class, and allOf is flattened into it.
pet = client.get_pet(1)
assert isinstance(pet, models.Cat), pet
assert (pet.id, pet.name, pet.indoor, pet.tag, pet.status) == (1, "Tom", True, None, "available")

# A documented error is parsed into its model and raised.
try:
    client.get_pet(404)
    raise SystemExit("expected ApiError")
except ApiError as error:
    assert error.status == 404 and error.response.status_code == 404
    assert isinstance(error.error, models.Problem) and error.error.title == "No such pet"

# An undocumented one carries the parsed JSON.
try:
    client.get_pet(500)
    raise SystemExit("expected ApiError")
except ApiError as error:
    assert (error.status, error.error) == (500, {"oops": True})

# A response that does not match the spec fails validation.
try:
    client.get_pet(99)
    raise SystemExit("expected ValidationError")
except pydantic.ValidationError:
    pass

pets = client.list_pets(limit=10, tags=["a", "b"], status="available", x_trace_id="t-1")
assert [type(item).__name__ for item in pets] == ["Cat"]

created = client.create_pet(models.NewPet(name="Rex", kind="dog"))
assert isinstance(created, models.Dog) and created.id == 2
client.create_pet(models.NewPet(name="Rex", kind="dog", tag=None))

assert client.delete_pets_by_pet_id(1) is None
assert client.get_health() == "ok"
assert client.download_photo(1) == bytes([1, 2, 3])
photo = client.upload_photo(1, models.UploadPhotoBody(file=b"\\x01\\x02", caption="hi"))
assert photo.url == "https://img.test/1.png"

events = list(client.stream_events())
assert [(event.type, event.pet_id) for event in events] == [("created", 1), ("deleted", 2)]

client.search_pets(
    filter=models.SearchPetsFilter(status="sold", age=models.SearchPetsFilterAge(gte=3)),
    expand=["owner", "tags"],
    ids=[1, 2],
    sizes=["s", "m"],
    colors=["red", "blue"],
    body=models.SearchPetsBody(
        name="Rex & co", tags=["a", "b"], labels=["x", "y"], address=models.SearchPetsBodyAddress(city="Oslo")
    ),
)

# Read-only properties are left out of requests, write-only ones out of responses.
team = client.create_team(
    models.TeamWritable(name="A", members=[models.AccountWritable(email="a@b.test", password="secret")])
)
member = team.members[0]
assert member.id == "7" and not hasattr(member, "password")
assert member.created_at == datetime.datetime(2024, 1, 2, 3, 4, 5, tzinfo=datetime.timezone.utc)
assert "id" not in models.AccountWritable.model_fields

# Fields can be set by either name, and are written by their name in the API.
event = models.Event(type="created", pet_id=1)
assert event == models.Event.model_validate({"type": "created", "petId": 1})
assert event.model_dump(by_alias=True) == {"type": "created", "petId": 1}
assert models.WeirdNameV2.model_validate({"content-type": "text/plain"}).content_type == "text/plain"

tree = client.get_tree()
assert tree.value == "root" and tree.children is not None and tree.children[0].value == "leaf"

visits = client.list_visits(cursor="c2")
assert [visit.id for visit in visits.items] == ["v3"] and visits.next_cursor is None
client.close()


async def main() -> None:
    async with AsyncClient(base, headers={"authorization": "Bearer async-token"}) as api:
        assert isinstance(await api.get_pet(1), models.Cat)
        try:
            await api.get_pet(404)
            raise SystemExit("expected ApiError")
        except ApiError as error:
            assert isinstance(error.error, models.Problem)
        seen = [(event.type, event.pet_id) async for event in api.stream_events()]
        assert seen == [("created", 1), ("deleted", 2)]
        assert await api.delete_pets_by_pet_id(1) is None


asyncio.run(main())
print("ok")
`;

/** Type-checked by pyright. Each ignore comment must be needed, so it is the proof that the line is an error. */
const TYPED = `import datetime

from petshop import ApiError, AsyncClient, Client, models


def demo(client: Client) -> None:
    pet: models.Pet = client.get_pet(1)
    if isinstance(pet, models.Cat):
        indoor: bool | None = pet.indoor
        del indoor
    else:
        breed: str | None = pet.breed
        del breed
    pets: list[models.Pet] = client.list_pets(limit=1, tags=["a"], status="available")
    created: models.Pet = client.create_pet(models.NewPet(name="Rex", kind="dog"))
    nothing: None = client.delete_pets_by_pet_id(1)
    text: str = client.get_health()
    photo: bytes = client.download_photo(1)
    for event in client.stream_events():
        pet_id: int = event.pet_id
        del pet_id
    team = client.create_team(models.TeamWritable(name="A", members=[models.AccountWritable(email="a", password="b")]))
    when: datetime.datetime | None = team.members[0].created_at
    try:
        client.get_pet(2)
    except ApiError as error:
        status: int = error.status
        del status
    del pets, created, nothing, text, photo, when

    client.get_pet()  # pyright: ignore[reportCallIssue]
    client.get_pet("one")  # pyright: ignore[reportArgumentType]
    client.list_pets(status="lost")  # pyright: ignore[reportArgumentType]
    client.create_pet()  # pyright: ignore[reportCallIssue]
    models.NewPet(name="Rex")  # pyright: ignore[reportCallIssue]
    models.NewPet(name="Rex", kind="bird")  # pyright: ignore[reportArgumentType]
    team.members[0].password  # pyright: ignore[reportAttributeAccessIssue]
    models.AccountWritable(id="1", email="a", password="b")  # pyright: ignore[reportCallIssue]


async def demo_async(client: AsyncClient) -> None:
    pet: models.Pet = await client.get_pet(1)
    async for event in client.stream_events():
        kind: str = event.type
        del kind
    del pet
`;

interface Seen {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

const cat = { id: 1, name: 'Tom', kind: 'cat', status: 'available', tag: null, indoor: true };
const seen: Seen[] = [];
let server: Server;
let first: GenerateResult;
interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}
const ran: Record<string, Run> = {};

const read = (file: string) => readFileSync(join(out, file), 'utf8');
const sent = (method: string, path: string) =>
  seen.filter((request) => request.method === method && request.url.split('?')[0] === path);

before(async () => {
  rmSync(work, { recursive: true, force: true });
  first = await generate(config, { cwd: root });
  await generate(split, { cwd: root });

  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('latin1');
    seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
    const json = (status: number, data: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    switch (`${req.method} ${req.url!.split('?')[0]}`) {
      case 'GET /pets':
        return json(200, [cat]);
      case 'POST /pets':
        return json(201, { ...cat, ...JSON.parse(body), id: 2 });
      case 'GET /pets/1':
        return json(200, cat);
      case 'GET /pets/404':
        return json(404, { title: 'No such pet', status: 404 });
      case 'GET /pets/99':
        return json(200, { id: 'ninety-nine', kind: 'cat', status: 'lost', secret: true });
      case 'GET /pets/500':
        return json(500, { oops: true });
      case 'DELETE /pets/1':
        res.writeHead(204);
        return res.end();
      case 'POST /pets/1/photo':
        return json(200, { url: 'https://img.test/1.png' });
      case 'GET /pets/1/photo':
        res.writeHead(200, { 'content-type': 'image/png' });
        return res.end(Buffer.from([1, 2, 3]));
      case 'GET /events':
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: {"type":"created","petId":1}\n\n');
        res.write('data: {"type":"deleted",'); // an event split across two chunks
        return res.end('"petId":2}\n\n');
      case 'POST /search':
        res.writeHead(204);
        return res.end();
      case 'POST /teams':
        return json(201, { name: 'A', members: [{ id: '7', email: 'a@b.test', createdAt: '2024-01-02T03:04:05Z' }] });
      case 'GET /tree':
        return json(200, { value: 'root', children: [{ value: 'leaf' }] });
      case 'GET /visits':
        return json(200, { items: [{ id: 'v3' }], next_cursor: null });
      case 'GET /health':
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end('ok');
      default:
        res.writeHead(404);
        return res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  for (const name of PYTHON ? ['petshop', 'petshop_parts'] : []) {
    writeFileSync(join(work, `usage_${name}.py`), USAGE.replace('from petshop import', `from ${name} import`));
    // Not spawnSync: the server in this process has to answer while Python runs.
    ran[name] = await new Promise<Run>((resolve) => {
      const child = spawn(
        PYTHON!,
        [`usage_${name}.py`, `http://127.0.0.1:${(server.address() as AddressInfo).port}/`],
        { cwd: work },
      );
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => (stdout += chunk));
      child.stderr.on('data', (chunk) => (stderr += chunk));
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  }
});

after(() => {
  server?.close();
});

test('python: writes one package, then nothing when nothing changed', async () => {
  assert.deepEqual(first.written, [
    '__init__.py',
    'client.py',
    'kiln.snapshot.json',
    'models.py',
    'py.typed',
    'runtime.py',
  ]);
  for (const file of ['__init__.py', 'client.py', 'models.py', 'runtime.py']) {
    assert.match(read(file), /^# Generated by kiln\. Do not edit/, `${file} says it is generated`);
  }
  assert.equal(read('py.typed'), '');
  const second = await generate(config, { cwd: root });
  assert.deepEqual([second.written, second.removed], [[], []]);
});

test('python: models are Pydantic classes with Python names', () => {
  const models = read('models.py');
  assert.match(models, /^Status: TypeAlias = Literal\["available", "sold"\]$/m);
  assert.match(models, /^class Owner\(Model\):\n {4}name: str\n {4}email: str \| None = None$/m);
  // allOf is flattened: a cat has the base's properties and its own.
  assert.match(
    models,
    /^class Cat\(Model\):\n {4}id: int\n {4}name: str\n[\s\S]*? {4}kind: Literal\["cat"\]\n {4}indoor: bool \| None = None$/m,
  );
  // A member that only lists `required` makes the inherited property required.
  assert.match(models, /^class PetPatch\(Model\):\n[\s\S]*? {4}tag: str \| None\n/m);
  assert.match(
    models,
    /^Pet: TypeAlias = Annotated\[Annotated\[Cat, Tag\("Cat"\)\] \| Annotated\[Dog, Tag\("Dog"\)\], discriminator\("kind", \{"cat": "Cat", "dog": "Dog"\}\)\]$/m,
  );
  assert.match(
    models,
    /^ {4}created_at: _dt\.datetime \| None = Field\(default=None, validation_alias="createdAt", serialization_alias="createdAt"\)$/m,
  );
  assert.match(
    models,
    /^class Event\(Model\):\n {4}type: Literal\["created", "deleted"\]\n {4}pet_id: int = Field\(validation_alias="petId", serialization_alias="petId"\)$/m,
  );
  assert.match(models, /^class AccountWritable\(Model\):\n {4}"""[^\n]+"""\n\n {4}email: str\n {4}password: str$/m);
  assert.match(models, /^ {4}members: list\[AccountWritable\]$/m);
  assert.match(
    models,
    /^class WeirdNameV2\(Model\):\n {4}content_type: str \| None = Field\(default=None, validation_alias="content-type"/m,
  );
  assert.match(models, /^ {4}meta: dict\[str, str\] \| None = None$/m);
  // Inline objects become classes named after where they are.
  assert.match(
    models,
    /^class ListVisitsResponse\(Model\):\n {4}items: list\[ListVisitsResponseItemsItem\]\n {4}next_cursor: str \| None = None$/m,
  );
  assert.match(models, /^class UploadPhotoBody\(Model\):\n {4}file: bytes\n {4}caption: str \| None = None$/m);
});

test('python: one typed method per operation, sync and async', () => {
  const client = read('client.py');
  assert.match(client, /^class Client\(BaseClient\):$/m);
  assert.match(client, /^class AsyncClient\(AsyncBaseClient\):$/m);
  assert.match(client, /^ {4}def get_pet\(self, pet_id: int\) -> models\.Pet:$/m);
  assert.match(client, /^ {4}async def get_pet\(self, pet_id: int\) -> models\.Pet:$/m);
  assert.match(
    client,
    /^ {4}def create_pet\(self, body: models\.NewPet, \*, x_trace_id: str \| None = None\) -> models\.Pet:$/m,
  );
  assert.match(
    client,
    /^ {4}def list_pets\(self, \*, limit: int \| None = None, status: models\.Status \| None = None, tags: list\[str\] \| None = None, x_trace_id: str \| None = None\) -> list\[models\.Pet\]:$/m,
  );
  assert.match(client, /^ {4}def delete_pets_by_pet_id\(self, pet_id: int\) -> None:$/m);
  assert.match(client, /^ {4}def download_photo\(self, pet_id: int\) -> bytes:$/m);
  assert.match(client, /^ {4}def stream_events\(self\) -> Iterator\[models\.Event\]:$/m);
  assert.match(client, /^ {4}def stream_events\(self\) -> AsyncIterator\[models\.Event\]:$/m);
  assert.match(client, /^ {4}def create_team\(self, body: models\.TeamWritable\) -> models\.Team:$/m);
  assert.match(client, /Get one pet\n\n {8}`GET \/pets\/\{petId\}`/);
});

test('python: names that are not valid in Python are fixed and stay unique', async () => {
  const dir = join(work, 'odd');
  const spec = {
    openapi: '3.0.3',
    info: { title: 'Odd "names"', version: '1' },
    paths: {
      '/a/{from}': {
        get: {
          operationId: 'class',
          parameters: [
            { name: 'from', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'self', in: 'query', schema: { type: 'string' } },
            { name: 'body', in: 'query', schema: { type: 'string' } },
            { name: 'HTTPCode', in: 'query', schema: { type: 'integer' } },
          ],
          requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Any' } } } },
          responses: {
            200: {
              description: 'OK',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Json' } } },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        Any: {
          type: 'object',
          properties: {
            class: { type: 'string' },
            list: { type: 'array', items: { type: 'string' } },
            json: { type: 'string' },
            _links: { type: 'string' },
            '+1': { type: 'integer' },
            '-1': { type: 'integer' },
            model_config: { type: 'string' },
            fooBar: { type: 'number', enum: [1.5, 2.5] },
            foo_bar: { type: 'string' },
          },
        },
        // A recursive type with no object in the cycle cannot be written as a plain alias.
        Json: { oneOf: [{ type: 'string' }, { type: 'array', items: { $ref: '#/components/schemas/Json' } }] },
        MaybeOwner: { type: 'object', nullable: true, properties: { name: { type: 'string' } } },
        Holder: {
          type: 'object',
          required: ['owner'],
          properties: { owner: { $ref: '#/components/schemas/MaybeOwner' } },
        },
      },
    },
  };
  writeFileSync(join(work, 'odd.json'), JSON.stringify(spec));
  await generate({ input: join(work, 'odd.json'), output: dir, plugins: [python()] }, { cwd: root });
  const models = readFileSync(join(dir, 'models.py'), 'utf8');
  const client = readFileSync(join(dir, 'client.py'), 'utf8');

  assert.match(models, /^class AnyModel\(Model\):$/m);
  for (const field of [
    'class_',
    'list_',
    'json_',
    'links',
    'plus_1',
    'minus_1',
    'model_config_',
    'foo_bar',
    'foo_bar2',
  ]) {
    assert.match(models, new RegExp(`^ {4}${field}: `, 'm'), field);
  }
  assert.match(models, /^ {4}foo_bar: float \| None = Field\(default=None, validation_alias="fooBar"/m);
  assert.match(models, /^Json: TypeAlias = Any {2}# A recursive type\.$/m);
  assert.match(models, /^ {4}owner: MaybeOwner \| None$/m);
  assert.match(
    client,
    /^ {4}def class_\(self, from_: str, \*, http_code: int \| None = None, body2: str \| None = None, self_: str \| None = None, body: models\.AnyModel \| None = None\) -> models\.Json:$/m,
  );
  assert.match(
    client,
    /path=\{"from": from_\}, query=\{"HTTPCode": http_code, "body": body2, "self": self_\}, body=body\)/,
  );

  if (PYTHON) {
    const loaded = spawnSync(
      PYTHON,
      ['-c', 'import odd; odd.models.AnyModel(class_="a", list_=["b"]); odd.models.Holder(owner=None)'],
      { cwd: work, encoding: 'utf8' },
    );
    assert.equal(loaded.status, 0, loaded.stderr);
  }
});

test('python: the generated client works against a server', needsPython, () => {
  assert.deepEqual([ran.petshop!.stderr, ran.petshop!.stdout.trim(), ran.petshop!.status], ['', 'ok', 0]);
});

test('python: large models are split into parts that work the same', needsPython, () => {
  const dir = split.output;
  const parts = readdirSync(dir).filter((file) => file.startsWith('_models_'));
  assert.ok(parts.length > 2, `split into ${parts.length} parts`);
  const facade = readFileSync(join(dir, 'models.py'), 'utf8');
  assert.match(facade, /^from \._models_1 import \(\n {4}Account as Account,$/m);
  assert.match(facade, /^Pet: TypeAlias = Annotated\[/m);
  assert.doesNotMatch(facade, /^class /m);
  // A part names what it uses from the others, for type checkers only.
  assert.match(
    readFileSync(join(dir, '_models_1.py'), 'utf8'),
    /^if TYPE_CHECKING:\n {4}from \.models import \(\n( {8}\w+,\n)+ {4}\)$/m,
  );
  assert.deepEqual(
    [ran.petshop_parts!.stderr, ran.petshop_parts!.stdout.trim(), ran.petshop_parts!.status],
    ['', 'ok', 0],
  );
});

test('python: requests are written the way the spec says', needsPython, () => {
  const list = sent('GET', '/pets')[0]!;
  assert.equal(list.url, '/pets?limit=10&status=available&tags=a&tags=b');
  assert.equal(list.headers['x-trace-id'], 't-1');
  assert.equal(list.headers.authorization, 'Bearer test-token');

  const [created, withNull] = sent('POST', '/pets');
  assert.equal(created!.headers['content-type'], 'application/json');
  assert.deepEqual(
    JSON.parse(created!.body),
    { name: 'Rex', kind: 'dog' },
    'properties that were not set are not sent',
  );
  assert.deepEqual(
    JSON.parse(withNull!.body),
    { name: 'Rex', kind: 'dog', tag: null },
    'an explicit None is sent as null',
  );

  const search = sent('POST', '/search')[0]!;
  assert.equal(
    decodeURIComponent(search.url),
    '/search?colors=red|blue&expand[0]=owner&expand[1]=tags&filter[status]=sold&filter[age][gte]=3&ids=1&ids=2&sizes=s,m',
  );
  assert.equal(search.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.equal(
    decodeURIComponent(search.body),
    'name=Rex+&+co&tags[0]=a&tags[1]=b&labels=x&labels=y&address[city]=Oslo',
  );
  assert.match(search.body, /^name=Rex\+%26\+co&/, 'values are escaped');

  const upload = sent('POST', '/pets/1/photo')[0]!;
  assert.match(upload.headers['content-type']!, /^multipart\/form-data; boundary=/);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the uploaded file is the two bytes 01 02.
  assert.match(upload.body, /name="file"; filename="[^"]+"[\s\S]*\r\n\r\n\x01\x02\r\n/);
  assert.match(upload.body, /name="caption"\r\n\r\nhi\r\n/);

  const team = sent('POST', '/teams')[0]!;
  assert.deepEqual(JSON.parse(team.body), { name: 'A', members: [{ email: 'a@b.test', password: 'secret' }] });

  assert.equal(seen.at(-1)!.headers.authorization, 'Bearer async-token');
});

test('python: the generated code type-checks', {
  skip: !PYTHON ? needsPython.skip : !existsSync(pyright) && 'needs pyright (npm install)',
}, () => {
  writeFileSync(join(work, 'typed.py'), TYPED);
  writeFileSync(join(work, 'typed_parts.py'), TYPED.replace('from petshop import', 'from petshop_parts import'));
  writeFileSync(
    join(work, 'pyrightconfig.json'),
    JSON.stringify({
      include: ['petshop', 'petshop_parts', 'typed.py', 'typed_parts.py'],
      typeCheckingMode: 'standard',
      reportUnnecessaryTypeIgnoreComment: 'error',
    }),
  );
  // pyright wants the interpreter itself, not a shim that finds it.
  const executable = spawnSync(PYTHON!, ['-c', 'import sys; print(sys.executable)'], {
    encoding: 'utf8',
  }).stdout.trim();
  const checked = spawnSync(pyright, ['--pythonpath', executable], { cwd: work, encoding: 'utf8' });
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
});

test('python: a regeneration still reports what changed in the API', async () => {
  const dir = join(work, 'changed');
  const input = join(work, 'changed.json');
  const spec = (required: boolean) => ({
    openapi: '3.0.3',
    info: { title: 'T', version: '1' },
    paths: {
      '/pets': {
        get: {
          operationId: 'listPets',
          parameters: [{ name: 'limit', in: 'query', required, schema: { type: 'integer' } }],
          responses: { 200: { description: 'OK' } },
        },
      },
    },
  });
  writeFileSync(input, JSON.stringify(spec(false)));
  await generate({ input, output: dir, plugins: [python()] }, { cwd: root });
  writeFileSync(input, JSON.stringify(spec(true)));
  const second = await generate({ input, output: dir, plugins: [python()] }, { cwd: root });
  assert.deepEqual(
    second.changes.map((change) => [change.level, change.operation]),
    [['breaking', 'listPets']],
  );
  assert.match(readFileSync(join(dir, 'client.py'), 'utf8'), /def list_pets\(self, \*, limit: int\) -> None:/);
});
