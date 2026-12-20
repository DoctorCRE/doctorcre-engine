# Flows

Steps `LM-1`..`LM-18`. Every shared vocabulary, play taxonomy, vertical taxonomy, verification state, sequence shape, and wire contract lives once in `shared/lead-management.ts` (`LM-1`) and is imported by the Engine, the App, and the Studio collector. All timestamps on the wire are UTC ISO-8601; business-hours scheduling uses `America/Chicago` wall time. All examples are synthetic.

## Shared vocabulary and schema (`LM-1`..`LM-2`)

### LM-1 Shared lead management contracts (`shared/lead-management.ts`)

- **`LeadPlayCategory`** (display order for top-level Category Tiles):
  1. `lease_renewal` — "Lease Renewals (<24 mo)" (sub-buckets: `0_12m`, `12_24m`, `24_36m`, `past_due`; candidates without email carry `action_channel: "walk_in"`).
  2. `associate` — "Associate Doctors" (drills into nested `LeadVertical` tiles).
  3. `startup` — "Startups & Pre-Entity" (new formations, weekly NPPES orgs, corroborated pre-entity watch).
  4. `expansion` — "Additional Location & Expansion" (Sunbiz-confirmed practice owners, owner-occupiers, national accounts).
  5. `relocating` — "Relocating Doctors" (out-of-state doctors moving into territory).
  6. `transition` — "Practice Transitions & Exits" (practices ripe for sale, post-sale founders, winding down).
  7. `unclassified` — "Solo & General Reservoir" (unconfirmed solo practitioners and unclassified providers).
- **`LeadVertical`** (nested tiles under Associate Doctors and universal filter):
  `dental`, `medical`, `aprn`, `optometry`, `chiropractic`, `therapy`, `behavioral`, `podiatry`, `veterinary`, `other`.
- **`ActionChannel`**: `"email"` (verified/eligible email available), `"walk_in"` (in-person office cold-call candidate — default for `lease_renewal` with no email), `"research"` (needs contact enrichment). Never `"cold_phone"` for outbound doctors.
- **`EmailCheckStatus`**: `"unverified" | "mx_ok" | "verified" | "role_address" | "invalid"`.
- **`OutreachSendStatus`**: `"queued" | "dispatched" | "sent" | "failed" | "cancelled" | "bounced"`.
- **Constants**: `OUTREACH_WEEK1_CAP = 5`, `OUTREACH_DEFAULT_CAP = 10`, `OUTREACH_HARD_CAP = 15`, `OUTREACH_GAP_MIN_MINUTES = 22`, `OUTREACH_GAP_MAX_MINUTES = 58`, `OUTREACH_BOUNCE_CIRCUIT_BREAKER = 2`, `LEAD_RADAR_BATCH_LIMIT = 2000`.
- **Schema versions**: `lead-radar-ingest.v1`, `lead-hub-categories.v1`, `lead-profile.v1`, `lead-campaigns.v1`, `lead-outreach-due.v1`, `lead-sops.v1`.

### LM-2 Database migration (`schema/add-lead-management.sql` + `schema/next.sql`)

- Registers job slugs `'lead_radar'` ("Lead radar capture") and `'lead_outreach'` ("Lead outreach automation") in `next.job`.
- Keeps `next.candidate` and its 9,938 existing rows intact; adds expression indexes on `(status, source)` and email/segment lookup keys, plus updates `candidate_review()` so `lead_outreach` acting for a sponsoring partner (`changed_for_user_id is not null`) may promote a candidate on verified positive reply (preserving human-only constraint for un-sponsored jobs).
- Creates normalized tables in `next`:
  - `lead_radar_source` (`id`, `name`, `adapter`, `enabled`, `cadence`, `last_run_id`, `last_status`, `last_ok_at`, `items_last_run`) seeded with `nppes-weekly`, `costar-lease-csv`, and placeholder Wave 1b/2 sources (`pecos-quarterly` disabled, `fl-doh-licensure` disabled).
  - `lead_radar_run` (`id`, `run_key` unique, `source_id`, `request_sha256`, `started_at`, `finished_at`, `items_new`, `items_updated`, `signals_added`).
  - `candidate_signal` (`id`, `candidate_id` fk `candidate`, `source_id`, `signal_kind`, `signal_date`, `summary`, `source_url`, `payload`, unique `(candidate_id, source_id, signal_kind, signal_date)`).
  - `candidate_email_check` (`email` pk lowercase, `status`, `provider`, `checked_at`, `mx_host`, `reason`).
  - `lead_sequence` (`id`, `slug` unique, `name`, `play_category`, `vertical`, `description`, `active`, `updated_at`) + `lead_sequence_step` (`id`, `sequence_id`, `step_order`, `delay_days`, `subject_template`, `body_template`, `offer_label`), seeded with 5 default play-specific sequences (Dental/Opto Associates, Medical/APRN Associates, Practice Owners 2nd Location, Practice Transitions/Exits, Startups/New Formations).
  - `lead_sequence_enrollment` (`id`, `sequence_id`, `candidate_id`, `party_id`, `owner_user_id`, `recipient_email`, `status` in `draft_batch|active|paused|completed|stopped_reply|stopped_bounce|stopped_dnc|stopped_manual`, `approved_by_user_id`, `approved_at`, `batch_id`, `stop_reason`, `stopped_at`).
  - `lead_outreach_send` (`id`, `enrollment_id`, `step_order`, `owner_user_id`, `recipient_email`, `subject`, `body`, `scheduled_for`, `status`, `sent_at`, `sent_item_id`, `sent_message_id`, `failure_reason`, `body_sha256`, `personalized_at`).
  - `lead_outreach_control` (`owner_user_id` pk, `daily_cap` check `0..15`, `paused` bool, `allow_mx_only` bool, `pause_reason`, `updated_at`) — per-partner cap and instant global/partner kill switch.
  - `lead_walkin_log` (`id`, `candidate_id`, `party_id`, `owner_user_id`, `visited_at`, `staff_contact_name`, `outcome` in `spoke_staff|met_office_mgr|met_doctor|left_materials|not_interested|wrong_address`, `notes`, `next_visit_on`).
- Grants `select` to `engine_reader` and scoped `select/insert/update` to `engine`; attaches `stamp_change` and `record_change` triggers to all partner-mutable tables.

## Deterministic Classification & Capture (`LM-3`..`LM-6`)

### LM-3 Deterministic Play, Vertical & Walk-In classifier (`engine/lead-management/classify.ts`)

- Pure function `classifyCandidate(row)` maps every `next.candidate` row (both legacy `source_row.pool` fields from the 9,938-row copy and freshly captured rows) into `{ play_category, vertical, action_channel, county, state, city, email, phone, practice_name, lease_bucket }`.
- Normalizes vertical synonyms (e.g., `APRN` / `Nurse Practitioner` / `Advanced Practice Registered Nurse` -> `aprn`; `Medical Doctor` / `Osteopathic Physician` -> `medical`; `Mental Health Counselor` / `Clinical Social Worker` -> `behavioral`; `Physical Therapist` / `Occupational Therapist` -> `therapy`).
- Normalizes segment strings (including hyphen vs em-dash variants on `NEW ENTITY`).
- **Walk-In rule (`D-2`):** Any `lease_renewal` candidate (or `owner-occupier` / `institutional`) with no usable email receives `action_channel = "walk_in"` so partners work it as an in-person office cold-call loop instead of phoning the front desk.

### LM-4 Studio Weekly NPPES collector (`studio/lead-radar/nppes.ts`)

- Runs weekly Sunday 20:30 Central (`com.doctorcre.lead-radar-weekly.plist`), fetching the public CMS NPPES weekly dissemination index (`https://download.cms.gov/nppes/NPI_Files.html`), selecting the newest available weekly zip within a 21-day tolerance (fixing the old `lead_signals.py` 8-day false-stale failure), streaming the zip in memory without keeping raw PII on disk, filtering to FL Panhandle + South Alabama territory ZIP prefixes (`323, 324, 325, 363, 364, 365, 366`) and counties (including Mobile, Baldwin, Houston AL!), excluding hospitals/DME/home-health/transport taxonomies, and emitting normalized candidates (`startup` for new Type-2 orgs, `associate` / `unclassified` for new Type-1 individuals) + `candidate_signal` rows.

### LM-5 Studio CoStar / MLS Lease-Event CSV importer (`shared/costar-csv.ts`)

- Deterministic CLI command (`node studio/lead-radar/runtime.ts import-costar <file.csv>`) and Engine partner upload endpoint (`POST /api/engine/lead-management/imports/costar`) that parses CoStar/Crexi/MLS exports, computes `estimated_lease_on` (month precision `YYYY-MM-01`) + explicit `lease_estimate_source` ("CoStar lease-event estimate, month precision"), classifies T1/T2/T3 lease events, owner-occupiers, and institutional tenants, dedupes against existing `next.candidate` and `next.party` / `active_do_not_contact`, and tags no-email rows as `action_channel = "walk_in"`.

### LM-6 Pluggable email verification (`studio/lead-radar/verify-email.ts` + `POST /jobs/lead-radar/email-checks`)

- Clean `EmailVerifier` interface with two built-in implementations:
  1. `LocalMxVerifier` (always active, zero API key): validates RFC 5322 syntax, rejects disposable domains and role addresses (`info@`, `admin@`, `billing@`, `frontdesk@`, `office@` -> `role_address`), performs DNS MX lookup (`dns.resolveMx`), and marks passing addresses `mx_ok`.
  2. `HttpApiVerifier` (activated when `EMAIL_VERIFY_PROVIDER` + `EMAIL_VERIFY_API_KEY` are set in Studio env; supports MillionVerifier / NeverBounce / ZeroBounce JSON response mapping -> `verified` / `invalid` / `role_address`).
- Posts results in batches to `POST /jobs/lead-radar/email-checks`, persisting `candidate_email_check` rows so the Leads Hub and Campaign Enroll screen show live verification badges.

### LM-7 Lead Radar Engine ingest (`engine/lead-management/ingest.ts` + `jobs.ts`)

- `GET /jobs/lead-radar/sources` returns enabled sources and territory config.
- `POST /jobs/lead-radar/ingest` (behind `JOBS_ACCESS_AUD`, `Engine-Job: lead_radar`) validates with `shared/lead-management.ts` Zod schema, enforces idempotent `run_key` + `request_sha256` replay protection (`replayed: true` or `409 run_conflict`), upserts `candidate` on `(source, source_key)` without overwriting promoted/declined rows, inserts `candidate_signal` rows, marks DNC/existing-party matches as `suppressed` with explicit reason (never deleting), and updates `lead_radar_source` health.

## Partner Hub, Profiles & Walk-In Flows (`LM-8`..`LM-11`)

### LM-8 Category Tiles & Reservoir Explorer (`GET /api/engine/lead-management/categories` + `/candidates`)

- `GET /api/engine/lead-management/categories` aggregates all unreviewed `next.candidate` rows via `classifyCandidate` + `candidate_email_check` into:
  - Top-level Play Tiles (with `total`, `email_ready`, `verified_email`, `walk_in`, `in_sequence`, and `lease_24m` counts).
  - Nested **Associate Doctors → Vertical Sub-Tiles** (Dental, Medical, APRN, Optometry, Chiropractic, PT/OT, Behavioral, Podiatry, Veterinary, Other).
- `GET /api/engine/lead-management/candidates` supports filtering by `play`, `vertical`, `action_channel` (`email` / `walk_in` / `research`), `email_status`, `county`, `state`, `lease_window`, `q` search, and cursor pagination (limit 50).

### LM-9 Unified Lead Profile (`GET /api/engine/lead-management/profile/:id`)

- Accepts either a `candidate.id` or a `party.id` (worked lead); if given a promoted `candidate.id`, transparently resolves its `promoted_party_id` so old links never break.
- Returns one structured profile payload:
  - **Identity & Bio**: name, practice, play category, vertical, county/city/state, license/NPI/specialty facts, estimated lease date + source.
  - **Contact & Reachability**: email(s) with `EmailCheckStatus` badge, phone(s), address, `action_channel` (`email` / `walk_in` / `research`), DNC status.
  - **Provenance**: source lane, `first_seen_at`, raw corroborating `candidate_signal` list, and promotion decision record.
  - **Corridor Context**: up to 3 recent `next.territory_radar_item` development signals in the same market/corridor (read-only).
  - **Full Chronological Timeline**: merged stream of worked-lead `activity` rows (emails, notes, calls), `lead_outreach_send` rows (queued/sent/replied/bounced), `lead_walkin_log` visits (staff name, outcome, next visit date), and marketing inquiries.

### LM-10 Human Actions: Claim/Promote, Decline & Log Walk-In (`POST /api/engine/lead-management/candidates/:id/promote`)

- `POST /candidates/:id/promote`: inside one partner-stamped transaction, creates `party` + `party_email` + `party_phone` + `party_role (role='lead', stage='new', owner_user_id=partner, estimated_lease_on, lease_estimate_source)` and updates `candidate.status = 'promoted'`, `promoted_party_id`. Idempotent if already promoted.
- `POST /candidates/:id/decline`: marks `candidate.status = 'declined'` with required `reason`.
- `POST /walk-ins`: logs an in-person office visit (`staff_contact_name`, `outcome`, `notes`, optional `next_visit_on`) on a candidate or worked lead, and optionally promotes to Worked Lead if the doctor engaged.

### LM-11 Embedded Inbound & Walk-In SOPs (`GET /api/engine/lead-management/sops`)

- Serves structured, versioned SOP content directly into Leads → SOPs:
  1. **5-Minute Inbound Speed-to-Lead Decision Tree** (timezone check ET/CT, 8am–8pm window, callback scripts by source & offer, manual SMS opt-in rule under FL Stat. 501.059 / 47 CFR 64.1200, 14-day inbound cadence, post-Day-14 horizon table).
  2. **Walk-In Cold-Call Playbook** (1–2 visit staff/office-manager cadence for no-email lease renewal targets, leave-behind checklist, corridor loop planning).
  3. **Outbound Email Guardrails** (plain-text 1-to-1 rules, no clinical health phrasing in subject lines, opt-out handling).

## Nurture Campaigns & Staggered Outlook Outreach (`LM-12`..`LM-16`)

### LM-12 Editable Play Sequences (`GET/POST /api/engine/lead-management/sequences`)

- Lists all seeded play sequences and their steps (`delay_days`, `subject_template`, `body_template`, `offer_label`) with token preview (`{{first_name}}`, `{{last_name}}`, `{{practice_name}}`, `{{city}}`, `{{corridor_signal}}`, `{{partner_name}}`).
- Partners can edit template copy and step delays; edits apply to newly queued sends without mutating already-sent history.
- Every touch is rendered as plain text for Outlook before preview, fingerprinting and storage: all-caps license-list names, cities and practice names read in title case with credentials and state codes kept, markdown asterisks are dropped, and a `Best regards` sign-off naming the sending partner is removed because Outlook adds the partner's signature.

### LM-13 Batch Enrollment, One-Tap Approval & Staggered Jitter Scheduler (`POST /api/engine/lead-management/campaigns/enroll` + `/approve-batch`)

- Partner selects a Play/Vertical slice (e.g., 25–50 verified Dental/Optometry Associates or Practice Owners in Escambia/Santa Rosa/Okaloosa) and previews the exact personalized Touch 1–4 messages.
- Enrollment, approval, the due queue and the final mail policy read check active person and current firm restrictions, prospect suppressions for `do_not_contact` and `stopped_dnc` opt-outs. An address stop survives promotion and covers other addresses of the identified party. A shared inbox alone does not identify a party.
- Also excludes any recipient matching an existing active `lead_sequence_enrollment` and addresses marked `invalid`, `role_address` or `unverified`.
- Partner clicks **Approve Batch** once:
  - Marks enrollments `active` with `approved_by_user_id` and `approved_at`.
  - Pure scheduler `scheduleStaggeredSends({ sends, dailyCap, startAt, timeZone: "America/Chicago" })` assigns exact UTC `scheduled_for` instants obeying:
    - Max `daily_cap` sends/day per partner (default 5 in Week 1, configurable up to hard cap 15).
    - Mon–Fri only, inside `07:45–11:15` and `13:30–21:00` Central.
    - Deterministic-seeded pseudo-random jitter of 22–58 minutes between consecutive sends (never round `:00/:30` clocks).
    - Follow-up touches (`step_order > 1`) are scheduled `delay_days` after Touch 1 (14 days for Touch 2 and 30 days for Touch 3 in every seeded sequence, then stop, per the 2026-12-20 owner ruling, #3788) and automatically cancelled if any prior step triggers reply/bounce/DNC. Under the 2026-12-20 owner ruling (#3774), follow-up touches stay `queued` and are held from dispatch until they can be sent as a threaded reply in the original conversation.

### LM-14 Outreach Control & Kill Switch (`POST /api/engine/lead-management/outreach/control`)

- Partner can update their `daily_cap` (`0..15`), toggle `allow_mx_only`, or hit **Pause All Outbound** (`paused = true`).
- When paused, `GET /jobs/lead-outreach/due` returns an empty list immediately.

### LM-15 Studio Staggered Outlook Dispatcher (`studio/mail/lead_outreach.py` + `studio/mail/outbox.py`)

- Preview binds the sender, template version, original recipients and complete message fingerprint to the enrollment IDs. The Engine checks the current addresses at approval, even for an older App that omits the fingerprint. Partners must preview older pending drafts again. Completed approvals still replay.
- Inside the existing `com.doctorcre.outlook-outbox` sweep loop (`studio/mail/outbox.py:sweep`), calls `sweep_lead_outreach(...)`:
  1. Fetches `GET /jobs/lead-outreach/due?owner=<slug>&limit=3` (`Engine-Job: lead_outreach`, `Engine-For-User: <owner>`). Under the 2026-12-20 owner ruling (#3774), only Touch 1 (`step_order = 1`) is released as a new email; follow-ups stay `queued` on hold until threaded reply sending exists.
  2. For each due send (`scheduled_for <= now`), calls `POST /jobs/mail-contact-policy` with `[recipient_email]` — if `blocked: true`, aborts and posts `status: "cancelled", reason: "do_not_contact"`.
  3. Checks Outlook Sent folder snapshot for an existing message with the same `(recipient, normalized_subject)` within the last 24h so a crash can never double-send.
  4. Dispatches plain-text 1-to-1 email through the existing `press_outlook()` AppleScript sender (`studio/mail/outlook.py:247`), verifies the Sent item, and posts `POST /jobs/lead-outreach/sends/:id/receipt` with `status: "sent"`, `sent_item_id`, `sent_at`, `body_sha256` and, when Outlook has one, `sent_message_id` (the touch's Message-ID without angle brackets). A replay may add a missing Message-ID and is refused `409 send_message_id_changed` if it names a different one.
  5. Engine records the receipt, writes a matching `activity` row on promoted leads (or timeline entry on candidates), and advances sequence metrics.

### LM-16 Automatic Reply, Opt-Out & Bounce Auto-Stop (`engine/leads/email-intake.ts` + `campaigns.ts`)

- Whenever `engine/leads/email-intake.ts` records an inbound email from a sender address matching an `active` `lead_sequence_enrollment`:
  - **Bounce / NDR detection** (Mailer-Daemon / postmaster / `550 5.1.1` / undeliverable): sets enrollment `stopped_bounce`, cancels all remaining queued `lead_outreach_send` rows, marks `candidate_email_check.status = 'invalid'`, and trips the **2-bounce / 24h circuit breaker** (auto-pausing `lead_outreach_control.paused = true` with `pause_reason = 'bounce_circuit_breaker'`).
  - **Opt-out detection** (`unsubscribe`, `stop`, `remove me`, `not interested`): sets enrollment `stopped_dnc`, cancels queued sends, and flags for DNC confirmation.
  - **Human reply**: sets enrollment `stopped_reply`, cancels all remaining queued sends, and promotes the candidate (per `Q-2`) into a Worked Lead in `Engaged` owned by the sending partner so it surfaces immediately on the Kanban board.

## App Workspace & Lead Profile UI (`LM-17`..`LM-18`)

### LM-17 Five-Tab Leads Hub (`app/leads.html` + `app/src/ui/lead-management/*`)

- Adds a clean segmented tab strip in the Leads header: **Categories · Board · Campaigns · SOPs · Sources**.
- **Board** renders the existing five-lane no-scroll Kanban board and reading pane untouched (defaulting to `/leads?tab=board` or `/leads` seamlessly).
- **Categories** renders Clients-style Play Tiles (with Associate Doctors drilling into nested Vertical Sub-Tiles and Lease Renewals highlighting Walk-In Candidates), opening a scrollable grouped table with Claim / Enroll / Log Walk-In / Decline actions and clicking any row to open `/leads/:id`.
- **Campaigns** renders editable play sequences, Batch Enrollment wizard with preview + one-tap **Approve Batch**, Today's staggered 5–10/day send queue, live Sent/Replied/Bounced/Auto-Stopped counters, and the **Pause All Outbound** kill switch.
- **SOPs** renders the interactive 5-Minute Inbound Speed-to-Lead decision tree, scripts, compliance rules, and Walk-In playbook.
- **Sources** renders Wave 1 source health (Weekly NPPES, CoStar CSV upload dropzone, email verification counts, and recent run receipts).

### LM-18 Dedicated Lead Profile Page (`app/lead-profile.html` + `app/src/ui/js/routes.ts`)

- Registers `/leads/:id` -> `lead-profile.html` (gated under `/leads`), bundled via `ui-lead-profile` in `app/scripts/ui-bundle.ts`.
- Displays the full unified profile from `LM-9`: header & action bar (Claim, Enroll in Sequence, Log Walk-In, Convert to Deal, Mark DNC), Bio & Lease Window card, Contact & Email Verification badges, Sourcing Provenance card, nearby Territory Radar signals, and the complete chronological touch/email/walk-in timeline.

## Access boundaries

| Door                            | Caller                                                                                        | Reads                                                                            | Writes                                                                                                |
| ------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `/jobs/lead-radar/*`            | Mac Studio collector (`JOBS_ACCESS_AUD`, `Engine-Job: lead_radar`)                            | sources, territory config                                                        | runs, candidates, candidate signals, email checks, source health                                      |
| `/jobs/lead-outreach/*`         | Mac Studio Outlook outbox (`JOBS_ACCESS_AUD`, `Engine-Job: lead_outreach`, `Engine-For-User`) | due sends, pause state                                                           | send receipts, bounce/cancel states                                                                   |
| `/api/engine/lead-management/*` | Signed-in partner (`userStamp`)                                                               | categories, candidates, profiles, sequences, outreach queue, SOPs, source health | promote, decline, walk-ins, sequence edits, batch enroll/approve, outreach control, CoStar CSV import |
