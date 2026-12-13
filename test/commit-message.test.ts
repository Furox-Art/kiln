import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkCommitMessage } from '../scripts/commit-message.ts';

const accepted = [
  'feat: add a mock fetch generator',
  'fix(mocks): answer 404 outside the base URL',
  'feat(client)!: drop the default export',
  'chore(release): 0.1.9',
  'docs: add the kiln logo\n\nLogo lives in .github/ so it stays out of the tarball.',
  'fix: one\n\nBREAKING CHANGE: two',
];

for (const message of accepted) {
  test(`accepts ${JSON.stringify(message.split('\n')[0])}`, () => {
    assert.deepEqual(checkCommitMessage(message), []);
  });
}

const rejected: [message: string, problem: RegExp][] = [
  ['README: add the kiln logo', /type "README" is not one of/],
  ['Mocks: realistic values; 0.1.8', /type "Mocks" is not one of/],
  ['0.1.5', /must look like/],
  ['add a thing', /must look like/],
  ['feat:add a thing', /must look like/],
  ['feat(): add a thing', /must look like/],
  ['feat: ', /must look like/],
  ['Feat: add a thing', /type "Feat" is not one of/],
  ['feat: add a thing.', /must not end with a full stop/],
  [`feat: ${'x'.repeat(100)}`, /is 106 characters; the limit is 100/],
  ['feat: add a thing\nwith no blank line', /blank line/],
  ['', /is empty/],
];

for (const [message, problem] of rejected) {
  test(`rejects ${JSON.stringify(message.slice(0, 40))}`, () => {
    const problems = checkCommitMessage(message);
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0]!, problem);
  });
}

test('lets through the messages git writes itself', () => {
  for (const message of [
    'Merge pull request #17 from drfarr/drfarr/readme-logo',
    "Merge branch 'main' into drfarr/root-path",
    'Revert "feat: add a thing"',
    'fixup! feat: add a thing',
    'squash! feat: add a thing',
    'amend! feat: add a thing',
  ]) {
    assert.deepEqual(checkCommitMessage(message), [], message);
  }
});

test('ignores the comments and the diff git puts in the message file', () => {
  const file = [
    'fix: keep the trailing slash',
    '',
    'Body.',
    '# Please enter the commit message for your changes.',
    '# ------------------------ >8 ------------------------',
    'diff --git a/x b/x',
    'Not: a conventional line',
  ].join('\n');
  assert.deepEqual(checkCommitMessage(file), []);
  assert.match(checkCommitMessage('# only a comment\n')[0]!, /is empty/);
});
