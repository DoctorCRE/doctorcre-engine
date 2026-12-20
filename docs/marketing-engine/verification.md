# Verification

## Verify the drawing

1. From the repository root, run the Bash block in [current state](current-state.md#source-inventory). It must print 55 results and exit 0 against `b1eff735efbd50300645abd37e029423dca7abe7`.
2. Run the three negative controls on temporary copies with `DRAWING=<copy>`. Each must exit 1 with the line shown below.
3. Render `views/*.mmd` with `@mermaid-js/mermaid-cli@11.4.2` (`layout: "elk"`, `htmlLabels: false`) and confirm zero label or node overlaps, zero connectors through nodes or labels, and zero connector crossings.
4. Search this folder for real names. Only `partner_a`, `partner_b`, `Example Dental`, `Example Metro` and `Harbor City` may appear as people, practices or places.

## Gate 1 probe record

Base run, last lines (every row printed `present (expected present)` or `absent (expected absent)`):

```text
N-meta-sync absent (expected absent) engine/worker-entry.ts
N-app-screen absent (expected absent) app/js/routes.js
55 probes ran
exit=0
```

Negative control 1, `N-rotation-rule` flipped to `present`:

```text
N-rotation-rule absent (expected present) schema/next.sql
55 probes ran
exit=1
```

Negative control 2, probe fence removed:

```text
Expected one closed probe table
exit=1
```

Negative control 3, `K-cron` row dropped:

```text
Probe IDs missing, duplicated, extra or reordered
exit=1
```

## Diagram check record

Rendered with `@mermaid-js/mermaid-cli@11.4.2`, chrome-headless-shell 157 and the Foreman `mermaid.json` (`layout: "elk"`, `htmlLabels: false`). `04-analytics-and-screen` was re-rendered on 2026-12-03 for ruling 7; the same pipeline reproduces the previous `04` SVG byte for byte from its previous source. The check is Foreman's `render.mjs` plus a pairwise connector intersection test that ignores points within 8 px of a node. The same test reports nine crossings on a deliberately crossing control graph.

| View                      | Nodes | Connectors | Overlaps | Connectors through nodes or labels | Connector crossings |
| ------------------------- | ----- | ---------- | -------- | ---------------------------------- | ------------------- |
| `01-overview`             | 12    | 13         | 0        | 0                                  | 0                   |
| `02-brain-and-fuel`       | 11    | 12         | 0        | 0                                  | 0                   |
| `03-quality-and-approval` | 12    | 17         | 0        | 0                                  | 0                   |
| `04-analytics-and-screen` | 15    | 19         | 0        | 0                                  | 0                   |

## Synthetic end-to-end scenario

Run on the integrated head against a fresh test database and recorded, made-up external responses. Partners are `partner_a` and `partner_b`. `partner_a` owns LinkedIn and Instagram social accounts; the brokerage owns a Facebook page. The week starts Monday 2027-01-11.

| Checkpoint | Step  | Action                                                                                                                                                           | Expected                                                                                                                                                                                                                                                                     |
| ---------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1         | MK-1  | Load a fixture with one shared `marketing_claims` company rule gated on `marketing_post`, and one personal `marketing_voice` rule for `partner_a`. Approve both. | Both approved. `partner_b`'s knowledge read does not include the personal rule.                                                                                                                                                                                              |
| S2         | MK-2  | Load templates "Clause callout" (`photo`) and "Editorial carousel" (`document`).                                                                                 | Two `design_template` rows, `is_approved` false, each with an R2 document.                                                                                                                                                                                                   |
| S3         | MK-3  | Read the brief for `partner_a`, week 2027-01-11.                                                                                                                 | Eight keys. `stale_sources` lists `meta_insights` and `linkedin_chrome` because no sync ran yet. `cold` lists every seeded practice type.                                                                                                                                    |
| S4         | MK-4  | Seed a made-up renewal deal for `Example Dental` in `Example Metro` and read spikes since 2026-12-28.                                                            | One spike with `practice_type` dental, a size band and a money band. The JSON contains neither `Example Dental` nor any record UUID.                                                                                                                                         |
| S5         | MK-5  | Draft an exploration idea scoped to dental and sourced from the spike.                                                                                           | Idea saved at intake with `is_exploration` true and one `idea_source` with the `spike_key`.                                                                                                                                                                                  |
| S6         | MK-9  | Intake a LinkedIn `document` post on "Editorial carousel" with passing receipts and reason `new_template`.                                                       | `201`, `status` `drafted`, `approval_mode` `explicit_required`.                                                                                                                                                                                                              |
| S7         | MK-9  | Intake the same body without `new_template`.                                                                                                                     | `422 approval_reason_missing`.                                                                                                                                                                                                                                               |
| S8         | MK-7  | Intake an Instagram `photo_set` post whose detector receipt (attempt 3) is flagged at 0.62 with threshold 0.30, with `ai_detector_warning`.                      | `201`, `drafted`.                                                                                                                                                                                                                                                            |
| S9         | MK-9  | Intake a 30-word Facebook text post with `not_scored_short`, lint and firewall passing, no reasons.                                                              | `201`, `scheduled`, `auto_window`.                                                                                                                                                                                                                                           |
| S10        | MK-9  | Intake a Facebook text post containing "Example Dental".                                                                                                         | `422 identifier_found` with one match.                                                                                                                                                                                                                                       |
| S11        | MK-10 | `partner_b` edits S6.                                                                                                                                            | `403 not_your_account`.                                                                                                                                                                                                                                                      |
| S12        | MK-10 | `partner_a` edits S6 to version 2, then approves version 1.                                                                                                      | Edit `201`; approval `409 version_conflict`.                                                                                                                                                                                                                                 |
| S13        | MK-10 | `partner_a` approves version 2.                                                                                                                                  | `scheduled`; "Editorial carousel" `is_approved` true; one `proposed` personal `marketing_voice` lesson cites `post:<S6>/v2`.                                                                                                                                                 |
| S14        | MK-10 | Advance the clock past window close without approval for a quality/AI-flagged draft (S8) and for an unheld non-flagged draft (2026-12-20 owner ruling, #3766).   | Flagged S8 (`ai_detector_warning`) stays `drafted` and never schedules or publishes (even if approved, `409 quality_flagged`). An unheld non-flagged draft (`new_template`, `video`, `rotation_override`) moves to `scheduled` with `no_response` and publishes at its time. |
| S15        | MK-10 | Advance past S9's window close.                                                                                                                                  | One `no_response` review for S9.                                                                                                                                                                                                                                             |
| S16        | MK-11 | Bridge runs with a recorded scheduler response for S6 and S9.                                                                                                    | Both `published` with platform IDs; one `post_handoff` submit row each for the version sent.                                                                                                                                                                                 |
| S17        | MK-12 | Meta sync at 06:00 with a recorded response for S9 that withholds `clicks`.                                                                                      | Readings saved with `source` `meta_insights`; `clicks` has a not-measured reason; one `metric_sync` row `ok`.                                                                                                                                                                |
| S18        | MK-12 | LinkedIn Chrome sync runs at S6's day 1 with a stub browser serving a recorded, made-up post-summary page.                                                       | `201`; six `measurement` rows with `source` `linkedin_chrome`; one `metric_sync` row `linkedin_chrome` `ok`. The LinkedIn tab shows `LinkedIn Chrome sync: Today` and no input fields.                                                                                       |
| S19        | MK-12 | At hour 150 of S6 the stub browser serves a recorded LinkedIn sign-in page.                                                                                      | The collector loads no other page and types or clicks nothing. `201`; `metric_sync` `needs_sign_in`; six `needs_sign_in` reason rows for S6, no zeros. The Marketing screen shows the sign-in notice.                                                                        |
| S20        | MK-12 | After hour 168 the LinkedIn tab offers input fields for S6 only. Enter S6's day-7 numbers by hand with `follows` blank.                                          | `422 metrics_incomplete`. With a reason for `follows`: `201`, saved at hour 168 as `entered_by_hand`.                                                                                                                                                                        |
| S21        | MK-12 | The next daily run is signed in. S6 is still due as a catch-up of its `day_7` checkpoint, and the stub browser serves its recorded page.                         | `metric_sync` `linkedin_chrome` `ok`; S6's catch-up reading is saved after hour 168 and `post_day_7` still uses the S20 hand entry. The sign-in notice is gone.                                                                                                              |
| S22        | MK-13 | S9 was minted with one link. Fetch `/go/<code>` once as a browser and once as a preview fetcher.                                                                 | Two `302`s; `link_click` rows with `is_bot` false and true; no visitor columns.                                                                                                                                                                                              |
| S23        | MK-13 | Attribute a made-up lead with `how_found` `marketing_post` to S9 by `tracked_link`.                                                                              | `201`. The same for a lead found by `referral`: `422 how_found_not_marketing`.                                                                                                                                                                                               |
| S24        | MK-3  | Read the brief for week 2027-01-18 after day 7.                                                                                                                  | `day_7` includes S6 (from the S20 hand entry) and S9 averages by idea and template with per-platform counts; `demand` shows one human click and one attributed lead; `stale_sources` empty.                                                                                  |
| S25        | MK-14 | Approve the S13 lesson through the knowledge decision route.                                                                                                     | Lesson `approved`; the next brief's `lessons` lists it for `partner_a` only.                                                                                                                                                                                                 |

## Response and contract projection assertions

Run on the integrated head. Each assertion compares a response shape with its executable source, not with this page.

- `POST /intake/posts` `201` returns exactly the existing keys plus `approval_mode`, `approval_reasons`, `external_publisher` and `idea_id`. `approval_mode` equals `auto_window` exactly when `approval_reasons` is empty.
- Every refusal code named in [flows](flows.md) appears once in a refusal map or route and has a test that triggers it.
- `GET /api/engine/marketing/week` and `GET /intake/marketing-week` return the same JSON for the same owner and week.
- `GET /intake/marketing-spikes` items have exactly the keys `spike_key`, `kind`, `practice_type`, `practice_stage`, `market`, `size_band`, `money_band`, `month`, `signal`. A test fails if a key is added.
- `posts_at_day_7(as_of)` output is byte-identical before and after `post_day_7` is extracted, on the existing fixture.
- No `post` reaches `publishing` from `drafted`. A database test enumerates every status move and compares it with the allowed set.
- `link_click` has no column that can hold an IP address or user agent.
- `POST /intake/linkedin-readings` saves only `source = 'linkedin_chrome'` rows, and every refusal it names in [MK-12](flows.md#mk-12-readings-are-recorded) has a test. `metric_sync.outcome` accepts exactly `ok`, `partial`, `failed` and `needs_sign_in`.
- The LinkedIn collector's tests replay recorded sign-in, verification and CAPTCHA pages and assert that each run ends with `needs_sign_in`, makes no further page load, and sends no keystroke or click to the page. The collector source has no password, cookie export or second Chrome profile setting.
- A post with both a `linkedin_chrome` reading before hour 168 and an `entered_by_hand` reading uses the hand entry in `post_day_7`.
- The app sends only `/api/engine/marketing/*` and `/api/engine/knowledge/*` calls from the Marketing screen.
- `app/src/ui/js/routes.ts` contains `/marketing` and its `routeContract.version` is bumped.
