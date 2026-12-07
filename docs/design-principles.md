# Design principles

Every app screen follows these ten rules. They come from three apps the owner named on 2026-11-25: [Gr8r Studio](https://github.com/gr8rstudio/gr8r-studio) (styles read at commit `904205c`), Linear (its [2024 redesign post](https://linear.app/now/how-we-redesigned-the-linear-ui), its [2026 refresh post](https://linear.app/now/behind-the-latest-design-refresh) and their screenshots) and [T3 Code](https://t3.codes) (the product screenshot on its site). Gr8r Studio's figures come from its styles. Every T3 Code and Linear observation comes from one public screenshot or post, so each figure for those two apps is an estimate.

To check a screen, load it with made-up data at 1280x640 and 1440x900 and apply all ten tests. Test 9 adds 1920x1080. A screen's content comes from its file in `docs/screens/`. This guide covers how that content looks. Sizes and colors come from the app's tokens.

The owner's rulings win. Where a reference app does something the owner ruled against, the principle says so under **Ruling**. Learn from Gr8r Studio's look and never copy its code, which has no license.

## 1. Density: show more rows, not taller rows

Sizes follow the pointer, not the window width. With a mouse or trackpad (a fine pointer) a one-line row is 34 to 40px tall, a two-line row is at most 64px, and a control is 28 to 32px, at any width. With touch (a coarse pointer) a control and a touch target are 44px. Layout breakpoints stay width-based.

## 2. Header height: one bar and one toolbar row

On a list or board page, above the main view sit one 48px top bar with the page title and its actions, and at most one 48px toolbar row. A second title, a title card, a count line or a legend row never sits there.

A detail page may add back/title, the facts line its screen file requires and a tab strip, and the tab strip ends within about 200px of the top at 1280x640. Calendar keeps the header count `docs/screens/calendar.md` requires.

**Ruling.** Gr8r Studio's Home adds a greeting and a subtitle under its top bar. The owner ruled for compact headers (2026-11-24) and against a greeting on Home (2026-11-20).

**Ruling.** Keep Updated in a quiet bottom footer and partner-cover mode in the profile menu. Omit Views, Reopen last record, What counts?, duplicate Catch me up entry points and manual new-version reload banners from the header (2026-12-07).

## 3. Spacing: one scale and one left edge

Every gap and padding is a step on the app's spacing tokens (4, 8, 12, 16, 24, 32 and 48px). The page title, the toolbar's first control and the content's first column share one left edge.

## 4. Type: few sizes, with weight and tone doing the work

A screen uses at most four text sizes, all from the app's type tokens. Body text comes from one token. It is 14px with a fine pointer at any width and 16px with a coarse pointer. Rows, cards and controls use the body size for the name and the caption size for everything else. Weight and the muted tone make the rest of the hierarchy.

## 5. Color and borders: neutrals carry the screen and lines stay faint

The accent fills at most one primary action per view, and any other color marks a status or the selection. Spacing and surface tone separate things first, then a hairline. No outline surrounds the sidebar, a board column or a group of toggles.

**Ruling.** Gr8r Studio draws a line beside its sidebar and around each board column. The owner ruled against a border around phase columns, a visible sidebar border and bordered toggles (2026-11-20).

**Exception.** On the Plan tab and Deals Timeline, bars are colored by phase (owner, 2026-11-25). Red still means late or at risk, amber within 7 days, and orange marks only today and a bar being dragged.

## 6. Cards and rows: rows for lists, cards for lanes and tiles

Records that a partner scans or compares in a list are rows. Cards belong in every board lane, whether or not a partner drags them, in Home tiles, and where a screen file names cards, such as Closed deals, Lost deals and National Accounts. A deal card in a phase column shows the deal's name, its owner and one small badge when the deal needs attention. No card sits inside another card. Boxes inside a relationship diagram on a client or vendor card are marks on a drawing, not nested cards.

**Ruling.** The owner ruled on 2026-11-20 that a deal card shows only the deal's name, its owner and one attention badge. That ruling wins over a screen file, and [Deals](screens/deals.md#card) follows it.

**Ruling.** Clicking anywhere on a card or row, including a status or attention badge, opens the record. Overview and move lists have no completion checkboxes or inline expansion. Rich inspection uses a full-screen focus overlay or modal, not a side drawer (2026-12-07).

## 7. Empty states: one plain line, or nothing

An empty main view says so in one plain line and offers the one action that fills it. Home does not draw an empty section or tile. On every other screen an empty section follows its screen file, and [Deals](screens/deals.md#everywhere-on-deals) has the section say so in plain words. A failed read says what is unavailable and never looks empty.

**Ruling.** Gr8r Studio adds a sentence of explanation under each empty heading. The owner ruled against explainer text, so the line stands alone, and ruled that Home hides an empty section (both 2026-11-20).

## 8. Motion and hover: answer the pointer, then stay still

Every clickable item changes fill or text tone on hover and shows a focus ring on keyboard focus, using the app's duration tokens (120 to 300ms). A dragged card shows where it will land. A scroll may answer the scroll: a sticky header separates from rows under it, a long reader draws a thin progress line, and a row that starts below the fold settles in as it arrives. None of these shows at rest, and reduced motion stops them. Nothing else moves, pulses or flashes unless work is in progress.

**Ruling.** The owner removed a flashing status chip from Calendar on 2026-11-20. Background work shows as an Updated time in the quiet bottom footer (2026-12-07).

## 9. One-screen fit: regions scroll and the page does not

On a computer the page does not scroll. The main view fills the height under the header, and long content scrolls inside its own region under a fixed header row. A phone page may scroll.

**Ruling.** Gr8r Studio's Home scrolls as one long page. The owner ruled that each page's main view fits one screen (2026-11-24).

## 10. Labels and wording: name the thing and skip the explanation

A label is the shortest plain wording, in sentence case. A name from `docs/glossary.md`, such as a phase or a tab, keeps the glossary's capitals. An action button starts with a verb. Navigation, a tab or a toggle may be a noun. A title says what happened or what to do. No sentence explains a section, and no code or raw timestamp appears. A Central time carries no zone label. A time in another zone names its zone.

**Ruling.** Each app shows codes in the sources read, such as Linear's issue keys. Our screens show a record's name, never its code, as [Deals](screens/deals.md#everywhere-on-deals) requires. Gr8r Studio's Home subtitle is the explainer text the owner ruled out on 2026-11-20. A ruling of 2026-11-24 removed the Central label, because both partners work in Central time.

**Ruling.** Ask Doc to shortcuts prefill the composer with a visible linked-record badge and wait for Enter. Background agent plumbing, including Sweep trays and automatic phase-move banners, stays off partner screens (2026-12-07).
