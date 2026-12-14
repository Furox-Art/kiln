export type Literal = string | number | boolean | null;

export interface Meta {
  description?: string;
  deprecated?: boolean;
  nullable?: boolean;
}

export interface Property {
  name: string;
  required: boolean;
  readOnly?: boolean;
  writeOnly?: boolean;
  schema: SchemaNode;
}

export interface Discriminator {
  property: string;
  mapping: Record<string, string[]>;
}

export type SchemaNode = Meta &
  (
    | { kind: 'unknown' | 'never' | 'null' | 'binary' }
    | { kind: 'boolean'; example?: boolean }
    | { kind: 'string'; format?: string; example?: string }
    | { kind: 'number'; integer: boolean; format?: string; example?: number }
    | { kind: 'literal'; value: Literal }
    | { kind: 'enum'; values: Literal[] }
    | { kind: 'array'; items: SchemaNode }
    | { kind: 'object'; properties: Property[]; additional: SchemaNode | null }
    | { kind: 'union'; variants: SchemaNode[]; discriminator?: Discriminator }
    | { kind: 'intersection'; parts: SchemaNode[] }
    | { kind: 'ref'; name: string }
  );

export type ObjectNode = Extract<SchemaNode, { kind: 'object' }>;

/**
 * deep: `a[b]=1`, `a[0]=1`. csv: `a=1,2`, or `a=b,1,c,2` for an object. pipe: `a=1|2`. space: `a=1 2`.
 * json: `a={"b":1}`, for a parameter given as JSON `content`.
 */
export type ParamStyle = 'deep' | 'csv' | 'pipe' | 'space' | 'json';

export type ParamLocation = 'path' | 'query' | 'header' | 'cookie';

export interface Param {
  name: string;
  in: ParamLocation;
  required: boolean;
  description?: string;
  style?: ParamStyle;
  schema: SchemaNode;
}

export type BodyKind = 'json' | 'multipart' | 'form' | 'text' | 'binary';
export type ResponseKind = 'json' | 'text' | 'binary' | 'sse' | 'empty';

export interface Body {
  required: boolean;
  contentType: string;
  kind: BodyKind;
  deep?: string[];
  schema: SchemaNode;
}

export interface ApiResponse {
  status: string;
  description?: string;
  contentType?: string;
  kind: ResponseKind;
  schema?: SchemaNode;
}

export interface Operation {
  id: string;
  method: string;
  path: string;
  summary?: string;
  description?: string;
  deprecated?: boolean;
  tags: string[];
  params: Param[];
  body?: Body;
  responses: ApiResponse[];
  /**
   * How a request may prove who it is: any one of these sets of scheme names, each set sent together.
   * An empty set means the request may go without. Absent means the operation asks for nothing.
   */
  security?: string[][];
}

/**
 * One way of proving who a request is from, reduced to how its credential is sent.
 * `bearer` covers HTTP bearer, OAuth 2 and OpenID Connect: each sends `Authorization: Bearer <token>`.
 */
export type SecurityScheme = { name: string; description?: string } & (
  | { kind: 'bearer' | 'basic' }
  | { kind: 'apiKey'; in: 'header' | 'query' | 'cookie'; param: string }
);

export interface NamedSchema {
  name: string;
  schema: SchemaNode;
}

export interface ApiModel {
  title: string;
  version: string;
  schemas: NamedSchema[];
  operations: Operation[];
  security?: SecurityScheme[];
  warnings: string[];
}
