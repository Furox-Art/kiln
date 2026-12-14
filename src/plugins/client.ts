import type { Body, Operation, ParamLocation, SchemaNode, SecurityScheme } from '../ir.ts';
import { propKey } from '../naming.ts';
import type { Plugin } from '../plugin.ts';
import { jsdoc, type PrintOptions, printType } from '../print.ts';
import { writableNames } from '../variants.ts';
import { inputParams, type OperationNames, operationNames } from './shared.ts';

const GROUPS: Array<[key: string, location: ParamLocation]> = [
  ['path', 'path'],
  ['query', 'query'],
  ['headers', 'header'],
];

/**
 * The content type to send a body with, when the runtime cannot work it out alone.
 * Plain JSON is the runtime's default; form bodies get theirs from `fetch`, and a multipart
 * type must come from `fetch` too, because only it knows the boundary. A wildcard such as
 * `image/*` names no type, so the body's own (a Blob's `type`) is left to apply.
 */
function bodyContentType(body: Body): string | undefined {
  if (body.kind === 'form' || body.kind === 'multipart' || body.contentType.includes('*')) return undefined;
  if (body.kind === 'json' && /^application\/json$/i.test(body.contentType)) return undefined;
  return body.contentType;
}

function operation(
  op: Operation,
  options: PrintOptions,
  input: PrintOptions,
  names: OperationNames,
  schemes: Map<string, string>,
): string {
  const { args: argsName, result: resultName } = names;

  const fields: string[] = [];
  let anyRequired = false;
  for (const [key, location] of GROUPS) {
    const params = inputParams(op, location);
    if (!params.length) continue;
    const required = params.some((param) => param.required);
    anyRequired ||= required;
    const shape: SchemaNode = {
      kind: 'object',
      additional: null,
      properties: params.map((param) => ({
        name: param.name,
        required: param.required,
        schema:
          param.description && !param.schema.description
            ? { ...param.schema, description: param.description }
            : param.schema,
      })),
    };
    fields.push(`  ${key}${required ? '' : '?'}: ${printType(shape, '  ', input)};`);
  }
  if (op.body) {
    anyRequired ||= op.body.required;
    fields.push(`  body${op.body.required ? '' : '?'}: ${printType(op.body.schema, '  ', input)};`);
  }

  const variants: string[] = [];
  const kinds: string[] = [];
  let hasOk = false;
  let hasErr = false;
  for (const response of op.responses) {
    const code = /^\d{3}$/.test(response.status) ? Number(response.status) : undefined;
    const ok = code !== undefined ? code >= 200 && code < 300 : response.status === '2XX';
    const kind = response.kind === 'sse' && response.schema?.kind === 'string' ? 'sse-text' : response.kind;
    const schema = response.schema ? printType(response.schema, '    ', options) : 'unknown';
    const data =
      kind === 'empty'
        ? 'undefined'
        : kind === 'text'
          ? 'string'
          : kind === 'binary'
            ? 'Blob'
            : kind === 'sse-text'
              ? 'AsyncIterable<string>'
              : kind === 'sse'
                ? `AsyncIterable<${schema}>`
                : schema;
    variants.push(`$rt.${ok ? 'Ok' : 'Err'}<${code ?? 'number'}, ${data}>`);
    kinds.push(`${code ?? JSON.stringify(response.status)}: '${kind}'`);
    if (ok) hasOk = true;
    else hasErr = true;
  }
  // The spec says nothing about these, so the types say nothing either.
  if (!hasOk) variants.unshift('$rt.Ok<number, unknown>');
  if (!hasErr) variants.push('$rt.Err<number, unknown>');

  const styles: Record<string, string> = {};
  for (const name of op.body?.deep ?? []) styles[name] = 'deep';
  for (const param of op.params) if (param.in === 'query' && param.style) styles[param.name] = param.style;
  const styleList = Object.keys(styles)
    .sort()
    .map((name) => `${JSON.stringify(name)}: '${styles[name]}'`);
  const contentType = op.body && bodyContentType(op.body);
  const hasArgs = fields.length > 0;
  const signature = hasArgs
    ? `args: ${argsName}${anyRequired ? '' : ' = {}'}, init?: $rt.RequestOptions`
    : 'init?: $rt.RequestOptions';
  const spec = [
    `id: '${op.id}'`,
    `method: '${op.method.toUpperCase()}'`,
    `path: ${JSON.stringify(op.path)}`,
    op.body && `body: '${op.body.kind}'`,
    contentType && `contentType: ${JSON.stringify(contentType)}`,
    styleList.length && `styles: { ${styleList.join(', ')} }`,
    op.security &&
      `auth: [${op.security.map((names) => `[${names.map((name) => schemes.get(name)).join(', ')}]`).join(', ')}]`,
    `responses: { ${kinds.join(', ')} }`,
  ]
    .filter(Boolean)
    .join(', ');
  const doc = jsdoc([
    op.summary,
    op.description !== op.summary && op.description,
    `\`${op.method.toUpperCase()} ${op.path}\``,
    op.deprecated && '@deprecated',
  ]);

  return [
    hasArgs && `export type ${argsName} = {\n${fields.join('\n')}\n};`,
    `export type ${resultName} =\n  | ${variants.join('\n  | ')};`,
    `${doc}export function ${op.id}(${signature}): Promise<${resultName}> {\n` +
      `  return $rt.request({ ${spec} }, ${hasArgs ? 'args' : 'undefined'}, init);\n}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** How each kind of scheme is sent, and what its credential is, for the generated `Auth` type. */
function scheme(entry: SecurityScheme): { spec: string; type: string; doc: string } {
  const key = `key: ${JSON.stringify(entry.name)}`;
  if (entry.kind === 'apiKey') {
    return {
      spec: `{ ${key}, in: '${entry.in}', name: ${JSON.stringify(entry.param)} }`,
      type: '$rt.AuthValue<string>',
      doc: `A key, sent as the \`${entry.param}\` ${entry.in === 'query' ? 'query parameter' : entry.in}.`,
    };
  }
  if (entry.kind === 'basic') {
    return {
      spec: `{ ${key}, in: 'header', name: 'authorization', basic: true }`,
      type: '$rt.AuthValue<{ username: string; password: string }>',
      doc: 'A name and password, sent as HTTP basic.',
    };
  }
  return {
    spec: `{ ${key}, in: 'header', name: 'authorization', prefix: 'Bearer' }`,
    type: '$rt.AuthValue<string>',
    doc: 'A token, sent as `Authorization: Bearer <token>`.',
  };
}

/**
 * Emits `client.ts` (one standalone, tree-shakeable function per operation),
 * `runtime.ts` (the fetch wrapper) and `index.ts`. Needs the `types` plugin.
 */
export function client(): Plugin {
  return {
    name: 'client',
    needs: ['types'],
    generate({ model, importPath, template }) {
      const writable = writableNames(model);
      const options: PrintOptions = { ref: (name) => `$types.${name}` };
      const input: PrintOptions = { mode: 'write', ref: (name) => `$types.${writable.get(name) ?? name}` };
      const names = operationNames(model);
      // Only the schemes an operation asks for are written out, each once, for every operation to point at.
      const asked = new Set(model.operations.flatMap((op) => op.security ?? []).flat());
      const security = (model.security ?? []).filter((entry) => asked.has(entry.name));
      const schemes = new Map(security.map((entry, i) => [entry.name, `$auth${i}`]));
      const auth = security.length
        ? [
            security
              .map((entry) => `const ${schemes.get(entry.name)}: $rt.AuthScheme = ${scheme(entry).spec};`)
              .join('\n'),
            `/** The credentials this API takes, by the name of each security scheme in its spec. Give the ones you have. */\n` +
              `export type Auth = {\n${security
                .map(
                  (entry) =>
                    `${jsdoc([entry.description, scheme(entry).doc])
                      .replace(/^/gm, '  ')
                      .trimEnd()}\n  ${propKey(entry.name)}?: ${scheme(entry).type};`,
                )
                .join('\n')}\n};`,
          ]
        : [];
      const operations = model.operations.map((op) => operation(op, options, input, names.get(op.id)!, schemes));
      const ids = model.operations.map((op) => op.id);
      const lines: string[] = [];
      for (const id of ids) {
        if (lines.length && lines[lines.length - 1]!.length + id.length < 110) lines[lines.length - 1] += ` ${id},`;
        else lines.push(`    ${id},`);
      }
      const factory =
        `/**\n * A client with its own configuration, apart from \`configure\` and from every other client:\n` +
        ` * \`const api = createClient({ baseUrl, headers })\`, then \`api.someOperation(args)\`.\n` +
        ` * Its methods are the functions above. For tree-shaking, import those and use \`configure\`.\n */\n` +
        `export function createClient(config: ${security.length ? `Omit<Partial<$rt.ClientConfig>, 'auth'> & { auth?: Auth }` : 'Partial<$rt.ClientConfig>'}) {\n` +
        `  return $rt.bind(config, {\n${lines.join('\n')}\n  });\n}`;
      const blocks = [...auth, ...operations, factory];
      // Only imported when a type is used: a strict project reports an unused import as an error.
      const head =
        `import * as $rt from '${importPath('runtime')}';\n` +
        (blocks.some((block) => block.includes('$types.'))
          ? `import type * as $types from '${importPath('types')}';\n`
          : '');
      const index =
        `export * from '${importPath('client')}';\n` +
        `export * from '${importPath('runtime')}';\n` +
        `export type * as Schemas from '${importPath('types')}';\n`;
      return [
        { path: 'runtime.ts', content: template('runtime.ts') },
        { path: 'client.ts', content: `${[head.trimEnd(), ...blocks].join('\n\n')}\n` },
        { path: 'index.ts', content: index },
      ];
    },
  };
}
