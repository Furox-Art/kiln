export type Ok<S extends number, D> = { ok: true; status: S; data: D; response: Response };
export type Err<S extends number, E> = { ok: false; status: S; error: E; response: Response };
export type Result = Ok<number, unknown> | Err<number, unknown>;

/**
 * deep: `a[b]=1`, `a[0]=1`. csv: `a=1,2`, or `a=b,1,c,2` for an object. pipe: `a=1|2`. space: `a=1 2`.
 * json: `a={"b":1}`.
 */
export type ParamStyle = 'deep' | 'csv' | 'pipe' | 'space' | 'json';
export type BodyKind = 'json' | 'multipart' | 'form' | 'text' | 'binary';
export type ResponseKind = 'json' | 'text' | 'binary' | 'sse' | 'sse-text' | 'empty';

/**
 * What a security scheme takes: a token or key, or a name and password for HTTP basic.
 */
export type Credential = string | { username: string; password: string };
/**
 * A credential, or a function that is asked for it before every request that needs it.
 */
export type AuthValue<T extends Credential = Credential> = T | (() => T | undefined | Promise<T | undefined>);

/**
 * How one security scheme's credential is sent.
 */
export interface AuthScheme {
  /**
   * The scheme's name in the spec, and so the key of its credential in `auth`.
   */
  key: string;
  in: 'header' | 'query' | 'cookie';
  name: string;
  /**
   * Written before the credential, as in `Bearer <token>`.
   */
  prefix?: string;
  /**
   * HTTP basic: the credential is a name and password, sent base64-encoded.
   */
  basic?: true;
}

export interface OperationSpec {
  id: string;
  method: string;
  path: string;
  body?: BodyKind;
  /**
   * The body's content type, when the spec declares one other than what `body` implies (plain JSON, or what `fetch` picks).
   */
  contentType?: string;
  /**
   * Any one of these sets of schemes proves who the request is from. The first with every credential is sent.
   */
  auth?: AuthScheme[][];
  /**
   * Query parameters and form fields that are not written the default way (`key=a&key=b`).
   */
  styles?: Record<string, ParamStyle>;
  responses: Record<string, ResponseKind>;
}

export interface RequestArgs {
  path?: Record<string, unknown>;
  query?: Record<string, unknown>;
  headers?: Record<string, unknown>;
  body?: unknown;
}

export interface ResultEvent {
  op: OperationSpec;
  status: number;
  kind: ResponseKind;
  body: unknown;
}

export interface ClientConfig {
  baseUrl: string;
  fetch?: typeof fetch | undefined;
  /**
   * Static headers, or a function called before every request (for auth tokens).
   */
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>) | undefined;
  /**
   * Credentials by security scheme name. Each operation sends the ones its spec asks for.
   */
  auth?: Record<string, AuthValue | undefined> | undefined;
  /**
   * Called after every response is read. Setting it again replaces it; for more than one, use `addResultListener`.
   */
  onResult?: ((event: ResultEvent) => void) | undefined;
}

export interface RequestOptions {
  signal?: AbortSignal | undefined;
  headers?: Record<string, string> | undefined;
  baseUrl?: string | undefined;
  fetch?: typeof fetch | undefined;
  /**
   * Use this configuration for the call, not the one set with `configure`. `createClient` sets it for you.
   */
  client?: Partial<ClientConfig> | undefined;
}

const config: ClientConfig = { baseUrl: '' };

export function configure(next: Partial<ClientConfig>): void {
  Object.assign(config, next);
}

const listeners = new Set<(event: ResultEvent) => void>();

/**
 * Calls `listener` after every response from every client, as well as any `onResult`.
 * Returns a function that removes it. Drift detection listens this way.
 */
export function addResultListener(listener: (event: ResultEvent) => void): () => void {
  const entry = (event: ResultEvent) => listener(event);
  listeners.add(entry);
  return () => {
    listeners.delete(entry);
  };
}

let bound: Partial<ClientConfig> | undefined;

/**
 * Gives every operation in `ops` the configuration `client`, apart from `configure` and from other clients.
 * `createClient` is this, called with every operation.
 */
export function bind<T extends Record<string, (...args: any[]) => unknown>>(client: Partial<ClientConfig>, ops: T): T {
  const out: Record<string, unknown> = {};
  for (const [name, op] of Object.entries(ops)) {
    out[name] = (...args: unknown[]) => {
      bound = client;
      try {
        return op(...args);
      } finally {
        bound = undefined;
      }
    };
  }
  return out as T;
}

export class ApiError<S extends number = number, E = unknown> extends Error {
  readonly status: S;
  readonly error: E;
  readonly response: Response;

  constructor(result: Err<S, E>) {
    super(`Request failed with status ${result.status}`);
    this.name = 'ApiError';
    this.status = result.status;
    this.error = result.error;
    this.response = result.response;
  }
}

/**
 * Turns a result into its success data.
 *
 * @param promise - The result of calling an operation.
 * @returns The success response's data.
 * @throws `ApiError` for any error response.
 */
export async function unwrap<R extends Result>(promise: Promise<R>): Promise<Extract<R, { ok: true }>['data']> {
  const result: Result = await promise;
  if (result.ok) {
    return result.data as never;
  }
  throw new ApiError(result as Err<number, unknown>);
}

const SEPARATORS: Record<string, string> = { csv: ',', pipe: '|', space: ' ' };

const text = (value: unknown): string =>
  Array.isArray(value)
    ? value.map(text).join(',')
    : value !== null && typeof value === 'object'
      ? JSON.stringify(value)
      : String(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  !(value instanceof Date) &&
  !(value instanceof Blob);

const flat = (value: Record<string, unknown>): string =>
  Object.entries(value)
    .filter(([, item]) => item !== undefined && item !== null)
    .flatMap(([name, item]) => [name, text(item)])
    .join(',');

/**
 * Flattens query parameters or form fields. Arrays repeat the key (`a=1&a=2`) unless the spec asks for
 * another style. With `spread`, as for query parameters, an object's properties become parameters of their
 * own (`b=1&c=2`). Objects inside them, and in form fields, use brackets (`a[b]=1`).
 */
function pairs(input: unknown, styles: Record<string, ParamStyle> = {}, spread = false): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const walk = (key: string, value: unknown, indexed: boolean): void => {
    if (value === undefined || value === null) {
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, i) => {
        walk(indexed ? `${key}[${i}]` : key, item, indexed);
      });
    } else if (value instanceof Date) {
      out.push([key, value.toISOString()]);
    } else if (typeof value === 'object') {
      for (const [name, item] of Object.entries(value)) {
        walk(`${key}[${name}]`, item, true);
      }
    } else {
      out.push([key, String(value)]);
    }
  };
  for (const [key, value] of Object.entries((input ?? {}) as Record<string, unknown>)) {
    const style = styles[key];
    const separator = SEPARATORS[style ?? ''];
    if (value === undefined || value === null) {
      continue;
    }
    if (style === 'json') {
      out.push([key, JSON.stringify(value)]);
    } else if (separator && Array.isArray(value)) {
      out.push([key, value.map(String).join(separator)]);
    } else if (style === 'csv' && isRecord(value)) {
      out.push([key, flat(value)]);
    } else if (spread && !style && isRecord(value)) {
      for (const [name, item] of Object.entries(value)) {
        walk(name, item, false);
      }
    } else {
      walk(key, value, style === 'deep');
    }
  }
  return out;
}

function formData(input: unknown): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries((input ?? {}) as Record<string, unknown>)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item === undefined || item === null) {
        continue;
      }
      if (item instanceof Blob) {
        form.append(key, item);
      } else {
        form.append(key, text(item));
      }
    }
  }
  return form;
}

function sniff(response: Response): ResponseKind {
  const type = response.headers.get('content-type') ?? '';
  if (!type) {
    return 'empty';
  }
  if (/[/+]json/i.test(type)) {
    return 'json';
  }
  if (/^text\/event-stream/i.test(type)) {
    return 'sse';
  }
  if (/^text\//i.test(type)) {
    return 'text';
  }
  return 'binary';
}

function eventData(block: string, json: boolean): { value: unknown } | undefined {
  const data = block
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).replace(/^ /, ''))
    .join('\n');
  if (!data) {
    return undefined;
  }
  if (!json) {
    return { value: data };
  }
  try {
    return { value: JSON.parse(data) };
  } catch {
    return { value: data };
  }
}

async function* events(response: Response, json: boolean): AsyncGenerator<unknown> {
  if (!response.body) {
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      for (;;) {
        const boundary = /\r?\n\r?\n/.exec(buffer);
        if (!boundary) {
          break;
        }
        const event = eventData(buffer.slice(0, boundary.index), json);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        if (event) {
          yield event.value;
        }
      }
      if (done) {
        break;
      }
    }
    finished = true;
    const last = eventData(buffer, json);
    if (last) {
      yield last.value;
    }
  } finally {
    if (finished) {
      reader.releaseLock();
    } else {
      await reader.cancel().catch(() => {});
    }
  }
}

async function read(response: Response, kind: ResponseKind): Promise<unknown> {
  if (kind === 'sse' || kind === 'sse-text') {
    return events(response, kind === 'sse');
  }
  if (kind === 'empty' || response.status === 204 || response.status === 205) {
    return undefined;
  }
  if (kind === 'binary') {
    return response.blob();
  }
  const raw = await response.text();
  if (kind === 'text') {
    return raw;
  }
  if (!raw) {
    return undefined;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function basic(value: Credential): string {
  const text = typeof value === 'string' ? value : `${value.username}:${value.password}`;
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}

/**
 * Sends the credentials of the first set of schemes that `auth` has all of.
 * With none complete, nothing is sent and the API answers for itself.
 */
async function authorize(
  op: OperationSpec,
  auth: ClientConfig['auth'],
  headers: Headers,
  query: URLSearchParams,
): Promise<void> {
  for (const schemes of op.auth ?? []) {
    const values = await Promise.all(
      schemes.map((scheme) => {
        const value = auth?.[scheme.key];
        return typeof value === 'function' ? value() : value;
      }),
    );
    if (values.some((value) => value === undefined || value === null)) {
      continue;
    }
    schemes.forEach((scheme, i) => {
      const value = values[i]!;
      const sent = scheme.basic
        ? `Basic ${basic(value)}`
        : `${scheme.prefix ? `${scheme.prefix} ` : ''}${typeof value === 'string' ? value : ''}`;
      if (scheme.in === 'query') {
        query.set(scheme.name, sent);
      } else if (scheme.in === 'header') {
        headers.set(scheme.name, sent);
      } else {
        headers.set('cookie', [headers.get('cookie'), `${scheme.name}=${sent}`].filter(Boolean).join('; '));
      }
    });
    return;
  }
}

export async function request(op: OperationSpec, args: RequestArgs = {}, init: RequestOptions = {}): Promise<any> {
  const path = op.path.replace(/\{([^}]+)\}/g, (_, name: string) => encodeURIComponent(text(args.path?.[name])));
  const query = new URLSearchParams(pairs(args.query, op.styles, true));
  const own = init.client ?? bound ?? config;
  const base = (init.baseUrl ?? own.baseUrl ?? '').replace(/\/$/, '');

  const headers = new Headers(typeof own.headers === 'function' ? await own.headers() : own.headers);
  if (op.auth) {
    await authorize(op, own.auth, headers, query);
  }
  const search = query.toString();
  const url = base + (path === '/' && base ? '' : path) + (search ? `?${search}` : '');
  for (const [key, value] of Object.entries(args.headers ?? {})) {
    if (value !== undefined && value !== null) {
      headers.set(key, isRecord(value) ? flat(value) : text(value));
    }
  }
  for (const [key, value] of Object.entries(init.headers ?? {})) {
    headers.set(key, value);
  }

  let body: RequestInit['body'];
  if (args.body !== undefined) {
    if (!headers.has('content-type')) {
      const type = op.contentType ?? (op.body === 'json' ? 'application/json' : undefined);
      if (type) {
        headers.set('content-type', type);
      }
    }
    if (op.body === 'json') {
      body = JSON.stringify(args.body);
    } else if (op.body === 'multipart') {
      body = formData(args.body);
    } else if (op.body === 'form') {
      body = new URLSearchParams(pairs(args.body, op.styles));
    } else {
      body = args.body as RequestInit['body'];
    }
  }

  const send = init.fetch ?? own.fetch ?? fetch;
  const response = await send(url, {
    method: op.method,
    headers,
    ...(body === undefined ? {} : { body }),
    ...(init.signal ? { signal: init.signal } : {}),
  });

  const status = String(response.status);
  const kind = op.responses[status] ?? op.responses[`${status[0]}XX`] ?? op.responses['default'] ?? sniff(response);
  const payload = await read(response, kind);
  const event: ResultEvent = { op, status: response.status, kind, body: payload };
  (own.onResult ?? config.onResult)?.(event);
  for (const listener of listeners) {
    listener(event);
  }

  return response.ok
    ? { ok: true, status: response.status, data: payload, response }
    : { ok: false, status: response.status, error: payload, response };
}
