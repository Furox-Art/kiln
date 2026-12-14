const RESERVED_WORDS = new Set([
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'new',
  'null',
  'return',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
  'let',
  'static',
  'await',
  'async',
  'arguments',
  'eval',
  'implements',
  'interface',
  'package',
  'private',
  'protected',
  'public',
]);

export const RESERVED_TYPES = new Set([
  'Array',
  'Record',
  'Blob',
  'Promise',
  'AsyncIterable',
  'Response',
  'Extract',
  'Error',
]);

export const RUNTIME_EXPORTS = [
  'ApiError',
  'addResultListener',
  'Auth',
  'AuthScheme',
  'AuthValue',
  'Credential',
  'configure',
  'createClient',
  'bind',
  'unwrap',
  'request',
  'Ok',
  'Err',
  'Result',
  'ClientConfig',
  'RequestOptions',
  'OperationSpec',
  'RequestArgs',
  'BodyKind',
  'ResponseKind',
  'ResultEvent',
  'ParamStyle',
];

export function words(input: string): string[] {
  return input
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
}

export function pascal(input: string): string {
  const joined = words(input)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join('');
  if (!joined) {
    return '_';
  }
  return /^[0-9]/.test(joined) ? `_${joined}` : joined;
}

export function camel(input: string): string {
  const name = pascal(input);
  const lowered = name[0]!.toLowerCase() + name.slice(1);
  return RESERVED_WORDS.has(lowered) ? `${lowered}_` : lowered;
}

export function unique(name: string, used: Set<string>): string {
  let candidate = name;
  for (let i = 2; used.has(candidate); i++) {
    candidate = `${name}${i}`;
  }
  used.add(candidate);
  return candidate;
}

export function propKey(name: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);
}
