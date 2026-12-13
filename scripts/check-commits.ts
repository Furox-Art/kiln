/**
 * Checks commit messages against the rule in commit-message.ts.
 *
 *   node scripts/check-commits.ts <file>           one message, in a file (the commit-msg hook)
 *   node scripts/check-commits.ts --range a..b     every commit in a range, merges aside (CI)
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { checkCommitMessage } from './commit-message.ts';

const help = 'See "Commit messages" in README.md.';

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' });
}

function report(label: string, message: string, problems: string[]): void {
  console.error(`${label}\n  ${message.split('\n')[0]}`);
  for (const problem of problems) console.error(`  - ${problem}`);
}

const args = process.argv.slice(2);

if (args[0] === '--range' && args[1] && args.length === 2) {
  const commits = git('rev-list', '--no-merges', '--reverse', args[1]).split('\n').filter(Boolean);
  let failed = 0;
  for (const commit of commits) {
    const message = git('show', '--no-patch', '--format=%B', commit);
    const problems = checkCommitMessage(message);
    if (problems.length === 0) continue;
    failed++;
    report(`Commit ${commit.slice(0, 7)} does not follow Conventional Commits:`, message, problems);
  }
  if (failed > 0) {
    console.error(`\n${failed} of ${commits.length} commit messages failed. ${help}`);
    process.exit(1);
  }
  console.log(`${commits.length} commit messages follow Conventional Commits.`);
} else if (args.length === 1 && !args[0]!.startsWith('-')) {
  const message = readFileSync(args[0]!, 'utf8');
  const problems = checkCommitMessage(message);
  if (problems.length > 0) {
    report('This commit message does not follow Conventional Commits:', message.trimStart(), problems);
    console.error(`\n${help}`);
    process.exit(1);
  }
} else {
  console.error('Usage: node scripts/check-commits.ts <message-file> | --range <a>..<b>');
  process.exit(2);
}
