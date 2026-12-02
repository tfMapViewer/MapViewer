#!/usr/bin/env bash
set -euo pipefail
umask 077

build=$1
[[ ${GITHUB_REF:-} == refs/heads/main && ${GITHUB_EVENT_NAME:-} == workflow_dispatch ]]
[[ $CLOUDFLARE_RELEASE_ORIGIN =~ ^https://[a-z0-9.-]+$ ]]
domain=${CLOUDFLARE_RELEASE_ORIGIN#https://}
test -x "$WRANGLER_BIN"
test -n "$CLOUDFLARE_API_TOKEN"
test -n "$CLOUDFLARE_WORKER_CONFIG"
bash "$(dirname "$0")/check-artifacts.sh" "$GITHUB_SHA" "$build"

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
tar -xzf "$build/worker.tar.gz" -C "$scratch" --no-same-owner --no-same-permissions
printf '%s\n' "$CLOUDFLARE_WORKER_CONFIG" > "$scratch/wrangler.json"
unset CLOUDFLARE_WORKER_CONFIG
export WRANGLER_SEND_METRICS=false

wrangler() {
  local phase=$1
  shift
  if ! "$WRANGLER_BIN" "$@" --config "$scratch/wrangler.json" >"$scratch/wrangler.log" 2>&1; then
    printf '%s Wrangler %s failed.\n' "$domain" "$phase" >&2
    LC_ALL=C grep -Eo '\[code: [0-9]+\]' "$scratch/wrangler.log" | sort -u >&2 || true
    return 1
  fi
}

WRANGLER_OUTPUT_FILE_PATH="$scratch/upload.jsonl" wrangler upload versions upload --no-bundle \
  --tag "main-$GITHUB_SHA" --message "main $GITHUB_SHA"
version=$(node --input-type=module - "$scratch/upload.jsonl" <<'JS'
import { readFileSync } from 'node:fs';

const entries = readFileSync(process.argv[2], 'utf8').trim().split('\n').map(line => JSON.parse(line));
const version = entries.find(entry => entry.type === 'version-upload')?.version_id;
if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(version ?? '')) process.exit(1);
console.log(version);
JS
)
wrangler deploy versions deploy "$version@100%" --yes --message "main $GITHUB_SHA"
printf '%s Worker version: `%s`\n' "$domain" "$version" >> "$GITHUB_STEP_SUMMARY"

curl -fsS --retry 3 --retry-all-errors --max-time 15 "$CLOUDFLARE_RELEASE_ORIGIN/healthz" |
  node -e 'if (JSON.parse(require("node:fs").readFileSync(0, "utf8")).ok !== true) process.exit(1)'
asset=$(node -e 'const html = require("node:fs").readFileSync(process.argv[1], "utf8"); const match = html.match(/<script[^>]+src="(\/bundle\/[\w.-]+\.js)"/); if (!match) process.exit(1); console.log(match[1]);' "$scratch/assets/app-shell.en.html")
curl -fsS --retry 3 --retry-all-errors --max-time 15 "$CLOUDFLARE_RELEASE_ORIGIN$asset" |
  cmp - "$scratch/assets$asset"
