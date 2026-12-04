# Verification plan

Gate 1 checks the drawing and the source at its pinned commit with the [base verifier and three negative controls](current-state.md#executable-source-inventory). The checks below belong to the product build. They use the App's QA fixture server with made-up records and add specs to the existing regression suite. No new CI job, workflow, script or config is added.

## Sizes and themes

Every spec runs on the suite's four targets: desktop 1440 and phone 390, each in light and dark. Spatial specs set the desktop height to 900 inside the test so budgets match the baseline. The phone stays 390×844.

## V1. No horizontal overflow

For every route in the App route table plus each deal tab, assert `document.documentElement.scrollWidth <= window.innerWidth` on all four targets. Add one fixture deal and one fixture client with an 80-character made-up name and a 60-row list, so long names and long lists are covered.

## V2. Density budgets

For each screen in [flows B](flows.md#b-density-budgets), measure on the synthetic fixture:

- the top of the first element marked as a record row, card or message, against the first-record budget;
- the share of the fold covered by record text, against the data budget;
- on a phone, the share of the fold above the first record, against the chrome budget.

On desktop, also assert the page's `scrollHeight` equals the window height, as principle 9 requires. Specs run first against the pinned commit and must fail on Home, Deals board, Deal Tours, Ask Doc, Knowledge, Closing anniversaries, National Accounts, Calendar and Invoices. After the build they must pass.

## V3. Surface checks

Read every stylesheet the page loads through `document.styleSheets` and assert:

- No rule outside the color-assist selectors sets a one-sided border or inset shadow of 2px or more together with a nonzero border radius.
- Every `border-radius` declared outside `tokens.css` uses a radius token.
- `.glass`, `.chip`, `.nav-badge` and `.receipt-badge` each have exactly one rule that sets their border, background or height.

A test with a planted one-sided edge on a rounded box, a planted literal radius and a planted second `.chip` rule must each fail.

## V4. Light and dark parity

For Home, Deals board, a deal Overview, Ask Doc and Knowledge, capture both themes at both sizes. Assert that each status word and badge meets 4.5:1 contrast against its surface in both themes, and that the same elements are visible in both.

## V5. Navigation and redirects

- The quick switcher lists no Tours, Calls or Client portal entry.
- Worker tests: an old tours path with a valid deal and tour lands on that deal's Tours tab with the tour; with a deal only, on the Tours tab; bare, on Deals. `/calls` and `/calls.html` land on Deals. `/deal-workflow` lands on Knowledge's Workflow playbook tab and keeps a `deal` query.
- `/status` answers signed out, as the deploy check expects. Settings shows App status.
- `tab=tours` and `tab=documents` open their tabs on a deal with no tours or files.

## V6. Journeys

- From a qualified fixture lead's drawer, **Turn into deal** opens Add deal filled with the lead's name, newest note and owner. Save opens the deal and removes the lead. Cancel leaves it. A repeat click after save does not create a second deal.
- In the tour planner, set a start time, save, reload and see the same time. Clear it and save, then see no time.
- Each Home tile header opens its Focus Window. No Home tile shows a bare dash.

## Review evidence

The pull request lists the before and after budget numbers for every screen in flows B, the screenshots at all four targets for Home, Deals board, Deal Overview, Ask Doc and Knowledge, and the surface check counts.
