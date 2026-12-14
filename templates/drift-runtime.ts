import { addResultListener } from './runtime.ts';

export type DriftNode = { n?: 1 } & (
  | { t: 'any' | 'null' }
  | { t: 'boolean'; e?: boolean }
  | { t: 'string'; f?: string; e?: string }
  | { t: 'number'; int?: 1; e?: number }
  | { t: 'enum'; v: Array<string | number | boolean | null> }
  | { t: 'array'; items: DriftNode }
  | { t: 'object'; props: Record<string, DriftNode>; req: string[]; extra: boolean }
  | { t: 'union' | 'all'; of: DriftNode[] }
  | { t: 'ref'; name: string }
);

export interface Manifest {
  schemas: Record<string, DriftNode>;
  /**
   * Operation id, then status (`"200"`, `"4XX"`, `"default"`), to the shape of the JSON body or of each stream event. Null means neither.
   */
  operations: Record<string, Record<string, DriftNode | null>>;
}

export interface DriftIssue {
  /**
   * Where in the response body, for example `$.owner.name` or `$[3].id`.
   */
  path: string;
  kind: 'type' | 'missing' | 'enum' | 'null' | 'union' | 'undocumented' | 'status';
  message: string;
}

export interface DriftReport {
  operation: string;
  status: number;
  issues: DriftIssue[];
}

type Concrete = Exclude<DriftNode, { t: 'ref' }>;

const MAX_ITEMS = 100;

const typeName = (value: unknown): string => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);

function resolve(
  node: DriftNode,
  schemas: Record<string, DriftNode>,
): { node: Concrete; nullable: boolean } | undefined {
  let nullable = false;
  let current = node;
  for (let hops = 0; hops < 50; hops++) {
    if (current.n) {
      nullable = true;
    }
    if (current.t !== 'ref') {
      return { node: current, nullable };
    }
    const target = schemas[current.name];
    if (!target) {
      return undefined;
    }
    current = target;
  }
  return undefined;
}

/**
 * Finds every place where `value` does not match `node`.
 *
 * @param value - The value to check.
 * @param node - The shape it should have.
 * @param schemas - Named shapes, by name, for `node` to refer to.
 * @param path - Where `value` is in the response body.
 * @param out - The list to add issues to.
 * @returns The issues. An empty list means it matches.
 */
export function check(
  value: unknown,
  node: DriftNode,
  schemas: Record<string, DriftNode>,
  path = '$',
  out: DriftIssue[] = [],
): DriftIssue[] {
  const resolved = resolve(node, schemas);
  if (!resolved || resolved.node.t === 'any') {
    return out;
  }
  const spec = resolved.node;
  const wrongType = (expected: string) =>
    out.push({ path, kind: 'type', message: `expected ${expected}, got ${typeName(value)}` });

  if (value === null) {
    if (!resolved.nullable && spec.t !== 'null') {
      out.push({ path, kind: 'null', message: `got null, but the spec does not allow null here` });
    }
    return out;
  }

  switch (spec.t) {
    case 'null':
      wrongType('null');
      break;
    case 'boolean':
    case 'string':
      if (typeof value !== spec.t) {
        wrongType(spec.t);
      }
      break;
    case 'number':
      if (typeof value !== 'number') {
        wrongType('number');
      } else if (spec.int && !Number.isInteger(value)) {
        out.push({ path, kind: 'type', message: `expected integer, got ${value}` });
      }
      break;
    case 'enum':
      if (!spec.v.includes(value as string)) {
        out.push({
          path,
          kind: 'enum',
          message: `got ${JSON.stringify(value)}, but the spec only allows ${spec.v.map((v) => JSON.stringify(v)).join(', ')}`,
        });
      }
      break;
    case 'array':
      if (!Array.isArray(value)) {
        wrongType('array');
      } else {
        value.slice(0, MAX_ITEMS).forEach((item, i) => {
          check(item, spec.items, schemas, `${path}[${i}]`, out);
        });
      }
      break;
    case 'object': {
      if (typeof value !== 'object' || Array.isArray(value)) {
        wrongType('object');
        break;
      }
      const record = value as Record<string, unknown>;
      for (const key of spec.req) {
        if (record[key] === undefined) {
          out.push({ path: `${path}.${key}`, kind: 'missing', message: 'required by the spec but missing' });
        }
      }
      for (const [key, item] of Object.entries(record)) {
        const prop = spec.props[key];
        if (prop) {
          if (item !== undefined) {
            check(item, prop, schemas, `${path}.${key}`, out);
          }
        } else if (!spec.extra) {
          out.push({
            path: `${path}.${key}`,
            kind: 'undocumented',
            message: 'returned by the API but not in the spec',
          });
        }
      }
      break;
    }
    case 'union': {
      let best: DriftIssue[] | undefined;
      let bestHard = Infinity;
      for (const variant of spec.of) {
        const issues = check(value, variant, schemas, path, []);
        const hard = issues.filter((issue) => issue.kind !== 'undocumented').length;
        if (hard < bestHard || (hard === bestHard && best && issues.length < best.length)) {
          best = issues;
          bestHard = hard;
        }
        if (!issues.length) {
          break;
        }
      }
      const wrongShape = best?.some((issue) => issue.path === path && issue.kind === 'type');
      if (best && (bestHard === 0 || !wrongShape)) {
        out.push(...best);
      } else {
        out.push({ path, kind: 'union', message: `matches none of the ${spec.of.length} variants in the spec` });
      }
      break;
    }
    case 'all': {
      const lists = spec.of.map((part) => check(value, part, schemas, path, []));
      const counts = new Map<string, number>();
      for (const list of lists) {
        for (const issue of list) {
          if (issue.kind !== 'undocumented') {
            if (!out.some((seen) => seen.path === issue.path && seen.message === issue.message)) {
              out.push(issue);
            }
          } else {
            counts.set(issue.path, (counts.get(issue.path) ?? 0) + 1);
          }
        }
      }
      for (const issue of lists[0] ?? []) {
        if (issue.kind === 'undocumented' && counts.get(issue.path) === lists.length) {
          out.push(issue);
        }
      }
      break;
    }
  }
  return out;
}

export function logDrift(report: DriftReport): void {
  const lines = report.issues.map((issue) => `  ${issue.path}: ${issue.message}`);
  console.warn(`[kiln] API drift in ${report.operation} (status ${report.status}):\n${lines.join('\n')}`);
}

function listen(
  manifest: Manifest,
  onDrift: (report: DriftReport) => void,
  onCall?: (operation: string, status: number) => void,
): () => void {
  return addResultListener((event) => {
    const responses = manifest.operations[event.op.id];
    if (!responses) {
      return;
    }
    onCall?.(event.op.id, event.status);
    const status = String(event.status);
    const key = [status, `${status[0]}XX`, 'default'].find((candidate) => candidate in responses);
    if (key === undefined) {
      onDrift({
        operation: event.op.id,
        status: event.status,
        issues: [{ path: '$', kind: 'status', message: `status ${status} is not in the spec for this operation` }],
      });
      return;
    }
    const node = responses[key];
    if (!node || event.kind !== 'json') {
      return;
    }
    const issues = check(event.body, node, manifest.schemas);
    if (issues.length) {
      onDrift({ operation: event.op.id, status: event.status, issues });
    }
  });
}

let stopWatching: (() => void) | undefined;

/**
 * Checks every JSON response against the spec and reports mismatches.
 * Calling it again replaces the earlier watcher. Returns a function that stops it.
 */
export function watchDrift(manifest: Manifest, onDrift: (report: DriftReport) => void = logDrift): () => void {
  stopWatching?.();
  const stop = listen(manifest, onDrift);
  stopWatching = stop;
  return () => {
    stop();
    if (stopWatching === stop) {
      stopWatching = undefined;
    }
  };
}

export interface DriftCoverage {
  /**
   * How many operations the spec has.
   */
  total: number;
  /**
   * The operations that answered at least once, sorted.
   */
  called: string[];
  /**
   * The operations that never did, sorted.
   */
  missing: string[];
}

export interface DriftRecording {
  /**
   * Every response so far that did not match the spec.
   */
  readonly reports: DriftReport[];
  /**
   * Operation id to the statuses it answered with, sorted.
   */
  readonly calls: Record<string, number[]>;
  /**
   * Which operations the run called, and which it never did.
   */
  coverage(): DriftCoverage;
  /**
   * Checks that no response drifted.
   *
   * @throws `DriftError` listing every issue once, if any response drifted.
   */
  assertNoDrift(): void;
  /**
   * Stops recording. What was recorded stays readable.
   */
  stop(): void;
}

/**
 * Describes drifted responses for a person to read.
 *
 * @param reports - The drifted responses.
 * @returns Every drifted response, grouped by operation and status, each distinct issue once.
 */
export function formatDrift(reports: DriftReport[]): string {
  const groups = new Map<string, { count: number; issues: Set<string> }>();
  for (const report of reports) {
    const key = `${report.operation} (status ${report.status})`;
    const group = groups.get(key) ?? { count: 0, issues: new Set<string>() };
    group.count++;
    for (const issue of report.issues) {
      group.issues.add(`${issue.path}: ${issue.message}`);
    }
    groups.set(key, group);
  }
  const lines = [`The API drifted from the spec in ${reports.length} response${reports.length === 1 ? '' : 's'}:`];
  for (const [key, group] of groups) {
    lines.push(`  ${key}${group.count > 1 ? `, ${group.count} responses` : ''}:`);
    for (const issue of group.issues) {
      lines.push(`    ${issue}`);
    }
  }
  return lines.join('\n');
}

export class DriftError extends Error {
  readonly reports: DriftReport[];

  constructor(reports: DriftReport[]) {
    super(formatDrift(reports));
    this.name = 'DriftError';
    this.reports = reports;
  }
}

/**
 * For tests and CI: records every response, from every client, until stopped.
 * Several recordings can run at once, and none of them replaces `watchDrift`.
 */
export function recordDrift(manifest: Manifest): DriftRecording {
  const reports: DriftReport[] = [];
  const calls: Record<string, number[]> = {};
  const stop = listen(
    manifest,
    (report) => reports.push(report),
    (operation, status) => {
      const seen = calls[operation] ?? [];
      calls[operation] = seen;
      if (!seen.includes(status)) {
        seen.push(status);
        seen.sort((a, b) => a - b);
      }
    },
  );
  return {
    reports,
    calls,
    coverage() {
      const all = Object.keys(manifest.operations).sort();
      return {
        total: all.length,
        called: all.filter((id) => id in calls),
        missing: all.filter((id) => !(id in calls)),
      };
    },
    assertNoDrift() {
      if (reports.length) {
        throw new DriftError([...reports]);
      }
    },
    stop,
  };
}
