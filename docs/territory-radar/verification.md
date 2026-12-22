# Verification

## How to verify the drawing

1. Run the [source inventory](current-state.md#source-inventory) from the repository root: 44 probes, exit 0.
2. Run the three negative controls on modified copies with `DRAWING=<copy>`: each exits 1 as drawn.
3. Run the plan checks below on `foreman-plan.yaml` and `slices.yaml`.
4. Load `replay-fixture.json` through `fixture_events` of `.claude/skills/verify-engine/replay.py` as tracked at `base`.
5. Render `views/*.mmd` with `@mermaid-js/mermaid-cli@11.4.2` (`layout: "elk"`, `htmlLabels: false`) and confirm zero node or label overlaps, zero connectors through nodes, and zero connector crossings.

## Gate 1 probe record

Run on 2026-12-07 against `750d4e2597b5071dc2f620d02e1348f74b55db4d`.

Base run:

```console
K-quiet-window present (expected present) engine/worker-entry.ts
K-chicago-clock present (expected present) engine/worker-entry.ts
K-morning-step present (expected present) engine/worker-entry.ts
K-sweeps-branch present (expected present) engine/worker-entry.ts
K-cron-minute present (expected present) wrangler.jsonc
K-staging-no-cron present (expected present) wrangler.jsonc
K-portal-mail present (expected present) wrangler.jsonc
K-portal-sender present (expected present) wrangler.jsonc
K-send-email-type present (expected present) engine/client-portal/notices.ts
K-claim-before-send present (expected present) engine/client-portal/notices.ts
K-party-email-read present (expected present) engine/client-portal/notices.ts
K-jobs-door present (expected present) engine/worker.ts
K-jobs-mount present (expected present) engine/worker.ts
K-partner-stamp present (expected present) engine/worker.ts
K-job-header present (expected present) engine/next-door.ts
K-job-table present (expected present) schema/next.sql
K-market-table present (expected present) schema/next.sql
K-party-email-table present (expected present) schema/next.sql
K-partner-key present (expected present) schema/next.sql
K-reader-grant present (expected present) schema/next.sql
K-trigram present (expected present) schema/next.sql
K-auth-email-boundary present (expected present) schema/partner-auth.sql
K-digest-cutoff present (expected present) engine/morning-digest.ts
K-doc-last-read-tool present (expected present) engine/doc-tools.ts
K-doc-tool-list present (expected present) engine/doc-backup.test.ts
K-studio-access present (expected present) studio/marketing/intake.ts
K-studio-launchd present (expected present) studio/marketing/launchd/com.doctorcre.marketing-weekly.plist
K-studio-main present (expected present) studio/marketing/runtime.ts
K-studio-test-import present (expected present) engine/marketing/spikes.test.ts
K-shared-version present (expected present) shared/leads.ts
K-engine-test-glob present (expected present) package.json
K-replay-adapter present (expected present) .claude/skills/verify-engine/replay.py
K-foreman-check present (expected present) .foreman/contract.yaml
N-radar-tables absent (expected absent) schema/next.sql
N-radar-mounts absent (expected absent) engine/worker.ts
N-monday-branch absent (expected absent) engine/worker-entry.ts
N-doc-tool absent (expected absent) engine/doc-tools.ts
N-radar-binding absent (expected absent) wrangler.jsonc
N-glossary absent (expected absent) docs/glossary.md
N-system-doc absent (expected absent) docs/system.md
N-database-docs absent (expected absent) docs/database/.tbls.yml
N-home-screen absent (expected absent) docs/screens/home-inbox.md
N-package-scripts absent (expected absent) package.json
N-studio-import absent (expected absent) engine/marketing/spikes.test.ts
44 probes ran
exit 0
```

Negative control 1, inverted expectation (`N-radar-binding` set to `present`):

```console
K-quiet-window present (expected present) engine/worker-entry.ts
K-chicago-clock present (expected present) engine/worker-entry.ts
K-morning-step present (expected present) engine/worker-entry.ts
K-sweeps-branch present (expected present) engine/worker-entry.ts
K-cron-minute present (expected present) wrangler.jsonc
K-staging-no-cron present (expected present) wrangler.jsonc
K-portal-mail present (expected present) wrangler.jsonc
K-portal-sender present (expected present) wrangler.jsonc
K-send-email-type present (expected present) engine/client-portal/notices.ts
K-claim-before-send present (expected present) engine/client-portal/notices.ts
K-party-email-read present (expected present) engine/client-portal/notices.ts
K-jobs-door present (expected present) engine/worker.ts
K-jobs-mount present (expected present) engine/worker.ts
K-partner-stamp present (expected present) engine/worker.ts
K-job-header present (expected present) engine/next-door.ts
K-job-table present (expected present) schema/next.sql
K-market-table present (expected present) schema/next.sql
K-party-email-table present (expected present) schema/next.sql
K-partner-key present (expected present) schema/next.sql
K-reader-grant present (expected present) schema/next.sql
K-trigram present (expected present) schema/next.sql
K-auth-email-boundary present (expected present) schema/partner-auth.sql
K-digest-cutoff present (expected present) engine/morning-digest.ts
K-doc-last-read-tool present (expected present) engine/doc-tools.ts
K-doc-tool-list present (expected present) engine/doc-backup.test.ts
K-studio-access present (expected present) studio/marketing/intake.ts
K-studio-launchd present (expected present) studio/marketing/launchd/com.doctorcre.marketing-weekly.plist
K-studio-main present (expected present) studio/marketing/runtime.ts
K-studio-test-import present (expected present) engine/marketing/spikes.test.ts
K-shared-version present (expected present) shared/leads.ts
K-engine-test-glob present (expected present) package.json
K-replay-adapter present (expected present) .claude/skills/verify-engine/replay.py
K-foreman-check present (expected present) .foreman/contract.yaml
N-radar-tables absent (expected absent) schema/next.sql
N-radar-mounts absent (expected absent) engine/worker.ts
N-monday-branch absent (expected absent) engine/worker-entry.ts
N-doc-tool absent (expected absent) engine/doc-tools.ts
N-radar-binding absent (expected present) wrangler.jsonc
N-glossary absent (expected absent) docs/glossary.md
N-system-doc absent (expected absent) docs/system.md
N-database-docs absent (expected absent) docs/database/.tbls.yml
N-home-screen absent (expected absent) docs/screens/home-inbox.md
N-package-scripts absent (expected absent) package.json
N-studio-import absent (expected absent) engine/marketing/spikes.test.ts
44 probes ran
exit 1
```

Negative control 2, missing fence (the ` ```text ` block deleted):

```console
Expected one closed probe table
exit 1
```

Negative control 3, dropped row (`K-claim-before-send` deleted, fence kept):

```console
Probe IDs missing, duplicated, extra or reordered
exit 1
```

## Plan checks

- `slices.yaml`: seven unique titles, all `kind: feature`, every proof `{ kind: test }` or `{ kind: drive, not_drivable: null }`, each slice in exactly one lane, in-lane prerequisites first, `depends_on` acyclic (E1 → C1 → C2; E1, E2 → M1 → M2; E1, E2 → D1). Cross-lane file overlaps: none across 76 files. No protected path (`.foreman/`, `.github/workflows/`, the verify skill). Existing files, each a blob at `base`: `docs/glossary.md`, `schema/next.sql`, `engine/next-database.test.ts`, `engine/ontology/catalog.test.ts`, `docs/new-database.md`, `docs/database/.tbls.yml`, `docs/database/README.md`, `docs/database/tables/viewpoint-users-jobs.md`, `docs/database/tables/viewpoint-vendors-territories.md`, `engine/worker-entry.ts`, `engine/worker-start-rpc.test.ts`, `engine/worker.ts`, `docs/system.md`, `engine/doc-tools.ts`, `engine/doc-prompt.ts`, `engine/doc-backup.test.ts`, `engine/doc-link-mac-policy.test.ts`. All other listed files are new. The original file count includes the generated table pages. [Original plan check](https://github.com/DoctorCRE/doctorcre-engine/blob/09886c509d9a630724bb883251103e82ea7ac575/docs/territory-radar/verification.md#plan-checks)
- `replay-fixture.json` loads through `fixture_events` of the replay adapter as tracked at `base`: with an empty candidate, 44 events, `observations` equal to the 44 `stage.step` rows in order, every `$state` input resolves to a key of `replay-starting-state.json`, and every successor routes. With the base checkout as candidate it stops before any row with `Candidate module is missing: 'engine/territory-radar/schedule.ts'`, so the fixture cannot pass on the pin. Its 15 modules are each owned by one slice ([slices](slices.md#notes-for-builders)).
- Every expected call result below was produced by running the fixture's `call` rows against a scratch reference of the drawn rules in [flows](flows.md), not by hand.

## Render record

Rendered on 2026-12-07 with `@mermaid-js/mermaid-cli@11.4.2` (bundled ELK), chrome-headless-shell 157, `layout: "elk"`, `htmlLabels: false`, Arial, white background, then given fixed `width`/`height` from the view box, `role="img"` and a `<title>`. The check loads each SVG in the same browser and measures node boxes, edge-label boxes and connector paths sampled every 3 px: node overlaps, labels over nodes or other labels, connectors entering any node box other than their own ends by more than 2 px, and pairwise connector crossings away from a shared end. A control graph (three sources fully connected to three targets) reports nine crossings, so the check can fail. The SVGs reference no external resource.

| View                           | Nodes | Edges | Problems    |
| ------------------------------ | ----- | ----- | ----------- |
| `01-overview`                  | 13    | 12    | 0           |
| `02-source-harvest`            | 16    | 20    | 0           |
| `03-monday-snapshot-and-radar` | 15    | 16    | 0           |
| `04-build-lanes`               | 12    | 13    | 0           |
| control (not committed)        | 6     | 9     | 9 crossings |

## Synthetic replay scenario

`replay-fixture.json` replays on the integrated head with `replay-starting-state.json`: Example Partner A and B; eleven made-up items across eight corridors on the week of Monday 2027-01-04 (one story told by an official agenda and a newspaper, one approval that moved from filed, one rumor, one item outside the window); Partner A watching the medical office, pinning a Dothan land sale and dismissing a Tallahassee warehouse; recorded CivicClerk events, NWFWMD rows and a Google News feed; and a valid empty ingest batch. Expected results, derived from [flows](flows.md):

| Row                           | Step  | Expected result                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| schedule.monday_0630          | TR-18 | `due`                                                                                                                                                                                                                                                                                                                                                                                                     |
| schedule.monday_0615          | TR-18 | `too_early`                                                                                                                                                                                                                                                                                                                                                                                               |
| schedule.monday_noon          | TR-18 | `too_late`                                                                                                                                                                                                                                                                                                                                                                                                |
| schedule.sunday               | TR-18 | `not_monday`                                                                                                                                                                                                                                                                                                                                                                                              |
| schedule.summer_monday_0630   | TR-18 | `due`                                                                                                                                                                                                                                                                                                                                                                                                     |
| schedule.week_of              | TR-18 | `2027-01-04`                                                                                                                                                                                                                                                                                                                                                                                              |
| classify.drc_medical          | TR-11 | `{"category":"medical","stage":"filed","confidence":"official","relevance":75}`                                                                                                                                                                                                                                                                                                                           |
| classify.erp_retail           | TR-11 | `{"category":"retail","stage":"filed","confidence":"official","relevance":55}`                                                                                                                                                                                                                                                                                                                            |
| classify.blog_rumor           | TR-11 | `{"category":"retail","stage":"rumored","confidence":"rumor","relevance":30}`                                                                                                                                                                                                                                                                                                                             |
| classify.news_moved           | TR-11 | `{"category":"multifamily","stage":"approved","confidence":"reported","relevance":50}`                                                                                                                                                                                                                                                                                                                    |
| classify.con_filing           | TR-11 | `{"category":"medical","stage":"filed","confidence":"official","relevance":65}`                                                                                                                                                                                                                                                                                                                           |
| dedupe.fingerprint            | TR-12 | `78261aec69db98eb3cda25745b482966fd74af29facf13616e3579dfa0f9acf8`                                                                                                                                                                                                                                                                                                                                        |
| dedupe.batch                  | TR-12 | 838-character JSON, recorded in [expected-results.json](expected-results.json)                                                                                                                                                                                                                                                                                                                            |
| adapters.civicclerk           | TR-3  | 407-character JSON, recorded in [expected-results.json](expected-results.json)                                                                                                                                                                                                                                                                                                                            |
| adapters.nwfwmd               | TR-4  | `[{"external_id":"NW-2027-0001","title":"ERP Individual: Example Pointe retail outparcels","corridor":"okaloosa","jurisdiction":"Okaloosa County","published_at":"2026-12-29T00:00:00Z"},{"external_id":"NW-2027-0004","title":"ERP Exemption: Example Commons stormwater","corridor":"pensacola","jurisdiction":"Escambia County","published_at":"2026-12-31T00:00:00Z"}]`                               |
| adapters.arcgis_paging        | TR-5  | `{"pages":[{"resultOffset":0,"resultRecordCount":500},{"resultOffset":500,"resultRecordCount":500},{"resultOffset":1000,"resultRecordCount":200}],"truncated":true}`                                                                                                                                                                                                                                      |
| adapters.google_news          | TR-6  | `[{"external_id":"CBMiExampleOne","title":"Harbor City Medical Office planned on Nine Mile Rd","published_at":"2027-01-02T14:00:00Z","source_url":"https://news.example.test/harbor-city-medical"},{"external_id":"CBMiExampleTwo","title":"County approves rezoning for Example Bay apartments","published_at":"2026-12-30T16:00:00Z","source_url":"https://news.example.test/example-bay-apartments"}]` |
| ingest.new                    | TR-14 | `{"stage":"filed","previous_stage":null,"changed":false}`                                                                                                                                                                                                                                                                                                                                                 |
| ingest.same                   | TR-14 | `{"stage":"filed","previous_stage":null,"changed":false}`                                                                                                                                                                                                                                                                                                                                                 |
| ingest.moved                  | TR-14 | `{"stage":"hearing_scheduled","previous_stage":"filed","changed":true}`                                                                                                                                                                                                                                                                                                                                   |
| state.watch_new               | TR-16 | `insert`                                                                                                                                                                                                                                                                                                                                                                                                  |
| state.pin_watched             | TR-16 | `update`                                                                                                                                                                                                                                                                                                                                                                                                  |
| state.clear                   | TR-16 | `delete`                                                                                                                                                                                                                                                                                                                                                                                                  |
| state.same                    | TR-16 | `unchanged`                                                                                                                                                                                                                                                                                                                                                                                               |
| state.unknown                 | TR-16 | `invalid_state`                                                                                                                                                                                                                                                                                                                                                                                           |
| state.clear_none              | TR-16 | `unchanged`                                                                                                                                                                                                                                                                                                                                                                                               |
| delivery.first                | TR-20 | `claim`                                                                                                                                                                                                                                                                                                                                                                                                   |
| delivery.sent                 | TR-20 | `skip_sent`                                                                                                                                                                                                                                                                                                                                                                                               |
| delivery.failed_once          | TR-20 | `retry`                                                                                                                                                                                                                                                                                                                                                                                                   |
| delivery.failed_thrice        | TR-20 | `give_up`                                                                                                                                                                                                                                                                                                                                                                                                 |
| delivery.in_flight            | TR-20 | `skip_in_flight`                                                                                                                                                                                                                                                                                                                                                                                          |
| snapshot.partner_a            | TR-19 | 4453-character JSON, recorded in [expected-results.json](expected-results.json)                                                                                                                                                                                                                                                                                                                           |
| snapshot.quiet_week           | TR-19 | `{"schema_version":"territory-radar-snapshot.v1","week_of":"2027-01-11","window":{"from":"2027-01-04T12:30:00Z","to":"2027-01-11T12:30:00Z"},"collector":{"last_run_finished_at":"2027-01-04T02:40:00Z","missing":true},"top":[],"corridors":[],"rumor_watch":[],"counts":{"stories":0,"items":0,"stage_changes":0}}`                                                                                     |
| email.partner_a               | TR-20 | 1984-character JSON, recorded in [expected-results.json](expected-results.json)                                                                                                                                                                                                                                                                                                                           |
| email.quiet_week              | TR-20 | `{"subject":"Territory Radar: quiet week, week of Jan 11","text":"Territory Radar · week of Monday, January 11, 2027\n\nThe weekly collector did not report this week, so this snapshot shows only earlier signals.\n\nNo new signals this week.\n\nOpen Territory Radar: https://app.example.test/territory-radar"}`                                                                                     |
| doc.nine_mile                 | TR-21 | `[["nine"],["mile"],["rd","road"]]`                                                                                                                                                                                                                                                                                                                                                                       |
| doc.baldwin_medical           | TR-21 | `[["medical"],["baldwin"]]`                                                                                                                                                                                                                                                                                                                                                                               |
| http.feed_unauthenticated     | TR-15 | `422`, body `{"error":"unauthenticated"}`                                                                                                                                                                                                                                                                                                                                                                 |
| http.snapshot_unauthenticated | TR-17 | `422`, body `{"error":"unauthenticated"}`                                                                                                                                                                                                                                                                                                                                                                 |
| http.state_unauthenticated    | TR-16 | `422`, body `{"error":"unauthenticated"}`                                                                                                                                                                                                                                                                                                                                                                 |
| http.ingest_invalid           | TR-14 | `400`, body `{"error":"invalid_batch"}`                                                                                                                                                                                                                                                                                                                                                                   |
| http.ingest_unavailable       | TR-14 | `503`, body `{"error":"database_unavailable"}`                                                                                                                                                                                                                                                                                                                                                            |
| http.sources_unavailable      | TR-1  | `503`, body `{"error":"database_unavailable"}`                                                                                                                                                                                                                                                                                                                                                            |
| done.final                    | —     | `state`                                                                                                                                                                                                                                                                                                                                                                                                   |

## Response and contract projection assertions

Run on the integrated head, offline, with a disposable PostgreSQL 18 database and made-up rows:

1. **Ingest idempotency.** Post the same 3-item batch twice: the second receipt equals the first with `replayed: true`; `territory_radar_item` has 3 rows; a third post with the same `run_key` and one changed title answers `409 run_conflict`.
2. **Stage change.** Post a second run where one fingerprint moves `filed` → `hearing_scheduled`: the row keeps `detected_at`, sets `previous_stage = 'filed'` and `stage_changed_at` = that run's `finished_at`; the receipt counts `stage_changes: 1`.
3. **Gate.** `update territory_radar_source set enabled = true where access = 'gated'` fails with `territory_radar_source_gated_stays_off`.
4. **One email.** Two partners with `party_email` rows, a `PORTAL_MAIL` stub, two overlapping `scheduled()` calls at Monday 06:30 Central: exactly two `send` calls; a third call at 06:45 sends nothing. With the stub throwing once for Partner B, the 06:45 tick sends to B and `attempts = 2`.
5. **Quiet days.** `scheduled()` at Sunday 12:30 Central, Monday 06:15 and Monday 12:00 opens no database connection (a connection factory that throws is never called).
6. **Feed shape.** `GET /api/engine/territory-radar` through the partner binding returns `schema_version: "territory-radar-feed.v1"`, items newest first, Partner A's dismissed item absent, `my_state` set only on Partner A's own marks; Partner B sees none of A's marks.
7. **Snapshot shape.** `GET /api/engine/territory-radar/snapshot?week_of=2027-01-04` for Partner A equals `snapshot.partner_a` in [expected-results.json](expected-results.json).
8. **Read role.** As `engine_reader`, `select count(*)` works on all six tables and any `insert` fails.
9. **Doc.** A Doc turn asking "What's coming to Nine Mile Rd?" calls `search_territory_radar` and cites the made-up Harbor City Medical Office source link and date.

## Before dispatch

The coordinator checks, without changing anything:

- `next.market` rows and their cities and counties place into the ten corridors (question Q1); production `party_email` has a row for each account partner (D-7). Record reads go through the coordinator.
- The Studio has `pdftotext` (`/opt/homebrew/bin/pdftotext` today) and the Access service token in the intake env file the marketing jobs use.
- Rerun the source inventory on each lane's base.

## After deploy

1. Apply `schema/add-territory-radar.sql` to production and to the staging database branch.
2. Load the launchd plist on the Studio, run `runtime.ts weekly` once by hand, and confirm a receipt with items from each adapter kind and the source health on `territory_radar_source`.
3. The following Monday, confirm one email per partner between 06:30 and 06:45 Central, one `sent` delivery row each, and the snapshot stored once.
4. Ask Doc one territory question in the App and confirm it cites a radar item.
5. Record each check in the PR.
