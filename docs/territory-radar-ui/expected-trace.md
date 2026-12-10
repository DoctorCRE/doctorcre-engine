# Expected trace · Territory Radar App UI & Monday Home Card (#2533)

- drawing_sha: 5cf4b88d46ddc85f1c481b8b28bc0dec733a89f6
- scenario: On Monday 2026-12-14 at 08:15 Central a signed-in partner scans the Monday Radar card on Home, jumps into `/territory-radar`, works the Weekly Snapshot and All Signals, acts on signals with Watch, Pin and Dismiss, hands one to Ask Doc, and finally loses the session while reads and a save are still in flight.
- fixture: `territory-radar-ui-trace.v1`: one synthetic Gulf Coast partner, a mocked `fetch` for `/api/engine/territory-radar*`, a fake clock set to Central time, an in-memory `sessionStorage`; all records made up.

Derive every row from the approved drawing alone. Fixture values below are chosen by this trace, not drawn. Where the drawing leaves the exact wording or format open, the row states a predicate (contains, is non-empty, is a string) rather than an exact value.

## Final result

The partner ends on the sign-in notice with `Session: Retired` and `Read: Hidden`. The in-memory snapshot, feed, `my_state` values and reading-pane selection are all empty. Every fetch that was in flight at retirement was aborted and no late response repainted anything. Along the way the partner saw the Monday card (fresh, collapsed, re-expanded, stale-collector, quiet, hidden, 404 and 503 forms) without any sibling Home tile being blocked. They saw the Weekly Snapshot and All Signals on `/territory-radar`, the 400px reading pane with one safe `https:` link and no `javascript:` link, three saved states for Signal A with the Engine row deleted at the end, one rolled-back save for Signal C, and an Ask Doc composer prefilled through the URL fragment and never sent. Proof of completion: the four test files `model.test.ts`, `session-store.test.ts`, `territory-radar.test.ts` and `territory-radar-card.test.ts` pass hermetically with no network, no sleeps and no new `.mjs` or `.js` files, with `0` console errors and `0` axe violations in the screen checks.

## Fixture

- Partner: one signed-in partner (`user_id` synthetic, never shown). Clock: Monday 2026-12-14 08:15 Central (`2026-12-14T14:15:00Z`), `America/Chicago` (CST, UTC-6). `week_of` is `2026-12-14`. Sunday collector run finished `2026-12-14T02:12:00Z` (Sunday 2026-12-13 8:12 PM Central).
- Sources: `enabled 54`, `ok_last_run 52`, `failed_last_run 2`, `last_run_finished_at "2026-12-14T02:12:00.000Z"`. `collector.missing false` unless a row says otherwise.
- Snapshot: `counts { stories 14, items 16, stage_changes 2 }`. `top` has 5 cards: A, B, E, F, G. `corridors` in `RADAR_CORRIDORS` order: `pensacola` (8 cards, `more 2`, includes A), `santa-rosa` (1 card, E), `eastern-shore` (2 cards, B first because pinned). `rumor_watch` holds C.
- Signal A `a0000000-0000-4000-8000-000000000001`: "Westside Outpatient Surgery Center — site plan review", `pensacola`, Official, Medical, stage `hearing_scheduled`, `previous_stage filed`, jurisdiction "Escambia County", tier 2, 2 corroborations, `https://example.org/radar/a`, `my_state null`.
- Signal B `...0002`: "Bayfront Commons Phase II retail & office pad", `eastern-shore`, Reported, Mixed use, `announced`, `my_state pinned`.
- Signal C `...0003`: "Drive-thru coffee concept rumored near State Road 85 corridor", `okaloosa`, Rumor, Restaurant, `rumored`, `my_state null`.
- Signal D `...0004`: "14-acre commercial tract closing on Highway 59", `south-baldwin`, Official, Land sale, `land_sold`, `my_state null`. Signals E, F, G, H are plain synthetic extras; H carries `source_url "javascript:alert(1)"` at the rendering layer.
- Feed (`state=active`): 60 items newest first, page 1 holds 50 with `next_before` a non-empty opaque string, page 2 holds 10 with D first and `next_before null`. Ask Doc target `/doc-chats`.

## Row S01 · Home card shows a fresh Monday snapshot

- **Drawing** TRU-2, TRU-3 (flows.md:16-17, 28)
- **Inputs** Partner opens Home `/` at Monday 08:15 Central, inside the window. `GET /api/engine/territory-radar/snapshot` returns `200` with the Fixture snapshot (`schema_version "territory-radar-snapshot.v1"`).
- **Result** One independent read via `sessionFetch` with a 10-second `AbortSignal.timeout`, parsed strictly with `jitless: true`. The card shows `Week of Dec 14`, a Top Don't-Miss count of `5`, the line `14 stories · 2 moved stage`, and 3 highlights: A (corridor pill, title, `Moved from Filed`, confidence label), B (`Pinned`), E. One focal action `Open Territory Radar` links to `/territory-radar`.
- **Saved fields** None.
- **Effects** Email, Your Moves, Today's Schedule, Deal Board and Lead Board stay visible, unblocked and unmoved. Exactly one snapshot request was made by the card.
- **Next** S02
- **Stand-in** Mount the card with the parsed Fixture snapshot already in hand, with the same 3 highlights and `Open Territory Radar` link. Saved state none. Effects as above.
- **Check** agree

## Row S02 · Home card collapses and re-expands

- **Drawing** TRU-2 (flows.md:16, 21-22)
- **Inputs** S01 state. Partner collapses the card, then expands it again. Week key is `2026-12-14`.
- **Result** On collapse the card shrinks to a one-line header strip. On expand it returns to the S01 content.
- **Saved fields** Browser `sessionStorage` key `doctorcre.home.radarCollapsed:2026-12-14` is the string `"1"` while collapsed and absent after expand. No server write: zero `POST` requests.
- **Effects** The Home layout stays three-column and non-scrolling, with Email and Your Moves not pushed below the fold. A reload while collapsed renders the strip with the same key.
- **Next** S03
- **Stand-in** Preset `sessionStorage` to the collapsed key and render the strip. Then remove the key and render the full card.
- **Check** agree

## Row S03 · Home card follows the Central-time window

- **Drawing** TRU-2 (flows.md:16-17)
- **Inputs** Fake clock at Monday `2026-12-14T12:29:00Z` (06:29 Central), then `2026-12-14T12:30:00Z`, then Wednesday `2026-12-17T05:59:00Z` (23:59 Central 12-16), then Thursday `2026-12-17T06:00:00Z` (00:00 Central 12-17).
- **Result** Hidden at 06:29, shown at 06:30, shown at Wednesday 23:59, hidden Thursday 00:00. Thursday through Sunday are all hidden.
- **Saved fields** None.
- **Effects** When hidden, no card DOM is rendered and the card issues no snapshot request. Other Home tiles are unaffected.
- **Next** S04
- **Stand-in** Replace the clock with a boolean `insideWindow` computed by hand for each of the four instants and render accordingly.
- **Check** agree

## Row S04 · Home card handles 404 and 503 without blocking Home

- **Drawing** TRU-2, TRU-11 (flows.md:18, 20, 119-120)
- **Inputs** Clock Monday 08:15. Three runs: snapshot `404 not_found`; snapshot `503 database_unavailable` with no earlier snapshot; snapshot `503` after S01's snapshot was already loaded. Then the partner activates Retry and the Engine returns `200` with the Fixture snapshot.
- **Result** `404`: the card renders nothing and shows no message. `503`, first load: one compact `Territory Radar unavailable.` line with a Retry button. `503`, after a loaded snapshot: the prior highlights stay visible with `Radar snapshot may be out of date.` and a Retry button. Retry success returns the S01 content.
- **Saved fields** None.
- **Effects** In every run, Email, Your Moves, Today's Schedule, Deal Board and Lead Board render on time and are interactive. The card never throws to an error boundary.
- **Next** S05
- **Stand-in** Render each of the four card states directly from a state value (`omitted`, `unavailable`, `stale`, `fresh`) and assert sibling tiles render.
- **Check** agree

## Row S05 · Home card shows stale-collector and quiet-week states

- **Drawing** TRU-3 (flows.md:29-30)
- **Inputs** Run 1: snapshot with `collector { missing true, last_run_finished_at "2026-12-12T02:12:00.000Z" }` and `counts.stories 14`. Run 2: `collector.missing true` with `last_run_finished_at null`. Run 3: `counts.stories 0`, `collector.missing false`.
- **Result** Run 1: an amber line `Sunday harvest did not report on schedule` with the last finished time in Central above the highlights. Run 2: the same line with no timestamp. Run 3: the one-line notice `Quiet week — no new development signals in this week's window` and a link to `/territory-radar?view=all`.
- **Saved fields** None.
- **Effects** In Run 1 the highlights still render below the warning. In Run 3 there are no highlights and no `Open Territory Radar` action is required by the drawing.
- **Next** S06
- **Stand-in** Render the card from each hand-built snapshot value and assert the three strings and the link target.
- **Check** agree

## Row S06 · Highlight click opens the gated screen on Signal A

- **Drawing** TRU-1, TRU-3, TRU-7 (flows.md:9-12, 28, 72)
- **Inputs** Home with the S01 snapshot. Partner clicks Signal A's highlight. The browser requests `/territory-radar?item=a0000000-0000-4000-8000-000000000001` with a signed-in session.
- **Result** The App Worker serves `app/territory-radar.html` behind the partner session gate and mounts `/js/ui-territory-radar.generated.js` in the v2 shell with the Weekly Snapshot as the active view. The deep-linked item resolves from the loaded snapshot and the reading pane opens on A. An unauthenticated request instead redirects to sign-in.
- **Saved fields** URL query param `item` is A's UUID. No server write.
- **Effects** The page renders in Light, Dark and Color Assist with `0` console errors and `0px` horizontal overflow. The sidebar entry sits in the Practice group.
- **Next** S07
- **Gap** The route, island and shell cannot be stood in for by a smaller piece. It prevents S07-S19, which all need the mounted screen.
- **Check** agree

## Row S07 · Header, freshness pill and view switch

- **Drawing** TRU-4 (flows.md:36-42)
- **Inputs** Partner closes the pane from S06. `GET /api/engine/territory-radar` and the snapshot return the Fixture sources (`52` ok, `2` failed). Partner activates the pill, then Refresh, then the All Signals tab and back.
- **Result** The header holds the heading `Territory Radar`, the tabs `Weekly Snapshot` and `All Signals`, a Refresh button, and the pill `52/54 sources healthy` with the Sunday 8:12 PM Central run time. Because `failed_last_run > 0`, the pill shows an icon plus a text label for `2 failed`, not color alone. Activating the pill opens a compact popover saying healthy sources still publish when individual sources fail. Refresh revalidates the active view and keeps the filters.
- **Saved fields** URL query param `view` is `snapshot` or `all`; the default resolves to `snapshot`. `item` is removed on close.
- **Effects** Every healthy signal stays visible and undimmed.
- **Next** S08
- **Stand-in** Render the header from the `sources` and `collector` values and assert the pill text, warning label and tabs.
- **Check** agree

## Row S08 · Weekly Snapshot sections

- **Drawing** TRU-5 (flows.md:46-52)
- **Inputs** Fixture snapshot on the `snapshot` view.
- **Result** Top Don't-Miss shows 5 numbered cards `1`..`5` led by A, with corridor, category, stage, `Moved from Filed` on A, a confidence badge, `+2 sources` on A, source name, published date and a `Pinned` pill on B. By Corridor lists `pensacola`, `santa-rosa`, `eastern-shore` in that order with empty corridors omitted, B first in `eastern-shore`, and `pensacola` showing 8 cards. Rumor Watch has an `Unconfirmed` header note and C as a dashed-border card with an icon badge, labelled `Unconfirmed rumor`.
- **Saved fields** None.
- **Effects** Clicking a card opens that signal in the reading pane and sets `?item=<item_id>`.
- **Next** S09
- **Stand-in** Render each section from its slice of the snapshot and assert order, badges and the pill.
- **Check** agree

## Row S09 · Corridor "more" link opens All Signals for that corridor

- **Drawing** TRU-5, TRU-6 (flows.md:49, 57)
- **Inputs** Partner activates `View 2 more in All Signals` under `pensacola`.
- **Result** The view switches to All Signals, filtered to `corridor=pensacola`. One `GET /api/engine/territory-radar` is made with `corridor=pensacola` and effective state `active` (`state=active` or omitted as default).
- **Saved fields** URL query params `view=all` and `corridor=pensacola`.
- **Effects** The filter band shows `Pensacola · Escambia` in the Corridor dropdown. Rows are the Engine's items for that corridor.
- **Next** S10
- **Stand-in** Set the URL to `view=all&corridor=pensacola` and mount the feed with the corridor-filtered fixture page.
- **Check** corrected: `TRU-6` (`flows.md:57`) marks `state` optional with `active` default (`engine/territory-radar/routes.ts:36`), so `state=active` may be sent or omitted on the wire.

## Row S10 · Filter band and keyword search

- **Drawing** TRU-6 (flows.md:57-64, 67)
- **Inputs** Partner sets Corridor to `All corridors`, presses `/`, types `hwy 59`, waits past the 250ms debounce.
- **Result** The Corridor dropdown has groups `Core Gulf Coast` (8) and `Extended` (2). Category lists 11 labels plus `All categories`. Confidence chips are `All`, `Official`, `Reported`, `Rumor`. My State tabs are `Active`, `Watching`, `Pinned`, `Dismissed`. The search input placeholder mentions street, corridor, and project search, and `/` focuses it. One request carries `q=hwy 59`, and the list shows D with stage `"Land sold"` (`land_sold`) newest first. A `Clear filters` button is shown because a non-default filter is set.
- **Saved fields** URL params `q` (decodes to `hwy 59`), with `corridor` absent.
- **Effects** A polite status announces the result count. Rows show title, corridor, category, stage and any change badge, confidence, location and jurisdiction, source name, detected date, and personal state pill when set.
- **Next** S11
- **Stand-in** Mount the feed with `q=hwy 59` in the URL and the D-only fixture response.
- **Check** corrected: `TRU-6` (`flows.md:63-64`) and `shared/territory-radar.ts:66` display `RADAR_STAGE_LABELS.land_sold` (`"Land sold"`), specify a street/corridor/project search placeholder, and render the personal state pill only when `my_state` is non-null.

## Row S11 · Cursor pagination and feed refusals

- **Drawing** TRU-6 (flows.md:65-66)
- **Inputs** Partner activates `Clear filters`. Page 1 returns 50 items and non-null `next_before`. Partner activates `Load more signals`. Then: `?confidence=bogus` gives `400 invalid_query`; a `503`; a filter with no results.
- **Result** After clear, the request has no non-default filter params (`corridor`, `category`, `confidence`, `q` absent; `state=active` or omitted) and shows 50 rows. Load more sends `before=<next_before>` (with effective `limit=50`, sent or omitted default), appends the 10 page-2 items starting with D and skips any `id` already shown, ending at 60 unique rows with the button gone when `next_before` is null. `400` resets the URL filters to safe defaults and tells the partner. `503` shows an inline retry. An empty result shows a filter-aware empty state with `Clear filters`.
- **Saved fields** Filter URL params removed after clear; `before` is a request value only.
- **Effects** Scroll position stays stable on append.
- **Next** S12
- **Stand-in** Mount the feed with page 1 loaded and call the load-more handler with the page-2 fixture.
- **Check** corrected: `TRU-6` (`flows.md:57, 65`) and `verification.md:21` make `state=active` and `limit=50` optional defaults on Engine (`routes.ts:36, 44`).

## Row S12 · Reading pane with safe source link

- **Drawing** TRU-7 (flows.md:72-81)
- **Inputs** Partner selects A in the list and presses `Escape`, then opens H (carrying `source_url "javascript:alert(1)"` at the rendering layer) and presses `Escape`. Viewport 1280px, then 375px.
- **Result** For A the pane opens at 400px docked on the right and shows the full title and summary, `Escambia County`, corridor and category labels, `Hearing set`, `Moved from Filed` with `stage_changed_at` in Central, `Official`, tier label `Regulatory and health filings`, 2 corroborations, published and detected dates in Central, and `<a href="https://example.org/radar/a" target="_blank" rel="noopener noreferrer">`. For H no `<a>` with `javascript:` exists; the source name appears as plain text. At 375px the pane is an accessible modal bottom sheet. Watch, Pin, Dismiss, Clear and `Ask Doc about this signal` are present.
- **Saved fields** URL param `item` is A's UUID while A is open (then H's UUID while H is open), removed on close.
- **Effects** `Escape` on A removes `item` from the URL and returns focus to A's row (and likewise returns focus to H's row on close). Strict `https?://` validation before rendering `<a>` is required by `D-4` (`decisions.md:18`) and `TRU-7` (`flows.md:78`), while `shared/territory-radar.ts:120, 221` also enforces `httpUrl` at parse time.
- **Next** S13
- **Stand-in** Render the pane from the A and H values and assert the anchor and its absence.
- **Check** corrected: fixed `A -> H -> Escape` focus/URL mismatch (close A before opening H so `Escape` returns focus to A's row) and cited `D-4` (`decisions.md:18`) and `flows.md:78` instead of claiming link validation is undrawn (`TRU-7`).

## Row S13 · Watch then Pin with confirmation

- **Drawing** TRU-8 (flows.md:86-91, 94)
- **Inputs** Pane on A, `Session: SignedIn`. Partner clicks Watch, then Pin. `POST /api/engine/territory-radar/items/<A>/state` returns `200 { item_id, state, updated_at }`, with `updated_at` a string.
- **Result** The pane and matching cards show `watching` immediately, then `pinned` immediately. Each request body is exactly `{ "state": "watching" }` and `{ "state": "pinned" }`. Each `200` is confirmed because the session is signed in and no newer mutation for A is in flight. After Pin, the snapshot is revalidated in the background.
- **Saved fields** Engine row in `next.territory_radar_partner_state` has `item_id` A, `user_id` string, `state "pinned"`, `updated_at` non-empty string. The App writes nothing to shared storage.
- **Effects** The `Pinned` pill appears on A across cached views, and snapshot ordering follows the Engine's refill.
- **Next** S14
- **Stand-in** Call the session store's apply and confirm path with the two `200` responses and assert `my_state` and the revalidation call.
- **Check** agree

## Row S14 · Dismiss with Undo, then toggle to clear

- **Drawing** TRU-8 (flows.md:91, 86)
- **Inputs** A is `pinned`. Partner clicks Dismiss (`200`), then Undo, then clicks the active Pin again.
- **Result** On Dismiss, A leaves the Active feed and Weekly Snapshot and an inline `Undo` appears. Undo posts `{ "state": "pinned" }` and A returns as `pinned`. Clicking the already-active Pin posts `{ "state": null }` and confirms `my_state null`. The snapshot is revalidated after Dismiss and after Undo restores `pinned` (and optionally when Pin clears to `null`).
- **Saved fields** Engine row for A: `dismissed`, then `pinned`, then deleted (no row). `updated_at` null in the final response.
- **Effects** Switching to the `Dismissed` tab shows A only while dismissed. A has no pill at the end.
- **Next** S15
- **Stand-in** Drive the store with the three responses and assert the list membership and the three request bodies.
- **Check** corrected: `TRU-8` (`flows.md:91`) requires background snapshot revalidation when a snapshot item is `dismissed` or `pinned` (so Dismiss and Undo revalidate; clearing `pinned` to `null` revalidation is optional).

## Row S15 · Save fails with 503 and rolls back

- **Drawing** TRU-8 (flows.md:93)
- **Inputs** Pane on C (`my_state null`). Partner clicks Pin. The POST returns `503 database_unavailable`. A second run uses `400 invalid_state`, a third a network error.
- **Result** `my_state` shows `pinned` at once, then rolls back to `null` on each refusal. A calm inline status alert appears with a Retry action. A dismissed item, if the failed state was Dismiss, returns to the list.
- **Saved fields** None. The Engine row for C is absent.
- **Effects** The alert is announced through a polite live region. Retry sends a new POST only when the partner activates it.
- **Next** S16
- **Stand-in** Call the store's apply path with a rejected promise and assert `my_state` equals the recorded `previousState`.
- **Check** agree

## Row S16 · Ask Doc hand-off keeps the prompt in the fragment

- **Drawing** TRU-9 (flows.md:99-101)
- **Inputs** Pane on A. Partner activates `Ask Doc about this signal`.
- **Result** The browser navigates to `/doc-chats#<URLSearchParams({ question })>`. The question is a non-empty plain-English string containing A's title, `Pensacola · Escambia`, `Escambia County`, `Hearing set` and a date. No `question` param is in the query string.
- **Saved fields** None.
- **Effects** Doc's composer shows the prefilled text. Nothing is submitted: no chat request is made until the partner sends it. Back returns the partner to `/territory-radar?item=<A>`.
- **Next** S17
- **Stand-in** Call the hash builder with A's values and assert the decoded `question` and the absence of a query string.
- **Check** agree

## Row S17 · Sign-out event retires the session mid-read

- **Drawing** TRU-10 (flows.md:106-113)
- **Inputs** Partner is back on `/territory-radar?view=all&item=<A>`, `Session: SignedIn`, epoch `n`. A Refresh read and a Pin save for C are in flight and delayed. The browser dispatches `doctorcre-session-invalidated`. Later, both delayed responses resolve with `200` data containing private `my_state` values.
- **Result** `Session` goes `SignedIn` to `Retired` and `Read` goes to `Hidden`. The epoch becomes `n+1`. Both fetches are aborted. The snapshot, feed, `my_state` values and pane selection are cleared and the pane closes. The sign-in notice replaces the private UI. The two late responses are ignored.
- **Saved fields** In-memory radar state is empty. No session-store state records the late save as confirmed.
- **Effects** `RetiredConfirmed` holds: no pill shows a confirmed state. `RetiredReading` holds: no new read starts, including on Refresh or tab switch. The late save is never confirmed.
- **Next** S18
- **Stand-in** Drive the store with `retire()` then resolve the two promises and assert the empty state and zero further `fetch` calls.
- **Check** agree

## Row S18 · 422 unauthenticated retires the session on screen and card

- **Drawing** TRU-10, TRU-8, TRU-2 (flows.md:19, 92, 106)
- **Inputs** A fresh signed-in screen. A Pin save for C returns `422 unauthenticated`. Separately the Home card's snapshot read returns `422 unauthenticated`.
- **Result** On the screen the store retires as in S17, with no rollback to a confirmed state and no Retry for a retired session. On Home the card moves to the hidden state and never shows stale data. A click on Watch, Pin or Dismiss after retirement sends no request.
- **Saved fields** In-memory radar state empty.
- **Effects** Other Home tiles are unaffected by the card's retirement.
- **Next** S19
- **Stand-in** Feed `422` to the store and to the card's reader and assert `Session` is `Retired` and no later `fetch` runs.
- **Check** agree

## Row S19 · Resilience and accessibility floor

- **Drawing** TRU-11, TRU-4, TRU-5 (flows.md:51, 117-121)
- **Inputs** New signed-in screen. Case 1: `failed_last_run 2`. Case 2: `collector.missing true`. Case 3: snapshot `404`. Case 4: `counts.stories 0`. Case 5: `503` after a snapshot was loaded. Phone 375px and desktop; Light, Dark, Color Assist; keyboard only.
- **Result** Cases 1-2 show the warning and, for Case 2, a collector-stale banner above the sections; no healthy signal is hidden or dimmed. Case 3 shows `No weekly snapshot yet — check All Signals to browse live signals`. Case 4 shows a quiet-week state. Case 5 shows a retryable error banner with the earlier snapshot still shown.
- **Saved fields** None.
- **Effects** On phone every interactive target is at least 44px and horizontal overflow is `0px`. Landmarks are semantic. Filter results and state changes are announced in `aria-live="polite"`. Focus returns on pane close. Official, Reported and Rumor, and healthy and failed, each have an icon plus a text label. `0` axe violations and `0` console errors.
- **Next** S20
- **Stand-in** Render each case with hand-built props and assert the strings, targets and live region.
- **Check** agree

## Row S20 · Hermetic suites prove every drawn behavior

- **Drawing** TRU-12 (flows.md:127-133)
- **Inputs** The four suites run with mocked `fetch`, a fake clock, and the Fixture above only.
- **Result** `model.test.ts`, `session-store.test.ts`, `territory-radar.test.ts` and `territory-radar-card.test.ts` all pass. Together they cover strict `jitless` parsing and malformed-payload rejection, `https?://` filtering, the window across DST (Monday `2026-03-09T11:30:00Z` and `2026-11-02T12:30:00Z`), the Ask Doc hash, every transition in `radar-watch-management.mmd` including delayed and out-of-order promises, S13-S15 behaviors, the S08-S12 screen behaviors, and S01-S05 card behaviors.
- **Saved fields** None.
- **Effects** `npm --prefix app run check` runs them; no network, live data, sleeps or order dependence; no new `.mjs` or `.js` file; `git diff --name-only origin/main...HEAD -- engine/ shared/` is empty.
- **Next** end
- **Stand-in** Run each suite alone by its `node --test <file>` command and combine the four exit codes.
- **Check** agree

## Run log

The runner copies this table to its own log. Status is `pass`, `fail-first` (the inputs matched the trace), `fail-after-stand-in` (name the changed input) or `not-exercised`. `tw check-trace <trace> --run <log>` checks it, and `--unaided` checks the rerun.

| Row | Actual and evidence                            | Input differences | Status | Stand-in applied and what was left over |
| --- | ---------------------------------------------- | ----------------- | ------ | --------------------------------------- |
| S01 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S02 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S03 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S04 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S05 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S06 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S07 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S08 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S09 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S10 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S11 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S12 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S13 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S14 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S15 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S16 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S17 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S18 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S19 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
| S20 | {{fill: result, field or halt, with evidence}} | none              | pass   | none                                    |
