---
name: verify-engine
description: Verify a DoctorCRE engine change offline with the engine's existing check and tests, keep the evidence, and report what was not proved.
---

# Verify the DoctorCRE engine

Run from the root of an isolated checkout at the head under test. Use only the commands below, the repo's existing tests, and the direct requests and SQL needed for Drive. Do not add a launcher, harness, script or throwaway test.

## Launch

In Foreman's attempt container, the image and setup in `.foreman/contract.yaml` have already run. Setup leaves no server running: it creates the PostgreSQL 18 cluster (trust auth, `max_locks_per_transaction=256` for #420), loads `engine_verify` and stops it. The check and start bring it up with `pg_ctlcluster 18 main start`, after which it answers at the default `TEST_DATABASE_URL` (`postgres://postgres@127.0.0.1:5432/postgres`). The locked dependencies are installed. The `engine_verify` database holds the engine schema and the partner sign-in tables. The network is gone once setup ends.

Elsewhere, use the Node version in `.node-version` and `psql`, and run `npm ci`. Database tests need a local, disposable PostgreSQL 18 server with `pgcrypto` and `pg_trgm`. With the `postgres:18` image already pulled, use the README's Docker block: it starts a server with `max_locks_per_transaction=256`, runs the check against it, and removes it on exit. Otherwise use a server already on loopback and set `TEST_DATABASE_URL` to it. The loader accepts only a loopback host, makes a random database and drops it afterwards. Never point it at a server holding business data, and never use a Neon or production URL.

## Doctor

The server must answer, not just listen:

```sh
psql -X -Atq "${TEST_DATABASE_URL:-postgres://postgres@127.0.0.1:5432/postgres}" -c "select 1"
```

If no server can start (no Docker image cached and no network), say so and report every database test as not run.

## Start

Start PostgreSQL as in the contract. Export a fresh local `PARTNER_AUTH_SECRET` for the run. Insert the drive requests at the comment and run the whole block under `sh`. Set `PORT` only when 8787 is occupied. The block uses Perl's `setsid` on macOS and Foreman to give Wrangler and its children their own process group.

```sh
(
  set +m
  port=${PORT:-8787}
  health="https://127.0.0.1:$port/health"
  probe() { curl -q --noproxy '*' --max-time 1 -ks "$@" "$health"; }
  port_closed() {
    status=0
    probe -o /dev/null || status=$?
    [ "$status" -eq 7 ]
  }
  stop_worker() {
    kill -TERM "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || :
    for second in 1 2 3 4 5; do
      kill -0 "-$pid" 2>/dev/null || break
      sleep 1
    done
    kill -KILL "-$pid" 2>/dev/null || :
    for attempt in 1 2 3; do
      port_closed && return 0
      sleep 1
    done
    printf 'Worker port %s did not close\n' "$port" >&2
    exit 1
  }
  port_closed || { printf 'Worker port %s is unavailable\n' "$port" >&2; exit 1; }
  database=postgres://postgres:trust@127.0.0.1:5432/engine_verify
  CLOUDFLARE_INCLUDE_PROCESS_ENV=true \
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_DATABASE="$database" \
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_DATABASE_WRITER="$database" \
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_PARTNER_AUTH_DATABASE="$database" \
  perl -MPOSIX -e 'POSIX::setsid() > 0 or die "setsid: $!"; exec @ARGV or die "exec: $!"' \
    node_modules/.bin/wrangler dev --local --ip 127.0.0.1 --port "$port" --local-protocol https \
    --var PARTNER_APP_ORIGIN:https://127.0.0.1:8787 &
  pid=$!
  trap 'stop_worker' 0
  trap 'exit 1' HUP INT TERM
  attempt=1
  until probe -f; do
    if [ "$attempt" -eq 60 ]; then
      printf 'Worker health check failed on port %s\n' "$port" >&2
      exit 1
    fi
    sleep 1
    attempt=$((attempt + 1))
  done
  # Run the drive requests here.
)
```

Each health request has one second to complete. If all 60 attempts fail, the block skips the drive and stops the process group. Cleanup gives TERM up to five seconds before KILL and requires curl to report that it could not connect to the loopback port (exit 7).

The CARR service bindings and R2 are local stand-ins. Scheduled jobs do not fire on their own.

## Sign in

The partner doors sit behind the app's `PartnerApp` binding, so a signed-in session is checked with the engine's own session code. This one-off adds a made-up partner to `engine_verify` and signs a session with `PARTNER_AUTH_SECRET` the way the app's cookie is signed. It writes the `Cookie` header to the owner-only file `out/verify-session.txt` and prints only who it signed in. Run it once per database:

```sh
mkdir -p out && node --input-type=module -e '
import { createHmac } from "node:crypto";
import { writeFile } from "node:fs/promises";
import pg from "pg";
import { withPartnerAuth } from "./engine/partner-auth.ts";
const config = { connectionString: "postgres://postgres@127.0.0.1:5432/engine_verify",
	appOrigin: "https://127.0.0.1:8787", secret: process.env.PARTNER_AUTH_SECRET };
const partner = "00000000-0000-4000-8000-000000000001";
const db = new pg.Client({ connectionString: config.connectionString });
await db.connect();
await db.query(`begin;
	set local search_path = next, public;
	set local engine.user_id = $$${partner}$$;
	insert into party (id, kind, name) values ($$${partner}$$, $$person$$, $$Example Partner$$);
	insert into app_user (id, slug) values ($$${partner}$$, $$joe$$);
	insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
		values ($$verify$$, $$${partner}$$, $$Example Partner$$, $$verify@example.test$$, true, now(), now());
	insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
		values ($$verify$$, $$verify$$, $$google$$, $$verify$$, now(), now());
	commit`);
await db.end();
const { token } = await withPartnerAuth(config, async ({ auth }) =>
	(await auth.$context).internalAdapter.createSession("verify"));
const signature = createHmac("sha256", config.secret).update(token).digest("base64");
const cookie = `__Host-doctorcre_session=${encodeURIComponent(`${token}.${signature}`)}`;
await writeFile("out/verify-session.txt", `Cookie: ${cookie}\n`, { mode: 0o600 });
const session = await withPartnerAuth(config, ({ resolveSession }) =>
	resolveSession({ origin: config.appOrigin, headers: new Headers({ cookie }) }));
console.log("signed in as", session?.actor);
'
```

It prints `signed in as { slug: 'joe', display: 'Example Partner' }`. Anything else is a failed sign-in.

## Drive

Read the pull request's diff and the issue it closes. Then:

1. For a change to an HTTP door or pure code, run its test file first, by name:

   ```sh
   node --test engine/<changed>.test.ts
   ```

   Door tests drive `engine/worker.ts`'s default export with a made-up `env`, as `engine/compare-door.test.ts` does. Prove database and copy criteria from the full `npm run check` capture in step 2. Never run a database test file alone; it needs the snapshots the full check sets up.
2. Run the full check, which CI runs and nothing else:

   ```sh
   npm run check
   ```

3. For a migration under `schema/`, confirm a test applies it to a database built the way production was and checks the result. Applying it twice must succeed when the file says it is safe to.
4. If a plan criterion has proof kind `drive` and no test covers it, use `psql` to set up made-up state in the local `engine_verify` database. For example, call the `open_deals` request below and keep its 200 body. Then make its release unavailable in `engine_verify`:

   ```sh
   psql -X -v ON_ERROR_STOP=1 postgres://postgres@127.0.0.1:5432/engine_verify -c "update next.ontology_release set active = false where key = 'open-deals-1'"
   ```

   Call it again. Expect HTTP 503 with error `unhandled_verb_failure` and verb `read-open-deals`. Restore the release:

   ```sh
   psql -X -v ON_ERROR_STOP=1 postgres://postgres@127.0.0.1:5432/engine_verify -c "update next.ontology_release set active = true where key = 'open-deals-1'"
   ```

   The next call returns HTTP 200 and the original body.

   For a partner door, use an inline `node -e` request. The contract's port serves the default Worker entrypoint. Call `partnerApp.fetch`, which handles requests for the named `PartnerApp` entrypoint. Use the session file and the same origin, database, and secret as Sign in. Adapt the request and local bindings to the door.

   ```sh
   node --input-type=module -e '
   import { readFileSync } from "node:fs";
   import { partnerApp } from "./engine/worker.ts";
   const origin = "https://127.0.0.1:8787";
   const database = { connectionString: "postgres://postgres@127.0.0.1:5432/engine_verify" };
   const cookie = readFileSync("out/verify-session.txt", "utf8").trim().slice("Cookie: ".length);
   const response = await partnerApp.fetch(
     new Request(new URL(process.argv[1], origin), { headers: { Cookie: cookie } }),
     { DATABASE: database, DATABASE_WRITER: database, PARTNER_AUTH_DATABASE: database,
       PARTNER_APP_ORIGIN: origin, PARTNER_AUTH_SECRET: process.env.PARTNER_AUTH_SECRET },
   );
   console.log(response.status, await response.text());
   ' /api/engine/ontology/definitions/open_deals
   ```

   For other doors, call the running Worker with the request the criterion needs.

   ```sh
   curl -sk -w '\nHTTP %{http_code}\n' https://127.0.0.1:8787/...
   ```

   Keep the HTTP status and response body as evidence. Restore or discard the made-up state after the request.

For each acceptance criterion in the issue or plan, cite the test and assertion or the drive and observed result that prove it. A passing test that does not touch the changed path is not coverage.

## Not provable here

The verifier has no network after setup. Report these as unverified, never as passed: the deployed Worker, staging or production databases, Hyperdrive, Cloudflare Access, Outlook or Google calls, the app's screens, and timing against the real database. The coordinator checks those where they run.

## Evidence

Keep each command, its exit status, and the failing assertions verbatim. Report skipped tests and missing preconditions explicitly. Evidence uses made-up data only; this repo is public.

Captures are not redacted, so no capture, log excerpt or screenshot may show a secret. Never print or capture `PARTNER_AUTH_SECRET`, the environment, `out/verify-session.txt`, a `Cookie` or `Set-Cookie` header, or a session token. Keep status codes and response bodies only.

## Cleanup

Stop the Worker as in Start. Stop and remove only a PostgreSQL server you started, with its data volume. Leave any other listener alone.

## Verify App and shared wire changes

Install the App dependency lock with `npm --prefix app ci`. Run `npm --prefix app run check` and inspect the targeted results for the affected screen or contract. With the App’s locked Chromium and WebKit installed, run fixture and live-channel cases from `app/`:

```sh
npm run build
npm run artifact:verify
node --test test/live-channel.test.ts test/live-channel.browser.ts test/live-page-refresh.browser.ts
node_modules/.bin/playwright test --project=fixtures
```

For a shared live wire change, run the Engine live tests and both typechecks. Temporarily change a field in `shared/live.ts` to an incompatible type and confirm both typecheck commands reject it. Restore the source before recording the final green run. Run `.foreman/check.sh` and confirm the Engine and App JUnit reports each contain passing tests.
