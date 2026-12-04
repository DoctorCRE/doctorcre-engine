# Verification

## How to verify the drawing

1. From the repository root, extract and run the Bash block in [current state](current-state.md#source-inventory). It must print `50 probes ran` and exit 0.

   ```sh
   awk '/^`{4}sh$/{f=1;next} f&&/^`{4}$/{f=0;exit} f' docs/marketing-ui-v2/current-state.md > probe.sh
   bash probe.sh
   ```

2. Run the three negative controls with `DRAWING=<modified copy> bash probe.sh`. Each must exit 1 with the message below.
3. Render `views/*.mmd` with `@mermaid-js/mermaid-cli@11.4.2` (`layout: "elk"`, `htmlLabels: false`) and confirm zero node or label overlaps, zero connectors through nodes, and zero connector crossings.
4. Check the Foreman files: `slices.yaml` titles are unique and each sits in exactly one lane of `foreman-plan.yaml`; lane file sets are disjoint; every existing path is a blob at `base`; the replay fixture loads with `fixture_events` from the pinned adapter.

## Gate 1 probe record

Run on 2026-12-04 against `ff2a593d39182ce0bcfa1b6e9cafa4935dc3dff9`.

### Base run (exit 0)

```console
K-queue-route present (expected present) engine/marketing/queue.ts
K-queue-partners present (expected present) engine/marketing/queue.ts
K-queue-sources present (expected present) engine/marketing/queue.ts
K-media-route present (expected present) engine/marketing/queue.ts
K-media-nosniff present (expected present) engine/marketing/queue.ts
K-sync-latest present (expected present) engine/marketing/sync-status.ts
K-sync-owner present (expected present) engine/marketing/sync-status.ts
K-week-route present (expected present) engine/marketing/week.ts
K-review-routes present (expected present) engine/marketing/review.ts
K-queue-mount present (expected present) engine/worker.ts
K-sync-mount present (expected present) engine/worker.ts
K-metric-sync-owner present (expected present) schema/next.sql
K-template present (expected present) schema/next.sql
K-rule-21 present (expected present) schema/next.sql
K-rule-60 present (expected present) schema/next.sql
K-day7-averages present (expected present) schema/next.sql
K-day7-not-granted absent (expected absent) schema/next.sql
K-week-grant present (expected present) schema/next.sql
K-knowledge-private present (expected present) schema/next.sql
K-marketing-topics present (expected present) schema/next.sql
K-check-findings present (expected present) schema/next.sql
K-campaign-html present (expected present) scripts/load-campaign-book.ts
K-app-tabs present (expected present) app/src/ui/marketing.tsx
K-app-partner-view present (expected present) app/src/ui/marketing.tsx
K-app-sync-unscoped present (expected present) app/src/ui/marketing.tsx
K-app-week-flicker present (expected present) app/src/ui/marketing.tsx
K-app-generic-source present (expected present) app/src/ui/marketing-queue.tsx
K-app-split present (expected present) app/src/ui/marketing-queue.tsx
K-app-earlier-template present (expected present) app/src/ui/marketing-scorecard.tsx
K-app-earlier-idea present (expected present) app/src/ui/marketing-scorecard.tsx
K-app-lessons present (expected present) app/src/ui/marketing-scorecard.tsx
K-knowledge-link present (expected present) app/src/ui/knowledge.tsx
K-app-route present (expected present) app/js/routes.js
K-replay-adapter present (expected present) .claude/skills/verify-engine/replay.py
N-templates-mount absent (expected absent) engine/worker.ts
N-brain-mount absent (expected absent) engine/worker.ts
N-preview-csp absent (expected absent) engine/marketing/queue.ts
N-source-title absent (expected absent) engine/marketing/queue.ts
N-app-sync-owner absent (expected absent) app/src/ui/marketing.tsx
N-app-templates-tab absent (expected absent) app/src/ui/marketing.tsx
N-app-brain-tab absent (expected absent) app/src/ui/marketing.tsx
N-app-snapshot absent (expected absent) app/src/ui/marketing.tsx
N-app-view-param absent (expected absent) app/src/ui/marketing.tsx
N-app-calendar absent (expected absent) app/src/ui/marketing-queue.tsx
N-app-sandbox absent (expected absent) app/src/ui/marketing-queue.tsx
N-app-diff absent (expected absent) app/src/ui/marketing-queue.tsx
N-app-named-averages absent (expected absent) app/src/ui/marketing-scorecard.tsx
N-test-snapshot absent (expected absent) app/test/marketing.browser.ts
N-test-templates absent (expected absent) app/test/marketing.browser.ts
N-screen-templates absent (expected absent) docs/screens/marketing.md
50 probes ran
```

### Negative control 1 · Inverted expectation (exit 1)

`N-templates-mount` changed from `absent` to `present`.

```console
N-templates-mount absent (expected present) engine/worker.ts
50 probes ran
```

The other 49 rows printed as in the base run.

### Negative control 2 · Missing fence (exit 1)

The ` ```text ` block deleted.

```console
Expected one closed probe table
```

### Negative control 3 · Dropped row (exit 1)

The `K-sync-owner` row deleted, fence kept.

```console
Probe IDs missing, duplicated, extra or reordered
```

## Foreman plan record

- `foreman-plan.yaml` parses; `base` is `ff2a593d39182ce0bcfa1b6e9cafa4935dc3dff9`; lanes `engine-queue`, `engine-studio`, `app-screen`; `integration.projection_check: repository_check`.
- `slices.yaml`: five unique titles, all `kind: feature`, each in one lane, `depends_on` acyclic (A1 → A2 → A3 inside `app-screen`). Cross-lane file overlaps: none. Existing files checked as blobs at `base`: `engine/marketing/queue.ts`, `engine/marketing/queue.test.ts`, `engine/worker.ts`, `app/src/ui/marketing.tsx`, `app/src/ui/marketing-linkedin.tsx`, `app/src/ui/marketing-queue.tsx`, `app/src/ui/marketing-scorecard.tsx`, `app/test/marketing.browser.ts`, `app/css/marketing.css`, `docs/screens/marketing.md`. All other listed files are new.
- `replay-fixture.json` loads through `fixture_events` of `.claude/skills/verify-engine/replay.py` at the pin with 19 events; every `$state` input resolves and every successor routes. `observations` equals the 19 `stage.step` rows in order. `replay-starting-state.json` is a JSON object.

## Render record

Rendered with `@mermaid-js/mermaid-cli@11.4.2`, chrome-headless-shell 157, `layout: "elk"`, `htmlLabels: false`, then given fixed `width`/`height` from the view box and a `<title>`. The check measures node, edge-label and connector geometry in the browser; a crossing control graph (three sources fully connected to three targets) reports nine crossings, so the check can fail.

| View                     | Nodes | Edges | Problems |
| ------------------------ | ----- | ----- | -------- |
| `01-overview`            | 12    | 13    | 0        |
| `02-partner-workspace`   | 12    | 11    | 0        |
| `03-calendar-and-review` | 13    | 13    | 0        |
| `04-templates-and-brain` | 14    | 11    | 0        |

## Blueprint record

`index.html` was loaded in chrome-headless-shell 157 at 1440 px light, 1280 px dark, 390 px light and dark, and 1440 px dark. Every preview tab was opened, a calendar card opened the review workspace, the slide switcher advanced to "Slide 2 of 3", and the Document filter left "2 designs". Results: no console or page errors, no request other than local files, no horizontal page scroll. Embedded in a parent page, it posted `foreman-ready` and switched to dark on `foreman-live` with a dark body background. Every visible preview text node measured at least 4.5:1 against its background in both themes after the status-pill tint was lowered to 9%; at the App's current 16–18% tint, light-theme pills measured 3.68–4.33:1.

## Synthetic replay scenario

`replay-fixture.json` replays on the integrated head with `replay-starting-state.json`: three partners (Partner A signed in) and one company, five accounts, seven posts in the week of 2026-11-30, LinkedIn syncs where Partner B needs a sign-in, Partner C's page changed, and an old row has no owner. `now` is 2026-12-02 15:00 UTC. Expected results, derived from [flows](flows.md):

| Row                             | Step  | Expected result                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| workspace.partner_view_invalid  | MU-1  | `{"kind":"mine","canonical":null}`                                                                                                                                                                                                                                                                                                                                                                                      |
| workspace.partner_view_self     | MU-1  | `{"kind":"mine","canonical":null}`                                                                                                                                                                                                                                                                                                                                                                                      |
| workspace.partner_view_other    | MU-1  | `{"kind":"owner","id":"00000000-0000-4000-8000-000000000092","canonical":"partner_b"}`                                                                                                                                                                                                                                                                                                                                  |
| workspace.partner_view_company  | MU-1  | `{"kind":"owner","id":"00000000-0000-4000-8000-000000000094","canonical":"00000000-0000-4000-8000-000000000094"}`                                                                                                                                                                                                                                                                                                       |
| workspace.sync_notice_mine      | MU-3  | `none`: Partner A's own row is `ok`; B's and the ownerless row are not shown                                                                                                                                                                                                                                                                                                                                            |
| workspace.sync_notice_partner_b | MU-3  | `needs_sign_in`                                                                                                                                                                                                                                                                                                                                                                                                         |
| workspace.sync_notice_partner_c | MU-3  | `page_changed`                                                                                                                                                                                                                                                                                                                                                                                                          |
| workspace.team_snapshot         | MU-4  | Four rows in order A, B, C, Company. A: awaiting 1, scheduled 2, published 0, next `2026-12-04T16:00:00+00:00`, accounts 2 of 2, sync `ok`, day 7 measured 1 missing 1, best 0.0412. B: 0, 1, 0, next `2026-12-03T18:00:00+00:00`, 1 of 1, `needs_sign_in`, 0 and 0, null. C: 0, 0, 1, next null, 1 of 1, `failed`, 1 and 0, 0.0275. Company: 0, 1, 0, next `2026-12-05T15:00:00+00:00`, 1 of 1, null, 0 and 0, 0.0503. |
| workspace.queue_week_refused    | MU-9  | `400`, body `{"error":"invalid_week"}`                                                                                                                                                                                                                                                                                                                                                                                  |
| calendar.view_invalid           | MU-5  | `{"mode":"calendar","canonical":null}`                                                                                                                                                                                                                                                                                                                                                                                  |
| calendar.week_days              | MU-6  | Seven days: Nov 30 none; Dec 1 post 204; Dec 2 post 206; Dec 3 posts 201 then 203; Dec 4 post 202; Dec 5 post 205; Dec 6 post 207 (23:30 Central on Sunday). Post 208 (01:00 Central Monday Dec 7) is dropped.                                                                                                                                                                                                          |
| calendar.caption_diff           | MU-8  | removed `Three`, added `Four`, same `new leases closed this`, removed `month.`, added `quarter.`                                                                                                                                                                                                                                                                                                                        |
| templates.filter_drafts         | MU-12 | `["00000000-0000-4000-8000-000000000502"]`                                                                                                                                                                                                                                                                                                                                                                              |
| templates.filter_invalid        | MU-12 | `["00000000-0000-4000-8000-000000000501","00000000-0000-4000-8000-000000000503","00000000-0000-4000-8000-000000000505"]`                                                                                                                                                                                                                                                                                                |
| templates.list_unavailable      | MU-10 | `503`, body `{"error":"database_unavailable"}` shape from the existing refusal                                                                                                                                                                                                                                                                                                                                          |
| templates.preview_bad_id        | MU-11 | `404`, body `{"error":"not_found"}`                                                                                                                                                                                                                                                                                                                                                                                     |
| brain.week_refused              | MU-13 | `400`, body `{"error":"invalid_week"}`                                                                                                                                                                                                                                                                                                                                                                                  |
| brain.unavailable               | MU-13 | `503`                                                                                                                                                                                                                                                                                                                                                                                                                   |
| done.final                      | —     | `state`                                                                                                                                                                                                                                                                                                                                                                                                                 |

The full scenario on a disposable database (two partners, a titled source, a CSS and an HTML template, a voice item private to each partner) is driven by the E1 and E2 database tests and the signed-in local Worker drive in the [verify-engine skill](../../.claude/skills/verify-engine/SKILL.md#drive-a-partner-door).

## Contract assertions on the integrated head

- The App's zod schemas for the queue, syncs, templates and brain reads parse the Engine's test responses for MU-9, MU-10 and MU-13 without dropping a drawn field: `sources[].title`, `syncs[].owner`, every template field, `averages.*` names and `knowledge[].is_private`.
- `GET /api/engine/marketing/templates/<html id>/preview` returns exactly the four MU-11 headers; a CSS template returns `404 not_found`.
- In the browser, every template preview iframe has `sandbox=""` and no `allow-*` token; no request leaves the App origin while the Templates tab renders (existing network-isolation regression).
- Signed in as Partner A with Partner B's LinkedIn sync at `needs_sign_in`, **Mine** shows no sign-in notice and **All partners** names Partner B's state.
- A Partner B private `marketing_voice` item never appears in Partner A's brain read or screen.
- Scorecard text contains neither "Earlier idea" nor "Earlier template".
- 1440, 1280 and 390 px, light and dark: no horizontal page scroll, focus visible, text contrast at least 4.5:1 against its background.

## Deployed checks

The coordinator verifies on the real screen against a production copy: a partner's own status strip, the team snapshot with real partner names from the database, template previews loading inside the signed-in App, and that a sandboxed preview still sends the session cookie. These are reported separately from the offline evidence.
