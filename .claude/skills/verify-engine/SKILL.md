---
name: verify-engine
description: Verify a DoctorCRE Engine change offline with the existing checks and synthetic requests. Record the evidence and any criteria that require deployment.
---

# Verify the DoctorCRE Engine

Verify the candidate head in its isolated checkout with [the PostgreSQL 18 recipe](../../../README.md#local-check-with-docker) and `npm run check`. For an isolated database case or a partner door, also build the synthetic `engine_verify` database on the disposable server, then set `TEST_COPY_SNAPSHOT=engine_verify` and `TEST_DATABASE_URL`. Use the actual local port in `$server`. Never connect these checks to a business database.

```sh
server=postgres://postgres@127.0.0.1:5432
psql -X -v ON_ERROR_STOP=1 "$server/postgres" -c 'create database engine_verify'
psql -X -v ON_ERROR_STOP=1 "$server/engine_verify" -f schema/business.sql
PGOPTIONS='-c search_path=next' psql -X -v ON_ERROR_STOP=1 "$server/engine_verify" \
  -c 'alter default privileges revoke execute on functions from public' -c 'create schema next' \
  -f schema/next.sql -f schema/copy-attribution.sql
psql -X -v ON_ERROR_STOP=1 "$server/engine_verify" -f schema/partner-auth.sql -f schema/add-ontology.sql
```

For each acceptance criterion, record the command and the assertion or synthetic request that exercised the changed behavior. Migration evidence should apply the SQL to its expected predecessor schema and check repeat application where promised. If existing tests leave a drive criterion uncovered, set up made-up state in the disposable database, drive that criterion directly and discard the state afterwards.

After `npm run build`, run `npm run perf:fast` against that Worker bundle.
For Engine or schema changes, run `npm run perf:routes -- --diff origin/main` against the local PostgreSQL 18 server.
Include the measured budgets and any failed checks in the offline evidence.

## Drive a partner door

The default local Worker listener and the named `PartnerApp` binding are separate entrypoints. Drive a partner request through the binding with a synthetic session. Use the disposable `engine_verify` database and a freshly generated local `PARTNER_AUTH_SECRET`. Adjust the loopback port below if needed. Keep the cookie in its owner-only file.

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
	insert into party (id, kind, name) values ($$${partner}$$, $$person$$, $$Example Partner$$)
		on conflict (id) do nothing;
	insert into app_user (id, slug) values ($$${partner}$$, $$joe$$) on conflict (id) do nothing;
	insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
		values ($$verify$$, $$${partner}$$, $$Example Partner$$, $$verify@example.test$$, true, now(), now())
		on conflict (id) do nothing;
	insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
		values ($$verify$$, $$verify$$, $$google$$, $$verify$$, now(), now())
		on conflict (id) do nothing;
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

Record the status and necessary synthetic response data. Keep session headers, tokens and secrets out of captures. Stop the local Worker and remove only the disposable server and volume you started.

The coordinator verifies the deployed Worker, live identity providers, Hyperdrive, real-data timing and screens where they run. Report these separately from the offline evidence.

## Drive the App with Playwright (offline)

Install Playwright's Chromium and WebKit first, or set `PLAYWRIGHT_BROWSERS_PATH` to an existing browser directory. Run these from the repository root with `--network=none` after setup. Pick the fixture covering the changed behavior.

```sh
npm --prefix app exec -- playwright test --project=fixtures --config app/playwright.config.ts tests/fixtures/phone-fit.spec.ts
(cd app && node --test --test-name-pattern='long Reminders title' test/home-reminders-title.browser.ts)
npm --prefix app run build
E2E_TELEMETRY_DISABLED=1 npm --prefix app run test:regressions -- tests/regressions/network-isolation.e2e.ts
```

With ports 8787 and 8788 free, this command checks the Engine Worker and captures the App home screen with synthetic bindings. The trap stops both server process groups on exit.

```sh
bash <<'VERIFY'
set -euo pipefail
mkdir -p out
export PARTNER_AUTH_SECRET="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')"
pg_ctlcluster 18 main status || pg_ctlcluster 18 main start
node app/scripts/prepare-offline-tour.mjs
db=postgres://postgres:trust@127.0.0.1:5432/engine_verify
engine= app=
trap 'for pid in $engine $app; do kill -TERM -- "-$pid" 2>/dev/null || true; done; wait' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
setsid env CLOUDFLARE_INCLUDE_PROCESS_ENV=true \
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_DATABASE="$db" \
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_DATABASE_WRITER="$db" \
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_PARTNER_AUTH_DATABASE="$db" \
  node_modules/.bin/wrangler dev --local --ip 127.0.0.1 --port 8787 --local-protocol https \
  --var PARTNER_APP_ORIGIN:https://127.0.0.1:8787 >out/verify-engine.log 2>&1 &
engine=$!
PORT=8788 setsid sh -c 'cd app && exec node scripts/serve.mjs' >out/verify-app.log 2>&1 &
app=$!
curl -fsk --retry 30 --retry-connrefused --retry-delay 1 --max-time 2 https://127.0.0.1:8787/health
curl -fsS --retry 30 --retry-connrefused --retry-delay 1 --max-time 2 http://127.0.0.1:8788/ >/dev/null
npm --prefix app exec -- playwright screenshot --wait-for-selector '#appMainSlot' \
  http://127.0.0.1:8788/ "$PWD/out/app-home.png"
VERIFY
```

## Synthetic replay

Build the local image from the admitted base so its dependency locks match the candidate's base.

```sh
docker build -t foreman-doctorcre-replay:1 -f .claude/skills/verify-engine/replay.Dockerfile .
```

Track the fixture and starting state at the approved drawing commit. Use the names pinned in the large-plan index. In `fixture.json`, list each observed `stage.step` and declare events in replay order.

```json
{
  "issue": "DoctorCRE/doctorcre-engine#123",
  "replay": ".claude/skills/verify-engine/replay.py",
  "image": "foreman-doctorcre-replay:1",
  "timeout_seconds": 120,
  "observations": ["verify.classify", "verify.snapshot"],
  "events": [
    {
      "stage": "verify",
      "step": "classify",
      "kind": "call",
      "module": "engine/classify.ts",
      "export": "classify",
      "inputs": {"record": {"$state": "record"}},
      "transitions": {"skip": null}
    },
    {
      "stage": "verify",
      "step": "snapshot",
      "kind": "state",
      "inputs": {"label": {"$state": "label"}},
      "next_step": null
    }
  ]
}
```

`starting-state.json` is a JSON object, for example `{"record":{"title":"Example lease"},"label":"pending"}`. An object with the single key `"$state"` reads the named top-level field at any depth in `inputs`. An absent field resolves to `null`.

- `call` invokes the named export with `(inputs, state)`. Return a result string or `{result, saved_fields, effects}` with a string result and optional object maps. Other JSON values become a JSON-encoded result string. Return updates through `saved_fields` to carry them to later events.
- `http` invokes the named function or its `fetch` method with a Web `Request` and synthetic environment. Inputs take an absolute `url`, optional `method`, `headers`, `body` and `env`. String bodies are sent as written. Other bodies are JSON-encoded. The result is the status code as a string. `effects.response` holds `headers` and the JSON or text `body` (null when absent).
- `state` observes resolved inputs with result `"state"`. Use it to inspect saved state after a candidate call or a diagnostic stand-in.

For `call` and `http`, use a relative module filename inside the candidate checkout and use `"default"` for a default export. A thrown candidate error produces the result `"raised <ErrorName>"`.

`transitions` maps result strings to successors. Unmatched results use `next_step`, which defaults to the next listed event. A named successor is the first later event with that `stage.step`. Use `null` to end with the last result. Repeated `stage.step` rows are numbered from 1 in fixture order. Diagnostic stand-ins replace the previous event's saved fields, result and successor.
