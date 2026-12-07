# Current state at the pin

This drawing reads Engine `5508a06139e076e138a66c721810f64d5881be99` (origin/main, "Make deals easier to scan and review", #2395). The App and the Studio live in the same repository, so one commit pins all three. Production data, deployed bindings and the Studio's launchd state are separate checks ([verification](verification.md#before-dispatch)).

At the pin nothing collects territory signals. The pieces Territory Radar reuses already exist: a 15-minute scheduled handler that skips 01:00–05:59 Central, a `send_email` binding with claim-before-send idempotency in the client portal, an Access-protected `/jobs` door with `Engine-Job` stamping, a Studio intake client with Access headers and launchd jobs, a `market` table, partner email rows in `party_email`, a read role that selects every `next` table, and `pg_trgm`.

## Keep or drop

| Unit                   | Behavior and evidence at the pin                                                                                                                                                                              | Disposition                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Scheduled handler gate | Returns early unless `minute % 15 === 0` and outside 01:00–05:59 Central (`engine/worker-entry.ts:77`). Runs `marketing()` and `sweeps()` in parallel.                                                        | Keep. Add a third branch beside `sweeps()` that calls the pure Monday gate first (TR-18). |
| Morning summary        | Delivers per partner with a 12:00 Central cutoff (`engine/morning-digest.ts:33`).                                                                                                                             | Keep unchanged; the radar copies its cutoff idea, not its code.                           |
| Cron trigger           | `"crons": ["* * * * *"]` in production, `[]` in staging (`wrangler.jsonc:20`, `:96`).                                                                                                                         | Keep. No trigger change; staging never emails.                                            |
| `PORTAL_MAIL`          | `send_email` binding, sender `portal@doctorcre.com` (`wrangler.jsonc:42`). Typed as `Pick<SendEmail, "send">` (`engine/client-portal/notices.ts:15`).                                                         | Reuse for the Monday email (D-8).                                                         |
| Claim before send      | Portal notices insert the claim row `on conflict do nothing returning` before sending (`engine/client-portal/notices.ts:132`).                                                                                | Keep the pattern for `territory_radar_delivery` (TR-20).                                  |
| Partner email          | `party_email` rows, primary first (`schema/next.sql:357`); the portal reads owner addresses this way. `doctorcre_auth."user".email` is readable only by `engine_partner_auth` (`schema/partner-auth.sql:86`). | Read `party_email` for account partners (D-7).                                            |
| `/jobs` door           | Access audience `JOBS_ACCESS_AUD` and `jobStamp` requiring `Engine-Job` (`engine/worker.ts:405`, `engine/next-door.ts:25`).                                                                                   | Mount `territoryRadarJobs` there (TR-14).                                                 |
| Partner API            | `partnerApi.use("/api/engine/*", userStamp)` (`engine/worker.ts:258`).                                                                                                                                        | Mount `territoryRadar` there (TR-15..TR-17).                                              |
| `job` registry         | `create table job (slug, label)` with seeded rows (`schema/next.sql:84`).                                                                                                                                     | Add `territory_radar` and `territory_radar_mail`.                                         |
| `market`               | Named markets with counties and cities (`schema/next.sql:431`).                                                                                                                                               | Keep. Items link to it optionally (D-5).                                                  |
| Account partners       | `app_user.is_account_partner` with `unique (id, is_account_partner)` for partner-only foreign keys (`schema/next.sql:78`).                                                                                    | Keep; deliveries and partner states use it.                                               |
| Read role              | `grant select on all tables in schema … to engine_reader` (`schema/next.sql:5075`).                                                                                                                           | Keep; the migration grants the six new tables explicitly.                                 |
| `pg_trgm`              | Installed (`schema/next.sql:6006`).                                                                                                                                                                           | Keep for `ilike` search on items (TR-21).                                                 |
| Doc tools              | `read_guidance` is the last read tool before `propose_save`; tool lists are pinned in `engine/doc-backup.test.ts` and `engine/doc-link-mac-policy.test.ts`.                                                   | Add `search_territory_radar` after `read_guidance`.                                       |
| Studio intake client   | Sets `CF-Access-Client-Id`/`Secret` from the Studio env (`studio/marketing/intake.ts:27`).                                                                                                                    | Copy the pattern for `/jobs/` in the collector.                                           |
| Studio launchd         | `com.doctorcre.marketing-weekly.plist` runs `runtime.ts weekly` on a weekday (`studio/marketing/launchd/`).                                                                                                   | Copy for Sunday 20:00.                                                                    |
| Studio tests           | Run through an Engine test import (`engine/marketing/spikes.test.ts:7`); `npm test` globs only `engine/**`.                                                                                                   | Same pattern: two `engine/territory-radar/studio-*.test.ts` importers.                    |
| Shared contracts       | Versioned constants and types (`shared/leads.ts:1`).                                                                                                                                                          | Same style for `shared/territory-radar.ts`.                                               |
| Replay adapter         | `.claude/skills/verify-engine/replay.py` with `fixture_events`.                                                                                                                                               | Use as tracked.                                                                           |

## Source inventory

Run the Bash block from the repository root. It reads this file unless `DRAWING` names another copy. The 33 `K-` rows prove what the slices keep; the 11 `N-` rows prove each new unit is absent at the pin. The script checks the exact ordered probe IDs, prints every result, and fails on any mismatch.

```text
K-quiet-window|engine|present|engine/worker-entry.ts|\(hour >= 1 && hour < 6\) \|\| minute % 15 !== 0
K-chicago-clock|engine|present|engine/worker-entry.ts|timeZone: "America/Chicago"
K-morning-step|engine|present|engine/worker-entry.ts|runMorningDigest\(env, scheduledAt\)
K-sweeps-branch|engine|present|engine/worker-entry.ts|const sweeps = async
K-cron-minute|engine|present|wrangler.jsonc|"crons": \["\* \* \* \* \*"\]
K-staging-no-cron|engine|present|wrangler.jsonc|"triggers": \{ "crons": \[\] \}
K-portal-mail|engine|present|wrangler.jsonc|"name": "PORTAL_MAIL"
K-portal-sender|engine|present|wrangler.jsonc|portal@doctorcre\.com
K-send-email-type|engine|present|engine/client-portal/notices.ts|PORTAL_MAIL\?: Pick<SendEmail, "send">
K-claim-before-send|engine|present|engine/client-portal/notices.ts|on conflict do nothing returning party_id
K-party-email-read|engine|present|engine/client-portal/notices.ts|from party_email e where e\.party_id = d\.owner_user_id
K-jobs-door|engine|present|engine/worker.ts|accessDoor\("jobs", \(env\) => env\.JOBS_ACCESS_AUD\)
K-jobs-mount|engine|present|engine/worker.ts|app\.route\("/jobs", morningDigestJobs\)
K-partner-stamp|engine|present|engine/worker.ts|partnerApi\.use\("/api/engine/\*", userStamp\)
K-job-header|engine|present|engine/next-door.ts|c\.req\.header\("Engine-Job"\)
K-job-table|engine|present|schema/next.sql|^create table job \(
K-market-table|engine|present|schema/next.sql|^create table market \(
K-party-email-table|engine|present|schema/next.sql|^create table party_email \(
K-partner-key|engine|present|schema/next.sql|unique \(id, is_account_partner\)
K-reader-grant|engine|present|schema/next.sql|grant select on all tables in schema %1\$I to engine_reader
K-trigram|engine|present|schema/next.sql|create extension if not exists pg_trgm
K-auth-email-boundary|engine|present|schema/partner-auth.sql|grant select on doctorcre_auth\."user", doctorcre_auth\.account, doctorcre_auth\.partner to engine_partner_auth
K-digest-cutoff|engine|present|engine/morning-digest.ts|MORNING_DIGEST_CUTOFF_TIME = "12:00"
K-doc-last-read-tool|engine|present|engine/doc-tools.ts|"read_guidance",
K-doc-tool-list|engine|present|engine/doc-backup.test.ts|"read_guidance",
K-studio-access|engine|present|studio/marketing/intake.ts|headers\.set\("CF-Access-Client-Id"
K-studio-launchd|engine|present|studio/marketing/launchd/com.doctorcre.marketing-weekly.plist|<key>Weekday</key>
K-studio-main|engine|present|studio/marketing/runtime.ts|if \(import\.meta\.main\)
K-studio-test-import|engine|present|engine/marketing/spikes.test.ts|import "\.\./\.\./studio/marketing/marketing\.test\.ts"
K-shared-version|engine|present|shared/leads.ts|export const LEAD_WORKSPACE_VERSION = "lead-workspace\.v1"
K-engine-test-glob|engine|present|package.json|"test": "node --test \\"engine/\*\*/\*\.test\.ts\\""
K-replay-adapter|engine|present|.claude/skills/verify-engine/replay.py|def fixture_events
K-foreman-check|engine|present|.foreman/contract.yaml|^check: bash \.foreman/check\.sh
N-radar-tables|engine|absent|schema/next.sql|territory_radar
N-radar-mounts|engine|absent|engine/worker.ts|territoryRadar
N-monday-branch|engine|absent|engine/worker-entry.ts|radarDeliveryDue|territoryRadar
N-doc-tool|engine|absent|engine/doc-tools.ts|search_territory_radar
N-radar-binding|engine|absent|wrangler.jsonc|RADAR_MAIL
N-glossary|engine|absent|docs/glossary.md|[Tt]erritory [Rr]adar
N-system-doc|engine|absent|docs/system.md|[Tt]erritory [Rr]adar
N-database-docs|engine|absent|docs/database/.tbls.yml|territory_radar
N-home-screen|engine|absent|docs/screens/home-inbox.md|[Tt]erritory [Rr]adar
N-package-scripts|engine|absent|package.json|territory-radar
N-studio-import|engine|absent|engine/marketing/spikes.test.ts|territory-radar
```

````sh
base=5508a06139e076e138a66c721810f64d5881be99
root=${ROOT:-.}
drawing=${DRAWING:-docs/territory-radar/current-state.md}
expected_ids='K-quiet-window K-chicago-clock K-morning-step K-sweeps-branch K-cron-minute K-staging-no-cron K-portal-mail K-portal-sender K-send-email-type K-claim-before-send K-party-email-read K-jobs-door K-jobs-mount K-partner-stamp K-job-header K-job-table K-market-table K-party-email-table K-partner-key K-reader-grant K-trigram K-auth-email-boundary K-digest-cutoff K-doc-last-read-tool K-doc-tool-list K-studio-access K-studio-launchd K-studio-main K-studio-test-import K-shared-version K-engine-test-glob K-replay-adapter K-foreman-check N-radar-tables N-radar-mounts N-monday-branch N-doc-tool N-radar-binding N-glossary N-system-doc N-database-docs N-home-screen N-package-scripts N-studio-import'
probes=$(awk '
  /^```text$/ { fences++; in_probe=1; next }
  in_probe && /^```$/ { in_probe=0; closes++; next }
  in_probe { print }
  END { if (fences != 1 || closes != 1 || in_probe) exit 1 }
' "$drawing") || { printf '%s\n' 'Expected one closed probe table'; exit 1; }
actual_ids=$(printf '%s\n' "$probes" | cut -d '|' -f1 | paste -sd ' ' -)
if [ -z "$probes" ] || [ "$actual_ids" != "$expected_ids" ]; then
  printf '%s\n' 'Probe IDs missing, duplicated, extra or reordered'
  exit 1
fi

failed=0
count=0
while IFS='|' read -r unit repo expected path pattern; do
  count=$((count + 1))
  if [ "$repo" != engine ]; then
    printf '%s invalid repo %s\n' "$unit" "$repo"; failed=1; continue
  fi
  case $expected in
    present|absent) ;;
    *) printf '%s invalid expectation %s\n' "$unit" "$expected"; failed=1; continue ;;
  esac
  if [ -z "$path" ] || [ -z "$pattern" ] || ! git -C "$root" cat-file -e "$base:$path" 2>/dev/null; then
    printf '%s missing probe input or source file %s\n' "$unit" "$path"
    failed=1
    continue
  fi
  if git -C "$root" grep -q -E -e "$pattern" "$base" -- "$path"; then
    actual=present
  elif [ "$?" -eq 1 ]; then
    actual=absent
  else
    actual=error
  fi
  printf '%s %s (expected %s) %s\n' "$unit" "$actual" "$expected" "$path"
  if [ "$actual" != "$expected" ]; then failed=1; fi
done <<< "$probes"
printf '%s probes ran\n' "$count"
test "$count" -eq 44 && test "$failed" -eq 0
````

Three negative controls use `DRAWING` with a modified copy of this file:

1. **Inverted expectation.** Change the `N-radar-binding` row from `absent` to `present`. The run prints `N-radar-binding absent (expected present) wrangler.jsonc`, then `44 probes ran`, and exits 1.
2. **Missing fence.** Delete the ` ```text ` block. The run prints `Expected one closed probe table` and exits 1 before any probe.
3. **Dropped row.** Delete the `K-claim-before-send` row and keep the fence. The run prints `Probe IDs missing, duplicated, extra or reordered` and exits 1.

The recorded outputs are in [verification](verification.md#gate-1-probe-record). Rerun the inventory on each lane's base before dispatch.

## Mounted routes and entry points at the pin

| Entry                      | Evidence                                                                                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `scheduled()` every minute | Early return outside the 15-minute marks and 01:00–05:59 Central; `marketing()` and `sweeps()` (`engine/worker-entry.ts:60`).                                            |
| `/jobs/*`                  | Access door `jobs` plus `jobStamp`; 19 job routers mounted (`engine/worker.ts:404`).                                                                                     |
| `/api/engine/*` (partner)  | `userStamp`, then the partner routers; refusals use `422 unauthenticated` without a partner (`engine/answer.ts:412`).                                                    |
| Doc tools                  | `registerDocTools` in `engine/doc-tools.ts:1392`.                                                                                                                        |
| Studio launchd             | `com.doctorcre.marketing-weekly.plist`, `com.doctorcre.marketing-linkedin.plist`, `studio/nightly` plists.                                                               |
| Not present                | `/jobs/territory-radar/*`, `/api/engine/territory-radar*`, `territory_radar_*` tables, `search_territory_radar`, `studio/territory-radar/`, `shared/territory-radar.ts`. |
