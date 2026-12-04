# Flows

Steps `MU-1`..`MU-14` are the drawn behavior. Each names its owner (Engine or App), inputs, outputs, refusals and access. All Engine reads run through `nextPartnerRead` as the signed-in partner, so database row security applies. No step adds a table, column, function, grant or saved field.

Times are Central (`America/Chicago`). A week is the Monday given in `?week=` or chosen in the App. "Active" posts are posts whose status is not `cancelled` or `failed`. `now` passed to a pure function is an ISO instant string.

Every pure App function named below takes one object argument and returns JSON-safe data, so the replay rig can call it as `export(inputs)`. The modules import nothing from React or the browser.

## Stage 1 · Partner workspace

### MU-1 · Resolve the partner view and keep it steady (App)

- **Inputs.** `?partner=` (absent, `mine`, `all`, a partner slug or an owner ID), the `partners` list from the last loaded queue read.
- **Pure function.** `resolvePartnerView({ selection, partners })` in `app/src/ui/marketing-view.ts` returns one of:
  - `{ "kind": "mine", "canonical": null }`
  - `{ "kind": "all", "canonical": "all" }` (only when `partners.length > 1`)
  - `{ "kind": "owner", "id": "<owner id>", "canonical": "<slug, or id when slug is null>" }` (only for a listed owner whose `is_self` is false)
    Every other value, including the self slug, an unknown slug, `all` with one partner, and the empty string, returns the **Mine** result.
- **Address.** When `selection` differs from `canonical` (absent counts as `null`), the App rewrites the address once with `history.replaceState`: it deletes `partner` for `null` and sets it otherwise. It never adds a history entry.
- **Steady switcher.** The App keeps the most recent ready `partners` list while a new week loads, so the switcher never disappears. A failed read keeps the last list and shows the existing "Try again" text.
- **Other query values.** `?tab=` accepts `queue`, `linkedin`, `templates`, `scorecard`, `brain`; anything else becomes `queue` with the same rewrite rule (deleted when `queue`).

### MU-2 · Command header in Mine (App)

- **Inputs.** The Mine-filtered queue (`can_review` posts, Mine accounts), the sync list, the week brief's `day_7.accounts`.
- **Output.** A status strip of four cells, each a button or link that changes the view and nothing else:
  1. **Awaiting your approval**: count of `drafted` posts. Activating it opens Queue with the needs-approval filter on.
  2. **Next auto-publish**: the earliest `scheduled` post with `scheduled_at` after now, as weekday, time and platform; "Nothing scheduled" when none. Activating it opens that post's review workspace (MU-8).
  3. **Your LinkedIn sync**: the self row from `syncFor` (MU-3) as "Current", "Partial", "Needs sign-in", "Page changed" or "No run yet".
  4. **Posting coverage**: "`n` of `m` accounts have a post this week", where `m` is the Mine accounts and `n` those with at least one active post this week.
- **Source of numbers.** Derived from the **Mine**-filtered queue and accounts (self's own accounts plus shared company accounts — every post where `can_review` is true, and every account belonging to self or a company), while **Your LinkedIn sync** reads the self row from `syncFor` (MU-3). `teamSnapshot` (MU-4) still reports self, each other partner, and each company on separate rows. The strip shows in **Mine** only.

### MU-3 · Match each sync to its owner (App)

- **Inputs.** `GET /api/engine/marketing/syncs` rows, now parsed with `owner: { id, slug, name } | null`.
- **Pure functions** in `app/src/ui/marketing-view.ts`:
  - `syncFor({ syncs, source, ownerId })` returns the newest row (by `run_on`, then `finished_at`) for `source` whose `owner?.id === ownerId`; for `meta_insights` it matches `owner === null` and ignores `ownerId`. It returns `null` when nothing matches.
  - `syncNoticeFor({ syncs, partners, view })` returns `"needs_sign_in"`, `"page_changed"` or `"none"`. **Mine** reads the self partner's LinkedIn row; an **owner** view reads that owner's row; **All partners** always returns `"none"` because the snapshot names every partner's state instead.
- **Notice text.** Mine: "Sign in to LinkedIn in Chrome on the office Mac so your day-7 numbers keep syncing." Owner view: "`<Name>`'s LinkedIn sync needs a sign-in on the office Mac." Page changed keeps the existing wording with the owner's name in an owner view.
- **Rule.** Partner A never sees Partner B's LinkedIn notice in **Mine**. A LinkedIn row with `owner === null` is never shown in **Mine** or an owner view; **All partners** lists it once as "Office Mac sync (no partner)" (question Q1).

### MU-4 · Team snapshot in All partners (App)

- **Inputs.** `partners`, `accounts`, `posts`, `linkedin_day_7` from the queue; syncs; `day_7.accounts` from the week brief.
- **Pure function.** `teamSnapshot({ partners, accounts, posts, linkedin_day_7, syncs, day_7_accounts, now })` returns one row per entry of `partners`, in the Engine's order (self, partners by name, companies by name). Each row:

```json
{
	"owner_id": "uuid",
	"name": "Example Partner A",
	"is_self": true,
	"awaiting_approval": 1,
	"scheduled": 2,
	"published": 1,
	"next_auto_publish_at": "2026-12-03T15:00:00+00:00",
	"accounts_total": 2,
	"accounts_with_posts": 1,
	"linkedin_sync": "ok",
	"day_7_measured": 3,
	"day_7_missing": 1,
	"best_engagement_per_view": 0.0412
}
```

- Counts use the owner's posts in the loaded week: `drafted` → `awaiting_approval`, `scheduled` → `scheduled`, `published` → `published`.
- `next_auto_publish_at` is the earliest `scheduled_at` after `now` among the owner's `scheduled` posts, else `null`.
- `linkedin_sync` is `syncFor(...).outcome` for the owner, `"no_run"` when a partner has none, and `null` for a company (no partner sign-in to keep).
- `day_7_measured` counts the owner's `linkedin_day_7` rows with `day_7_complete` or `has_hand_entry`; `day_7_missing` counts the rest.
- `best_engagement_per_view` is the highest `best.engagement_per_view` among `day_7_accounts` whose account belongs to the owner, else `null`. The App computes no engagement of its own.
- **Screen.** A "Team snapshot" table (rows on desktop, stacked cards under 760px) with each partner's name, the counts, a sync badge and the day-7 cells, plus one line for the shared Meta sync. No partner name is written in App code; every label comes from `partners[].name`.

## Stage 2 · Weekly calendar and review

### MU-5 · Choose Calendar or List (App)

- `?view=` accepts `calendar` (default, canonical `null`) and `list`. `resolveQueueView({ selection })` in `app/src/ui/marketing-calendar-model.ts` returns `{ "mode": "calendar", "canonical": null }` or `{ "mode": "list", "canonical": "list" }`; anything else is Calendar with the MU-1 rewrite rule.
- The platform filters and **Needs approval** apply to both views.

### MU-6 · Calendar week (App)

- **Pure function.** `calendarDays({ week, posts })` returns exactly seven entries Monday to Sunday: `[{ "day": "2026-11-30", "post_ids": ["…"] }, …]`. Each post lands on the Central day of `scheduled_at`; posts are ordered by `scheduled_at`, then `id`; posts outside the week are dropped.
- **Card.** Platform, Central time, a thumbnail of the first image media from `/api/engine/marketing/media/:documentId` (`loading="lazy"`, `alt` "Slide 1 of `n`"), "PDF" or "Video" in a quiet tag for non-image media, the status pill from the existing `statusBadge`, and the owner's name in **All partners**.
- **Layout.** Seven columns at 1280px and wider, a horizontally snapping row of day columns from 761px to 1279px, and a stacked day agenda at 760px and narrower. Today's column carries `aria-current="date"`. An empty day says "No posts".

### MU-7 · List view (App)

- The existing day-grouped split list, unchanged in behavior. Selecting a row opens the same review workspace as a calendar card.

### MU-8 · Review workspace (App)

- **Opening.** Activating a card or list row sets `?post=<id>` and opens the workspace: a right-hand panel at 1280px and wider, a full-height sheet below that. `Escape` or **Close** removes `post` and returns focus to the card. An unknown `post` value is removed with the MU-1 rewrite rule.
- **Slides.** For media with more than one item, a switcher shows one slide at a time with **Previous** and **Next**, "Slide `i` of `n`", a thumbnail strip, and Left/Right arrow keys while the switcher has focus. PDF media keeps the existing inline frame and "Open" link.
- **Checks.** Each latest check is a `<details>` row: label, result, score as a percentage when present, and its `findings` strings in a list. The AI writing detector row also shows threshold and word count; its findings are the flagged token windows. "Too short to score" stays as today.
- **Edit diff.** While editing, a **Changes** panel shows `captionDiff({ before, after })` from `app/src/ui/marketing-calendar-model.ts`: word-level runs `[{ "kind": "same" | "added" | "removed", "text": "…" }]`. Tokens are maximal runs of whitespace or of non-whitespace; the longest common token sequence is kept as `same`; where text is replaced, the `removed` run comes before the `added` run; adjacent runs of one kind merge. Joining `same` and `removed` rebuilds `before`; joining `same` and `added` rebuilds `after`. Saving and conflict handling stay exactly as at the pin.
- **Why this angle.** Each source shows its `title` from MU-9 when present, "Approved knowledge" only when `title` is `null`, and "Recent activity pattern" for a spike. A titled source links to `/knowledge?item=<item_id>`.
- **Access.** Read only in **All partners** and owner views, and for posts the partner cannot review, exactly as at the pin.

### MU-9 · Queue read names its sources (Engine)

- **Route.** `GET /api/engine/marketing/queue?week=<Monday>` keeps every field and refusal. Each `posts[].idea.sources[]` entry gains `title: string | null`: the `title` of the highest-version `knowledge_revision` of `item_id` whose status is `approved` or `retired`, read under row security. A spike source and an item the reader cannot see give `null`. Source order is unchanged.

## Stage 3 · Campaign Book templates

### MU-10 · Template gallery read (Engine)

- **Route.** `GET /api/engine/marketing/templates`, exported as `marketingTemplates` from `engine/marketing/templates.ts` and mounted with one `partnerApi.route("/api/engine", marketingTemplates)` line. The router declares `/marketing/templates` and `/marketing/templates/:id/preview`.
- **Order of checks.** No `DATABASE` binding → `503 database_unavailable`. Signed-in user who is not an account partner → `400 unknown_owner`.
- **`200` body.**

```json
{
	"as_of": "2026-12-04",
	"templates": [
		{
			"id": "uuid",
			"name": "Harbor City quarterly carousel",
			"format": "document",
			"is_approved": false,
			"introduced_on": "2026-11-20",
			"retired_on": null,
			"fresh": true,
			"preview": true,
			"uses": { "total": 3, "last_used_at": "2026-11-26T15:00:00+00:00" },
			"cooldowns": [
				{
					"social_account_id": "uuid",
					"platform": "linkedin",
					"handle": "example-dental-co",
					"owner": {
						"id": "uuid",
						"slug": "partner_a",
						"name": "Example Partner A"
					},
					"last_used_at": "2026-11-26T15:00:00+00:00",
					"free_after": "2026-12-17T15:00:00+00:00"
				}
			],
			"day_7": { "posts": 2, "engagement_per_view": 0.0391 }
		}
	]
}
```

- `as_of` is the Central business day. Only templates with `retired_on` null or after `as_of` appear.
- `fresh` is `introduced_on >= as_of - 60 days` (rule 7's window).
- `preview` is true only when the template's document is in the `post_media` bucket with `content_type = 'text/html'`.
- `uses.total` counts active posts with the template, past and future; `uses.last_used_at` is the latest such `scheduled_at` not after now, else `null`.
- `cooldowns` lists each account whose latest active use plus 504 hours (rule 1's 21 days) is after now, ordered by platform, handle, account ID. The App filters it by the partner view; the Engine returns all.
- `day_7` is the entry for this template in `marketing_week(self, <this Monday>).day_7.templates`, else `null`.
- Templates are ordered by `introduced_on` descending, then `name`, then `id`.

### MU-11 · Sandboxed template preview (Engine)

- **Route.** `GET /api/engine/marketing/templates/:id/preview` on the same router.
- **Order of checks.** `:id` not a UUID → `404 not_found` before any binding is read. No `DATABASE` → `503 database_unavailable`. Not an account partner, unknown template, no document, a bucket other than `post_media`, or a content type other than `text/html` → `404 not_found`. No `POST_MEDIA` binding → `503 database_unavailable`. Missing R2 object → `404 not_found`.
- **`200` response.** The stored bytes with exactly these headers:
  - `Content-Type: text/html; charset=utf-8`
  - `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:`
  - `X-Content-Type-Options: nosniff`
  - `Cache-Control: private, no-store`
- **Why.** Campaign Book HTML is our own file, but it is rendered inside the signed-in App. The policy blocks every script, font, frame and network request; only inline styles and `data:` images draw.

### MU-12 · Templates tab (App)

- **Filters.** `?format=` `all` (default) · `document` · `photo_set` · `photo`; `?approval=` `all` (default) · `approved` · `needs_first_approval`. `filterTemplates({ templates, format, approval })` in `app/src/ui/marketing-templates-model.ts` returns the matching template IDs in the Engine's order; invalid values act as `all` and are removed with the MU-1 rewrite rule.
- **Card.** A live preview when `preview` is true: `<iframe sandbox="" loading="lazy" referrerpolicy="no-referrer" title="<name> preview">` sized 1080 × 1350 CSS pixels and scaled down with a CSS transform to the card width; otherwise a quiet format tile. Then the name, format, "Approved" or "Needs first approval", a freshness tag ("New in the last 60 days" or "Older than 60 days"), resting tags ("Resting on LinkedIn · `<handle>` until Dec 17") filtered to the partner view's accounts, and day 7 ("3.9% engagement per view · 2 posts" or "No day-7 numbers yet").
- **Access.** Read only for every partner and view. Approving a template stays where it is today.

## Stage 4 · Scorecard and brain

### MU-13 · Brain read (Engine)

- **Route.** `GET /api/engine/marketing/brain?week=<Monday>`, exported as `marketingBrain` from `engine/marketing/brain.ts` and mounted with one `partnerApi.route("/api/engine", marketingBrain)` line. The router declares `/marketing/brain`.
- **Order of checks.** `week` not a Monday → `400 invalid_week` before any binding is read. No `DATABASE` → `503 database_unavailable`. Not an account partner → `400 unknown_owner`.
- **`200` body.**

```json
{
	"week_start": "2026-11-30",
	"averages": {
		"ideas": [
			{
				"idea_id": "uuid",
				"angle": "…",
				"hook": "…",
				"pillar": "…",
				"posts": 2,
				"engagement_per_view": 0.0412,
				"platform_post_counts": { "linkedin": 2 }
			}
		],
		"templates": [
			{
				"design_template_id": "uuid",
				"name": "…",
				"format": "document",
				"posts": 2,
				"engagement_per_view": 0.0391,
				"platform_post_counts": { "linkedin": 2 }
			}
		]
	},
	"knowledge": [
		{
			"item_id": "uuid",
			"version": 3,
			"title": "…",
			"notes": "…",
			"topic": "marketing_claims",
			"effective_on": "2026-11-02",
			"is_private": false
		}
	]
}
```

- `averages` are `marketing_week(self, week).day_7.ideas` and `.templates` joined to `idea` and `design_template` by ID, ordered by `engagement_per_view` descending, then ID. Every averaged ID has its row, so names are never missing.
- `knowledge` lists, per visible item, the highest-version revision with status `approved`, `effective_on <= as_of` and `expires_on` null or after `as_of`, tagged with `marketing_claims`, `marketing_playbook`, `marketing_visuals` or `marketing_voice`. One row per item, using the first of those topics in that order. Ordered by that topic order, then `title`, then `item_id`. `is_private` is `private_to_user_id is not null`. Row security already limits private items to the signed-in partner.

### MU-14 · Scorecard names and the Brain & voice tab (App)

- **Scorecard.** Idea and template averages read names from the brain read's `averages`; "Earlier idea" and "Earlier template" are removed. Everything else in Scorecard stays. **Proposed lessons** move out of Scorecard.
- **Brain & voice tab.** Sections "Claims we can make", "Playbook", "Visual rules", "Your voice" and "Proposed lessons":
  - The first three list shared approved revisions with title, notes, effective date and an "Open in Knowledge" link to `/knowledge?item=<item_id>&version=<version>`.
  - **Your voice** shows `marketing_voice` rows only in **Mine**. Any other view shows "Each partner's voice guide is private." and never renders voice rows.
  - **Proposed lessons** are `lessons.revisions` with status `proposed` from the week brief, each with **Approve** and **Decline** on the existing decision route, enabled only in **Mine**, with the existing conflict wording.
- **Craft.** Uses only `app/css/tokens.css` custom properties, so light and dark follow the App theme. Text and controls meet WCAG AA 4.5:1 in both themes. Status pills tint their background at most 9% of the status color: the pin's 16–18% tint measures 3.7–4.3:1 for `*-ink` text in the light theme, so A1 lowers it in `app/css/marketing.css`. Layout holds at 1440px, 1280px and 390px with no horizontal page scroll.

## Access summary

| Data                                 | Who sees it                                                          | Enforced by                                                    |
| ------------------------------------ | -------------------------------------------------------------------- | -------------------------------------------------------------- |
| Posts, accounts, templates, averages | Every account partner                                                | `nextPartnerRead` + partner check                              |
| Editing, approving, cancelling posts | Account owner, or any partner on a company account, in **Mine**      | Existing review routes                                         |
| A partner's LinkedIn sync notice     | That partner in **Mine**; others only by name in owner and All views | MU-3 owner match                                               |
| Voice guide                          | Its own partner only                                                 | Knowledge row security; App hides the section outside **Mine** |
| Lesson decisions                     | The signed-in partner in **Mine**                                    | Existing decision route                                        |
| Template preview bytes               | Account partners, script-free                                        | MU-11 headers + `sandbox=""`                                   |
