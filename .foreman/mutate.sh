#!/usr/bin/env bash
set -euo pipefail
[[ -n "${TEST_DATABASE_URL:-}" ]] || pg_ctlcluster 18 main status >/dev/null 2>&1 || pg_ctlcluster 18 main start >/dev/null 2>&1 || {
  echo 'Failed to start PostgreSQL cluster.' >&2
  exit 126
}
exec node .foreman/mutate.ts "$@"
