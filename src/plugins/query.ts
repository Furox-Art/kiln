import type { Schemas } from '../diff.ts';
import type { Operation } from '../ir.ts';
import { propKey, unique } from '../naming.ts';
import type { Plugin } from '../plugin.ts';
import { jsdoc } from '../print.ts';
import { pagination } from './pagination.ts';
import { type OperationNames, operationNames } from './shared.ts';

function block(op: Operation, names: OperationNames, schemas: Schemas, taken: Set<string>): string {
  const route = `\`${op.method.toUpperCase()} ${op.path}\``;
  const params = names.hasArgs ? `args: $api.${names.args}${names.required ? '' : ' = {}'}` : '';
  const call = (args: string, init: string) =>
    `unwrap($api.${op.id}(${[names.hasArgs && args, init].filter(Boolean).join(', ')}))`;

  if (op.method !== 'get' && op.method !== 'head') {
    const name = unique(`${op.id}Mutation`, taken);
    const fn = names.hasArgs ? `(args: $api.${names.args}) => ${call('args', '')}` : `() => ${call('', '')}`;
    return (
      `${jsdoc([op.summary, `Mutation options for ${route}.`, op.deprecated && '@deprecated'])}` +
      `export const ${name} = () => ({\n  mutationKey: ['${op.id}'] as const,\n  mutationFn: ${fn},\n});`
    );
  }

  const keyName = unique(`${op.id}QueryKey`, taken);
  const queryName = unique(`${op.id}Query`, taken);
  const key = names.hasArgs ? `['${op.id}', args] as const` : `['${op.id}'] as const`;
  const out = [
    `export const ${keyName} = (${params}) => ${key};`,
    `${jsdoc([op.summary, `Query options for ${route}.`, op.deprecated && '@deprecated'])}` +
      `export const ${queryName} = (${params}) => ({\n` +
      `  queryKey: ${keyName}(${names.hasArgs ? 'args' : ''}),\n` +
      `  queryFn: ({ signal }: $Context) => ${call('args', '{ signal }')},\n});`,
  ];

  const pages = pagination(op, schemas);
  if (pages && names.hasArgs) {
    const name = unique(`${op.id}InfiniteQuery`, taken);
    // A page parameter that may be undefined is left out, which exactOptionalPropertyTypes requires.
    const own = `{ ${propKey(pages.param)}: pageParam }`;
    const paged = `{ ...args, query: { ...args.query, ${pages.type.includes('undefined') ? `...(pageParam === undefined ? {} : ${own})` : own.slice(2, -2)} } }`;
    const usesParam = pages.next.includes('lastParam');
    out.push(
      `${jsdoc([op.summary, `Infinite query options for ${route}, paged by \`${pages.param}\`.`, op.deprecated && '@deprecated'])}` +
        `export const ${name} = (${params}) => ({\n` +
        `  queryKey: ['${op.id}', 'infinite', args] as const,\n` +
        `  initialPageParam: ${pages.initial} as ${pages.type},\n` +
        `  queryFn: ({ pageParam, signal }: $Context & { pageParam: ${pages.type} }) =>\n` +
        `    ${call(paged, '{ signal }')},\n` +
        `  getNextPageParam: (lastPage: $Data<$api.${names.result}>${usesParam ? `, _pages: unknown, lastParam: ${pages.type}` : ''}) =>\n` +
        `    ${pages.next},\n});`,
    );
  }
  return out.join('\n\n');
}

/**
 * Emits `queries.ts`: query, infinite-query and mutation options for TanStack Query v5.
 * They are plain objects with no imports from TanStack, so the same file works with the
 * React, Vue, Svelte and Solid adapters: `useQuery(getPetQuery({ path: { petId: 1 } }))`.
 * Needs the `client` plugin.
 */
export function query(): Plugin {
  return {
    name: 'query',
    needs: ['client'],
    generate({ model, importPath }) {
      const names = operationNames(model);
      const schemas: Schemas = new Map(model.schemas.map((entry) => [entry.name, entry.schema]));
      const taken = new Set<string>();
      const head =
        `import * as $api from '${importPath('client')}';\n` +
        `import { unwrap } from '${importPath('runtime')}';\n\n` +
        `type $Context = { signal?: AbortSignal | undefined };`;
      const blocks = model.operations.map((op) => block(op, names.get(op.id)!, schemas, taken));
      // Only declared when an infinite query uses it: a strict project reports an unused type as an error.
      const data = blocks.some((text) => text.includes('$Data<'))
        ? [`type $Data<R> = R extends { ok: true; data: infer D } ? D : never;`]
        : [];
      return [{ path: 'queries.ts', content: `${[head, ...data, ...blocks].join('\n\n')}\n` }];
    },
  };
}
