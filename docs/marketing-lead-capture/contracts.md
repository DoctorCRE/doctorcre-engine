# Contracts

Wire shapes for every route and binding this drawing adds or changes. Tests assert the status codes and error strings. Examples use made-up data. The inquiry host is `go.example.test`, and the prospect is `Dr. Example Prospect` of `Example Dental Practice` in `Example City`.

## Bindings and secrets

| Name                                                     | Where                                          | Kind                                                                               | Notes                                                      |
| -------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `MarketingInquiry`                                       | `engine/worker-entry.ts` export                | `WorkerEntrypoint` with `fetch` only                                               | Sibling of `ClientPortal` (D-3).                           |
| `MARKETING_INQUIRY`                                      | `app/wrangler.jsonc` services                  | Service binding to `doctorcre-engine`, entrypoint `MarketingInquiry`               | Staging binds `doctorcre-engine-staging`.                  |
| `INQUIRY_SUBMIT_LIMIT`                                   | `wrangler.jsonc` `ratelimits`                  | `simple: { limit: 5, period: 60 }`, `namespace_id` `208403` / `208404`             | Keyed by the IP digest (Q4).                               |
| `INQUIRY_TURNSTILE_SITE_KEY`, `INQUIRY_TURNSTILE_SECRET` | `wrangler.jsonc` `secrets.required`            | Worker secrets                                                                     | A widget whose only hostname is the `go` host (Q4).        |
| `INQUIRY_FORM_SECRET`                                    | `wrangler.jsonc` `secrets.required`            | Worker secret, 32 random bytes                                                     | Seals the form cookie and keys the IP digest.              |
| `MARKETING_INQUIRY_ORIGIN`                               | `wrangler.jsonc` & `app/wrangler.jsonc` vars   | Engine & App var (`https://go.doctorcre.com` / `https://go-staging.doctorcre.com`) | Dedicated inquiry host; offer links are minted on it (Q1). |
| `MARKETING_INQUIRY_BROKERAGE`                            | Engine var, optional                           | Brokerage name                                                                     | Heads the hub, form and thanks pages when set.             |
| `MARKETING_BROKERAGE_URL`                                | Engine binding, optional                       | Absolute HTTPS URL of the brokerage website                                        | Identifies the brokerage in structured data.               |
| `MARKETING_BROKERAGE_AREAS`                              | Engine binding, optional                       | Comma-separated service areas                                                      | Sets `areaServed` in structured data.                      |
| `MARKETING_INQUIRY_ADVISOR`                              | Engine var, optional                           | Advisor line                                                                       | Shown under the brokerage; never without it.               |
| `MARKETING_INQUIRY_DISCLOSURE`                           | Engine var, optional                           | Brokerage disclosure                                                               | Above **Send**, and in the thanks and hub footers.         |
| `MARKETING_HUB_INTRO`                                    | Engine secret, optional                        | Hub positioning sentence                                                           | Shown below the hub heading.                               |
| `MARKETING_CHECKLIST_URL`                                | Engine secret, optional                        | Absolute HTTPS URL of the hosted PDF                                               | Shown on the checklist thanks page.                        |
| `MARKETING_CHECKLIST_PREVIEW_URL`                        | Engine binding, optional                       | Absolute HTTPS URL of the checklist preview image                                  | Shown above the checklist form.                            |
| `MARKETING_PRECALL_URL`                                  | Engine binding, optional                       | Absolute HTTPS URL of the pre-call brief                                           | Shown on thanks pages.                                     |
| `MARKETING_OG_IMAGE_URL`                                 | Engine binding, optional                       | Absolute HTTPS URL of a sharing image                                              | Sets the Open Graph image.                                 |
| `MARKETING_INQUIRY_CONTACT`                              | Engine binding, optional                       | Public advisor contact line                                                        | Shown alongside the configured brokerage.                  |
| `MARKETING_ADVISOR_NOTE`                                 | Engine binding, optional                       | Public credentials or territory                                                    | Shown below the displayed advisor name.                    |
| `MARKETING_ADVISOR_PHOTO_URL`                            | Engine binding, optional                       | Absolute HTTPS URL of a public portrait                                            | Shown beside the named advisor and brokerage.              |
| `MARKETING_HUB_PARTNER_NOTE`                             | Engine binding, optional                       | Public referral partner invitation                                                 | Used in the hub partner section.                           |
| `MARKETING_HUB_LINKS`                                    | Engine var, optional                           | Comma-separated tracked-link codes                                                 | The hub's cards, in this order (`GET /`).                  |
| `POST_MEDIA`                                             | Engine R2 binding, optional for inquiry routes | Public inquiry assets under `public-inquiry-assets/`                               | Serves `/assets/` and `/corridors/` from this prefix.      |

Keep binding values out of the repository. Public presentation bindings appear in the page response. Form credentials stay server-side.

## Offer link input (MI-1)

Friday intake (`POST /intake/posts`, `links[]`) and the ad draft (`POST /api/engine/marketing/ads`) accept either form:

```json
{ "placeholder": "{{audit}}", "destination": "https://www.example.test/guide" }
{ "placeholder": "{{audit}}", "offer": "lease_timeline_audit" }
```

`link` in `engine/marketing/links.ts` becomes a `z.union` of the two strict objects. For an ad, the body has `offer` in place of `destination`, exactly one of the two. An unknown or inactive `offer` refuses with `422 {"error":"unknown_offer"}` in both routes, before any row is written. The minted `destination` is `${MARKETING_INQUIRY_ORIGIN}/inquire/<code>`. A missing or non-`https` `MARKETING_INQUIRY_ORIGIN` refuses with `503 {"error":"inquiry_origin_unavailable"}`.

## GET / (resource hub)

Served on `MARKETING_INQUIRY_ORIGIN`. `HEAD` answers the same headers without a body; any other method answers `404`. `MARKETING_HUB_LINKS` is split on commas; codes not matching `^[a-z0-9]{7}$` are dropped, repeats keep their first place, and only the first 12 are used.

| Case                                                 | Response                                                |
| ---------------------------------------------------- | ------------------------------------------------------- |
| No usable code in `MARKETING_HUB_LINKS`              | `404` plain page "This page isn't available."           |
| No `DATABASE` (the reader)                           | `503` plain page "This page isn't available right now." |
| No configured code names a link with an active offer | `404` plain page                                        |
| Otherwise                                            | `200` the hub, with no form and no cookie               |

The hub reads, in one read-only transaction, each configured link with its active offer, and shows one card per offer in configured order. Each card links to `/inquire/<code>`. With a configured PDF URL, the checklist card promises immediate download. The referral partner section links to the lease math review and site benchmark when available and points to the advisor contact line when displayed. Unknown, offer-less and inactive codes are skipped. A successful hub GET adds one view with bot classification. The response does not wait for this write.

## GET /assets/:name

The inquiry host serves PDF, PNG, JPEG and WebP files from `POST_MEDIA` under `public-inquiry-assets/`. Names use lowercase letters, digits, periods, underscores and hyphens, start with a letter or digit, and allow up to 64 characters before the extension. Double periods and nested paths are refused. An invalid path, a missing object or an unbound bucket returns `404`.

The extension selects the media type. Successful responses serve the file inline with a one-hour public cache, `nosniff` and no referrer. `HEAD` reads only object metadata and returns the GET status and headers with an empty body.

## GET and HEAD /corridors/:slug

Publish a static market page to `public-inquiry-assets/corridors/<slug>.html` in `POST_MEDIA` to make it available on the inquiry host. Slugs are one to 64 lowercase letters, digits or hyphens and start and end with a letter or digit. The route serves UTF-8 HTML with a one-hour public cache and a policy that allows inline styles and HTTPS images while blocking scripts and form submissions. `HEAD` reads only object metadata and returns the GET status and headers with an empty body. A missing object, unbound bucket or invalid path returns `404`.

## GET /privacy

The public notice uses the configured brokerage header and disclosure. It explains inquiry handling, the optional brief, and how to request deletion or opt out. When the advisor contact line is configured, the notice points to it. `HEAD` returns the same status and headers with an empty body.

## Public page metadata

The hub, inquiry forms, thanks pages and privacy notice include a title, description and Open Graph metadata. Branding prefixes their titles when a brokerage name is configured. The hub description uses the configured introduction or neutral fallback. Offer descriptions match the public ask, including instant download copy for the checklist. A valid sharing image adds `og:image`. A configured brokerage adds a `RealEstateAgent` JSON-LD record with the same description. The record uses the valid HTTPS brokerage URL when configured and falls back to the valid HTTPS inquiry origin. Its `@id` uses that URL's origin with `/#brokerage` appended. Service areas are trimmed and shared as `areaServed` when the list contains a non-empty entry.

## GET /inquire/:code (MI-4)

Served on `MARKETING_INQUIRY_ORIGIN` through the dedicated `go` host. `HEAD` answers the same headers without a body.

| Case                                                                                                  | Response                                                |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `:code` not `^[a-z0-9]{7}$`, extra path segments, or request origin is not `MARKETING_INQUIRY_ORIGIN` | `404` plain page "This page isn't available."           |
| No `DATABASE` (the reader)                                                                            | `503` plain page "This page isn't available right now." |
| Unknown code, a link with no `offer`, or an inactive offer                                            | `404` plain page                                        |
| Otherwise                                                                                             | `200` the form (below) and the form cookie              |

The form page shows the offer `label` as its heading, followed by the offer's `ask` and what happens after submission. Its fields are `name` (required), `email`, `phone`, `practice_name`, `practice_type` (select), `city`, `timing` (select), `note` (textarea), `heard_about` (text), and `sms_opt_in` (checkbox). The checklist requires name and email and offers optional phone, practice type, city, lease timing, `heard_about` and quarterly brief consent. Each form links to the privacy notice beside its consent copy. The form also includes a hidden `nonce`, a visually hidden `website` honeypot, the Turnstile widget (`data-sitekey` holds the inquiry site key, `data-action="marketing_inquiry"`, and `data-cdata` holds the nonce), and one submit button. It posts to its own URL as `application/x-www-form-urlencoded` and works without JavaScript beyond the widget.

Configure the checklist preview alongside the hosted PDF. The preview renders above the checklist form and adds its HTTPS origin to `img-src` on that page. The inquiry host's `/assets/` route can serve both files. The five optional practice fields start collapsed and open on refill if any has a value or error. The quarterly brief checkbox stays outside that section.

Form cookie: `__Host-inquiry_form`, sealed with `INQUIRY_FORM_SECRET` (the portal's `sealCookie` format), `{ nonce, submission_id, code }`, `Max-Age=1800`, `Path=/`, `Secure`, `HttpOnly`, `SameSite=Strict`. `submission_id` is a fresh UUID v4 and becomes `marketing_inquiry.id`.

Headers on every response: `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: default-src 'none'; script-src https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'nonce-<per-response>'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`. Pages with a displayed portrait also allow its HTTPS origin in `img-src`.

## POST /inquire/:code (MI-5, MI-6)

Gates run in this order; the first that fails answers.

| Order | Gate                                                                                                                                                    | Refusal                                                                                 |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 1     | `:code` shape and path, as GET                                                                                                                          | `404` plain page                                                                        |
| 2     | `Origin` header equals `MARKETING_INQUIRY_ORIGIN`                                                                                                       | `403` plain page "This form can't be sent from here."                                   |
| 3     | `INQUIRY_SUBMIT_LIMIT.limit({ key: keyedDigest(INQUIRY_FORM_SECRET, "ip", cf-connecting-ip) })`                                                         | `429` form page with "Too many tries. Wait a minute and send again."                    |
| 4     | Form cookie opens, is unexpired, its `code` equals `:code` and its `nonce` equals the posted `nonce`                                                    | `422` form page with "This form expired. Send it again." and a new cookie               |
| 5     | `cf-turnstile-response` present, at most 2048 characters, and `verifyTurnstile` passes with action `marketing_inquiry`, the `go` hostname and the nonce | `422` form page with "We couldn't confirm you're a person. Try again." and a new cookie |
| 6     | Honeypot `website` empty                                                                                                                                | `303` to the thanks page; nothing is saved                                              |
| 7     | `DATABASE_WRITER` present                                                                                                                               | `503` form page "We couldn't save this. Try again in a few minutes."                    |
| 8     | MI-6 transaction, including offer-specific field validation (below)                                                                                     | see MI-6 refusals in [flows](flows.md#mi-6-record-the-inquiry)                          |

`inquiryInput` (`engine/marketing/inquiries/input.ts`, `z.strictObject` over the form fields, after trimming):

| Field           | Rule                                                                                                                         |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `name`          | 1–120 characters                                                                                                             |
| `email`         | Required for the lease checklist. At most 254 characters, lowercased, with the `email_address` pattern.                      |
| `phone`         | Optional; digits extracted; ten digits, or eleven starting with `1`, become `+1` and ten digits; must satisfy `phone_number` |
| at least one    | Other offers accept `email` or `phone`. The checklist needs an address for follow-up by email.                               |
| `practice_name` | Optional, 1–120 characters                                                                                                   |
| `city`          | Optional, 1–80 characters                                                                                                    |
| `timing`        | Optional, one of the four `marketing_inquiry.timing` values                                                                  |
| `note`          | Optional, at most 2000 characters                                                                                            |
| `heard_about`   | Optional, at most 300 characters after trimming                                                                              |
| `sms_opt_in`    | Optional. Checked submits the consent version `v1`. Unchecked omits the field.                                               |

Success: `303 Location: /inquire/<code>/thanks`, clearing the form cookie. A repeated submit of the same form (same `submission_id`) answers the same `303` and writes nothing (D-5).

## GET /inquire/:code/thanks (MI-7)

The `200` page shows the brokerage header and disclosure when configured, the offer label, and a thank-you. The checklist thanks page shows the PDF download and email follow-up message when the hosted PDF URL is configured. It offers a lease timeline audit for leases ending in the next 18 months when `MARKETING_HUB_LINKS` includes an active audit offer link. Thanks pages link to the pre-call brief when a valid HTTPS URL is configured. The page omits submitted values. An unknown or offer-less code returns a `404` plain page.

## Partner routes (MI-8, MI-10)

Mounted on `partnerApi` under `/api/engine` as router `marketingInquiries` in `engine/marketing/inquiries/routes.ts`.

`GET /api/engine/marketing/inquiries` returns unseen inquiries, newest first, at most 200:

```json
{
	"inquiries": [
		{
			"id": "00000000-0000-4000-8000-000000000701",
			"received_at": "2027-01-12T15:04:00Z",
			"offer": {
				"slug": "lease_timeline_audit",
				"label": "Lease timeline audit"
			},
			"source": {
				"post_id": "00000000-0000-4000-8000-000000000201",
				"platform": "facebook",
				"post_name": "Lease renewal timing",
				"ad_id": "00000000-0000-4000-8000-000000000301",
				"ad_name": "Example City dental suites"
			},
			"outcome": "needs_review",
			"party": null,
			"matches": [
				{
					"party_id": "00000000-0000-4000-8000-000000000801",
					"name": "Example Dental Practice",
					"matched_on": "phone"
				},
				{
					"party_id": "00000000-0000-4000-8000-000000000802",
					"name": "Dr. Example Prospect",
					"matched_on": "email"
				}
			],
			"name": "Dr. Example Prospect",
			"email": "prospect@example.test",
			"phone": "+12025550143",
			"practice_name": "Example Dental Practice",
			"practice_type": "dental",
			"city": "Example City",
			"timing": "one_to_three_years",
			"note": "Renewal is next spring.",
			"heard_about": "A colleague shared the link.",
			"brief_opt_in": false,
			"sms_opt_in": true
		}
	]
}
```

`matches` is recomputed at read time for `needs_review` rows and empty otherwise. `party` is `{ "party_id", "name" }` for the other outcomes. Refusals: `503 database_unavailable`; `422 unauthenticated`.

`GET /api/engine/marketing/inquiries?scope=response` returns up to 200 requests without a recorded delivery, including seen requests. Each row adds `seen` and a current response plan with owner, revision, first attempt, target time, allowed actions and requested review. An ambiguous match or competing assignment requires review.

`POST /api/engine/marketing/inquiries/:id/response` takes an idempotency key, current revision and one listed action. Confirm the time zone by name. Supply a source reference for preparation and a delivery reference for fulfillment. The Engine locks the request and checks the current responder, restrictions and timing. A stale request returns `409 response_changed`. Response history is append-only. Apply the [response migration](../../schema/add-marketing-inquiry-response.sql) before the Engine release. The action records manual work and never dispatches a message.

`POST /api/engine/marketing/inquiries/:id/seen` with `{ "idempotency_key" }`, through `runNextSave` with verb `marketing.inquiry.seen`. Refusals in order: `404 not_found` for a non-UUID `:id`; `503 database_unavailable`; `422 unauthenticated`; `400 invalid_request`; `404 not_found` for an unknown inquiry; `409 key_reuse`. An inquiry already seen answers `200` with the first seen row. `200 {"inquiry_id","seen_by":"partner_a","seen_at"}`.

## Lead reads (MI-8)

Each lead board row and the lead detail gain:

```json
"inquiry": { "id": "…", "received_at": "…", "offer_label": "Lease timeline audit", "paid": true, "seen": false },
"new_inquiry": true
```

`inquiry` is the party's latest inquiry or `null`; `new_inquiry` is true while any of the party's inquiries is unseen. The lead detail also gains `inquiries`: every inquiry for the party, newest first, with the fields of the list route (including `source.post_name`) except `matches`, plus `seen: boolean` and an optional `fulfillment` stage of `prepared`, `reviewed` or `delivered`.

## Scorecard reads (MI-9)

`marketing_week(...)` `demand` gains `inquiries`: one object per inquiry received in the window, `{ "link_code", "post_id", "ad_id", "outcome", "received_at" }`, with no name or contact detail. The paid ads month read (`GET /api/engine/marketing/ads/scorecard?month=YYYY-MM`) gains `paid.inquiries` and `organic.inquiries`, each `{ "new_lead": n, "known_contact": n, "needs_review": n }` for the Central month. The monthly `hub_views` count covers human visits to the hub root. Organic cost per qualified conversation is null. The response also includes `heard_about`: `{ "answers": [{ "answer", "inquiries" }], "other": n, "unanswered": n }` for the same month. Answers group ignoring case and outer whitespace and show their most-used spelling. `answers` holds the top 8 by count, `other` counts the remaining answered inquiries, and `unanswered` counts empty answers. Lead counts and cost per lead keep their pin formula: a `new_lead` inquiry adds an attributed party, so they move with no query change.
