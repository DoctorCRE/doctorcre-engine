# Spatial craft, consolidation and clean surfaces

This is the target for [#2031](https://github.com/DoctorCRE/doctorcre-engine/issues/2031). The App owns every change. No Engine read, save, table or route changes, except the Worker redirects in [C4](#c4-retire-old-tours-and-calls-entries). Every rule below applies the ten tests in [design principles](../design-principles.md) and uses only the existing tokens in `app/css/tokens.css`. Where a flow changes what a screen file says, the build changes that screen file in the same pull request.

Sizes: desktop is 1440×900 with a fine pointer. Phone is 390×844 with a coarse pointer. Both run in light and dark.

## A. Clean surfaces

### A1. Status without colored edges

A 2–3px colored edge on a rounded box reads as decoration and bends around the corner. Status moves into the content.

| ID   | Where at the pin                                                                                                                                     | Target                                                                                                                                                     |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1-1 | Card state modifiers: attention, healthy, urgent, refreshing                                                                                         | No edge. A status word or glyph in the card heading in the status ink token. `unknown` keeps its dashed hairline, which marks uncertainty, not decoration. |
| A1-2 | Deal path current phase tile                                                                                                                         | No inset top line. The current tile uses `--surface-2` and the phase name at full `--fg` weight. Other tiles stay `--surface-1` with muted names.          |
| A1-3 | Playbook lanes                                                                                                                                       | No colored top edge. An 8px phase-color dot before the lane name. The Plan and Timeline phase colors are an owner ruling and stay.                         |
| A1-4 | Ask Doc turns                                                                                                                                        | No side edge. Partner turns sit on `--surface-2`. Doc turns sit on the ground with no box. The speaker name heads each turn.                               |
| A1-5 | Inbox current row                                                                                                                                    | No inset accent sliver. The current row uses `--surface-3`, the selection tone.                                                                            |
| A1-6 | Toasts, parking banner, form errors, call permission, invoice notice, portal notice, meeting warning, suggestion conflicts, review quotes and alerts | No side edge. A hairline box on a status-tinted surface with a leading status glyph and the message in the status ink token.                               |
| A1-7 | Calendar blocks and Activity items                                                                                                                   | No side edge. Calendar blocks keep their kind as a 6px dot before the title. Activity items are plain rows with the kind glyph they already have.          |
| A1-8 | Checklist next item                                                                                                                                  | No side edge. The next item's label is in `--fg` at strong weight above the rest.                                                                          |

Kept: every rule under `:root[data-color-assist="on"]`, because color assist adds a non-color pattern for partners who need it. Hairline dividers between calendar days and Home days are structure, not status, and stay.

### A2. One rule per shared element

| ID   | Element          | Canonical rule                                                                                                                                                                                                         |
| ---- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A2-1 | `.glass`         | One rule in `system.css`: hairline border, `--surface-1`, `--radius-3`. The copies in `workspace.css` and `invoice-tracker.css` are deleted. Settings stops adding and then cancelling it; its markup drops the class. |
| A2-2 | `.chip`          | One rule in `system.css`. Height follows the pointer: 32px with a fine pointer and `--touch` with a coarse pointer. Pressed and hover states move with it. Page files keep only layout, never a second full rule.      |
| A2-3 | `.nav-badge`     | One rule in `system.css`, at 18px. The navigation-scoped copy keeps only its `display` toggle.                                                                                                                         |
| A2-4 | `.receipt-badge` | One rule in `system.css`, the strong-weight version with state inks. The `app-shell.css` copy is deleted.                                                                                                              |

No box sits inside another box. Where a `.glass` surface holds dashed state boxes, such as on Status, the inner boxes become plain rows separated by spacing.

### A3. Corners from tokens only

Every `border-radius` outside `tokens.css` uses a token.

| Literal at the pin | Token            |
| ------------------ | ---------------- |
| 4px or 5px         | `--radius-1`     |
| 6px or 8px         | `--radius-2`     |
| 10px to 16px       | `--radius-3`     |
| 20px or a pill     | `--radius-round` |

Scrollbar thumbs use `--radius-round`. The token values do not change.

### A4. Copy that reads as decoration

The phase emoji map on client pages and the lock emoji for chat visibility become text labels or the existing icon set. Uppercase letter-spaced eyebrows above a heading are removed where the heading already names the section, as on Status, Inbox and Calls.

## B. Density budgets

Each budget is measured at the stated size with the synthetic fixture. "First record" is the top of the first row, card or message that shows a record. "Data" is the share of the first screen covered by record text, as the audit measured it.

| ID  | Screen                  | First record, desktop | Data, desktop | Phone chrome | Main change                                             |
| --- | ----------------------- | --------------------: | ------------: | -----------: | ------------------------------------------------------- |
| B1  | Home                    |               ≤ 112px |         ≥ 35% |        ≤ 25% | Remove the summary strip. One link per tile.            |
| B2  | Deals board             |               ≤ 112px |         ≥ 25% |        ≤ 25% | One header band. Full-height flush columns.             |
| B3  | Deal page tabs          |               ≤ 200px |         ≥ 30% |        ≤ 30% | Empty Tours and Documents fold into Overview.           |
| B4  | Ask Doc                 |               ≤ 160px |         ≥ 30% |        ≤ 30% | Conversation first. Composer pinned to the bottom.      |
| B5  | Knowledge with Playbook |               ≤ 112px |         ≥ 35% |        ≤ 25% | Revisions as hairline rows. Playbook is a tab.          |
| B6  | Closing anniversaries   |               ≤ 112px |         ≥ 30% |        ≤ 25% | Hairline table. An empty list is one line.              |
| B7  | National Accounts       |               ≤ 112px |         ≥ 30% |        ≤ 25% | Accounts as rows when there are fewer than four.        |
| B8  | Calendar                |               ≤ 112px |        see B8 |        ≤ 25% | Month rows share the height. Phone opens on the agenda. |
| B9  | Invoices                |               ≤ 112px |         ≥ 30% |        ≤ 30% | Aging buckets become one line in the toolbar.           |

Every screen keeps 0px horizontal overflow at both sizes. Every computer page fits one screen, with regions scrolling inside themselves, as principle 9 requires. The Clients table at 50% stays the benchmark and does not change.

### B1. Home

- Remove the four-tile summary strip. Each tile below already shows its count in its header.
- Each tile has one way to open its full list: its header. The **Open all** link and the footer bar are removed. The header shows the count and opens the same Focus Window.
- Active Deals moves into the Deals Needing Attention tile header as "N active". It never shows a bare dash. A failed read says what is unavailable.
- Phone: the date and the three actions share one row. The first task starts by 25% of the screen height.

### B2. Deals board

- The deployment badge, Updated time and refresh join the top bar's status slot. **Add deal** is the top bar's primary action. The second 56px row is removed.
- On a computer the board never scrolls the page (owner, 2026-12-04). Columns meet at hairline seams from edge to edge and run down to the Parked dock, and each scrolls its own cards. An open Parked takes at most 30% of the screen. Cards are one 40px line with a pointer, so the same deals cover less of the screen; the data floor is 25%.
- Scope, owner, view and status controls keep their current meaning. Owner choices and view choices group into one segmented control each, so the toolbar is one row at 1440 with Today closed.
- **What counts?** stays beside the open count. **Monday review** stays in the top bar.

### B3. Deal page

- The tab strip ends within 200px of the top at 1280×640, as principle 2 requires.
- An empty Tours or Documents tab is hidden from the strip. Overview shows one row for each, in the side column: "No tours planned · **Plan a tour**" and "No files · **Add a document**". The action opens the full tab.
- Once a deal has a planned or past tour, Tours returns to the strip. Once it has a file, Documents returns. A deep link with `tab=tours` or `tab=documents` always opens the tab, empty or not.
- Phase tiles on Overview are as tall as their content. A phase with no items shows "Nothing listed" on one line.
- "No critical dates" is one line with **Add date**, not a banner.

### B4. Ask Doc

- The conversation starts under the top bar. The composer is pinned to the bottom of the conversation region on desktop and phone.
- A new chat with no turns shows one line and the composer, as principle 7 requires.
- The source, model and visibility controls collapse into one toolbar row above the conversation.

### B5. Knowledge

- Revisions are hairline rows: name, kind, status and last checked. Filters share one toolbar row.
- An empty filter result is one line.

### B6. Closing anniversaries

- One hairline table: client, deal, anniversary date in words and how far off. An empty list is one line.

### B7. National Accounts

- With fewer than four accounts, accounts show as hairline rows with the same metrics as columns. With four or more, the existing cards stay, as the Deals screen file names cards here.

### B8. Calendar

- On desktop, the month grid's rows share the height under the toolbar, so the whole month shows without page scroll. An empty day is a blank cell with no fixed 150px height.
- On a phone, Calendar opens on the agenda list, with the month available from the view switcher. Header, view switcher and month navigation take one row.
- The data share is not budgeted for the month grid, because a month is a working canvas. The budget is that the whole month shows on desktop and the agenda's first item starts within 25% of the phone screen.

### B9. Invoices

- The four aging buckets become one toolbar line of counts and totals, each a filter. The table rows are 40px for one line and at most 64px for two.

## C. Fewer screens

### C1. Knowledge and Deal workflow playbook

- Knowledge has two tabs: **Revisions** and **Workflow playbook**. The playbook keeps its board, filters, steps and advisories.
- `/deal-workflow` opens Knowledge on the Workflow playbook tab. `/deal-workflow?deal=…` opens the same overlay with that deal's progress, as today.
- **Deal workflow playbook** on a deal page still opens the overlay for that deal.

### C2. Status and Settings

- Settings gains an **App status** section at the top: version, last update and the same health read Status uses, with one refresh action.
- `/status` stays as the ungated release check the deploy workflow reads. It is not linked from navigation. Its eyebrows and nested boxes are removed per A1 to A4.
- The account menu's Status link opens Settings at App status.

### C3. Empty Tours and Documents on a deal

See [B3](#b3-deal-page). Direct actions, the planner, uploads and deep links are unchanged. Only an empty tab's place in the strip changes.

### C4. Retire old Tours and Calls entries

- Remove **Tours** from the quick switcher utilities. Remove `/calls` from the route table and the navigation icon map.
- Keep every bookmark working. The Worker keeps its existing old-tours redirect: a URL with a valid deal opens that deal's Tours tab, with the saved tour when given. A bare link opens Deals.
- `/calls` and `/calls.html` redirect to Deals, as the moved-page pattern does for other retired pages.
- The Worker redirect tests cover each old path, with and without a deal and tour.

### C5. Client portal utility link

The quick switcher's **Client portal** entry leads to a moved page. It is removed from the switcher. `/client-portal` keeps its moved page.

## D. Journey fixes inside the App

### D1. Turn into deal from the Leads drawer

- A lead at Opportunity, or a qualified lead, shows **Turn into deal** in its drawer.
- It opens the existing Add deal dialog with the lead's name, newest note and claimed owner filled in, exactly as the Prospects lane does. The partner sets client, phase and owner.
- On save, the existing conversion runs. The deal page opens and the lead leaves the board. Cancel leaves the lead unchanged.
- No new Engine route. The drawer calls the same conversion the Prospects lane calls.

### D2. Tour start time

- The tour planner shows a start time beside the date. It saves through the existing tour save, which already accepts `planned_start_time`. An empty time saves as no time.
- Planned tours show the time in words when present.
- Packet generation is not in this batch. See [Q7](questions.md#q7-tour-start-time-and-packet).

## Behaviors preserved

- Every save, read, confirmation and refusal is unchanged.
- Every URL that works at the pin still opens the same record or its replacement.
- Keyboard order, focus rings, hover feedback and reduced-motion behavior stay.
- Color assist keeps its patterns.
- Light and dark themes use the same tokens. No screen is checked in only one theme.
