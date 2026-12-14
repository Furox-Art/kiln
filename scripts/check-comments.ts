import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';

const DIRECTIVE = /^\/\/\s*(@ts-expect-error|@ts-ignore|biome-ignore)|^\/\/\/\s*<reference/;

const DOCUMENTED = new Set([
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.ClassDeclaration,
  ts.SyntaxKind.InterfaceDeclaration,
  ts.SyntaxKind.TypeAliasDeclaration,
  ts.SyntaxKind.EnumDeclaration,
  ts.SyntaxKind.ModuleDeclaration,
  ts.SyntaxKind.VariableStatement,
  ts.SyntaxKind.PropertySignature,
  ts.SyntaxKind.PropertyDeclaration,
  ts.SyntaxKind.MethodSignature,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
  ts.SyntaxKind.Constructor,
  ts.SyntaxKind.EnumMember,
]);

type Comment = { pos: number; end: number; body: string };

function isNested(node: ts.Node): boolean {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isBlock(parent) || ts.isObjectLiteralExpression(parent) || ts.isFunctionLike(parent)) {
      return true;
    }
  }
  return false;
}

/**
 * Finds the comments in a TypeScript or JavaScript file that are not TSDoc.
 *
 * @remarks
 * A TSDoc block spans several lines and sits directly above a top-level declaration or a member of one.
 * Tool directives such as `// @ts-expect-error` and `// biome-ignore` are not reported.
 */
function scriptViolations(file: string, text: string): Comment[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const comments = new Map<number, Comment>();
  const tsdoc = new Set<number>();
  const add = (ranges: ts.CommentRange[] | undefined) => {
    for (const range of ranges ?? []) {
      comments.set(range.pos, { pos: range.pos, end: range.end, body: text.slice(range.pos, range.end) });
    }
  };
  const visit = (node: ts.Node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) {
      return;
    }
    const docs = (node as { jsDoc?: ts.JSDoc[] }).jsDoc;
    const last = docs?.[docs.length - 1];
    if (last && DOCUMENTED.has(node.kind) && !isNested(node)) {
      const block = text.slice(last.pos, last.end);
      const gap = text.slice(last.end, node.getStart(source));
      if (block.includes('\n') && !/\n[ \t]*\n/.test(gap)) {
        tsdoc.add(last.pos);
      }
    }
    add(ts.getLeadingCommentRanges(text, node.getFullStart()));
    add(ts.getTrailingCommentRanges(text, node.getEnd()));
    for (const child of node.getChildren(source)) {
      visit(child);
    }
  };
  visit(source);
  return [...comments.values()].filter((comment) => !tsdoc.has(comment.pos) && !DIRECTIVE.test(comment.body));
}

/**
 * Deletes the given comments from `text`.
 *
 * @remarks
 * A comment alone on its lines takes those lines with it. A comment beside code leaves the code.
 */
function strip(text: string, comments: Comment[]): string {
  let out = text;
  for (const { pos, end } of [...comments].sort((a, b) => b.pos - a.pos)) {
    const lineStart = out.lastIndexOf('\n', pos - 1) + 1;
    const newline = out.indexOf('\n', end);
    const lineEnd = newline === -1 ? out.length : newline;
    const before = out.slice(lineStart, pos);
    const after = out.slice(end, lineEnd);
    if (before.trim() === '' && after.trim() === '') {
      out = out.slice(0, lineStart) + out.slice(lineEnd + 1);
    } else if (after.trim() === '') {
      out = out.slice(0, pos).trimEnd() + out.slice(lineEnd);
    } else {
      out = out.slice(0, pos) + out.slice(end).replace(/^[ \t]+/, '');
    }
  }
  return out;
}

/**
 * Finds the comments in a Python, shell, CSS or HTML file, none of which may hold any.
 *
 * @returns The line numbers of the comments. A shebang is not one.
 */
function otherViolations(file: string, text: string): number[] {
  const lines = text.split('\n');
  const at = (pattern: RegExp) =>
    lines.flatMap((line, index) => (pattern.test(line) && !(index === 0 && line.startsWith('#!')) ? [index + 1] : []));
  if (/\.(py|sh)$/.test(file) || file.startsWith('.githooks/')) {
    return at(/^\s*#/);
  }
  if (file.endsWith('.css')) {
    return at(/\/\*/);
  }
  if (file.endsWith('.html')) {
    return at(/<!--/);
  }
  return [];
}

const fix = process.argv.includes('--fix');
const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);
const problems: string[] = [];

for (const file of files) {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  if (/\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(file)) {
    const violations = scriptViolations(file, text);
    if (fix && violations.length > 0) {
      writeFileSync(file, strip(text, violations));
    } else {
      for (const { pos, body } of violations) {
        problems.push(`${file}:${text.slice(0, pos).split('\n').length}  ${body.split('\n')[0]!.slice(0, 80)}`);
      }
    }
  } else {
    for (const line of otherViolations(file, text)) {
      problems.push(`${file}:${line}`);
    }
  }
}

if (problems.length > 0) {
  console.error('Only TSDoc comments are allowed: a block of several lines directly above a top-level declaration');
  console.error('or a member. `npm run fix` deletes the TypeScript ones. Found:');
  for (const problem of problems) {
    console.error(`  ${problem}`);
  }
  process.exit(1);
}
console.log(`${files.length} files hold no comments but TSDoc.`);
