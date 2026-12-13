import type { ApiModel, Literal, Operation, Param, Property, SchemaNode } from '../ir.ts';
import { pascal, unique } from '../naming.ts';
import type { GeneratedFile, Plugin } from '../plugin.ts';
import { writableNames } from '../variants.ts';
import { inputParams } from './shared.ts';

// biome-ignore format: a word list is easier to scan packed than one word to a line.
const KEYWORDS = [
  'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except',
  'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise',
  'return', 'try', 'while', 'with', 'yield',
];
/** Builtins the generated annotations use. A field or method with one of these names would hide it. */
const BUILTINS = ['bool', 'bytes', 'dict', 'float', 'int', 'list', 'str'];
/** Attributes every Pydantic model already has. The rest of them start with `model_`. */
// biome-ignore format: a word list is easier to scan packed than one word to a line.
const MODEL_ATTRIBUTES = [
  'construct', 'copy', 'from_orm', 'json', 'parse_file', 'parse_obj', 'parse_raw', 'schema', 'schema_json',
  'update_forward_refs', 'validate',
];
const FIELD_RESERVED = new Set([...KEYWORDS, ...BUILTINS, ...MODEL_ATTRIBUTES]);
const PARAM_RESERVED = new Set([...KEYWORDS, 'self']);
const METHOD_RESERVED = new Set([...KEYWORDS, ...BUILTINS, 'aclose', 'base_url', 'close', 'discriminator', 'models']);
/** Names `models.py` imports or defines itself. A schema must not replace them. */
// biome-ignore format: a word list is easier to scan packed than one word to a line.
const CLASS_RESERVED = new Set([
  'Annotated', 'Any', 'ConfigDict', 'Field', 'Literal', 'Model', 'Tag', 'TypeAlias', 'None', 'True', 'False',
]);

type Mode = 'read' | 'write';

interface Context {
  /** 'write' leaves out readOnly properties (requests). 'read' leaves out writeOnly ones. */
  mode: Mode;
  /** Written before a model's name: `models.` in the client, nothing in the models file. */
  prefix: string;
  /** The name an inline object found here would be given. */
  hint: string;
}

interface Shape {
  properties: Property[];
  additional: SchemaNode | null;
}

interface ClassDef {
  name: string;
  text: string;
  /** The models and aliases its fields mention. */
  refs: Set<string>;
  /** Roughly how many steps a type checker takes through it. See `PythonOptions.partSize`. */
  cost: number;
}

interface Alias {
  name: string;
  type: string;
  /** The models and aliases the type mentions. */
  refs: Set<string>;
  description?: string;
}

const str = (value: string): string => JSON.stringify(value);

/** `petId`, `X-Trace-Id` and `HTTPCode` to `pet_id`, `x_trace_id` and `http_code`. */
function snake(input: string): string {
  const name = input
    .replace(/^\+/, 'plus ')
    .replace(/^-/, 'minus ')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .join('_')
    .toLowerCase();
  if (!name) return 'value';
  return /^[0-9]/.test(name) ? `n${name}` : name;
}

function safeName(input: string, reserved: Set<string>, used: Set<string>): string {
  const name = snake(input);
  return unique(reserved.has(name) || name.startsWith('model_') ? `${name}_` : name, used);
}

function docstring(parts: Array<string | undefined | false>, indent: string): string {
  const lines = parts
    .filter((part): part is string => Boolean(part))
    .join('\n\n')
    .replace(/\\/g, '\\\\')
    .replace(/"""/g, '\\"\\"\\"')
    .split('\n')
    .map((line) => line.trimEnd());
  if (!lines.join('')) return '';
  if (lines.length === 1 && !lines[0]!.endsWith('"')) return `${indent}"""${lines[0]}"""\n`;
  return `${indent}"""\n${lines.map((line) => (line ? indent + line : '')).join('\n')}\n${indent}"""\n`;
}

const comment = (text: string | undefined): string =>
  text
    ? `${text
        .split('\n')
        .map((line) => `# ${line}`.trimEnd())
        .join('\n')}\n`
    : '';

const orNone = (type: string): string =>
  type === 'Any' || type === 'None' || type.endsWith(' | None') ? type : `${type} | None`;

function literalType(values: Literal[]): string {
  // Python's Literal takes strings, integers and booleans, but not floats.
  if (values.every((value) => typeof value !== 'number' || Number.isInteger(value))) {
    return `Literal[${values.map((value) => (typeof value === 'string' ? str(value) : value === true ? 'True' : value === false ? 'False' : String(value))).join(', ')}]`;
  }
  return values.every((value) => typeof value === 'number') ? 'float' : 'Any';
}

/** Turns schemas into Python types, collecting the classes and aliases that `models.py` is made of. */
class Models {
  readonly classes: ClassDef[] = [];
  readonly aliases: Alias[] = [];
  private readonly schemas = new Map<string, SchemaNode>();
  /** Schema name to Python name, for the response form and the request form. */
  private readonly names = new Map<string, string>();
  private readonly writable = new Map<string, string>();
  private readonly taken = new Set(CLASS_RESERVED);
  /** Schemas written as a class. The rest are type aliases. */
  private readonly classy = new Set<string>();
  /** Classes whose schema is nullable. A class cannot say so itself, so each reference does. */
  private readonly nullable = new Set<string>();
  /** The names mentioned by the class or alias being written. */
  private refs: Set<string> | undefined;

  constructor(model: ApiModel) {
    const writable = writableNames(model);
    for (const { name, schema } of model.schemas) {
      this.schemas.set(name, schema);
      this.names.set(name, unique(CLASS_RESERVED.has(name) ? `${name}Model` : name, this.taken));
    }
    for (const [name, requestName] of writable) this.writable.set(name, unique(requestName, this.taken));
    for (const { name, schema } of model.schemas) {
      if ((schema.kind === 'object' || schema.kind === 'intersection') && this.shape(schema)?.properties.length) {
        this.classy.add(name);
        if (schema.nullable) this.nullable.add(name);
      }
    }

    for (const { name, schema } of model.schemas) {
      for (const mode of ['read', 'write'] as const) {
        if (mode === 'write' && !this.writable.has(name)) continue;
        const python = this.nameOf(name, mode);
        const description =
          mode === 'write' ? `${name} as sent in a request: read-only properties are left out.` : schema.description;
        if (this.classy.has(name)) {
          this.addClass(python, this.shape(schema)!, mode, description);
        } else {
          this.refs = new Set();
          const type = this.type(schema, { mode, prefix: '', hint: python });
          this.aliases.push({ name: python, type, refs: this.refs, description });
          this.refs = undefined;
        }
      }
    }
  }

  private nameOf(schema: string, mode: Mode): string {
    return (mode === 'write' && this.writable.get(schema)) || this.names.get(schema) || 'Any';
  }

  /** The properties of an object, or of an allOf whose members are all objects, with references followed. */
  private shape(node: SchemaNode, seen: string[] = []): Shape | undefined {
    if (node.kind === 'object') return node;
    if (node.kind === 'ref') {
      const target = this.schemas.get(node.name);
      return target && !seen.includes(node.name) ? this.shape(target, [...seen, node.name]) : undefined;
    }
    if (node.kind !== 'intersection') return undefined;
    const properties = new Map<string, Property>();
    let additional: SchemaNode | null = null;
    for (const part of node.parts) {
      const shape = this.shape(part, seen);
      if (!shape) return undefined;
      for (const prop of shape.properties) {
        properties.set(prop.name, { ...prop, required: prop.required || Boolean(properties.get(prop.name)?.required) });
      }
      additional ??= shape.additional;
    }
    return { properties: [...properties.values()], additional };
  }

  private addClass(name: string, shape: Shape, mode: Mode, description?: string): void {
    // Added before its fields are written, so that it comes before the inline objects found in them.
    const entry: ClassDef = { name, text: '', refs: new Set(), cost: 1 };
    this.classes.push(entry);
    const outer = this.refs;
    this.refs = entry.refs;
    const used = new Set<string>();
    const body: string[] = [];
    if (shape.additional) body.push('    model_config = ConfigDict(extra="allow")\n');
    for (const prop of shape.properties) {
      if (mode === 'write' ? prop.readOnly : prop.writeOnly) continue;
      const field = safeName(prop.name, FIELD_RESERVED, used);
      const type = this.type(prop.schema, { mode, prefix: '', hint: name + pascal(prop.name) });
      // The aliases are given this way, not as `alias`, so type checkers see the Python name in the constructor.
      const options = [
        !prop.required && 'default=None',
        field !== prop.name && `validation_alias=${str(prop.name)}, serialization_alias=${str(prop.name)}`,
      ].filter(Boolean);
      const value = field !== prop.name ? ` = Field(${options.join(', ')})` : prop.required ? '' : ' = None';
      entry.cost += field !== prop.name ? 3 : prop.required ? 1 : 2;
      body.push(
        `    ${field}: ${prop.required ? type : orNone(type)}${value}\n` +
          docstring([prop.schema.description, prop.schema.deprecated && 'Deprecated.'], '    '),
      );
    }
    const doc = docstring([description], '    ');
    entry.text = `class ${name}(Model):\n${doc}${doc && body.length ? '\n' : ''}${body.join('') || (doc ? '' : '    pass\n')}`;
    this.refs = outer;
  }

  /** An inline object becomes a class of its own, named after where it was found. */
  private hoist(shape: Shape, context: Context, description?: string): string {
    const name = unique(context.hint, this.taken);
    this.addClass(name, shape, context.mode, description);
    this.refs?.add(name);
    return context.prefix + name;
  }

  private objectType(shape: Shape, context: Context, description?: string): string {
    if (shape.properties.length) return this.hoist(shape, context, description);
    const values = shape.additional ? this.type(shape.additional, { ...context, hint: `${context.hint}Value` }) : 'Any';
    return `dict[str, ${values}]`;
  }

  /** A union whose variants are all classes with tags is told apart by its discriminator, not by trial. */
  private tagged(node: Extract<SchemaNode, { kind: 'union' }>, context: Context): string | undefined {
    if (!node.discriminator || node.variants.length < 2) return undefined;
    const variants = new Set<string>();
    const mapping: string[] = [];
    for (const variant of node.variants) {
      const tags = variant.kind === 'ref' && !variant.nullable ? node.discriminator.mapping[variant.name] : undefined;
      if (
        variant.kind !== 'ref' ||
        !tags?.length ||
        !this.classy.has(variant.name) ||
        this.nullable.has(variant.name)
      ) {
        return undefined;
      }
      const name = this.nameOf(variant.name, context.mode);
      this.refs?.add(name);
      variants.add(`Annotated[${context.prefix}${name}, Tag(${str(name)})]`);
      for (const tag of tags) mapping.push(`${str(tag)}: ${str(name)}`);
    }
    return `Annotated[${[...variants].join(' | ')}, discriminator(${str(node.discriminator.property)}, {${mapping.join(', ')}})]`;
  }

  type(node: SchemaNode, context: Context): string {
    const type = this.core(node, context);
    return node.nullable ? orNone(type) : type;
  }

  private core(node: SchemaNode, context: Context): string {
    switch (node.kind) {
      case 'unknown':
      case 'never':
        return 'Any';
      case 'null':
        return 'None';
      case 'boolean':
        return 'bool';
      case 'string':
        return node.format === 'date-time'
          ? '_dt.datetime'
          : node.format === 'date'
            ? '_dt.date'
            : node.format === 'uuid'
              ? '_uuid.UUID'
              : 'str';
      case 'number':
        return node.integer ? 'int' : 'float';
      case 'binary':
        return 'bytes';
      case 'literal':
        return node.value === null ? 'None' : literalType([node.value]);
      case 'enum':
        return literalType(node.values);
      case 'ref': {
        const name = this.nameOf(node.name, context.mode);
        if (name === 'Any') return name;
        this.refs?.add(name);
        return `${context.prefix}${name}${this.nullable.has(node.name) ? ' | None' : ''}`;
      }
      case 'array':
        return `list[${this.type(node.items, { ...context, hint: `${context.hint}Item` })}]`;
      case 'object':
        return this.objectType(node, context, node.description);
      case 'intersection': {
        const shape = this.shape(node);
        // An allOf with a member that is not an object (a union, say) has no class to be.
        return shape ? this.objectType(shape, context, node.description) : 'Any';
      }
      case 'union': {
        const tagged = this.tagged(node, context);
        if (tagged) return tagged;
        const variants = [...new Set(node.variants.map((variant) => this.type(variant, context)))];
        return variants.includes('Any') ? 'Any' : variants.join(' | ');
      }
    }
  }

  /**
   * `models.py`. Aliases are assignments, so each must come after what it mentions: those that mention
   * no class go first, where the classes can see them, and the rest go after the classes.
   *
   * A spec the size of GitHub's makes a file that type checkers give up on, so past `partSize` the classes
   * are spread over `_models_1.py`, `_models_2.py` and so on, and `models.py` gathers them back together.
   */
  files(partSize: number): GeneratedFile[] {
    const byName = new Map(this.aliases.map((alias) => [alias.name, alias]));
    const reaches = (from: Alias, target: string, seen = new Set<string>()): boolean =>
      [...from.refs].some((ref) => {
        if (ref === target) return true;
        const next = byName.get(ref);
        if (!next || seen.has(ref)) return false;
        seen.add(ref);
        return reaches(next, target, seen);
      });

    const early: string[] = [];
    const late: string[] = [];
    const plain = new Set<string>();
    const done = new Set<string>();
    const emit = (alias: Alias, type: string, note = '') => {
      const mentionsClass = [...alias.refs].some((ref) => !plain.has(ref));
      const isPlain = type === 'Any' || !mentionsClass;
      if (isPlain) plain.add(alias.name);
      done.add(alias.name);
      (isPlain ? early : late).push(`${comment(alias.description)}${alias.name}: TypeAlias = ${type}${note}\n`);
    };
    let waiting = [...this.aliases];
    while (waiting.length) {
      const ready = waiting.filter((alias) => [...alias.refs].every((ref) => !byName.has(ref) || done.has(ref)));
      if (ready.length) {
        for (const alias of ready) emit(alias, alias.type);
      } else {
        // What is left waits on itself. Python has no way to write that as a plain alias.
        const cyclic = waiting.find((alias) => reaches(alias, alias.name)) ?? waiting[0]!;
        ready.push(cyclic);
        emit(cyclic, 'Any', '  # A recursive type.');
      }
      waiting = waiting.filter((alias) => !ready.includes(alias));
    }

    const imports = (typing: string) =>
      'from __future__ import annotations\n\n' +
      `import datetime as _dt\nimport uuid as _uuid\nfrom typing import ${typing}\n\n` +
      'from pydantic import ConfigDict, Field, Tag\n\n';
    const sections = (...parts: string[]) => parts.filter(Boolean).join('\n\n');
    const text = (classes: ClassDef[]) => classes.map((entry) => entry.text).join('\n\n');
    const list = (names: string[], alias = false) =>
      `(\n${names.map((name) => `    ${name}${alias ? ` as ${name}` : ''},\n`).join('')})`;

    if (this.classes.reduce((sum, entry) => sum + entry.cost, 0) <= partSize) {
      const head = `${imports('Annotated, Any, Literal, TypeAlias')}from .runtime import Model, discriminator\n`;
      return [{ path: 'models.py', content: sections(head, early.join('\n'), text(this.classes), late.join('\n')) }];
    }

    const parts: ClassDef[][] = [[]];
    let size = 0;
    for (const entry of this.classes) {
      if (size && size + entry.cost > partSize) {
        parts.push([]);
        size = 0;
      }
      parts.at(-1)!.push(entry);
      size += entry.cost;
    }
    const modules = parts.map((_, index) => `_models_${index + 1}`);
    const files = parts.map((classes, index): GeneratedFile => {
      const own = new Set(classes.map((entry) => entry.name));
      const others = [...new Set(classes.flatMap((entry) => [...entry.refs]))].filter((name) => !own.has(name)).sort();
      const head =
        `${imports('TYPE_CHECKING, Annotated, Any, Literal')}from .runtime import Model, discriminator\n` +
        // Only for type checkers. When the code runs, `models.py` puts these names here itself.
        (others.length
          ? `\nif TYPE_CHECKING:\n    from .models import ${list(others).replace(/\n/g, '\n    ')}\n`
          : '');
      return { path: `${modules[index]}.py`, content: sections(head, text(classes)) };
    });
    const head =
      'from __future__ import annotations\n\n' +
      'import datetime as _dt\nimport uuid as _uuid\nfrom typing import Annotated, Any, Literal, TypeAlias\n\n' +
      'from pydantic import Tag\n\n' +
      `from . import ${modules.join(', ')}\n` +
      // `X as X` is how a typed package says that a name it imports is part of what it offers.
      parts
        .map(
          (classes, index) =>
            `from .${modules[index]} import ${list(
              classes.map((entry) => entry.name),
              true,
            )}\n`,
        )
        .join('') +
      'from .runtime import discriminator\n';
    const share =
      "# The parts mention each other's models and the aliases above. A model is only put together when it is\n" +
      '# first used, so it is enough that every name is in every part by now.\n' +
      '_names = {_name: _value for _name, _value in list(globals().items()) if not _name.startswith("__")}\n' +
      `for _part in [${modules.join(', ')}]:\n    vars(_part).update(_names)\n`;
    return [...files, { path: 'models.py', content: sections(head, early.join('\n'), late.join('\n'), share) }];
  }
}

interface Method {
  /** The module-level description of the operation that both clients share. */
  constant: string;
  sync: string;
  async: string;
}

function method(op: Operation, name: string, models: Models): Method {
  const base = pascal(op.id);
  const used = new Set<string>(op.body ? ['body'] : []);
  const write = (hint: string): Context => ({ mode: 'write', prefix: 'models.', hint });

  const required: string[] = [];
  const optional: string[] = [];
  const groups: string[] = [];
  const argument = (param: Param): string => {
    const python = safeName(param.name, PARAM_RESERVED, used);
    const type = models.type(param.schema, write(base + pascal(param.name)));
    if (param.required) required.push(`${python}: ${type}`);
    else optional.push(`${python}: ${orNone(type)} = None`);
    return `${str(param.name)}: ${python}`;
  };

  // Path parameters are positional, in the order the path has them.
  const path = inputParams(op, 'path').sort((a, b) => op.path.indexOf(`{${a.name}}`) - op.path.indexOf(`{${b.name}}`));
  if (path.length) groups.push(`path={${path.map(argument).join(', ')}}`);
  const positional = required.splice(0);
  for (const [key, location] of [
    ['query', 'query'],
    ['headers', 'header'],
  ] as const) {
    const params = inputParams(op, location);
    if (params.length) groups.push(`${key}={${params.map(argument).join(', ')}}`);
  }
  if (op.body) {
    const type = models.type(op.body.schema, write(`${base}Body`));
    if (op.body.required) positional.push(`body: ${type}`);
    else optional.push(`body: ${orNone(type)} = None`);
    groups.push('body=body');
  }
  const keywords = [...required, ...optional];
  const signature = ['self', ...positional, ...(keywords.length ? ['*', ...keywords] : [])].join(', ');

  const responses: string[] = [];
  const returns: string[] = [];
  let events: string | undefined;
  for (const response of op.responses) {
    const code = /^\d{3}$/.test(response.status) ? Number(response.status) : undefined;
    const ok = code !== undefined ? code >= 200 && code < 300 : response.status === '2XX';
    const kind = response.kind === 'sse' && response.schema?.kind === 'string' ? 'sse-text' : response.kind;
    let type: string | undefined;
    if ((kind === 'json' || kind === 'sse') && response.schema) {
      type = models.type(response.schema, {
        mode: 'read',
        prefix: 'models.',
        hint: base + (ok ? 'Response' : 'Error'),
      });
      if (type === 'Any' || type === 'None') type = undefined;
    }
    responses.push(`${str(response.status)}: (${str(kind)}, ${type ?? 'None'})`);
    if (!ok) continue;
    if (kind === 'sse' || kind === 'sse-text') events ??= kind === 'sse' ? (type ?? 'Any') : 'str';
    returns.push(kind === 'empty' ? 'None' : kind === 'text' ? 'str' : kind === 'binary' ? 'bytes' : (type ?? 'Any'));
  }
  const distinct = [...new Set(returns)];
  // The spec says nothing about success, so the types say nothing either.
  const result = !distinct.length || distinct.includes('Any') ? 'Any' : distinct.join(' | ');

  const styles: Record<string, string> = {};
  for (const field of op.body?.deep ?? []) styles[field] = 'deep';
  for (const param of op.params) if (param.in === 'query' && param.style) styles[param.name] = param.style;
  const styleList = Object.keys(styles)
    .sort()
    .map((key) => `${str(key)}: ${str(styles[key]!)}`);
  const spec = [
    str(op.id),
    str(op.method.toUpperCase()),
    str(op.path),
    `{${responses.join(', ')}}`,
    op.body && `body=(${str(op.body.kind)}, ${str(op.body.contentType)})`,
    styleList.length && `styles={${styleList.join(', ')}}`,
  ].filter(Boolean);

  const doc = docstring(
    [
      op.summary,
      op.description !== op.summary && op.description,
      `\`${op.method.toUpperCase()} ${op.path}\``,
      op.deprecated && 'Deprecated.',
    ],
    '        ',
  );
  const call = (how: string) => `self.${how}(${[`_op_${name}`, ...groups].join(', ')})`;
  const define = (prefix: string, returns: string, body: string) =>
    `    ${prefix}def ${name}(${signature}) -> ${returns}:\n${doc}        return ${body}\n`;
  return {
    constant: `_op_${name} = Operation(${spec.join(', ')})\n`,
    // A stream is a generator either way: the async one is iterated with `async for`, not awaited.
    sync: events ? define('', `Iterator[${events}]`, call('_stream')) : define('', result, call('_request')),
    async: events
      ? define('', `AsyncIterator[${events}]`, call('_stream'))
      : define('async ', result, `await ${call('_request')}`),
  };
}

export interface PythonOptions {
  /**
   * How large the models can get before they are split into several files that `models.py` re-exports.
   * Pyright stops analysing a module after about 30,000 steps (an assignment, a call or an annotation
   * is one), and from then on types the models in it as unknown. Default 15,000, which leaves room
   * for the imports. Only a very large spec gets there.
   */
  partSize?: number;
}

/**
 * Emits a Python package: `models.py` (Pydantic models), `client.py` (a blocking and an asyncio
 * client with one method per operation) and `runtime.py`. The generated code needs Python 3.10,
 * pydantic 2 and httpx. It stands alone: no other plugin is needed.
 */
export function python(options: PythonOptions = {}): Plugin {
  return {
    name: 'python',
    generate({ model, template }) {
      const models = new Models(model);
      const names = new Set(METHOD_RESERVED);
      const methods = model.operations.map((op) => {
        const name = snake(op.id);
        return method(op, unique(METHOD_RESERVED.has(name) ? `${name}_` : name, names), models);
      });
      const title = `${model.title} ${model.version}`;
      const body = (kind: 'sync' | 'async') => methods.map((entry) => entry[kind]).join('\n') || '    pass\n';
      const client =
        'from __future__ import annotations\n\n' +
        'import datetime as _dt\nimport uuid as _uuid\nfrom typing import Annotated, Any, AsyncIterator, Iterator, Literal\n\n' +
        'from pydantic import Tag\n\n' +
        'from . import models\n' +
        'from .runtime import AsyncBaseClient, BaseClient, Operation, discriminator\n\n' +
        `${methods.map((entry) => entry.constant).join('')}\n\n` +
        `class Client(BaseClient):\n${docstring([`${title}, as a blocking client.`], '    ')}\n${body('sync')}\n\n` +
        `class AsyncClient(AsyncBaseClient):\n${docstring([`${title}, as an asyncio client.`], '    ')}\n${body('async')}`;
      const init =
        `${docstring([title], '')}\n` +
        'from . import models\n' +
        'from .client import AsyncClient, Client\n' +
        'from .runtime import ApiError\n\n' +
        '__all__ = ["ApiError", "AsyncClient", "Client", "models"]\n';
      return [
        { path: '__init__.py', content: init },
        { path: 'client.py', content: client },
        ...models.files(options.partSize ?? 15_000),
        { path: 'runtime.py', content: template('runtime.py') },
        // Tells type checkers that the package has types.
        { path: 'py.typed', content: '' },
      ];
    },
  };
}
