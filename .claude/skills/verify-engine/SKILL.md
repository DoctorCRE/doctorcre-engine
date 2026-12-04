---
name: verify-engine
description: Verify a DoctorCRE Engine change offline with the existing checks and synthetic requests. Record the evidence and any criteria that require deployment.
---

# Verify the DoctorCRE Engine

Verify the candidate head in its isolated checkout. In a Foreman attempt use `bash .foreman/check.sh` and the start command in [the contract](../../../.foreman/contract.yaml). Foreman prepares the synthetic `engine_verify` snapshot. Elsewhere use [the PostgreSQL 18 recipe](../../../README.md#local-check-with-docker) and `npm run check`. For an isolated database case, also load the contract's synthetic snapshot at the disposable server address and set `TEST_COPY_SNAPSHOT=engine_verify` and `TEST_DATABASE_URL`. Use the actual local port. Never connect these checks to a business database.

For each acceptance criterion, record the command and the assertion or synthetic request that exercised the changed behavior. Migration evidence should apply the SQL to its expected predecessor schema and check repeat application where promised. If existing tests leave a drive criterion uncovered, set up made-up state in the disposable database, drive that criterion directly and discard the state afterwards.

## Drive a partner door

The default local Worker listener and the named `PartnerApp` binding are separate entrypoints. Drive a partner request through the binding with a synthetic session. Use the disposable Foreman database and a freshly generated local `PARTNER_AUTH_SECRET`. Adjust the loopback port below if needed. Keep the cookie in its owner-only file.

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
