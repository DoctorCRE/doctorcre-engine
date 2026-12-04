# Current state at the pin

This drawing reads Engine `b1eff735efbd50300645abd37e029423dca7abe7` (origin/main, "Remove archived drawings for shipped features", #2089). The app lives in `app/` in the same repository, so one commit pins both. Deployment and production data are separate checks.

At the pin, the marketing tables from the November drawing are merged: social accounts and sign-ins, platform metrics, ideas, design templates, platform formats, posts with versioned text, media and a one-hour review window, readings with explicit not-measured reasons, and the `posts_at_day_7` read. `POST /intake/posts`, `POST /intake/media` and `GET /intake/posts` are mounted behind the intake Access door. The knowledge store has items, revisions with partner approval, sources, scopes, topics, supersession and `gate_on` for company rules. Nothing at the pin drafts, approves, measures from Meta or LinkedIn, mints links, attributes leads, or shows a Marketing screen. The `review_close` and `readings` job slugs exist with no code that uses them.

## Keep or drop

| Unit                                         | Behavior and evidence at the pin                                                                                                                                                       | Disposition                                                                                                                                       |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `social_account`, `social_sign_in`           | Accounts per platform and owner party; tokens kept outside the database; `engine_publishes_from` gates the Engine publisher.                                                           | Keep unchanged. Phase 1 posts carry `external_publisher` instead of moving `engine_publishes_from`.                                               |
| `platform_metric`, `platform_format`         | Seeded metrics per platform with `reported_since`; offered formats per platform.                                                                                                       | Keep unchanged. Meta sync, the LinkedIn Chrome sync and the LinkedIn hand-entry fallback use these rows as the required metric list.              |
| `idea`                                       | `angle`, `hook`, `pillar` only.                                                                                                                                                        | Keep and extend: lineage columns, `idea_scope`, `idea_source` (#2091).                                                                            |
| `design_template`                            | `name` only.                                                                                                                                                                           | Keep and extend: `format`, `document_id`, `introduced_on`, `retired_on`, `is_approved` (#2091). The migration backfills `format` from past posts. |
| `post` status and moves                      | Five statuses; `post_status_moves`; `post_final`; `post_engine_publishes_from` for `scheduled` and `publishing`.                                                                       | Keep and extend: `drafted`, generated `approval_mode`, `approval_reasons`, `external_publisher`, exemption from the Engine-publisher rule.        |
| `post_text`                                  | Versioned, never overwritten; edits only while `scheduled` and before the window closes.                                                                                               | Keep; allow edits while `drafted` too.                                                                                                            |
| `post_media`                                 | Format and content-type rules; R2 documents.                                                                                                                                           | Keep unchanged.                                                                                                                                   |
| `post_review`                                | `edited`, `cancelled`, `no_response`; window and post-status rules.                                                                                                                    | Keep and extend: `approved` on an exact text version by a partner; one approval per version.                                                      |
| `measurement`                                | Value or reason, never both; readings after publishing; never rewritten.                                                                                                               | Keep unchanged. New sources `meta_insights`, `linkedin_chrome` and `entered_by_hand`.                                                             |
| `posts_at_day_7(as_of)`                      | Best and worst post per account at day 7; missing readings leave a post out.                                                                                                           | Keep its output. Extract the per-post core into `post_day_7(as_of)` and reuse it for idea and template averages (#2092).                          |
| Intake routes                                | `POST /intake/posts`, `POST /intake/media`, `GET /intake/posts?week=`, `GET /intake/posts/:id`; refusal map in `engine/post-intake.ts`.                                                | Keep and extend `POST /intake/posts` (#2091), add links (#2092). Keep media limits in `engine/post-media.ts`.                                     |
| Knowledge store                              | Items with `private_to_user_id`; revisions with partner approval; optional `knowledge_scope` selectors; one proposal per item; `gate_on` limited to five targets; 17 brokerage topics. | Keep. Add five marketing topics and the `marketing_post` gate target (#2091). Reuse the decision route for lessons (#2097).                       |
| `how_found` `marketing_post`                 | Seeded only by the copy migration `schema/copy-leads-clients.sql`, not by `schema/next.sql`.                                                                                           | Keep. Add an idempotent seed to `schema/next.sql` so attribution tests run on a fresh database (#2092).                                           |
| Jobs `publisher`, `readings`, `review_close` | Job slugs exist; tests use `publisher`; no code writes `no_response`.                                                                                                                  | Keep the slugs. New code stamps with them (#2093, #2096).                                                                                         |
| Minute cron                                  | `engine/worker-entry.ts` `scheduled()` runs every minute and fans out jobs.                                                                                                            | Keep. Add the Meta sync, close sweep and bridge to the fan-out.                                                                                   |
| App routes                                   | `app/js/routes.js` lists screens; no `/marketing`.                                                                                                                                     | Keep. Add `/marketing` (#2097).                                                                                                                   |

Nothing at the pin is dropped. No unit of this batch is already done.

## Source inventory

Run the Bash block from the repository root. It reads this file unless `DRAWING` names another copy. The 32 `K-` rows prove what the slices keep or must correct. The 23 `N-` rows prove that each new unit is absent at the pin. The script checks the exact ordered probe IDs, prints every result, and fails on any mismatch.

```text
K-social-account|engine|present|schema/next.sql|^create table social_account \(
K-post-status|engine|present|schema/next.sql|check \(status in \('scheduled', 'publishing', 'published', 'failed', 'cancelled'\)\)
K-engine-publishes|engine|present|schema/next.sql|create function post_engine_publishes_from
K-text-window|engine|present|schema/next.sql|create function post_text_before_review_closes
K-review-outcomes|engine|present|schema/next.sql|outcome text not null check \(outcome in \('edited', 'cancelled', 'no_response'\)\)
K-review-window|engine|present|schema/next.sql|create function post_review_in_window
K-measurement|engine|present|schema/next.sql|constraint measurement_value_or_reason
K-day-7|engine|present|schema/next.sql|create function posts_at_day_7\(as_of timestamptz\)
K-idea|engine|present|schema/next.sql|^create table idea \(
K-template|engine|present|schema/next.sql|^create table design_template \(
K-knowledge-private|engine|present|schema/next.sql|private_to_user_id uuid,
K-knowledge-status|engine|present|schema/next.sql|status in \('draft', 'proposed', 'approved', 'declined', 'retired', 'reference'\)
K-gate-on|engine|present|schema/next.sql|gate_on <@ array\['advisory', 'email_draft', 'save_plan', 'deal_save', 'document_draft'\]
K-one-proposal|engine|present|schema/next.sql|create unique index knowledge_revision_one_proposal
K-knowledge-source|engine|present|schema/next.sql|^create table knowledge_source \(
K-knowledge-scope|engine|present|schema/next.sql|^create table knowledge_scope \(
K-knowledge-topic|engine|present|schema/next.sql|^create table knowledge_topic \(
K-supersession|engine|present|schema/next.sql|^create table knowledge_supersession \(
K-topics-seed|engine|present|schema/next.sql|\('case_study', 'Case study'\)
K-jobs|engine|present|schema/next.sql|\('review_close', 'Review close'\)
K-how-found|engine|present|schema/copy-leads-clients.sql|\('marketing_post', 'Marketing post'\)
K-intake-mount|engine|present|engine/worker.ts|app.route\("/intake", intake\)
K-intake-refusals|engine|present|engine/post-intake.ts|post_engine_publishes_from: "before_engine_publishes_from"
K-intake-week|engine|present|engine/post-intake.ts|intake.get\("/posts"
K-intake-media|engine|present|engine/post-intake.ts|intake.post\("/media"
K-media-limits|engine|present|engine/post-media.ts|const MAX_PAGES = 300
K-decision-route|engine|present|engine/knowledge/review.ts|\$\{revisionPath\}/decision
K-knowledge-mount|engine|present|engine/worker.ts|partnerApi.route\("/api/engine", knowledgeReview\)
K-cron|engine|present|engine/worker-entry.ts|scheduled\(
K-app-routes|engine|present|app/js/routes.js|\["/knowledge","knowledge.html","/business"\]
K-docs-marketing|engine|present|docs/new-database.md|^## Marketing
K-how-found-next|engine|absent|schema/next.sql|'marketing_post'
N-drafted|engine|absent|schema/next.sql|'drafted'
N-approval-mode|engine|absent|schema/next.sql|approval_mode
N-approved-review|engine|absent|schema/next.sql|check \(outcome in \([^)]*'approved'
N-external-publisher|engine|absent|schema/next.sql|external_publisher
N-rotation-rule|engine|absent|schema/next.sql|create table rotation_rule
N-quality-check|engine|absent|schema/next.sql|create table post_quality_check
N-idea-lineage|engine|absent|schema/next.sql|builds_on_idea_id
N-idea-scope|engine|absent|schema/next.sql|create table idea_scope
N-idea-source|engine|absent|schema/next.sql|create table idea_source
N-template-lifecycle|engine|absent|schema/next.sql|alter table design_template
N-marketing-topics|engine|absent|schema/next.sql|'marketing_voice'
N-post-handoff|engine|absent|schema/next.sql|create table post_handoff
N-day-7-core|engine|absent|schema/next.sql|post_day_7
N-marketing-week|engine|absent|schema/next.sql|marketing_week
N-tracked-link|engine|absent|schema/next.sql|create table tracked_link
N-link-click|engine|absent|schema/next.sql|create table link_click
N-attribution|engine|absent|schema/next.sql|create table marketing_attribution
N-metric-sync|engine|absent|schema/next.sql|create table metric_sync
N-intake-fields|engine|absent|engine/post-intake.ts|approval_reasons|quality_checks|idea_id
N-partner-routes|engine|absent|engine/worker.ts|marketing
N-go-route|engine|absent|engine/worker.ts|"/go
N-meta-sync|engine|absent|engine/worker-entry.ts|meta|insights
N-app-screen|engine|absent|app/js/routes.js|/marketing
```

````sh
base=b1eff735efbd50300645abd37e029423dca7abe7
root=${ROOT:-.}
drawing=${DRAWING:-docs/marketing-engine/current-state.md}
expected_ids='K-social-account K-post-status K-engine-publishes K-text-window K-review-outcomes K-review-window K-measurement K-day-7 K-idea K-template K-knowledge-private K-knowledge-status K-gate-on K-one-proposal K-knowledge-source K-knowledge-scope K-knowledge-topic K-supersession K-topics-seed K-jobs K-how-found K-intake-mount K-intake-refusals K-intake-week K-intake-media K-media-limits K-decision-route K-knowledge-mount K-cron K-app-routes K-docs-marketing K-how-found-next N-drafted N-approval-mode N-approved-review N-external-publisher N-rotation-rule N-quality-check N-idea-lineage N-idea-scope N-idea-source N-template-lifecycle N-marketing-topics N-post-handoff N-day-7-core N-marketing-week N-tracked-link N-link-click N-attribution N-metric-sync N-intake-fields N-partner-routes N-go-route N-meta-sync N-app-screen'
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
test "$count" -eq 55 && test "$failed" -eq 0
````

Three negative controls use `DRAWING` with a modified copy of this file:

1. **Inverted expectation.** Change the `N-rotation-rule` row from `absent` to `present`. The run prints `N-rotation-rule absent (expected present) schema/next.sql`, then `55 probes ran`, and exits 1.
2. **Missing fence.** Delete the ` ```text ` block. The run prints `Expected one closed probe table` and exits 1 before any probe.
3. **Dropped row.** Delete the `K-cron` row and keep the fence. The run prints `Probe IDs missing, duplicated, extra or reordered` and exits 1.

The recorded outputs are in [verification](verification.md#gate-1-probe-record). Rerun the inventory on each lane's base before dispatch.

## Mounted routes and entry points at the pin

| Entry                                                                   | Input and output evidence                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /intake/posts`                                                    | Access door `intake`, job `intake`. Strict body: `id`, `social_account_id`, `format`, `scheduled_at`, `text`, `media[]`. `201` returns the stored post with latest text and media. `400 invalid_post`; `409 post_exists`; `422` mapped refusals including `before_engine_publishes_from`, `format_not_offered`, `blank_text`, `unknown_account`, `unknown_document`. |
| `POST /intake/media`                                                    | Streams a file into R2 after type, size, pixel and page checks. `201 { document_id, content_type }`. `411 length_required`; `400 name_required`; `422` refusals from `engine/post-media.ts`.                                                                                                                                                                         |
| `GET /intake/posts?week=<Monday>`, `GET /intake/posts/:id`              | The week's posts in Central time, or one post. `400 invalid_week`; `404 not_found`.                                                                                                                                                                                                                                                                                  |
| `GET /api/engine/knowledge`, `GET /api/engine/knowledge/:item/:version` | Partner knowledge list and revision detail.                                                                                                                                                                                                                                                                                                                          |
| `POST /api/engine/knowledge/:item/:version/decision`                    | Partner-only. `idempotency_key`, `decision`; `approve` and `retire` also take `effective_on` and `last_checked_on`. `409 version_conflict` on a status mismatch; `403 AUTHORIZATION_REFUSED` without a user.                                                                                                                                                         |
| `/jobs/*`                                                               | Access door `jobs` with a job stamp. No marketing job is mounted.                                                                                                                                                                                                                                                                                                    |
| Minute cron (`engine/worker-entry.ts`)                                  | Fans out phone push, contract date warnings, morning digest and other jobs. No marketing work.                                                                                                                                                                                                                                                                       |
| App `/knowledge`                                                        | `app/js/routes.js` maps it to `knowledge.html`. No `/marketing` route or navigation item.                                                                                                                                                                                                                                                                            |
