#!/usr/bin/env sh
set -eu
target=${1:?Usage: wait-for.sh host:port [timeout-seconds]}
limit=${2:-60}
host=${target%:*}
port=${target##*:}
while [ "$limit" -gt 0 ]; do
  if (echo >"/dev/tcp/$host/$port") >/dev/null 2>&1; then exit 0; fi
  limit=$((limit - 1))
  sleep 1
done
echo "Timed out waiting for $target" >&2
exit 1
