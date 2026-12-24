---
name: pr-changelog-entry
description: >
  Write the changelog entry for a pull request: a conventional commit title
  plus an explanatory body, in a collapsed BEGIN_COMMIT_OVERRIDE block in the
  PR description, which release-please prints in the changelog and GitHub
  release. Use when creating or editing a pull request in a repository that
  releases with chinmina's release-please workflow and the change needs more
  explanation than its title gives, such as a breaking change, a migration
  step, or a change in behaviour; when one PR needs several changelog entries;
  or when asked to add release notes or commit remarks to a PR.
compatibility: >
  Bodies are printed only in repositories whose release-please workflow calls
  chinmina/.github's release-please.yml or its release-please action, and not
  with "changelog-type": "github" or the ruby-yoshi release type. Editing an
  existing PR needs an authenticated gh CLI.
---

# PR changelog entry

release-please normally builds a changelog entry from the squash commit's
title. An override block in the PR description replaces that commit message,
and its body is printed beneath the entry.

## Decide whether to write one

Write one when a person upgrading needs to know something the title cannot
hold: what they must change, what now behaves differently, or why.

Skip it when the title is enough. Skip it too for types the changelog hides,
which by default are all except `feat`, `fix`, `perf` and `revert`, unless the
change is breaking.

## Write it

Add this at the end of the PR description, with the `<details>` tags outside
the markers:

```markdown
<details>
<summary>Changelog entry</summary>

BEGIN_COMMIT_OVERRIDE
fix: reject config files with unknown keys

A misspelt key was ignored, so the setting was silently off. Loading such a
file now fails and names the key.

- Remove any keys the error lists.
END_COMMIT_OVERRIDE

</details>
```

**Title.** The first line is a conventional commit title. It decides the
version bump in place of the PR title, so use the same type, scope and `!` as
the PR title. Leave out this PR's number: it is added for you. Include a number
only to refer to a different PR or issue on purpose, such as
`fix: restore the retry limit removed in #80`. This PR's number is still added.

**Body.** Leave a blank line after the title. Write for someone reading release
notes: the effect on them first, then the reason. Leave out how the code
changed, test details and review history. Paragraphs, lists and fenced code
work. HTML is printed as text, with an invisible character after the `<` of
anything tag-like, such as `Map<String>`. This applies in code too, so avoid it
in code that readers will copy.

**Breaking changes.** Put `!` in the title and end with a
`BREAKING CHANGE: <what to do>` footer. The footer is printed in its own section,
so do not repeat it in the body. Keep it to one paragraph: text after a blank
line is printed with the body instead.

### Several entries from one PR

Give each further entry its own nested block:

```markdown
BEGIN_COMMIT_OVERRIDE
feat: add a retry limit

Requests stop after five attempts.

BEGIN_NESTED_COMMIT
fix!: treat a timeout as an error

It was logged and ignored.
END_NESTED_COMMIT
END_COMMIT_OVERRIDE
```

## Mistakes that fail silently

release-please reports none of these. Check the finished description for each:

- [ ] The first line between the markers is a conventional commit title. With
      only remarks there, the change is missing from the changelog and does not
      count towards the version.
- [ ] No placeholder or comment is between the markers. An empty block is
      safe, and falls back to the squash commit.
- [ ] The description has one override block, and `BEGIN_COMMIT_OVERRIDE`
      appears nowhere before it. Only text after its first appearance is read.
- [ ] No body line starts like a commit title, such as `fix: …`. It can become
      a separate entry.

## Apply it to an existing PR

Read the current description first. Replace an existing block instead of
adding a second, and keep everything else:

```bash
gh pr view <NUMBER> --json body --jq .body > <FILE>
# edit <FILE>
gh pr edit <NUMBER> --body-file <FILE>
```

This also works after the PR is merged, until the release PR is merged. The
release PR picks up the edit the next time the release-please workflow runs, so
check that it has before merging it.
