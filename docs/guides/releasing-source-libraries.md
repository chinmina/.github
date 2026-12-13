# Releasing source libraries

This guide connects a source-distributed library repository (using a Go library as the example) to the shared release pipeline using [`library-release.yml`](../reference/reusable-workflows.md#library-releaseyml). When you finish, merging a Release PR runs your test suite, packages deterministic source archives, attests them, and publishes an immutable GitHub Release.

Read the [release pipeline overview](release-pipeline-overview.md) first if the pipeline is new to you. For CLI tools, binaries, container images, or npm packages built with GoReleaser, follow [Releasing tools with GoReleaser](releasing-with-goreleaser.md) instead.

## Before you start

### Decisions

Make these decisions first. Later steps are labelled with the choice they depend on.

| Decision | Options | Guidance |
| -------- | ------- | -------- |
| Token source | `app` or `octo-sts` | Use `app`, the chinmina standard: a release GitHub App whose credentials are stored as secrets in the `automation` environment. Use `octo-sts` when the owner runs octo-sts and publishes trust policies for `release-please-<REPO>` and `release-<REPO>`. |
| Verification recipe | `tests` (default) or another `justfile` recipe | Keep `tests` for new repositories. Set `just-target` in `.github/workflows/release.yml` when an existing `justfile` uses another name such as `test`. |
| Existing release automation | none, or replace it | If the repository already releases another way, remove the old workflow in the same pull request that adds the new callers. |

### Placeholders

Substitute these values everywhere they appear in commands and files.

| Placeholder | Meaning | Example |
| ----------- | ------- | ------- |
| `<OWNER>` | GitHub organisation or user that owns the repository | `chinmina` |
| `<REPO>` | Repository name | `iamcacheauth` |
| `<DEFAULT_BRANCH>` | Default branch | `main` |
| `<CLIENT_ID>` | Client ID of the release GitHub App | |
| `<KEY_FILE>` | Path to the release GitHub App's private key file | |
| `<APP_ID>` | Numeric ID of the App that mints tokens: the release App, or the octo-sts App | |
| `<RULESET_ID>` | ID of the tag ruleset, found in [step 4](#4-let-the-release-tag-through) | |

### Local tools

- [GitHub CLI][gh-cli] (`gh`), signed in with admin access to `<OWNER>/<REPO>`
- [mise][mise-site]
- `jq`

## 1. Prepare the owner

These settings apply to every repository of the owner. Skip any that a previous repository has already set up.

1. Confirm the repository can use actions from `chinmina/*`.

   ```sh
   gh api "repos/<OWNER>/<REPO>/actions/permissions" --jq .allowed_actions
   ```

   `all` needs no change. For `selected`, check the allowed patterns include `chinmina/*`:

   ```sh
   gh api "repos/<OWNER>/<REPO>/actions/permissions/selected-actions" --jq .patterns_allowed
   ```

   If they do not, add `chinmina/*` under the owner's **Settings → Actions → General**.

2. **`app` only.** Install the release GitHub App on `<REPO>` with `contents: write` and `pull_requests: write`.

   For an organisation, confirm the installation:

   ```sh
   gh api "orgs/<OWNER>/installations" \
     --jq '.installations[] | select(.app_id == <APP_ID>) | .repository_selection'
   ```

   The output is `all` or `selected`. For `selected`, and for a user account, open the App's **Configure** page under the owner's **Settings → GitHub Apps** and confirm `<REPO>` is listed.

3. **`octo-sts` only.** Confirm with the owner that the octo-sts App can access `<REPO>`, and that trust policies exist for `release-please-<REPO>` and `release-<REPO>`.

## 2. Create the environments

The workflows run in the `automation` and `release` environments. Create both with their deployment policies before the first run.

1. Create `automation`, limited to the default branch.

   ```sh
   gh api --method PUT "repos/<OWNER>/<REPO>/environments/automation" \
     -F 'deployment_branch_policy[protected_branches]=false' \
     -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api --method POST "repos/<OWNER>/<REPO>/environments/automation/deployment-branch-policies" \
     -f 'name=<DEFAULT_BRANCH>' -f 'type=branch'
   ```

2. Create `release`, limited to `v*` tags. The policy needs both `name=v*` and `type=tag`.

   ```sh
   gh api --method PUT "repos/<OWNER>/<REPO>/environments/release" \
     -F 'deployment_branch_policy[protected_branches]=false' \
     -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api --method POST "repos/<OWNER>/<REPO>/environments/release/deployment-branch-policies" \
     -f 'name=v*' -f 'type=tag'
   ```

3. Confirm both policies.

   ```sh
   for env in automation release; do
     gh api "repos/<OWNER>/<REPO>/environments/${env}/deployment-branch-policies" \
       --jq ".branch_policies[] | \"${env}: \(.type) \(.name)\""
   done
   ```

   Expected output:

   ```text
   automation: branch <DEFAULT_BRANCH>
   release: tag v*
   ```

## 3. Store the App credentials

`release-please.yml` uses the release GitHub App in `automation` so the tag it creates triggers `release.yml`. `library-release.yml` writes only to `<REPO>` via `github.token`, so the `release` environment holds no secrets.

**`octo-sts` only.** Skip to [step 4](#4-let-the-release-tag-through). Both environments hold no secrets.

1. Store both credentials in `automation`.

   ```sh
   gh secret set RELEASE_PLEASE_CLIENT_ID --repo "<OWNER>/<REPO>" --env automation --body "<CLIENT_ID>"
   gh secret set RELEASE_PLEASE_APP_PRIVATE_KEY --repo "<OWNER>/<REPO>" --env automation < "<KEY_FILE>"
   ```

2. Confirm both secrets exist in `automation`.

   ```sh
   gh secret list --repo "<OWNER>/<REPO>" --env automation --json name --jq '.[].name'
   ```

   The output lists `RELEASE_PLEASE_APP_PRIVATE_KEY` and `RELEASE_PLEASE_CLIENT_ID`.

## 4. Let the release tag through

`release-please` creates the `v*` tag with the minted token. A ruleset that restricts tag creation blocks it unless the token-minting App can bypass that ruleset.

1. List the repository's rulesets.

   ```sh
   gh api "repos/<OWNER>/<REPO>/rulesets" --jq '.[] | [.id, .target, .name] | @tsv'
   ```

   If no ruleset has target `tag`, skip to [step 5](#5-make-releases-immutable).

2. Save the tag ruleset that restricts creation. `<RULESET_ID>` is its ID from the list.

   ```sh
   gh api "repos/<OWNER>/<REPO>/rulesets/<RULESET_ID>" > ruleset.json
   ```

3. Add the App as a bypass actor. `<APP_ID>` is the release App's numeric ID, or the octo-sts App's ID on `octo-sts`.

   ```sh
   jq --argjson app "<APP_ID>" \
     '{name, target, enforcement, conditions, rules,
       bypass_actors: ((.bypass_actors // []) + [{actor_type: "Integration", actor_id: $app, bypass_mode: "always"}])}' \
     ruleset.json > ruleset-updated.json
   gh api --method PUT "repos/<OWNER>/<REPO>/rulesets/<RULESET_ID>" --input ruleset-updated.json
   ```

4. Confirm the bypass.

   ```sh
   gh api "repos/<OWNER>/<REPO>/rulesets/<RULESET_ID>" --jq '.bypass_actors'
   ```

   The output includes `{"actor_id":<APP_ID>,"actor_type":"Integration","bypass_mode":"always"}`.

## 5. Make releases immutable

An immutable release locks its uploaded assets and tag once published. `library-release.yml` uploads deterministic `git archive` bundles and `checksums.txt`, then attests them before publishing. Every uploaded asset becomes verifiable with both `gh attestation verify` and `gh release verify-asset`.

1. Enable immutable releases for the repository.

   ```sh
   gh api --method PUT "repos/<OWNER>/<REPO>/immutable-releases"
   ```

2. Confirm the setting.

   ```sh
   gh api "repos/<OWNER>/<REPO>/immutable-releases"
   ```

   The output shows `"enabled":true`.

## 6. Declare the toolchain and tests

`library-release.yml` requires `just` in `mise.toml` (or `.mise.toml`), and sets up Go, Bun, and Node automatically when declared. List any additional test linters in `extra-mise-tools` on the workflow call if your verification recipe uses them.

1. Create or update `mise.toml` (or `.mise.toml`) at the repository root.

   ```toml
   # mise.toml
   [tools]
   go = "1.27.5"
   just = "1.59.0"
   ```

2. Create or update `justfile` with a `tests` recipe.

   ```just
   # justfile
   tests:
     go test ./...
   ```

3. Install the tools and run the recipe locally.

   ```sh
   mise install
   mise exec -- just tests
   ```

   The tests pass and exit 0.

## 7. Configure release-please

1. Create `release-please-config.json`.

   ```json
   {
     "$schema": "https://raw.githubusercontent.com/googleapis/release-please/main/schemas/config.json",
     "release-type": "go",
     "include-component-in-tag": false,
     "draft": true,
     "force-tag-creation": true,
     "pull-request-header": "Automated release prepared by Release Please. Changes since the previous release are listed below.\n",
     "pull-request-footer": "Generated from Conventional Commits since the previous release.",
     "packages": {
       ".": {
         "initial-version": "0.1.0"
       }
     }
   }
   ```

   Keep `draft`, `force-tag-creation`, and `include-component-in-tag` as shown. `release-please.yml` fails the run without the first two, and `include-component-in-tag: false` keeps tags in the `v1.2.3` form the Go module proxy expects.

2. Create `.release-please-manifest.json`. `0.0.0` marks the repository as unreleased, so the first release uses `initial-version`.

   ```json
   {
     ".": "0.0.0"
   }
   ```

   For a repository with earlier releases, set the latest released version instead and remove `initial-version`.

## 8. Add the caller workflows

Each caller sets `permissions: {}` at the workflow level and grants permissions on the calling job only.

1. Create `.github/workflows/release-please.yml`.

   **`app` only.** Pass both App secrets by name:

   ```yaml
   # .github/workflows/release-please.yml
   name: release-please

   on:
     push:
       branches: [<DEFAULT_BRANCH>]

   permissions: {}

   jobs:
     release-please:
       permissions:
         contents: read # read the release-please config
         id-token: write # declared by the reusable job on every token source
       uses: chinmina/.github/.github/workflows/release-please.yml@verified-actions
       with:
         token-source: app
       secrets:
         RELEASE_PLEASE_CLIENT_ID: ${{ secrets.RELEASE_PLEASE_CLIENT_ID }}
         RELEASE_PLEASE_APP_PRIVATE_KEY: ${{ secrets.RELEASE_PLEASE_APP_PRIVATE_KEY }}
   ```

   **`octo-sts` only.** Set `token-source: octo-sts` and omit `secrets:`:

   ```yaml
   # .github/workflows/release-please.yml
   name: release-please

   on:
     push:
       branches: [<DEFAULT_BRANCH>]

   permissions: {}

   jobs:
     release-please:
       permissions:
         contents: read # read the release-please config
         id-token: write # octo-sts token exchange
       uses: chinmina/.github/.github/workflows/release-please.yml@verified-actions
       with:
         token-source: octo-sts
   ```

2. Create `.github/workflows/release.yml`. Keep the `with:` block concise: omit `just-target` when your recipe is `tests`, and omit `secrets:` on both token sources.

   **`app` only.**

   ```yaml
   # .github/workflows/release.yml
   name: release

   on:
     push:
       tags: ["v*"]

   permissions: {}

   jobs:
     release:
       permissions:
         contents: write # upload source archives and publish the release
         id-token: write # keyless attestation
         attestations: write # record build provenance
       uses: chinmina/.github/.github/workflows/library-release.yml@verified-actions
       with:
         token-source: app
   ```

   **`octo-sts` only.** Pass `just-target` if your `justfile` uses another recipe name such as `test`:

   ```yaml
   # .github/workflows/release.yml
   name: release

   on:
     push:
       tags: ["v*"]

   permissions: {}

   jobs:
     release:
       permissions:
         contents: write # upload source archives and publish the release
         id-token: write # octo-sts token exchange and keyless attestation
         attestations: write # record build provenance
       uses: chinmina/.github/.github/workflows/library-release.yml@verified-actions
       with:
         token-source: octo-sts
         just-target: test
   ```

3. Create `.github/workflows/pr-title.yml`.

   ```yaml
   # .github/workflows/pr-title.yml
   name: PR title

   on:
     pull_request:
       types: [opened, edited, reopened, synchronize]

   permissions: {}

   jobs:
     conventional-pr-title:
       permissions:
         pull-requests: read # read the PR title
       uses: chinmina/.github/.github/workflows/conventional-pr-title.yml@verified-actions
   ```

[Reusable workflows](../reference/reusable-workflows.md#library-releaseyml) lists every input.

## 9. Document release verification

Add a `## Verifying releases` section to the repository's `README.md` so users verify the uploaded source archives rather than GitHub's dynamic `Source code` links.

````markdown
## Verifying releases

Each GitHub Release attaches deterministic `<REPO>-1.2.3.tar.gz` and
`<REPO>-1.2.3.zip` source archives, `checksums.txt`, and a
[build provenance attestation](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations/using-artifact-attestations-to-establish-provenance-for-builds)
created with [Sigstore](https://www.sigstore.dev/) keyless signing. Verify the
uploaded archive asset rather than GitHub's auto-generated `Source code` links,
which are dynamic endpoints outside the release's immutable asset set.

Verify a downloaded source archive with the [GitHub CLI](https://cli.github.com/) (2.49.0 or later):

```sh
gh release download v1.2.3 --repo <OWNER>/<REPO> --pattern '<REPO>-1.2.3.tar.gz'
gh attestation verify <REPO>-1.2.3.tar.gz --repo <OWNER>/<REPO> \
  --signer-workflow chinmina/.github/.github/workflows/library-release.yml
```

Verify the immutable release asset attestation (GitHub CLI 2.81.0 or later):

```sh
gh release verify-asset v1.2.3 <REPO>-1.2.3.tar.gz --repo <OWNER>/<REPO>
```
````

## 10. Check before the first release

Lint the caller workflows from the repository root before pushing.

```sh
mise exec actionlint@1.7.12 -- actionlint
mise exec zizmor@1.33.1 -- zizmor .github/workflows
```

Both report no findings.

## 11. Run the first release

1. Merge the pull request that adds the files above, with a Conventional Commit title such as `feat: add release pipeline`.

2. Wait for the `release-please` run, then confirm the Release PR exists.

   ```sh
   gh pr list --repo "<OWNER>/<REPO>" --label "autorelease: pending"
   ```

3. Merge the Release PR. `release-please` creates the draft release and the `v0.1.0` tag, and its `Verify release tag` step passes.

4. Wait for the `release` run on the tag to finish, then confirm the release is published with its assets.

   ```sh
   gh release view v0.1.0 --repo "<OWNER>/<REPO>" --json isDraft,isImmutable,assets \
     --jq '"draft: \(.isDraft)", "immutable: \(.isImmutable)", (.assets[].name)'
   ```

   Expected output:

   ```text
   draft: false
   immutable: true
   <REPO>-0.1.0.tar.gz
   <REPO>-0.1.0.zip
   checksums.txt
   ```

5. Verify the source archive's build provenance and immutable release attestation.

   ```sh
   gh release download v0.1.0 --repo "<OWNER>/<REPO>" --pattern '<REPO>-0.1.0.tar.gz'
   gh attestation verify <REPO>-0.1.0.tar.gz --repo "<OWNER>/<REPO>" \
     --signer-workflow chinmina/.github/.github/workflows/library-release.yml
   gh release verify-asset v0.1.0 <REPO>-0.1.0.tar.gz --repo "<OWNER>/<REPO>"
   ```

   Both commands print `✓ Verification succeeded!` and exit 0.

If a step fails, find the symptom in [Troubleshooting](../reference/troubleshooting.md).

[gh-cli]: https://cli.github.com/
[mise-site]: https://mise.jdx.dev/
