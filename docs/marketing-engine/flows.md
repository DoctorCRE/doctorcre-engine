# Flows

Each step has a stable ID. Slices, lanes and verification cite these IDs. Saved fields name `next` tables and columns. A refusal lists its HTTP status and body `error`, or the database constraint name the route maps. Partner routes live under `/api/engine/marketing` behind the existing signed-in partner stamp. Studio routes, including the Mac LinkedIn collector's, live under the Access-protected `/intake` door with the `intake` job stamp. The public link route is `/go/:code` with no sign-in.

## Shared state

| State                         | Owner step  | Readers                   | Rule                                                                                                                                  |
| ----------------------------- | ----------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Marketing knowledge revisions | MK-1, MK-14 | MK-3, MK-5, MK-6          | Only `approved` revisions feed drafting. `private_to_user_id` rows reach only that partner's drafts.                                  |
| Campaign Book templates       | MK-2        | MK-5, MK-8, MK-9          | An unapproved template forces explicit approval. A retired template is refused at intake.                                             |
| Post and its text versions    | MK-9, MK-10 | MK-3, MK-11, MK-12, MK-13 | The latest `post_text.version` is the one sent. Edits create a version; nothing is overwritten.                                       |
| Post status                   | MK-9..MK-11 | all                       | `drafted`, `scheduled`, `publishing`, `published`, `failed`, `cancelled`. Final statuses never change (existing `post_final`).        |
| Quality receipts              | MK-6..MK-9  | MK-3, MK-14               | One row per check attempt on the submitted text version. A flagged latest attempt forces explicit approval.                           |
| Readings                      | MK-12       | MK-3                      | Missing is never zero (`measurement_value_or_reason`). A reading is never rewritten. A hand entry outranks a Chrome reading at day 7. |
| Sync log                      | MK-12       | MK-3, MK-12               | A source with no finished `ok` or `partial` run in 48 hours is stale. The latest `linkedin_chrome` run drives the sign-in notice.     |
| Links, clicks, attribution    | MK-13       | MK-3                      | No IP address or user agent is stored. Attribution names a party whose `how_found` is `marketing_post`.                               |

## Access boundaries

- A partner may edit, approve or cancel a post on a social account whose `owner_party_id` is that partner's person, or on a company-owned social account. A post on the other partner's personal account is read-only for them: `403 not_your_account`.
- Both partners read the combined weekly brief, scorecard and readings.
- Personal knowledge (`private_to_user_id` set) is read only by its owner, including in drafting context. Shared knowledge has `private_to_user_id is null`.
- The Studio workflow acts as the `intake` job for the partner it works for. It never approves a post or a knowledge revision; approval rows must be stamped by an account partner.
- The LinkedIn collector uses only the partner's own Chrome profile, already signed in by the partner. It never types a password, completes a verification check, copies cookies or tokens out of Chrome, or uses another profile. Only the six numbers per post leave the Mac, through intake.
- The spike read returns generalized, typed fields only. Names, addresses, emails, phones, free text and record IDs never leave the Engine in it.

## Steps

### MK-1 Marketing knowledge is seeded and kept

- **Trigger.** Offline import by the coordinator (#2094); later, proposals from MK-14.
- **Input.** A private, dated manifest of marketing items. Each has `kind` (`playbook`, `company_rule`, `rubric`, `lesson`, `doctrine`), title, notes, topic slugs, sources, and an optional owner partner slug for personal rows.
- **Output.** `knowledge_item` and `knowledge_revision` rows with status `draft`, `import_key` prefixed `marketing:`, `knowledge_revision_topic` rows, and optional `knowledge_scope` rows (practice type, practice stage or market) for audience-specific rules.
- **Saved fields.** `knowledge_topic` gains `marketing_voice`, `marketing_playbook`, `marketing_claims`, `marketing_visuals`, `marketing_learning`. `knowledge_revision.gate_on` may include `marketing_post` on `company_rule` items.
- **Refusals.** Existing: `knowledge_revision_gate_on_check`, "Only company rules may set gate_on", `knowledge_revision_one_proposal`. Import refuses a reused `import_key` with different content.
- **Access.** Personal voice rows carry `private_to_user_id`. A shared row never copies a personal row's notes.

### MK-2 Campaign Book templates are registered

- **Trigger.** Offline load (#2094).
- **Input.** A manifest of coded templates: name, format (`text`, `photo`, `photo_set`, `document`, `video`), the HTML/CSS source file, introduced date.
- **Output.** The template file is stored as a `document` in R2 and a `design_template` row points to it.
- **Saved fields.** `design_template.format`, `document_id`, `introduced_on`, `retired_on`, `is_approved` (default `false`).
- **Refusals.** `design_template_retired_after_introduced` when `retired_on < introduced_on`. Duplicate `name` is the existing unique violation.

### MK-3 Weekly brief is read

- **Trigger.** The Studio workflow before drafting (MK-5), and the app Scorecard tab.
- **Input.** `GET /intake/marketing-week?owner=<partner slug>&week=<Monday>` (Studio) or `GET /api/engine/marketing/week?week=<Monday>` (partner, owner is the signed-in partner).
- **Output.** `marketing_week(owner_user_id, week_start)` JSON with seven sections: `posts` (last week's posts, status, day-7 reading or not-measured reasons), `day_7` (best and worst per social account plus idea and template averages with per-platform post counts), `rotation` (locks per rule and fatigued templates), `cold` (practice types, practice stages and markets with no post in 4 weeks), `fuel` (unused approved marketing revisions), `lessons` (recent edit diffs, cancel reasons, recurring detector findings), `demand` (30-day clicks per link and attributed parties), plus `stale_sources`.
- **Refusals.** `400 invalid_week` when not a Monday; `400 unknown_owner`.
- **Access.** Reads only. Personal `fuel` and `lessons` include only the owner's private rows.

### MK-4 Zero-chore fuel is gathered

- **Trigger.** Weekly Studio workflow (#2095).
- **Input.** `GET /intake/marketing-spikes?since=<date>` (14 days back), `GET /intake/territory-signals?since=<date>&owner=<slug>` (the same window of Territory Radar filings, minus withdrawn items and the owner's dismissals) and the external signal pass (public news and trend sources the workflow cites).
- **Output.** Spikes: `{ spike_key, kind, practice_type, practice_stage, market, size_band, money_band, month, signal }`, where `spike_key` is a one-way hash of the source row IDs. External findings become `draft` `knowledge_revision` rows with `knowledge_source.locator` set to the cited public URL and topic `marketing_learning`.
- **Refusals.** `400 invalid_since` when the date is more than 31 days back or in the future; `400 unknown_owner` on the radar read.
- **Access.** The spike read is the hard firewall on the way out. It selects typed columns only and bands every number. No party, property, email, phone, free text or record ID is in the response.

### MK-5 A draft is written

- **Trigger.** Studio workflow, once per planned slot.
- **Input.** MK-3 brief, MK-4 spikes, approved shared revisions and the owner's approved personal revisions on the five marketing topics.
- **Output.** An idea (angle, hook, pillar, lineage, scope, sources), caption and slide copy, and rendered media from a Campaign Book template.
- **Saved fields (at MK-9).** `idea.builds_on_idea_id`, `idea.what_changed`, `idea.is_exploration`; `idea_scope` (practice type, practice stage or market); `idea_source` (an approved knowledge item or a `spike_key`).
- **Refusals.** `idea_lineage` when a non-exploration idea has no `builds_on_idea_id` and `what_changed`.

### MK-6 Deterministic checks run

- **Trigger.** Studio, on every draft before the detector.
- **Input.** Draft text package and media.
- **Output.** `writing_lint` and `compliance_firewall` receipts. The rotation preview comes from MK-3 locks.
- **Checks.** Citation present on each number; voice lint (banned openers and patterns from approved `marketing_voice` rows); link lint that does not treat `sq.ft.` or `Dr.CRE` as URLs; platform media bounds (Instagram JPEG only, LinkedIn PDF under 100 MB, safe zones).
- **Loop.** A deterministic failure returns the draft to MK-5 with the finding. It counts toward the same attempt limit as MK-7.

### MK-7 The local AI writing detector runs

- **Trigger.** Studio, after MK-6 passes.
- **Input.** The combined text package (caption plus all slide copy).
- **Output.** An `ai_writing_detector` receipt with provider `desklib/ai-text-detector-v1.01`, `score`, `threshold`, `word_count` and flagged spans in `findings`.
- **Rules.** Fewer than 40 words records `not_scored_short` with no score. A package over 768 tokens is scored in windows of at most 768 tokens and the highest window score counts. A score above the threshold is `flagged`. Each slot gets up to two ideas of three attempts each (initial attempt plus two rewrites per idea), and the Studio never queues a post while any check is flagged (#3772). If neither idea passes, the slot is saved and cancelled at once with its findings as the reason; plan drafts and older flagged drafts wait until the revisions recheck replaces or cancels them via `POST /intake/posts/:id/replace`.
- **Access.** The model runs on the Mac Studio. No draft text is sent to a hosted detector.

### MK-8 Visual checks run

- **Trigger.** Studio, for every post with media.
- **Input.** Rendered slides, images or the PDF.
- **Output.** `visual_layout` (DOM geometry: no overflow or clipping, safe-zone clearance of at least 25 px, contrast), `ai_image_detector` (only for images not rendered from a template or taken locally; free tier of the image API, 2,000 operations a month), and `visual_critic` (independent vision model against the Campaign Book rubric) receipts.
- **Loop.** Layout and critic failures share the MK-7 budget of two ideas of three attempts each (#3772). A post that still fails is never queued with `quality_warning`; its slot is saved and cancelled at once with the findings as the reason.

### MK-9 The post enters the database

- **Trigger.** `POST /intake/posts` (existing route, extended).
- **Input.** Existing fields `id`, `social_account_id`, `format`, `scheduled_at`, `text`, `media`, plus `idea` (`id`, `angle`, `hook`, `pillar`, lineage, `scope[]`, `sources[]`), `design_template_id`, `approval_reasons[]`, `rotation_override_note`, `external_publisher`, `quality_checks[]` and `links[]` (see MK-13).
- **Output.** `201` with the post as stored, including `status`, `approval_mode` and `approval_reasons`.
- **Saved fields.** `post.status` is `drafted` when `approval_mode` is `explicit_required`, else `scheduled`. `post.approval_reasons text[]`; `post.approval_mode` is generated: `auto_window` when there are no reasons, else `explicit_required`. `post.rotation_override_note`, `post.external_publisher` (`blotato` in Phase 1). `post_quality_check` rows on text version 1.
- **Database rules.** A deferred check at commit requires these reasons when the facts hold: `video` for format `video`; `new_template` when the template is not approved; `rotation_override` when any intake rotation rule (1-6) is broken, with a note; `ai_detector_warning` when the latest detector attempt is flagged; `quality_warning` when any other latest check is flagged. An `auto_window` post must carry passing (or `not_scored_short`) receipts for `writing_lint`, `compliance_firewall` and `ai_writing_detector`, plus `visual_layout` and `visual_critic` when it has media. A post with `external_publisher` is exempt from `post_engine_publishes_from`; the Phase 2 publisher never claims it.
- **Refusals.** Existing codes stay. New: `422 approval_reason_missing` (`post_approval_reasons`), `422 rotation_conflict` with `rules[]` (`post_rotation`), `422 checks_missing` (`post_checked_before_auto`), `422 identifier_found` with `matches[]` (Engine scan of the text against party names, emails, phones and property addresses, excluding the partners and the brokerage), `422 template_retired`, `422 idea_lineage`, `400 invalid_post` for an unknown field.
- **Shared state.** Rotation checks take a transaction advisory lock per social account and per idea, so two intakes for the same account cannot both pass a weekly limit.

### MK-10 A partner reviews the post

- **Trigger.** App Marketing screen (#2097) calling routes from #2096.
- **Routes and inputs.**
  - `POST /api/engine/marketing/posts/:id/text` with `idempotency_key`, `base_version`, `body`. Saves `post_text` version `base_version + 1` and `post_review(outcome 'edited', text_version)`. On a `scheduled` post with `explicit_required`, the post returns to `drafted` in the same save.
  - `POST /api/engine/marketing/posts/:id/approval` with `idempotency_key`, `text_version`. Saves `post_review(outcome 'approved', text_version)` and moves `drafted` to `scheduled`. When the reasons include `new_template`, the template's `is_approved` becomes `true` in the same save.
  - `POST /api/engine/marketing/posts/:id/cancellation` with `idempotency_key`, `reason`. Moves the post to `cancelled` with `post.reason` and saves `post_review(outcome 'cancelled')`.
  - `text` also takes `approve: true` to save the new version, approve it and schedule the post in one save (#2397).
  - `POST .../pause` with `paused`, `POST .../schedule` with a future `scheduled_at`, `POST .../visual-revision` with `position`, `note` and up to 30 `annotations`, and `DELETE .../visual-revision/:position` (#2397). Pausing and a redraw request move the post to `drafted` and are allowed until it is `publishing`; resuming leaves it `drafted` for a new approval. `POST /intake/posts/:id/media` with `position`, `document_id` replaces a drafted post's slide and resolves its open request.
- **Held posts.** A paused post (`paused_at` set), a post with an open `post_visual_revision`, or a post carrying `quality_warning` or `ai_detector_warning` is never `scheduled` (`post_paused_is_drafted`, `post_visual_revision_holds_post`, `post_flagged_never_scheduled`). The close sweep and the publisher skip it. Approval refuses `409 post_paused`, `409 visual_revision_open`, or `409 quality_flagged`.
- **Window close (2026-12-20 owner ruling, #3766).** The close sweep in the cron, stamped `review_close`, runs at `scheduled_at - 1 hour`. Every unheld, non-flagged `drafted` post (including `new_template`, `video`, and `rotation_override` posts, which show their reasons so the partner can decide whether to object) moves to `scheduled`, and every eligible `scheduled` post nobody edited or cancelled gets `no_response`. `review_close` no longer pauses or cancels posts for lack of approval. Quality-flagged posts (`quality_warning`, `ai_detector_warning`) have not passed or never ran detector/visual checks, stay `drafted` until rewritten (#3772), and never publish.
- **Database rules.** `post_flagged_never_scheduled` (replaces `post_approved_before_scheduled`, #3766): refuses `scheduled`, `publishing`, or `published` whenever `quality_warning` or `ai_detector_warning` is in `approval_reasons`, approved or not. `post_review_approved_by_partner`: an approval row is stamped by an account partner, never a job. `post_text_before_review_closes` allows `drafted` and `scheduled`. One approval per version: unique `(post_id, outcome, text_version)`.
- **Refusals.** `403 not_your_account`; `404 not_found`; `409 version_conflict` when `base_version` or `text_version` is not the latest; `409 review_closed` (`post_text_before_review_closes`, `post_review_in_window`); `409 already_final`; `409 quality_flagged` (`post_flagged_never_scheduled`); `422 identifier_found` on edited text; `422 blank_text`; `400 reason_required` on cancel. A repeated idempotency key returns the first response.

### MK-11 The bridge hands the post over and confirms delivery

- **Trigger.** The 15-minute cron, as the existing `publisher` job, for posts with `external_publisher = 'blotato'`.
- **Behavior.** When a post becomes `scheduled`, the bridge submits its latest text and media to the external scheduler and saves `post_handoff(action 'submit', text_version, external_id)`. A newer text version is resubmitted before the window closes. A cancel sends a cancel and saves `post_handoff(action 'cancel')`. After `scheduled_at + 15 minutes` the bridge reads delivery: on success it moves `scheduled` to `publishing` to `published` in one transaction with `platform_post_id` and `published_at`; on failure, to `failed` with `reason`.
- **Refusals and retries.** A scheduler error leaves the post `scheduled` and retries next minute. A post with no confirmed handoff of its latest version by window close is cancelled with reason `handoff_missing`. No delivery result two hours after `scheduled_at` marks it `failed` with reason `delivery_unconfirmed`.
- **Access.** The scheduler uses the account owner’s workspace key or the shared fallback. [Credential bindings](../../studio/marketing/README.md#publisher-and-meta-credentials)

### MK-12 Readings are recorded

- **Meta daily sync (#2093).** The 15-minute cron runs it once a day as the existing `readings` job, on the first tick from 06:00 America/Chicago that finds no `metric_sync` row for the date, so a missed 06:00 tick catches up later that day. It reads Graph Insights for every published Facebook and Instagram post up to 28 days old and saves `measurement(source 'meta_insights', taken_at = run time)` per metric in `platform_metric`. A metric the platform withholds saves `not_measured_reason`. Each run saves one `metric_sync` row: `source`, `run_on`, `started_at`, `finished_at`, `outcome` (`ok`, `partial`, `failed`, `needs_sign_in`), `posts_read`, `error`. Meta records one global run per date. With mapped tokens, failed accounts leave successful readings available in a `partial` run.
- **LinkedIn Chrome sync, the primary LinkedIn source (Engine #2093, Mac #2095).** A daily Mac Doc Link job at 06:30 America/Chicago (launchd) collects LinkedIn readings.
  - **Due read.** `GET /intake/linkedin-due?on=<date>` returns `{ run_on, posts: [{ post_id, platform_post_id, published_at, checkpoint }] }`: published LinkedIn posts up to 28 days old whose latest passed checkpoint has no `linkedin_chrome` value reading taken since it began. Pass `&owner=<slug>` to read only that partner’s posts. Checkpoints `day_1`, `day_3` and `day_7` begin 24, 72 and 144 hours after `published_at`, so the run before hour 168 takes the day-7 reading. A missed checkpoint is caught up on a later run within 28 days; a reading taken after hour 168 is saved but does not count at day 7.
  - **Collection.** The job first loads one LinkedIn page to confirm the session, even when no post is due, then opens `https://www.linkedin.com/analytics/post-summary/urn:li:activity:<id>/` for each due post, one page at a time, and reads `views`, `reactions`, `comments`, `shares`, `clicks` and `follows`. A metric the page does not show gets reason `not_shown`. A post whose `platform_post_id` holds no activity ID gets reason `no_activity_id` and no page load.
  - **Stop rule.** A signed-out session or a login, verification or CAPTCHA page ends the run at once with outcome `needs_sign_in`. Missing page elements end it with outcome `failed` and `error 'page_changed'`. The job never types, clicks on the challenge, retries, or loads another LinkedIn page after a stop. Every due post not yet read gets six reason rows (`needs_sign_in` or `page_changed`), never zeros.
  - **Submit.** `POST /intake/linkedin-readings` with `{ owner?, run_on, started_at, finished_at, outcome, error, readings: [{ post_id, taken_at, metrics }] }`, where `metrics` maps each of the six LinkedIn metrics to a whole number or `{ not_measured_reason }`. One transaction saves `measurement(source 'linkedin_chrome')` rows and one `metric_sync(source 'linkedin_chrome')` row with `posts_read` counting posts with at least one value.
  - **Refusals.** `400 invalid_run`; `400 unknown_owner` for an unrecognized or ineligible slug; `409 already_synced` for a duplicate run in the same scope; `422 wrong_owner` for a post outside the submitted partner’s accounts; `422 not_linkedin`; `422 not_published`; `422 too_old` (over 28 days); `422 metrics_incomplete` (a reading lacks one of the six metrics); `422 outcome_mismatch` (`ok` carrying a `needs_sign_in` or `page_changed` reason, or `failed` without `error`). Existing `measurement_value_or_reason` and `measurement_after_publishing` stay.
  - **Sync status.** `GET /api/engine/marketing/syncs` returns the latest run for each source and owner, including a separate row for global runs.
- **LinkedIn hand entry, fallback only (#2092).** `POST /api/engine/marketing/posts/:id/day-7-readings` with `idempotency_key` and `readings` mapping each LinkedIn metric to a whole number or `{ not_measured_reason }`. Saves `measurement(source 'entered_by_hand', taken_at = published_at + 168 hours)`. It serves a LinkedIn post past day 7 whose day-7 reading is missing or not measured, and a partner's correction of a Chrome reading. Because it is the latest reading at day 7, it outranks the Chrome reading.
- **Hand-entry refusals.** `422 not_linkedin`, `422 not_published`, `422 before_day_7`, `422 metrics_incomplete` (every reported metric is required), `409 already_entered` (a second hand entry; a Chrome reading does not count). Existing `measurement_value_or_reason` and `measurement_after_publishing` stay.

### MK-13 Clicks and leads are attributed

- **Link minting.** Intake `links[]` items `{ placeholder, destination }` mint a `tracked_link(code, post_id, destination)` each and replace the placeholder in the text with `https://<engine host>/go/<code>`. `code` matches `^[a-z0-9]{7}$`. `destination` must be `https://`.
- **Click.** `GET /go/:code` saves `link_click(code, clicked_at, is_bot)` and answers `302` to the destination. An unknown code answers `404` with a plain page. Nothing about the visitor is stored except `is_bot`, decided at request time from the user agent (link-preview fetchers such as platform unfurlers, and crawlers). The user agent itself is not saved.
- **Attribution.** `POST /api/engine/marketing/attributions` with `idempotency_key`, `party_id`, `post_id`, `how` (`tracked_link`, `lead_said`, `partner_judgment`) and `link_code` when `how` is `tracked_link`. Saves `marketing_attribution`.
- **Refusals.** `422 how_found_not_marketing` (`marketing_attribution_party_found_by_post`) when the party's `how_found` is not `marketing_post`; `422 link_not_for_post`; `409 already_attributed`.

### MK-14 Lessons flow back to the brain

- **Edit diffs (#2096).** After each `edited` review the Engine proposes a `marketing_voice` lesson for the editing partner: a `knowledge_revision` with status `proposed`, `private_to_user_id` the partner, notes holding the before and after sentences and the transferable rule, and `knowledge_source.locator` `post:<id>/v<n>`. When a proposal already exists for that item, the new diff is appended to it rather than opening another (existing `knowledge_revision_one_proposal`).
- **Detector patterns (#2096).** Weekly, recurring flagged spans across `post_quality_check` rows are proposed as a `marketing_learning` revision (shared) or `marketing_voice` revision (personal, when every finding came from one partner's posts).
- **Day-7 interpretations.** A partner may propose a shared `marketing_learning` lesson from the scorecard. Raw numbers stay in `measurement`; the lesson text cites the brief.
- **Approval.** The app uses the existing `POST /api/engine/knowledge/:item/:version/decision` route. Only an approved revision reaches MK-5.
