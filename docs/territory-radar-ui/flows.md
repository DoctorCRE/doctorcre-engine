# Flows

Slices, trace rows, and review findings cite these step IDs (`TRU-1`..`TRU-12`). Never renumber a step.

All shared vocabulary (`RADAR_APP_PATH`, `RADAR_CORRIDORS`, `RADAR_CATEGORY_LABELS`, `RADAR_STAGE_LABELS`, `RADAR_CONFIDENCE_LABELS`, `RADAR_SIGNAL_TIER_LABELS`, `RADAR_PARTNER_STATE_LABELS`, `RadarSnapshot`, `RadarFeed`, `RadarItem`, `RadarCard`, `RadarStateRequest`, `RadarStateResponse`) is imported directly from `shared/territory-radar.ts`. All timestamps displayed to partners use Central time (`America/Chicago`). All examples are synthetic.

## TRU-1 Route, navigation entry, and DoctorCRE v2 shell mount

- Inputs: Signed-in partner navigates to `/territory-radar` (`RADAR_APP_PATH`) from the grouped sidebar navigation, phone navigation, the Monday Morning Home Card, or a Monday email link (`?item=<uuid>` optional deep-link; filter query params optional).
- Result: The App Worker serves `app/territory-radar.html` behind the existing partner session gate (never ungated; unauthenticated callers redirect to sign-in). The page mounts the TypeScript React island `/js/ui-territory-radar.generated.js` inside the DoctorCRE v2 unified workspace shell (`app/css/tokens.css`, `app/css/primitives.css`, `app/css/territory-radar.css`) as one rounded content sheet with a fixed header, filter band, scrollable body, and shared right reading pane (`400px` desktop / bottom sheet phone).
- Saved fields: None. Navigation state and active filters live in the URL search parameters.
- Effects: Partners reach `/territory-radar` in one click from the grouped sidebar (exact sidebar group settled by Q4) and render cleanly in Light, Dark, and Color Assist themes with `0` console errors and `0px` horizontal overflow.

## TRU-2 Monday Morning Home Card visibility and independent read

- Inputs: Signed-in partner loads Home (`/`). Central wall clock (`America/Chicago`) determines whether the current date falls inside the owner-approved visibility window (Q1; default recommendation: Monday 06:30 Central through Wednesday 23:59 Central). Optional per-week collapse flag stored in browser `sessionStorage` under `doctorcre.home.radarCollapsed:<week_of>`.
- Result: When inside the visibility window, `<TerritoryRadarHomeCard />` issues an independent read to `GET /api/engine/territory-radar/snapshot` via `sessionFetch` with a 10-second `AbortSignal.timeout` and strict Zod parsing (`z.config({ jitless: true })`, checking `schema_version === "territory-radar-snapshot.v1"`). Refusals and failures:
  - `404 not_found` (no weekly snapshot stored yet): card omits itself silently on Home so first-run weeks do not add clutter.
  - `422 unauthenticated`: transitions immediately to retired/hidden state (`TRU-10`), never showing stale data.
  - `503 database_unavailable`, network error, or invalid payload: never blocks or delays Home's Email, Your Moves, Today's Schedule, Deal Board, or Lead Board tiles; if a prior snapshot was already loaded, keeps it visible with `"Radar snapshot may be out of date."` and a Retry button; otherwise shows a single compact `"Territory Radar unavailable."` line with Retry.
- Saved fields: Browser `sessionStorage` key `doctorcre.home.radarCollapsed:<week_of>` (`"1"` when collapsed, absent when expanded). Zero server writes.
- Effects: Home keeps its non-scrolling three-column desktop calm (`docs/screens/home-inbox.md`); the compact card sits in column 3 without pushing Email or Your Moves below the fold, and collapses cleanly to a one-line header strip when toggled.

## TRU-3 Monday Morning Home Card states and one-click jump

- Inputs: Validated `RadarSnapshot` response from `TRU-2` (`week_of`, `collector`, `top`, `corridors`, `rumor_watch`, `counts`).
- Result: Renders one of three clear partner states:
  1. **Fresh snapshot (`counts.stories > 0`):** Displays `Week of <Mon D>`, Top Don't-Miss badge count (`top.length`), a summary count line (`<stories> stories · <stage_changes> moved stage`), up to 3 top highlights (each showing corridor pill, title, `Moved from <previous_stage>` badge when present, confidence label, and `[Pinned]` / `[Watching]` indicator when set), and one orange focal action (`Open Territory Radar` linking to `/territory-radar`). Clicking an individual highlight jumps directly to `/territory-radar?item=<item_id>`.
  2. **Collector stale or missing (`collector.missing === true`):** Shows a calm amber warning line (`Sunday harvest did not report on schedule` plus last finished timestamp in Central time when non-null) above any available highlights or quiet-week message.
  3. **Quiet week (`counts.stories === 0`):** Shows a compact one-line quiet-week notice (`Quiet week — no new development signals in this week's window`) and a link to browse All Signals on `/territory-radar?view=all`.
- Saved fields: None.
- Effects: Partners scanning Home on Monday morning see the top development moves in seconds and jump straight into the full Territory Radar screen or a specific signal's reading pane.

## TRU-4 Territory Radar screen header, source freshness pill, and view switch

- Inputs: Signed-in partner on `/territory-radar`; view parameter (`view=snapshot` | `view=all`, default governed by Q2, recommended `snapshot`); `sources` summary from `GET /api/engine/territory-radar` (`enabled`, `ok_last_run`, `failed_last_run`, `last_run_finished_at`) and `collector` summary from `GET /api/engine/territory-radar/snapshot`.
- Result: Renders a fixed header inside the rounded v2 content sheet containing:
  - Page heading (`Territory Radar`) and view switcher tabs (**Weekly Snapshot** and **All Signals**).
  - **Source Freshness Pill:** shows `<ok_last_run>/<enabled> sources healthy` and last Sunday run time in Central time; when `failed_last_run > 0` or `collector.missing === true`, switches to an accessible warning treatment (icon + text label, never color alone) showing the failed-source count or missed-run warning. Activating the pill toggles a compact inline popover explaining that healthy sources still publish normally when individual sources fail.
  - Manual **Refresh** button that revalidates the active view without resetting selected filters.
- Saved fields: Active view stored in URL query param `view` (`snapshot` | `all`).
- Effects: Source health is transparent at a glance without cluttering the signal feed or hiding good signals during partial source failures.

## TRU-5 Weekly Snapshot view (Top 5 Don't-Miss, By Corridor, Rumor Watch)

- Inputs: `GET /api/engine/territory-radar/snapshot` (optional `?week_of=YYYY-MM-DD`), parsed strictly against `RADAR_SNAPSHOT_VERSION`.
- Result: Renders the partner's personalized weekly snapshot in three distinct sections matching the Monday email hierarchy:
  1. **Top Don't-Miss:** Up to `RADAR_TOP_PICKS` (5) numbered cards (`1`..`5`), each displaying corridor, category, current stage, `Moved from <previous_stage>` badge when changed this week, confidence badge, corroboration chip (`+<n> sources` when `corroborations > 0`), source name, published date, and personal state pill (`Pinned` or `Watching`).
  2. **By Corridor:** Sections ordered strictly by `RADAR_CORRIDORS` (8 Core Gulf Coast corridors first, then 2 Extended corridors). Empty corridors are omitted. Pinned cards appear first per Engine personalisation. Each corridor displays up to `RADAR_CORRIDOR_LIMIT` (8) cards; when `more > 0`, renders a `View <more> more in All Signals` action that switches to All Signals pre-filtered to that corridor.
  3. **Rumor Watch:** Up to `RADAR_RUMOR_LIMIT` (5) cards inside a clearly demarcated section with an `Unconfirmed` header note and distinct dashed-border + icon badge on every card so unconfirmed talk is never confused with official filings or reported news.
  - Refusals and edge states: `404 not_found` renders a calm first-run state (`No weekly snapshot yet — check All Signals to browse live signals`); `counts.stories === 0` renders a quiet-week state; `collector.missing === true` shows the collector-stale banner above the sections; `503` renders a retryable error banner while preserving any previously loaded snapshot.
- Saved fields: None (read-only view; mutations happen via `TRU-8`).
- Effects: Clicking any snapshot card opens that signal in the shared right reading pane (`TRU-7`) and updates `?item=<item_id>` in the URL.

## TRU-6 All Signals feed, filter band, keyword search, and cursor pagination

- Inputs: `GET /api/engine/territory-radar` with optional query parameters: `corridor` (from `RADAR_CORRIDORS`), `category` (from `RADAR_CATEGORY_LABELS`), `confidence` (`official` | `reported` | `rumor`), `state` (`active` default | `watching` | `pinned` | `dismissed`), `q` (free text, debounced 250ms, forwarded to Engine's street-abbreviation-aware search), `before` (opaque cursor `detected_at|id`), `limit` (50).
- Result: Renders the fixed DoctorCRE v2 filter band directly beneath the screen header:
  - **Corridor** dropdown grouped into `Core Gulf Coast` (8 corridors) and `Extended` (2 corridors), plus `All corridors`.
  - **Category** dropdown listing all 11 `RADAR_CATEGORY_LABELS`, plus `All categories`.
  - **Confidence** filter chips (`All`, `Official`, `Reported`, `Rumor`).
  - **My State** tabs (`Active`, `Watching`, `Pinned`, `Dismissed`).
  - **Keyword search** input (`/` keyboard shortcut focuses input; placeholder mentions street/corridor/project search) and a `Clear filters` button whenever any non-default filter is set.
  - Chronological signal rows (newest `detected_at` first) showing title, corridor, category, stage + stage-change badge, confidence badge, location/jurisdiction, source name, detected date, and personal state pill.
  - When `next_before` is non-null, renders a `Load more signals` button that fetches the next page with `before=<next_before>`, appends unique items by `id`, and keeps scroll position stable.
  - Refusals: `400 invalid_query` resets malformed URL filter params back to safe defaults and informs the partner; `503` shows inline retry; empty result shows a filter-aware empty state with a `Clear filters` action.
- Saved fields: Active filter values reflected in URL search params (`corridor`, `category`, `confidence`, `state`, `q`).
- Effects: Partners can slice any corridor, category, confidence tier, or personal watch/pin/dismiss list and page smoothly through full signal history.

## TRU-7 Shared right reading pane (desktop 400px / phone bottom sheet)

- Inputs: Selected signal (`RadarItem` from All Signals, `RadarCard` from Weekly Snapshot, or deep-linked `?item=<uuid>` resolved from loaded data or feed fallback).
- Result: Opens the shared DoctorCRE v2 reading pane (`400px` docked on the right at desktop widths `>= 1024px`; accessible modal bottom sheet on phone widths `< 1024px`). Displays:
  - Full title and full summary text (never truncated inside the pane).
  - Location (`location_text` when present) and jurisdiction (`jurisdiction` when present), corridor label, and category label.
  - Stage badge, `Moved from <previous_stage>` + `stage_changed_at` (Central time) when a stage transition occurred, confidence badge, signal tier label (`RADAR_SIGNAL_TIER_LABELS[signal_tier]`), and corroboration count (when available from snapshot).
  - Published and detected dates in Central time.
  - Validated original public source link: `<a href={source_url} target="_blank" rel="noopener noreferrer">` rendered ONLY after strict `https?://` URL validation (any non-HTTP(S) URL is withheld and replaced by plain source text).
  - Watch / Pin / Dismiss / Clear controls (`TRU-8`) and the focal `Ask Doc about this signal` action (`TRU-9`).
  - Closing via Close button or `Escape` removes `?item` from the URL and returns keyboard focus to the triggering card/row.
- Saved fields: Selected signal ID in URL query param `item` (`?item=<uuid>`).
- Effects: Partners inspect complete public evidence and act on a signal without losing their place in the snapshot or filtered feed.

## TRU-8 Private Watch, Pin, Dismiss, and Clear state changes (optimistic + rollback)

- Inputs: Signed-in partner clicks **Watch** (`watching`), **Pin** (`pinned`), **Dismiss** (`dismissed`), or **Clear** (`null`) in the reading pane (clicking an already-active state also toggles to `null`).
- Result:
  1. Guards against retired session (`TRU-10`): if `Session === retired`, ignores the click and triggers no request.
  2. Records `previousState`, applies the optimistic `my_state` immediately in the reading pane and matching cards across cached snapshot/feed views, and assigns a per-item mutation sequence number.
  3. Sends `POST /api/engine/territory-radar/items/:id/state` with `{ state }` via `sessionFetch` (10-second timeout).
  4. **On `200 RadarStateResponse`:** Confirms server state (`state`, `updated_at`) only if the session is still `signed_in` and no newer mutation for the same `item_id` is in flight. When `state === "dismissed"` in `Active` feed or `Weekly Snapshot`, removes the item from the active list and offers an inline `Undo` button (which posts `{ state: previousState }`). Silently revalidates `/api/engine/territory-radar/snapshot` in the background when a snapshot item was dismissed or pinned so Engine refills Top 5 and corridor ordering.
  5. **On `422 unauthenticated`:** Transitions immediately to retired/hidden (`TRU-10`) and clears all private state.
  6. **On `400 invalid_state`, `404 not_found`, `503 database_unavailable`, or network error:** Rolls back the item's `my_state` (and restores a dismissed item to the list) to `previousState` and displays a calm inline status alert with a Retry action.
- Saved fields: Engine persists the partner's private row in `next.territory_radar_partner_state` (`item_id`, `user_id`, `state`, `updated_at`; row deleted when `state` is `null`). The App writes nothing to shared storage.
- Effects: Partner watch/pin/dismiss choices feel instant, never drift out of sync with Engine on failure, and remain strictly private to the signed-in partner.

## TRU-9 Ask Doc handoff from a signal

- Inputs: Signed-in partner activates **Ask Doc about this signal** inside the reading pane (`TRU-7`) for a selected signal.
- Result: Composes a concise, plain-English prefilled question naming the signal's title, corridor label, jurisdiction/location, current stage, and date so Doc's `search_territory_radar` tool locates the exact record and returns sourced `territory_radar_item` links (which `app/src/ui/doc-chat.tsx` already renders safely with `target="_blank" rel="noopener noreferrer"`). Navigates to `/doc-chats#<URLSearchParams({ question })>` (default recommended option in Q3; hash fragment keeps the prompt out of server request logs and Referer headers). The partner always reviews and submits from Doc's composer (never auto-sent, matching `docs/screens/doc.md`).
- Saved fields: None until the partner chooses to send the question in Ask Doc.
- Effects: Connects Territory Radar signals seamlessly to Ask Doc research (comparing against deals, leads, or corridor history) in one click.

## TRU-10 Session retirement and late-read safety (`radar-watch-management.mmd`)

- Inputs: Browser dispatches `doctorcre-session-invalidated` (sign-out or expired session) OR any radar read/mutation receives `422 unauthenticated`.
- Result: Implements the parallel state machine modeled in `app/docs/statecharts/radar-watch-management.mmd`:
  - `Session` transitions `SignedIn -> Retired`; `Read` transitions (`Reading` | `Confirmed` | `Unavailable`) `-> Hidden`.
  - Increments the monotonic `epoch`, calls `AbortController.abort()` on every active fetch, clears in-memory snapshot, feed, watch states, and reading-pane selection, and unmounts private UI in favor of the sign-in notice.
  - **Invariant `RetiredConfirmed`:** A retired session NEVER displays confirmed private watch/pin/dismiss states or personal snapshot data.
  - **Invariant `RetiredReading`:** A retired session NEVER starts another read and silently ignores any late-arriving response or mutation promise whose epoch does not match the active signed-in epoch.
- Saved fields: Clears any in-memory radar state and closes the reading pane.
- Effects: Zero leakage of private watch states after sign-out, even under slow networks or out-of-order responses.

## TRU-11 Resilience, error states, and DoctorCRE v2 accessibility floor

- Inputs: Partial collector failures (`failed_last_run > 0`), stale collector (`collector.missing === true`), Engine `503` / network offline, desktop (`>= 1024px`) and phone (`375px`) viewports, Light / Dark / Color Assist themes, keyboard-only navigation.
- Result:
  - Partial source failures and stale-collector warnings never hide or dim healthy signals.
  - Engine `503` degrades gracefully per surface (independent tile on Home; retry banner preserving cached data on `/territory-radar`).
  - Accessibility & v2 floor: all interactive targets on phone are `>= 44px`; `0px` horizontal overflow; semantic landmarks, `aria-live="polite"` status announcements for filter results and state changes, focus restoration on reading pane close; distinct icons + text labels alongside colors for Official / Reported / Rumor and healthy / failed source status; `0` axe violations; `0` console errors.
- Saved fields: None.
- Effects: Territory Radar matches the full DoctorCRE v2 craft and accessibility bar on both desktop and phone.

## TRU-12 Hermetic unit, statechart, and UI verification tests

- Inputs: Synthetic Gulf Coast fixtures only (zero real client, contact, deal, street-address, email, phone, or secret values).
- Result: TypeScript test suites (`*.test.ts`, zero new `.mjs`/`.js` files) verify:
  - `model.test.ts`: strict Zod parsing (`jitless: true`) of `RadarSnapshot` and `RadarFeed`, rejection of malformed payloads, safe `https?://` link filtering, Central-time visibility window calculation (Monday–Wednesday / DST edge cases), and Ask Doc hash URL encoding.
  - `session-store.test.ts`: every transition in `radar-watch-management.mmd`, enforcing `RetiredConfirmed` and `RetiredReading` with delayed/out-of-order promises, plus Watch/Pin/Dismiss optimistic update, rollback on `503`/`404`, and concurrent mutation sequencing.
  - `territory-radar.test.ts`: Weekly Snapshot sections (Top 5, By Corridor with `more` jump, Rumor Watch unconfirmed badging), All Signals filter sync + `before` cursor pagination, reading pane open/close/Escape focus return, and partial source failure / `503` / `404` states.
  - `territory-radar-card.test.ts`: Home card visibility window, collapse persistence, fresh snapshot / quiet week / stale collector / `404` omission / `503` non-blocking degradation.
- Saved fields: None (hermetic in-memory tests with mocked `fetch`, no network, no live data, no sleeps).
- Effects: Every drawn flow and safety invariant is enforced mechanically in `npm --prefix app run check`.
