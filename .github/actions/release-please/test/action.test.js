'use strict';

const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const {cp, mkdtemp, readFile, rm, writeFile} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {after, before, test} = require('node:test');
const {promisify} = require('node:util');
const core = require('@actions/core');
const yaml = require('js-yaml');
const releasePlease = require('release-please');
const {run, withoutCredentials} = require('../index.js');
const {REPO, sha, startFakeGitHub} = require('./support/fake-github.js');

const ACTION_DIR = join(__dirname, '..');
const silent = {error() {}, warn() {}, info() {}, debug() {}, trace() {}};

const originalEnv = {...process.env};
let workDir;
let defaultInputs;

before(async () => {
  releasePlease.setLogger(silent);
  workDir = await mkdtemp(join(tmpdir(), 'release-please-action-'));
  const {inputs} = yaml.load(await readFile(join(ACTION_DIR, 'action.yml'), 'utf8'));
  defaultInputs = Object.fromEntries(Object.entries(inputs).map(([name, input]) => [name, String(input.default)]));
});

after(async () => {
  process.env = originalEnv;
  await rm(workDir, {recursive: true, force: true});
});

function inputEnv(inputs) {
  return Object.fromEntries(Object.entries(inputs).map(([name, value]) => [`INPUT_${name.toUpperCase()}`, value]));
}

function parseOutputs(text) {
  return Object.fromEntries(
    [...text.matchAll(/^(.+)<<(ghadelimiter_\S+)\n([\s\S]*?)\n\2$/gm)].map(([, key, , value]) => [key, value])
  );
}

async function runAction(repository, inputs = {}) {
  const github = await startFakeGitHub(repository);
  const outputFile = join(workDir, 'output');
  await writeFile(outputFile, '');
  process.env = {
    ...originalEnv,
    GITHUB_OUTPUT: outputFile,
    ...inputEnv({
      ...defaultInputs,
      token: 'test-token',
      'repo-url': 'acme/widget',
      'github-api-url': github.url,
      'github-graphql-url': `${github.url}/graphql`,
      'changelog-host': 'https://github.com',
      ...inputs,
    }),
  };
  try {
    await run({...core, info() {}}, releasePlease);
  } finally {
    await github.close();
  }
  const outputs = parseOutputs(await readFile(outputFile, 'utf8'));
  return {outputs, writes: github.writes, authorizations: [...github.authorizations]};
}

const FILES = {
  'release-please-config.json': JSON.stringify({
    'release-type': 'simple',
    packages: {'.': {component: 'widget', draft: true}, 'pkgs/b': {component: 'b'}},
  }),
  '.release-please-manifest.json': JSON.stringify({'.': '1.1.0', 'pkgs/b': '2.1.0'}),
  'CHANGELOG.md': '# Changelog\n',
  'version.txt': '1.1.0\n',
  'pkgs/b/CHANGELOG.md': '# Changelog\n',
  'pkgs/b/version.txt': '2.1.0\n',
};

const RELEASE_PR = {
  number: 5,
  title: 'chore: release main',
  head: 'release-please--branches--main',
  labels: ['autorelease: pending'],
  sha: sha(5),
  body: `robot
---


<details><summary>widget: 1.1.0</summary>

## 1.1.0

* a

  Why.
</details>

<details><summary>b: 2.1.0</summary>

## 2.1.0

* b
</details>

---
footer`,
};

const releaseCommit = {sha: sha(5), message: RELEASE_PR.title, pullRequest: {number: 5}};
const overrideCommit = {
  sha: sha(7),
  message: 'fix: squash title',
  pullRequest: {
    number: 7,
    body: 'BEGIN_COMMIT_OVERRIDE\r\nfix: seven\r\n\r\nWhy.\r\nEND_COMMIT_OVERRIDE',
    files: ['pkgs/b/main.txt'],
  },
};
const awaitingRelease = {files: FILES, commits: [releaseCommit], mergedPullRequests: [RELEASE_PR]};
const awaitingPullRequest = {
  files: FILES,
  commits: [overrideCommit, releaseCommit],
  releases: [
    {tag: 'widget-v1.1.0', sha: sha(5)},
    {tag: 'b-v2.1.0', sha: sha(5)},
  ],
};

const postedTo = (writes, path) => writes.filter(write => write.path === `${REPO}${path}`).map(write => write.body);

test('creates releases and names their outputs as the official action does', async () => {
  const {outputs, writes, authorizations} = await runAction(awaitingRelease);
  assert.deepEqual(outputs, {
    releases_created: 'true',
    paths_released: '[".","pkgs/b"]',
    release_created: 'true',
    id: '1',
    name: 'widget: v1.1.0',
    tag_name: 'widget-v1.1.0',
    sha: sha(5),
    body: '## 1.1.0\n\n* a\n\n  Why.',
    html_url: 'https://github.com/acme/widget/releases/tag/widget-v1.1.0',
    draft: 'true',
    upload_url: 'https://uploads.github.com/widget-v1.1.0',
    path: '.',
    version: '1.1.0',
    major: '1',
    minor: '1',
    patch: '0',
    prNumber: '5',
    'pkgs/b--release_created': 'true',
    'pkgs/b--id': '1',
    'pkgs/b--name': 'b: v2.1.0',
    'pkgs/b--tag_name': 'b-v2.1.0',
    'pkgs/b--sha': sha(5),
    'pkgs/b--body': '## 2.1.0\n\n* b',
    'pkgs/b--html_url': 'https://github.com/acme/widget/releases/tag/b-v2.1.0',
    'pkgs/b--draft': 'false',
    'pkgs/b--upload_url': 'https://uploads.github.com/b-v2.1.0',
    'pkgs/b--path': 'pkgs/b',
    'pkgs/b--version': '2.1.0',
    'pkgs/b--major': '2',
    'pkgs/b--minor': '1',
    'pkgs/b--patch': '0',
    'pkgs/b--prNumber': '5',
    prs_created: 'false',
  });
  assert.equal(postedTo(writes, '/releases').length, 2);
  assert.deepEqual(authorizations, ['token test-token']);
});

test('writes bodies to the release PR and to each changelog', async () => {
  const {outputs, writes} = await runAction(awaitingPullRequest);
  assert.equal(outputs.releases_created, 'false');
  assert.equal(outputs.paths_released, '[]');
  assert.equal(outputs.release_created, undefined);
  assert.equal(outputs.prs_created, 'true');
  assert.equal(JSON.parse(outputs.pr).number, 9);
  assert.deepEqual(JSON.parse(outputs.prs), [JSON.parse(outputs.pr)]);

  const [pullRequest] = postedTo(writes, '/pulls');
  assert.match(pullRequest.body, /\* seven .*\n\n {2}Why\.\n<\/details>/);
  const [{tree}] = postedTo(writes, '/git/trees');
  assert.match(tree.find(file => file.path === 'pkgs/b/CHANGELOG.md').content, /\* seven .*\n\n {2}Why\.\n/);
  assert.equal(postedTo(writes, '/issues/9/labels').length, 1);
});

test('honours the skip, labelling and changelog-host inputs', async () => {
  const skipped = await runAction(awaitingRelease, {
    'skip-github-release': 'true',
    'skip-github-pull-request': 'true',
  });
  assert.deepEqual(skipped.outputs, {});
  assert.deepEqual(skipped.writes, []);

  const {writes} = await runAction(awaitingPullRequest, {
    'skip-labeling': 'true',
    'changelog-host': 'https://ghe.example.com',
  });
  assert.equal(postedTo(writes, '/issues/9/labels').length, 0);
  assert.match(postedTo(writes, '/pulls')[0].body, /https:\/\/ghe\.example\.com\/acme\/widget\/commit/);
});

test('reads the config and manifest from the given paths', async () => {
  const {
    'release-please-config.json': config,
    '.release-please-manifest.json': manifest,
    ...rest
  } = FILES;
  const repository = {...awaitingPullRequest, files: {...rest, 'ci/config.json': config, 'ci/manifest.json': manifest}};
  const {outputs} = await runAction(repository, {
    'config-file': 'ci/config.json',
    'manifest-file': 'ci/manifest.json',
  });
  assert.equal(outputs.prs_created, 'true');
});

test('builds the manifest from inputs when release-type is set', async () => {
  const repository = {
    files: {'CHANGELOG.md': '# Changelog\n', 'version.txt': '1.1.0\n'},
    commits: [overrideCommit, releaseCommit],
    releases: [{tag: 'v1.1.0', sha: sha(5)}],
  };
  const {writes} = await runAction(repository, {'release-type': 'simple', 'release-as': '3.0.0'});
  const [pullRequest] = postedTo(writes, '/pulls');
  assert.equal(pullRequest.title, 'chore(main): release 3.0.0');
  assert.match(pullRequest.body, / {2}Why\./);
});

test('passes connection inputs to GitHub', async () => {
  const connected = new Error('connected');
  let options;
  const GitHub = {
    async create(received) {
      options = received;
      throw connected;
    },
  };
  process.env = {
    ...originalEnv,
    GITHUB_REPOSITORY: 'acme/fallback',
    ...inputEnv({token: 't', 'proxy-server': 'proxy.example.com:8080', 'target-branch': 'next'}),
  };
  await assert.rejects(run({...core, info() {}}, {...releasePlease, GitHub}), connected);
  assert.deepEqual(options, {
    owner: 'acme',
    repo: 'fallback',
    proxy: {host: 'proxy.example.com', port: 8080},
    apiUrl: 'https://api.github.com',
    graphqlUrl: 'https://api.github.com',
    token: 't',
    defaultBranch: 'next',
  });
});

test('rejects a boolean input that is not a boolean', async () => {
  await assert.rejects(runAction(awaitingRelease, {fork: 'maybe'}), /fork/);
});

test('hides credentials from npm', () => {
  const env = {
    INPUT_TOKEN: 'a',
    'INPUT_REPO-URL': 'b',
    GITHUB_TOKEN: 'c',
    GH_TOKEN: 'd',
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'e',
    ACTIONS_RUNTIME_TOKEN: 'f',
    PATH: '/bin',
    HTTPS_PROXY: 'proxy',
  };
  assert.deepEqual(withoutCredentials(env), {PATH: '/bin', HTTPS_PROXY: 'proxy'});
});

test('installs its own dependencies, then reports a failure as the official action does', async () => {
  const checkout = join(workDir, 'checkout');
  await cp(ACTION_DIR, checkout, {recursive: true, filter: source => !source.includes('node_modules')});
  const {code, stdout} = await promisify(execFile)(process.execPath, [join(checkout, 'index.js')], {
    env: originalEnv,
  }).catch(error => error);
  assert.equal(code, 1);
  assert.match(stdout, /Running release-please version: \d/);
  assert.match(stdout, /^::error::release-please failed: Input required and not supplied: token$/m);
});
