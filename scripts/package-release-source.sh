#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "usage: $0 <output-tar-gz>" >&2
  exit 64
fi

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
commit="$(node "$repo_root/scripts/release.mjs" begin)"
mkdir -p "$(dirname "$1")"
output_path="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
archive="$(mktemp "${output_path}.XXXXXX")"
trap 'rm -f "$archive"' EXIT

# Use the verified tree, never the working directory with ignored signing files and local data.
(cd "$repo_root" && git archive --format=tar.gz "$commit") > "$archive"
if ! tar -tzf "$archive" | awk '
  /(^|\/)(\._[^\/]*|\.DS_Store|__MACOSX|\.env|keystore\.properties|[^\/]*\.(jks|keystore))(\/|$)/ { unsafe = 1 }
  END { exit unsafe }
'; then
  echo "refusing invalid release archive or local metadata and secrets" >&2
  exit 1
fi
mv "$archive" "$output_path"
echo "created release archive from $commit: $output_path"
