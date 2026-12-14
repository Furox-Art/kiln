/**
 * Fails when tracked code holds a comment that is not TSDoc.
 *
 * In TypeScript and JavaScript the only comments allowed are TSDoc blocks (`/** ... *\/`) and the
 * directives tools read: `// @ts-expect-error`, `// @ts-ignore`, `// biome-ignore` and `/// <reference>`.
 * Python, shell, CSS and HTML files hold no comments at all, apart from a shebang.
 *
 *   node scripts/check-comments.ts
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const DIRECTIVE = /^\/\/\s*(@ts-expect-error|@ts-ignore|biome-ignore)|^\/\/\/\s*<reference/;

/** Every comment range in a TypeScript or JavaScript file, found through the syntax tree so strings and templates are skipped. */
function scriptComments(file: string, text: string): Array<{ pos: number; body: string }> {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = new Map<number, string>();
  const add = (ranges: ts.CommentRange[] | undefined) => {
    for (const range of ranges ?? []) found.set(range.pos, text.slice(range.pos, range.end));
  };
  const visit = (node: ts.Node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    add(ts.getLeadingCommentRanges(text, node.getFullStart()));
    add(ts.getTrailingCommentRanges(text, node.getEnd()));
    for (const child of node.getChildren(source)) visit(child);
  };
  visit(source);
  return [...found].map(([pos, body]) => ({ pos, body }));
}

function isAllowed(body: string): boolean {
  return (body.startsWith('/**') && body !== '/**/') || DIRECTIVE.test(body);
}

/** Line numbers of the comments a non-TypeScript file must not have. */
function otherComments(file: string, text: string): number[] {
  const lines = text.split('\n');
  const at = (pattern: RegExp) =>
    lines.flatMap((line, index) => (pattern.test(line) && !(index === 0 && line.startsWith('#!')) ? [index + 1] : []));
  if (/\.(py|sh)$/.test(file) || file.startsWith('.githooks/')) return at(/^\s*#/);
  if (file.endsWith('.css')) return at(/\/\*/);
  if (file.endsWith('.html')) return at(/<!--/);
  return [];
}

const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);
const problems: string[] = [];

for (const file of files) {
  if (/\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(file)) {
    const text = readFileSync(file, 'utf8');
    for (const { pos, body } of scriptComments(file, text)) {
      if (isAllowed(body)) continue;
      const line = text.slice(0, pos).split('\n').length;
      problems.push(`${file}:${line}  ${body.split('\n')[0]!.slice(0, 80)}`);
    }
  } else {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of otherComments(file, text)) problems.push(`${file}:${line}`);
  }
}

if (problems.length > 0) {
  console.error('Only TSDoc comments are allowed. Turn these into TSDoc on a declaration, or remove them:');
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(`${files.length} files hold no comments but TSDoc.`);
