#!/usr/bin/env bash
# A script, because the factory's Claude grant matches one simple command, not a compound one.
set -euo pipefail
if [[ -z "${TEST_DATABASE_URL:-}" ]]; then
  pg_ctlcluster 18 main status || pg_ctlcluster 18 main start
fi
mkdir -p out app/out
engine_status=0
app_status=0
NODE_OPTIONS='--test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination=out/junit.xml' npm run check:engine || engine_status=$?
APP_TEST_JUNIT=out/junit.xml npm --prefix app run check || app_status=$?
if (( engine_status != 0 )); then
  exit "$engine_status"
fi
exit "$app_status"
