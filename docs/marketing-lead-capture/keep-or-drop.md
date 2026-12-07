# Keep or drop at the pin

This drawing reads Engine `1d9429f6811411e7821f101710a000811f2facff` (origin/main, "Run partner-approved Meta paid ads with budget caps and lead cost tracking", #2312). The App and the share host live in the same repository, so one commit pins all of them. Production data, Turnstile widgets and deployed secrets are separate checks ([verification](verification.md#before-dispatch)).

At the pin, a tracked link records a click and redirects to any `https` address. Nothing at the pin serves an inquiry page, accepts a public form, turns a public submission into a party, or links a lead to a post without a partner typing it in. `marketing_attribution` exists but only the partner route `POST /api/engine/marketing/attributions` writes it.

## Units

| Unit                                    | Behavior and evidence at the pin                                                                                                                                              | Disposition                                                                                                                      |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `tracked_link`                          | `code` primary key, `post_id`, `destination` (`https`), `unique (code, post_id)`, `ad_id` from #2312 (`schema/next.sql:3526`, `:12553`).                                      | Keep. Gains `offer` and `tracked_link_offer_page` ([schema](schema.md#tracked_link)).                                           |
| `/go/:code` redirect                    | `trackedLinkRedirects` records a `link_click` and answers `302` to `destination` (`engine/marketing/links.ts:59`).                                                            | Keep unchanged. An offer link's `destination` is its own inquiry page, so the code survives the redirect by construction (D-2). |
| `mintPostLinks`                         | Mints seven-character codes from `{placeholder, destination}` (`engine/marketing/links.ts:21`).                                                                               | Keep the code rule. The link input gains `{placeholder, offer}` (MI-1).                                                         |
| Ad tracked link                         | The ad draft mints one link per ad from `destination`; the launcher hands Meta `<engine origin>/go/<code>` (`engine/marketing/ads/launcher.ts:221`).                          | Keep. The ad draft accepts `offer` in place of `destination` (MI-1).                                                            |
| `marketing_attribution`                 | One row per party, `how = 'tracked_link'` needs a code tied to its post, and the party must have `how_found = 'marketing_post'` (`schema/next.sql:3541`, `:3551`).            | Keep unchanged. MI-6 writes it in the same transaction as the party.                                                            |
| `how_found` `marketing_post`            | Seeded by `schema/next.sql:4363`; `lead_or_client_how_found` requires every lead to say how it was found (`:898`).                                                            | Keep unchanged. The inquiry's lead uses it, with the offer label as `how_found_detail`.                                         |
| `party_email`, `party_phone`            | `email_address` and `phone_number` domains store one canonical form; `unique (address, party_id)` (`schema/next.sql:348`–`381`).                                              | Keep unchanged. Matching (MI-6) compares the canonical forms.                                                                   |
| Email lead promotion                    | Locks `hashtextextended(sender_address, 0)` before checking `party_email` and inserting party, email and lead role (`schema/next.sql:2108`).                                  | Keep. MI-6 follows the same lock-then-check shape for the email and the phone.                                                  |
| `job` and `stamp_change`                | Every stamped row names one user or one job (`schema/next.sql:84`, `:100`, `:4325`).                                                                                                  | Keep. Adds job `marketing_inquiry`; no user acts in MI-6.                                                                       |
| `deal_client_website.slug`              | Any `^[a-z0-9][a-z0-9-]{0,62}$` (`schema/next.sql:740`).                                                                                                                      | Keep. Adds `deal_client_website_slug_not_inquire` so no website can take the `inquire` path.                                    |
| `verifyTurnstile`                       | Checks `success`, `hostname`, `cdata` and the fixed action `portal_magic_link` with a 5-second timeout (`engine/client-portal/turnstile.ts`).                                  | Keep. The action becomes a parameter; the portal passes its current constant.                                                   |
| Portal sign-in gates                    | Origin check, keyed IP digest, `PORTAL_SIGN_IN_LIMIT` (10 per 60 s), sealed form cookie nonce, Turnstile, then fields (`engine/client-portal/sign-in.ts:74`).                 | Keep unchanged. The inquiry submit copies the gate order with its own binding, widget and secret (D-4, Q4).                     |
| `ClientPortal` entrypoint               | A `WorkerEntrypoint` the App reaches by service binding (`engine/client-portal/entrypoint.ts`, `engine/worker-entry.ts:45`).                                                  | Keep. Adds a sibling `MarketingInquiry` entrypoint (D-3).                                                                       |
| Share host                              | `handleShareHost` treats the first path segment as a website slug, else falls back to the legacy share Worker (`app/src/share-host.js`).                                      | Keep. `/inquire/*` is checked first and forwarded to `MARKETING_INQUIRY` (MI-3).                                                |
| Leads board                             | Unclaimed is `owner_user_id is null`; `new_from_email` flags email leads (`engine/leads/board.ts:228`).                                                                       | Keep. Adds `inquiry` and `new_inquiry` to each row (MI-8).                                                                      |
| Paid ads month read                     | Counts leads per ad from `marketing_attribution` joined to `tracked_link.ad_id` (`engine/marketing/ads/routes.ts:645`).                                                       | Keep unchanged. New inquiry leads count with no query change.                                                                   |
| `marketing_week` demand                 | Returns `links` with human clicks and every `attributions` row (`schema/next.sql:8662`).                                                                                      | Keep. Adds `inquiries` counts without contact details (MI-9).                                                                   |
| `runNextSave` and `save_receipt`        | Partner saves land once per `idempotency_key` (`engine/next-save.ts`).                                                                                                        | Keep. The partner "Mark seen" save uses it. The public submit uses the inquiry's own primary key instead (D-5).                 |
| Manual attribution route                | `POST /api/engine/marketing/attributions` (`engine/marketing/links.ts:113`).                                                                                                  | Keep unchanged for leads found another way.                                                                                     |

## Source probe

Run the Bash block from the repository root. It reads this file unless `DRAWING` names another copy. The 36 `K-` rows prove what the build keeps. The 15 `N-` rows prove that each new unit is absent at the pin. The script checks the exact ordered probe IDs, prints every result, and fails on any mismatch.

```text
K-tracked-link-table|engine|present|schema/next.sql|^create table tracked_link \(
K-tracked-link-post-key|engine|present|schema/next.sql|unique \(code, post_id\)
K-tracked-link-ad|engine|present|schema/next.sql|add constraint tracked_link_ad_promotes_post foreign key
K-link-click-bot|engine|present|schema/next.sql|is_bot boolean not null
K-attribution-how|engine|present|schema/next.sql|how text not null check \(how in \('tracked_link', 'lead_said', 'partner_judgment'\)\)
K-attribution-found-by-post|engine|present|schema/next.sql|create constraint trigger marketing_attribution_party_found_by_post
K-how-found-marketing|engine|present|schema/next.sql|insert into how_found \(slug, label\) values \('marketing_post', 'Marketing post'\)
K-lead-how-found|engine|present|schema/next.sql|create constraint trigger lead_or_client_how_found after insert on party_role
K-email-domain|engine|present|schema/next.sql|create domain email_address as text
K-phone-domain|engine|present|schema/next.sql|create domain phone_number as text
K-party-email-key|engine|present|schema/next.sql|unique \(address, party_id\)
K-email-lead-lock|engine|present|schema/next.sql|pg_advisory_xact_lock\(hashtextextended\(sender_address, 0\)\)
K-job-table|engine|present|schema/next.sql|^create table job \(
K-stamp-change|engine|present|schema/next.sql|create function stamp_change\(\) returns trigger
K-website-slug|engine|present|schema/next.sql|^create table deal_client_website \(
K-week-attributions|engine|present|schema/next.sql|'attributions', \(select coalesce\(jsonb_agg\(a order by a\.post_id, a\.party_id\)
K-link-redirect|engine|present|engine/marketing/links.ts|export const trackedLinkRedirects
K-link-minter|engine|present|engine/marketing/links.ts|export async function mintPostLinks
K-link-code-shape|engine|present|engine/marketing/links.ts|const codePattern = /\^\[a-z0-9\]\{7\}\$/
K-manual-attribution|engine|present|engine/marketing/links.ts|"/marketing/attributions"
K-ad-link|engine|present|engine/marketing/ads/launcher.ts|/go/\$\{code\}
K-paid-leads|engine|present|engine/marketing/ads/routes.ts|from marketing_attribution m join party p on p\.id = m\.party_id
K-turnstile-verify|engine|present|engine/client-portal/turnstile.ts|export async function verifyTurnstile
K-turnstile-fixed-action|engine|present|engine/client-portal/turnstile.ts|export const turnstileAction = "portal_magic_link"
K-turnstile-hostname|engine|present|engine/client-portal/turnstile.ts|result\.data\.hostname === input\.hostname
K-portal-rate-limit|engine|present|engine/client-portal/sign-in.ts|PORTAL_SIGN_IN_LIMIT\.limit\(\{ key: ipDigest \}\)
K-keyed-ip-digest|engine|present|engine/client-portal/sign-in.ts|keyedDigest\(env\.PORTAL_SESSION_SECRET, "ip", ip\)
K-portal-entrypoint|engine|present|engine/worker-entry.ts|export \{ ClientPortal \} from "\./client-portal/entrypoint\.ts"
K-rate-limit-binding|engine|present|wrangler.jsonc|"name": "PORTAL_SIGN_IN_LIMIT"
K-turnstile-secret|engine|present|wrangler.jsonc|"PORTAL_TURNSTILE_SECRET"
K-share-origin-var|engine|present|wrangler.jsonc|"CLIENT_WEBSITE_ORIGIN"
K-share-host|engine|present|app/src/share-host.js|export async function handleShareHost
K-portal-service|engine|present|app/wrangler.jsonc|"entrypoint": "ClientPortal"
K-board-email-flag|engine|present|engine/leads/board.ts|as new_from_email
K-screen-leads-email|engine|present|docs/screens/leads.md|^## Leads from email
K-screen-scorecard|engine|present|docs/screens/marketing.md|^## Scorecard
N-offer-table|engine|absent|schema/next.sql|create table inquiry_offer
N-inquiry-table|engine|absent|schema/next.sql|create table marketing_inquiry
N-inquiry-seen|engine|absent|schema/next.sql|marketing_inquiry_seen
N-link-offer|engine|absent|schema/next.sql|tracked_link_offer_page
N-inquiry-job|engine|absent|schema/next.sql|'marketing_inquiry'
N-slug-reserved|engine|absent|schema/next.sql|deal_client_website_slug_not_inquire
N-inquiry-entrypoint|engine|absent|engine/worker-entry.ts|MarketingInquiry
N-inquiry-limit|engine|absent|wrangler.jsonc|INQUIRY_SUBMIT_LIMIT
N-inquiry-widget|engine|absent|wrangler.jsonc|INQUIRY_TURNSTILE
N-share-inquire|engine|absent|app/src/share-host.js|inquire
N-app-binding|engine|absent|app/wrangler.jsonc|MARKETING_INQUIRY
N-board-inquiry-flag|engine|absent|engine/leads/board.ts|new_inquiry
N-partner-routes|engine|absent|engine/worker.ts|marketingInquiries
N-screen-leads-marketing|engine|absent|docs/screens/leads.md|^## Leads from marketing
N-screen-inquiries|engine|absent|docs/screens/marketing.md|[Ii]nquir
```

````sh
base=1d9429f6811411e7821f101710a000811f2facff
root=${ROOT:-.}
drawing=${DRAWING:-docs/marketing-lead-capture/keep-or-drop.md}
expected_ids='K-tracked-link-table K-tracked-link-post-key K-tracked-link-ad K-link-click-bot K-attribution-how K-attribution-found-by-post K-how-found-marketing K-lead-how-found K-email-domain K-phone-domain K-party-email-key K-email-lead-lock K-job-table K-stamp-change K-website-slug K-week-attributions K-link-redirect K-link-minter K-link-code-shape K-manual-attribution K-ad-link K-paid-leads K-turnstile-verify K-turnstile-fixed-action K-turnstile-hostname K-portal-rate-limit K-keyed-ip-digest K-portal-entrypoint K-rate-limit-binding K-turnstile-secret K-share-origin-var K-share-host K-portal-service K-board-email-flag K-screen-leads-email K-screen-scorecard N-offer-table N-inquiry-table N-inquiry-seen N-link-offer N-inquiry-job N-slug-reserved N-inquiry-entrypoint N-inquiry-limit N-inquiry-widget N-share-inquire N-app-binding N-board-inquiry-flag N-partner-routes N-screen-leads-marketing N-screen-inquiries'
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

1. **Inverted expectation.** Change the `N-inquiry-entrypoint` row from `absent` to `present`. The run prints `N-inquiry-entrypoint absent (expected present) engine/worker-entry.ts`, then `51 probes ran`, and exits 1.
2. **Missing fence.** Delete the ` ```text ` block. The run prints `Expected one closed probe table` and exits 1 before any probe.
3. **Dropped row.** Delete the `K-email-lead-lock` row and keep the fence. The run prints `Probe IDs missing, duplicated, extra or reordered` and exits 1.

The recorded outputs are in [verification](verification.md#gate-1-probe-record). Rerun the probe on the build base before dispatch.
