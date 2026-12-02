#!/usr/bin/env bash
set -euo pipefail
umask 022
output=$1
sha=$2
[[ $sha =~ ^[0-9a-f]{40}$ && $(git rev-parse HEAD) == "$sha" ]]
git diff --quiet HEAD --
mkdir -p "$output"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
git archive "$sha" package.json server public | tar -x -C "$scratch"
mkdir -p "$scratch/dist"
cp -a dist/client "$scratch/dist/client"
cp -a dist/node "$scratch/dist/node"
test -s "$scratch/dist/client/index.html"
test -s "$scratch/dist/node/shared/mapdata.js"
test -s dist/cloudflare/worker.mjs
test -s dist/cloudflare/assets/app-shell.en.html
epoch=$(git show -s --format=%ct "$sha")
archive() {
  local folder=$1
  shift
  LC_ALL=C tar --sort=name --mtime="@$epoch" --owner=0 --group=0 --numeric-owner \
    -C "$folder" -cf - "$@" | gzip -n
}
archive "$scratch" package.json server public dist >"$output/node.tar.gz"
archive dist/cloudflare worker.mjs assets >"$output/worker.tar.gz"
(
  cd "$output"
  printf '%s\n' "$sha" >REVISION
  sha256sum REVISION node.tar.gz worker.tar.gz >SHA256SUMS
)
