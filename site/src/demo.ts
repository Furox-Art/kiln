// The hero demo. It runs kiln's own parser and diff (imported from ../../src) on the spec in
// the editor, compares it with the spec the page started with, and searches the sample file
// for the operations that broke, the same way the CLI's text search does.

import { parse as parseYaml } from 'yaml';
import { type Change, diffModels, type Level } from '../../src/diff.ts';
import type { ApiModel } from '../../src/ir.ts';
import { parseSpec } from '../../src/parse.ts';
import { highlightLine } from './highlight.ts';
import sampleCode from './pets.sample.txt?raw';
import baseSpec from './petshop.yaml?raw';

interface Preset {
  id: string;
  label: string;
  find: string;
  replace: string;
}

const STATUS_PROPERTY = "        status: { $ref: '#/components/schemas/Status' }\n";
const META_PROPERTY =
  '        meta: { type: object, properties: { tags: { type: array, items: { type: string } } } }\n';
const LIMIT_PARAM = '        - name: limit\n          in: query\n';

const PRESETS: Preset[] = [
  { id: 'limit', label: 'Make limit required', find: LIMIT_PARAM, replace: `${LIMIT_PARAM}          required: true\n` },
  {
    id: 'pending',
    label: 'Add a pending status',
    find: 'enum: [available, sold]',
    replace: 'enum: [available, pending, sold]',
  },
  { id: 'meta', label: 'Remove meta from Pet', find: META_PROPERTY, replace: '' },
  {
    id: 'id',
    label: 'Change id to a string',
    find: '        id: { type: integer }',
    replace: '        id: { type: string }',
  },
  {
    id: 'nickname',
    label: 'Add an optional nickname',
    find: STATUS_PROPERTY,
    replace: `${STATUS_PROPERTY}        nickname: { type: string }\n`,
  },
];
const START_WITH = ['limit', 'pending'];

const SAMPLE_FILE = 'src/pets.ts';
const LABEL: Record<Level, string> = { breaking: 'BREAKING', warning: 'WARNING', info: 'info' };
/** What kiln's query generator derives from an operation called `x`, so those names count as call sites too. */
const DERIVED = ['Query', 'InfiniteQuery', 'Mutation', 'QueryKey'];

interface CallSite {
  line: number;
  text: string;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Which lines of `next` are new or changed, and before which lines something was removed. */
function lineDiff(previous: string[], next: string[]): { changed: Set<number>; removedBefore: Set<number> } {
  const rows = previous.length;
  const cols = next.length;
  const lcs: number[][] = Array.from({ length: rows + 1 }, () => new Array<number>(cols + 1).fill(0));
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      lcs[i]![j] = previous[i] === next[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const changed = new Set<number>();
  const removedBefore = new Set<number>();
  let i = 0;
  let j = 0;
  while (i < rows || j < cols) {
    if (i < rows && j < cols && previous[i] === next[j]) {
      i++;
      j++;
    } else if (j < cols && (i === rows || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) {
      changed.add(j++);
    } else {
      removedBefore.add(j);
      i++;
    }
  }
  // A removal next to an added line is an edit of that line; one mark is enough.
  for (const index of [...removedBefore]) if (changed.has(index) || changed.has(index - 1)) removedBefore.delete(index);
  return { changed, removedBefore };
}

function findCallSites(code: string, operations: string[]): Map<string, CallSite[]> {
  const found = new Map<string, CallSite[]>();
  if (!operations.length) return found;
  const escaped = operations.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(`(?<![\\w$])(${escaped.join('|')})(${DERIVED.join('|')})?(?![\\w$])`, 'g');
  code.split('\n').forEach((text, index) => {
    for (const match of text.matchAll(pattern)) {
      const list = found.get(match[1]!) ?? [];
      if (!list.some((site) => site.line === index + 1)) list.push({ line: index + 1, text: text.trim() });
      found.set(match[1]!, list);
    }
  });
  return found;
}

function loadModel(text: string): ApiModel {
  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch (error) {
    const message = error instanceof Error ? error.message.split('\n')[0]! : String(error);
    throw new Error(`The YAML does not parse. ${message.replace(/:$/, '')}.`);
  }
  return parseSpec(doc);
}

export function mountDemo(root: HTMLElement): void {
  const presetBar = root.querySelector<HTMLElement>('[data-presets]')!;
  const input = root.querySelector<HTMLTextAreaElement>('[data-spec]')!;
  const backdrop = root.querySelector<HTMLElement>('[data-spec-back]')!;
  const report = root.querySelector<HTMLElement>('[data-report]')!;
  const codePane = root.querySelector<HTMLElement>('[data-code]')!;
  const resetButton = root.querySelector<HTMLButtonElement>('[data-reset]')!;

  const baseModel = loadModel(baseSpec);
  const baseLines = baseSpec.split('\n');
  const codeLines = sampleCode.replace(/\n$/, '').split('\n');

  // The sample file is fixed, so its lines are built once and only their marks change.
  const codeRows = codeLines.map((line, index) => {
    const row = el('div', 'code-row');
    row.append(el('span', 'code-no', String(index + 1)));
    const text = el('span', 'code-text');
    text.innerHTML = highlightLine(line, 'ts') || ' ';
    row.append(text);
    return row;
  });
  codePane.replaceChildren(...codeRows);

  const boxes = PRESETS.map((preset) => {
    const label = el('label', 'preset');
    const box = el('input');
    box.type = 'checkbox';
    box.addEventListener('change', () => {
      const text = input.value;
      const applied = isApplied(preset, text);
      const next = applied ? revert(preset, text) : text.replace(preset.find, preset.replace);
      setSpec(next, true);
    });
    label.append(box, preset.label);
    presetBar.append(label);
    return box;
  });

  // A preset counts as applied when its replacement is in the text and its original is not.
  // "Remove" presets have an empty replacement, so only the second half applies to them.
  function isApplied(preset: Preset, text: string): boolean {
    if (preset.replace)
      return text.includes(preset.replace) && (preset.replace.includes(preset.find) || !text.includes(preset.find));
    return !text.includes(preset.find) && text.includes(lineBefore(preset.find));
  }

  /** The line that precedes `find` in the original spec: where a removed line goes back. */
  function lineBefore(find: string): string {
    const at = baseSpec.indexOf(find);
    return baseSpec.slice(baseSpec.lastIndexOf('\n', at - 2) + 1, at);
  }

  function revert(preset: Preset, text: string): string {
    if (preset.replace) return text.replace(preset.replace, preset.find);
    const before = lineBefore(preset.find);
    return text.replace(before, before + preset.find);
  }

  function setSpec(text: string, scrollToChange: boolean): void {
    input.value = text;
    update(scrollToChange);
  }

  function renderBackdrop(lines: string[], changed: Set<number>, removedBefore: Set<number>): void {
    const inner = el('div', 'editor-lines');
    lines.forEach((line, index) => {
      const row = el('div', 'editor-line');
      if (changed.has(index)) row.classList.add('is-changed');
      if (removedBefore.has(index)) row.classList.add('is-after-removal');
      row.innerHTML = highlightLine(line, 'yaml') || ' ';
      inner.append(row);
    });
    backdrop.replaceChildren(inner);
    syncScroll();
  }

  function syncScroll(): void {
    backdrop.scrollTop = input.scrollTop;
    backdrop.scrollLeft = input.scrollLeft;
  }

  function line(className: string, text: string): HTMLElement {
    return el('div', `term-line ${className}`.trim(), text);
  }

  function renderReport(
    model: ApiModel,
    changes: Change[],
    sites: Map<string, CallSite[]>,
    textChanged: boolean,
  ): void {
    const out: HTMLElement[] = [
      line('is-command', '$ npx kiln generate'),
      line('', `${model.operations.length} operations, ${model.schemas.length} schemas → src/api`),
    ];
    if (!changes.length) {
      out.push(line('is-gap', textChanged ? 'Nothing changed for callers. That edit is safe.' : 'Nothing changed.'));
      if (!textChanged) out.push(line('is-hint', 'Edit the spec, or pick a change above, to see what kiln reports.'));
      report.replaceChildren(...out);
      return;
    }

    const count = (level: Level) => changes.filter((change) => change.level === level).length;
    const summary = line('is-gap', 'API changes since the last generation: ');
    const levels: Level[] = ['breaking', 'warning', 'info'];
    levels.forEach((level, index) => {
      summary.append(el('span', count(level) ? `lvl-${level}` : '', `${count(level)} ${level}`));
      if (index < levels.length - 1) summary.append(', ');
    });
    out.push(summary);

    const list = el('ul', 'changes');
    for (const change of changes) {
      const item = el('li', `change lvl-${change.level}`);
      const level = el('span', 'change-level', LABEL[change.level]);
      item.append(level, el('span', 'change-op', change.operation));
      item.append(el('span', 'change-what', `${change.where}: ${change.message}`));
      list.append(item);
    }
    out.push(list);

    const broken = [
      ...new Set(changes.filter((change) => change.level === 'breaking').map((change) => change.operation)),
    ];
    const used = broken.filter((name) => sites.get(name)?.length);
    if (broken.length && !used.length) out.push(line('is-gap', 'No call sites found for the broken operations.'));
    for (const name of used) {
      const found = sites.get(name)!;
      out.push(line('is-gap', `Call sites to check for ${name} (${found.length}):`));
      for (const site of found) {
        const button = el('button', 'site');
        button.type = 'button';
        button.append(el('span', 'site-where', `${SAMPLE_FILE}:${site.line}`), el('span', 'site-text', site.text));
        button.addEventListener('click', () => showLine(site.line));
        out.push(button);
      }
    }
    report.replaceChildren(...out);
  }

  function renderError(message: string): void {
    report.replaceChildren(
      line('is-command', '$ npx kiln generate'),
      line('lvl-breaking', `kiln: ${message}`),
      line('is-hint', 'Fix the spec, or reset it, to carry on.'),
    );
  }

  function markCode(sites: Map<string, CallSite[]>, operations: string[]): void {
    const hit = new Set(operations.flatMap((name) => sites.get(name) ?? []).map((site) => site.line));
    codeRows.forEach((row, index) => {
      row.classList.toggle('is-broken', hit.has(index + 1));
    });
  }

  function showLine(number: number): void {
    const row = codeRows[number - 1];
    if (!row) return;
    row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    row.classList.remove('is-shown');
    // Restart the animation when the same line is asked for twice.
    void row.offsetWidth;
    row.classList.add('is-shown');
  }

  function update(scrollToChange = false): void {
    const text = input.value;
    const lines = text.split('\n');
    const { changed, removedBefore } = lineDiff(baseLines, lines);
    renderBackdrop(lines, changed, removedBefore);
    PRESETS.forEach((preset, index) => {
      const applied = isApplied(preset, text);
      const available = applied || text.includes(preset.find);
      boxes[index]!.checked = applied;
      boxes[index]!.disabled = !available;
    });
    resetButton.disabled = text === baseSpec;

    if (scrollToChange) {
      const first = Math.min(...changed, ...removedBefore);
      if (Number.isFinite(first)) {
        const lineHeight = parseFloat(getComputedStyle(input).lineHeight);
        input.scrollTop = Math.max(0, (first - 3) * lineHeight);
        syncScroll();
      }
    }

    let model: ApiModel;
    try {
      model = loadModel(text);
    } catch (error) {
      renderError(error instanceof Error ? error.message : String(error));
      markCode(new Map(), []);
      return;
    }
    const changes = diffModels(baseModel, model);
    const broken = [
      ...new Set(changes.filter((change) => change.level === 'breaking').map((change) => change.operation)),
    ];
    const sites = findCallSites(sampleCode, broken);
    renderReport(model, changes, sites, text !== baseSpec);
    markCode(sites, broken);
  }

  input.addEventListener('input', () => update());
  input.addEventListener('scroll', syncScroll);
  resetButton.addEventListener('click', () => setSpec(baseSpec, false));

  const start = PRESETS.filter((preset) => START_WITH.includes(preset.id)).reduce(
    (text, preset) => text.replace(preset.find, preset.replace),
    baseSpec,
  );
  setSpec(start, true);
}
