# Current state at the pin

This drawing reads Engine `ff2a593d39182ce0bcfa1b6e9cafa4935dc3dff9` (origin/main, "Run marketing jobs independently per partner", #2131). The App lives in `app/` in the same repository, so one commit pins both. Deployment and production data are separate checks.

At the pin, the Phase 1 marketing engine and its first Marketing screen are merged. The screen opens in **Mine**, offers **All partners** and one button per other owner, and carries the choice in `?partner=`. It has three tabs: Queue (a day-grouped split list and a post detail), LinkedIn day 7 and Scorecard. The Engine already returns per-partner LinkedIn sync rows with an `owner`, Campaign Book templates stored as HTML or CSS in the `post_media` R2 bucket, and an approved marketing knowledge store whose private voice items are hidden from other partners by row security. Nothing at the pin shows a team snapshot, a calendar, a template gallery, a template preview, a brain view, or names for the idea and template averages.

## Keep or drop

| Unit                                          | Behavior and evidence at the pin                                                                                                                                 | Disposition                                                                                |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `GET /api/engine/marketing/queue?week=`       | One week of posts, accounts, partners (self first, partners, then companies), LinkedIn day-7 rows and the detector summary. `engine/marketing/queue.ts`.         | Keep. Add `title` to each `idea.sources[]` entry (MU-9, slice E1). No other field changes. |
| Idea sources in the queue                     | `idea_source` rows return `item_id` or `spike_key` only, so the App prints "Approved knowledge".                                                                 | Correct in E1: return the visible revision title. Drop the generic label in A2.            |
| `GET /api/engine/marketing/media/:documentId` | Streams post media with `nosniff` and `no-store`.                                                                                                                | Keep unchanged. The calendar thumbnails and slide switcher reuse it.                       |
| `GET /api/engine/marketing/syncs`             | Newest row per `(source, owner_party_id)`; `owner` is set only when the owner is a partner. `engine/marketing/sync-status.ts`.                                   | Keep unchanged. The App starts reading `owner` (MU-3).                                     |
| App `latestSync` / `SyncNotice`               | `latestSync` returns the first row for a source with no owner check, and the App schema drops `owner`. Partner A can see Partner B's sign-in notice in **Mine**. | Drop in A1. Replace with owner-matched `syncFor` and `syncNoticeFor` (MU-3).               |
| App partner view                              | `resolvePartnerView` maps an unknown `?partner=` to **Mine** but leaves the bad value in the address.                                                            | Keep the mapping, add canonical address rewrite (MU-1).                                    |
| App week change                               | `setQueue({ state: "loading" })` on every week change empties `partners`, so the switcher disappears and returns.                                                | Drop the flicker in A1: keep the last loaded partners while a week loads (MU-1).           |
| App status pills                              | `.marketing-badge.is-*` tints the background 16–18% of the status color; in the light theme the `*-ink` text measures 3.7–4.3:1. `app/css/marketing.css`.        | Correct in A1: tint at most 9% so every pill meets 4.5:1 in both themes (MU-14).           |
| App Queue split list                          | Day-grouped list, platform and needs-approval filters, one detail panel.                                                                                         | Keep as the **List** view (MU-6). Add the **Calendar** view and the review workspace (A2). |
| App Scorecard averages                        | Names come from the current week's queue, else "Earlier template" and "Earlier idea".                                                                            | Drop in A3. Names come from the brain read (MU-12).                                        |
| App proposed lessons                          | Approve and decline live in Scorecard (`function Lessons`) on the existing decision route.                                                                       | Move to the **Brain & voice** tab in A3 (one place only). Keep the route.                  |
| `marketing_week(owner, week)`                 | Security-definer brief granted to `engine_reader`; returns `day_7.ideas` and `day_7.templates` by ID only.                                                       | Keep unchanged. E2 calls it and joins names in the Engine read.                            |
| `post_day_7`, `marketing_day_7_averages`      | No `grant execute` to `engine_reader`; reachable only through `marketing_week`.                                                                                  | Keep. No migration: E2 reads averages through `marketing_week`.                            |
| `design_template` + `document`                | `name`, `format`, `document_id`, `introduced_on`, `retired_on`, `is_approved`; Campaign Book loader stores `text/html` or `text/css` in `post_media`.            | Keep unchanged. E2 reads them; only `text/html` gets a preview.                            |
| Rotation rules 1 and 7                        | Seeded 21-day template rest and 60-day freshness rules; enforcement stays in the database trigger.                                                               | Keep. The gallery shows rest dates and freshness; it never decides a post.                 |
| Knowledge row security                        | `knowledge_item` is visible when shared or private to `knowledge_partner()`.                                                                                     | Keep. The brain read relies on it so a voice guide never reaches another partner.          |
| Marketing knowledge topics                    | `marketing_voice`, `marketing_playbook`, `marketing_claims`, `marketing_visuals`, `marketing_learning`.                                                          | Keep. The brain read lists the first four.                                                 |
| Partner flag                                  | `app_user.is_account_partner` is generated from a fixed slug list in `schema/next.sql`.                                                                          | Keep for this batch. The App reads partners from the Engine and names none. Question Q2.   |
| Knowledge deep link                           | `/knowledge?item=&version=` opens a revision.                                                                                                                    | Keep. The brain view links to it.                                                          |
| App route `/marketing`                        | `app/js/routes.js` maps it to `marketing.html`.                                                                                                                  | Keep. No new route; new views are tabs and query values.                                   |
| Replay adapter                                | `.claude/skills/verify-engine/replay.py` at the pin.                                                                                                             | Keep. The fixture in this folder targets it.                                               |

Nothing else at the pin is dropped. No unit of this batch is already done. The batch adds no database migration.

## Source inventory

Run the Bash block from the repository root. It reads this file unless `DRAWING` names another copy. The 34 `K-` rows prove what the slices keep or must correct; `K-day7-not-granted` is expected absent. The 16 `N-` rows prove that each new unit is absent at the pin. The script checks the exact ordered probe IDs, prints every result, and fails on any mismatch.

```text
K-queue-route|engine|present|engine/marketing/queue.ts|"/marketing/queue"
K-queue-partners|engine|present|engine/marketing/queue.ts|function readPartners
K-queue-sources|engine|present|engine/marketing/queue.ts|selectFrom\("idea_source"\)
K-media-route|engine|present|engine/marketing/queue.ts|"/marketing/media/:documentId"
K-media-nosniff|engine|present|engine/marketing/queue.ts|"X-Content-Type-Options": "nosniff"
K-sync-latest|engine|present|engine/marketing/sync-status.ts|distinctOn\(\["m.source", "m.owner_party_id"\]\)
K-sync-owner|engine|present|engine/marketing/sync-status.ts|jsonb_build_object\('id', u.id, 'slug', u.slug, 'name', p.name\)
K-week-route|engine|present|engine/marketing/week.ts|"/marketing/week"
K-review-routes|engine|present|engine/marketing/review.ts|posts/:id/\$\{action\}
K-queue-mount|engine|present|engine/worker.ts|partnerApi.route\("/api/engine", partnerMarketingQueue\)
K-sync-mount|engine|present|engine/worker.ts|partnerApi.route\("/api/engine", syncStatus\)
K-metric-sync-owner|engine|present|schema/next.sql|unique nulls not distinct \(source, run_on, owner_party_id\)
K-template|engine|present|schema/next.sql|^create table design_template \(
K-rule-21|engine|present|schema/next.sql|'Allow at least 21 days between uses of a template on the same account'
K-rule-60|engine|present|schema/next.sql|'Use at least one template introduced in the last 60 days each week'
K-day7-averages|engine|present|schema/next.sql|create function marketing_day_7_averages\(as_of timestamptz\)
K-day7-not-granted|engine|absent|schema/next.sql|grant execute on function (post_day_7|marketing_day_7_averages)
K-week-grant|engine|present|schema/next.sql|grant execute on function marketing_week\(uuid,date\) to engine, engine_reader
K-knowledge-private|engine|present|schema/next.sql|private_to_user_id is null or private_to_user_id = knowledge_partner\(\)
K-marketing-topics|engine|present|schema/next.sql|\('marketing_claims', 'Marketing claims'\)
K-check-findings|engine|present|schema/next.sql|findings jsonb not null default '\[\]'
K-campaign-html|engine|present|scripts/load-campaign-book.ts|: "text/html";
K-app-tabs|engine|present|app/src/ui/marketing.tsx|\{ id: "scorecard", label: "Scorecard" \}
K-app-partner-view|engine|present|app/src/ui/marketing.tsx|function resolvePartnerView
K-app-sync-unscoped|engine|present|app/src/ui/marketing.tsx|return syncs.find\(\(sync\) => sync.source === source\);
K-app-week-flicker|engine|present|app/src/ui/marketing.tsx|setQueue\(\{ state: "loading" \}\);
K-app-generic-source|engine|present|app/src/ui/marketing-queue.tsx|"Approved knowledge"
K-app-split|engine|present|app/src/ui/marketing-queue.tsx|className="marketing-split"
K-app-earlier-template|engine|present|app/src/ui/marketing-scorecard.tsx|"Earlier template"
K-app-earlier-idea|engine|present|app/src/ui/marketing-scorecard.tsx|"Earlier idea"
K-app-lessons|engine|present|app/src/ui/marketing-scorecard.tsx|function Lessons
K-knowledge-link|engine|present|app/src/ui/knowledge.tsx|address.searchParams.set\("item", key.item_id\)
K-app-route|engine|present|app/js/routes.js|\["/marketing","marketing.html","/business"\]
K-replay-adapter|engine|present|.claude/skills/verify-engine/replay.py|def fixture_events
N-templates-mount|engine|absent|engine/worker.ts|marketingTemplates
N-brain-mount|engine|absent|engine/worker.ts|marketingBrain
N-preview-csp|engine|absent|engine/marketing/queue.ts|Content-Security-Policy
N-source-title|engine|absent|engine/marketing/queue.ts|knowledge_revision
N-app-sync-owner|engine|absent|app/src/ui/marketing.tsx|sync\.owner
N-app-templates-tab|engine|absent|app/src/ui/marketing.tsx|id: "templates"
N-app-brain-tab|engine|absent|app/src/ui/marketing.tsx|id: "brain"
N-app-snapshot|engine|absent|app/src/ui/marketing.tsx|teamSnapshot|Team snapshot
N-app-view-param|engine|absent|app/src/ui/marketing.tsx|searchParams\.(get|set)\("view"
N-app-calendar|engine|absent|app/src/ui/marketing-queue.tsx|calendar
N-app-sandbox|engine|absent|app/src/ui/marketing-queue.tsx|sandbox=
N-app-diff|engine|absent|app/src/ui/marketing-queue.tsx|captionDiff
N-app-named-averages|engine|absent|app/src/ui/marketing-scorecard.tsx|averages\.(ideas|templates)
N-test-snapshot|engine|absent|app/test/marketing.browser.ts|Team snapshot
N-test-templates|engine|absent|app/test/marketing.browser.ts|/api/engine/marketing/templates
N-screen-templates|engine|absent|docs/screens/marketing.md|## Templates
```

````sh
base=ff2a593d39182ce0bcfa1b6e9cafa4935dc3dff9
root=${ROOT:-.}
drawing=${DRAWING:-docs/marketing-ui-v2/current-state.md}
expected_ids='K-queue-route K-queue-partners K-queue-sources K-media-route K-media-nosniff K-sync-latest K-sync-owner K-week-route K-review-routes K-queue-mount K-sync-mount K-metric-sync-owner K-template K-rule-21 K-rule-60 K-day7-averages K-day7-not-granted K-week-grant K-knowledge-private K-marketing-topics K-check-findings K-campaign-html K-app-tabs K-app-partner-view K-app-sync-unscoped K-app-week-flicker K-app-generic-source K-app-split K-app-earlier-template K-app-earlier-idea K-app-lessons K-knowledge-link K-app-route K-replay-adapter N-templates-mount N-brain-mount N-preview-csp N-source-title N-app-sync-owner N-app-templates-tab N-app-brain-tab N-app-snapshot N-app-view-param N-app-calendar N-app-sandbox N-app-diff N-app-named-averages N-test-snapshot N-test-templates N-screen-templates'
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
test "$count" -eq 50 && test "$failed" -eq 0
````

Three negative controls use `DRAWING` with a modified copy of this file:

1. **Inverted expectation.** Change the `N-templates-mount` row from `absent` to `present`. The run prints `N-templates-mount absent (expected present) engine/worker.ts`, then `50 probes ran`, and exits 1.
2. **Missing fence.** Delete the ` ```text ` block. The run prints `Expected one closed probe table` and exits 1 before any probe.
3. **Dropped row.** Delete the `K-sync-owner` row and keep the fence. The run prints `Probe IDs missing, duplicated, extra or reordered` and exits 1.

The recorded outputs are in [verification](verification.md#gate-1-probe-record). Rerun the inventory on each lane's base before dispatch.

## Mounted routes and entry points at the pin

| Entry                                                               | Input and output evidence                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/engine/marketing/queue?week=<Monday>`                     | Partner read. `400 invalid_week` before any database use; `503 database_unavailable` without the binding; `400 unknown_owner` for a non-partner. `200 { week_start, partners, accounts, posts, linkedin_day_7, detector_summary }`.                                                    |
| `GET /api/engine/marketing/media/:documentId`                       | `404 not_found` for a bad ID or missing object; `200` bytes with the stored content type, `Content-Length`, `Accept-Ranges: bytes`, `nosniff`, `private, no-store`. One `Range: bytes=…` answers `206` with `Content-Range`, or `416` with `Content-Range: bytes */size` past the end. |
| `GET /api/engine/marketing/syncs`                                   | `200 { syncs: [{ source, run_on, outcome, posts_read, error, started_at, finished_at, owner }] }`; `owner` is `{ id, slug, name }` or `null`. `422 unauthenticated` without a user.                                                                                                    |
| `GET /api/engine/marketing/week?week=<Monday>`                      | `marketing_week(self, week)`: posts of the previous week with day-7 readings, `day_7` (accounts, ideas, templates by ID), rotation, cold audiences, fuel, lessons, demand, stale sources.                                                                                              |
| `POST /api/engine/marketing/posts/:id/{text,approval,cancellation}` | Existing review saves with idempotency keys; `409 version_conflict`, `409 review_closed`, `409 already_final`, `403 not_your_account`.                                                                                                                                                 |
| `POST /api/engine/knowledge/:item/:version/decision`                | Existing approve or decline of a proposed lesson.                                                                                                                                                                                                                                      |
| App `/marketing`                                                    | `app/marketing.html` loads `ui-marketing.generated.js` built from `app/src/ui/marketing.tsx`. Query values `tab` and `partner`.                                                                                                                                                        |
