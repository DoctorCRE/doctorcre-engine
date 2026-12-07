# Verification

## How to verify the drawing

1. From the repository root, extract and run the Bash block in [keep or drop](keep-or-drop.md#source-probe). It must print `51 probes ran` and exit 0.

   ```sh
   awk '/^`{4}sh$/{f=1;next} f&&/^`{4}$/{f=0;exit} f' docs/marketing-lead-capture/keep-or-drop.md > probe.sh
   bash probe.sh
   ```

2. Run the three probe negative controls with `DRAWING=<modified copy> bash probe.sh`. Each must exit 1 with the message below.
3. On the integrated head, run the three behavior negative controls and the replay table below.
4. Check the diagrams: `views/*.svg` were drawn with open-diagram, which reported 0 layout problems for each (no overlaps, no crossings, no label on a panel).
5. Scan this folder for private data: no real name, city, email, phone, handle, Meta ID, token or local path. Every example is made up.

## Gate 1 probe record

Run on 2026-12-07 against `1d9429f6811411e7821f101710a000811f2facff`.

### Base run (exit 0)

```console
K-tracked-link-table present (expected present) schema/next.sql
K-tracked-link-post-key present (expected present) schema/next.sql
K-tracked-link-ad present (expected present) schema/next.sql
K-link-click-bot present (expected present) schema/next.sql
K-attribution-how present (expected present) schema/next.sql
K-attribution-found-by-post present (expected present) schema/next.sql
K-how-found-marketing present (expected present) schema/next.sql
K-lead-how-found present (expected present) schema/next.sql
K-email-domain present (expected present) schema/next.sql
K-phone-domain present (expected present) schema/next.sql
K-party-email-key present (expected present) schema/next.sql
K-email-lead-lock present (expected present) schema/next.sql
K-job-table present (expected present) schema/next.sql
K-stamp-change present (expected present) schema/next.sql
K-website-slug present (expected present) schema/next.sql
K-week-attributions present (expected present) schema/next.sql
K-link-redirect present (expected present) engine/marketing/links.ts
K-link-minter present (expected present) engine/marketing/links.ts
K-link-code-shape present (expected present) engine/marketing/links.ts
K-manual-attribution present (expected present) engine/marketing/links.ts
K-ad-link present (expected present) engine/marketing/ads/launcher.ts
K-paid-leads present (expected present) engine/marketing/ads/routes.ts
K-turnstile-verify present (expected present) engine/client-portal/turnstile.ts
K-turnstile-fixed-action present (expected present) engine/client-portal/turnstile.ts
K-turnstile-hostname present (expected present) engine/client-portal/turnstile.ts
K-portal-rate-limit present (expected present) engine/client-portal/sign-in.ts
K-keyed-ip-digest present (expected present) engine/client-portal/sign-in.ts
K-portal-entrypoint present (expected present) engine/worker-entry.ts
K-rate-limit-binding present (expected present) wrangler.jsonc
K-turnstile-secret present (expected present) wrangler.jsonc
K-share-origin-var present (expected present) wrangler.jsonc
K-share-host present (expected present) app/src/share-host.js
K-portal-service present (expected present) app/wrangler.jsonc
K-board-email-flag present (expected present) engine/leads/board.ts
K-screen-leads-email present (expected present) docs/screens/leads.md
K-screen-scorecard present (expected present) docs/screens/marketing.md
N-offer-table absent (expected absent) schema/next.sql
N-inquiry-table absent (expected absent) schema/next.sql
N-inquiry-seen absent (expected absent) schema/next.sql
N-link-offer absent (expected absent) schema/next.sql
N-inquiry-job absent (expected absent) schema/next.sql
N-slug-reserved absent (expected absent) schema/next.sql
N-inquiry-entrypoint absent (expected absent) engine/worker-entry.ts
N-inquiry-limit absent (expected absent) wrangler.jsonc
N-inquiry-widget absent (expected absent) wrangler.jsonc
N-share-inquire absent (expected absent) app/src/share-host.js
N-app-binding absent (expected absent) app/wrangler.jsonc
N-board-inquiry-flag absent (expected absent) engine/leads/board.ts
N-partner-routes absent (expected absent) engine/worker.ts
N-screen-leads-marketing absent (expected absent) docs/screens/leads.md
N-screen-inquiries absent (expected absent) docs/screens/marketing.md
51 probes ran
```

### Probe negative control 1 · Inverted expectation (exit 1)

`N-inquiry-entrypoint` changed from `absent` to `present`. Every other row prints as in the base run; the differing lines:

```console
N-inquiry-entrypoint absent (expected present) engine/worker-entry.ts
51 probes ran
```

### Probe negative control 2 · Missing fence (exit 1)

The ` ```text ` block deleted.

```console
Expected one closed probe table
```

### Probe negative control 3 · Dropped row (exit 1)

The `K-email-lead-lock` row deleted, fence kept.

```console
Probe IDs missing, duplicated, extra or reordered
```

## Behavior negative controls

Each runs as one rolled-back script on a disposable PostgreSQL 18 database built the way `npm run check` builds `engine_verify` (`schema/business.sql`, then `schema/next.sql` in schema `next`), on the integrated head. Fixture rows (a social account, a published post `…0201`, its offer link `aud0001` for `lease_timeline_audit`) are inserted as the build's `engine/marketing/inquiries/schema.test.ts` inserts them. Each control must be refused with the named constraint; a control that commits is a failed build.

### NC-1 · A new lead without its attribution is refused

```sql
begin;
set local search_path = next, public;
select set_config('engine.job', 'marketing_inquiry', true);
insert into party (id, kind, name, how_found) values
	('00000000-0000-4000-8000-000000000801', 'person', 'Dr. Example Prospect', 'marketing_post');
insert into party_role (party_id, role, stage) values ('00000000-0000-4000-8000-000000000801', 'lead', 'new');
-- No marketing_attribution row.
insert into marketing_inquiry (id, link_code, post_id, offer, name, email, outcome, party_id) values
	('00000000-0000-4000-8000-000000000701', 'aud0001', '00000000-0000-4000-8000-000000000201',
	 'lease_timeline_audit', 'Dr. Example Prospect', 'prospect@example.test', 'new_lead',
	 '00000000-0000-4000-8000-000000000801');
commit; -- expected: ERROR … constraint "marketing_inquiry_new_lead_attributed"
```

### NC-2 · An inquiry with neither email nor phone is refused

The same fixture, an inquiry with `email` and `phone` both null and `outcome = 'needs_review'`. Expected: `ERROR … violates check constraint "marketing_inquiry_reachable"` on insert.

### NC-3 · An offer link that leaves its page is refused

```sql
insert into tracked_link (code, post_id, destination, offer) values
	('aud0002', '00000000-0000-4000-8000-000000000201', 'https://www.example.test/elsewhere', 'lease_timeline_audit');
-- expected: ERROR … violates check constraint "tracked_link_offer_page"
```

## Replay table

The build's tests replay these rows against the integrated head with Turnstile, the rate limiter and the clock stubbed (no network, no sleeps). Start state for every row: offer links `aud0001` (organic Facebook post) and `aud0003` (ad `Harbor City dental suites`), both `lease_timeline_audit`; an existing lead `Pine Family Dental` with `office@pine.example.test`; an existing vendor `Example Builder` with phone `+12025550188`; an existing client `Cedar Smiles` with phone `+12025550177`.

| ID   | Action                                                                                        | Expected answer                                    | Expected rows                                                                                                           |
| ---- | --------------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| R-1  | `GET /go/aud0001`                                                                             | `302` to `https://go.example.test/inquire/aud0001` | one `link_click`                                                                                                        |
| R-2  | `GET /inquire/aud0001`                                                                        | `200` form, form cookie set                        | none                                                                                                                    |
| R-3  | `GET /inquire/zzzzzzz` (unknown)                                                              | `404`                                              | none                                                                                                                    |
| R-4  | `GET /inquire/<code of a link with no offer>`                                                 | `404`                                              | none                                                                                                                    |
| R-5  | `POST /inquire/aud0001`, new prospect `prospect@example.test`, valid cookie and token         | `303` to `/inquire/aud0001/thanks`                 | party (`marketing_post`), email, lead `new` unowned, attribution `tracked_link aud0001`, inquiry `new_lead`             |
| R-6  | R-5's exact form sent again (same `submission_id`)                                            | `303` to thanks                                    | none added                                                                                                              |
| R-7  | Two R-5 submits of one form racing                                                            | both `303`                                         | exactly the R-5 rows                                                                                                    |
| R-8  | New form, same email as R-5, via `aud0003`                                                    | `303`                                              | inquiry `known_contact` for R-5's party; no party, no attribution                                                       |
| R-9  | New form via `aud0003`, `office@pine.example.test`                                            | `303`                                              | inquiry `known_contact` for Pine Family Dental                                                                          |
| R-10 | New form via `aud0001`, email `office@pine.example.test`, phone `+12025550188`                | `303`                                              | inquiry `needs_review`, `party_id` null                                                                                 |
| R-11 | New form via `aud0003`, phone `(202) 555-0177` only                                           | `303`                                              | inquiry `known_contact` for Cedar Smiles (phone canonicalized to `+12025550177`)                                        |
| R-12 | Two different new forms, same new email, racing                                               | both `303`                                         | one new party and lead; one `new_lead` and one `known_contact` inquiry                                                  |
| R-13 | POST with `Origin: https://evil.example.test`                                                 | `403`                                              | none; no limiter, Turnstile or database call                                                                            |
| R-14 | Sixth POST from one IP within 60 s                                                            | `429` form page                                    | none; no Turnstile or database call                                                                                     |
| R-15 | POST with no cookie, or nonce mismatch, or Turnstile `success: false`, or wrong `action`      | `422` form page, new cookie                        | none; no database call                                                                                                  |
| R-16 | POST with honeypot `website` filled                                                           | `303` to thanks                                    | none                                                                                                                    |
| R-17 | POST with name only                                                                           | `400` form page "Add an email or a phone number."  | none                                                                                                                    |
| R-18 | POST while the offer was made inactive after the form loaded                                  | `404`                                              | none                                                                                                                    |
| R-19 | Paid ads month read with only R-5 and R-8 replayed                                            | `200`                                              | ad's `leads` unchanged by R-8; `paid.inquiries` `{new_lead: 0, known_contact: 1, needs_review: 0}`; organic `{1, 0, 0}` |
| R-20 | `POST /api/engine/marketing/inquiries/<R-10 id>/seen` twice with one key, then with a new key | `200`, `200`, `200`                                | one `marketing_inquiry_seen`; R-10 leaves the unseen list                                                               |

For every failing row, the captured log lines contain no name, email, phone, IP address, token or cookie (asserted by scanning the test's console capture for each fixture value).

## Contract assertions on the integrated head

- `npm run check` passes.
- `marketing_week` output for the fixture contains no `@` and no `+1` in `demand.inquiries`.
- `verifyTurnstile` portal tests still pass with `action: "portal_magic_link"`.
- The dedicated `go` host routes `/inquire/aud0001` to `MARKETING_INQUIRY` in `app/src/worker.js` and `app/src/share-host.js` is untouched.
- The code probe (`scripts/code-probe/code-probe.mjs`) shows no new idempotent-mutation or transaction-atomicity finding for `engine/marketing/inquiries/`.

## Before dispatch

The coordinator confirms, read-only:

1. `MARKETING_INQUIRY_ORIGIN` is `https://go.doctorcre.com` (production) and `https://go-staging.doctorcre.com` (staging) with Cloudflare Custom Domains in `app/wrangler.jsonc`.
2. A Turnstile widget for `go.doctorcre.com` / `go-staging.doctorcre.com` is created; its site key and secret are set as `INQUIRY_TURNSTILE_SITE_KEY` and `INQUIRY_TURNSTILE_SECRET`, and `INQUIRY_FORM_SECRET` is set, in both environments before enabling live offer links.
3. Free rate-limit `namespace_id`s (`208403` production, `208404` staging) are configured for `INQUIRY_SUBMIT_LIMIT`.

## After deploy

1. On staging, mint an organic offer link, open `/go/<code>` on a phone, send the form with made-up details, and see the lead in **New** with **New inquiry** and the Scorecard's organic inquiry count move.
2. Send the same form again and see nothing new.
3. On production, open a live offer link's page and confirm it renders; do not submit.
4. Record the check in the PR.
