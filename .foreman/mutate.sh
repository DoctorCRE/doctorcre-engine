#!/usr/bin/env bash
set -euo pipefail
pg_ctlcluster 18 main status || pg_ctlcluster 18 main start
exec node .foreman/mutate.ts "$@"
