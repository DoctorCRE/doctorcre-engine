# Current state at the pin

This drawing reads Engine `56b8e5de12b6d11dc5ccac1e4edc6670b6ca623c` (origin/main, "Backfill deal plans and history across open and closed deals from verified sources", #2155). The App and the studio live in the same repository, so one commit pins all three. Production data and deployed bindings are separate checks ([verification](verification.md#before-dispatch)).

At the pin, Phase 1 marketing publishes every post through the Blotato bridge. The schema already anticipates direct publishing: `social_account.engine_publishes_from` exists with a trigger that refuses an Engine post before it, `social_sign_in` exists with the rule that tokens live in Workers KV, and `post_status_moves` lets only a claim reach `publishing`. Nothing at the pin signs in to a platform, holds a token, binds `SOCIAL_TOKENS`, prepares media, or sends a post itself, and nothing stops a Blotato post from being scheduled after a cut-over time.

## Keep or drop

| Unit                                   | Behavior and evidence at the pin                                                                                                                                                                                                                                                         | Disposition                                                                                |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Blotato bridge                         | `runPublisher` selects only `external_publisher = 'blotato'` posts (`engine/marketing/bridge.ts:482`), submits, patches, cancels and reads back delivery, failing `delivery_unconfirmed` after 120 minutes (`:349`). Runs every minute after review close (`engine/worker-entry.ts:67`). | Keep unchanged (DP-17).                                                                    |
| `social_account.engine_publishes_from` | Column at `schema/next.sql:2871`; the Engine role has no update grant (`:4970` grants only `handle`, `platform_account_id`).                                                                                                                                                             | Keep as the cut-over time (DP-7, D-7).                                                     |
| `post_engine_publishes_from` trigger   | Refuses an Engine post (`external_publisher is null`) scheduled before the cut-over (`schema/next.sql:3043`).                                                                                                                                                                            | Keep. Add the opposite direction and the social account guard (E1).                        |
| `post.external_publisher`              | `check (external_publisher = 'blotato')` (`schema/next.sql:2986`); null means the Engine.                                                                                                                                                                                                | Keep. Intake now sets it from the cut-over (E2).                                           |
| Intake `external_publisher` input      | `z.literal("blotato").nullish()` (`engine/post-intake.ts:87`); the studio always sends `"blotato"` (`studio/marketing/weekly.ts:340`).                                                                                                                                                   | Drop in E2. The Engine decides (D-6).                                                      |
| `social_sign_in`                       | Table at `schema/next.sql:2881`; tokens never in the database (`:2880`). No code writes it.                                                                                                                                                                                              | Keep. E3 writes one row per sign-in.                                                       |
| `platform_format`                      | X offers `video` (`schema/next.sql:2962`); Facebook offers no `photo_set` (`:2964`).                                                                                                                                                                                                     | Correct in E1: drop X video (O-4), add Facebook several photos (D-14).                     |
| `social_account` owner                 | Any party may own any platform's social account.                                                                                                                                                                                                                                         | Correct in E1: X only for account partners (`social_account_x_personal`).                  |
| `post_handoff`                         | `action in ('submit', 'cancel')` (`schema/next.sql:3529`), select and insert for the Engine.                                                                                                                                                                                             | Keep; add `'prepare'` (D-9).                                                               |
| `post_status_moves`                    | Only `scheduled → publishing → published / failed` reaches a final send state (`schema/next.sql:3040`).                                                                                                                                                                                  | Keep; the direct publisher claims through it (DP-10).                                      |
| `post_failed_or_cancelled_says_why`    | A failed post must carry a reason (`schema/next.sql:2999`).                                                                                                                                                                                                                              | Keep; every DP-16 failure names one.                                                       |
| Review close                           | Text edits stop an hour before the post (`schema/next.sql:3084`).                                                                                                                                                                                                                        | Keep; prepare starts then (D-8).                                                           |
| Instagram JPEG rule                    | `post_media_instagram_jpeg` (`schema/next.sql:3116`).                                                                                                                                                                                                                                    | Keep.                                                                                      |
| Post media signer                      | `signedMediaUrl` (`engine/post-media.ts:330`) with 24-hour URLs (`:32`).                                                                                                                                                                                                                 | Keep; Meta prepares from it (D-10).                                                        |
| Studio firewall                        | Link and media findings only (`studio/marketing/weekly.ts:281`), recorded as `compliance_firewall`.                                                                                                                                                                                      | Keep. The Engine adds the brand firewall at intake and before sending (DP-8).              |
| Meta insights sync                     | `META_INSIGHTS_TOKEN(S)` secrets (`engine/marketing/meta-sync.ts:9`), Graph `v25.0` (`:115`).                                                                                                                                                                                            | Keep unchanged. Its token stays separate from sign-in tokens; Graph version shared (D-15). |
| Cron                                   | `"crons": ["* * * * *"]` in both environments (`wrangler.jsonc:18`, `:82`).                                                                                                                                                                                                              | Keep; no trigger change.                                                                   |
| Marketing tabs                         | Queue, LinkedIn day 7, Templates, Scorecard, Brain & voice (`app/src/ui/marketing.tsx:323`).                                                                                                                                                                                             | Keep; append Accounts (A1).                                                                |
| Failed post label                      | `Failed: ${words(post.reason)}` (`app/src/ui/marketing-review.tsx:51`).                                                                                                                                                                                                                  | Keep as the fallback; add drawn labels (A1).                                               |

## Source inventory

Run the Bash block from the repository root. It reads this file unless `DRAWING` names another copy. The 33 `K-` rows prove what the slices keep or must correct. The 15 `N-` rows prove that each new unit is absent at the pin. The script checks the exact ordered probe IDs, prints every result, and fails on any mismatch.

```text
K-sign-in-table|engine|present|schema/next.sql|^create table social_sign_in \(
K-token-outside-db|engine|present|schema/next.sql|The token lives in Workers KV, never in the database
K-cutover-column|engine|present|schema/next.sql|engine_publishes_from timestamptz,
K-engine-direction|engine|present|schema/next.sql|create function post_engine_publishes_from\(\)
K-external-publisher|engine|present|schema/next.sql|external_publisher text check \(external_publisher = 'blotato'\)
K-status-moves|engine|present|schema/next.sql|create trigger post_status_moves
K-post-grant|engine|present|schema/next.sql|grant update \(status, reason, platform_post_id, published_at\) on post to engine
K-account-grant|engine|present|schema/next.sql|grant update \(handle, platform_account_id\) on social_account to engine
K-handoff-actions|engine|present|schema/next.sql|action in \('submit', 'cancel'\)
K-x-video-offered|engine|present|schema/next.sql|\('x', array\['text', 'photo', 'photo_set', 'video'\]\)
K-facebook-formats|engine|present|schema/next.sql|\('facebook', array\['text', 'photo', 'video'\]\)
K-instagram-jpeg|engine|present|schema/next.sql|create trigger post_media_instagram_jpeg
K-review-close|engine|present|schema/next.sql|create trigger post_text_before_review_closes
K-partner-key|engine|present|schema/next.sql|unique \(id, is_account_partner\)
K-failed-says-why|engine|present|schema/next.sql|constraint post_failed_or_cancelled_says_why
K-bridge-blotato-only|engine|present|engine/marketing/bridge.ts|where p\.external_publisher = 'blotato'
K-bridge-unconfirmed|engine|present|engine/marketing/bridge.ts|"delivery_unconfirmed"
K-bridge-cron|engine|present|engine/worker-entry.ts|runPublisher\(env\)
K-review-close-cron|engine|present|engine/worker-entry.ts|runReviewClose\(env, scheduledAt\)
K-studio-blotato|engine|present|studio/marketing/weekly.ts|external_publisher: "blotato"
K-studio-firewall|engine|present|studio/marketing/weekly.ts|linkFindings\(blocks\)
K-intake-publisher-field|engine|present|engine/post-intake.ts|external_publisher: z\.literal\("blotato"\)\.nullish\(\)
K-intake-cutover-refusal|engine|present|engine/post-intake.ts|post_engine_publishes_from: "before_engine_publishes_from"
K-intake-strict|engine|present|engine/post-intake.ts|const postInput = z
K-cron-every-minute|engine|present|wrangler.jsonc|"crons": \["\* \* \* \* \*"\]
K-media-signer|engine|present|engine/post-media.ts|export async function signedMediaUrl
K-media-url-day|engine|present|engine/post-media.ts|URL_LIFETIME_SECONDS = 24 \* 60 \* 60
K-meta-insights-token|engine|present|engine/marketing/meta-sync.ts|META_INSIGHTS_TOKEN\?: string
K-graph-version|engine|present|engine/marketing/meta-sync.ts|graph\.facebook\.com/v25\.0
K-sync-mount|engine|present|engine/worker.ts|partnerApi\.route\("/api/engine", syncStatus\)
K-app-tabs|engine|present|app/src/ui/marketing.tsx|\{ id: "brain", label: "Brain & voice" \}
K-app-failed-label|engine|present|app/src/ui/marketing-review.tsx|Failed: \$\{words\(post\.reason\)
K-replay-adapter|engine|present|.claude/skills/verify-engine/replay.py|def fixture_events
N-kv-binding|engine|absent|wrangler.jsonc|SOCIAL_TOKENS
N-sign-in-mount|engine|absent|engine/worker.ts|socialSignIn
N-direct-cron|engine|absent|engine/worker-entry.ts|runDirectPublisher
N-prepare-action|engine|absent|schema/next.sql|'prepare'
N-blotato-direction|engine|absent|schema/next.sql|post_blotato_before_engine_publishes_from
N-account-guard|engine|absent|schema/next.sql|social_account_one_publisher
N-x-personal|engine|absent|schema/next.sql|social_account_x_personal
N-reply-column|engine|absent|schema/next.sql|x_reply_to
N-brand-term|engine|absent|schema/next.sql|create table brand_term
N-intake-routing|engine|absent|engine/post-intake.ts|publisherFor
N-intake-firewall|engine|absent|engine/post-intake.ts|brand_firewall
N-intake-platform-rules|engine|absent|engine/post-intake.ts|platform_rules
N-app-accounts-tab|engine|absent|app/src/ui/marketing.tsx|id: "accounts"
N-app-unconfirmed-label|engine|absent|app/src/ui/marketing-review.tsx|delivery_unconfirmed
N-screen-accounts|engine|absent|docs/screens/marketing.md|^## Accounts
```

````sh
base=56b8e5de12b6d11dc5ccac1e4edc6670b6ca623c
root=${ROOT:-.}
drawing=${DRAWING:-docs/marketing-direct-publishing/current-state.md}
expected_ids='K-sign-in-table K-token-outside-db K-cutover-column K-engine-direction K-external-publisher K-status-moves K-post-grant K-account-grant K-handoff-actions K-x-video-offered K-facebook-formats K-instagram-jpeg K-review-close K-partner-key K-failed-says-why K-bridge-blotato-only K-bridge-unconfirmed K-bridge-cron K-review-close-cron K-studio-blotato K-studio-firewall K-intake-publisher-field K-intake-cutover-refusal K-intake-strict K-cron-every-minute K-media-signer K-media-url-day K-meta-insights-token K-graph-version K-sync-mount K-app-tabs K-app-failed-label K-replay-adapter N-kv-binding N-sign-in-mount N-direct-cron N-prepare-action N-blotato-direction N-account-guard N-x-personal N-reply-column N-brand-term N-intake-routing N-intake-firewall N-intake-platform-rules N-app-accounts-tab N-app-unconfirmed-label N-screen-accounts'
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
test "$count" -eq 48 && test "$failed" -eq 0
````

Three negative controls use `DRAWING` with a modified copy of this file:

1. **Inverted expectation.** Change the `N-kv-binding` row from `absent` to `present`. The run prints `N-kv-binding absent (expected present) wrangler.jsonc`, then `48 probes ran`, and exits 1.
2. **Missing fence.** Delete the ` ```text ` block. The run prints `Expected one closed probe table` and exits 1 before any probe.
3. **Dropped row.** Delete the `K-engine-direction` row and keep the fence. The run prints `Probe IDs missing, duplicated, extra or reordered` and exits 1.

The recorded outputs are in [verification](verification.md#gate-1-probe-record). Rerun the inventory on each lane's base before dispatch.

## Mounted routes and entry points at the pin

| Entry                                                               | Input and output evidence                                                                                                                                                 |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /intake/posts`                                                | Studio intake. Strict body including `external_publisher` (`'blotato'` or absent); refusals mapped by `REFUSALS`, `422` for rules, `409 post_exists`, `400 invalid_post`. |
| `scheduled()` every minute                                          | `runReviewClose`, then `runPublisher` (Blotato only), beside Meta insights and the other jobs (`engine/worker-entry.ts:47`).                                              |
| `GET /api/engine/marketing/syncs`                                   | Partner read of `metric_sync`; `422 unauthenticated` without a partner. Pattern for DP-1's refusals.                                                                      |
| `GET /api/engine/marketing/queue?week=`                             | Returns `external_publisher` per post; unchanged here.                                                                                                                    |
| `POST /api/engine/marketing/posts/:id/{text,approval,cancellation}` | Review saves; unchanged. Edits stop at review close.                                                                                                                      |
| App `/marketing`                                                    | Five tabs, `tab` and `partner` query values.                                                                                                                              |
| Not present                                                         | `/api/engine/marketing/accounts`, `/connect`, `/disconnect`, `/sign-in/:provider/callback`, `SOCIAL_TOKENS`, `runDirectPublisher`.                                        |
