# Slices

One worker, branch and PR per slice, named `<issue>-<short-name>`, each with `Closes #<issue>`. Every slice uses made-up fixtures only and runs `npm run check` before pushing. A slice that changes `schema/next.sql` also adds one production migration file and regenerates `engine/next-database.d.ts` (`npm run types:next`) and the table pages under `docs/database/tables/`.

## #2091 Marketing posts support hybrid approval, rotation rules, and quality checks

- **Steps.** MK-1 (topics and `marketing_post` gate target), MK-2 (template columns), MK-5 (idea lineage, scope, source), MK-9 (intake), MK-10 (database rules only).
- **Owns.** `schema/add-marketing-approval.sql` (new); the marketing block of `schema/next.sql` from `create table idea` to the end of `post_review_in_window`, plus the knowledge `gate_on` check and topic seed; `engine/post-intake.ts`; `engine/post-intake.test.ts`; `engine/marketing/identifier-scan.ts` and its test (new); `engine/marketing/schema.test.ts` (new); `docs/new-database.md` § Marketing.
- **Delivers.**
  - `post.status` adds `drafted`. `post_status_moves` allows insert as `drafted`, and `drafted` to `scheduled` or `cancelled`, and `scheduled` to `drafted` only for `explicit_required`.
  - `post.approval_reasons text[]` limited to `new_template`, `video`, `rotation_override`, `quality_warning`, `ai_detector_warning`; generated `post.approval_mode`; `post.rotation_override_note` required exactly with `rotation_override`; `post.external_publisher` limited to `blotato`; `post_engine_publishes_from` skips posts with an external publisher.
  - Deferred constraint triggers `post_approval_reasons`, `post_rotation`, `post_checked_before_auto`, `post_approved_before_scheduled`; trigger `post_review_approved_by_partner`.
  - `post_review` adds `approved`, `text_version >= 1`, edits still `> 1`, unique `(post_id, outcome, text_version)`, and `post_review_once` limited to `cancelled` and `no_response`.
  - `post_text_before_review_closes` allows `drafted`.
  - `idea` lineage columns and `idea_lineage` check; `idea_scope`; `idea_source` (`item_id` or `spike_key`, exactly one).
  - `design_template` lifecycle columns. The migration backfills `format` from each template's posts and stops, naming the template IDs, if a template has none or more than one format.
  - `rotation_rule` seeded with eight rules; `post_rotation_conflicts(post_id)` checks rules 1-6.
  - `post_quality_check` with result, score and threshold rules.
  - Instagram photo media must be `image/jpeg` (`post_media_instagram_jpeg`).
  - Five marketing `knowledge_topic` rows and `marketing_post` in the `gate_on` list.
  - Intake parses the new fields strictly, runs the identifier scan, maps each new constraint to its refusal, and returns `approval_mode` and `approval_reasons`.
- **Depends on.** Nothing in this batch.
- **Acceptance proofs.** Database tests on a fresh `next`: a video post without `video` is refused; an unapproved template without `new_template` is refused; a third same-format post in a week on one account is refused without an override and saved as `drafted` with one; an auto post with no detector receipt is refused; a flagged detector receipt without `ai_detector_warning` is refused; `drafted` cannot become `scheduled` without a partner's approval of the latest version; a job-stamped approval is refused; an approved, scheduled post edited by a partner returns to `drafted`. Intake tests: every refusal code in [MK-9](flows.md#mk-9-the-post-enters-the-database), a made-up client name in text returns `422 identifier_found`, an unknown field returns `400 invalid_post`, and the existing intake tests pass unchanged.

## #2092 Weekly marketing brief shows day-7 averages, tracked clicks, and lead attribution

- **Steps.** MK-3, MK-12 (LinkedIn hand entry), MK-13.
- **Owns.** `schema/add-marketing-brief.sql` (new); the `posts_at_day_7` block of `schema/next.sql` and new blocks for `post_day_7`, `marketing_day_7_averages`, `marketing_week`, `tracked_link`, `link_click`, `marketing_attribution`, and the `how_found` seed; `engine/marketing/week.ts`, `engine/marketing/readings.ts`, `engine/marketing/links.ts` and their tests (new); the `links[]` hook in `engine/post-intake.ts`.
- **Delivers.** `post_day_7(as_of)` per-post core, with `posts_at_day_7` rebuilt on it and its output unchanged; per-idea and per-template averages with per-platform counts; `marketing_week(owner_user_id, week_start)`; routes `GET /intake/marketing-week`, `GET /api/engine/marketing/week`, `POST /api/engine/marketing/posts/:id/day-7-readings`, `POST /api/engine/marketing/attributions`, public `GET /go/:code`; link minting at intake.
- **Depends on.** #2091 (post and quality tables), #2093 (`metric_sync` for `stale_sources`).
- **Acceptance proofs.** The existing `posts_at_day_7` test passes unchanged. A post missing one day-7 reading is left out of averages, never counted as zero. `marketing_week` returns all eight keys for a made-up week and only the owner's private lessons. LinkedIn entry refusals in [MK-12](flows.md#mk-12-readings-are-recorded). `/go/` saves a click with no IP or user agent column and answers `302`; a preview fetcher's click has `is_bot` true. Attribution of a party with another `how_found` is refused.

## #2093 Facebook and Instagram post numbers sync daily with freshness alerts

- **Steps.** MK-12 (Meta sync).
- **Owns.** `schema/add-metric-sync.sql` (new); the `metric_sync` block of `schema/next.sql`; `engine/marketing/meta-sync.ts` and its test with recorded, made-up Graph responses (new); the Meta line in the `engine/worker-entry.ts` fan-out.
- **Delivers.** Once-a-day run at 06:00 America/Chicago, stamped `readings`; readings for published Facebook and Instagram posts up to 28 days old; not-measured reasons for withheld metrics; one `metric_sync` row per run, unique per `source` and `run_on`. The token is the Worker secret `META_INSIGHTS_TOKEN`.
- **Depends on.** Nothing at build time. At run time, posts need `platform_post_id` from #2096.
- **Acceptance proofs.** A recorded response with one withheld metric saves a reason, not zero. A second run the same day saves nothing. A Graph error saves `outcome 'failed'` with the error and no readings. A post older than 28 days is not read.

## #2094 Marketing voice, playbooks, and Campaign Book templates live in the knowledge store

- **Steps.** MK-1, MK-2.
- **Owns.** `scripts/load-marketing-knowledge.ts` and `scripts/load-campaign-book.ts` (new); `engine/marketing/knowledge-import.test.ts` and `engine/marketing/fixtures/` (new, made-up only).
- **Delivers.** A strict manifest loader that writes `draft` revisions with `marketing:` import keys and marketing topics, refuses a personal row without an owner partner and a shared row with one, and refuses a reused key with changed content. A template loader that stores each coded template in R2 as a `document` and saves its `design_template` row unapproved. Approval uses the existing `scripts/approve-knowledge-batch.ts` and decision route. The private manifest stays outside the repository.
- **Depends on.** #2091 (topics, template columns).
- **Acceptance proofs.** A rerun of the same fixture writes nothing new. Partner A's personal row is invisible to partner B's knowledge read. A changed fixture under a reused key is refused. A loaded template is `is_approved = false`.

## #2095 Weekly content workflow drafts from anonymized activity and passes local AI checks

- **Steps.** MK-4, MK-5, MK-6, MK-7, MK-8 and the Studio side of MK-9.
- **Owns.** `studio/marketing/` (new: runtime, local detector wrapper, visual checks, intake client, launchd plist, README, tests); `engine/marketing/spikes.ts` and its test (new).
- **Delivers.** `GET /intake/marketing-spikes` with typed, banded fields only. The weekly workflow: brief and spike read, external signal pass, drafting through the partner's Doc Link harness, rendering from Campaign Book templates, MK-6 to MK-8 receipts with at most two automatic revisions, and intake with reasons and receipts.
- **Depends on.** #2091 (intake contract), #2092 (week read), #2094 (template documents). Tests use made-up fixtures and a stub detector.
- **Acceptance proofs.** A spike response fixture contains no field outside the allowed list, and a test fails if a new column leaks. A 39-word package records `not_scored_short`. A package that stays flagged after two rewrites is sent with `ai_detector_warning` and lands `drafted`. A rendered slide with clipped text fails `visual_layout`. The image check is skipped for template-rendered media.

## #2096 Partners can edit, approve, or cancel posts and feed lessons back to the brain

- **Steps.** MK-10, MK-11, MK-14.
- **Owns.** `schema/add-post-handoff.sql` (new); the `post_handoff` block of `schema/next.sql`; `engine/marketing/review.ts`, `engine/marketing/review-close.ts`, `engine/marketing/bridge.ts`, `engine/marketing/lessons.ts` and their tests (new); the close and bridge lines in the `engine/worker-entry.ts` fan-out.
- **Delivers.** Edit, approve and cancel routes with idempotency keys and the refusals in MK-10; the close sweep; the external scheduler bridge with handoff rows and delivery confirmation; edit-diff and detector-pattern lesson proposals.
- **Depends on.** #2091.
- **Acceptance proofs.** Partner B editing partner A's personal-account post gets `403 not_your_account`. Approving version 2 while version 3 exists gets `409 version_conflict`. A drafted post at window close becomes `cancelled` with `approval_missing`. A scheduled post nobody touched gets `no_response`. A bridge test with a recorded, made-up scheduler response moves a post to `published` with its platform ID; a missing result after two hours makes it `failed` with `delivery_unconfirmed`. An edit opens or extends one `proposed` personal lesson.

## #2097 Partners review weekly posts, log LinkedIn numbers, and approve lessons in the app

- **Steps.** The partner surface of MK-3, MK-10, MK-12 and MK-14.
- **Owns.** `app/marketing.html`, `app/src/ui/marketing.tsx`, `app/src/ui/marketing-queue.tsx`, `app/src/ui/marketing-linkedin.tsx`, `app/src/ui/marketing-scorecard.tsx`, `app/test/marketing.browser.ts` (new); the `/marketing` entry and navigation item in `app/js/routes.js`; `docs/screens/marketing.md` (new screen brief).
- **Delivers.** Three tabs. **Queue:** posts of the week grouped by day, filter by platform and Needs approval, split pane with rendered preview, caption, why this angle, check badges, status badge (`Auto-publishes in Xh` or `Needs approval: <reason>`), and inline edit, approve and cancel. **LinkedIn day 7:** one row per LinkedIn post due, six numbers or a not-measured reason each, and Meta sync freshness. **Scorecard:** day-7 coverage, best format, attributed leads, detector pass rate, cold audiences, and proposed lessons with Approve and Decline.
- **Depends on.** #2092 and #2096 routes. Building against the contract with recorded made-up responses can start once #2091 merges.
- **Acceptance proofs.** Browser tests on desktop and phone widths with made-up data: approving a drafted post moves its badge to auto-publish; editing an approved post shows Needs approval again; a `409 version_conflict` reloads the post and keeps the partner's typed text; saving LinkedIn numbers with one blank metric is blocked until a reason is chosen; Approve on a lesson calls the knowledge decision route. The screen is checked on the real deployed screen against a production copy before the batch closes.
