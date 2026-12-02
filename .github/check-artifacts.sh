#!/usr/bin/env bash
set -euo pipefail
revision=$1
cd "$2"
[[ $revision =~ ^[0-9a-f]{40}$ && $(cat REVISION) == "$revision" ]]
[[ $(wc -l <SHA256SUMS) == 3 ]]
for file in REVISION node.tar.gz worker.tar.gz; do
  grep -Eq "^[0-9a-f]{64}  ${file//./\\.}$" SHA256SUMS
done
sha256sum --check --strict SHA256SUMS
