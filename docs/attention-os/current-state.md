# Reconcile the starting commits

The base projection reads engine `9a51a442b7fc895676c301cdf7a9059e506d3ed9`, the requested historical `origin/main` pin, via Git objects. This includes merged PR [#1816](https://github.com/DoctorCRE/doctorcre-engine/pull/1816). The local `origin/main` used for the drawing commit has since advanced to its direct child `cc872551618ea7e445d14d5a7e6be7288df8a475`, merged PR [#1825](https://github.com/DoctorCRE/doctorcre-engine/pull/1825). App companion inspection reads `c846c4366b35cbf6739510407d5b4fae131aab56` from the separate app checkout. The engine projection is pinned to the requested historical commit. Evidence from the two newer references is labeled below.

## Keep or drop

These recommendations accompany the drawing for approval. The probe checks code anchors and their order. The evidence column records what direct source inspection adds.

| Unit                          | Behavior and evidence                                                                                                                                                                                                                                                           | Recommended disposition                                                                                                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AO-1 · Preferences            | `src/preferences.ts:27–117` returns Central defaults, nullable quiet hours and opt-in. Saves use `base_version` under a partner-scoped lock. `schema/next.sql:1805–1814` has no sweep schedule.                                                                                 | Keep the route, lock, version and existing controls. Add scheduled times with an additive field.                                                                                                                                |
| AO-2 · Tiers                  | `src/updates.ts:22–122` knows existing feed tabs and `read_at`. Date warning occurrences in `src/deals/date-warnings.ts` have configured offsets and an owner. No triage field exists.                                                                                          | Keep existing sources. Add deterministic tiers and preserve quiet activity in its source history.                                                                                                                               |
| AO-3 · Release                | `src/home-inbox-reviews-updates.ts:219–252` gates `home_update` rows and count using `held_until` and existing eligibility. Checklist and deal attention producers use time holds. Pending proposals and reply drafts come from separate queries in `src/home-inbox-review.ts`. | Keep the reusable release and mark rules. Extend their projection to eligible source families. Replace independent release decisions for participating sources.                                                                 |
| AO-4 · Push                   | `src/doc-skill-push.ts:24–87` waits while quiet and then reserves one event per iteration for up to 25 iterations per partner. `src/worker-entry.ts` calls it through the scheduled worker.                                                                                     | Keep the committed-before-send reservation and opt-in. Replace the individual delivery path for quiet-accrued events with one Morning Sweep reservation.                                                                        |
| AO-5 · Ball-holder            | `src/home-inbox-review.ts:188–226` includes explicit step, email-lead and call routing and a shared-mail fallback. `src/proposals.ts:380–428` enforces existing decision scopes. `email_recipient` distinguishes To and CC and `email_mailbox` establishes source access.       | Keep explicit assignment and all source fences. Replace simultaneous actionable visibility with a single persisted eligible holder.                                                                                             |
| AO-6 · Handoff                | `schema/next.sql:7627–7670` allows note and step asks only. `src/home-inbox.ts` makes Cover inbox empty.                                                                                                                                                                        | Keep note/step asks and Cover. Extend the existing ask lifecycle for the exact proposal.                                                                                                                                        |
| AO-7 · Settlement             | `schema/next.sql:6697–6699` allows `pending`, `accepted`, `dismissed`, `superseded`, `withdrawn` on `proposal`. Own Claude uses a separate proposal family. The existing ask resolution check requires a note outcome and first read.                                           | Keep actual proposal states and existing note/step outcomes. Extend proposal ask constraints and clear active asks transactionally. Resolve expiry with Q5.                                                                     |
| AO-8 · Visit read             | `src/record-visits.ts:1062–1186` returns a zero-row first baseline, then subtracts exact stored keys from authorized native/imported history inside the repeatable-read door.                                                                                                   | Keep both tables, the record roster, mailbox filter, baseline behavior and current wire fields.                                                                                                                                 |
| AO-9 · Receipt                | `src/record-visits.ts:256–265,1189–1335` base64url-encodes a payload and checks partner, record, ID consistency and presently authorized keys. Inspection found no authenticity check for server issuance. The monotone ID is saved alongside the exact-key set.                | Keep the metadata, union and idempotent wire contract. Replace the encoding at the trust boundary with an authenticated opaque receipt after Q6. Drop the Carbon proposal for a parallel cursor table and time-based inference. |
| AO-10 · Home and Updates      | `src/home-inbox.ts:775–851` exposes dashboard groups and the card door. `src/updates.ts:274–312` mounts feed, count and marks. The app uses `src/ui/home/dashboard-read.ts` and `js/notifications.js`.                                                                          | Keep these routes, sections, filters and existing response forms. Add the paired sweep projection and triage selector.                                                                                                          |
| AO-11 · Deal and visit app    | App `c846c436` has the compiled-from-source `src/ui/since-last-visit.tsx` client and Deal/directory mounts. Engine already has /deals and /records reads.                                                                                                                       | Keep the visit UI and exact-record lifecycle. Add only the authorized proposal holder to Deal surfaces and prove paired receipt compatibility.                                                                                  |
| AO-12 · Settings app          | App `c846c436` reads and saves basic preferences in `src/ui/js/live-client.ts`, with separate date reminder and morning summary settings.                                                                                                                                              | Keep the existing controls and optional morning summary. Add capability-aware sweep settings.                                                                                                                                   |
| Later engine ancestor · #1825 | At `cc872551`, `src/morning-digest.ts` reserves an optional daily phone summary with its own opt-in, Central clock, noon cutoff and warning coordination. `src/preferences.ts` adds `/preferences/morning-summary` and `src/worker-entry.ts` adds scheduled dispatch.           | Keep the landed summary and its choices. Resolve shared morning delivery with Q3 before enabling Morning Sweep on this or a later base.                                                                                         |
| Live delivery · Decision 222  | `src/live-channel.ts` is absent at the historical pin. [#1378](https://github.com/DoctorCRE/doctorcre-engine/issues/1378) is the existing live channel work.                                                                                                                    | Reuse the worker's scheduled entry point at the pin. Consume approved live invalidation after the producer is available.                                                                                                        |

## Source inventory

Each AO anchor covers a drawn step. Supporting anchors cover the kept contracts and the known gaps. Each row is `id|repo|expectation|path|extended regex`.

```text
AO-1|engine|absent|src/preferences.ts|sweep_times
AO-2|engine|present|src/deals/date-warnings.ts|offsets[.]offset_days
AO-3|engine|present|src/home-inbox-reviews-updates.ts|u[.]held_until <= now
AO-4|engine|present|src/doc-skill-push.ts|sent < 25
AO-5|engine|absent|schema/next.sql|ball_user_id
AO-6|engine|absent|src/home-inbox.ts|/home/handoff
AO-7|engine|present|schema/next.sql|num_nonnulls[(]note_id, step_id[)] = 1
AO-8|engine|present|src/record-visits.ts|[.]selectFrom[(]"record_seen_change"[)]
AO-9|engine|present|src/record-visits.ts|JSON[.]stringify[(]payload[)], "utf8"[)][.]toString[(]"base64url"[)]
AO-10|engine|absent|src/updates.ts|attention_tier
AO-11|engine|present|src/record-visits.ts|"/records/:kind/:id/visits"
AO-12|engine|present|src/preferences.ts|[.]post[(]"/preferences"
S-01|engine|present|schema/next.sql|create table user_preference [(]
S-02|engine|present|src/preferences.ts|409, "version_conflict"
S-03|engine|present|schema/next.sql|create table home_update [(]
S-04|engine|present|src/updates.ts|[.]get[(]"/updates/count"
S-05|engine|present|src/updates.ts|[.]post[(]"/updates/read-all"
S-06|engine|present|src/home-inbox.ts|inbox: group[(][[][]][)]
S-07|engine|present|src/home-inbox-review.ts|email_mailbox m where m[.]activity_id = a[.]id
S-08|engine|present|schema/next.sql|create table email_recipient [(]
S-09|engine|present|src/proposals.ts|[.]forUpdate[(]"p"[)]
S-10|engine|present|schema/next.sql|create table partner_ask [(]
S-11|engine|present|schema/next.sql|create table if not exists doc_skill_push_event
S-12|engine|present|src/doc-skill-push.ts|e[.]reserved_at is null
S-13|engine|present|src/worker-entry.ts|dispatchDocSkillPush[(]env[)]
S-14|engine|present|schema/next.sql|create table if not exists record_seen [(]
S-15|engine|present|schema/next.sql|create table if not exists record_seen_change [(]
S-16|engine|present|src/record-visits.ts|unseen_count: 0
S-17|engine|present|src/record-visits.ts|[!]seenSet[.]has
S-18|engine|present|src/record-visits.ts|email_mailbox m where m[.]activity_id = act[.]id
S-19|engine|present|src/record-visits.ts|on conflict [(]user_id, record_kind, record_id, change_source, change_key[)] do nothing
S-20|engine|present|src/next-connection.ts|isolation: "repeatable read"
S-21|engine|present|src/worker.ts|partnerApi[.]route[(]"/api/engine", recordVisitReads[)]
S-22|engine|present|src/worker.ts|partnerApi[.]route[(]"/api/engine", recordVisitSaves[)]
S-23|engine|present|src/home-inbox.ts|home-inbox[.]v6
S-24|engine|present|docs/decisions.md|change ids are not in commit order
S-25|engine|absent|src/preferences.ts|/preferences/morning-summary
S-26|engine|present|src/proposals.ts|"/proposals/:id/decision"
S-27|engine|present|schema/next.sql|proposal_status_check check [(]status in [(]'pending', 'accepted', 'dismissed', 'superseded', 'withdrawn'
```

Run the Bash block from the engine checkout. Extract it with the command in [Verification](verification.md). The chosen historical commit is literal and there is no override.

```bash
#!/usr/bin/env bash
set -euo pipefail
root=$(git rev-parse --show-toplevel)
commit=9a51a442b7fc895676c301cdf7a9059e506d3ed9
input="${1:-$root/docs/attention-os/current-state.md}"
git -C "$root" cat-file -e "$commit^{commit}"

rows=$(awk '
  BEGIN { fence=sprintf("%c%c%c",96,96,96) }
  $0 == fence "text" { if (inside) exit 1; fences++; inside=1; next }
  inside && $0 == fence { closes++; inside=0; next }
  inside { print }
  END { if (fences != 1 || closes != 1 || inside) exit 1 }
' "$input") || { echo 'FAIL inventory: expected one closed probe table'; exit 1; }

expected_ids=$(
  for n in {1..12}; do printf 'AO-%d\n' "$n"; done
  for n in {1..27}; do printf 'S-%02d\n' "$n"; done
)
actual_ids=$(printf '%s\n' "$rows" | cut -d '|' -f 1)
[[ "$actual_ids" == "$expected_ids" ]] ||
  { echo 'FAIL inventory: ordered probe IDs do not match'; exit 1; }

count=0
while IFS='|' read -r id repo expected path pattern; do
  if [[ "$repo" != engine || -z "$path" || -z "$pattern" ||
        ( "$expected" != present && "$expected" != absent ) ]]; then
    echo "FAIL $id: invalid probe row"
    exit 1
  fi
  if ! git -C "$root" cat-file -e "$commit:$path"; then
    echo "FAIL $id: source path missing at pin"
    exit 1
  fi
  if git -C "$root" grep -q -E -e "$pattern" "$commit" -- "$path"; then
    actual=present
  else
    code=$?
    if [[ "$code" != 1 ]]; then
      echo "FAIL $id: git grep exited $code"
      exit 1
    fi
    actual=absent
  fi
  if [[ "$actual" != "$expected" ]]; then
    echo "FAIL $id: expected $expected, found $actual"
    exit 1
  fi
  count=$((count + 1))
done <<< "$rows"
echo "PASS $count/$count probes at $commit"
```

### Negative controls

1. Change AO-1 from `absent` to `present`. Expect `FAIL AO-1: expected present, found absent`.
2. Remove the entire `text` fence. Expect `FAIL inventory: expected one closed probe table` before any code probe.
3. Remove the S-01 row inside the fence. Expect `FAIL inventory: ordered probe IDs do not match` before any code probe.

## Mounted routes at the historical pin

Partner API paths below have the prefix `/api/engine`. `src/worker.ts` mounts the signed-in reads and stamped saves. Worker jobs use their separate auth path.

| Entry                                                                                                                                                    | Source and applicability                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/home/inbox?view=dashboard&contract=home-inbox.v6`, `/home/cards/:item_id`; POST `/home/marks`                                                      | `src/home-inbox.ts`, `src/home-marks.ts`. Home inbox requires its next-schema binding. Cover uses `cover=other` on the dashboard.               |
| GET `/updates`, `/updates/count`, `/updates/filings`, `/updates/changes`; POST `/updates/read`, `/updates/read-all`, `/updates/filings/:change_id/check` | `src/updates.ts` and Who did what read. Existing tabs, cursors, marks and mailbox scope are distinct from a visit receipt.                      |
| GET and POST `/preferences`, `/preferences/contract-date-warnings`                                                                                       | `src/preferences.ts`. The separate morning summary path is visible only on the newer commit.                                                    |
| GET `/proposals/:id`; POST `/proposals/:id/decision`                                                                                                     | `src/proposals.ts`. Jobs mount proposal creation and decisions under `/jobs/proposals` and mail lead intake under `/jobs/proposals/email-lead`. |
| GET `/deals/:deal`; GET and POST `/records/:kind/:id/visits`                                                                                             | `src/deals/routes.ts` and `src/record-visits.ts`. The paired app visit client already uses the exact visit path.                                |
| Scheduled Doc push and contract date workers                                                                                                             | `src/worker-entry.ts` invokes the dispatchers. No new public sender route is needed.                                                            |
| POST `/home/handoff` and triage selector                                                                                                                 | Proposed doors. Neither is mounted at the comparison pin.                                                                                       |
