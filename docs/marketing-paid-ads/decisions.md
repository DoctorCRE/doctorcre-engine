# Decisions

## Owner rulings carried into this drawing

Confirmed by the owner before this drawing and not reopened here.

| #   | Ruling                                                                                                                                                                                                  | Drawing reference                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| O-1 | Meta Business Verification is done. Meta app IDs, ad account IDs, tokens and secrets stay out of this repository and live only in Worker secrets or sealed Workers KV.                                  | PA-6, PA-7, access boundaries, D-2   |
| O-2 | Paid ads never publish or spend by themselves. A partner approves the exact creative version, audience, schedule and hard daily and lifetime caps before anything is sent to the Meta Marketing API.    | PA-4, PA-6, D-1                      |
| O-3 | Daily and lifetime limits are database-enforced whole cents, never floating-point money; partner Pause and Stop act at once and record their state; a hard monthly spend ceiling guards the ad account. | Saved fields, PA-4, PA-8, PA-10, D-3 |
| O-4 | No external call runs inside a database transaction: claim and commit before `fetch`, reconcile in a short transaction after.                                                                           | PA-6, PA-8, PA-9, PA-10, D-5         |
| O-5 | Ads connect to tracked links and lead attribution, and the Scorecard shows spend, impressions, clicks, attributed leads and cost per lead beside organic results.                                       | PA-11, PA-12, PA-14                  |
| O-6 | Batch 2B is Meta paid ads (Facebook and Instagram, Marketing API `v25.0`) only. Batch 2C, Phase 3 and retiring Blotato are out of scope.                                                                | README non-goals                     |

## Architecture decisions

**D-1 Approval is a database fact about one version.** `ad_version` is insert only and refuses new rows once the ad leaves `draft`; `ad_approval` names one version, must be the latest, must come from an account partner (foreign key to `app_user (id, is_account_partner)`, the same pattern as `social_account_x_personal`), and must start in the future. The launcher reads only approved ads, and `ad_approved_has_approval` refuses any status past `draft` without an approval. Why: "explicit approval before any spend" (O-2) holds even if a route or job has a bug.

**D-2 One system-user token, kept as a Worker secret.** The launcher, controls and readings use `META_ADS_TOKEN` (a Meta Business system user token with `ads_management`, `ads_read` and `pages_read_engagement`, assigned to the ad account and the Facebook Pages) and `META_AD_ACCOUNT_ID`. Why: a system user token does not expire, belongs to the business rather than to one partner, and needs no App Review for partners' own logins; it follows the existing `META_INSIGHTS_TOKEN` pattern (`engine/marketing/meta-sync.ts`). Checked: partners' own Meta sign-ins from Batch 2A with ads scopes added (question Q2 option B: expires in 60 days, needs Advanced Access review for `ads_management`, and ties spend to one person), and sealing the token in `SOCIAL_TOKENS` (no per-record need: there is one ad account).

**D-3 Hard caps by construction, guard as the backstop.** The lifetime cap is the campaign `spend_cap`, which Meta defines as a whole number of cents with a $100 minimum, so `ad_version_lifetime_cap_floor` is 10000. Meta may spend up to 75% over an ad set's daily budget on one day (Meta Business Help "About daily budgets"; 110% more with ad set budget sharing, which PA-7 turns off), so the Meta daily budget is `floor(cap × 4/7)` and one day can never pass the cap. Meta's insights lag by up to hours, so a guard that waits to see spend cannot be the only hard stop; it is the second line (PA-10). Checked: lifetime budget with no daily budget (Meta then paces freely across days, so no daily cap holds), and daily budget equal to the cap with the guard pausing at the cap (any reading lag overspends).

**D-4 The monthly ceiling is a commitment check, not a spend check.** `ad_approval_within_ceiling` counts every live ad's whole lifetime cap in every month its flight touches, plus the recorded spend of finished ads. Real spend therefore cannot pass the ceiling no matter what Meta reports later. It locks the month's ceiling rows in ascending order, so concurrent approvals serialize without deadlock. Why: a ceiling enforced only from readings would be late by the insights lag.

**D-5 Claim, call, reconcile.** Every Meta call runs after a committed claim (an `ad.launch_claimed_until` lease for launches, an `ad_control` row for controls) and before a new short transaction that records the outcome. Creates are found by exact name before they are made, so a crash between Meta's answer and the record re-finds the object instead of making a second one. Why: O-4, and the code-probe rules P04 (idempotent mutations) and P16 (transaction atomicity).

**D-6 The monthly ceiling is reviewed data.** The Engine role can only read `ad_spend_ceiling`. The coordinator applies one reviewed SQL row per month from the owner's number. No ceiling row means no approval for that month (fail closed). The App shows the ceiling read only.

**D-7 Build paused, verify, then switch on.** Every Meta object is created `PAUSED`; the launcher reads all of them back and compares the spend cap, objective, budget, schedule, audience, placements and statuses with the approved version (`matchesApproval`) before setting the ad, ad set and campaign `ACTIVE`, children first. Meta's own `start_time` holds delivery until the approved start, so the launch can run as soon as the ad is approved, leaving time for Meta's ad review.

**D-8 Pause and stop are recorded first and retried; resume is neither.** Stopping spend is always safe to repeat, so pause and stop move the ad in the database before Meta is called and the guard resends them each minute until confirmed. Resume starts spend, so it changes the database only after Meta confirms, is never repeated by a job, and an unclear answer is undone with a pause.

**D-9 One ad, one campaign, one ad set, one ad.** No budget sharing across ads, so each ad's caps map to exactly one Meta campaign and ad set. Why: the caps the partner approves are the caps Meta enforces, with no rebalancing between ads.

**D-10 The creative is a published Facebook post.** An ad pins a `published` post's text version (final by `post_final`) and first image, plus a headline and call to action. Why: the words already passed post review, and a published post never changes. Text and photo posts only in this batch; photo sets, documents and video are later work.

**D-11 Paid and organic share tracked links, not codes.** `tracked_link` gains `ad_id`, with one link per ad and a foreign key that ties the ad's link to the ad's own post. The `/go/` redirect, bot filtering and `marketing_attribution` are unchanged. Why: lead cost needs no new attribution path; the code tells paid from organic.

**D-12 Money in whole cents end to end.** `bigint` columns, `z.int()` on the wire, integer arithmetic in `metaDailyBudget`, `costPerLead`, `dollars` and `centsFromDollars`, and a string parser for Meta's decimal spend (`centsFromAmount`). Checked: PostgreSQL `numeric(14,2)` as the commissions tables use (accepted silently from a float on the wire and would round), and the `dinero.js` package (more than this needs: one currency, no conversion).

**D-13 Special ad category toggle (`none` or `housing`).** Each `ad_version` records `special_ad_category` (`'none'` or `'housing'`, default `'none'` in the schema/API for safe backwards-compatible parsing and defaulted to `'housing'` in the App New ad form for real estate and leasing safety; owner update on question Q3). When `'housing'`, `checkAdVersion` enforces Meta's Housing rules (`age_min = 18`, `age_max = 65`, no `zip` places, `city.radius_miles >= 15`, `interests = []`), `campaignBody` sends `special_ad_categories: ["HOUSING"]` and `special_ad_category_country: ["US"]`, and `matchesApproval` verifies `special_ad_categories` matches the approved category. When `'none'`, `special_ad_categories` is `[]` and full audience rules apply.

**D-14 Graph version shared.** `v25.0`, the version `engine/marketing/meta-sync.ts` and `engine/marketing/oauth-providers.ts` use at the pin. The version string appears once in `meta-ads.ts`. Since `v24.0`, a campaign without a campaign budget must send `is_adset_budget_sharing_enabled`; PA-7 sends `false`.

**D-15 No new package.** Graph calls are plain `fetch` with JSON bodies, as Batch 2A's Meta adapter does. Checked: `facebook-nodejs-business-sdk` (the official Marketing API SDK; Node-only, large, wraps the same endpoints and does not run cleanly in Workers).
