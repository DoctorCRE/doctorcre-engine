#!/usr/bin/env bash
# A script, because the factory's Claude grant matches one simple command, not a compound one.
set -euo pipefail
if [[ -z "${TEST_DATABASE_URL:-}" ]]; then
  pg_ctlcluster 18 main status || pg_ctlcluster 18 main start
fi
mkdir -p out app/out
# Each package runs Node from its own directory, so the report paths stay distinct.
export NODE_OPTIONS='--test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination=out/junit.xml'
exec npm run check
