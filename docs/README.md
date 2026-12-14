# Documentation

Documentation for the shared automation in `chinmina/.github`. Guides walk through a task from start to finish. Reference pages describe inputs, configuration, and behaviour for lookup.

Pages are written for people and for coding agents. Guides are ordered steps with complete snippets and a check after each change. The [`docs` skill](../skills/docs/SKILL.md) defines the conventions.

## Guides

| Guide | Covers |
| ----- | ------ |
| [Release pipeline overview](guides/release-pipeline-overview.md) | How a release moves from commit to publication, token sources, and workflows |
| [Releasing tools with GoReleaser](guides/releasing-with-goreleaser.md) | Connecting a Go or Bun CLI tool (binaries, `install.sh`, Homebrew, Nix) via `goreleaser-release.yml` |
| [Releasing source libraries](guides/releasing-source-libraries.md) | Connecting a source-distributed library with no binary build (`just` tests, attested source archives) via `library-release.yml` |
| [Setting up package repositories](guides/setting-up-package-repositories.md) | Creating the owner's `homebrew-tap` and `nixpkgs` repositories |
| [Publishing to npm](guides/publishing-to-npm.md) | Adding the npm channel with trusted publishing |
| [Publishing container images](guides/publishing-container-images.md) | Adding a signed container image built by goreleaser |

## Reference

| Page | Describes |
| ---- | --------- |
| [Reusable workflows](reference/reusable-workflows.md) | Inputs, secrets, permissions, and steps of each reusable workflow |
| [Repository configuration](reference/repository-configuration.md) | What a consuming repository must provide: callers, environments, release-please, goreleaser, mise, and binstaller |
| [Composite actions](reference/composite-actions.md) | The actions behind the workflows |
| [Troubleshooting](reference/troubleshooting.md) | Symptoms, causes, and fixes |
| [shed worked example](reference/shed/) | The reference implementation for a CLI tool |
