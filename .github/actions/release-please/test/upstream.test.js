'use strict';

// Fails when release-please.yml moves its release-please-action pin and this action has not followed.

const assert = require('node:assert/strict');
const {readFile} = require('node:fs/promises');
const {join} = require('node:path');
const {before, test} = require('node:test');
const yaml = require('js-yaml');
const {dependencies} = require('../package.json');

const WORKFLOW = join(__dirname, '../../../workflows/release-please.yml');
let upstreamUrl;

before(async () => {
  const pin = (await readFile(WORKFLOW, 'utf8')).match(/googleapis\/release-please-action@([0-9a-f]{40})/);
  assert.ok(pin, `no SHA-pinned googleapis/release-please-action in ${WORKFLOW}`);
  upstreamUrl = `https://raw.githubusercontent.com/googleapis/release-please-action/${pin[1]}`;
});

async function fetchUpstream(path) {
  const response = await fetch(`${upstreamUrl}/${path}`);
  assert.ok(response.ok, `${response.status} fetching ${path}`);
  return response.text();
}

test('runs the release-please version that the official action runs', async () => {
  // Read from the bundle: v5.0.2 was released with a lockfile newer than its bundle.
  const [, bundled] = (await fetchUpstream('dist/index.js')).match(/^exports\.VERSION = '([^']+)';$/m);
  assert.equal(dependencies['release-please'], bundled);
});

test('declares the inputs and defaults of the official action', async () => {
  const ours = yaml.load(await readFile(join(__dirname, '../action.yml'), 'utf8'));
  const theirs = yaml.load(await fetchUpstream('action.yml'));
  assert.deepEqual(ours.inputs, theirs.inputs);
});
