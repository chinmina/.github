# release-please

[`googleapis/release-please-action`](https://github.com/googleapis/release-please-action), with two differences:

- The body of a commit written in a pull request's `BEGIN_COMMIT_OVERRIDE` block is printed beneath its changelog entry.
- An entry whose title does not mention its pull request gets the number added. GitHub puts it in squash commit titles, and an override replaces those.

The [`pr-changelog-entry`](../../../skills/pr-changelog-entry/SKILL.md) skill covers writing an override.

```text
BEGIN_COMMIT_OVERRIDE
fix: rename X to Y

X clashed with the built-in of the same name.

- Existing configs keep working.
END_COMMIT_OVERRIDE
```

```markdown
### Bug Fixes

* rename X to Y ([#93](…)) ([abcdef1](…))

  X clashed with the built-in of the same name.

  - Existing configs keep working.
```

Inputs, defaults and outputs are those of the official action, including the `<path>--release_created` outputs of multi-package repositories. See its [README](https://github.com/googleapis/release-please-action#readme) for what they mean.

## Usage

```yaml
- uses: chinmina/.github/.github/actions/release-please@verified-actions
  id: release
  with:
    token: ${{ steps.app-token.outputs.token }}
```

The runner needs `npm` on its `PATH` and access to the npm registry. GitHub-hosted runners have both.

## What is printed

- Only bodies from override blocks. A body in the squash commit message alone is not available when the notes are built.
- Nested commits (`BEGIN_NESTED_COMMIT`) and several commits in one override each keep their own body.
- Trailing Git trailers (`Co-Authored-By:`, `Refs: #12`) are removed. Prose such as `Note: do this` stays.
- A `BREAKING CHANGE:` note appears only in its own section. release-please ends that note at the first blank line, so text after it stays in the body.
- HTML is shown as text, because release-please would parse it when it reads the notes back. A zero-width space goes after the `<` of anything tag-like, including in code, so code copied from a changelog such as `Map<String>` contains one.

Bodies are not printed with `"changelog-type": "github"`, or for the `ruby-yoshi` release type, which rewrites commit headers.

release-please drops a commit it cannot parse, with only a debug message. Check the release PR for the entry.

## How it works

[`index.js`](index.js) registers its own `default` changelog notes builder, which adds bodies to release-please's template and leaves sorting, sections and links to release-please.

It is a JavaScript action because a composite action can only declare fixed outputs. It has no bundle: `index.js` first runs `npm ci --ignore-scripts` against the committed lockfile, without the job's tokens in the environment. That keeps the dependencies reviewable and lets Renovate update them, at the cost of a registry download on each run.

## Updating release-please

`package.json` pins `release-please`, and Renovate updates it. [`validate-release-please-config`](../validate-release-please-config/) builds its schema from the same pin, so the config check always matches the version that runs.

## Tests

```sh
npm ci --ignore-scripts
npm test
```

They need Node 24 and network access, and run against a local fake of the GitHub API.
