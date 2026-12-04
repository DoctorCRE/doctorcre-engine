# Owner decisions

Gate 1 approval landed on 2026-12-03 with Option A for every question. Each question below changes a screen file or a partner's daily path, so the drawing does not decide it alone. Each has options and a recommendation. Approving the drawing without comment accepts every recommendation.

## Q1. Home summary strip

The Home screen file requires four summary tiles: Action Queue, Your Moves, Active Deals and New Leads. Each repeats the count in the tile below it, and Active Deals can show a bare dash.

- **A. Remove the strip (recommended).** Each tile header keeps its count and opens the same Focus Window. Active Deals moves into the Deals Needing Attention header. Home gains about 120px of records on desktop and a full screen of scrolling on a phone.
- B. Keep the strip and remove the duplicate counts from the tile headers.
- C. Keep both as they are.

## Q2. Deals board controls in one row

The board's second header row is removed under any option. The remaining question is how the ten scope, owner, view and status choices fit one toolbar row at 1440.

- **A. Two segmented controls and a view menu (recommended).** Local and National, then All and each partner, then a menu for Board, List, Timeline, Closed deals and Lost deals, then Parked.
- B. Keep every choice as its own chip and let the row wrap to two lines when it must, as the Deals screen file allows at 1280 with Today open.

## Q3. Empty Tours and Documents tabs

The Deals screen file lists six tabs in a fixed order. An empty Tours or Documents tab is 94% blank.

- **A. Fold an empty tab into Overview (recommended).** The tab leaves the strip until the deal has a tour or a file. Overview shows one row with **Plan a tour** or **Add a document**. Deep links to either tab still open it.
- B. Keep all six tabs and make the empty tab one line with one action.

## Q4. Knowledge and playbook

- **A. One Knowledge page with Revisions and Workflow playbook tabs (recommended).** `/deal-workflow` opens the playbook tab and keeps its deal overlay.
- B. Keep two pages and link each from the other.

## Q5. Status and Settings

`/status` is ungated, and the deploy workflow reads it after each release.

- **A. App status section in Settings, `/status` kept as the release check (recommended).** Partners see status where they set the app up. The deploy check is untouched. Navigation links only to Settings.
- B. Fold Status fully into Settings and make `/status` a redirect. This would change what the deploy workflow verifies, which needs its own issue.

## Q6. Turn into deal from the Lead drawer

Today a partner moves a lead to Opportunity, switches to Deals, finds it in Prospects and chooses **Turn into deal**. The audit records this as a note under the current drawing.

- **A. Add Turn into deal to the drawer (recommended).** It opens the same Add deal dialog and uses the same conversion. No Engine change.
- B. After a stage save to Opportunity, show a **Next: turn into deal** link that opens the Prospects lane on that lead.
- C. Leave the path as it is.

## Q7. Tour start time and packet

The Deals screen file promises a start time and **Generate tour packet**. The Engine already saves a start time. Nothing generates a packet.

- **A. Add the start time in this batch and file packet generation as its own issue (recommended).** The start time is an App control on an existing save. A packet needs a new Engine document job and a print layout, which is outside a layout batch.
- B. Add both here. This adds Engine work and a second review family to the batch.
- C. Leave both out and record them under Not yet true on the Deals screen file.

The saved-tour deep link that loses its tour belongs to the separate quick-fix wave, not this batch.

## Q8. Color assist edges

Color assist adds dashed, dotted and double edges so status does not rely on color alone.

- **A. Keep them (recommended).** They serve partners who turn color assist on and are not decoration.
- B. Replace them with the same glyphs used in A1 so both modes match.

## Q9. Phone Calendar opening view

- **A. Open the agenda list on a phone (recommended).** The month stays one tap away.
- B. Keep the month as the phone's first view and shrink its cells.
