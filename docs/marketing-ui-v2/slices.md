# Slices

Five slices, one per issue once the drawing is approved. [slices.yaml](slices.yaml) is the machine-readable copy; titles must match it exactly. Each slice starts from the approved drawing commit on base `91fd7088fa5f157e09692da113f066a6188da409` and carries the Gate 1 Proof block from the Time Warp slice template.

| ID  | Title                                                                                             | Lane            | Drawn steps         | Depends on |
| --- | ------------------------------------------------------------------------------------------------- | --------------- | ------------------- | ---------- |
| E1  | Queue read names the approved sources behind each post                                            | `engine-queue`  | MU-9                | none       |
| E2  | Engine serves the template gallery, safe template previews and the named marketing brain          | `engine-studio` | MU-10, MU-11, MU-13 | none       |
| A1  | Partners open Marketing to their own status strip, a team snapshot and only their own sync notice | `app-screen`    | MU-1..MU-4          | none       |
| A2  | Partners plan the week on a calendar and review each post in a richer workspace                   | `app-screen`    | MU-5..MU-8          | A1         |
| A3  | Partners browse Campaign Book templates and read the marketing brain beside a named scorecard     | `app-screen`    | MU-12, MU-14        | A2         |

The App slices do not wait for the Engine slices. They build against the wire shapes in [flows](flows.md) with mocked responses in `app/test/marketing.browser.ts`. Integration proves the pairing (see [verification](verification.md#contract-assertions-on-the-integrated-head)).

## E1 · Queue read names the approved sources behind each post

- **Makes real.** MU-9: `sources[].title` from the newest approved or retired revision visible to the reader.
- **Files.** `engine/marketing/queue.ts`, `engine/marketing/queue.test.ts`.
- **Proofs.** Database tests: a titled source, a spike source (`null`), another partner's private item (`null`, order unchanged), and the unchanged `400 invalid_week`.

## E2 · Engine serves the template gallery, safe template previews and the named marketing brain

- **Makes real.** MU-10 gallery read, MU-11 preview headers and refusals, MU-13 brain read.
- **Files.** `engine/marketing/templates.ts`, `engine/marketing/templates.test.ts`, `engine/marketing/brain.ts`, `engine/marketing/brain.test.ts`, and two mount lines in `engine/worker.ts`.
- **Proofs.** Database tests for ordering, freshness, uses, rest dates, day 7 through `marketing_week`, CSS and missing documents, the exact four preview headers, invalid week before any binding, private voice isolation between two partners. One signed-in drive of each route through the local Worker.

## A1 · Partners open Marketing to their own status strip, a team snapshot and only their own sync notice

- **Makes real.** MU-1 view resolution and steady switcher, MU-2 status strip, MU-3 owner-matched syncs, MU-4 team snapshot.
- **Files.** `app/src/ui/marketing.tsx`, `app/src/ui/marketing-view.ts`, `app/src/ui/marketing-header.tsx`, `app/src/ui/marketing-linkedin.tsx`, `app/test/marketing-view.test.ts`, `app/test/marketing.browser.ts`, `app/css/marketing.css`, `docs/screens/marketing.md`.
- **Proofs.** Unit tests for `resolvePartnerView`, `syncFor`, `syncNoticeFor`, `teamSnapshot`. Browser drive: three partners plus a company, Partner B needs a sign-in, Partner A's **Mine** shows no notice, week change keeps the switcher, invalid `?partner=` is rewritten.

## A2 · Partners plan the week on a calendar and review each post in a richer workspace

- **Makes real.** MU-5 view choice, MU-6 calendar, MU-7 list, MU-8 review workspace.
- **Files.** `app/src/ui/marketing-queue.tsx`, `app/src/ui/marketing-calendar.tsx`, `app/src/ui/marketing-review.tsx`, `app/src/ui/marketing-calendar-model.ts`, `app/test/marketing-calendar-model.test.ts`, plus the serialized App files.
- **Proofs.** Unit tests for `resolveQueueView`, `calendarDays` (Central midnight edge), `captionDiff` (rebuilds both texts). Browser drive at 1440, 1280 and 390 px in both themes: card opens workspace, slide switcher by keys, findings expand, Escape restores focus, source titles link to Knowledge, conflict keeps typed text.

## A3 · Partners browse Campaign Book templates and read the marketing brain beside a named scorecard

- **Makes real.** MU-12 Templates tab, MU-14 named Scorecard and Brain & voice tab.
- **Files.** `app/src/ui/marketing-templates.tsx`, `app/src/ui/marketing-templates-model.ts`, `app/src/ui/marketing-brain.tsx`, `app/src/ui/marketing-scorecard.tsx`, `app/test/marketing-templates-model.test.ts`, plus the serialized App files.
- **Proofs.** Unit test for `filterTemplates`. Browser drive: iframe has an empty `sandbox` attribute, resting tags follow the partner view, Scorecard shows names, Your voice hidden outside **Mine**, lesson approve and decline only in **Mine**, three widths in both themes.
