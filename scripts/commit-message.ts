export const types = ['build', 'chore', 'ci', 'docs', 'feat', 'fix', 'perf', 'refactor', 'revert', 'style', 'test'];

export const maxHeaderLength = 100;

const header = /^([^\s():!]+)(\([^\s()]+\))?!?: \S.*$/;

const generated = /^(Merge |Revert "|(fixup|squash|amend)! )/;

const scissors = /^# -+ >8 -+$/;

function strip(message: string): string[] {
  const lines = message.split(/\r?\n/);
  const cut = lines.findIndex((line) => scissors.test(line));
  const kept = (cut === -1 ? lines : lines.slice(0, cut))
    .filter((line) => !line.startsWith('#'))
    .map((line) => line.trimEnd());
  while (kept.length > 0 && kept[0] === '') {
    kept.shift();
  }
  return kept;
}

export function checkCommitMessage(message: string): string[] {
  const lines = strip(message);
  const first = lines[0];
  if (first === undefined) {
    return ['The commit message is empty.'];
  }
  if (generated.test(first)) {
    return [];
  }

  const match = header.exec(first);
  if (!match) {
    return [
      `The first line must look like "type(scope): subject", for example "fix(mocks): answer 404 outside the base URL".`,
    ];
  }

  const problems: string[] = [];
  const type = match[1]!;
  if (!types.includes(type)) {
    problems.push(`The type "${type}" is not one of: ${types.join(', ')}.`);
  }
  if (first.endsWith('.')) {
    problems.push('The first line must not end with a full stop.');
  }
  if (first.length > maxHeaderLength) {
    problems.push(`The first line is ${first.length} characters; the limit is ${maxHeaderLength}.`);
  }
  if (lines.length > 1 && lines[1] !== '') {
    problems.push('The second line must be a blank line, between the subject and the body.');
  }
  return problems;
}
