import type { SchemaNode } from '../ir.ts';
import type { Plugin } from '../plugin.ts';

type Compact = Record<string, unknown>;

/** The only formats the mock generator has realistic values for. Others are not worth the bytes. */
const MOCK_FORMATS = new Set([
  'date-time',
  'date',
  'time',
  'duration',
  'email',
  'uuid',
  'uri',
  'url',
  'hostname',
  'ipv4',
  'ipv6',
  'byte',
]);

/**
 * Shrinks a schema, as a response sees it, to the few facts the runtime checker needs.
 * Mirrors `DriftNode` in the template.
 * With `forMocks`, formats and examples are kept too: only the mock generator reads them.
 */
export function compact(node: SchemaNode, forMocks = false): Compact {
  const nullable = node.nullable ? { n: 1 } : {};
  const example = forMocks && 'example' in node && node.example !== undefined ? { e: node.example } : {};
  const inner = (child: SchemaNode) => compact(child, forMocks);
  switch (node.kind) {
    case 'unknown':
    case 'never':
    case 'binary':
      return { t: 'any' };
    case 'null':
      return { t: 'null' };
    case 'boolean':
      return { t: 'boolean', ...example, ...nullable };
    case 'string':
      return {
        t: 'string',
        ...(forMocks && node.format && MOCK_FORMATS.has(node.format) ? { f: node.format } : {}),
        ...example,
        ...nullable,
      };
    case 'number':
      return { t: 'number', ...(node.integer ? { int: 1 } : {}), ...example, ...nullable };
    case 'literal':
      return { t: 'enum', v: [node.value], ...nullable };
    case 'enum':
      return { t: 'enum', v: node.values, ...nullable };
    case 'array':
      return { t: 'array', items: inner(node.items), ...nullable };
    case 'object': {
      // The manifest only ever describes responses, which never carry write-only properties.
      const visible = node.properties.filter((prop) => !prop.writeOnly);
      return {
        t: 'object',
        props: Object.fromEntries(visible.map((prop) => [prop.name, inner(prop.schema)])),
        req: visible.filter((prop) => prop.required).map((prop) => prop.name),
        extra: node.additional !== null,
        ...nullable,
      };
    }
    case 'union':
      return {
        t: 'union',
        of: node.variants.map((variant) => {
          const tags =
            variant.kind === 'ref' && !variant.nullable ? node.discriminator?.mapping[variant.name] : undefined;
          if (!tags?.length) return inner(variant);
          // The discriminator tag is part of the contract even when the variant's own schema does not declare it.
          const property = node.discriminator!.property;
          const tag = { t: 'object', props: { [property]: { t: 'enum', v: tags } }, req: [property], extra: false };
          return { t: 'all', of: [inner(variant), tag] };
        }),
        ...nullable,
      };
    case 'intersection':
      return { t: 'all', of: node.parts.map(inner), ...nullable };
    case 'ref':
      return { t: 'ref', name: node.name, ...nullable };
  }
}

/**
 * Emits `drift.ts` and `drift-runtime.ts`. Call `enableDriftDetection()` in
 * development and every JSON response is checked against the spec.
 * Needs the `client` plugin.
 */
export function drift(): Plugin {
  return {
    name: 'drift',
    needs: ['client'],
    generate({ model, plugins, importPath, template }) {
      const forMocks = plugins.includes('mocks');
      const manifest = {
        schemas: Object.fromEntries(model.schemas.map(({ name, schema }) => [name, compact(schema, forMocks)])),
        operations: Object.fromEntries(
          model.operations.map((op) => [
            op.id,
            Object.fromEntries(
              op.responses.map((response) => [
                response.status,
                // Event streams are kept too: the mock plugin builds its example events from them.
                (response.kind === 'json' || response.kind === 'sse') && response.schema
                  ? compact(response.schema, forMocks)
                  : null,
              ]),
            ),
          ]),
        ),
      };
      // JSON.parse of one string is far cheaper for both tsc and the JS engine than a huge object literal.
      const runtime = importPath('drift-runtime');
      const content =
        `import {\n  recordDrift as record,\n  watchDrift,\n  type DriftRecording,\n  type DriftReport,\n  type Manifest,\n} from '${runtime}';\n\n` +
        `export { DriftError } from '${runtime}';\n` +
        `export type { DriftCoverage, DriftIssue, DriftRecording, DriftReport } from '${runtime}';\n\n` +
        `export const manifest: Manifest = JSON.parse(\n  ${JSON.stringify(JSON.stringify(manifest))},\n);\n\n` +
        `/**\n * Development only. Reports every response, from every client, that does not match the spec.\n` +
        ` * Works alongside \`onResult\`. Calling it again replaces the earlier watcher.\n` +
        ` * Returns a function that turns it off again.\n */\n` +
        `export function enableDriftDetection(onDrift?: (report: DriftReport) => void): () => void {\n` +
        `  return watchDrift(manifest, onDrift);\n}\n\n` +
        `/**\n * For tests and CI: records every response until stopped. \`assertNoDrift()\` fails if any\n` +
        ` * drifted from the spec; \`coverage()\` lists the operations that were never called.\n */\n` +
        `export function recordDrift(): DriftRecording {\n  return record(manifest);\n}\n`;
      return [
        { path: 'drift-runtime.ts', content: template('drift-runtime.ts') },
        { path: 'drift.ts', content },
      ];
    },
  };
}
