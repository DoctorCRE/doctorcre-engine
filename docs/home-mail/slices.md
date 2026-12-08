# Build slices

The IDs match the November 29 ready queue. Each section is the source for one slice issue after approval. Fill in the approved revision and issue numbers when dispatching. `E` is engine and `A` is app. Foreman runs every engine part. Paths are expected write files, with ownership in [Lanes](lanes.md). If a new door needs grants, a migration or an entry point outside its lane, the coordinator reserves the exact paths before dispatch.

## Builder report format

Report the branch and head, implemented flow IDs, files changed, and proof results. Cite the drawing for any unresolved risk and identify which parts can proceed.

## Slice H-after · Finish Home review changes

### Drawn steps

- [HM01–HM03](flows.md#home-and-covering). Inbox kind chips, exact source context and the written Coming up order.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                                                                                                     | Proof and expected evidence                                                                                                                                                                    |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H-after.1 | Use a dashboard with mixed decision kinds and an exact reply to a later message. Check chip visibility, row counts, filter navigation and no duplicate conversation. Close and reopen an exact link and reload with a local unsaved edit. Verify the answered sender, thread order, earlier-text disclosure, and one primary action. At 1280x640 and 1440x900 check date, title and deal order and the Calendar link. | Use `node --test test/home-columns.browser.ts test/home-columns-review.browser.ts test/home-inbox-advance.browser.ts`. Engine tests cover mixed decision kinds and counts if the read changes. |

### Files

- A `src/ui/home/sections.tsx`, `src/ui/home/inbox.tsx`, `src/ui/home/engine-review.ts`, `src/ui/home/review-card.tsx`, `src/ui/home/draft-edits.ts`, `src/ui/home/coming-up-tile.tsx`, `css/home-today.css`, `test/home-columns.browser.ts`, `test/home-columns-review.browser.ts`, `test/home-inbox-advance.browser.ts`. E via Foreman if counts need the full dashboard read, `engine/home-inbox-review.ts`, `engine/home-inbox-review.test.ts`. Screen wording in E `docs/screens/home-inbox.md`.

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

| Criterion | Observable result                                                                                                                                                                                                                                                                                                         | Proof and expected evidence                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| H-style.1 | Start with 30 Inbox rows, busy Reminders, a reply with long authored paragraphs, history and multiple suggestions in both themes. Check no horizontal scroll, focus return, primary send, reachable recipients and earlier-text disclosure. If the current app passes, close with dated evidence and skip layout changes. | Run `node --test test/home-columns-review.browser.ts` with phone touch, short laptop and wide desktop cases. |

### Files

- A `css/home-dashboard.css`, `css/inbox.css`, `src/ui/home/review-card.tsx`, `test/home-columns-review.browser.ts`.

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

| Criterion    | Observable result                                                                                                                                                                                                                                                                                                                                                                                                       | Proof and expected evidence                                                                                                                                |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W-calendar.1 | Test a proposed, confirmed, and resolved date on active deals. Calendar displays the first two with visible proposal state. The confirmed read still feeds Home Coming up. Assert Month and Day link to the exact deal. Test two back-to-back 15-minute meetings and a true overlap, narrow Day text, the ruled count at narrow and wide widths with the day panel open, and Today controls on touch and fine pointers. | Run engine `npm run check` and app `node --test test/calendar-day-view.browser.ts test/calendar-dated-days.browser.ts test/calendar-day-panel.browser.ts`. |

### Files

- E Foreman `engine/deals/calendar.ts`, `engine/deals/calendar.test.ts`, `docs/screens/calendar.md`. A `js/calendar.js`, `js/calendar-model.js`, `css/calendar.css`, `css/app-shell.css`, `src/ui/home/today-panel.ts`, `docs/features/calendar.md`, `test/calendar-day-view.browser.ts`, `test/calendar-dated-days.browser.ts`, `test/calendar-day-panel.browser.ts`.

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

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Proof and expected evidence                                                   |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| T3-04.1   | With the same deal, owner and warning text, let two distinct sources become eligible on different sweeps. Each queues once even under concurrent sweeps. Check both mailbox partners, expired claims, a competing Claude tick with its key absent, no Mac claim and no provider fallback. A transient 429 queues the job and retries only on a later eligible tick. A credit-exhaustion error finishes the job without a draft, keeps its warning and pauses subsequent prepaid calls across ticks until the pause is cleared. Prove that an ordinary rate limit never sets that pause. Check a stale lease, later answer, changed owner, denied mailbox, invalid quote or model-supplied recipients. A valid live completion stores one stamped pending draft and a replay returns the original result. | Prove equivalent eligibility for each partner through engine `npm run check`. |

### Files

- E Foreman `engine/deals/attention.ts`, `engine/deals/attention-alerts.ts`, `engine/deals/attention-alerts.test.ts`, `engine/doc-queue.ts`, `engine/doc-backup.ts`, proposed `engine/follow-up-openai.ts` and `engine/follow-up-openai.test.ts`, `engine/reply-drafts.ts`, `engine/reply-drafts.test.ts`, `schema/next.sql`, proposed `schema/add-follow-up-draft-job.sql`. A `src/ui/home/sections.tsx` and `test/home-columns.browser.ts` if the existing reply projection needs a display change.

### depends_on

- Doc harness and Doc skills job ownership, T3-20's exact-thread evidence where applicable, Q4 and the dedicated prepaid OpenAI project and secret. The test stubs OpenAI and proves Claude and Mac lanes stay independent.

### Non-goals

- Paid fallback, new silence rules, generated sends, or embedding a Dot.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice T3-07 · Approve a reply for a later time

### Drawn steps

- [HM09–HM10 and HM22](flows.md#mail-decisions). Fixed-time approval and one local delivery path first. HM22 waits for its evidence and expiry ruling.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Proof and expected evidence                                                                                                                                                                     |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-07.1   | Exercise every preset and clock transition. Test a full multi-file Door 20 handoff and exact digest, wrong mailbox or document, missing or changed bytes and a partial attach. With no dispatch allowed before the due instant, race two claims, Send now and Cancel. Reclaim expired preparation. Repeat T3-20's intake and crash proofs with attachments. **Send again** after a proven no-send stages the full approved manifest. Prove the old runner or list caller cannot send a managed revision. Test both Q6 outcomes as applicable. | Run engine `npm run check`, app `node --test test/home-inbox-advance.browser.ts test/doc-chat.browser.ts`, and the existing outbox tests with synthetic drafts on the accepted runner revision. |

Through the local attachment route, verify that the runner creates and saves the complete draft before the separate Send step. Acknowledging that step leaves the orange clock. The next routine intake that matches the exact Sent item records one confirmation receipt and shows the green check. If the runner loses the result or intake cannot establish an exact match, the send stays Pending across replay and restart.

### Files

- E Foreman `engine/reply-drafts.ts`, `engine/reply-drafts.test.ts`, `engine/attachments.ts`, `engine/attachments.test.ts`, `engine/home-inbox-review.ts`, `engine/home-inbox-review.test.ts`, `schema/next.sql`, proposed `schema/add-reply-draft-schedule.sql`, `docs/new-database.md`. A `src/ui/home/engine-review.ts`, `src/ui/home/review-card.tsx`, `src/ui/doc-chat.tsx`, `test/home-inbox-advance.browser.ts`, `test/doc-chat.browser.ts`. The CARR owner supplies the separate save and Send steps for attachments, claim and recovery runner changes, and tests at the [delivery boundary](lanes.md#cross-batch-dependencies).

### depends_on

- Pin T3-20's completed engine storage migration and CARR runner with its common recovery proof, Doc harness, Q5–Q6, and coordinated schema and runner approval. Pin the accepted CARR revision for roll-out and integration proof.

### Non-goals

- Outlook exact opening. The conditional follow-on remains blocked by Q6.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice T3-16 · Quote an exact email into Doc or a reply

### Drawn steps

- [HM11](flows.md#mail-decisions). Preserve selected words and the exact source through both composer handoffs.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                                                                 | Proof and expected evidence                                                                                  |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| T3-16.1   | Select from the second of two messages with identical subjects. Open a quote chip and confirm the exact message and selected text. Exercise the ruled quote cap in both composers, including restoration. Check optional comments in Doc, literal quote preview in reply, a denied or vanished source, keyboard flow, and no mail write or submission until the current approval. | Run `node --test test/deal-activity.browser.ts test/doc-chat.browser.ts test/home-inbox-advance.browser.ts`. |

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

- [HM12](flows.md#mail-decisions). Read the newer partner reply before deciding again and establish the shared managed delivery contract for immediate replies.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Proof and expected evidence                                                                                                                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-20.1   | Seed exact newer, older and same-subject unrelated messages, and a newer reply the actor cannot open. Check approval refusal and immediate dispatch refusal, including a reply recorded after approval. Opening a card preserves the old basis, local edit and absence of a release. Test the ruled renewed confirmation and capture-gap paths. Keep existing failed-draft reconciliation. Apply the common migration to a populated pre-T3-20 fixture. Prove a lost preparation claim can recover and the old runner cannot send a managed revision. Exercise the send outcomes, recovery and screen reads below. | Run engine `npm run check`, app `node --test test/home-inbox-advance.browser.ts test/doc-chat.browser.ts test/deal-activity.browser.ts test/leads-workspace.test.mjs`, and the CARR outbox self-test on the paired heads. |

For each local Send route, verify the binding survives a crash at Send. Exercise the bound send record arriving first, the Sent capture arriving first, and a crash after capture but before the confirmation receipt. Recover using the stored capture. Replay both inputs and verify one receipt, one Send, and the canonical email link after filing. Acknowledgement alone leaves the orange clock even when the compose window closes and the draft is absent. T3-07 repeats these proofs for attachments.

Commit the fence and crash before Send. Intake sees an independently sent item with the same account, recipients, subject and body in the attempt window. Assert Pending, zero managed Send calls and no confirmation receipt. Repeat for an unresolved legacy attempt with a heuristic receipt and assert it stays Pending and out of all send and retry lists. An empty scan, partial scan, other-mailbox lookalike, or competing matches without an exact binding also leaves the attempt Pending.

Record an abort before Send and a refusal after the fence that proves non-submission. Each gets the red x, saved reason and eligible recovery action. A later delivery report leaves the mark as recorded and gives no retry. Replay **Send again** or press it twice and assert one fresh approval, one attempt and one new Send. Verify a stale outcome cannot change the newer attempt and the other partner cannot act on it.

Read the same outcome in the exact Home reply review, Doc, and the outgoing message filed in Deal Activity and Lead Activity. Include a same-subject message in each record view and a Home conversation whose leading decision answers a different email. Only the matching send carries the mark. Verify accessible labels and that covering the other Home exposes neither a private send nor its evidence.

Doc skills slice D-D3 proves a new-email card with one confirmed copy, one Pending copy, and one proven failure. The filed message for the confirmed copy carries the same green check. **Retry** is available only for the failed copy. Choose it and verify one new attempt for that copy and no new submission for either of the other copies.

### Files

- The Home, mail and steps lane owns the shared recovery contract in T3-20. E Foreman `engine/reply-drafts.ts`, `engine/reply-drafts.test.ts`, `engine/home-email-thread.ts`, `engine/home-email-thread-read.test.ts`, `engine/home-inbox-review.ts`, `engine/home-inbox-review.test.ts`, `schema/next.sql`, proposed `schema/add-reply-draft-release.sql`, `docs/new-database.md`, `docs/screens/home-inbox.md`. A `src/ui/home/engine-review.ts`, `src/ui/home/inbox.tsx`, `src/ui/home/review-card.tsx`, `src/ui/doc-chat.tsx`, `test/home-inbox-advance.browser.ts`, `test/doc-chat.browser.ts`. The additive migration and fresh schema carry the review basis, frozen release, preparation lease, per-attempt fence and intake-stamped send outcome. Managed confirmation records the observed Sent item identity. The send time may be absent. Older approvals remain readable without assuming a reviewed basis or a Sent result. The CARR owner supplies the claim-capable immediate runner and crash, timeout, and legacy-drain proofs. The intake handoff supplies routine Sent observations and the proof of exact attempt matching. Reserve any additional reader, capture or screen paths with their owners before dispatch. T3-07 adds schedules and attachments on the completed engine and CARR heads. [Outlook delivery](flows.md#outlook-delivery)
- T3-20 owns the existing Deal and Lead Activity reads and app mounts for these marks. Reserve their paths with the Deal page and Leads owners before dispatch. Put the mixed-conversation proof in `test/home-inbox-advance.browser.ts`. Extend `test/deal-activity.browser.ts` and `test/leads-workspace.test.mjs` for the filed-message marks and cover both engine projections.
- T3-20 hands the shared outcome contract to the D-D3 owner for the new-email card, exact-copy filing and mixed-result proof in `test/doc-chat.browser.ts`. Sequence the shared Doc edits in that order before integration. [Doc skills slice D-D3](../doc-skills/slices.md#slice-d-d3--send-the-exact-approved-new-draft)

### depends_on

- Doc harness, Q7, and the pinned CARR runner, intake and Activity handoffs in [Lanes](lanes.md#cross-batch-dependencies). Apply the common migration before enabling immediate sends through the new gate. T3-07 starts from the tested engine and CARR heads.

### Non-goals

- Broadening mailbox access, reimplementing failed-draft cleanup, and adding the scheduled-release path owned by T3-07.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice T3-26 · Cover the other Home as yourself

### Drawn steps

- [HM05–HM06](flows.md#home-and-covering). Covered view and versioned take with the real actor.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                                           | Proof and expected evidence                                                           |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| T3-26.1   | Sign in as each of two synthetic partners. The covered view shows whose work it is and blocks direct writes to marks and private reviews. Take an eligible step, retry the request, and inspect one ownership change stamped to the acting user. Check a stale take, a conflicting open step, direct foreign private links, and returning to your own Home. | Run engine `npm run check` and app `node --test test/home-columns-review.browser.ts`. |

### Files

- E Foreman `engine/home-inbox.ts`, `engine/home-inbox.test.ts`, `engine/home-marks.ts`, `engine/home-marks.test.ts`, `engine/next-steps.ts`, `engine/next-steps.test.ts`, `docs/screens/home-inbox.md`. A `src/ui/home/dashboard-read.ts`, `src/ui/home/home.tsx`, `src/ui/home/inbox.tsx`, `test/home-columns-review.browser.ts`. Reserve a migration path if the ruling requires a separate stored hand-over.

### depends_on

- Doc harness, H-after, Q3, and affected identity or schema approval.

### Non-goals

- User impersonation, private mail, Doc history sharing, and covered-partner mark writes.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice G03 · Move or add a step on Calendar

### Drawn steps

- [HM14–HM15](flows.md#calendar-today-and-updates). Use existing create, date change and strict-version Undo.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                                                                                                                                         | Proof and expected evidence                                                                                                  |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| G03.1     | Drag an open synthetic step in Month and Week, exercise the keyboard/touch action, undo once, and simulate a newer write before another undo. Start a step from an empty day and verify its exact saved record and date. Verify the deal, lead and vendor add choices with rereads of the saved steps. Use all open rows in the current editable Calendar projection as the movement baseline. Confirm proposed and confirmed contract dates cannot drag. | Run `node --test test/calendar-step-actions.browser.ts` after adding that file. Engine read changes require `npm run check`. |

### Files

- A `js/calendar.js`, `js/calendar-model.js`, `css/calendar.css`, proposed `test/calendar-step-actions.browser.ts`, `docs/features/calendar.md`. E Foreman for the eligible step version and Lead read, `engine/deals/calendar.ts`, `engine/deals/calendar.test.ts`, `docs/screens/calendar.md`.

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

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Proof and expected evidence                                                                                                                           |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| G04.1     | On a deal, lead and vendor, save a confirmed typed mention and an unconfirmed pasted mention. Retry the first save and inspect one recipient notice and shared note. Check the approved assignment kinds and no duplicate on replay. Read the notice in Updates, verify Q15's Home eligibility, then reply or create a dated step. Check the exact targets, author and recipient, no action by another user, the ordinary-step conflict, a successful atomic resolution and two racing resolutions. | Verify the save and audit actor through engine `npm run check`. Add focused browser cases for Deal Activity, Home, and the covered directory editors. |

### Files

- E Foreman `engine/activity/next-record.ts`, `engine/activity/next-record.test.ts`, `engine/next-steps.ts`, `engine/next-steps.test.ts`, `engine/home-inbox-reviews-updates.ts`, `engine/home-inbox-reviews-updates.test.ts`, `engine/home-marks.ts`, `engine/home-inbox.ts`, `schema/next.sql`, proposed `schema/add-partner-asks.sql`, `docs/new-database.md`. A `js/pipeline.js`, `js/leads-workspace-app.js`, `js/workspace-business.js`, `src/ui/home/inbox.tsx`, `test/deal-activity.browser.ts`, `test/home-columns.browser.ts`, proposed `test/partner-asks.browser.ts`. G13 consumes the completed G04 notice projection and actions. G04 owns the shared eligibility and signed-in writes. G13 owns the Updates read, marks endpoint and app controls.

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

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                                                                   | Proof and expected evidence                                                                            |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| G06.1     | Use a fixture larger than two pages, with several rows on one record and date, both owners, held and undated steps, and past, future, confirmed and proposed dates. Page through each eligible typed row exactly once, including across a tied cursor. Check the Central midnight boundary, filter and refresh reset, and exact record open beside with position restored on close. | Run engine `npm run check` and app `node --test test/calendar-list.browser.ts` after adding that file. |

### Files

- E Foreman `engine/deals/calendar.ts`, `engine/deals/calendar.test.ts`, `engine/deals/routes.ts`, `engine/deals/routes.test.ts`, `docs/screens/calendar.md`. A `calendar.html`, `js/calendar.js`, `js/calendar-model.js`, `css/calendar.css`, `docs/features/calendar.md`, proposed `test/calendar-list.browser.ts`.

### depends_on

- W-calendar, Q11, and approved page-aware panel contract.

### Non-goals

- A second meeting feed, contract dates awaiting review, or a Home forecast tile.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice G07 · Repeat a step on completion

### Drawn steps

- [HM18](flows.md#step-writes-and-partner-asks). Finish a repeating step and create the next one in one save. Supply HM17's identity-filtered history read to G13 from this lane.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Proof and expected evidence                                                                                    |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| G07.1     | Check Every week, Every 2 weeks, Every month, Every quarter and Every year in Add step and Edit on deals and the lead, client and vendor editors. Exercise Door 18 completion by ID and subject and Door 21 acceptance for call, meeting and note proposals. Race two distinct requests for the same observed subject occurrence and race a proposal against a direct end. Check that the loser cannot finish the successor, an unversioned repeat request writes nothing, and same-key replay returns the first receipt. Exercise both job completion routes and the owner's Home Undo proof below. Check one successor and Activity line, rollback on conflict, and no successor on dismissal or cancellation. Test month-end and leap-day anchor recovery under the ruled cadence, direct and automatic Undo under the ruled policy with untouched, edited and already completed successors, and no Undo for proposal acceptance. Prove that automatic Undo still requires the owner and exact job completion change ID. | Run engine `npm run check` and app `node --test test/deal-next-steps.browser.ts test/home-columns.browser.ts`. |

For automatic Undo, complete a repeating ordinary deal step as a job so the exact successor opens with a future due date. In `engine/held-steps.test.ts`, read `automatic_resolutions` as the signed-in owner and use the returned completed step ID and change ID to undo. Confirm the original step reopens, the exact successor retires, and the completion leaves the next Home read. Check that the other partner cannot see or undo it and that an unrelated replacement, edited successor, or completed successor offers no Undo. In `test/home-columns.browser.ts`, load the owner's Home fresh from the same response contract, open the offered completion review, and click **Undo**. Assert the request carries the completed step ID and returned change ID. After refresh, the original due step is back and the Undo review is gone.

G07 also proves the Your partner history read. Seed native and imported history with matching display names, jobs sponsored by the counterpart, imported automatic causes and more than a page of newer ineligible entries. Page through eligible entries with tied timestamps and verify none are dropped, duplicated or misattributed. Check the existing unfiltered read.

### Files

- E Foreman `engine/next-steps.ts`, `engine/next-steps.test.ts`, `engine/held-steps.ts`, `engine/held-steps.test.ts`, `engine/proposals.ts`, `engine/proposals.test.ts`, `engine/home-steps.ts`, `engine/home-steps.test.ts`, `engine/deals/next-detail.ts`, `engine/who-did-what.ts`, `engine/who-did-what.test.ts`, `schema/next.sql`, proposed `schema/add-next-step-repeat.sql`, `docs/new-database.md`. A `js/pipeline.js`, `js/leads-workspace-app.js`, `js/workspace-business.js`, `src/ui/home/sections.tsx`, `src/ui/home/home.tsx`, `src/ui/home/inbox.tsx`, `test/deal-next-steps.browser.ts`, `test/home-columns.browser.ts`, proposed `test/step-repeat.browser.ts`. Update E `docs/screens/home-inbox.md` with the automatic Undo eligibility. Update E `docs/screens/deals.md`, `docs/screens/leads.md`, `docs/screens/clients.md` and `docs/screens/vendors.md` with the editor changes.

### depends_on

- Doc harness, Deal page and directory step-editor handoffs, Q13 and schema approval. Before enabling repeats, pin the CARR owner handoff for the versioned `complete-action` caller. The adapter forwards the observed occurrence and version, surfaces the repeat conflict to an unversioned caller, and never automatically resubmits with a replacement occurrence. Test the pinned request, a stale version and a replay at the CARR boundary.

### Non-goals

- Automatic vendor cadence and calendar invitations.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice G13 · Filter Updates and open a record beside it

### Drawn steps

- [HM17](flows.md#calendar-today-and-updates). Kind tabs, whole-scope marks, and exact open beside.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Proof and expected evidence                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| G13.1     | Seed every tab source, including explicitly attributed partner history, T3-18 filings and their checks, available or unavailable portal producer per Q12, tour feedback, and G04 asks and assignment notices. Verify exact destinations, full-scope counts, and the ruled unavailable portal and history count states. Your partner uses G07's filtered reader and continues in counterpart history even when newer rows belong to the viewer or a job. Page across more than 100 personal unread rows and check the ruled Mark all scope, post-cutoff arrivals, drops, other-partner isolation and first read times. Open a record beside the list and restore the same tab and position. | Run engine `npm run check` and app `node --test test/updates-destinations.browser.ts test/notifications-check.test.mjs`. |

### Files

- E Foreman `engine/updates.ts`, `engine/updates.test.ts`. A `notifications.html`, `js/notifications.js`, `js/notifications-model.js`, `css/notifications.css`, `test/updates-destinations.browser.ts`, `test/notifications-check.test.mjs`.

### depends_on

- Pin G04's completed engine commit as the prerequisite for Asks. The coordinator hands off its notice reader, eligibility and actions before G13 starts. Pin G07's completed engine commit for the identity-filtered history read and cursor. Use the completed T3-18 read and checked marks, the page-aware panel, and Q12. Pin any approved portal producer at dispatch.

### Non-goals

- Recreating Unread only and day grouping, filing correction actions, and adding marks to history outside the ruling.

### Builder report

Use the [builder report format](#builder-report-format).

## Slice G17 · Tick a step item

### Drawn steps

- [HM19](flows.md#step-writes-and-partner-asks). Keep completion attached to the exact item.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                                                                                                                                                                                                             | Proof and expected evidence                                                                                           |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| G17.1     | Load an old step with two identical text items and a dated fact. Tick one stable ID, refresh both displays, then reorder and apply the ruled behavior for text edit. Two conflicting saves cannot change the wrong item. Undo a tick without completing the step, then finish explicitly and verify the ruled carry behavior. | Run engine `npm run check` and app `node --test test/deal-next-steps.browser.ts test/home-columns-review.browser.ts`. |

### Files

- E Foreman `engine/next-steps.ts`, `engine/next-steps.test.ts`, `engine/home-steps.ts`, `engine/home-steps.test.ts`, `engine/deals/next-detail.ts`, `schema/next.sql`, proposed `schema/add-step-item-progress.sql`, `docs/new-database.md`. A `src/ui/home/sections.tsx`, `js/pipeline.js`, `test/home-columns.browser.ts`, `test/deal-next-steps.browser.ts`. Reserve the exact existing checklist read paths at the G07 handoff.

### depends_on

- Doc harness, G07 for repeat/list interaction, Q14, and schema approval.

### Non-goals

- Nested tasks, progress automatically ending a step, and a new vendor cadence.

### Builder report

Use the [builder report format](#builder-report-format).
