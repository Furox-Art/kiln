// Small line-based highlighters for the four kinds of text on the page.
// They return HTML for one line at a time, which is what the demo's line marks need.

export type Lang = 'yaml' | 'ts' | 'py' | 'sh' | 'text';

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const span = (kind: string, text: string) => `<span class="t-${kind}">${escapeHtml(text)}</span>`;

/** Replaces each match with a span named after the first group that matched; the rest is escaped. */
function paint(line: string, pattern: RegExp, kinds: string[]): string {
  let out = '';
  let last = 0;
  for (const match of line.matchAll(pattern)) {
    const index = match.index;
    out += escapeHtml(line.slice(last, index));
    const group = kinds.findIndex((_, i) => match[i + 1] !== undefined);
    out += group < 0 ? escapeHtml(match[0]) : span(kinds[group]!, match[0]);
    last = index + match[0].length;
  }
  return out + escapeHtml(line.slice(last));
}

const YAML =
  /(#.*$)|((?:'(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[A-Za-z_$/][\w$/{}.-]*)(?=\s*:(?:\s|$)))|('(?:[^']|'')*'|"(?:[^"\\]|\\.)*")|\b(true|false|null|\d+(?:\.\d+)*)\b/g;

const TS =
  /(\/\/.*$)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)|\b(import|from|export|default|const|let|async|function|return|await|if|else|new|type|throw)\b|\b(true|false|null|undefined|\d+(?:[._]\d+)*)\b/g;

const PY =
  /(#.*$)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|\b(import|from|as|def|class|async|await|return|try|except|raise|with|for|in|if|else|not|and|or)\b|\b(True|False|None|\d+(?:[._]\d+)*)\b/g;

const SH = /(#.*$)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|((?<=^|\s)--?[\w-]+)/g;

export function highlightLine(line: string, lang: Lang): string {
  if (lang === 'yaml') return paint(line, YAML, ['comment', 'key', 'string', 'literal']);
  if (lang === 'ts') return paint(line, TS, ['comment', 'string', 'keyword', 'literal']);
  if (lang === 'py') return paint(line, PY, ['comment', 'string', 'keyword', 'literal']);
  if (lang === 'sh') return paint(line, SH, ['comment', 'string', 'literal']);
  return escapeHtml(line);
}

export const highlight = (code: string, lang: Lang) =>
  code
    .split('\n')
    .map((line) => highlightLine(line, lang))
    .join('\n');
