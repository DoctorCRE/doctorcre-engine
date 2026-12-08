# Flows

Steps `TR-1`..`TR-22`. Every wire shape below lands once in `shared/territory-radar.ts` (TR-22) and is imported by the collector, the Engine and the App. Times are UTC ISO-8601 on the wire; "Central" means `America/Chicago` wall time, so daylight saving moves the UTC instant and not the partner's clock. All examples are made up.

## Shared vocabulary (TR-22)

| Name                | Values                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RadarCorridor`     | Core: `pensacola` (Pensacola · Escambia), `santa-rosa` (Pace · Milton · Gulf Breeze · Navarre), `okaloosa` (Fort Walton Beach · Destin · Niceville · Crestview), `south-walton` (Miramar Beach · 30A · Freeport), `bay` (Panama City · Panama City Beach), `eastern-shore` (Eastern Shore · Daphne · Fairhope · Spanish Fort), `south-baldwin` (Orange Beach · Gulf Shores · Foley), `mobile` (Mobile). Extended: `tallahassee` (Tallahassee · Leon), `dothan` (Dothan · Houston County). This order is the display order. |
| `RadarCategory`     | `medical`, `mixed_use`, `restaurant`, `retail`, `hospitality`, `multifamily`, `industrial`, `office`, `infrastructure`, `land_sale`, `other`. Labels: Medical, Mixed use, Restaurant, Retail, Hospitality, Housing, Industrial, Office, Roads and utilities, Land sale, Other.                                                                                                                                                                                                                                             |
| `RadarStage`        | `rumored`, `announced`, `pre_application`, `filed`, `hearing_scheduled`, `approved`, `permitted`, `under_construction`, `land_sold`, `withdrawn`. Labels: Rumored, Announced, Early look, Filed, Hearing set, Approved, Permitted, Under construction, Land sold, Withdrawn or denied.                                                                                                                                                                                                                                     |
| `RadarConfidence`   | `official` (a public record: agenda, notice, permit file, filing, parcel), `reported` (a news outlet, EDC or firm), `rumor` (unconfirmed talk).                                                                                                                                                                                                                                                                                                                                                                            |
| `RadarSignalTier`   | `1` agendas and review committees, `2` regulatory and health filings, `3` land and entity records, `4` local news and EDCs, `5` firms and health-system news.                                                                                                                                                                                                                                                                                                                                                              |
| `RadarAdapter`      | `civicclerk`, `nwfwmd-json`, `arcgis-rest`, `rss`, `html-index`, `shpda-http`.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `RadarPartnerState` | `watching`, `pinned`, `dismissed`; no row means none.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Versions            | `territory-radar-sources.v1`, `territory-radar-recent.v1`, `territory-radar-ingest.v1`, `territory-radar-receipt.v1`, `territory-radar-feed.v1`, `territory-radar-snapshot.v1`.                                                                                                                                                                                                                                                                                                                                            |
| Constants           | `RADAR_TOP_PICKS = 5`, `RADAR_CORRIDOR_LIMIT = 8`, `RADAR_RUMOR_LIMIT = 5`, `RADAR_BATCH_LIMIT = 2000`, `RADAR_SEND_FROM = "06:30"`, `RADAR_SEND_UNTIL = "12:00"`, `RADAR_COLLECTOR_STALE_HOURS = 36`, `RADAR_APP_PATH = "/territory-radar"`.                                                                                                                                                                                                                                                                              |

`RadarItem` (feed and Doc): `{ id, story_key, source_id, source_name, source_url, corridor, market_id: string | null, jurisdiction, category, stage, previous_stage: RadarStage | null, stage_changed_at: string | null, confidence, signal_tier, relevance, title, summary, location_text: string | null, published_at: string | null, detected_at, my_state: RadarPartnerState | null }`.

`RadarCard` (snapshot): `{ item_id, title, summary, corridor, category, stage, previous_stage, confidence, signal_tier, relevance, source_name, source_url, published_at, corroborations, my_state }`.

## Collector (Mac Studio, weekly)

### TR-1 Read the registry

- **Trigger.** The collector starts.
- **Call.** `GET /jobs/territory-radar/sources` with `Engine-Job: territory_radar` and the Studio's Cloudflare Access service token (the `intakeClient` pattern in `studio/marketing/intake.ts`, pointed at `/jobs/`).
- **Output.** `{ schema_version: "territory-radar-sources.v1", sources: RadarSource[], markets: { id, name, cities: string[], county_fips: string[] }[] }`. `RadarSource` is `{ id, name, jurisdiction, adapter, url, params, corridors: RadarCorridor[], signal_tier, default_confidence }` for `enabled` rows only; gated rows are never sent. `params` is a discriminated union on `adapter` (`civicclerk`: `{ tenant, category_ids: number[] }`; `nwfwmd-json`: `{}`; `arcgis-rest`: `{ layer_url, where, out_fields: string[], page_size, cap_records }`; `rss`: `{ strip_publisher: boolean }`; `html-index`: `{ link_pattern }`; `shpda-http`: `{}`).
- **Refusals.** `403 unknown_job` without `Engine-Job`; `503 database_unavailable`.

### TR-2 Run once a week

- `studio/territory-radar/launchd/com.doctorcre.territory-radar-weekly.plist` runs `node --env-file=<intake env> studio/territory-radar/runtime.ts weekly` on **Sunday 20:00 Central** (`Weekday 0`, `Hour 20`, `Minute 0`; the Studio's clock is Central). That is outside the Engine's 01:00–05:59 Central quiet window, and the whole week's database work happens in this one window.
- One run gets a fresh `run_key` (UUID v4) and the `collector_version` `"territory-radar-collector.v1"`. A run that fails before TR-13 posts nothing; the Monday email then says the collector did not report (TR-19).
- Every host is fetched at most one request per second, with a generic user agent naming DoctorCRE's collector and no personal contact. `429` backs off once for 30 seconds, then marks the source `failed`. No CAPTCHA, login, paywall or bot challenge is ever attempted: a `402`, `403` or challenge page marks the source `failed` with `error_kind` `blocked`, and the source stays disabled until a person reviews it.

### TR-3 `civicclerk` (11 tenants, one adapter)

- `GET https://<tenant>.api.civicclerk.com/v1/Events?$filter=startDateTime ge <run start − 7 days> and startDateTime le <run start + 45 days>&$orderby=startDateTime asc&$top=100&$skip=<n>`, paging until a page is short.
- `civicClerkSignals({ tenant, category_ids, events })` keeps events whose `categoryId` is in `category_ids` and that carry a published file; it prefers the `Agenda Packet` file over the `Agenda` file. Output per event: `{ external_id: "<event id>:<file id>", title: "<eventName> agenda, <YYYY-MM-DD>", published_at: startDateTime, source_url: <file streamUrl>, pdf: true, tenant }`. The field names follow the live audit (`publishedFiles[].streamUrl`); the builder confirms them against one recorded response and keeps that response, made anonymous, as the test fixture.

### TR-4 `nwfwmd-json`

- `GET <restapi-nw>/api/custom/search/NWRcptNoticesList/` with `Accept: application/json`. A non-JSON reply or a missing `fullAppNo` field marks the source `failed` with `error_kind` `shape_changed` (undocumented endpoint).
- `nwfwmdSignals({ rows })` keeps rows whose `appType` starts with `ERP` and whose county is Escambia, Santa Rosa, Okaloosa, Walton, Bay or Leon, mapped to `pensacola`, `santa-rosa`, `okaloosa`, `south-walton`, `bay`, `tallahassee`. Water-well and other rows are dropped. Output: `{ external_id: fullAppNo, title: "<appType>: <projectName>", corridor, jurisdiction: "<county> County", published_at: "<receivedDate>T00:00:00Z" }`.

### TR-5 `arcgis-rest` (FDEP ERP and FloridaGIO cadastral)

- Queries use `f=json`, `returnGeometry=false`, `orderByFields=OBJECTID`, `outFields` from `params`, and a 60-second timeout.
- `arcgisPages({ max_record_count, page_size, cap_records, total })` plans pages of `min(page_size, max_record_count)` records up to `min(total, cap_records)` and reports `truncated` when `total > cap_records`. A truncated run still posts what it read and records `error_kind` `truncated` on the source.
- FDEP ERP: `where` `DISTRICT='NWD' AND RECEIVED_DATE >= <run start − 14 days>`; place by `CITY`/`ZIP5`. FloridaGIO cadastral: `where` limited to the six Florida counties' `CO_NO`, vacant-commercial or agricultural `DOR_UC`, and the current `SALE_YR1`, `page_size` 200, `cap_records` 1000. Sales become `land_sale` signals with stage `land_sold`; owner names are not stored.

### TR-6 `rss` (11 direct feeds and 12 Google News `site:` feeds)

- Conditional `GET` with the stored `ETag`/`Last-Modified` from the previous run (kept on the Studio, see TR-12).
- `rssSignals({ xml, strip_publisher })` reads each `<item>`: `external_id` is `<guid>` or else `<link>`, `title` drops a trailing ` - <publisher>` when `strip_publisher`, `published_at` from `<pubDate>`, `source_url` is `<link>`. Article bodies are never fetched; the headline and link are the signal.

### TR-7 `html-index`

- Fetch the index page (Firecrawl Local or plain HTTP, never a cloud stealth mode), read anchors whose `href` matches `params.link_pattern`, and emit `{ external_id: <absolute href>, title: <anchor text>, source_url }`. PDF links go to TR-9.

### TR-8 `shpda-http`

- Plain `http://` only (the host resets HTTPS). Reads the CON announcements and CONRB meeting pages as an `html-index` with fixed patterns. Every signal is `medical`.

### TR-9 Agenda text

- PDFs from TR-3 and TR-7 are downloaded to the Studio's cache (at most 150 PDFs and 40 MB a run, 25 pages each) and read with `pdftotext -layout`. Each numbered agenda line that names a development word (the TR-11 category or stage words) becomes its own signal: `external_id` `<parent external_id>#<line number>`, `title` the line, `summary` the next two lines, `location_text` the first street address or parcel number found. An agenda with no such line yields no signal. PDFs are deleted after the run.

### TR-10 Place

- `corridor` comes from the source (one corridor) or from the record's city or county matched against the registry's market cities and counties (TR-1). `market_id` is the matching `next.market` row, or `null`. A signal that matches no corridor is dropped and counted in the source's `items_seen` only.

### TR-11 Classify

`classifySignal({ source, title, summary, changed_this_week, corroborations })` returns `{ category, stage, confidence, relevance }` from rules applied to `title + " " + summary`, case-insensitive, whole words:

1. **Category**, first match: medical (`medical`, `clinic`, `hospital`, `surgery center`, `surgical`, `ambulatory`, `urgent care`, `dental`, `dentist`, `physician(s)`, `healthcare`/`health care`, `emergency department`, `freestanding emergency`, `certificate of need`); mixed_use (`mixed-use`, `mixed use`); restaurant (`restaurant`, `drive-thru`, `drive-through`, `coffee`, `cafe`, `eatery`); retail (`retail`, `shopping center`, `store`, `grocery`, `outparcel(s)`, `pad site`, `convenience`); hospitality (`hotel`, `motel`, `resort`, `inn`, `short-term rental`); multifamily (`apartment(s)`, `multifamily`, `multi-family`, `townhome(s)`, `townhouse(s)`, `condominium(s)`, `condo(s)`, `subdivision`, `dwelling units`, `residential units`); industrial (`industrial`, `warehouse`, `distribution`, `manufacturing`, `flex space`, `logistics`); office (`office(s)`); infrastructure (`road widening`, `widening`, `interchange`, `sewer`, `water main`, `stormwater facility`, `lift station`, `bridge`); land_sale (a number of acres followed in the same sentence by `sale`, `sold`, `purchase`, `purchased` or `bought`, or `land sale`); else `other`.
2. **Confidence**: `official` when the source's `default_confidence` is `official`; else `rumor` when the text says `rumor(s)`, `rumored`, `reportedly`, `sources say`, `could be coming`, `might be` or `speculation`; else the source's default.
3. **Stage**, first match: withdrawn (`withdrawn`, `withdraws`, `denied`, `denies`); under_construction (`under construction`, `groundbreaking`, `broke ground`, `breaks ground`); permitted (`permit issued`, `building permit issued`, `permitted`); approved (`approved`, `approves`, `approval granted`); hearing_scheduled (`public hearing`, `hearing scheduled`, `first reading`, `second reading`); pre_application (`pre-application`, `pre-app`, `site preview`, `technical review`, `concept review`); filed (`application`, `notice of receipt`, `filed`, `submitted`, `rezoning request`, `site plan`, `letter of intent`); land_sold (`sold`, `sale closed`, `purchased`, `acquired`); announced (`announced`, `announces`, `plans`, `planned`, `proposed`, `coming`). A rumor with no stage or `announced` becomes `rumored`. With no match: `filed` for official, `announced` otherwise.
4. **Relevance** 0–100: tier base (1: 40, 2: 35, 3: 25, 4: 15, 5: 10) + category weight (medical 30; mixed_use, retail, office 15; restaurant, land_sale 10; multifamily, industrial, hospitality, infrastructure 5; other 0) + 15 when `changed_this_week` + 10 when `corroborations >= 2` + 5 when the text names 5 or more acres or 10,000 or more square feet (`sq ft`, `sq. ft`, `square feet`, `sf`), capped at 100.

No model is called in Wave 1 (decision D-6).

### TR-12 Deduplicate and group stories

- `fingerprintFor({ source_id, external_id })` is the lowercase hex SHA-256 of `source_id + "\n" + external_id` (UTF-8).
- Before grouping, the collector reads `GET /jobs/territory-radar/recent` → `{ schema_version: "territory-radar-recent.v1", items: { fingerprint, story_key, corridor, title, stage }[] }`: items detected in the last 45 days, at most 5,000, newest first.
- `dedupeBatch({ items, recent })` keeps the first item per fingerprint and counts the rest as `dropped`. Title words are lowercase runs of letters and digits, at least three characters, minus `the a an of for and to on at in new plan plans site county city`. An item joins the story of the first earlier entry (recent items first, then earlier kept items) in the same corridor whose title words have a Jaccard similarity of at least 0.6; otherwise its own fingerprint is its `story_key`. Output `{ kept: fingerprint[], dropped, stories: { [fingerprint]: story_key } }`.
- `changed_this_week` for TR-11 is true when a recent item with the same fingerprint has a different stage; `corroborations` is the number of other items in the batch and recent list sharing the story.
- The Studio keeps only conditional-request validators and the PDF cache between runs. The Engine is the record of every item.

### TR-13 Post one batch

- `POST /jobs/territory-radar/ingest`, `Engine-Job: territory_radar`, body `RadarIngestBatch`:
  `{ schema_version: "territory-radar-ingest.v1", run_key, collector_version, started_at, finished_at, sources: { source_id, status: "ok" | "failed" | "skipped", items_seen, error_kind: "blocked" | "timeout" | "shape_changed" | "truncated" | "http_error" | null }[], items: RadarIngestItem[] }`, at most `RADAR_BATCH_LIMIT` items.
- `RadarIngestItem`: `{ fingerprint, story_key, source_id, external_id, corridor, market_id, jurisdiction, category, stage, signal_tier, confidence, relevance, title (1–200 chars), summary (0–1000), location_text (≤ 200 or null), source_url (http or https), source_name, published_at, detected_at }`.
- A network failure retries the same body up to three times, 5 minutes apart; the same `run_key` makes retries safe.

## Engine

### TR-14 Save the batch

- Route `POST /jobs/territory-radar/ingest` in `engine/territory-radar/jobs.ts` (`territoryRadarJobs`, mounted at `/jobs` behind the existing Access door and `jobStamp`).
- Parse with the shared zod schema → `400 invalid_batch` on any mismatch, before the database. No writer → `503 database_unavailable`.
- In one transaction stamped `engine.job = 'territory_radar'`:
  1. Insert `territory_radar_run` with `run_key`, the request's SHA-256 and counts. A second post with the same `run_key` and hash answers the first receipt with `replayed: true`; with a different hash, `409 run_conflict`.
  2. Unknown or disabled `source_id` → `422 unknown_source`; unknown `market_id` → `422 unknown_market` (foreign keys, mapped).
  3. Upsert each item on `fingerprint`. `stageTransition({ stored, incoming })` decides: new → `{ stage, previous_stage: null, changed: false }`; same stage → unchanged; different → `previous_stage` = the stored stage, `stage_changed_at` = the run's `finished_at`. `detected_at` is kept from the first sighting; `last_run_id` moves.
  4. Update each named source's `last_run_id`, `last_status`, `last_error_kind`, `items_last_run`, and `last_ok_at` when `ok`.
- **Receipt** `200`: `{ schema_version: "territory-radar-receipt.v1", run_id, items_new, items_updated, stage_changes, replayed }`.
- `GET /jobs/territory-radar/sources` (TR-1) and `GET /jobs/territory-radar/recent` (TR-12) live in the same module.

### TR-15 Partner feed

- `GET /api/engine/territory-radar` (`territoryRadar` in `engine/territory-radar/routes.ts`, mounted on `partnerApi` at `/api/engine`). Query: `corridor`, `category`, `confidence`, `state` (`watching`, `pinned`, `dismissed`, `active`; default `active` = not dismissed), `q` (TR-21 terms), `before` (cursor: `detected_at|id`), `limit` 1–100 (default 50).
- **Output** `{ schema_version: "territory-radar-feed.v1", items: RadarItem[], next_before: string | null, sources: { enabled, ok_last_run, failed_last_run, last_run_finished_at } }`, newest `detected_at` first.
- **Refusals.** No partner → `422 unauthenticated`; bad query → `400 invalid_query`; `503 database_unavailable`.

### TR-16 Watch, pin, dismiss

- `POST /api/engine/territory-radar/items/:id/state` body `{ state: "watching" | "pinned" | "dismissed" | null }`.
- `partnerStateChange({ current, requested })` → `insert`, `update`, `delete` (null clears), `unchanged`, or `invalid_state` for any other value. The save is one statement per answer, stamped with the partner.
- **Output** `200 { item_id, state, updated_at }`. **Refusals.** `422 unauthenticated`; `400 invalid_state`; `404 not_found` for an unknown or malformed id; `503 database_unavailable`. A partner's state is theirs only; the other partner never sees it.

### TR-17 Snapshot read

- `GET /api/engine/territory-radar/snapshot?week_of=YYYY-MM-DD` (default: the latest stored week). Reads the stored snapshot and applies the partner's states (TR-19 personal view). **Refusals.** `422 unauthenticated`; `400 invalid_query` (not a Monday date); `404 not_found`; `503 database_unavailable`.

### TR-18 Monday gate

- The existing scheduled handler (`engine/worker-entry.ts`) already returns early outside `:00/:15/:30/:45` and during 01:00–05:59 Central. Inside, a new `territoryRadar()` branch beside `sweeps()` calls `radarDeliveryDue({ at })` **before touching the database**: `not_monday`, `too_early` (before 06:30 Central), `too_late` (12:00 Central or later) or `due`. Only `due` opens a connection, so the six other days cost nothing.
- `radarWeekOf({ at })` is the Monday (Central date) of the week containing `at`.

### TR-19 Compose the snapshot

- On the first `due` tick of a Monday, `composeSnapshot` builds the week's shared snapshot and inserts it into `territory_radar_snapshot` (`week_of` unique, `on conflict do nothing`), so every later tick reuses it.
- **Window.** From the previous Monday 06:30 Central to this Monday 06:30 Central. An item counts when it was detected in the window or changed stage in it.
- **Stories.** Items group by `story_key`. The lead item is the most official (official, reported, rumor), then highest relevance, then lowest tier, then lowest id. `corroborations` = other items in the story. A story whose stage changed in the window shows the new stage and `previous_stage`.
- **Top 5 Don't-Miss.** The five non-rumor stories with the highest relevance (ties: lower tier, newer `published_at`, lower id).
- **By corridor.** The other non-rumor stories per corridor in display order, pinned first, at most 8 shown with the rest counted in `more`. Corridors with nothing are left out.
- **Rumor Watch.** Up to 5 rumor stories, newest detected first.
- **Collector line.** `missing` is true when no run finished in the 36 hours before the window's end.
- **Output** `{ schema_version: "territory-radar-snapshot.v1", week_of, window: { from, to }, collector: { last_run_finished_at, missing }, top: RadarCard[], corridors: { corridor, label, group, items: RadarCard[], more }[], rumor_watch: RadarCard[], counts: { stories, items, stage_changes } }`.
- **Personal view.** The stored payload has `my_state: null` everywhere. For a partner, the same function runs with that partner's states: dismissed items drop out (the next story moves up), `my_state` is filled in, pinned items lead their corridor.

### TR-20 Email each partner once

- Recipients: every `app_user` with `is_account_partner`, at the first `party_email` row ordered `is_primary desc, created_at, id`. A partner with no email row is skipped and counted. No address is ever written in code or config.
- `deliveryAction({ existing })`: no row → `claim`; `sent` → `skip_sent`; `sending` → `skip_in_flight`; `failed` with `attempts < 3` → `retry`; else `give_up`.
- Claim and retry are one `insert … on conflict (snapshot_id, user_id) do update … where status = 'failed' and attempts < 3 returning`, so two overlapping ticks can never both send. The send runs after commit; success sets `sent` and `sent_at`, a thrown error sets `failed` and `failure_kind`. A row left in `sending` (the Worker died mid-send) is never retried, so a partner gets at most one email a week.
- `renderSnapshotEmail({ snapshot, origin })` returns `{ subject, text }` from the partner's personal view: subject `Territory Radar: <n> don't-miss signal(s), week of <Mon D>` or `Territory Radar: quiet week, week of <Mon D>`; body sections in order — header line, collector warning when `missing`, `TOP 5 DON'T-MISS` (numbered, corridor · category · stage, `(moved from …)`, `[pinned]`/`[watching]`, summary, source and link) or `No new signals this week.`, `BY CORRIDOR`, `RUMOR WATCH (unconfirmed)`, and `Open Territory Radar: <PARTNER_APP_ORIGIN>/territory-radar`. The exact text is pinned by `email.partner_a` and `email.quiet_week` in the [replay](verification.md#synthetic-replay-scenario).
- Sent through the existing `PORTAL_MAIL` `send_email` binding from `portal@doctorcre.com` with the display name `DoctorCRE Territory Radar` (decision D-8). Staging has no cron, so staging never emails.

### TR-21 Ask Doc

- A Doc tool `search_territory_radar` registered in `engine/doc-tools.ts` beside `read_guidance`, implemented in `engine/territory-radar/doc-tool.ts`. Input `{ query: string, corridor?: RadarCorridor, category?: RadarCategory, since_days?: 1–365 (default 90), limit?: 1–20 (default 10) }`.
- `radarSearchTerms({ query })` lowercases, drops apostrophes, splits on anything not a letter or digit, drops words under two characters and the stopwords `what whats is are the a an any new coming to in on at of for near around about there anything developments development projects project going up county city me show tell happening planned plans`, and expands street abbreviations both ways (`rd`/`road`, `st`/`street`, `ave`/`avenue`, `hwy`/`highway`, `blvd`/`boulevard`, `dr`/`drive`, `pkwy`/`parkway`, `ln`/`lane`). Each term matches when any of its forms appears (`ilike`) in title, summary, location text, jurisdiction or source name; all terms must match.
- Returns up to `limit` `RadarItem`s (newest first, the asking partner's dismissed items left out) with `kind: "territory_radar_item"` evidence references so Doc cites the source link and date. No terms and no filter → the latest items. The tool reads only; it never saves.

### TR-22 Who reads what

- **App (seat-v).** Builds the Territory Radar screen and the Monday Home card against `shared/territory-radar.ts` and TR-15..TR-17 only. Out of this batch.
- **Marketing Signal Radar (seat-b).** Reads the six tables through the existing `engine_reader` role (`select` granted in the migration). It never scrapes the same sources.
- **Tokens and addresses.** The ingest door uses the existing Studio Access service token. No new secret, binding or cron trigger.

## Saved fields

| Table                           | Fields the Engine writes                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `territory_radar_source`        | Seeded by the migration (54 enabled open sources, gated sources disabled with their open alternative). The Engine updates only `last_run_id`, `last_status`, `last_ok_at`, `last_error_kind`, `items_last_run`.                                                                                                                                                      |
| `territory_radar_run`           | `id`, `run_key` (unique), `collector_version`, `started_at`, `finished_at`, `received_at`, `request_hash`, `items_received`.                                                                                                                                                                                                                                         |
| `territory_radar_item`          | `fingerprint` (unique, 64 hex), `story_key`, `source_id`, `first_run_id`, `last_run_id`, `external_id`, `corridor`, `market_id`, `jurisdiction`, `category`, `stage`, `previous_stage`, `stage_changed_at`, `signal_tier`, `confidence`, `relevance`, `title`, `summary`, `location_text`, `source_url`, `source_name`, `published_at`, `detected_at`, `updated_at`. |
| `territory_radar_snapshot`      | `week_of` (unique Monday), `composed_at`, `latest_run_id`, `payload`, `item_count`.                                                                                                                                                                                                                                                                                  |
| `territory_radar_delivery`      | Key (`snapshot_id`, `user_id`); `status` (`sending`, `sent`, `failed`), `attempts` (1–3), `claimed_at`, `sent_at` (exactly when `sent`), `failure_kind` (exactly when `failed`). `user_id` must be an account partner.                                                                                                                                               |
| `territory_radar_partner_state` | Key (`item_id`, `user_id`); `state`, `updated_at`. `user_id` must be an account partner.                                                                                                                                                                                                                                                                             |

## Access

| Door                           | Who                                                                    | Reads                      | Writes                     |
| ------------------------------ | ---------------------------------------------------------------------- | -------------------------- | -------------------------- |
| `/jobs/territory-radar/*`      | Studio collector (Access service token, `Engine-Job: territory_radar`) | sources, recent items      | runs, items, source health |
| `/api/engine/territory-radar*` | Signed-in partner                                                      | feed, snapshot, own states | own states                 |
| Scheduled Monday branch        | Engine (`engine.job = 'territory_radar_mail'`)                         | items, partner emails      | snapshot, deliveries       |
| `engine_reader`                | Marketing Signal Radar and reports                                     | all six tables             | none                       |
