# Current state at the pin

This drawing reads Engine `52f11aeec96885b4807ff1bac42483871e3c798d` (origin/main, "Ask Doc fills a computer screen and keeps the conversation on a phone", #2179), which already contains Batch 2A direct publishing (#2210) and the code probe (`scripts/code-probe/code-probe.mjs`, #2211). The App and the studio live in the same repository, so one commit pins all three. Production data, the Meta ad account and deployed secrets are separate checks ([verification](verification.md#before-dispatch)).

At the pin, marketing publishes organic posts through Blotato or directly, records tracked-link clicks, and attributes leads to posts. Nothing at the pin creates, pays for, reads or stops a Meta ad; no table holds money in cents; no Engine token can manage ads; and the Scorecard shows only organic results.

## Keep or drop

| Unit                                | Behavior and evidence at the pin                                                                                                                                                     | Disposition                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `tracked_link`                      | `code` primary key, `post_id not null references post`, `unique (code, post_id)` (`schema/next.sql:3526`).                                                                           | Keep. E1 adds `ad_id` and `tracked_link_ad_promotes_post`, one link per ad (PA-11, D-11).             |
| `link_click`                        | `is_bot` per click, index on `(code, clicked_at)` (`schema/next.sql:3533`).                                                                                                          | Keep unchanged; PA-12 counts human clicks per code.                                                   |
| `/go/:code` redirect                | `trackedLinkRedirects` (`engine/marketing/links.ts:59`) records the click and redirects; `mintPostLinks` (`:21`) makes seven-character codes.                                        | Keep unchanged; PA-2 mints the ad's code with the same rule.                                          |
| `marketing_attribution`             | One row per lead party: `how` in `tracked_link`, `lead_said`, `partner_judgment`, a link code tied to its post (`schema/next.sql:3541`), only for parties found by a marketing post. | Keep unchanged. An ad's code makes the lead the ad's (PA-11).                                         |
| `post_final` and `post_text`        | A published post never changes (`schema/next.sql:3018`); text edits are new versions.                                                                                                | Keep. An ad pins a published Facebook post's text version as its creative (D-10).                     |
| `app_user.is_account_partner`       | Generated, with `unique (id, is_account_partner)` (`schema/next.sql:78`).                                                                                                            | Keep. `ad_approval_by_account_partner` keys on it (D-1).                                              |
| `save_receipt` and `runNextSave`    | Partner saves land once per `idempotency_key` under an advisory lock (`engine/next-save.ts:29`, `:50`).                                                                              | Keep. Every PA save uses it.                                                                          |
| Money columns                       | Commissions use `numeric(14, 2)` (`schema/next.sql:3582`); no `_cents` column exists.                                                                                                | Keep commissions. Ads use `bigint` cents (D-12).                                                      |
| `metric_sync`                       | Sources `meta_insights` and `linkedin_chrome` (`schema/next.sql:3514`).                                                                                                              | Keep unchanged. Ad readings are their own table (PA-9).                                               |
| Meta insights sync                  | `META_INSIGHTS_TOKEN(S)` (`engine/marketing/meta-sync.ts:9`), Graph `v25.0` (`:115`), run from `scheduled()` (`engine/worker-entry.ts:78`).                                          | Keep unchanged. The ads token is separate (D-2); same Graph version (D-14).                           |
| Meta sign-in scopes                 | Publishing scopes only (`engine/marketing/oauth-providers.ts:19`); no `ads_management`.                                                                                              | Keep unchanged (D-2, Q2).                                                                             |
| Direct publisher and Blotato bridge | Both run every minute after review close (`engine/worker-entry.ts:73`).                                                                                                              | Keep unchanged. `runPaidAds` runs beside them with its own `.catch`.                                  |
| Cron                                | `"crons": ["* * * * *"]` in both environments (`wrangler.jsonc:18`, `:85`); `controller.noRetry()`.                                                                                  | Keep; no trigger change. Readings run on 15-minute marks inside the minute cron.                      |
| `wrangler.jsonc` secrets            | No Meta ads value.                                                                                                                                                                   | Keep. `META_ADS_TOKEN` and `META_AD_ACCOUNT_ID` are Worker secrets, not listed in `secrets.required`. |
| Marketing tabs                      | Queue, LinkedIn day 7, Templates, Scorecard, Brain & voice, Accounts (`app/src/ui/marketing.tsx:345`).                                                                               | Keep; append Paid ads (A1).                                                                           |
| Scorecard                           | Organic clicks from `week.demand.links` (`app/src/ui/marketing-scorecard.tsx:60`).                                                                                                   | Keep; add the Paid ads pane (PA-14).                                                                  |
| Code probe                          | Flags `fetch` among network calls, and scores idempotent mutations, transaction atomicity and money handling (`scripts/code-probe/code-probe.mjs:25`, `rubric.json`).                | Keep; every drawn flow is shaped to pass it (D-5, D-12).                                              |

## Source inventory

Run the Bash block from the repository root. It reads this file unless `DRAWING` names another copy. The 34 `K-` rows prove what the slices keep. The 17 `N-` rows prove that each new unit is absent at the pin. The script checks the exact ordered probe IDs, prints every result, and fails on any mismatch.

```text
K-tracked-link-table|engine|present|schema/next.sql|^create table tracked_link \(
K-tracked-link-post-key|engine|present|schema/next.sql|unique \(code, post_id\)
K-link-click-bot|engine|present|schema/next.sql|is_bot boolean not null
K-link-click-index|engine|present|schema/next.sql|create index link_click_code_time on link_click \(code, clicked_at\)
K-attribution-how|engine|present|schema/next.sql|how text not null check \(how in \('tracked_link', 'lead_said', 'partner_judgment'\)\)
K-attribution-link-key|engine|present|schema/next.sql|constraint marketing_attribution_link_not_for_post foreign key
K-attribution-found-by-post|engine|present|schema/next.sql|create constraint trigger marketing_attribution_party_found_by_post
K-post-final|engine|present|schema/next.sql|create trigger post_final before update on post
K-post-text-versions|engine|present|schema/next.sql|^create table post_text \(
K-partner-key|engine|present|schema/next.sql|unique \(id, is_account_partner\)
K-save-receipt|engine|present|schema/next.sql|^create table save_receipt \(
K-metric-sync-sources|engine|present|schema/next.sql|source text not null check \(source in \('meta_insights', 'linkedin_chrome'\)\)
K-numeric-money|engine|present|schema/next.sql|expected numeric\(14, 2\) check \(expected > 0\)
K-graph-version-sync|engine|present|engine/marketing/meta-sync.ts|graph\.facebook\.com/v25\.0
K-insights-token|engine|present|engine/marketing/meta-sync.ts|META_INSIGHTS_TOKEN\?: string
K-graph-version-sign-in|engine|present|engine/marketing/oauth-providers.ts|const graph = "https://graph\.facebook\.com/v25\.0"
K-publishing-scopes|engine|present|engine/marketing/oauth-providers.ts|pages_manage_posts
K-link-redirect|engine|present|engine/marketing/links.ts|export const trackedLinkRedirects
K-link-minter|engine|present|engine/marketing/links.ts|export async function mintPostLinks
K-run-next-save|engine|present|engine/next-save.ts|export function runNextSave
K-save-lock|engine|present|engine/next-save.ts|pg_advisory_xact_lock
K-direct-cron|engine|present|engine/worker-entry.ts|runDirectPublisher\(env\)
K-meta-sync-cron|engine|present|engine/worker-entry.ts|runMetaSync\(env, scheduledAt\)
K-no-retry|engine|present|engine/worker-entry.ts|controller\.noRetry\(\)
K-cron-every-minute|engine|present|wrangler.jsonc|"crons": \["\* \* \* \* \*"\]
K-sign-in-mount|engine|present|engine/worker.ts|partnerApi\.route\("/api/engine", socialSignIn\)
K-app-accounts-tab|engine|present|app/src/ui/marketing.tsx|\{ id: "accounts", label: "Accounts" \}
K-scorecard-clicks|engine|present|app/src/ui/marketing-scorecard.tsx|const clicks = week\.demand\.links\.reduce
K-screen-scorecard|engine|present|docs/screens/marketing.md|^## Scorecard
K-code-probe-net|engine|present|scripts/code-probe/code-probe.mjs|const netCalls = /\^\(\?:fetch
K-code-probe-idempotent|engine|present|scripts/code-probe/rubric.json|"name": "idempotent_mutations"
K-code-probe-tx|engine|present|scripts/code-probe/rubric.json|"name": "tx_atomicity_locks"
K-code-probe-money|engine|present|scripts/code-probe/rubric.json|"name": "cre_dates_money"
K-replay-adapter|engine|present|.claude/skills/verify-engine/replay.py|def fixture_events
N-ad-table|engine|absent|schema/next.sql|^create table ad \(
N-ad-version|engine|absent|schema/next.sql|create table ad_version
N-ad-approval|engine|absent|schema/next.sql|create table ad_approval
N-ad-handoff|engine|absent|schema/next.sql|create table ad_handoff
N-ad-control|engine|absent|schema/next.sql|create table ad_control
N-spend-ceiling|engine|absent|schema/next.sql|create table ad_spend_ceiling
N-spend-reading|engine|absent|schema/next.sql|create table ad_spend_reading
N-tracked-link-ad|engine|absent|schema/next.sql|tracked_link_ad_promotes_post
N-cents-columns|engine|absent|schema/next.sql|_cents bigint
N-ads-scope|engine|absent|engine/marketing/oauth-providers.ts|ads_management
N-ads-secret-binding|engine|absent|wrangler.jsonc|META_ADS
N-ads-mount|engine|absent|engine/worker.ts|paidAds
N-controls-mount|engine|absent|engine/worker.ts|adControls
N-ads-cron|engine|absent|engine/worker-entry.ts|runPaidAds
N-app-ads-tab|engine|absent|app/src/ui/marketing.tsx|id: "ads"
N-scorecard-paid|engine|absent|app/src/ui/marketing-scorecard.tsx|Paid ads this month
N-screen-paid-ads|engine|absent|docs/screens/marketing.md|^## Paid ads
```

````sh
base=52f11aeec96885b4807ff1bac42483871e3c798d
root=${ROOT:-.}
drawing=${DRAWING:-docs/marketing-paid-ads/current-state.md}
expected_ids='K-tracked-link-table K-tracked-link-post-key K-link-click-bot K-link-click-index K-attribution-how K-attribution-link-key K-attribution-found-by-post K-post-final K-post-text-versions K-partner-key K-save-receipt K-metric-sync-sources K-numeric-money K-graph-version-sync K-insights-token K-graph-version-sign-in K-publishing-scopes K-link-redirect K-link-minter K-run-next-save K-save-lock K-direct-cron K-meta-sync-cron K-no-retry K-cron-every-minute K-sign-in-mount K-app-accounts-tab K-scorecard-clicks K-screen-scorecard K-code-probe-net K-code-probe-idempotent K-code-probe-tx K-code-probe-money K-replay-adapter N-ad-table N-ad-version N-ad-approval N-ad-handoff N-ad-control N-spend-ceiling N-spend-reading N-tracked-link-ad N-cents-columns N-ads-scope N-ads-secret-binding N-ads-mount N-controls-mount N-ads-cron N-app-ads-tab N-scorecard-paid N-screen-paid-ads'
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
test "$count" -eq 51 && test "$failed" -eq 0
````

Three negative controls use `DRAWING` with a modified copy of this file:

1. **Inverted expectation.** Change the `N-ads-cron` row from `absent` to `present`. The run prints `N-ads-cron absent (expected present) engine/worker-entry.ts`, then `51 probes ran`, and exits 1.
2. **Missing fence.** Delete the ` ```text ` block. The run prints `Expected one closed probe table` and exits 1 before any probe.
3. **Dropped row.** Delete the `K-save-receipt` row and keep the fence. The run prints `Probe IDs missing, duplicated, extra or reordered` and exits 1.

The recorded outputs are in [verification](verification.md#gate-1-probe-record). Rerun the inventory on each lane's base before dispatch.

## Mounted routes and entry points at the pin

| Entry                                                       | Input and output evidence                                                                                                                       |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /go/:code`                                             | Public redirect; records `link_click` with `is_bot`. Unchanged.                                                                                 |
| `GET /api/engine/marketing/accounts` and the sign-in routes | Batch 2A Accounts tab and Meta, LinkedIn and X sign-in. Unchanged.                                                                              |
| `GET /api/engine/marketing/syncs`                           | Partner read of `metric_sync`; `422 unauthenticated` without a partner. The pattern for PA-1's refusals.                                        |
| `scheduled()` every minute                                  | Review close, then the Blotato bridge and the direct publisher; Meta insights sync and the other jobs beside them.                              |
| App `/marketing`                                            | Six tabs, `tab` and `partner` query values.                                                                                                     |
| Not present                                                 | `/api/engine/marketing/ads`, `/ads/:id/{versions,approval,discard,control}`, `/ads/stop-all`, `/ads/scorecard`, `runPaidAds`, `META_ADS_TOKEN`. |
