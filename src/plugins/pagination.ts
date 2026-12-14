import { resolve, type Schemas } from '../diff.ts';
import type { Operation, Property } from '../ir.ts';

export interface Pagination {
  param: string;
  type: string;
  initial: string;
  next: string;
  list?: string;
  listProp?: string;
}

const CURSOR_PARAMS = ['cursor', 'after', 'page_token', 'pageToken', 'next_token', 'nextToken'];
const NEXT_PROPS = [
  'next_cursor',
  'nextCursor',
  'next_after',
  'nextAfter',
  'next_page_token',
  'nextPageToken',
  'next_token',
  'nextToken',
  'next',
  'cursor',
];
const LIST_PROPS = ['data', 'items', 'results', 'records', 'values'];

export const access = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`);

/**
 * Recognises the common pagination conventions from the spec alone. Returns
 * undefined when unsure: a wrong guess would silently skip or repeat pages.
 */
export function pagination(op: Operation, schemas: Schemas): Pagination | undefined {
  const successes = op.responses.filter((response) => /^2/.test(response.status));
  const success = successes.length === 1 && successes[0]!.kind === 'json' ? successes[0] : undefined;
  if (!success?.schema) {
    return undefined;
  }
  const body = resolve(success.schema, schemas).node;
  const kindOf = (prop: Property | undefined) => (prop ? resolve(prop.schema, schemas).node.kind : undefined);
  const query = (name: string, kind: string) => {
    const param = op.params.find((candidate) => candidate.in === 'query' && candidate.name === name);
    return param && resolve(param.schema, schemas).node.kind === kind ? param : undefined;
  };
  const props = new Map(body.kind === 'object' ? body.properties.map((prop) => [prop.name, prop]) : []);

  let list: string | undefined;
  let listProp: Property | undefined;
  if (body.kind === 'array') {
    list = 'lastPage';
  } else {
    listProp = LIST_PROPS.map((name) => props.get(name)).find((prop) => kindOf(prop) === 'array');
    if (listProp) {
      const safe = listProp.required && !resolve(listProp.schema, schemas).nullable;
      list = safe ? `lastPage${access(listProp.name)}` : `(lastPage${access(listProp.name)} ?? [])`;
    }
  }

  const found = { ...(list ? { list } : {}), ...(listProp ? { listProp: listProp.name } : {}) };

  if (query('starting_after', 'string') && kindOf(props.get('has_more')) === 'boolean' && list && listProp) {
    const listNode = resolve(listProp.schema, schemas).node;
    const item = listNode.kind === 'array' ? resolve(listNode.items, schemas).node : undefined;
    const id = item?.kind === 'object' ? item.properties.find((prop) => prop.name === 'id') : undefined;
    if (id && kindOf(id) === 'string') {
      return {
        param: 'starting_after',
        type: 'string | undefined',
        initial: 'undefined',
        next: `lastPage.has_more ? ${list}[${list}.length - 1]?.id : undefined`,
        ...found,
      };
    }
  }

  for (const param of CURSOR_PARAMS) {
    const kind = query(param, 'string') ? 'string' : query(param, 'number') ? 'number' : undefined;
    if (!kind) {
      continue;
    }
    const next = NEXT_PROPS.map((name) => props.get(name)).find((prop) => kindOf(prop) === kind);
    if (next) {
      return {
        param,
        type: `${kind} | undefined`,
        initial: 'undefined',
        next: `lastPage${access(next.name)} ?? undefined`,
        ...found,
      };
    }
  }

  if (list && query('page', 'number')) {
    return {
      param: 'page',
      type: 'number',
      initial: '1',
      next: `${list}.length > 0 ? lastParam + 1 : undefined`,
      ...found,
    };
  }
  if (list && query('offset', 'number')) {
    return {
      param: 'offset',
      type: 'number',
      initial: '0',
      next: `${list}.length > 0 ? lastParam + ${list}.length : undefined`,
      ...found,
    };
  }
  return undefined;
}
