// Input and output handling follows googleapis/release-please-action v5.0.4 (Copyright Google LLC, Apache-2.0).
'use strict';

const {execSync} = require('node:child_process');
const {readFile} = require('node:fs/promises');
const {createRequire} = require('node:module');

const DEFAULT_CONFIG_FILE = 'release-please-config.json';
const DEFAULT_MANIFEST_FILE = '.release-please-manifest.json';
const DEFAULT_API_URL = 'https://api.github.com';
const DEFAULT_SERVER_URL = 'https://github.com';

const OUTPUT_NAMES = {
  tagName: 'tag_name',
  uploadUrl: 'upload_url',
  notes: 'body',
  url: 'html_url',
};

const COMMIT_TYPES = [
  'feat', 'feature', 'fix', 'perf', 'revert', 'docs', 'style', 'chore', 'refactor', 'test', 'build', 'ci',
];
const HEADER = /^([^\s:()!]+)(\([^()]*\))?(!)?:\s+(.*)$/;
// The split release-please's splitMessages makes; it recognises neither `feature` nor `!`.
const COMMIT_BREAK =
  /\n\n(?=(?:feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\(.*?\))?: )/;

const BREAKING_CHANGE = /^BREAKING[ -]CHANGE: /;
const FOOTER = /^[A-Za-z][\w-]*(?:\([^()]*\))?!?(?:: | #)/;
const HYPHENATED_TRAILER = /^[A-Za-z]+(?:-[A-Za-z]+)+: /;
const KNOWN_TRAILER = /^(?:(?:[a-z]+-)+(?:by|id)|release-as): /i;
const ISSUE_TRAILER =
  /^(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?|references):? (?:(?:[\w./-]*#\d+|https?:\/\/\S+)(?:, ?| |$))+$/i;

const isBlank = line => line.text.trim() === '';

function findClosingFence(lines, start) {
  const fence = lines[start].text.match(/^\s*(?:(`{3,})[^`]*|(~{3,}).*)$/);
  if (!fence) return -1;
  const marker = fence[1] ?? fence[2];
  const closes = text => text.startsWith(marker) && text.replaceAll(marker[0], '') === '';
  return lines.findIndex((line, i) => i > start && closes(line.text.trim()));
}

function toLines(text) {
  const lines = text.split('\n').map(text => ({text, fenced: false}));
  for (let start = 0; start < lines.length; start++) {
    const end = findClosingFence(lines, start);
    if (end === -1) continue;
    for (const line of lines.slice(start, end + 1)) line.fenced = true;
    start = end;
  }
  return lines;
}

function trimBlankLines(lines) {
  const start = lines.findIndex(line => !isBlank(line));
  const end = lines.findLastIndex(line => !isBlank(line));
  return start === -1 ? [] : lines.slice(start, end + 1);
}

// The sentence-case plugin rewrites headers before notes are built, so compare without case.
function headerKey(text) {
  const [, type, scope = '', bang = '', subject] = text.trim().match(HEADER) ?? [];
  return type && `${type}${scope}${bang}: ${subject.trim()}`.toLowerCase();
}

function overrideText(pullRequest) {
  const [, afterMarker = ''] = (pullRequest?.body ?? '').split('BEGIN_COMMIT_OVERRIDE');
  return afterMarker.split('END_COMMIT_OVERRIDE')[0].replaceAll('\r\n', '\n').trim();
}

function splitMessages(override) {
  const [first, ...parts] = override.split('BEGIN_NESTED_COMMIT');
  let outer = first;
  const nested = [];
  for (const part of parts) {
    const [message, ...rest] = part.split('END_NESTED_COMMIT');
    nested.push(message);
    outer += rest.join('END_NESTED_COMMIT');
  }
  return [...outer.split(COMMIT_BREAK), ...nested];
}

// release-please also makes entries of some footers shaped like commits, and only its parser
// knows which. One of another type, such as `Note: …`, never prints, so it stays in the body.
function footerCommitKeys(message, types, parseCommits) {
  const parsed = parseCommits([{sha: '', message, files: []}], {debug() {}});
  return new Set(
    parsed.filter(commit => types.has(commit.type.toLowerCase())).map(commit => headerKey(commit.message))
  );
}

function splitEntries(message, types, parseCommits) {
  const footerCommits = footerCommitKeys(message, types, parseCommits);
  const entries = [];
  for (const line of trimBlankLines(toLines(message))) {
    const key = line.fenced ? undefined : headerKey(line.text);
    if (entries.length === 0 || footerCommits.has(key)) {
      entries.push({key, lines: []});
    } else {
      entries.at(-1).lines.push(line);
    }
  }
  return entries;
}

// release-please prints a breaking change note itself, but only up to a blank line or footer.
function withoutBreakingChange(lines) {
  let inNote = false;
  return lines.filter(line => {
    if (line.fenced || isBlank(line)) inNote = false;
    else if (BREAKING_CHANGE.test(line.text)) inNote = true;
    else if (FOOTER.test(line.text)) inNote = false;
    return !inNote;
  });
}

function withoutTrailers(lines) {
  const isKnown = line => !line.fenced && (KNOWN_TRAILER.test(line.text) || ISSUE_TRAILER.test(line.text));
  const isTrailer = line => isKnown(line) || (!line.fenced && HYPHENATED_TRAILER.test(line.text));

  const trimmed = trimBlankLines(lines);
  const blockStart = trimmed.findLastIndex(line => !isTrailer(line)) + 1;
  // An unknown token alone, such as `Follow-up: …`, may be prose. Beside a known trailer it is not.
  if (!trimmed.slice(blockStart).some(isKnown)) return trimmed;
  return withoutTrailers(trimmed.slice(0, blockStart));
}

// release-please reads notes back from the release PR as HTML, even inside code: `<details>` crashes
// it and `Map<String>` mixes up packages. An entity would show literally in code; this does not.
function shieldHtml({text, fenced}) {
  const unwrapped = fenced ? text : text.replace(/<(https?:\/\/[^\s<>]+)>/g, '$1');
  return unwrapped.replace(/<(?=[a-z/!?])/gi, '<\u200b');
}

function renderBody(lines) {
  return withoutTrailers(withoutBreakingChange(lines))
    .map(line => (isBlank(line) ? '' : `  ${shieldHtml(line)}`))
    .join('\n');
}

function overrideBodies(pullRequest, types, parseCommits) {
  const bodies = new Map();
  for (const message of splitMessages(overrideText(pullRequest))) {
    for (const {key, lines} of splitEntries(message, types, parseCommits)) {
      bodies.set(key, [...(bodies.get(key) ?? []), renderBody(lines)]);
    }
  }
  return bodies;
}

// Every commit of a PR yields the whole override, so each sha consumes its own set of bodies.
function commitBodies(commits, types, parseCommits) {
  const remaining = new Map();
  return commits.map(({sha, message, pullRequest}) => {
    if (!remaining.has(sha)) remaining.set(sha, overrideBodies(pullRequest, types, parseCommits));
    return remaining.get(sha).get(headerKey(message))?.shift() ?? '';
  });
}

function withPullRequestNumber(commit) {
  const number = commit.pullRequest?.number;
  const {bareMessage} = commit;
  if (!number || new RegExp(`(?<![\\w/])#${number}(?!\\d)`).test(bareMessage)) return commit;

  const numbered = `${bareMessage} (#${number})`;
  // The note for a `!` commit is its title, so it gets the number too.
  const notes = commit.notes.map(note => (note.text === bareMessage ? {...note, text: numbered} : note));
  return {...commit, bareMessage: numbered, notes};
}

function withBodyBlock(mainTemplate) {
  const entry = '{{> commit root=@root}}\n';
  if (!mainTemplate.includes(entry)) {
    throw new Error('the changelog template has no commit entry to print bodies beneath');
  }
  const body = '{{#if header}}\n\n{{{header}}}\n{{#unless @last}}\n\n{{/unless}}\n{{/if}}\n';
  return mainTemplate.replace(entry, () => entry + body);
}

function readUpstreamTemplate() {
  const {resolve} = createRequire(require.resolve('release-please'));
  return readFile(resolve('conventional-changelog-conventionalcommits/templates/template.hbs'), 'utf8');
}

class BodyChangelogNotes {
  constructor(options) {
    this.options = options;
  }

  async buildNotes(commits, context) {
    const {DefaultChangelogNotes} = require('release-please/build/src/changelog-notes/default');
    const {parseConventionalCommits} = require('release-please/build/src/commit');

    const sections = context.changelogSections ?? [];
    const types = new Set([...COMMIT_TYPES, ...sections.map(section => section.type)]);
    const bodies = commitBodies(commits, types, parseConventionalCommits);

    const mainTemplate = withBodyBlock(this.options.mainTemplate ?? (await readUpstreamTemplate()));
    const notes = new DefaultChangelogNotes({...this.options, mainTemplate});
    // DefaultChangelogNotes blanks `body` but passes `message` to the template, as `header`.
    const entries = commits.map((commit, i) => ({...withPullRequestNumber(commit), message: bodies[i]}));
    return notes.buildNotes(entries, context);
  }
}

function parseInputs(core) {
  const optional = name => core.getInput(name) || undefined;
  const optionalBoolean = name => (core.getInput(name) ? core.getBooleanInput(name) : undefined);
  return {
    token: core.getInput('token', {required: true}),
    releaseType: optional('release-type'),
    path: optional('path'),
    repoUrl: core.getInput('repo-url') || process.env.GITHUB_REPOSITORY || '',
    targetBranch: optional('target-branch'),
    configFile: core.getInput('config-file') || DEFAULT_CONFIG_FILE,
    manifestFile: core.getInput('manifest-file') || DEFAULT_MANIFEST_FILE,
    apiUrl: core.getInput('github-api-url') || DEFAULT_API_URL,
    graphqlUrl: core.getInput('github-graphql-url').replace(/\/graphql$/, '') || DEFAULT_API_URL,
    proxyServer: optional('proxy-server'),
    skipGitHubRelease: optionalBoolean('skip-github-release'),
    skipGitHubPullRequest: optionalBoolean('skip-github-pull-request'),
    skipLabeling: optionalBoolean('skip-labeling'),
    fork: optionalBoolean('fork'),
    includeComponentInTag: optionalBoolean('include-component-in-tag'),
    changelogHost: core.getInput('changelog-host') || DEFAULT_SERVER_URL,
    versioningStrategy: optional('versioning-strategy'),
    releaseAs: optional('release-as'),
  };
}

function parseProxy(proxyServer) {
  if (!proxyServer) return undefined;
  const [host, port] = proxyServer.split(':');
  return {host, port: parseInt(port)};
}

function connect(GitHub, inputs) {
  const [owner, repo] = inputs.repoUrl.split('/');
  return GitHub.create({
    owner,
    repo,
    proxy: parseProxy(inputs.proxyServer),
    apiUrl: inputs.apiUrl,
    graphqlUrl: inputs.graphqlUrl,
    token: inputs.token,
    defaultBranch: inputs.targetBranch,
  });
}

function manifestFromInputs(Manifest, github, inputs) {
  return Manifest.fromConfig(
    github,
    github.repository.defaultBranch,
    {
      releaseType: inputs.releaseType,
      includeComponentInTag: inputs.includeComponentInTag,
      changelogHost: inputs.changelogHost,
      versioning: inputs.versioningStrategy,
      releaseAs: inputs.releaseAs,
    },
    {fork: inputs.fork, skipLabeling: inputs.skipLabeling},
    inputs.path
  );
}

async function manifestFromFiles(Manifest, github, inputs) {
  const {fork, skipLabeling, changelogHost} = inputs;
  const manifest = await Manifest.fromManifest(
    github,
    github.repository.defaultBranch,
    inputs.configFile,
    inputs.manifestFile,
    fork || skipLabeling ? {fork, skipLabeling} : {}
  );
  if (changelogHost !== DEFAULT_SERVER_URL) {
    for (const config of Object.values(manifest.repositoryConfig)) config.changelogHost = changelogHost;
  }
  return manifest;
}

function loadManifest(Manifest, github, inputs) {
  const load = inputs.releaseType ? manifestFromInputs : manifestFromFiles;
  return load(Manifest, github, inputs);
}

function setReleaseOutputs(core, results) {
  const releases = results.filter(release => release !== undefined);
  core.setOutput('releases_created', releases.length > 0);
  for (const release of releases) {
    const prefix = (release.path || '.') === '.' ? '' : `${release.path}--`;
    core.setOutput(`${prefix}release_created`, true);
    for (const [key, value] of Object.entries(release)) {
      core.setOutput(`${prefix}${OUTPUT_NAMES[key] ?? key}`, value);
    }
  }
  core.setOutput('paths_released', JSON.stringify(releases.map(release => release.path || '.')));
}

function setPullRequestOutputs(core, results) {
  const pullRequests = results.filter(pullRequest => pullRequest !== undefined);
  core.setOutput('prs_created', pullRequests.length > 0);
  if (pullRequests.length === 0) return;
  core.setOutput('pr', pullRequests[0]);
  core.setOutput('prs', JSON.stringify(pullRequests));
}

async function run(core, {GitHub, Manifest, VERSION, registerChangelogNotes}) {
  core.info(`Running release-please version: ${VERSION}`);
  registerChangelogNotes('default', options => new BodyChangelogNotes(options));

  const inputs = parseInputs(core);
  const github = await connect(GitHub, inputs);

  if (!inputs.skipGitHubRelease) {
    const manifest = await loadManifest(Manifest, github, inputs);
    setReleaseOutputs(core, await manifest.createReleases());
  }
  // Loaded afresh: creating releases changes what the next release PR should contain.
  if (!inputs.skipGitHubPullRequest) {
    const manifest = await loadManifest(Manifest, github, inputs);
    setPullRequestOutputs(core, await manifest.createPullRequests());
  }
}

function withoutCredentials(env) {
  const isCredential = name => /^(?:INPUT_|ACTIONS_)|^(?:GH|GITHUB)_TOKEN$/i.test(name);
  return Object.fromEntries(Object.entries(env).filter(([name]) => !isCredential(name)));
}

function installDependencies() {
  execSync('npm ci --ignore-scripts --omit=dev --no-audit --no-fund', {
    cwd: __dirname,
    env: withoutCredentials(process.env),
    stdio: 'inherit',
  });
}

function main() {
  installDependencies();
  const core = require('@actions/core');
  return run(core, require('release-please')).catch(err => {
    core.setFailed(`release-please failed: ${err.message}`);
  });
}

if (require.main === module) main();

module.exports = {BodyChangelogNotes, run, withoutCredentials};
