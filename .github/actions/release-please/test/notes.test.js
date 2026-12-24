'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const releasePlease = require('release-please');
const {buildStrategy} = require('release-please/build/src/factory');
const {parseConventionalCommits} = require('release-please/build/src/commit');
const {PullRequestBody} = require('release-please/build/src/util/pull-request-body');
const {SentenceCase} = require('release-please/build/src/plugins/sentence-case');
const {TagName} = require('release-please/build/src/util/tag-name');
const {Version} = require('release-please/build/src/version');
const {BodyChangelogNotes} = require('../index.js');

releasePlease.setLogger({error() {}, warn() {}, info() {}, debug() {}, trace() {}});
releasePlease.registerChangelogNotes('default', options => new BodyChangelogNotes(options));

const ZWSP = '\u200b';
const REPO = 'https://github.com/acme/widget';
const pull = (n = 1) => `([#${n}](${REPO}/issues/${n}))`;
const link = (n = 1) => `${pull(n)} ([${String(n).repeat(7)}](${REPO}/commit/${String(n).repeat(40)}))`;

function commit(override, n = 1) {
  const body = `Description.\n\nBEGIN_COMMIT_OVERRIDE\n${override}\nEND_COMMIT_OVERRIDE\n\nfooter`;
  return {
    sha: String(n).repeat(40),
    message: 'fix: squash title',
    files: [],
    pullRequest: {number: n, body, title: '', labels: [], files: [], headBranchName: 'b', baseBranchName: 'main'},
  };
}

async function releaseBody(rawCommits, options = {}, transform = commits => commits) {
  const github = {
    repository: {owner: 'acme', repo: 'widget', defaultBranch: 'main'},
    getFileContentsOnBranch: async () => ({parsedContent: '', content: '', sha: ''}),
  };
  const strategy = await buildStrategy({releaseType: 'simple', github, targetBranch: 'main', ...options});
  const latest = {tag: new TagName(Version.parse('1.0.0')), sha: 'f'.repeat(40), notes: ''};
  const pullRequest = await strategy.buildReleasePullRequest(
    transform(parseConventionalCommits(rawCommits)),
    latest
  );
  return pullRequest.body;
}

// The notes from the first section on. Every case also checks they survive the round trip
// through the release PR description, which is where GitHub release notes come from.
async function sections(rawCommits, options, transform) {
  const body = await releaseBody(rawCommits, options, transform);
  const [{notes}] = body.releaseData;
  assert.equal(PullRequestBody.parse(body.toString()).releaseData[0].notes, notes);
  return notes.slice(notes.indexOf('\n###') + 1);
}

const sectionsOf = override => sections([commit(override)]);

const fixWith = body => `### Bug Fixes\n\n* a ${link()}\n\n${body}`;

test('prints a multi-paragraph body beneath its entry', async () => {
  assert.equal(await sectionsOf('fix: a\n\nOne\nwrapped.\n\nTwo.'), fixWith('  One\n  wrapped.\n\n  Two.'));
});

test('reads an override collapsed inside <details> in the PR description', async () => {
  const raw = commit('');
  raw.pullRequest.body = [
    'What this PR does.',
    '<details>\n<summary>Commit message</summary>',
    'BEGIN_COMMIT_OVERRIDE\nfix: a\n\nWhy.\nEND_COMMIT_OVERRIDE',
    '</details>\n',
  ].join('\n\n').replaceAll('\n', '\r\n');
  assert.equal(await sections([raw]), fixWith('  Why.'));
});

test('matches release-please exactly for commits with a PR number and no body', async () => {
  const raw = [
    {...commit(''), pullRequest: undefined, message: 'fix: b (#7)\n\nNot in an override.'},
    commit('feat(ui)!: c (#2)', 2),
    commit('fix: a (#3)\n\nRefs: #12', 3),
  ];
  const ours = (await releaseBody(raw)).toString();
  const {DefaultChangelogNotes} = require('release-please/build/src/changelog-notes/default');
  const theirs = (await releaseBody(raw, {changelogNotes: new DefaultChangelogNotes()})).toString();
  assert.equal(ours, theirs);
  assert.match(ours, /\* b \(\[#7\]/);
});

test('spaces entries and sections evenly around bodies', async () => {
  const raw = [commit('fix: a\n\nBody a.', 1), commit('fix: b\n\nBody b.', 2), commit('fix: c', 3), commit('perf: d', 4)];
  assert.equal(
    await sections(raw),
    `### Bug Fixes\n\n* a ${link(1)}\n\n  Body a.\n\n* b ${link(2)}\n\n  Body b.\n\n* c ${link(3)}\n\n\n` +
      `### Performance Improvements\n\n* d ${link(4)}`
  );
  assert.equal(
    await sections([commit('fix: a\n\nBody.', 1), commit('perf: d', 4)]),
    `### Bug Fixes\n\n* a ${link(1)}\n\n  Body.\n\n\n### Performance Improvements\n\n* d ${link(4)}`
  );
});

test('adds the PR number to a title without it, and to a breaking change note taken from the title', async () => {
  assert.equal(
    await sections([commit('fix!: follow up #12 and acme/other#1', 1)]),
    `### ⚠ BREAKING CHANGES\n\n* follow up #12 and acme/other#1 ${pull()}\n\n### Bug Fixes\n\n` +
      `* follow up [#12](${REPO}/issues/12) and acme/other[#1](${REPO}/issues/1) ${link()}`
  );
});

test('does not repeat a PR number that the title has', async () => {
  for (const title of ['fix: a (#1)', 'fix: a, see #1']) {
    assert.equal((await sectionsOf(title)).match(/issues\/1\)/g).length, 1);
  }
});

test('adds no number to a commit without a pull request', async () => {
  const raw = {...commit(''), pullRequest: undefined, message: 'fix: a'};
  assert.doesNotMatch(await sections([raw]), /\(\[#|issues/);
});

test('gives each commit of one override its own body', async () => {
  const notes = await sectionsOf('feat(api): b\n\nBody b.\n\nfix: a\n\n- one\n- two');
  assert.equal(
    notes,
    `### Features\n\n* **api:** b ${link()}\n\n  Body b.\n\n\n### Bug Fixes\n\n* a ${link()}\n\n  - one\n  - two`
  );
});

test('does not print the body of a hidden commit', async () => {
  assert.equal(await sectionsOf('fix: a\n\nShown.\n\ndocs: b\n\nHidden.'), fixWith('  Shown.'));
});

test('prints the body of a type that changelog-sections shows', async () => {
  const changelogSections = [{type: 'deps', section: 'Dependencies'}, {type: 'fix', section: 'Bug Fixes'}];
  const notes = await sections([commit('fix: a\n\nBody a.\n\ndeps: b')], {changelogSections});
  assert.equal(notes, `### Dependencies\n\n* b ${link()}\n\n\n### Bug Fixes\n\n* a ${link()}\n\n  Body a.`);
});

test('gives repeated headers their own bodies, in order', async () => {
  const notes = await sectionsOf('fix: a\n\nFirst.\n\nfix: a\n\nSecond.');
  assert.equal(notes, `### Bug Fixes\n\n* a ${link()}\n\n  First.\n\n* a ${link()}\n\n  Second.`);
});

test('repeats bodies for each commit of a PR that was not squashed', async () => {
  const notes = await sections([commit('fix: a\n\nBody.', 1), commit('fix: a\n\nBody.', 2)]);
  assert.equal(notes.match(/ {2}Body\./g).length, 2);
});

test('reads overrides with CRLF line endings', async () => {
  const notes = await sectionsOf('fix: a\r\n\r\nOne.\r\n\r\nTwo.\r\n\r\nfeat: b\r\n\r\nBody b.');
  assert.equal(
    notes,
    `### Features\n\n* b ${link()}\n\n  Body b.\n\n\n### Bug Fixes\n\n* a ${link()}\n\n  One.\n\n  Two.`
  );
});

test('reads nested commits, and rejoins the text around them', async () => {
  const notes = await sectionsOf(
    'fix: a\n\nBefore.\n\nBEGIN_NESTED_COMMIT\nfeat(x)!: b\n\nBody b.\nEND_NESTED_COMMIT\n\nAfter.'
  );
  assert.match(notes, /\* \*\*x:\*\* b .*\n\n {2}Body b\.\n\n\n###/);
  assert.match(notes, /\* a .*\n\n {2}Before\.\n(?:\n)+ {2}After\.$/);
});

test('matches scoped, breaking and irregularly spaced headers', async () => {
  assert.match(await sectionsOf('fix(core)!:   a b\n\nBody.'), /\* \*\*core:\*\* a b .*\n\n {2}Body\.$/);
});

test('matches headers rewritten by the sentence-case plugin', async () => {
  const plugin = new SentenceCase({}, 'main', {});
  plugin.logger = {info() {}};
  const {info} = console;
  console.info = () => {};
  const notes = await sections([commit('fix: rename a\n\nBody.')], {}, commits => plugin.processCommits(commits));
  console.info = info;
  assert.equal(notes, `### Bug Fixes\n\n* Rename a ${link()}\n\n  Body.`);
});

test('keeps body lines that look like headers but are not commits to release-please', async () => {
  assert.equal(
    await sectionsOf('fix: a\n\nBody.\n\nfeat!: b\n\nMore.'),
    fixWith('  Body.\n\n  feat!: b\n\n  More.')
  );
});

test('ends a body at a footer that release-please turns into an entry', async () => {
  assert.equal(
    await sectionsOf('fix: a\n\nBody.\n\nperf!: b'),
    `### ⚠ BREAKING CHANGES\n\n* b ${pull()}\n\n### Bug Fixes\n\n* a ${link()}\n\n  Body.\n\n\n` +
      `### Performance Improvements\n\n* b ${link()}`
  );
});

for (const prose of [
  'Note: do this',
  'Follow-up: rewrite the parser',
  'Fixes: the race on shutdown',
  'Fixes #12 by retrying the call',
]) {
  test(`keeps a final paragraph of prose: ${prose}`, async () => {
    assert.match(await sectionsOf(`fix: a\n\nBody.\n\n${prose}`), new RegExp(`\\n\\n  Body\\.\\n\\n  ${prose}$`));
  });
}

for (const trailers of [
  'Co-Authored-By: A <a@example.com>',
  'Agent-Session: https://example.com/1\nSigned-off-by: A <a@example.com>',
  'Refs: #12',
  'Closes #12, #13',
  'Fixes acme/other#3',
  'Refs: #12\n\nReviewed-by: B',
  'Release-As: 1.5.0',
]) {
  test(`removes trailers: ${JSON.stringify(trailers)}`, async () => {
    assert.match(await sectionsOf(`fix: a\n\nBody.\n\n${trailers}`), /\n\n {2}Body\.$/);
  });
}

test('prints a body line that starts with a nested call', async () => {
  assert.equal(await sectionsOf('fix: a\n\nfoo(bar(baz)) no longer throws.'), fixWith('  foo(bar(baz)) no longer throws.'));
});

test('prints nothing for a body that is only trailers', async () => {
  assert.equal(await sectionsOf('fix: a\n\nCo-Authored-By: A <a@example.com>'), `### Bug Fixes\n\n* a ${link()}`);
});

test('prints a multi-line breaking change once, in its own section', async () => {
  const notes = await sectionsOf(
    'fix: a\n\nBody.\n\nBREAKING CHANGE: first line\nsecond line\nCo-Authored-By: A <a@example.com>'
  );
  assert.equal(
    notes,
    `### ⚠ BREAKING CHANGES\n\n* first line second line\n\n### Bug Fixes\n\n* a ${link()}\n\n  Body.`
  );
});

test('keeps what release-please leaves out of a breaking change note', async () => {
  const notes = await sectionsOf('fix: a\n\nBREAKING CHANGE: summary\n\n- detail');
  assert.equal(notes, `### ⚠ BREAKING CHANGES\n\n* summary\n\n### Bug Fixes\n\n* a ${link()}\n\n  - detail`);
});

test('keeps rules, headings and fenced code intact', async () => {
  const body = 'Text.\n\n---\n\n## 1.2.3\n\n```yaml\nkey: value\nfix: b\nRefs: #1\n```';
  const notes = await sectionsOf(`fix: a\n\n${body}`);
  assert.ok(notes.includes(body.replace(/^(?=.)/gm, '  ')), notes);
});

test('does not let an unclosed fence hide the next commit', async () => {
  assert.match(await sectionsOf('fix: a\n\n```\ncode\n\nfeat: b\n\nBody b.'), /\* b .*\n\n {2}Body b\./);
});

for (const html of ['<details>x</details>', '`<details>`', '```\n<details>\n```', '<!-- x -->']) {
  test(`shields HTML that release-please would parse: ${JSON.stringify(html)}`, async () => {
    const shielded = html.replace(/<(?=[/!a-z])/g, `<${ZWSP}`).replace(/^/gm, '  ');
    assert.equal(await sectionsOf(`fix: a\n\n${html}`), fixWith(shielded));
  });
}

test('leaves comparisons alone and unwraps autolinks', async () => {
  assert.equal(await sectionsOf('fix: a\n\na < b, see <https://example.com/x>'), fixWith('  a < b, see https://example.com/x'));
});

test('keeps the notes of each package apart in a multi-package release PR', async () => {
  const body = 'Uses `Map<String>`, `<script>` and </details>.\n\n---\n\n## 1.2.3';
  const release = async (component, override) => {
    const [data] = (await releaseBody([commit(override)], {component})).releaseData;
    return {...data, component};
  };
  const releases = [await release('one', `fix: a\n\n${body}`), await release('two', 'fix: b\n\nOther.')];
  const parsed = PullRequestBody.parse(new PullRequestBody(releases, {useComponents: true}).toString());
  assert.deepEqual(
    parsed.releaseData.map(({component, notes}) => ({component, notes})),
    releases.map(({component, notes}) => ({component, notes}))
  );
});

test('refuses a template it cannot add bodies to', async () => {
  const notes = new BodyChangelogNotes({mainTemplate: '{{> header}}'});
  await assert.rejects(notes.buildNotes([], {}), /no commit entry/);
});
