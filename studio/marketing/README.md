# Studio marketing

Run the jobs under the partner’s macOS login. Install the Engine’s Node dependencies with `npm ci`. Give the jobs an absolute path to a private Node environment file containing `ENGINE_ORIGIN`, `ENGINE_ACCESS_CLIENT_ID`, and `ENGINE_ACCESS_CLIENT_SECRET`. Add `SIGHTENGINE_USER` and `SIGHTENGINE_SECRET` when a weekly plan uses external images.

## LinkedIn

Use a normal window in the partner’s signed-in Chrome. In that Chrome, enable **View → Developer → Allow JavaScript from Apple Events** and grant Chrome Automation to the job’s launcher. The collector opens one temporary tab in that window and reads the English-language feed and analytics pages there.

Replace the path placeholders in the [LinkedIn LaunchAgent](launchd/com.doctorcre.marketing-linkedin.plist) before installing it into the partner’s GUI launchd domain. macOS must use the America/Chicago system time zone for the 06:30 schedule. The job derives the Engine run date in America/Chicago, including across daylight saving changes. Run `runtime.ts linkedin <owner>` in that partner’s Chrome session, or add the slug after `linkedin` in the LaunchAgent arguments. Omitting the slug keeps the original collector behavior across all due LinkedIn posts.

## Weekly content plan

In Marketing → Queue, open **Weekly content plan** for the selected week. Use approved shared Knowledge with public source links to supply questions and claims. For example, add the `lease_terms` topic for renewal questions or `purchase_and_ground_up` for ownership questions. Use **Revise in Ask Doc** to work on a draft before handing a social post to Studio for normal queue review. A queued plan draft waits, flagged, until the next revisions run checks it like any weekly draft (see [Recheck flagged drafts](#recheck-flagged-drafts)).

## Weekly drafts

For an existing database apply [the guidance migration](../../schema/add-marketing-guidance.sql) before deploying Engine, then update Studio. Weekly drafts and slide redraws read the account's approved guidance from Engine on each run. This uses today's Central date, including for a future scheduled week. Overdue guidance is left out on its review date, after 90 days for lender terms, asking rents and vacant areas or 365 days for other rules. The plan can narrow platforms or jobs on a matching revision and supply its voice lint patterns when the text matches. A redraw applies the narrowing from the plan whose slot drafted the post, or else the plan whose slots name the post's account. Engine supplies the rule text. A missing guidance response stops the draft.

No post is queued while a check flags its quality or AI writing (owner ruling 2026-12-20). Each slot gets up to two ideas with three attempts each: the draft, then two rewrites. After three flagged attempts Studio drops that draft and its receipts, steers away from its angle and lead signal, and drafts a fresh idea. If the second idea also fails, the slot gets no post. Studio saves the last draft and cancels it at once with the reason `Quality checks failed: <findings>`, so the queue shows why the slot is empty. The job lists skipped slots on standard error and exits with status 1.

Studio sends the guidance hash when saving, and a banked post spec carries `guidance_hash` from the account's guidance read. When any rules apply, Engine refuses new drafts and replacements without the matching hash. Engine checks it at intake, slide replacement and explicit approval. If guidance changes, cancel the affected draft and use a fresh post ID. Older drafts without a hash still require current access to any linked training. Publication timing and approval modes are unchanged.

Install Python Playwright for local Chromium rendering and PyTorch, Transformers, SentencePiece, and safetensors for the local Desklib model. Point the plan at the Python interpreter, Chromium executable, and an already downloaded model snapshot. The model process loads its tokenizer and weights from that directory in offline mode. [Desklib model card](https://huggingface.co/desklib/ai-text-detector-v1.01) · [Playwright for Python](https://playwright.dev/python/docs/intro)

Give the [weekly LaunchAgent](launchd/com.doctorcre.marketing-weekly.plist) the current private weekly plan. Use an explicit Monday date for `week`, or set it to `"auto"` for the upcoming Monday in America/Chicago, including today if it is Monday. A single-partner plan puts `owner`, `slots`, and `knowledge` at the top level. A roster keeps `week` and runtime settings at the top level and supplies one `{ owner, slots, knowledge }` entry per partner in `partners`. Top-level `knowledge` is optional in a roster. Each run receives the shared entries and its own knowledge. The job waits for every partner and reports any failures together. Each slot names the social account, publication time, post format, and Campaign Book template when it uses one. Use the same post ID if the operator needs to re-run a planned slot. The Engine refuses a second post with that ID. The LaunchAgent template runs Mondays at 07:00 in the system time zone.

Choose the partner’s installed Doc Link driver in `doc.provider` and `doc.binary`. Supply the slot plan and the following local commands in the [runtime configuration](runtime.ts) as arrays containing an executable followed by any arguments. Each command reads one JSON value from standard input and writes one JSON value to standard output.

- `external_signals` receives an empty object and returns an array of public findings with `title`, `notes`, and an HTTPS `url`. Entries can include `category` and an ISO `published_at` date or datetime.
- Optional `territory_signals` replaces the live Territory Radar read for local testing. It receives an empty object and returns an array of signals in the [`territorySignal`](signals.ts) shape. Without it, each run reads the last 14 days of the owner's undismissed radar filings from `/intake/territory-signals`. The weekly brief ranks these signals alongside public findings and internal spikes.
- Optional `copy_critic` receives `{ slot_ticket, draft }` after copy lint and the firewall pass. Return `passed`, `findings`, and five booleans in `checks` for `scroll_stop`, `rule_of_one`, `specificity`, `platform_native`, and `counterpart_respect`. Failed findings feed the next attempt and the writing-lint receipt.
- `visual_critic` receives temporary local media paths and content types. Configure an independent vision model with the approved Campaign Book rubric. Return its provider and a list of actionable findings.

Slots support LinkedIn, Instagram, Facebook, and X. For photos, the studio can generate an editorial chart, corridor map, lease redline, or financial ledger. Photo sets and documents use carousels, and video slots use prepared media. Install FFmpeg and ffprobe for the opening hook and safe-zone checks on portrait videos (prepared 9:16 video pixels stay clear of the top 14%, bottom 20%, and right 15% platform overlay margins). Set a slot's optional `presentation` to choose a format. Generated visuals use 1080 × 1350 JPEGs or a portrait PDF for document slots. Optional `brand_mark` points to a local PNG, JPEG, WebP, or SVG for generated visuals on brokerage platforms.

Personal X captions use a 280-character limit unless the slot sets `long_posts` to true. Set `brand_terms` in the plan or slot to flag brokerage terms in X copy. Generated X visuals omit the brand mark.

Doc receives a slot ticket with the audience, hook archetype, format, Central quarter, offer rung, and lead signal. Hook and offer rotation use recorded values when available. When Engine history omits either value, Studio rotates it by account, Central ISO week, and slot order. At a steady weekly cadence, each hook appears once every eight slots and three of every four slots use no offer. Use optional `platforms` and `jobs` arrays to scope approved knowledge. Weekly drafts use the `organic` job. Optional top-level `exemplars` contains approved `{ platform, post, edits? }` entries whose edits contain `before`, `after`, and `note`. Personal drafts receive exemplars for the active platform, recent partner caption edits and weekly visual revision notes. Company drafts omit that private history and use rules visible to all partners.

Facebook checks the first 125 characters and counts external-link posts per account in the Central calendar month. A draft over the two-post cap is flagged and rewritten like any other finding. For prepared video, put any draft beat-one on-screen headline on the first line of the first slide copy block. Instagram carousels with generated or template slide copy need a separate headline on slide two. Rendered 9:16 text stays within x 140–940 and y 270–1240 at 1080 × 1920.

For HTML templates, mark slide panels with `data-marketing-slide` and copy fields with `data-marketing-copy`. Existing Campaign Book templates can also use the `main` panel, its direct `section` children, and their headings and paragraphs. Put one draft copy field per line.

The weekly runtime uses external signals during drafting. Saving them as draft knowledge revisions requires an Engine intake contract. The integrated Engine currently provides the offline marketing knowledge loader for that write. [Marketing drawing](../../docs/marketing-engine/flows.md#mk-4-zero-chore-fuel-is-gathered) · [Offline loader](../../scripts/load-marketing-knowledge.ts)

## Redraw annotated images

Run `runtime.ts revisions <plan.json>` with the private intake environment. Reuse the weekly plan or supply a plan with `python`, `chromium`, `doc`, `visual_critic`, and optional `brand_mark` and `brand_terms`. The job checks the current Central week and the next two weeks. To choose weeks, add comma-separated Monday dates after the plan path. Each redraw downloads the current slide from the Engine and renders a copy with the partner's marks numbered in annotation order. Doc receives the current slide as attached image 1 and the marked-up copy as attached image 2. The job deletes both temporary files after the redraw. If either image cannot be produced, Doc receives the reason and the redraw continues.

Set optional `revision_failures` to a private JSON file path to cap retries. After three runs in a row fail on the same request, the job skips it and reports it as `paused_after_failures` until the partner edits it or opens a new request. A successful redraw clears the count.

Replace the placeholders in the [revisions LaunchAgent](launchd/com.doctorcre.marketing-revisions.plist) and install it in the partner’s GUI launchd domain to check every 15 minutes. Review uploaded replacements in Queue’s Before/After Compare view and approve the draft there. If a redraw fails, the job reports the post, slide, and findings on standard error after processing the remaining requests.

## Recheck flagged drafts

When the revisions plan is a full weekly plan, each revisions run also rechecks every drafted post in the same weeks that still carries `quality_warning` or `ai_detector_warning`. That covers plan drafts queued from the App and banked posts saved before this rule. The flagged text is the first attempt, followed by the same rewrite and fresh-idea loop as a weekly slot, under the plan of the partner who drafts for the post's account. A passing result replaces the draft in its slot through `POST /intake/posts/:id/replace`, and the rewrite keeps the draft's idea unless it is a fresh one. Otherwise that call cancels the draft with the findings. A draft that an overlapping run has already settled is skipped. The job reports cancellations and failures on standard error and exits with status 1.

## Banked posts

Check a bank file offline with `node studio/marketing/enqueue.ts <spec.json> --dry-run`. Enqueue it with `node studio/marketing/enqueue.ts <spec.json> --plan <plan.json>`, using the weekly plan. Each spec needs an `idea` with `angle`, `hook` and `pillar`. The dry run refuses any spec with a lint, firewall, media or video-layout finding. A live run drafts each spec as a weekly slot, with the spec as the first attempt, so it earns the detector, layout and critic receipts or is rewritten. A post that passes is queued with no quality reason. Unchanged text keeps the spec's `guidance_hash`. A post that cannot pass is reported as `skipped`, and its slot is cancelled with the findings.

## Publisher and Meta credentials

The Engine accepts `BLOTATO_API_KEYS` as a JSON object keyed by partner slug and `META_INSIGHTS_TOKENS` as a JSON object keyed by platform account ID or partner slug. Meta checks the account ID first. Both bindings accept a `default` entry and fall back to the existing `BLOTATO_API_KEY` or `META_INSIGHTS_TOKEN` when a valid map has no matching entry.
