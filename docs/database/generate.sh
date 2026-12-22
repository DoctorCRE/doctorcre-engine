#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
container=$(docker run -d --rm -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1::5432 postgres:18 -c max_locks_per_transaction=256)
trap 'docker stop "$container" >/dev/null' EXIT
until docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do sleep 1; done
{ printf 'create schema next; set search_path to next, public;\n'; cat schema/next.sql schema/add-ontology.sql schema/add-client-website-contents.sql schema/client-portal.sql; } | docker exec -i "$container" psql -U postgres -v ON_ERROR_STOP=1 >/dev/null
dsn='postgres://postgres@localhost:5432/postgres?sslmode=disable&search_path=next'
docker run --rm --network "container:$container" -v "$PWD:/work:ro" -w /work ghcr.io/k1low/tbls:v1.97.0 \
  out "$dsn" -c docs/database/.tbls.yml -t json --sort | node scripts/draw-database.ts

./node_modules/.bin/biome format --write docs/database/tables
