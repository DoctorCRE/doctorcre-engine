# DoctorCRE

DoctorCRE is business-management software used by commercial real estate partners to run their practice.

See [the system docs](docs/system.md) for record ownership and the [App README](app/README.md) for frontend setup.

Run `npm ci` and `npm --prefix app ci` using the version in [`.node-version`](.node-version). The Engine check needs `psql` and a disposable PostgreSQL 18 server with `pgcrypto` and `pg_trgm`. Give concurrent checks separate servers to avoid sharing the connection limit. The test login must be able to create databases and extensions.

Run `npm run hooks:install` to enable Biome checks on staged files before each commit.

### Local check with Docker

Run from the worktree. Docker assigns a free loopback port and the subshell removes its container and data volume when it exits.

```sh
(
	set -eu
	postgres=$(docker run -d -p 127.0.0.1::5432 \
		-e POSTGRES_HOST_AUTH_METHOD=trust postgres:18 \
		-c max_locks_per_transaction=256)
	trap 'docker rm -f -v "$postgres" >/dev/null' EXIT
	trap 'exit 130' INT
	trap 'exit 143' TERM
	ready=false
	for attempt in $(seq 1 30); do
		if docker exec "$postgres" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then
			ready=true
			break
		fi
		sleep 1
	done
	if [ "$ready" != true ]; then
		docker logs "$postgres"
		exit 1
	fi
	TEST_DATABASE_URL="postgres://postgres@$(docker port "$postgres" 5432/tcp)/postgres" npm run check
)
```

The readiness probe uses TCP because the image's initialization server accepts
only Unix sockets. PostgreSQL's default of 64 locks runs out at default test
parallelism on 18 cores; 256 also holds with every test file running at once (#420).
See Docker's [port publishing documentation](https://docs.docker.com/engine/network/port-publishing/).

For a single check on an existing local throwaway server, `TEST_DATABASE_URL`
defaults to `postgres://postgres@127.0.0.1:5432/postgres`.
The loader accepts only loopback hosts without URL query parameters, creates a
random database, and drops it in `finally`. Never point it at a server with
business data.

Run `npm run test:migration` for legacy copy changes, `npm run test:compare` for comparison changes, or `npm run test:all` to include both sets in the Engine run.

For a catalog comparison, run `npm run schema:drift` with the disposable server above and an authorized read-only `SCHEMA_DATABASE_URL`. The tool compares catalogs without querying business rows.
