# Deploy the DoctorCRE uptime monitor

The `doctorcre-uptime` Worker checks the App's source commit, provider version ID, and route contract at `/app-release` and the Engine's version at `/health` every minute. Outside 01:00–05:59 Chicago time, it makes an authenticated, read-only `/jobs/cadence` request at `:00`, `:15`, `:30`, and `:45`, on the first sample, and every minute while a jobs failure or an incident needs a jobs result. It reports `skipped_cadence_interval` on intervening ticks. During the quiet window it reports `skipped_quiet_window` for the database read so Neon can suspend.

Three failing samples in consecutive monitored minutes open one incident. The Worker saves it in its SQLite-backed Durable Object before posting a failure ping to the existing Healthchecks integration. A passing sample starts recovery, and Healthchecks acceptance closes the incident. A jobs failure needs a passing jobs result, and the quiet window defers recovery until that probe resumes. A public-only incident can recover between jobs probes if jobs passed when it opened. If delivery fails, the Worker retries on a passing sample. A renewed failure keeps the same incident open and clears its recorded recovery time. If Healthchecks accepts a ping but its reply is lost, the Worker can repeat the ping for the same incident. Healthchecks sends notifications on status transitions. [Healthchecks ping API](https://healthchecks.io/docs/http_api/) · [Healthchecks notification settings](https://healthchecks.io/docs/configuring_notifications/)

`GET /healthz` returns HTTP 200 for a fresh passing sample with no active incident or pending alert. It returns 503 while starting up, when a sample is at least three minutes old, when configuration or delivery fails, or when a probe or incident is unresolved. The response shows probe outcomes and incident IDs. The Worker keeps the latest 20 closed incidents in the Durable Object.

## Rehearse on a separate Worker

1. From the repo root, build from the reviewed commit.

   ```sh
   npm ci
   node --test engine/uptime/worker.test.ts
   ./node_modules/.bin/wrangler deploy --config engine/uptime/wrangler.jsonc --dry-run
   ```

2. Copy `wrangler.jsonc` beside the original for rehearsal. Use a separate Worker name, set the three release variables for staging, and attach a temporary operator-only hostname. Keep the Durable Object binding and migration in the copy. Deploy with `"triggers": { "crons": [] }` before setting credentials. Wrangler clears deployed triggers when the array is empty. [Cloudflare Worker custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) · [Durable Object migrations](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/) · [Remove a Cron Trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/#remove-a-cron-trigger)
3. Use `wrangler secret put NAME --config <config>` for the four values below. Issue a dedicated monitor token in the Engine jobs Access policy. Verify that the configured jobs origin routes the authenticated cadence read to Engine and that the same read without the token is refused. Its audience must match `JOBS_ACCESS_AUD`. [Cloudflare Access service tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)

   | Name                           | Value                                                                                                                                                           |
   | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `ENGINE_JOBS_ORIGIN`           | The HTTPS origin covered by the Engine jobs Access application, without a path or trailing slash.                                                               |
   | `ENGINE_ACCESS_CLIENT_ID`      | The monitor's Access Client ID.                                                                                                                                 |
   | `ENGINE_ACCESS_CLIENT_SECRET`  | The monitor's Access Client Secret.                                                                                                                             |
   | `UPTIME_HEALTHCHECKS_PING_URL` | A dedicated check on `hc-ping.com`. Use a separate rehearsal check. Keep the one-minute period, two-minute grace, down and up notifications, and reminders off. |

4. Restore the minute cron in the rehearsal config and deploy it. Outside the quiet window, check the temporary hostname's `/healthz` for three passing checks. Temporarily point the rehearsal App probe at an operator-controlled HTTPS fixture that returns malformed release metadata. After three failed minutes, check for one down notification and one incident ID. Restore the staging App origin and verify one recovery notification and that the same incident ID is closed. Keep the results and deployed Worker version in the private operations record.

## Move the production hostname and alert delivery

1. Provision the production Worker with the production release variables and a separate production Access token. Deploy with `"triggers": { "crons": [] }` before setting credentials. Leave it off the production hostname and use a temporary dedicated smoke check while verifying production destinations.
2. In the outgoing monitor's `/healthz`, require no active incident and zero `pending_records` and `pending_alerts`. Resolve or explicitly reconcile any old loop and its alert in the private operations record before handing off. Record the old Worker version and the last completed sample. Check the Studio's `production_uptime` health reader (`tools/uptime_health.py` in CARR). It expects the old schema and can open CARR availability loops. Reconcile its pending loop, if any. Verify the replacement Healthchecks check alerts when the monitor stops pinging, then retire or replace that reader before moving the hostname.
3. Restore the replacement's minute cron on the temporary check and require a healthy sample with zero pending alerts. In the old Worker's Wrangler TOML config, set `crons = []` under `[triggers]` and redeploy. Verify that Cloudflare shows no triggers, wait for the change to propagate, and let any in-flight invocation finish. Recheck the old ledger. Pause the permanent Healthchecks check during the handoff if it would otherwise alarm on the gap. Switch the replacement's ping secret to the permanent URL. Its first ping resumes that check. Keep exactly one scheduled producer on the permanent URL. [Remove a Cron Trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/#remove-a-cron-trigger) · [Healthchecks check states](https://healthchecks.io/docs/monitoring_cron_jobs/)
4. Remove `uptime.doctorcre.com` from the old Worker's Custom Domains and attach it to `doctorcre-uptime`. Record the hostname association in the production Worker config used for subsequent deploys.
5. Independently verify `https://uptime.doctorcre.com/healthz` and a fresh production ping. Verify the authenticated Engine check outside the quiet window. Check provider request counts for the App and Engine probes and confirm the new monitor makes zero requests to CARR. Retain the deployed version and results before removing any old release fields or endpoints.
6. If verification fails before the replacement opens an incident or sends a production failure ping, redeploy it with `"triggers": { "crons": [] }`. Verify that Cloudflare shows no replacement triggers, wait for propagation, and let any in-flight invocation finish before restoring the old hostname and redeploying the old Worker's minute cron. Once the replacement has an incident or pending alert, reconcile that record and the Healthchecks status before changing which Worker owns delivery.

## Verify cloud edge liveness before cutover

The [edge liveness workflow](../../.github/workflows/edge-liveness.yml) checks
the production App release, Engine `/health`, and the share root at 05:10,
11:10, 17:10, and 23:10 UTC. Set `DOCTORCRE_LIVENESS_ENGINE_ORIGIN` to the
production Engine HTTPS origin. The `liveness` job uses the `main`-only
`liveness` GitHub Environment for its secrets
(`DOCTORCRE_LIVENESS_ACCESS_CLIENT_ID`, `DOCTORCRE_LIVENESS_ACCESS_CLIENT_SECRET`
and `DOCTORCRE_LIVENESS_HEALTHCHECKS_PING_URL`). Keep
`DOCTORCRE_EDGE_LIVENESS_ENABLED` a repository-level variable: GitHub evaluates
the job's `if:` before it loads environment variables, so an environment-level
value reads empty and silently skips every scheduled run.

To include the read-only cadence probe, set
`DOCTORCRE_LIVENESS_ENGINE_JOBS_ORIGIN` and the dedicated Access token secrets
`DOCTORCRE_LIVENESS_ACCESS_CLIENT_ID` and `DOCTORCRE_LIVENESS_ACCESS_CLIENT_SECRET`.
The probe keeps the 01:00–06:00 Chicago quiet window. For alerts, set
`DOCTORCRE_LIVENESS_HEALTHCHECKS_PING_URL` to a dedicated Healthchecks UUID URL.
Configure its schedule in UTC with down and recovery notifications. A probe
failure or rejected ping fails the workflow.

Use an authorized manual dispatch to verify the probes and exercise alert
failure, deduplication, and recovery on a rehearsal check. Set
`DOCTORCRE_EDGE_LIVENESS_ENABLED` to `true` to start scheduled runs. Record
the outgoing workflow's last result and reconcile its incident and its
scheduled-service freshness coverage before disabling its triggers and
retiring its credential. The cadence read checks Engine readiness.
