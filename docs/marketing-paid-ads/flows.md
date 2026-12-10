# Flows

Every step has a stable ID. "Social account" always means a `next.social_account` row; "account" alone means a national account ([glossary](../glossary.md)). "Ad account" means the brokerage's one Meta ad account. Times are UTC instants unless a step says Central time; a "day" and a "month" are Central (`America/Chicago`), which is also the ad account's time zone (checked [before dispatch](verification.md#before-dispatch)). Money is always a whole number of US cents in a `bigint` column, a JSON integer, or a JavaScript safe integer; no step multiplies, divides or stores money as a float. Every Engine module named here is new at the pin unless [current state](current-state.md) says otherwise.

Shared state:

| State                    | Where                                                                           | Written by                      | Read by                  |
| ------------------------ | ------------------------------------------------------------------------------- | ------------------------------- | ------------------------ |
| Ad and its status        | `next.ad` (new)                                                                 | PA-2, PA-4, PA-5, PA-6, PA-8    | every step               |
| Ad versions              | `next.ad_version` (new), insert only                                            | PA-2, PA-3                      | PA-1, PA-4, PA-6         |
| Approval                 | `next.ad_approval` (new), insert only, one per ad                               | PA-4                            | PA-1, PA-6, PA-10        |
| Monthly ceiling          | `next.ad_spend_ceiling` (new)                                                   | reviewed SQL only (D-6)         | PA-1, PA-4, PA-10, PA-12 |
| Meta objects             | `next.ad_handoff` (new): one row per launch step with the Meta ID               | PA-6                            | PA-6, PA-8, PA-9         |
| Pause, resume, stop asks | `next.ad_control` (new)                                                         | PA-8, PA-10                     | PA-1, PA-6, PA-10        |
| Spend readings           | `next.ad_spend_reading` (new), insert only                                      | PA-9                            | PA-1, PA-4, PA-10, PA-12 |
| Ad tracked link          | `next.tracked_link.ad_id` (new column); clicks in `link_click`                  | PA-2                            | PA-11, PA-12             |
| Lead attribution         | `next.marketing_attribution` (exists at the pin)                                | unchanged                       | PA-11, PA-12             |
| Ads token and ad account | Worker secrets `META_ADS_TOKEN` and `META_AD_ACCOUNT_ID` (value `act_<digits>`) | coordinator (`wrangler secret`) | PA-6, PA-8, PA-9         |

## Saved fields

`schema/add-paid-ads.sql` adds these, and `schema/next.sql` gains the same. Constraint names are part of the contract: routes map them to refusals and tests assert them.

**`ad`**: `id uuid` primary key; `created_at`; `created_by_user_id uuid not null references app_user`; `post_id uuid not null`; `post_platform text not null default 'facebook' check (post_platform = 'facebook')` with `constraint ad_promotes_facebook_post foreign key (post_id, post_platform) references post (id, platform)`; `name text not null` (`\S`, at most 80 characters); `status text not null default 'draft'` in `draft`, `approved`, `launching`, `live`, `paused`, `stopped`, `ended`, `failed`, `discarded`; `reason text` (`\S`) with `constraint ad_stopped_or_failed_says_why check ((status in ('stopped', 'failed')) = (reason is not null))`; `launch_claimed_at timestamptz` and `launch_claimed_until timestamptz` (the launch lease); `final_at timestamptz` with `constraint ad_final_at check ((status in ('stopped', 'ended', 'failed', 'discarded')) = (final_at is not null))`; `unique (id, post_id)`.

**`ad_version`**: `primary key (ad_id, version)`; `version smallint check (version >= 1)` and a generated `previous_version` with a foreign key to the prior version (as `post_text` does), so versions are contiguous; `created_at`; `created_by_user_id`; `post_id`, `text_version smallint` with `foreign key (ad_id, post_id) references ad (id, post_id)` and `foreign key (post_id, text_version) references post_text`; `headline text` (`^\S(.*\S)?$`, at most 40 characters); `call_to_action text` in `LEARN_MORE`, `CONTACT_US`, `SIGN_UP`; `special_ad_category text not null default 'none' constraint ad_version_special_ad_category check (special_ad_category in ('none', 'housing'))`; `audience jsonb` (`jsonb_typeof = 'object'`; shape in PA-2); `placements text[]` (one or two of `facebook`, `instagram`, no nulls); `starts_at`, `ends_at timestamptz` with `constraint ad_version_flight check (ends_at > starts_at and ends_at <= starts_at + interval '90 days')`; `daily_cap_cents bigint not null constraint ad_version_daily_cap_floor check (daily_cap_cents >= 1000)`; `lifetime_cap_cents bigint not null constraint ad_version_lifetime_cap_floor check (lifetime_cap_cents >= 10000)`; `constraint ad_version_daily_within_lifetime check (daily_cap_cents <= lifetime_cap_cents)`. Trigger `ad_version_while_draft` refuses an insert unless the ad is `draft`; trigger `ad_version_never_changes` refuses every update and delete.

**`ad_approval`**: `ad_id uuid primary key references ad`; `version smallint not null` with `foreign key (ad_id, version) references ad_version`; `approved_by_user_id uuid not null`; `by_account_partner boolean generated always as (true) stored` with `constraint ad_approval_by_account_partner foreign key (approved_by_user_id, by_account_partner) references app_user (id, is_account_partner)`; `approved_at timestamptz not null default now()`. Triggers: `ad_approval_latest_version` (the version is the ad's highest), `ad_approval_starts_ahead` (its `starts_at` is after `approved_at`), and the deferred constraint trigger `ad_approval_within_ceiling` (PA-4). Update and delete are refused by `ad_approval_never_changes`.

**`ad_spend_ceiling`**: `month date primary key` with `constraint ad_spend_ceiling_month_start check (month = date_trunc('month', month)::date)`; `ceiling_cents bigint not null check (ceiling_cents >= 10000)`.

**`ad_handoff`**: `primary key (ad_id, step)`; `step text` in `campaign`, `ad_set`, `image`, `creative`, `ad`, `verified`, `activated`, `archived`; `external_id text not null check (external_id ~ '\S')` (a Meta object ID, the image hash, or for the last three the campaign ID); `recorded_at`.

**`ad_control`**: `id uuid` primary key; `ad_id uuid not null references ad`; `action text` in `pause`, `resume`, `stop`; `requested_by_user_id uuid references app_user`; `guard_reason text` in `lifetime_cap`, `daily_cap`, `monthly_ceiling`, `meta_disapproved`; `constraint ad_control_one_asker check (num_nonnulls(requested_by_user_id, guard_reason) = 1)`; `requested_at`; `outcome text not null default 'pending'` in `pending`, `applied`, `refused`, `superseded`; `settled_at` with `constraint ad_control_settled check ((outcome = 'pending') = (settled_at is null))`; unique index `ad_control_one_pending on ad_control (ad_id) where outcome = 'pending'`.

**`ad_spend_reading`**: `primary key (ad_id, day, read_at)`; `day date`; `read_at timestamptz`; `spend_cents bigint not null check (spend_cents >= 0)`; `impressions bigint not null check (impressions >= 0)`; `link_clicks bigint not null check (link_clicks >= 0)`. The latest reading of a day is that day's figure.

**`tracked_link`** gains `ad_id uuid` with `constraint tracked_link_ad_promotes_post foreign key (ad_id, post_id) references ad (id, post_id)` and unique index `tracked_link_one_per_ad on tracked_link (ad_id) where ad_id is not null`.

**Status moves.** Trigger `ad_status_moves`: an insert is `draft`; `draft` → `approved` or `discarded`; `approved` → `launching`, `discarded` or `stopped`; `launching` → `live`, `failed` or `stopped`; `live` → `paused`, `stopped` or `ended`; `paused` → `live`, `stopped` or `ended`. Trigger `ad_final`: a `stopped`, `ended`, `failed` or `discarded` ad never changes. Deferred constraint trigger `ad_approved_has_approval`: every status other than `draft` and `discarded` needs an `ad_approval` row, and an `ad_approval` row needs its ad past `draft`.

**Grants to `engine`.** Select and insert on `ad`, `ad_version`, `ad_approval`, `ad_handoff`, `ad_control`, `ad_spend_reading`; update (`status`, `reason`, `launch_claimed_at`, `launch_claimed_until`, `final_at`) on `ad`; update (`outcome`, `settled_at`) on `ad_control`; select on `ad_spend_ceiling`; update (`ad_id`) is not granted on `tracked_link` (the draft inserts the row with it). No delete on any of them.

## PA-1 Partner reads the paid ads

`GET /api/engine/marketing/ads` (router `paidAds` in `engine/marketing/ads/routes.ts`, mounted on `partnerApi` under `/api/engine`).

Refusals, in order: `503 {"error":"database_unavailable"}` without `DATABASE`; `422 {"error":"unauthenticated"}` when the session names no partner.

`200`:

```json
{
	"month": {
		"month": "2027-01",
		"ceiling_cents": 100000,
		"committed_cents": 50000,
		"spent_cents": 4210
	},
	"ads_connection": "ready",
	"can_approve": true,
	"ads": [
		{
			"id": "00000000-0000-4000-8000-000000000301",
			"name": "Harbor City dental suites",
			"status": "live",
			"reason": null,
			"post": {
				"id": "00000000-0000-4000-8000-000000000201",
				"social_account_id": "00000000-0000-4000-8000-000000000105",
				"handle": "Example Partner A page"
			},
			"tracked_link": "https://engine.example.test/go/ad7k2q9",
			"latest_version": 2,
			"approved": {
				"version": 2,
				"by": { "slug": "partner_a", "name": "Example Partner A" },
				"at": "2027-01-08T15:00:00+00:00"
			},
			"version": {
				"headline": "Dental suites near Harbor City",
				"call_to_action": "LEARN_MORE",
				"special_ad_category": "none",
				"audience": {
					"places": [
						{
							"kind": "city",
							"key": "2400001",
							"name": "Harbor City",
							"radius_miles": 25
						}
					],
					"age_min": 30,
					"age_max": 65,
					"interests": [{ "id": "6003000000001", "name": "Dentistry" }]
				},
				"placements": ["facebook", "instagram"],
				"starts_at": "2027-01-11T14:00:00+00:00",
				"ends_at": "2027-01-25T14:00:00+00:00",
				"daily_cap_cents": 5000,
				"lifetime_cap_cents": 50000,
				"meta_daily_budget_cents": 2857
			},
			"spend": { "today_cents": 1210, "total_cents": 4210 },
			"pending_control": null
		}
	],
	"promotable_posts": [
		{
			"id": "00000000-0000-4000-8000-000000000201",
			"handle": "Example Partner A page",
			"format": "photo",
			"published_at": "2027-01-05T15:00:00+00:00",
			"text": "Two new dental suites near Harbor City."
		}
	]
}
```

- `month` is the current Central month. `ceiling_cents` is null when no `ad_spend_ceiling` row exists. `committed_cents` is PA-4's commitment for the month; `spent_cents` the sum of each ad's latest reading per day in the month.
- `ads_connection` is `ready` when both `META_ADS_TOKEN` and `META_AD_ACCOUNT_ID` are bound, else `missing`. The response never carries either value.
- `can_approve` is the signed-in partner's `is_account_partner`.
- `ads` lists ads not `discarded`, newest `created_at` first, then `id`, at most 100. `version` is the approved version when there is one, else the latest. `meta_daily_budget_cents` is `metaDailyBudget({ daily_cap_cents })` (PA-7). `pending_control` is `{ "action": "stop", "requested_at": "…", "by": "partner" | "guard" }` or null.
- `promotable_posts` are `published` posts on `facebook` social accounts from the last 60 days, newest first, at most 50, with the latest text version.

## PA-2 Partner drafts an ad

`POST /api/engine/marketing/ads` with a strict body:

```json
{
	"idempotency_key": "00000000-0000-4000-8000-000000000401",
	"post_id": "00000000-0000-4000-8000-000000000201",
	"name": "Harbor City dental suites",
	"destination": "https://www.example.test/harbor-city-suites",
	"version": {
		"headline": "Dental suites near Harbor City",
		"call_to_action": "LEARN_MORE",
		"audience": {
			"places": [
				{
					"kind": "city",
					"key": "2400001",
					"name": "Harbor City",
					"radius_miles": 25
				}
			],
			"age_min": 30,
			"age_max": 65,
			"interests": [{ "id": "6003000000001", "name": "Dentistry" }]
		},
		"placements": ["facebook", "instagram"],
		"starts_at": "2027-01-11T14:00:00Z",
		"ends_at": "2027-01-25T14:00:00Z",
		"daily_cap_cents": 5000,
		"lifetime_cap_cents": 50000
	}
}
```

The `version` object is `adVersionInput` in `engine/marketing/ads/rules.ts`, a `z.strictObject`:

| Field                  | Rule                                                                                                                                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `headline`             | Trimmed, 1–40 characters                                                                                                                                                                                                                                           |
| `call_to_action`       | `LEARN_MORE`, `CONTACT_US` or `SIGN_UP`                                                                                                                                                                                                                            |
| `special_ad_category`  | Optional `"none"` or `"housing"`, defaulting to `"none"` when omitted                                                                                                                                                                                              |
| `audience.places`      | 1–25 entries. `{kind: "city", key, name, radius_miles}` with `radius_miles` an integer 10–50 (15–50 when `special_ad_category` is `"housing"`), or `{kind: "region" \| "zip", key, name}` (`zip` refused when `"housing"`). `key` matches `^[A-Za-z0-9:_-]{1,40}$` |
| `audience.age_min/max` | Integers 18–65, `age_min <= age_max` (must be `18` and `65` when `special_ad_category` is `"housing"`)                                                                                                                                                             |
| `audience.interests`   | 0–10 entries `{id, name}`, `id` matching `^[0-9]{6,20}$` (must be empty when `special_ad_category` is `"housing"`)                                                                                                                                                 |
| `placements`           | One or two of `facebook`, `instagram`, no repeats                                                                                                                                                                                                                  |
| `starts_at`, `ends_at` | ISO 8601 instants with an offset                                                                                                                                                                                                                                   |
| `daily_cap_cents`      | `z.int()` from 1000 to `Number.MAX_SAFE_INTEGER`. A fraction, a string or an exponent form fails                                                                                                                                                                   |
| `lifetime_cap_cents`   | `z.int()` from 10000 to `Number.MAX_SAFE_INTEGER`                                                                                                                                                                                                                  |

`checkAdVersion({ version, format, now })` returns refusal codes in this order: `["invalid_ad"]` alone when `adVersionInput` fails; otherwise any of `daily_over_lifetime` (`daily_cap_cents > lifetime_cap_cents`), `flight_too_long` (more than 90 days), `ends_before_start`, `starts_in_past` (`starts_at <= now`), `instagram_needs_photo` (`instagram` placed and the post's `format` is not `photo`), `format_not_supported` (format other than `text` or `photo`), and when `special_ad_category === "housing"`: `housing_forbids_zip`, `housing_min_radius_15`, `housing_requires_full_age_range`, and `housing_forbids_interests`. An empty list means the version may be saved.

Refusals, in order: `503 {"error":"database_unavailable"}` without `DATABASE_WRITER`; `422 {"error":"unauthenticated"}`; `400 {"error":"invalid_ad"}` when the body is not the strict shape (including a non-UUID `idempotency_key`, a `destination` not matching `^https://\S+$`, or `checkAdVersion` giving `invalid_ad`); `404 {"error":"not_found"}` for an unknown post; `422 {"error":"post_not_promotable"}` when the post is not `published` on a `facebook` social account; `422 {"error":"ad_rules","codes":[…]}` for any other `checkAdVersion` code; `409 {"error":"key_reuse"}` from the save receipt.

Effect, in one `runNextSave` transaction stamped with the partner (verb `marketing.ad.draft`): insert `ad` (`draft`), `ad_version` 1 with the post's latest `text_version`, and one `tracked_link` with a fresh seven-character code (the existing `mintPostLinks` code rule), the post's ID, `ad_id` and `destination`. `201 {"ad_id": "…", "version": 1, "tracked_link": "https://<host>/go/<code>"}`. No Meta call.

## PA-3 Partner edits a draft

`POST /api/engine/marketing/ads/:id/versions` with `{ "idempotency_key", "version": { …adVersionInput } }`.

Refusals, in order: `404 {"error":"not_found"}` when `:id` is not a UUID (before any binding is read); `503 database_unavailable`; `422 unauthenticated`; `400 invalid_ad`; `404 not_found` for an unknown ad; `422 {"error":"ad_not_draft"}` (also from constraint `ad_version_while_draft` when a concurrent approval wins); `422 ad_rules`; `409 key_reuse`.

Effect (verb `marketing.ad.version`): insert the next `ad_version` with the post's latest text version. `201 {"ad_id", "version"}`.

## PA-4 Partner approves the exact version

`POST /api/engine/marketing/ads/:id/approval` with `{ "idempotency_key", "version": 2 }`. The App sends the version number of the card the partner read, so a newer edit cannot be approved unseen.

Refusals, in order: `404 not_found` for a non-UUID `:id`; `503 database_unavailable`; `422 unauthenticated`; `400 {"error":"invalid_approval"}`; `404 not_found` for an unknown ad; `403 {"error":"not_account_partner"}` (also from `ad_approval_by_account_partner`); `422 ad_not_draft`; `409 {"error":"stale_version"}` when `version` is not the latest (also from `ad_approval_latest_version`); `422 ad_rules` when `checkAdVersion` of that version now returns codes (for example `starts_in_past`; also from `ad_approval_starts_ahead`); `422 {"error":"no_monthly_ceiling","months":["2027-02"]}` from `ad_approval_needs_ceiling`; `422 {"error":"over_monthly_ceiling","months":["2027-01"]}` from `ad_approval_within_ceiling`; `409 key_reuse`.

Effect (verb `marketing.ad.approval`), in one transaction: insert `ad_approval`, update the ad to `approved`. At commit the deferred `ad_approval_within_ceiling` runs: for each Central month the flight touches, in ascending order, it locks that month's `ad_spend_ceiling` row `for update` (a missing row raises `ad_approval_needs_ceiling`) and refuses when the month's commitment exceeds `ceiling_cents`:

> commitment(month) = sum of `lifetime_cap_cents` of the approved versions of ads in `approved`, `launching`, `live` or `paused` whose flight overlaps the month, plus the month's recorded spend (latest reading per day) of ads in `stopped`, `ended` or `failed`.

Every live ad's whole lifetime cap counts in every month it touches, so the month's real spend cannot pass the ceiling whatever Meta reports later. Locking the ceiling rows in month order serializes concurrent approvals without deadlock. `200 {"ad_id", "status": "approved", "version"}`. No Meta call: approval only makes the ad eligible for PA-6.

## PA-5 Partner discards an ad

`POST /api/engine/marketing/ads/:id/discard` with `{ "idempotency_key" }`. Refusals as PA-3, with `422 {"error":"ad_not_discardable"}` unless the ad is `draft` or `approved` and has no `campaign` handoff. Effect (verb `marketing.ad.discard`): status `discarded`, `final_at = now()`. `200 {"ad_id", "status": "discarded"}`.

## PA-6 The launcher's minute

`runAdLauncher(env, at?, fetcher?)` in `engine/marketing/ads/launcher.ts`, called from `scheduled()` every minute through `runPaidAds` (PA-10). It returns at once without `DATABASE_WRITER`, and touches no ad while `META_ADS_TOKEN` or `META_AD_ACCOUNT_ID` is missing.

It reads candidates `status in ('approved', 'launching')` ordered by `created_at, id`, 20 per page, keyset paginated. For each it decides with the pure function:

`launchStep({ status, now, ends_at, claimed_at, stop_requested, has_image, done })` →

1. Status other than `approved` or `launching` → `"skip"`.
2. A pending `stop` control (`stop_requested`) → `"stop"`.
3. `now >= ends_at` → `"fail:flight_passed"`.
4. `approved` → `"claim"`.
5. `launching` and `now >= claimed_at + 60 minutes` → `"fail:launch_unconfirmed"`.
6. The first step of `campaign`, `ad_set`, `image` (only when `has_image`), `creative`, `ad`, `verified`, `activated` not in `done` → `"create:campaign"`, `"create:ad_set"`, `"upload:image"`, `"create:creative"`, `"create:ad"`, `"verify"` or `"activate"`.
7. Every step done → `"live"`.

The claim, the lease and every Meta call follow one pattern, so no `fetch` ever runs inside a transaction:

1. **Claim (short transaction, committed).** `update ad set status = 'launching', launch_claimed_at = coalesce(launch_claimed_at, now()), launch_claimed_until = now() + interval '2 minutes' where id = $1 and status in ('approved', 'launching') and (launch_claimed_until is null or launch_claimed_until < now()) returning …`. Zero rows means another run holds the lease; this run moves on.
2. **Call Meta (no transaction).** At most one step per call, each with a 20-second `AbortSignal.timeout`, the token only in the `Authorization: Bearer` header.
3. **Record (short transaction).** `insert into ad_handoff (ad_id, step, external_id) … on conflict (ad_id, step) do nothing`, then re-read `done` and repeat from step 2 while the lease lasts.

Steps at Meta, Graph `https://graph.facebook.com/v25.0`, bodies from PA-7:

| Step              | Before creating                                                                                                                      | Call                                                                                                                                                              | Saved `external_id` |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `create:campaign` | `GET /{ad_account}/campaigns?fields=id,name&filtering=[{"field":"name","operator":"EQUAL","value":"dcre-<ad_id>-campaign"}]&limit=2` | `POST /{ad_account}/campaigns` with `campaignBody`                                                                                                                | Campaign ID         |
| `create:ad_set`   | Same search on `/{ad_account}/adsets` for `dcre-<ad_id>-ad-set`                                                                      | `POST /{ad_account}/adsets` with `adSetBody`                                                                                                                      | Ad set ID           |
| `upload:image`    | None: Meta returns the same hash for the same bytes                                                                                  | `POST /{ad_account}/adimages` with `{"bytes": <base64 of the post's first image from R2 POST_MEDIA>}`                                                             | Image hash          |
| `create:creative` | None: an unused duplicate creative never runs                                                                                        | `POST /{ad_account}/adcreatives` with `creativeBody`                                                                                                              | Creative ID         |
| `create:ad`       | Same search on `/{ad_account}/ads` for `dcre-<ad_id>-ad`                                                                             | `POST /{ad_account}/ads` with `adBody`                                                                                                                            | Ad ID               |
| `verify`          | —                                                                                                                                    | `GET` the campaign, ad set and ad with the PA-7 readback fields; `matchesApproval` must return `[]`                                                               | Campaign ID         |
| `activate`        | —                                                                                                                                    | `POST /{ad_id}`, then `/{ad_set_id}`, then `/{campaign_id}` with `{"status":"ACTIVE"}`; the campaign is last, so nothing can deliver until every child is checked | Campaign ID         |

A name search that finds exactly one object saves its ID without creating another; two or more found → `"fail:launch_unconfirmed"`. For `create:creative`, when `instagram` is placed the launcher first reads `GET /{page_id}?fields=instagram_business_account` and passes its `id` (or null, which makes Meta show the Page) to `creativeBody`.

`"live"` updates the ad to `live` and clears the lease. `"stop"` and every `"fail:<reason>"` first set the campaign, when a `campaign` handoff exists, to `{"status":"ARCHIVED"}` (outside any transaction; a failure is retried next minute), record `archived`, then update the ad to `stopped` (reason from the control: `partner_stop` or `partner_stop_all`) or `failed` (reason `flight_passed`, `launch_unconfirmed`, `meta_mismatch`, or `meta_refused_<status>` from PA-7), set `final_at`, and settle a pending `stop` control as `applied`. Every created object is `PAUSED` until `activate`, so a launch that fails part-way can spend nothing.

## PA-7 Meta ads adapter

`engine/marketing/ads/meta-ads.ts` holds the pure bodies, the money rules that belong to Meta, and the calls. Calls take `fetcher`, an ad account and the token; they never read the database.

`metaDailyBudget({ daily_cap_cents })` = `Math.floor(daily_cap_cents * 4 / 7)`. Meta may spend up to 75% over a daily budget on one day ([D-3](decisions.md)), and `floor(c × 4/7) × 7/4 ≤ c` for every whole `c`, so one day's spend stays at or under the cap. `5000` → `2857`.

`centsFromAmount({ amount })` turns Meta's spend string into cents without floats: it accepts `^(0|[1-9][0-9]{0,12})(\.[0-9]{1,2})?$` and returns `whole * 100 + fraction` padded to two digits (`"12.34"` → `1234`, `"0.5"` → `50`, `"7"` → `700`); anything else throws `AmountRejected`.

`campaignBody({ ad_id, lifetime_cap_cents, special_ad_category = "none" })`:

```json
{
	"name": "dcre-00000000-0000-4000-8000-000000000301-campaign",
	"objective": "OUTCOME_TRAFFIC",
	"status": "PAUSED",
	"buying_type": "AUCTION",
	"special_ad_categories": [],
	"spend_cap": 50000,
	"is_adset_budget_sharing_enabled": false
}
```

When `special_ad_category === "housing"`, `special_ad_categories` is `["HOUSING"]` and `special_ad_category_country` is `["US"]`; when `"none"`, `special_ad_categories` is `[]` and `special_ad_category_country` is omitted.

`adSetBody({ ad_id, campaign_id, version })`:

```json
{
	"name": "dcre-00000000-0000-4000-8000-000000000301-ad-set",
	"campaign_id": "120000000000000001",
	"status": "PAUSED",
	"daily_budget": 2857,
	"billing_event": "IMPRESSIONS",
	"optimization_goal": "LINK_CLICKS",
	"bid_strategy": "LOWEST_COST_WITHOUT_CAP",
	"destination_type": "WEBSITE",
	"start_time": "2027-01-11T14:00:00Z",
	"end_time": "2027-01-25T14:00:00Z",
	"targeting": {
		"geo_locations": {
			"cities": [{ "key": "2400001", "radius": 25, "distance_unit": "mile" }]
		},
		"age_min": 30,
		"age_max": 65,
		"flexible_spec": [
			{ "interests": [{ "id": "6003000000001", "name": "Dentistry" }] }
		],
		"publisher_platforms": ["facebook", "instagram"],
		"facebook_positions": ["feed"],
		"instagram_positions": ["stream"],
		"targeting_automation": { "advantage_audience": 0 }
	}
}
```

Places map by kind to `geo_locations.cities` (with `radius` and `distance_unit: "mile"`), `regions` and `zips` (`{key}` only), each list in input order and absent when empty. `flexible_spec` is absent without interests. `facebook_positions` is present only when `facebook` is placed and `instagram_positions` only with `instagram`. `advantage_audience: 0` keeps Meta from widening the approved audience.

`creativeBody({ ad_id, page_id, instagram_user_id, message, headline, call_to_action, link, image_hash })`:

```json
{
	"name": "dcre-00000000-0000-4000-8000-000000000301-creative",
	"object_story_spec": {
		"page_id": "900000000000010",
		"instagram_user_id": "17840000000000002",
		"link_data": {
			"link": "https://engine.example.test/go/ad7k2q9",
			"message": "Two new dental suites near Harbor City.",
			"name": "Dental suites near Harbor City",
			"image_hash": "0123456789abcdef0123456789abcdef",
			"call_to_action": {
				"type": "LEARN_MORE",
				"value": { "link": "https://engine.example.test/go/ad7k2q9" }
			}
		}
	}
}
```

`instagram_user_id` is omitted when null and `image_hash` when the post has no image. `message` is the approved version's `text_version` body, exactly.

`adBody({ ad_id, ad_set_id, creative_id })` → `{"name":"dcre-<ad_id>-ad","adset_id":"…","creative":{"creative_id":"…"},"status":"PAUSED"}`.

Readback fields: campaign `name,objective,status,spend_cap,special_ad_categories`; ad set `name,status,daily_budget,start_time,end_time,targeting`; ad `name,status,creative{id}`. `matchesApproval({ approved, read })` returns the names of mismatched fields in this order, `[]` when all match: `spend_cap` (string → integer equals `lifetime_cap_cents`), `objective` (`OUTCOME_TRAFFIC`), `special_ad_categories` (`["HOUSING"]` when `approved.special_ad_category === "housing"`, else empty `[]`), `daily_budget` (equals `metaDailyBudget`), `start_time`, `end_time` (same instant), `age_min`, `age_max`, `publisher_platforms` (same set), `advantage_audience` (`0`), `status` (every object `PAUSED`). Any mismatch → `"fail:meta_mismatch"`.

`metaOutcome({ status, error_code })` classifies every response: a `2xx` → `"ok"`; no response (network error or timeout), a `5xx`, or a `4xx` whose Graph `error.code` is 1, 2, 4, 17, 32, 341, 613 or 80004 (transient and rate limits) → `"retry"`; `error.code` 190 → `"refused:needs_ads_token"`; any other `4xx` → `"refused:meta_refused_<status>"`. A response body is never stored or logged; reasons carry only the class and status.

`insightsUrl({ campaign_id, since, until })` → `https://graph.facebook.com/v25.0/<campaign_id>/insights?fields=spend%2Cimpressions%2Cinline_link_clicks%2Cdate_start&time_increment=1&time_range=%7B%22since%22%3A%22<since>%22%2C%22until%22%3A%22<until>%22%7D&limit=100` (built with `URLSearchParams` in that order).

## PA-8 Partner pauses, resumes or stops

`POST /api/engine/marketing/ads/:id/control` with `{ "idempotency_key", "action": "pause" | "resume" | "stop" }`, and `POST /api/engine/marketing/ads/stop-all` with `{ "idempotency_key" }` (router `adControls` in `engine/marketing/ads/controls.ts`).

Refusals, in order: `404 not_found` for a non-UUID `:id`; `400 {"error":"invalid_control"}` for any other body (both checked before any binding is read); `503 database_unavailable` without `DATABASE_WRITER`; `422 unauthenticated`; `404 not_found` for an unknown ad; `422 {"error":"control_not_allowed","status":"…"}` when the action does not fit the status (pause: `live`; resume: `paused`; stop: `approved`, `launching`, `live` or `paused`); for resume only: `403 not_account_partner`, `503 {"error":"meta_ads_unavailable"}` without `META_ADS_TOKEN` or `META_AD_ACCOUNT_ID`, and `422 ad_rules` with `daily_cap_reached`, `lifetime_cap_reached`, `over_monthly_ceiling` or `flight_ended` from the same figures PA-10 uses; `409 key_reuse`.

Pause and stop never wait on Meta to record what the partner asked:

1. **Record (save transaction, committed).** Verb `marketing.ad.control`: mark any pending control on the ad `superseded`, insert `ad_control` (`pending`, `requested_by_user_id`), and move the ad at once: pause → `paused`; stop → `stopped` with reason `partner_stop`, `final_at = now()`. Stop-all does this for every ad in `approved`, `launching`, `live` or `paused` (reason `partner_stop_all`), one save.
2. **Tell Meta (no transaction).** Pause: campaign `{"status":"PAUSED"}`. Stop: campaign `{"status":"ARCHIVED"}`; an ad with no `campaign` handoff needs no call (the launcher's next minute sees the stopped ad and does nothing, and PA-6 step 2 archives anything it made).
3. **Settle (short transaction).** `ok` → control `applied`, `settled_at`. `retry` or `refused` → the control stays `pending`; PA-10 resends it every minute until Meta answers `ok`.

`202 {"ad_id", "status": "paused" | "stopped", "control": "applied" | "pending"}`; stop-all answers `202 {"stopped": <count>, "pending": <count>}`.

Resume runs the other way, because it is the only control that can start spending: insert the `pending` control and commit; call Meta campaign `{"status":"ACTIVE"}`; on `ok`, mark it `applied` and move the ad to `live` in one short transaction. On `refused`, mark it `refused` and leave the ad `paused`. On `retry` (no clear answer), send campaign `{"status":"PAUSED"}` at once and mark the resume `refused`; if that pause is not confirmed, insert a guard `pause` control so PA-10 keeps sending it. A resume is never repeated by a job. `200 {"ad_id", "status": "live"}` or `502 {"error":"meta_unconfirmed"}`.

## PA-9 Spend readings

`readSpend(env, at, fetcher)` in `engine/marketing/ads/guard.ts`, every 15 minutes (`scheduledAt` minute divisible by 15). It reads ads with an `activated` handoff whose `final_at` is null or less than 72 hours ago, 20 per page by `id`. For each, outside any transaction: `GET insightsUrl({ campaign_id, since: <Central date of activation>, until: <today, Central> })` and `GET /{ad_id}?fields=effective_status`. Then one short transaction inserts one `ad_spend_reading` per returned day with `spend_cents = centsFromAmount({ amount: spend })`, `impressions` and `link_clicks` (`inline_link_clicks`) parsed as non-negative safe integers, and `read_at` = the run time. A response that fails `centsFromAmount` or the integer parse saves nothing for that ad and is logged as `ads_reading_rejected` with the ad ID only.

## PA-10 The spend guard

`runPaidAds(env, scheduledAt, fetcher?)` in `engine/marketing/ads/guard.ts` is the one call `scheduled()` makes: `runAdLauncher`, then (on 15-minute marks) `readSpend`, then the guard pass. Each part has its own `.catch`, so one failing never stops the others or the Batch 2A publishers.

The guard reads ads in `live` or `paused`, 20 per page by `id`, with their figures from the database (latest reading per day): `spend_total_cents`, `spend_today_cents`, the month's spend across every ad, the month's `ceiling_cents`, the newest `effective_status`, and the pending control. It decides with:

`guardAction({ status, now, ends_at, lifetime_cap_cents, daily_cap_cents, spend_total_cents, spend_today_cents, month_spend_cents, month_ceiling_cents, meta_status, pending_control })` →

1. Status other than `live` or `paused` → `"skip"`.
2. A pending `pause` or `stop` → `"retry:pause"` or `"retry:stop"` (resend PA-8 step 2).
3. `meta_status = 'DISAPPROVED'` → `"stop:meta_disapproved"`.
4. `month_ceiling_cents` null, or `month_spend_cents >= month_ceiling_cents` → `"stop:monthly_ceiling"`.
5. `spend_total_cents >= lifetime_cap_cents` → `"stop:lifetime_cap"`.
6. `now >= ends_at + 24 hours` → `"end"`.
7. `live` and `spend_today_cents >= daily_cap_cents` → `"pause:daily_cap"`.
8. → `"none"`.

`"stop:<reason>"` and `"pause:daily_cap"` take PA-8's path with a guard control (`guard_reason`, no user): record and move the ad first, then tell Meta, then settle. A stopped ad's `reason` is the guard reason. `"end"` updates the ad to `ended`, `final_at`. A guard pause is never undone by a job; only a partner's resume (PA-8) restarts the ad.

## PA-11 Lead cost attribution

Each ad has exactly one tracked link (`tracked_link_one_per_ad`), minted at PA-2 and used as the ad's `link` and call-to-action link. The existing `/go/:code` redirect records each `link_click` with `is_bot` exactly as for organic links, and the existing attribution path is unchanged: a lead whose `party.how_found = 'marketing_post'` gets a `marketing_attribution` row, `how = 'tracked_link'`, `link_code` and `post_id`. Because the ad's code differs from every organic code of the same post, a lead attributed through the ad's code is the ad's lead, and organic results stay separate.

`costPerLead({ spend_cents, leads })` in `engine/marketing/ads/money.ts` → null when `leads` is 0, else the nearest whole cent with halves rounded up: `Math.floor((2 * spend_cents + leads) / (2 * leads))`. `15000, 4` → `3750`; `15001, 2` → `7501`.

## PA-12 Paid results for the Scorecard

`GET /api/engine/marketing/ads/scorecard?month=2027-01` (router `paidAds`).

Refusals, in order: `400 {"error":"invalid_month"}` when `month` does not match `^[0-9]{4}-(0[1-9]|1[0-2])$` (before any binding is read); `503 database_unavailable`; `422 unauthenticated`.

`200`:

```json
{
	"month": "2027-01",
	"ceiling_cents": 100000,
	"paid": {
		"spend_cents": 15000,
		"impressions": 18200,
		"link_clicks": 240,
		"human_clicks": 190,
		"leads": 4,
		"cost_per_lead_cents": 3750
	},
	"organic": { "human_clicks": 210, "leads": 3 },
	"ads": [
		{
			"ad_id": "00000000-0000-4000-8000-000000000301",
			"name": "Harbor City dental suites",
			"status": "live",
			"spend_cents": 15000,
			"impressions": 18200,
			"link_clicks": 240,
			"human_clicks": 190,
			"leads": 4,
			"cost_per_lead_cents": 3750
		}
	]
}
```

Spend, impressions and link clicks are the month's latest-per-day readings. `human_clicks` counts `link_click` rows with `not is_bot` in the Central month on the ad's code; organic counts every other tracked link. `leads` counts `marketing_attribution` rows whose `link_code` is the ad's code (organic: any other `tracked_link` code, or `lead_said` and `partner_judgment` rows) and whose party was created in the month. `ads` lists ads with a reading, click, page view, attributed lead or inquiry in the month, by `spend_cents` descending, then `name`, then `ad_id`, at most 200. Qualified conversations count distinct people attributed or submitting an inquiry in the month. They must have a client role or an active lead stage beyond New. Organic cost uses zero ad spend. Inquiry ads with an activation reading diagnose the funnel using the month's human clicks, page views and submissions.

## PA-13 Paid ads tab in Marketing

`app/src/ui/marketing.tsx` appends `{ id: "ads", label: "Paid ads" }` to `tabs` after Accounts and reads PA-1 the first time the tab opens.

Pure helpers in `app/src/ui/marketing-ads-model.ts`:

- `dollars(cents)` → `"$1,234.56"` with integer arithmetic only (`Math.trunc(cents / 100)` grouped with `toLocaleString("en-US")`, then `cents % 100` padded); a negative value never occurs and returns `"$0.00"`.
- `centsFromDollars(text)` → the cents of `^\$?([0-9]{1,3}(,[0-9]{3})*|[0-9]+)(\.[0-9]{2})?$`, or null; `"50"` → `5000`, `"1,250.00"` → `125000`, `"12.5"` → null.
- `approvalLines({ version, now })` → the plain-English card, in order: who sees it ("People aged 30–65 within 25 miles of Harbor City, interested in Dentistry"; when `special_ad_category === "housing"`, includes "Housing special ad category"), where ("Facebook and Instagram feeds"), when ("Mon Jan 11, 8:00 AM to Mon Jan 25, 8:00 AM Central, 14 days"), the caps ("At most $50.00 a day and $500.00 in total"), and the pacing note ("Meta's daily budget is set to $28.57, so even its busiest day stays under $50.00").
- `adBadge({ status, pending_control })` → `{ tone, label }`: `draft` quiet "Draft"; `approved` and `launching` info "Building at Meta"; `live` ok "Running"; `paused` warn "Paused"; `stopped` danger "Stopped"; `ended` quiet "Ended"; `failed` danger "Did not launch". A pending pause or stop replaces the label with "Pause asked, waiting for Meta to confirm" or "Stop asked, waiting for Meta to confirm".
- `reasonWords(reason)`: `partner_stop` "Stopped by a partner"; `partner_stop_all` "Stopped with every ad"; `lifetime_cap` "Reached its total cap"; `monthly_ceiling` "The month's ceiling was reached"; `meta_disapproved` "Meta did not approve the ad"; `flight_passed` "Its end time passed before it launched"; `launch_unconfirmed` "Meta did not finish building it within an hour, so nothing ran"; `meta_mismatch` "Meta's copy did not match what was approved, so nothing ran"; `meta_refused_<status>` "Meta refused it"; `needs_ads_token` "The ads connection needs attention"; anything else its words.
- `capMeter({ spent_cents, cap_cents })` → `{ percent, label }`, `percent` = `Math.min(100, Math.floor(spent_cents * 100 / cap_cents))`, label "$42.10 of $500.00".

`app/src/ui/marketing-ads.tsx` shows the month strip (spent and committed against the ceiling, or "No ceiling set for January. Ads cannot be approved." when null), a **Stop every ad** button behind an inline confirmation, a **New ad** form over `promotable_posts` (including a **Housing special ad category** toggle defaulted on for leasing/real-estate compliance, which locks age to 18–65, enforces a 15-mile minimum city radius, and clears ZIP and interest inputs while checked), and one card per ad: name, badge, the Page, the tracked link, the approval lines, the day and total meters, and its actions. Draft: **Edit**, **Approve this version** (only when `can_approve`, behind a confirmation that repeats the approval lines and the version number) and **Discard**. Running: **Pause**, **Stop**. Paused: **Resume** (only when `can_approve`), **Stop**. Stop asks inline: "Stopping is final. Meta stops delivering, and a new ad is needed to run again." The form takes dollars and sends cents from `centsFromDollars`; it shows the four-sevenths budget while the partner types. `ads_connection: "missing"` shows "The ads connection is not set up yet. Approved ads wait until it is." Every view lists the same ads; buttons follow `can_approve` and status, not the view.

## PA-14 Scorecard paid section

`app/src/ui/marketing-scorecard.tsx` reads PA-12 for the current Central month and shows the paid and organic sections described in the [Marketing screen brief](../screens/marketing.md#scorecard).

## Access and security boundaries

- Only `partnerApi` routes (signed-in partner door) and the cron reach Meta ads. Studio and `/intake` never do.
- `META_ADS_TOKEN` and `META_AD_ACCOUNT_ID` are Worker secrets, never in `wrangler.jsonc`, a response, a log line or a database row, and not in `secrets.required`, so a deploy never waits on them; until both exist, approved ads wait and resume answers `503 meta_ads_unavailable`, while pause and stop still record at once.
- Only account partners approve and resume. Any signed-in partner may pause or stop any ad, because stopping spend is always safe.
- Every save carries an `idempotency_key` and lands once through `save_receipt`. Every job write is guarded by a status or lease predicate. Every list query has a `limit` and an `order by` ending in a unique column.
- No `fetch` runs while a database transaction is open: PA-6, PA-8, PA-9 and PA-10 commit before calling Meta and reconcile in a new short transaction after.
