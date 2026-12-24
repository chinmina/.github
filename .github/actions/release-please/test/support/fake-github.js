'use strict';

const {createServer} = require('node:http');

const REPO = '/repos/acme/widget';
const sha = digit => String(digit).repeat(40);
const page = nodes => ({nodes, pageInfo: {hasNextPage: false, endCursor: null}});

function pullRequestNode({number, title = '', body = '', head = 'topic', labels = [], sha, files = []}) {
  return {
    number,
    title,
    body,
    baseRefName: 'main',
    headRefName: head,
    labels: {nodes: labels.map(name => ({name}))},
    mergeCommit: {oid: sha},
    files: page(files.map(path => ({path}))),
  };
}

function graphql({query}, repository) {
  const {commits = [], releases = []} = repository;
  if (query.includes('query pullRequestsSince')) {
    const nodes = commits.map(({sha, message, pullRequest}) => ({
      sha,
      message,
      author: {name: 'A', email: 'a@example.com', user: null},
      associatedPullRequests: {nodes: [pullRequestNode({...pullRequest, sha})]},
    }));
    return {ref: {target: {history: page(nodes)}}};
  }
  if (query.includes('query mergedPullRequests')) return {pullRequests: page([])};
  if (query.includes('query releases')) {
    return {
      releases: page(
        releases.map(({tag, sha}) => ({name: tag, tag: {name: tag}, tagCommit: {oid: sha}, url: '', description: ''}))
      ),
    };
  }
  throw new Error(`unexpected query: ${query}`);
}

function closedPullRequest({number, title, body, head, labels, sha}) {
  return {
    number,
    title,
    body,
    head: {ref: head},
    base: {ref: 'main'},
    labels: labels.map(name => ({name})),
    merged_at: '2026-01-01T00:00:00Z',
    merge_commit_sha: sha,
  };
}

function rest(method, url, body, repository) {
  const path = url.pathname;
  const {files, mergedPullRequests = []} = repository;
  const entries = Object.keys(files).map(path => ({path, type: 'blob', mode: '100644', sha: `blob:${path}`}));
  const pull = {number: 9, html_url: 'https://github.com/acme/widget/pull/9'};
  const routes = {
    [`GET ${REPO}`]: () => ({default_branch: 'main', name: 'widget', owner: {login: 'acme'}}),
    [`GET ${REPO}/tags`]: () => [],
    [`GET ${REPO}/pulls`]: () =>
      url.searchParams.get('state') === 'closed' ? mergedPullRequests.map(closedPullRequest) : [],
    [`GET ${REPO}/branches/main`]: () => ({name: 'main', commit: {sha: sha('e')}}),
    [`GET ${REPO}/git/ref/heads/main`]: () => ({ref: 'refs/heads/main', object: {sha: sha('e')}}),
    [`GET ${REPO}/git/trees/main`]: () => ({sha: 'tree', tree: entries, truncated: false}),
    [`GET ${REPO}/git/commits/${sha('e')}`]: () => ({sha: sha('e'), tree: {sha: 'tree'}}),
    [`POST ${REPO}/git/trees`]: () => ({sha: 'tree2'}),
    [`POST ${REPO}/git/commits`]: () => ({sha: sha('d')}),
    [`POST ${REPO}/git/refs`]: () => ({ref: body.ref, object: {sha: body.sha}}),
    [`PATCH ${REPO}/git/refs/heads/release-please--branches--main`]: () => ({object: {sha: body.sha}}),
    [`POST ${REPO}/pulls`]: () => ({...pull, title: body.title, body: body.body}),
    [`GET ${REPO}/pulls/9`]: () => ({
      ...pull,
      title: 'chore(main): release',
      body: '',
      head: {ref: 'release-please--branches--main'},
      base: {ref: 'main'},
      labels: [],
    }),
    [`POST ${REPO}/releases`]: () => ({
      id: 1,
      name: body.name,
      tag_name: body.tag_name,
      target_commitish: body.target_commitish,
      body: body.body,
      draft: Boolean(body.draft),
      html_url: `https://github.com/acme/widget/releases/tag/${body.tag_name}`,
      upload_url: `https://uploads.github.com/${body.tag_name}`,
    }),
  };
  const blob = decodeURIComponent(path).match(/\/git\/blobs\/blob:(.+)$/)?.[1];
  if (blob) return {content: Buffer.from(files[blob]).toString('base64'), encoding: 'base64', sha: `blob:${blob}`};
  if (/\/issues\/\d+\/comments$/.test(path)) return {html_url: ''};
  if (/\/issues\/\d+\/labels/.test(path)) return (body?.labels ?? []).map(name => ({name}));
  return routes[`${method} ${decodeURIComponent(path)}`]?.();
}

async function readJson(request) {
  const chunks = await Array.fromAsync(request);
  return chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
}

async function startFakeGitHub(repository) {
  const writes = [];
  const authorizations = new Set();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const body = await readJson(request);
    authorizations.add(request.headers.authorization);
    const isGraphql = url.pathname === '/graphql';
    if (request.method !== 'GET' && !isGraphql) writes.push({method: request.method, path: url.pathname, body});
    const result = isGraphql
      ? {data: {repository: graphql(body, repository)}}
      : rest(request.method, url, body, repository);
    response.writeHead(result ? 200 : 404, {'content-type': 'application/json'});
    response.end(JSON.stringify(result ?? {message: 'Not Found'}));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    writes,
    authorizations,
    close: () => new Promise(resolve => server.close(resolve).closeAllConnections()),
  };
}

module.exports = {REPO, sha, startFakeGitHub};
