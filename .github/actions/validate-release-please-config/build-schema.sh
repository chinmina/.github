#!/bin/bash
#
# Writes the schema validate.sh checks against to $1: the config schema of the
# release-please that the release-please action beside this one pins, tightened
# by tighten-schema.jq. The fetch is data, not code; a failure fails the run
# rather than skipping validation.

set -euo pipefail

fetch() {
  curl --fail --silent --show-error --location --proto '=https' --retry 3 "$1"
}

main() {
  local out="$1"
  local dir
  dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  local version
  version="$(jq -er '.dependencies["release-please"]' "${dir}/../release-please/package.json")"

  fetch "https://raw.githubusercontent.com/googleapis/release-please/v${version}/schemas/config.json" \
    | jq -f "${dir}/tighten-schema.jq" >"${out}"
}

main "$@"
