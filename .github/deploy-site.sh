#!/usr/bin/env bash
set -euo pipefail

build=$1

[[ ${GITHUB_REF:-} == refs/heads/main && ${GITHUB_EVENT_NAME:-} == workflow_dispatch ]]
[[ $GITHUB_RUN_ID =~ ^[0-9]+$ && $GITHUB_RUN_ATTEMPT =~ ^[0-9]+$ ]]
[[ $RELEASE_TARGET =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]]
test -n "$RELEASE_SSH_KEY"
test -n "$RELEASE_KNOWN_HOSTS"
bash "$(dirname "$0")/check-artifacts.sh" "$GITHUB_SHA" "$build"

umask 077
auth=$(mktemp -d)
trap 'rm -rf "$auth"' EXIT
printf '%s\n' "$RELEASE_SSH_KEY" >"$auth/key"
printf '%s\n' "$RELEASE_KNOWN_HOSTS" >"$auth/known_hosts"
unset RELEASE_SSH_KEY RELEASE_KNOWN_HOSTS

# The private controller installs the selected site and runs its public checks.
# Controller diagnostics stay private.
if ! tar -C "$build" -cf - REVISION SHA256SUMS node.tar.gz |
  ssh -F /dev/null -T -i "$auth/key" -o IdentitiesOnly=yes -o BatchMode=yes \
    -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$auth/known_hosts" \
    -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
    -- "$RELEASE_TARGET" tf3-release-v2 hong-kong "$GITHUB_SHA" "$GITHUB_RUN_ID" "$GITHUB_RUN_ATTEMPT" \
    >"$auth/controller.log" 2>&1; then
  printf 'tf3map.top release failed. Check the private controller for run %s, attempt %s.\n' \
    "$GITHUB_RUN_ID" "$GITHUB_RUN_ATTEMPT" >&2
  exit 1
fi
