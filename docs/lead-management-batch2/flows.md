# Flows

Slices, trace rows and review findings cite these step IDs. Never renumber a step.

Steps `LM-1`..`LM-21` extend the Batch 1 drawing in [../lead-management/flows.md](../lead-management/flows.md). Wire timestamps are UTC ISO-8601. Studio schedules use `America/Chicago` wall time. Every example is synthetic and uses `example.test`. The territory is the Batch 1 `LEAD_RADAR_TERRITORY` (`engine/lead-management/ingest.ts:26`): ZIP prefixes `323`, `324` and `325` (Florida Panhandle) and `363`..`366` (South Alabama). The Florida-only sources (Sunbiz and FL DOH) keep `323`..`325`.

## Shared contracts and schema

### LM-1 Shared contracts and parsers

- Inputs: imported by the Engine, the Studio collector and (types only) the App. No caller-facing door.
- Result: one source of truth for every Batch 2 vocabulary, wire shape and parser.
  - `shared/lead-management-wire.ts` (no imports): `LEAD_RADAR_SOURCE_IDS` = `nppes-weekly`, `costar-lease-csv`, `pecos-quarterly`, `sunbiz-fl-daily`, `fl-doh-licensure`, `practice-website`; `EMAIL_VERIFIER_PROVIDERS` = `local-mx`, `millionverifier`, `neverbounce`, `zerobounce`; `FL_PANHANDLE_ZIP3` = `323`, `324`, `325`; `LEAD_RESERVOIR_SEARCH_LIMIT = 25`; versions `lead-campaign-scorecard.v1`, `lead-profile.v2`, `lead-radar-enrich.v1`; plain types for the scorecard, the enrolled-by badge and the verifier summary.
  - `shared/lead-management.ts` (zod): `leadRadarItemSchema` gains optional `match_only: boolean` (default `false`); new `leadRadarEnrichSchema`, `leadCampaignScorecardSchema` and `leadProfileV2Schema` (`lead-profile.v1` plus `enrolled_by`).
  - `shared/csv.ts` (no imports): the one CSV/TSV reader. Detects comma or tab from the header line, handles quotes, doubled quotes and a BOM, and returns header-aliased `CsvField` readers. It replaces `csvRecords` in `engine/lead-management/hub.ts:388` and `csvRows`/`csvRecords` in `studio/lead-radar/costar-csv.ts:54,81`.
  - `shared/costar-csv.ts` (no Node or zod imports): `parseCoStar(text, asOf)` returns `{ items, skipped }` (LM-14).
  - `shared/fl-doh-csv.ts` (no Node or zod imports): `parseFlDohLicenses(text, asOf)` returns `{ items, read, kept, skipped }` (LM-5).
  - `shared/home.ts`: `HomeWarmReply` and optional `warm_replies?: HomeWarmReply[]` on the `home-inbox.v6` dashboard (LM-12).
- Saved fields: none.
- Effects: downstream lanes compile against these names. Parser tests in `engine/lead-management/shared-parsers.test.ts` run synthetic CoStar and FL DOH files through both delimiters.

### LM-2 Batch 2 migration

- Inputs: `schema/add-lead-management-batch2.sql`, applied once after Batch 1, with `schema/next.sql` updated to the same end state. Runs with `engine.job = 'lead_outreach'` for stamped rows, as Batch 1 does (`schema/add-lead-management.sql:293-298`).
- Result: the database holds the new sources, the stored classification and the enrollment holds. Each statement is idempotent.
- Saved fields:
  - `lead_radar_source.cadence` check becomes `('daily', 'weekly', 'quarterly', 'manual')`.
  - `lead_radar_source`: `pecos-quarterly.enabled = true`, `fl-doh-licensure.enabled = true`; new rows `sunbiz-fl-daily` (`'Florida Sunbiz daily filings'`, adapter `sunbiz`, enabled, `daily`) and `practice-website` (`'Practice website contact check'`, adapter `enrich-contact`, enabled, `daily`).
  - Immutable SQL functions `candidate_field(jsonb, text[])`, `candidate_play(jsonb, date)`, `candidate_vertical(jsonb)`, `candidate_action_channel(jsonb, date)`, `candidate_county(jsonb)`, `candidate_state(jsonb)` and `candidate_city(jsonb)`. They port `classifyCandidate` (`engine/lead-management/classify.ts:115-168`) rule for rule: the same key order across the row, `pool` and `row`, the same play and vertical patterns, the walk-in rule, the county suffix strip and `FLORIDA`/`ALABAMA` state codes.
  - `candidate` gains stored generated columns `play_category text`, `vertical text`, `action_channel text`, `county text`, `state text`, `city text`, each `generated always as (…) stored`, with check constraints on the play, vertical and channel vocabularies. Adding them fills all existing rows (about 10k) in the same statement, and every later insert or update recomputes them. `estimated_lease_on` is already a column (`schema/next.sql:1071`) and is only indexed.
  - Indexes: `candidate_reservoir_play (status, play_category, vertical)`, `candidate_reservoir_channel (status, action_channel)`, `candidate_reservoir_place (status, state, county)`, `candidate_reservoir_lease (status, estimated_lease_on)` and `candidate_npi` on `(coalesce(source_row->>'npi', source_row#>>'{pool,npi}'))`. Drop the superseded JSON expression indexes `candidate_status_segment` and `candidate_status_vertical`.
  - Enrollment holds: first retire duplicate held rows. For each `recipient_email` and each non-null `candidate_id` with more than one row in `draft_batch` or `active`, keep the `active` row (earliest `approved_at`) or else the newest draft. Set the rest to `stopped_manual` with `stop_reason = 'draft_superseded'` (a draft) or `'held_by_partner'` (an active row, whose queued sends become `cancelled`). Then create `lead_sequence_enrollment_held_email (recipient_email) where status in ('draft_batch', 'active')` and `lead_sequence_enrollment_held_candidate (candidate_id) where candidate_id is not null and status in ('draft_batch', 'active')`, and drop `lead_sequence_enrollment_active_email`.
  - Regenerated `engine/next-database.d.ts` and `docs/database/tables/next.candidate.md`, `next.lead_sequence_enrollment.md` and `next.lead_radar_source.md`.
- Effects: no grant changes. Generated columns cannot be written, so a stale classification cannot be saved.

## Capture sources

### LM-3 Medicare enrollment capture (PECOS, quarterly)

- Inputs: the Studio weekly run (`runtime.ts weekly`, Sunday 20:30) calls `runPecosQuarterly` from `studio/lead-radar/pecos.ts` after NPPES. It reads `GET /jobs/lead-radar/sources` for `pecos-quarterly.last_ok_at`.
- Result:
  1. Read `https://data.cms.gov/data.json`. Select the datasets titled `Medicare Fee-For-Service Public Provider Enrollment` and `Revalidation Reassignment List`. Take each one's newest and previous `API` distribution. If the newest `modified` is not after `last_ok_at`, stop without posting (`skipped: "no_new_release"`).
  2. Page through `https://data.cms.gov/data-api/v1/dataset/<id>/data?filter[<state column>]=FL` and `=AL` with `size=5000` and `offset`. Accept only host `data.cms.gov`, send no credentials, use `redirect: "manual"` and a 60 s page timeout, and stop at 400 pages per release. Rows stay in memory. Nothing is written to disk.
  3. Keep an enrollment when its practice-location ZIP prefix is in the territory. Keep a reassignment (state only) when the individual or the group already matches a kept enrollment or a reservoir NPI.
  4. A newly enrolled provider is an enrollment ID in the newest release and absent from the previous one. An individual (Type 1) becomes `associate` and an organization (Type 2) becomes `startup`. A new reassignment becomes `associate` when the individual had no earlier group and `transition` when the earlier release showed a different group.
  5. Post batches of up to 2,000 to `POST /jobs/lead-radar/ingest` with `source_id: "pecos-quarterly"`, `source_key` `pecos:<enrollment id>` or `pecos-reassign:<npi>:<group id>`, and signals `medicare_enrollment` or `group_reassignment` carrying `{ npi, provider_type, release }`.
  6. With no previous release in reach, every item is `match_only` (LM-6). The first run adds signals to known NPIs and creates no new candidates, so it cannot flood the reservoir.
- Refusals: `pecos_dataset_missing` (a title is absent), `pecos_download_failed <status>`, `pecos_columns_changed` (an expected column is missing). Each stops the run before anything is posted.
- Saved fields: `candidate` rows (source `pecos-quarterly`), `candidate_signal` rows, `lead_radar_run`, and `lead_radar_source` health for `pecos-quarterly`.
- Effects: Leads → Sources shows the PECOS run and its counts. New Medicare enrollees appear under Associate Doctors, Startups or Practice Transitions.

### LM-4 Florida Sunbiz daily healthcare formations

- Inputs: the new daily LaunchAgent `com.doctorcre.lead-radar-daily.plist` runs `runtime.ts daily` Monday to Saturday at 07:00 Central. It calls `runSunbizDaily` from `studio/lead-radar/sunbiz.ts`. The Studio env holds `SUNBIZ_SFTP_USER` and `SUNBIZ_SFTP_PASSWORD` (the Division of Corporations' published public account, never committed) and `SUNBIZ_SFTP_HOST_KEY` (pinned SHA-256 host-key fingerprint).
- Result:
  1. Connect to `sftp.floridados.gov:22` with `ssh2-sftp-client`, the maintained wrapper over `ssh2`. macOS `curl` has no SFTP and OpenSSH `sftp` cannot take a password in batch mode. The run never uses the Cloudflare-fronted HTTPS site.
  2. Read `doc/cor/<YYYYMMDD>c.txt` for each business day after `sunbiz-fl-daily.last_ok_at`, at most 7 files, into memory capped at 64 MiB. A missing file (weekend or holiday) is skipped and is not an error.
  3. Parse fixed-width records with one layout table taken from the Division's published corporate file definitions: document number, name, status, filing type, principal address, city, state, ZIP, filing date and registered agent.
  4. Keep active filings with a Florida principal address in ZIP prefix `323`..`325` whose name has, as whole words, a healthcare word (`DENTAL`, `DENTISTRY`, `ORTHO*`, `OPTOMETRY`, `EYE`, `MEDICAL`, `CLINIC`, `CHIROPRACTIC`, `PEDIATRIC`, `DERMATOLOGY`, `VETERINARY`, `ANIMAL HOSPITAL`, `PHYSICAL THERAPY`, `PODIATRY`, `URGENT CARE`) or a credential (`MD`, `DDS`, `DMD`, `OD`, `DVM`, `DO`, `APRN`). `PLLC` and `PA` count only beside one of those, so a law or accounting `PLLC` stays out.
  5. Post items with `source_id: "sunbiz-fl-daily"`, `source_key` `sunbiz:<document number>`, `play_category: "startup"`, the vertical from the matched word, `kind: "company"`, city and ZIP, and signal `entity_formed` dated the filing date with `source_url: null`.
- Refusals: `sunbiz_host_key_mismatch` and `sunbiz_login_failed` stop the run before anything is posted.
- Saved fields: `candidate`, `candidate_signal`, `lead_radar_run` and `lead_radar_source` health for `sunbiz-fl-daily`.
- Effects: new Panhandle practice entities appear under Startups and Pre-Entity within a business day.

### LM-5 Florida licensure drop-in import (FL DOH MQA)

- Inputs: a partner-exported MQA license file (CSV or TSV). Two doors share `parseFlDohLicenses` from `shared/fl-doh-csv.ts`:
  - Studio CLI `node studio/lead-radar/runtime.ts import-fl-doh <file>` (any size), which posts to `POST /jobs/lead-radar/ingest`.
  - Partner upload `POST /api/engine/lead-management/imports/fl-doh` (text body up to 8 MiB), served from Leads → Sources (LM-18).
- Result: the parser keeps rows with ZIP prefix `323`..`325`, an active or clear status, an original issue date within 180 days of `asOf`, and a healthcare profession mapped to a `LeadVertical`. An individual license becomes `associate`. A facility, office or establishment registration becomes `startup`. Each item has `source_key` `fl-doh:<profession>:<license number>` and signal `license_issued` dated the issue date. The upload ingests the kept items in batches of up to 2,000 inside one transaction and answers `{ runs, read, kept, skipped }`. The CLI prints the same counts.
- Refusals: `invalid_csv` (no readable header or an unterminated quote), and `413` from the body limit for an upload over 8 MiB (use the CLI). A file that keeps no rows answers `kept: 0` with no run.
- Saved fields: `candidate`, `candidate_signal`, `lead_radar_run` and `lead_radar_source` health for `fl-doh-licensure`.
- Effects: newly licensed Panhandle clinicians appear under Associate Doctors with their license as provenance.

### LM-6 Ingest matches by NPI and accepts match-only items

- Inputs: any `POST /jobs/lead-radar/ingest` batch (`lead_radar` job) or partner import.
- Result: `candidateMatch` (`engine/lead-management/ingest.ts:157-172`) also matches an existing candidate with the same NPI through `candidate_npi`. An item with `match_only: true` never inserts a candidate and never changes source facts. It only adds signals to its match. Without a match it is skipped and counted.
- Saved fields: unchanged run counters. The JSON receipt adds `items_unmatched` (not saved).
- Effects: PECOS and other corroborating sources attach to the doctor already in the reservoir instead of minting a duplicate.

## Contact enrichment and verification

### LM-7 Practice website endpoints from NPPES

- Inputs: the existing weekly NPPES ZIP (`studio/lead-radar/nppes.ts:275-278`).
- Result: `readNppesZip` also reads the `endpoint_pfile_*.csv` member (excluding the file header member) and joins it by NPI to the kept providers. The first `https://` endpoint that is not a Direct address and not a FHIR or vendor API path becomes `source_row.website_url`. A Direct address sets only `direct_address_present: true` on the signal payload. It is never stored as an email and never used for outreach.
- Saved fields: `candidate.source_row.website_url` (absent when none), through the existing ingest.
- Effects: no-email captures gain a website that LM-8 can check.

### LM-8 Practice website contact check

- Inputs: the Studio daily run calls `runEnrichContacts` from `studio/lead-radar/enrich-contact.ts`. It reads `GET /jobs/lead-radar/enrich/pending?limit=50` (`lead_radar` job), which returns `{ candidates: [{ id, website_url }] }`: unreviewed candidates whose `action_channel` is not `email`, with an `https` `website_url` and no `contact_enriched` signal in the last 90 days.
- Result:
  1. Fetch the homepage and `/contact` on the same origin with `node:https`. HTTPS on port 443 only. A custom `lookup` rejects any private, loopback, link-local, CGNAT, multicast, reserved or v4-mapped address and connects to the address it checked. 5 s timeout. At most 2 redirects, each re-checked and kept on the same registrable domain. Body cap 512 KiB. `text/html` only. `robots.txt` `Disallow` is honored.
  2. Fail closed: a `401`, `403`, `429` or `503`, or a challenge page (CAPTCHA or bot-check markers), skips the candidate with reason `challenge`. It is never retried or worked around.
  3. Collect addresses from `mailto:` links and page text on the website's registrable domain. Drop role local parts (the `verify-email.ts` role list). Keep the first.
  4. Check the address through `verifierFromEnv` (`studio/lead-radar/verify-email.ts:256`).
  5. Post `POST /jobs/lead-radar/enrich` (`lead-radar-enrich.v1`) with `{ candidate_id, email, website_url, found_on_url, check }`. `email` and `check` are `null` when nothing usable was found.
- Engine (`engine/lead-management/enrich.ts`): for each entry, in one transaction, for an unreviewed candidate with no email and an email whose check is not `invalid`, set `source_row = source_row || { email, email_source: "practice_website", email_found_on }` and upsert `candidate_email_check`. Always add a `contact_enriched` signal (source `practice-website`, dated today) whose summary says what was found, so the 90-day window skips the candidate.
- Refusals: `400 invalid_enrichment`. Unknown or reviewed candidates are counted `skipped`.
- Saved fields: `candidate.source_row.email`, `email_source` and `email_found_on`, plus `candidate_email_check` and `candidate_signal`. The stored `action_channel` turns `email` on its own (LM-2).
- Effects: a captured doctor with a public practice email becomes email-ready without manual research.

### LM-9 Verifier mode and enrollment-time verification

- Inputs: `GET /api/engine/lead-management/sources`, `POST /api/engine/lead-management/campaigns/enroll`, and the Studio daily run.
- Result:
  - The sources read adds `verifier: { provider, paid, last_checked_at }` from the newest `candidate_email_check` by `checked_at`. `provider` is one `EMAIL_VERIFIER_PROVIDERS` slug or `null`. It never carries a key or a secret.
  - Each enroll preview row adds `email_status` and `checked_by` (provider slug).
  - `GET /jobs/lead-radar/email-checks/pending?upgrade=enrolled` returns the recipient emails of `draft_batch` and `active` enrollments whose check is only `mx_ok`, newest enrollment first. The Studio calls it only when `verifierFromEnv` returns the paid `HttpApiVerifier`, so enrolled recipients get a paid check before Touch 1 goes out.
  - When `saveEmailChecks` records `invalid` or `role_address` for an address held by an `active` enrollment, it stops that enrollment (`stopped_manual`, `stop_reason = 'email_invalid'`) and cancels its queued sends.
- Saved fields: `candidate_email_check` (existing columns), enrollment status, and send status.
- Effects: Leads → Sources and Leads → Campaigns show "Local mail-server check" or "Paid check: MillionVerifier", and a bad address found after enrollment never sits queued.

## Ask Doc

### LM-10 Ask Doc reservoir search

- Inputs: a partner's Ask Doc turn. Tool `search_lead_reservoir` takes a strict object: `play?`, `vertical?`, `county?`, `state?` (`FL` or `AL`), `action_channel?`, `email_status?`, `since_days?` (1–3650, against `created_at`) and `query?` (up to 100 characters, matched against name, practice and city).
- Result: `searchLeadReservoir(db, input)` in `engine/lead-management/doc-tool.ts` reads unreviewed candidates through the stored columns and returns `{ total, candidates }`. At most `LEAD_RESERVOIR_SEARCH_LIMIT` (25) candidates, newest first, each `{ id, name, practice_name, play_category, vertical, city, county, state, action_channel, email_status, first_seen_at, open_url: "/leads/<id>" }`. No email address or phone number leaves the tool. Registered in `engine/doc-tools.ts` beside `search_territory_radar` with `readOnlyHint: true` through `read(…, { optional: true })`. App-path links are already allowed in answers (`engine/doc-tools.ts:476-492`).
- Saved fields: none. It runs on the read connection.
- Effects: "How many verified dental associates in Okaloosa this quarter?" answers with the count and up to 25 linked profiles.

## Results and warm replies

### LM-11 All-time sequence scorecard

- Inputs: signed-in partner, `GET /api/engine/lead-management/campaigns/scorecard`.
- Result: `lead-campaign-scorecard.v1` covers all partners and all time: `{ sequences: [{ sequence_id, slug, name, totals, touches: [{ step_order, …counts }] }], by_play, by_vertical, by_county, generated_at }`. Counts are `{ enrolled, sent, replied, positive, bounced, promoted, deals_opened }`:
  - `enrolled`: enrollments ever approved.
  - `sent`: sends with `sent_at`, including later bounces.
  - `replied`: enrollments stopped by a human response (`stopped_reply` or `stopped_dnc`). `positive` counts `stopped_reply` only.
  - `bounced`: sends with status `bounced`.
  - `promoted`: enrollments whose prospect became a worked lead after `approved_at`.
  - `deals_opened`: distinct deals created after `approved_at` with the promoted party, or its linked client (`party_role.lead_client_id`), in `deal_party`.
  - A reply, its promotion and its deals belong to the latest touch sent at or before `stopped_at`.
  - Play, vertical and county come from the stored candidate columns. Party-only enrollments group under `unclassified`.
- Saved fields: none.
- Effects: the partners see which play, touch and county turns emails into deals.

### LM-12 Warm replies surface on Home

- Inputs: signed-in partner, `GET /api/engine/home/inbox?view=dashboard&contract=home-inbox.v6`.
- Result: `partnerWarmReplies(userId, 10)` in `engine/lead-management/warm-replies.ts` adds `warm_replies` beside `quiet_follow_ups` (`engine/home-inbox.ts:662-665`). It lists enrollments owned by the partner with status `stopped_reply`, a non-null `party_id`, and `stopped_at` within 30 days, with no activity about that party by the partner after `stopped_at`. Newest first, each `{ enrollment_id, party_id, name, practice_name, replied_at, sequence_name, touch, open_url: "/leads/<party_id>" }`. The preceding App ignores the extra field.
- Saved fields: none. The card leaves Home once the partner logs a call, email or note on the lead.
- Effects: a warm doctor reply never sits unseen.

## Hardening

### LM-13 Reply and bounce race during the send-proof window (F05)

- Inputs: an inbound reply, opt-out or bounce (`stopOutreachOnReplyOrBounce`, `engine/lead-management/campaigns.ts:1062`), and the Studio sent receipt (`recordOutreachReceipt`, `campaigns.ts:868`).
- Result:
  1. In-flight match: besides `sent` sends (`campaigns.ts:1089`), match a `queued` send of an `active` enrollment with `scheduled_for` between `happened_at - 24 hours` and `happened_at + 5 minutes`. The Engine never marks `dispatched` (`studio/mail/lead_outreach.py:104-126`), so a pressed send stays `queued` until its receipt.
  2. A bounce on an in-flight send marks it `bounced` (`failure_reason = 'delivery_failed'`), stops the enrollment `stopped_bounce`, cancels the other queued sends, marks the email `invalid`, and counts toward the 2-bounce/24 h breaker.
  3. A reply or opt-out on an in-flight send stops the enrollment and cancels its other queued sends, but leaves the matched send `queued` so its receipt can still land. The reply promotes as in Batch 1.
  4. A `sent` receipt on a send already `bounced` saves `sent_at` and `sent_item_id`, keeps `bounced`, and answers `{ status: "bounced", replayed: false }`, never `409 send_already_decided`.
  5. After a `sent` receipt, the Engine reads inbound `email` rows saved at or after `sent_at - 5 minutes` (at most 20) whose sender is the recipient, or which read as a bounce naming the recipient (`outreachResponse` on the stored sender, subject and authored text). It applies the same stop as steps 2–3. Both doors run under the owner lock.
- Saved fields: existing send and enrollment statuses, `candidate_email_check`, `lead_outreach_control.paused`.
- Effects: an instant bounce always marks `bounced` and can trip the breaker. A doctor who replies within the window never gets Touch 2.

### LM-14 One CoStar parser (F06)

- Inputs: CLI `runtime.ts import-costar <file>` and upload `POST /api/engine/lead-management/imports/costar`.
- Result: both call `parseCoStar` from `shared/costar-csv.ts`. `engine/lead-management/hub.ts` drops `csvRecords`, `parseCoStar` and their helpers (`hub.ts:352-593`). The old Studio CoStar CSV parser is deleted, and `nppes.ts` reads CSV through `shared/csv.ts`. Rules: `source_key` is `costar:<id>` from the first ID column, or else `costar:<name>|<address>|<suite>|<zip>` slugs. A row missing a name or with an unreadable lease date is skipped and counted. A file-level fault refuses `invalid_csv`. `source_row` keeps the Engine's Batch 1 shape plus `contact_name`.
- Saved fields: unchanged ingest.
- Effects: one synthetic file gives byte-identical items through both doors (tested), so a CLI import and a browser upload dedupe to the same candidate.

### LM-15 Indexed reservoir reads (F08)

- Inputs: `GET /api/engine/lead-management/categories` and `/candidates`.
- Result: categories run as one grouped query over the stored columns (`status = 'unreviewed'`), joined to `candidate_email_check` through the existing `candidate_email` index. Candidates filter in SQL (play, vertical, channel, email status, county, state, lease window from `estimated_lease_on`, `q`) with keyset paging on `id`, limit 50. Response shapes stay `lead-hub-categories.v1` and the Batch 1 candidate row. `classifyCandidate` keeps only `email`, `phone`, `practice_name` and `lease_bucket`. Hub, profile, campaign audience and Doc search read play, vertical, channel and place from the columns. The Batch 1 classifier cases in `classify.test.ts` run against the SQL functions.
- Saved fields: none.
- Effects: neither read scans the reservoir in JavaScript (`hub.ts:54-75,138-184`).

### LM-16 One partner holds a prospect at a time

- Inputs: `POST /api/engine/lead-management/campaigns/enroll` and `/approve-batch`.
- Result: enroll takes the per-recipient advisory locks that approve already uses (`campaigns.ts:680-684`). It first retires the caller's own earlier drafts for the same candidates or emails, and any partner's drafts older than 24 hours (`stopped_manual`, `draft_superseded`). It then excludes recipients still held by another partner with reason `held_by_partner` and that partner's first name. A concurrent unique violation refuses `409 held_by_partner`. Approving a batch whose drafts were all superseded refuses `409 batch_superseded`. Candidate rows gain `enrolled_by: { first_name, status: "draft" | "active" } | null`. `GET /profile/:id?contract=lead-profile.v2` returns `lead-profile.v2` with the same field, and without the parameter stays `lead-profile.v1` for the preceding App, whose profile schema is strict (`app/src/ui/lead-management/client.ts:53`).
- Saved fields: enrollment `status` and `stop_reason` on superseded drafts. The LM-2 indexes enforce the hold.
- Effects: Joe and Dell can never both email the same doctor.

### LM-17 Second partner outbox setup guide

- Inputs: documentation only. The Studio mail config already accepts owner `dell` (`studio/mail/__main__.py:56`) and asks for separate state paths per partner (`studio/mail/README.md:11`).
- Result: `studio/mail/README.md` gains a "Second partner mailbox" section: a separate config file with `owner: "dell"`, a separate state and `send_state`, separately labeled rendered plists (`com.doctorcre.outlook-intake-dell`, `com.doctorcre.outlook-outbox-dell`) from the same templates, verification with `launchctl print`, and rollback that boots out only the Dell labels. Joe's installed labels and state stay untouched. Nothing sends from Dell's mailbox until Dell approves a batch. `studio/lead-radar/README.md` gains the daily agent, the Sunbiz env names, the FL DOH command and a pointer to that section.
- Saved fields: none.
- Effects: Dell's mailbox can be switched on without touching Joe's outbox.

## App

### LM-18 Leads → Sources

- Inputs: `GET /sources` (LM-9) and `POST /imports/fl-doh` (LM-5).
- Result: source health rows for Medicare Enrollment (quarterly), Sunbiz Formations (daily), Florida Licensure (drop-in) and Practice Website Check (daily), beside NPPES and CoStar. A "Import Florida licensure file" drop zone shows read, kept and skipped counts. A verifier panel shows "Local mail-server check" or "Paid check: <provider>" with the last check time.
- Saved fields: none in the App.
- Effects: partners see every capture lane and the active check mode in one tab.

### LM-19 Leads → Campaigns

- Inputs: `GET /campaigns/scorecard` (LM-11), enroll preview (LM-9, LM-16), `GET /sources` verifier.
- Result: a Scorecard section in `scorecard-view.tsx` with one table per sequence (Touch 1, 2 and 3 rows: Sent, Replied, Positive, Bounced, Promoted, Deals opened) and Play, Vertical and County breakdowns. The verifier banner shows the active mode. Each enroll preview row shows "Verified (paid)", "Mail server OK" or "Unverified". An excluded `held_by_partner` row shows "Held by <first name>".
- Saved fields: none in the App.
- Effects: partners see results before approving the next batch.

### LM-20 Categories and Profile show who holds a prospect

- Inputs: candidate rows and `lead-profile.v2` (LM-16).
- Result: Categories rows and the Profile header show "Enrolled by <first name>" or "Draft by <first name>". The Profile page requests `contract=lead-profile.v2`.
- Saved fields: none.
- Effects: a partner sees a hold before trying to enroll.

### LM-21 Home → Today warm reply card

- Inputs: `warm_replies` (LM-12).
- Result: `dashboard-read.ts` parses `warm_replies` like `quiet_follow_ups`. `move-queue.ts` adds a `warm_reply` move in the Today group titled "Warm reply from <name>", with facts for sequence, touch and reply time, and **Open** to `/leads/<party_id>`. `docs/screens/home-inbox.md` and `docs/screens/leads.md` describe the new cards and tabs.
- Saved fields: none.
- Effects: the partner opens the lead profile from Today in one tap.

## Access boundaries

| Door                            | Caller                                                                     | Reads                                                                   | Writes                                                |
| ------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------- |
| `/jobs/lead-radar/*`            | Mac Studio collector (`JOBS_ACCESS_AUD`, `Engine-Job: lead_radar`)         | sources, pending email checks, pending enrichment                       | runs, candidates, signals, email checks, enrichment   |
| `/jobs/lead-outreach/*`         | Mac Studio Outlook outbox (`Engine-Job: lead_outreach`, `Engine-For-User`) | due sends                                                               | send receipts, in-flight bounce and reply stops       |
| `/api/engine/lead-management/*` | Signed-in partner (`userStamp`)                                            | categories, candidates, profile v1/v2, sources with verifier, scorecard | CoStar and FL DOH imports, enroll with holds, approve |
| `/api/engine/home/inbox`        | Signed-in partner                                                          | warm replies                                                            | none                                                  |
| Ask Doc `search_lead_reservoir` | Signed-in partner's Doc turn                                               | unreviewed reservoir summaries                                          | none                                                  |
