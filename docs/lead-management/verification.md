# Verification

All verification runs hermetically with synthetic fixtures (zero real client/doctor PII, zero live network calls in tests, zero real emails sent in tests).

## Automated test coverage

1. **Database & schema constraints (`engine/lead-management/schema.test.ts`):**
   - Applies `schema/add-lead-management.sql` on a fresh test Postgres instance.
   - Proves `lead_outreach_control.daily_cap` rejects values `< 0` or `> 15`.
   - Proves `lead_radar_run` enforces `run_key` idempotency and rejects mismatched `request_sha256`.
   - Proves `candidate_review` still blocks un-sponsored background jobs from promoting/declining while allowing human partners and partner-sponsored `lead_outreach` reply promotions.
   - Proves `engine_reader` has read-only access and cannot mutate any new table.
2. **Classifier & Walk-In routing (`engine/lead-management/classify.test.ts`):**
   - Synthetic candidates across all 7 plays and 9 verticals normalize cleanly (including hyphen vs em-dash segment variants and APRN/MD/PT/behavioral synonyms).
   - Lease-renewal candidate with phone only and no email classifies as `play_category = "lease_renewal"` and `action_channel = "walk_in"` (never cold phone).
   - Out-of-state relocating doctor classifies as `play_category = "relocating"`.
3. **Studio collectors & email verifier (`studio/lead-radar/collector.test.ts` via `engine/lead-management/studio-collector.test.ts`):**
   - Synthetic CMS NPPES weekly HTML index + zip fixture covers both Florida Panhandle and South Alabama counties, skips excluded hospital/DME taxonomies, and tolerates a 12-day-old weekly file without false-stale failure.
   - Synthetic CoStar CSV fixture parses month-precision `estimated_lease_on`, sets explicit estimate source, and tags no-email rows as `walk_in`.
   - Synthetic `LocalMxVerifier` + stub `HttpApiVerifier` classify valid, invalid syntax, disposable, role address (`info@`), `mx_ok`, and `verified` accurately.
4. **Staggered scheduler, DNC gate, kill switch & bounce circuit breaker (`engine/lead-management/campaigns.test.ts` + `studio/mail/tests/test_lead_outreach.py`):**
   - Enrolling 12 verified candidates with `daily_cap = 5` schedules 5 sends on Day 1, 5 on Day 2, and 2 on Day 3, all inside Mon–Fri 07:45–11:15 / 13:30–16:15 Central with 22–58 minute gaps and zero round `:00/:30` timestamps.
   - Recipient in `active_do_not_contact` is blocked at enrollment AND double-checked via `/jobs/mail-contact-policy` at Studio dispatch.
   - Enabling `paused = true` immediately causes `/jobs/lead-outreach/due` to return `[]`.
   - Inbound human reply stops remaining touches and promotes candidate to `Engaged` owned by the sending partner.
   - Two bounce/NDR messages within 24 hours auto-pause outbound (`bounce_circuit_breaker`) and mark those emails `invalid`.
   - Studio `sweep_lead_outreach` uses fake `press_outlook`, skips duplicate Sent items within 24h, and posts exact `sent` receipt.
5. **App Hub & Profile UI (`app/src/ui/lead-management/lead-management.test.ts` + `npm --prefix app run check:static && npm --prefix app run check:unit`):**
   - Renders Play Tiles including Relocating Doctors and Associate Doctors nested Vertical Sub-Tiles.
   - Preserves the existing 5-lane Kanban Board tab without breaking existing Leads browser/unit checks.
   - Renders dedicated `/leads/:id` Lead Profile with provenance, verification badge, walk-in log form, and timeline.
   - Renders interactive Inbound 5-Minute SOP tree and Campaign Batch Approval + Pause Kill Switch.

## Synthetic end-to-end replay scenario (Gate 2)

1. Seed synthetic DB with 15 reservoir candidates (6 Dental/Optometry Associates with emails, 3 Lease Renewals with no email, 2 Practice Owners with emails, 2 Relocating Doctors, 1 DNC match, 1 invalid email) + 2 Territory Radar items in Pensacola.
2. Run Studio Weekly NPPES ingest on synthetic fixture covering Mobile, AL and Pensacola, FL -> verify 2 new candidates ingested, 1 hospital excluded, source health `ok`.
3. Run CoStar CSV import on synthetic fixture -> verify month-precision `estimated_lease_on` and `action_channel = "walk_in"` on no-email rows.
4. Run Email Verification pass -> verify `invalid` and `role_address` flagged, `mx_ok` / `verified` recorded.
5. Open Leads → Categories -> verify tile counts, drill into Associate Doctors → Dental, open a Lead Profile (`/leads/:id`) showing provenance + nearby Territory Radar item.
6. Open Lease Renewals -> log a Walk-In cold call ("Spoke with office manager, scheduled follow-up visit in 14 days") -> verify timeline updated.
7. Enroll 6 verified Associates into the Associate Startup sequence with `daily_cap = 5`, click **Approve Batch** -> verify 5 sends scheduled Day 1 (jittered 22–58 min in business hours) and 1 on Day 2, and DNC/invalid excluded.
8. Run Studio `sweep_lead_outreach` with fake Outlook sender -> verify due sends dispatched, receipts saved, and Sent dedupe prevents replay.
9. Inject synthetic inbound reply from Candidate #1 -> verify remaining touches cancelled (`stopped_reply`) and Candidate #1 promoted to Worked Lead (`Engaged`).
10. Inject 2 synthetic bounce NDRs -> verify bounce circuit breaker trips `paused = true` and `/jobs/lead-outreach/due` returns empty.

## Whole-batch repository checks (Gate 3)

- `npm run check` (Biome lint, Knip dead-code, code-probe diff, TypeScript types, Engine unit & DB tests, Cloudflare Worker dry-run build, App static & unit checks).
- `uv run --with pypdf --with websockets==16.0 python3 -B -m unittest discover -s studio/mail/tests -v`.
