# Build slices

The IDs match the November 29 ready queue. Each section is the source for one slice issue after approval. Fill in the approved revision and issue numbers when dispatching. `E` is engine and `A` is app. Foreman runs every engine part. Paths are expected write files, with ownership in [Lanes](lanes.md). If a new door needs grants, a migration or an entry point outside its lane, the coordinator reserves the exact paths before dispatch.

## Builder report format

Report the branch and head, implemented flow IDs, files changed, and proof results. Cite the drawing for any unresolved risk and identify which parts can proceed.

## Slice H-after · Finish Home review changes

### Drawn steps

- [HM01–HM03](flows.md#home-and-covering). Inbox kind chips, exact source context and the written Coming up order.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                                                                                                     | Proof and expected evidence                                                                                                                                |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H-after.1 | Use a dashboard with mixed decision kinds and an exact reply to a later message. Check chip visibility, row counts, filter navigation and no duplicate conversation. Close and reopen an exact link and reload with a local unsaved edit. Verify the answered sender, thread order, earlier-text disclosure, and one primary action. At 1280x640 and 1440x900 check date, title and deal order and the Calendar link. | Use `node --test test/home-columns.browser.ts test/home-inbox-advance.browser.ts`. Engine tests cover mixed decision kinds and counts if the read changes. |

### Files

- A `src/ui/home/sections.tsx`, `src/ui/home/inbox.tsx`, `src/ui/home/engine-review.ts`, `src/ui/home/review-card.tsx`, `src/ui/home/draft-edits.ts`, `src/ui/home/coming-up-tile.tsx`, `css/home-today.css`, `test/home-columns.browser.ts`, `test/home-inbox-advance.browser.ts`. E via Foreman if counts need the full dashboard read, `src/home-inbox-review.ts`, `src/home-inbox-review.test.ts`. Screen wording in E `docs/screens/home-inbox.md`.

### depends_on

- Doc harness handoff for Home, Q1–Q2. See [file reservations](lanes.md#cross-batch-dependencies).

### Non-goals

- Sender grouping and old Home mark port.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice H-style · Verify busy Home fit

### Drawn steps

- [HM04](flows.md#home-and-covering). Combined Home and reply readability.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                         | Proof and expected evidence                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| H-style.1 | Start with 30 Inbox rows, busy Reminders, a reply with long authored paragraphs, history and multiple suggestions in both themes. Check no horizontal scroll, focus return, primary send, reachable recipients and earlier-text disclosure. If the current app passes, close with dated evidence and skip layout changes. | Run `node --test test/home-columns.browser.ts` with phone touch, short laptop and wide desktop cases. |

### Files

- A `css/home-dashboard.css`, `css/inbox.css`, `src/ui/home/review-card.tsx`, `test/home-columns.browser.ts`.

### depends_on

- H-after and the Calendar/Today app handoff.

### Non-goals

- New tile layout, new mock data in production, and reopening the reviewed stored split.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice W-calendar · Show proposed dates and finish Today fit

### Drawn steps

- [HM13](flows.md#calendar-today-and-updates). Show exact proposed dates and reproduce the remaining layout gaps.

### Acceptance and proofs

| Criterion    | Observable result                                                                                                                                                                                                                                                                                                                                                                        | Proof and expected evidence                                                                                                                                |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W-calendar.1 | Test a proposed, confirmed, and resolved date on active deals. Calendar displays the first two with visible proposal state. The confirmed read still feeds Home Coming up. Assert Month and Day link to the exact deal. Test two back-to-back 15-minute meetings and a true overlap, narrow Day text, 1280 count with the day panel open, and Today controls on touch and fine pointers. | Run engine `npm run check` and app `node --test test/calendar-day-view.browser.ts test/calendar-dated-days.browser.ts test/calendar-day-panel.browser.ts`. |

### Files

- E Foreman `src/deals/calendar.ts`, `src/deals/calendar.test.ts`, `docs/screens/calendar.md`. A `js/calendar.js`, `js/calendar-model.js`, `css/calendar.css`, `css/app-shell.css`, `src/ui/home/today-panel.ts`, `docs/features/calendar.md`, `test/calendar-day-view.browser.ts`, `test/calendar-dated-days.browser.ts`, `test/calendar-day-panel.browser.ts`.

### depends_on

- Calendar/Today batch and Q9.

### Non-goals

- Rebuilding Day or empty-day opening. Outlook sync or data recovery.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice T3-04 · Prepare a quiet-thread follow-up

### Drawn steps

- [HM07–HM08](flows.md#mail-decisions). The established quiet rule can produce a reviewable draft.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                                                                  | Proof and expected evidence                                                   |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| T3-04.1   | Use a frozen day and synthetic messages. The same source queues once after the existing threshold, the backup alone can claim it, a valid result stores one exact pending reply, and the warning remains readable if credits run out. Test no draft or send when the external party answered before the save, the source is ambiguous, or the response gives different recipients. | Prove equivalent eligibility for each partner through engine `npm run check`. |

### Files

- E Foreman `src/deals/attention-alerts.ts`, `src/deals/attention-alerts.test.ts`, `src/doc-queue.ts`, `src/doc-backup.ts`, `src/doc-backup-client.ts`, `src/doc-backup-client.test.ts`, `src/reply-drafts.ts`, `src/reply-drafts.test.ts`, `schema/next.sql`, proposed `schema/add-follow-up-draft-job.sql`. A `src/ui/home/sections.tsx` and `test/home-columns.browser.ts` if the existing reply projection needs a display change.

### depends_on

- Doc harness and Doc skills job ownership, T3-20's exact-thread evidence where applicable, Q4 and the approved limited-credit setup.

### Non-goals

- Paid fallback, new silence rules, generated sends, or embedding a Dot.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice T3-07 · Approve a reply for a later time

### Drawn steps

- [HM09–HM10 and HM22](flows.md#mail-decisions). Fixed-time approval and one local delivery path first. HM22 waits for its evidence and expiry ruling.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                          | Proof and expected evidence                                                                                                                                                                     |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-07.1   | Freeze time and test presets, past values and clock changes. Before the time, no runner can send. At the time, one claim for one revision can dispatch. Exercise Send now, Cancel before and after claim, two runner instances, offline Outlook, and a missing Sent confirmation. No cancelled or stale revision goes out. | Run engine `npm run check`, app `node --test test/home-inbox-advance.browser.ts test/doc-chat.browser.ts`, and the existing outbox tests with synthetic drafts on the accepted runner revision. |

### Files

- E Foreman `src/reply-drafts.ts`, `src/reply-drafts.test.ts`, `src/home-inbox-review.ts`, `src/home-inbox-review.test.ts`, `schema/next.sql`, proposed `schema/add-reply-draft-schedule.sql`, `docs/new-database.md`. A `src/ui/home/engine-review.ts`, `src/ui/home/review-card.tsx`, `src/ui/doc-chat.tsx`, `test/home-inbox-advance.browser.ts`, `test/doc-chat.browser.ts`. The current Outlook outbox owner supplies the runner change and test at the [delivery boundary](lanes.md#cross-batch-dependencies).

### depends_on

- T3-20, Doc harness, Q5–Q6, and coordinated runner and schema approval.

### Non-goals

- Outlook exact opening. The conditional follow-on remains blocked by Q6.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice T3-16 · Quote an exact email into Doc or a reply

### Drawn steps

- [HM11](flows.md#mail-decisions). Preserve selected words and the exact source through both composer handoffs.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                          | Proof and expected evidence                                                                                  |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| T3-16.1   | Select from the second of two messages with identical subjects. Open a quote chip and confirm the exact message and selected text. Check optional comments in Doc, literal quote preview in reply, a denied or vanished source, keyboard flow, and no mail write or submission until the current approval. | Run `node --test test/deal-activity.browser.ts test/doc-chat.browser.ts test/home-inbox-advance.browser.ts`. |

### Files

- A `src/ui/deal-activity.ts`, `src/ui/home/review-card.tsx`, `src/ui/doc-chat.tsx`, `test/deal-activity.browser.ts`, `test/doc-chat.browser.ts`, `test/home-inbox-advance.browser.ts`. E `docs/screens/deals.md` and `docs/screens/doc.md` through the shared-doc owner if screen wording changes.

### depends_on

- Doc harness, Deal page Activity and Doc composer handoffs, Q8.

### Non-goals

- Document clause quotes, mail search, opening Outlook, and new engine storage.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice T3-20 · Stop a stale reply before approval and send

### Drawn steps

- [HM12](flows.md#mail-decisions). Read the newer partner reply before deciding again.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                         | Proof and expected evidence                                                                                   |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| T3-20.1   | Seed a reply on the exact conversation from the other partner and an unrelated same-subject message. Only eligible newer evidence blocks. Confirm no approval or outbox release on a stale attempt. Check unauthorized evidence, older reply, missing conversation ID, local unsaved edits, and the existing failed-draft reconciliation. | Run engine `npm run check` and app `node --test test/home-inbox-advance.browser.ts test/doc-chat.browser.ts`. |

### Files

- E Foreman `src/reply-drafts.ts`, `src/reply-drafts.test.ts`, `src/home-email-thread.ts`, `src/home-email-thread-read.test.ts`, `docs/new-database.md`. A `src/ui/home/engine-review.ts`, `src/ui/home/review-card.tsx`, `src/ui/doc-chat.tsx`, `test/home-inbox-advance.browser.ts`, `test/doc-chat.browser.ts`. The current outbox owner checks immediate release and accepts the new pre-dispatch refusal where required.

### depends_on

- Doc harness, Q7, and exact mail identity in the current Outlook capture.

### Non-goals

- Broadening mailbox access, reimplementing failed-draft cleanup, and adding the scheduled-release path owned by T3-07.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice T3-26 · Cover the other Home as yourself

### Drawn steps

- [HM05–HM06](flows.md#home-and-covering). Covered view and versioned take with the real actor.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                                           | Proof and expected evidence                                                    |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| T3-26.1   | Sign in as each of two synthetic partners. The covered view shows whose work it is and blocks direct writes to marks and private reviews. Take an eligible step, retry the request, and inspect one ownership change stamped to the acting user. Check a stale take, a conflicting open step, direct foreign private links, and returning to your own Home. | Run engine `npm run check` and app `node --test test/home-columns.browser.ts`. |

### Files

- E Foreman `src/home-inbox.ts`, `src/home-inbox.test.ts`, `src/home-marks.ts`, `src/home-marks.test.ts`, `src/next-steps.ts`, `src/next-steps.test.ts`, `docs/screens/home-inbox.md`. A `src/ui/home/dashboard-read.ts`, `src/ui/home/home.tsx`, `src/ui/home/inbox.tsx`, `test/home-columns.browser.ts`. Reserve a migration path if the ruling requires a separate stored hand-over.

### depends_on

- Doc harness, H-after, Q3, and affected identity or schema approval.

### Non-goals

- User impersonation, Doc history sharing, and covered-partner mark writes. Private mail access is unresolved under Q3.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice G03 · Move or add a step on Calendar

### Drawn steps

- [HM14–HM15](flows.md#calendar-today-and-updates). Use existing create, date change and strict-version Undo.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                     | Proof and expected evidence                                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| G03.1     | Drag an open synthetic step in Month and Week, exercise the keyboard/touch action, undo once, and simulate a newer write before another undo. Start a step from an empty day and verify its exact saved record and date. Check deal, lead and vendor availability per Q10. Confirm proposed and confirmed contract dates cannot drag. | Run `node --test test/calendar-step-actions.browser.ts` after adding that file. Engine read changes require `npm run check`. |

### Files

- A `js/calendar.js`, `js/calendar-model.js`, `css/calendar.css`, proposed `test/calendar-step-actions.browser.ts`, `docs/features/calendar.md`. E Foreman for the eligible step version and Lead read, `src/deals/calendar.ts`, `src/deals/calendar.test.ts`, `docs/screens/calendar.md`.

### depends_on

- W-calendar, Q10, and Leads county handoff if needed.

### Non-goals

- New step date save, contract date drag, and automatic replacement.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice G04 · Address a shared note to the other partner

### Drawn steps

- [HM20–HM21](flows.md#step-writes-and-partner-asks). Save the ask or assignment notice with the linked record, then reply or create a step.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                      | Proof and expected evidence                                                                                                                           |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| G04.1     | Save one addressed note, one unaddressed note with a pasted mention, and one explicit assignment. Retry the first save and prove only one notice. Only the intended partner sees the notice and can act. Both can see the note. Reply on the exact record, then test Make it my step with an existing open step and with a clear slot. | Verify the save and audit actor through engine `npm run check`. Add focused browser cases for Deal Activity, Home, and the covered directory editors. |

### Files

- E Foreman `src/activity/deal-note.ts`, `src/activity/routes.ts`, `src/activity/routes.test.ts`, `src/next-steps.ts`, `src/next-steps.test.ts`, `src/home-inbox-reviews-updates.ts`, `src/home-inbox-reviews-updates.test.ts`, `schema/next.sql`, proposed `schema/add-partner-asks.sql`, `docs/new-database.md`. A `js/pipeline.js`, `js/leads-workspace-app.js`, `js/workspace-business.js`, `src/ui/home/inbox.tsx`, `test/deal-activity.browser.ts`, `test/home-columns.browser.ts`, proposed `test/partner-asks.browser.ts`. G13 owns the Updates app controls and reads this notice's agreed contract.

### depends_on

- Doc harness, Deal page note and directory handoffs, Q15 and schema approval.

### Non-goals

- Freeform notification mentions, group chat, and new push scheduling.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice G06 · Find every open step in Calendar List

### Drawn steps

- [HM16](flows.md#calendar-today-and-updates). A List view with time and deal order and exact open-beside.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                                                                       | Proof and expected evidence                                                                            |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| G06.1     | Use a fixture larger than two pages, duplicate dates, both owners, one undated step, and future confirmed versus proposed dates. Check group boundaries and a Central midnight boundary. Page through each row exactly once under a stable fixture. Change owner or grouping and check the cursor resets. Open a record beside List, then close or go Back to the same filters and row. | Run engine `npm run check` and app `node --test test/calendar-list.browser.ts` after adding that file. |

### Files

- E Foreman `src/deals/calendar.ts`, `src/deals/calendar.test.ts`, `src/deals/routes.ts`, `src/deals/routes.test.ts`, `docs/screens/calendar.md`. A `calendar.html`, `js/calendar.js`, `js/calendar-model.js`, `css/calendar.css`, `docs/features/calendar.md`, proposed `test/calendar-list.browser.ts`.

### depends_on

- W-calendar, Q11, and approved page-aware panel contract.

### Non-goals

- A second meeting feed, contract dates awaiting review, or a Home forecast tile.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice G07 · Repeat a step on completion

### Drawn steps

- [HM18](flows.md#step-writes-and-partner-asks). Finish a repeating step and create the next one in one save.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                              | Proof and expected evidence                                                                                    |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| G07.1     | Check every approved interval, February month end, late completion, completion retry, two callers, and rollback on conflict. Exercise both explicit step and subject completion doors. Assert one current step and one Activity line for the successor. Prove cancellation never repeats and Undo follows Q13. | Run engine `npm run check` and app `node --test test/deal-next-steps.browser.ts test/home-columns.browser.ts`. |

### Files

- E Foreman `src/next-steps.ts`, `src/next-steps.test.ts`, `src/home-steps.ts`, `src/home-steps.test.ts`, `src/deals/next-detail.ts`, `src/who-did-what.ts`, `schema/next.sql`, proposed `schema/add-next-step-repeat.sql`, `docs/new-database.md`. A `js/pipeline.js`, `js/leads-workspace-app.js`, `js/workspace-business.js`, `src/ui/home/sections.tsx`, `test/deal-next-steps.browser.ts`, `test/home-columns.browser.ts`, proposed `test/step-repeat.browser.ts`.

### depends_on

- Doc harness, Deal page and directory step-editor handoffs, Q13 and schema approval.

### Non-goals

- Automatic vendor cadence and calendar invitations.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice G13 · Filter Updates and open a record beside it

### Drawn steps

- [HM17](flows.md#calendar-today-and-updates). Kind tabs, whole-scope marks, and exact open beside.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                  | Proof and expected evidence                                                                                              |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| G13.1     | Seed more than 100 unread updates and new arrivals, both partners, one dropped item and filings. Check eligible tab counts, unread filtering, day order and that Mark all acts across pages without changing the other partner's rows or original read times. Open and close a record beside the list, then verify the list state. | Run engine `npm run check` and app `node --test test/updates-destinations.browser.ts test/notifications-check.test.mjs`. |

### Files

- E Foreman `src/updates.ts`, `src/updates.test.ts`. A `notifications.html`, `js/notifications.js`, `js/notifications-model.js`, `css/notifications.css`, `test/updates-destinations.browser.ts`, `test/notifications-check.test.mjs`.

### depends_on

- G04 notice contract, T3-18, page-aware panel, and Q12. Mark-all and existing-kind work can start once the shared readers are handed off.

### Non-goals

- Recreating Unread only and day grouping, filing correction actions, and adding marks to history outside the ruling.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice G17 · Tick a step item

### Drawn steps

- [HM19](flows.md#step-writes-and-partner-asks). Keep completion attached to the exact item.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                        | Proof and expected evidence                                                                                    |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| G17.1     | Load an old step with identical text items and a dated object. Tick one, refresh both displays, edit and reorder the items, and check the same item stays checked. Two conflicting saves cannot change the wrong item. Undo a tick without completing the step, then complete the whole step explicitly. | Run engine `npm run check` and app `node --test test/deal-next-steps.browser.ts test/home-columns.browser.ts`. |

### Files

- E Foreman `src/next-steps.ts`, `src/next-steps.test.ts`, `src/home-steps.ts`, `src/home-steps.test.ts`, `src/deals/next-detail.ts`, `schema/next.sql`, proposed `schema/add-step-item-progress.sql`, `docs/new-database.md`. A `src/ui/home/sections.tsx`, `js/pipeline.js`, `test/home-columns.browser.ts`, `test/deal-next-steps.browser.ts`. Reserve the exact existing checklist read paths at the G07 handoff.

### depends_on

- Doc harness, G07 for repeat/list interaction, Q14, and schema approval.

### Non-goals

- Nested tasks, progress automatically ending a step, and a new vendor cadence.

### Builder report

Use the [builder report format](#builder-report-format).
