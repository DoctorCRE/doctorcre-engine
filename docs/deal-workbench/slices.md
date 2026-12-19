# Build slices

Each slice matches one queue unit. The IDs also key the [flows](flows.md), the [base reconciliation](current-state.md), and the [lanes](lanes.md). The coordinator files implementation issues after approval. Use the approved drawing commit in each issue. For a two-repository slice, use the same ID for the engine contract and its app companion. Foreman owns the engine work. Record both heads in the builder report. A question blocks only the behavior that depends on its answer.

Exact existing paths are listed below. A named new path is the expected write location if its question is approved. For app changes that introduce a compiled UI entry, confirm the existing app build path and reserve those wiring files with their current owner before dispatch. The Records lane owns any app Worker route wiring after the previous owner releases it. The Foreman lane owns final screen-doc edits and pairs them with the change that ships.

## Builder report

Give the branch and exact head for each repo, the drawn steps implemented, files changed, and the commands and results. Name any part still blocked and cite its question. Include the failing-before and passing-after behavior proof.

## D-board · Remember folded Board phases

**Repo and lane.** App. Deals.

### Drawn steps

Implement [D-board and DW-02](flows.md#deals-board-list-and-creation).

### Acceptance and proofs

| Criterion | Observable result                                                     | Proof and expected evidence                                                                                                                                                    |
| --------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D-board   | The device remembers the fold. A phase move still needs confirmation. | Fold a phase, reload on the same device, drop once, cancel, and drop and confirm. The strip shows name and count, cancel leaves the source phase, and confirmation saves once. |

### Files

- App. `src/ui/js/pipeline.ts`, `css/pipeline.css`, `test/deals-board-move.browser.ts`.

### Depends on

Doc harness file handoff. [Q01](questions.md#q01-folded-columns).

### Non-goals

List folding, deal population, and phase save rules.

## D-list · Group and edit Deals List

**Repo and lane.** Engine and App. Foreman owns the versioned action read and locked save. Deals owns the List controls. Records owns the List save switch in the app proxy.

### Drawn steps

Implement [D-list and DW-01, DW-02, DW-05](flows.md#deals-board-list-and-creation).

### Acceptance and proofs

| Criterion | Observable result                                                              | Proof and expected evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-list    | Grouping changes presentation only. Inline saves name the exact owner or step. | Group the same records four ways, including two same-name clients and a row with no market. Toggle a column. Edit an owner and the exact visible writable step. Prove exact action version and writability for a deal step and a borrowed step. Verify an open step at version `0` saves and an ended step at its current version refuses. Race an end against a List save and prove the lock guards the write. Verify stale and disabled-switch refusals leave the original and replacement steps untouched. Exercise an existing caller without the open-state opt-in. Run the List browser suite at desktop and phone widths. |

### Files

- App. `src/ui/js/pipeline.ts`, `js/pipeline-model.js`, `css/pipeline.css`, `pipeline.html`, `test/deals-list.browser.ts`.
- Engine, Foreman. `engine/deals/next-board.ts`, `engine/deals/next-board.test.ts`, `engine/next-steps.ts`, `engine/next-steps.test.ts`.
- App, Records. `src/worker.ts` and `test/worker-check.test.ts` for List date forwarding and each switch-off refusal.

### Depends on

Doc harness file handoff. G05 supplies shared date input when available. [Q02](questions.md#q02-list-values-and-preferences).

### Non-goals

Board contents and a second step or deal save door.

## D-owner · Select the owner of a suggested step

**Repo and lane.** App, Engine only if no existing ID-bearing read. Deals, Foreman if needed.

### Drawn steps

Implement [D-owner and DW-01, DW-02](flows.md#deals-board-list-and-creation).

### Acceptance and proofs

| Criterion | Observable result                                                | Proof and expected evidence                                                                                                                                                              |
| --------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-owner   | The accepted suggestion creates a step for the selected partner. | Edit a pending suggestion to the other partner and accept. Verify the request carries that exact owner ID, the saved step uses that owner, and a refusal leaves the proposal reviewable. |

### Files

- App. `src/ui/js/pipeline.ts`, `src/ui/deal-suggestion-email.ts`, `test/deal-next-steps.browser.ts`.
- Engine, Foreman. `engine/deals/routes.ts`, `engine/deals/routes.test.ts` only if the existing signed-in response has no eligible partner IDs.

### Depends on

Doc harness file handoff. Proposal decision and eligibility in [door 21](../new-database.md#L2458-L2459).

### Non-goals

A second accept flow or a different owner rule for existing steps.

## D-tours · Plan stops from the client website

**Repo and lane.** App and Engine. Deals and Foreman.

### Drawn steps

Implement [D-tours and DW-01, DW-02](flows.md#tours-and-plan).

### Acceptance and proofs

| Criterion | Observable result                                                                | Proof and expected evidence                                                                                                                                                                                                                                                                |
| --------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D-tours   | The site order feeds selectable properties. A tour reloads with its saved stops. | Seed website and linked-deal properties in different orders. Pick two from the website, rearrange and save. Reopen as the other partner. Check that start time survives save, replay and reopen. Check an old plan with unknown time, absent site, lost access, search and stale revision. |

### Files

- App. `src/ui/js/pipeline.ts`, `src/ui/deal-tour-plans.ts`, `test/deal-tours-browser.test.mjs`.
- Engine, Foreman. `engine/deals/tours.ts`, `engine/deals/tours.test.ts`, `schema/next.sql`, `schema/add-tour-planning-time.sql`, `docs/new-database.md`. Website storage stays with its prerequisite design.
- App, Records. `src/worker.ts` and `test/worker-check.test.ts` for any new published feed route under the existing tour gate.

### Depends on

Doc harness file handoff. Approved website contents contract with exact property IDs. [Q04](questions.md#q04-website-properties).

### Non-goals

Editing the website and changing existing stop completion rules.

## D-packet · Print the saved tour

**Repo and lane.** App. Deals.

### Drawn steps

Implement [D-packet and DW-02](flows.md#tours-and-plan).

### Acceptance and proofs

| Criterion | Observable result                                                       | Proof and expected evidence                                                                                                                                                                                                                |
| --------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D-packet  | The saved stop order appears in the printable cover and property pages. | Generate a packet from a saved two-stop plan. Check date, stop times, order and one page per property. Let the other partner immediately edit the tour and verify the packet renders the original receipt. A refused save opens no packet. |

### Files

- App. `src/ui/deal-tour-plans.ts`, `css/deal-tour-print.css`, `test/deal-tours-browser.test.mjs`.

### Depends on

Foreman’s D-tours save receipt and the Deals tour editor. [Q05](questions.md#q05-packet-facts).

### Non-goals

An engine PDF generator or filing the PDF to Documents.

## T-leases · See expiring leases and start a renewal

**Repo and lane.** Engine and App. Foreman and Deals.

### Drawn steps

Implement [T-leases and DW-01, DW-02, DW-05](flows.md#tours-and-plan).

### Acceptance and proofs

| Criterion | Observable result                                                        | Proof and expected evidence                                                                                                                                                                                                                                                                |
| --------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T-leases  | The lane shows eligible dates. Starting renewal carries the exact lease. | Seed current, superseded, and out-of-window leases. Verify Central limits and client, address, expiration, every current-version notice and the latest open renewal. Include lost and won siblings. Confirm Add deal writes the exact source lease for the original or a successor client. |

### Files

- App. `src/ui/deal-plan.tsx`, `src/ui/js/deal-timeline.ts`, `src/ui/js/pipeline.ts`, `src/ui/deal-prospects.tsx`, `src/ui/prospect-management.tsx`, `test/deal-timeline-browser.test.mjs`.
- Engine, Foreman. `engine/deals/client-leases.ts`, `engine/deals/client-leases.test.ts`, `docs/new-database.md`.
- App, Records. `src/worker.ts` and `test/worker-check.test.ts` for the signed-in Timeline lease read and the separate save switch.

### Depends on

Useful recorded leases confirmed by the coordinator. [Q06](questions.md#q06-lease-window-and-renewal) for action placement with an open renewal.

### Non-goals

Canonical lease copy work and rewriting Add deal.

## T-more · Forecast purchase and land work

**Repo and lane.** Engine. Foreman.

### Drawn steps

Implement [T-more and DW-05, DW-07](flows.md#tours-and-plan).

### Acceptance and proofs

| Criterion | Observable result                                           | Proof and expected evidence                                                                                                                                                                     |
| --------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T-more    | Purchase and land dates and completion use approved inputs. | Cover one purchase and one land fixture with different approved workflows, missing evidence, completion, and a manual date override. Check equivalent lease and renewal forecasts remain valid. |

### Files

- Engine, Foreman. `engine/deals/typical-lengths.ts`, `engine/deals/typical-lengths.test.ts`, `engine/deals/checklist.ts`, `engine/deals/checklist.test.ts`, `engine/deals/plan.ts`, `engine/deals/plan.test.ts`, `docs/new-database.md`.

### Depends on

Knowledge workflow handoff and reviewed purchase and land evidence. Agree DW-07 with T3-09. [Q07](questions.md#q07-forecast-and-completion).

### Non-goals

Backfilling guessed timing values or assuming all formerly requested documents completed work.

## T3-02 · See changes since the last visit

**Repo and lane.** Engine and App. Foreman, Records and Deals.

### Drawn steps

Implement [T3-02 and DW-01, DW-04](flows.md#history-and-shared-record-controls).

### Acceptance and proofs

| Criterion | Observable result                                             | Proof and expected evidence                                                                                                                                                                                                                                                                                                                      |
| --------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T3-02     | Each partner sees changes after their own acknowledged visit. | Open as both partners. Save a change, establish or advance one visit, and verify only that partner's boundary advances. Commit a lower-ID change after a higher-ID snapshot was read. Acknowledge two snapshots out of order and replay one. Verify the unseen late commit remains and marks only advance. A restricted source stays restricted. |

### Files

- App, Records. `src/ui/record-panel.ts`, `src/ui/js/workspace-business.ts`, `src/ui/js/leads-workspace-app.ts`, `src/worker.ts`, `test/worker-check.test.ts`, `test/page-panels-line-up.browser.ts`.
- App, Deals. `src/ui/deal-overview-side.ts` and `src/ui/js/pipeline.ts` mount the same summary contract.
- Engine, Foreman. `engine/who-did-what.ts`, `engine/deals/routes.ts`, `engine/worker.ts`, `schema/next.sql`, `schema/add-record-seen.sql`, `engine/who-did-what.test.ts`, `docs/new-database.md`. Storage paths depend on Q08.

### Depends on

Foreman can deliver the history contract after T3-01 without the app mounts. Records and Deals take their G18 mount heads and the pinned engine fixture before integrated acceptance. [Q08](questions.md#q08-since-your-last-visit).

### Non-goals

Save concurrency cursors and the Updates read mark.

## T3-03 · Restore an earlier deal value

**Repo and lane.** Engine and App. Foreman and Deals.

### Drawn steps

Implement [T3-03 and DW-01, DW-02](flows.md#history-and-shared-record-controls).

### Acceptance and proofs

| Criterion | Observable result                                       | Proof and expected evidence                                                                                                                                                                                                                                                                                                                        |
| --------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-03     | Restore and Undo write new history for eligible values. | Compare a known earlier value and a partial old payload with today's deal. Restore known fields atomically, replay and Undo by restore receipt. After a same-field intervening edit, refuse Undo even if the value returned to the restored value. Accept Undo after an unrelated edit. Verify source and actor stamps and zero writes on refusal. |

### Files

- App, Deals. `src/ui/deal-activity.ts`, `src/ui/js/pipeline.ts`, `test/deal-activity.browser.ts`.
- App, Records. `src/worker.ts` and `test/worker-check.test.ts` for authenticated Restore and Undo forwarding under the Deals save switch.
- Engine, Foreman. `engine/deals/routes.ts`, `engine/deals/next-change.ts`, `engine/deals/next-change.test.ts`, `engine/seen-change.ts`, `docs/new-database.md`.

### Depends on

Doc harness file handoff and T3-01 shared change-history design. [Q10](questions.md#q10-restore-and-undo).

### Non-goals

Changing history or restoring a locked offer round, a claim, or a merge.

## T3-06 · Compare filed LOI rounds

**Repo and lane.** Engine and App. Foreman and Documents.

### Drawn steps

Implement [T3-06 and DW-01, DW-03](flows.md#documents).

### Acceptance and proofs

| Criterion | Observable result                                                 | Proof and expected evidence                                                                                                                                                           |
| --------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-06     | Filed rounds show in order with exact terms, claims, and changes. | Seed two typed offers and a claim. Check both partner responses, correct order and field units, changed values, zero versus unknown, and that a round for another deal never appears. |

### Files

- App. `src/ui/deal-documents.tsx`, `test/deal-documents-browser.browser.ts`.
- Engine, Foreman. `engine/deals/next-detail.ts`, `engine/deals/next-detail.test.ts`, `docs/new-database.md`.

### Depends on

Foreman delivers the read independently. Documents mounts it after G10 and pins the engine response fixture for integrated acceptance. [Q17](questions.md#q17-round-comparisons).

### Non-goals

The old market Compare terms tab, comparing unfiled LOIs, and changing a filed round.

## T3-09 · Show deal checks and their fixes

**Repo and lane.** Engine and App. Foreman and Deals.

### Drawn steps

Implement [T3-09 and DW-07](flows.md#tours-and-plan).

### Acceptance and proofs

| Criterion | Observable result                                                  | Proof and expected evidence                                                                                                                                                                          |
| --------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-09     | One evaluation supplies the check results and each actionable fix. | Two consumers read the same failing check. Follow the link and fix its real source once. Reread Overview, the path, Needs attention, and Monday review. Verify count, applicability and empty state. |

### Files

- App. `src/ui/js/pipeline.ts`, `src/ui/deal-path.ts`, `src/ui/monday-review.tsx`, `test/deal-overview.browser.ts`.
- Engine, Foreman. `engine/deals/attention.ts`, `engine/deals/attention.test.ts`, `engine/deals/checklist.ts`, `engine/deals/checklist.test.ts`, `engine/deals/next-detail.ts`, `docs/new-database.md`.

### Depends on

Doc harness file handoff and Knowledge workflow handoff. Agree DW-07 with T-more. [Q07](questions.md#q07-forecast-and-completion).

### Non-goals

Adding status text to Board cards or a second way to save the same fix.

## T3-13 · Preview exact record facts

**Repo and lane.** App, Engine only if approved access is missing. Records and Deals, Foreman if needed.

### Drawn steps

Implement [T3-13 and DW-01](flows.md#history-and-shared-record-controls).

### Acceptance and proofs

| Criterion | Observable result                                                  | Proof and expected evidence                                                                                                                                                        |
| --------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-13     | The preview shows available facts for the exact authorized record. | Hover or use keyboard focus on a linked name, long-press it on a phone, and still open its record. Race two records with the same name and deny one. Never show the wrong payload. |

### Files

- App. `src/ui/record-links.ts`, `src/ui/js/pipeline.ts`, `src/ui/js/workspace-business.ts`, `test/record-links.test.ts`, `test/note-record-links.browser.ts`.
- Engine, Foreman. `engine/deals/routes.ts`, `engine/deals/routes.test.ts` only if the first exact record read cannot supply the agreed facts.

### Depends on

Doc harness and Leads county file handoffs. [Q11](questions.md#q11-record-preview).

### Non-goals

Showing extra content on a resting Board card or guessing records from plain text.

## T3-14 · Try different offer terms

**Repo and lane.** App, Engine only for an approved estimate read. Documents, Foreman if needed.

### Drawn steps

Implement [T3-14 and DW-03, DW-06](flows.md#documents).

### Acceptance and proofs

| Criterion | Observable result                                                         | Proof and expected evidence                                                                                                                                                                                              |
| --------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T3-14     | Changing the copy changes the estimate and leaves the filed round intact. | Check owner-approved worked examples and missing data. Edit the copy, reload, and see the recorded terms intact. Handoff opens a draft for the exact record or saves an explicit note. Neither action changes the round. |

### Files

- App. `src/ui/deal-documents.tsx`, `src/ui/deal-offer-terms.tsx`, `test/deal-documents-browser.browser.ts`.
- Engine, Foreman. `engine/deals/routes.ts`, `engine/deals/routes.test.ts` if Q18 needs a separate signed-in commission read.

### Depends on

T3-06 mounted on G10. Documents owns the editor and Doc adapter in `src/ui/doc-chat.tsx` if needed after file release. Records owns bundle/proxy changes and worker test for a new route. D-D3 supplies draft review and send. [Q18](questions.md#q18-offer-calculation).

### Non-goals

Saving what-if state or sending an outgoing email from Documents.

## T3-15 · Mark a clause and prepare one email

**Repo and lane.** Engine and App. Foreman, Documents, Deals and Records.

### Drawn steps

Implement [T3-15 and DW-01, DW-03, DW-06](flows.md#documents).

### Acceptance and proofs

| Criterion | Observable result                                                        | Proof and expected evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-15     | Comments stay on the exact extraction and can produce one pending email. | Add two comments on distinct clauses. File a note and check Activity citation. Produce a second extraction of the same PDF with shifted text and verify both comments reopen the original extraction. Pass a range over an astral character and verify Ask Doc gets the exact quote. Reject a mismatched extraction or range, including a surrogate pair split. Check private sources and revoked access. Verify exact comments, recipient and mailbox in the pending draft and zero dispatch before approval. |

### Files

- App, Documents. `src/ui/deal-document-text-viewer.tsx`, `src/ui/deal-documents.tsx`, `src/ui/doc-chat.tsx`, `test/deal-document-text-browser.browser.ts`, `test/doc-chat.browser.ts`.
- App, Deals. `src/ui/deal-activity.ts` and `test/deal-activity.browser.ts` for the Activity citation.
- App, Records. `src/worker.ts` and `test/worker-check.test.ts` for the comment door and existing Doc proxy.
- Engine, Foreman. `engine/deals/document-comments.ts`, `engine/deals/document-comments.test.ts`, `engine/deals/routes.ts`, `schema/next.sql`, `schema/add-deal-document-comments.sql`, `engine/doc.ts`, `engine/doc-tools.ts`, `engine/doc.test.ts`, `docs/new-database.md`. Save and schema paths depend on Q19.

### Depends on

Released Doc files and the G10 viewer and exact-extraction read. D-D1 for linked skill sessions and D-D3 for outgoing draft review and sending. [Q19](questions.md#q19-clause-comments).

### Non-goals

Re-anchoring comments to text in another version or bypassing the outgoing review.

## T3-24 · Save named filters and sort on the device

**Repo and lane.** App. Records and Deals.

### Drawn steps

Implement [T3-24 and DW-01](flows.md#history-and-shared-record-controls).

### Acceptance and proofs

| Criterion | Observable result                                                       | Proof and expected evidence                                                                                                                                                                      |
| --------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T3-24     | A named view restores the list's own filters and sort for that partner. | Save and restore two views after reload on all four lists. Sign in as the other partner and check no view crosses that boundary. Verify empty and outdated settings and current Search behavior. |

### Files

- App. `src/ui/js/pipeline.ts`, `src/ui/js/workspace-business.ts`, `src/ui/js/leads-workspace-app.ts`, `test/deals-list.browser.ts`, `test/leads-first-screen.browser.ts`, `test/client-tiles.browser.ts`, `test/vendor-tiles.browser.ts`. Read `src/ui/js/search-model.ts`.

### Depends on

Doc harness and Leads county file handoffs. Records owns `scripts/ui-bundle.mjs` and directory adapters. Deals mounts the List adapter after the D-list grouping work.

### Non-goals

Server synchronization, a shared partner view, or changing Search.

## T3-27 · Prepare approved work on record changes

**Repo and lane.** Engine and App. Foreman, Dates and Deals, Records for Leads mount.

### Drawn steps

Implement [T3-27 and DW-06, DW-08](flows.md#workflow-dates-and-notifications).

### Acceptance and proofs

| Criterion | Observable result                                                                                 | Proof and expected evidence                                                                                                                                                                                                                                                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T3-27     | A qualifying committed event creates one traceable, reviewable run per matching rule and partner. | Commit a phase change matching two distinct rules at revision 1 for the same partner and verify both run once. Replay the event and create neither run again. Also commit and replay a qualifying lead arrival, roll back another event, interrupt after commit, and handle an uncertain sender result. Verify each run keeps one draft or result, exact target and mailbox, and awaits send approval. |

### Files

- App, Dates. `settings.html`, `src/ui/workflow-trigger-settings.tsx`, `test/workflow-triggers.browser.ts`.
- App, Deals. `src/ui/js/pipeline.ts`, `test/deal-overview.browser.ts`.
- App, Records. `src/ui/js/leads-workspace-app.ts`, `test/leads-first-screen.browser.ts`, `src/worker.ts`, `test/worker-check.test.ts`, `scripts/ui-bundle.mjs` for lead run, proxy and bundle.
- Engine, Foreman. `engine/deals/workflow-suggestions.ts`, `engine/deals/next-change.ts`, `engine/leads/email-intake.ts`, `engine/doc-workflow-triggers.ts`, `engine/doc-workflow-triggers.test.ts`, `engine/worker.ts`, `schema/next.sql`, `schema/add-workflow-triggers.sql`, `docs/new-database.md`. Job and storage paths depend on Q20.

### Depends on

Doc harness and Leads county file handoffs. Q20 pins producers and workflow revisions. D-D1 and D-D3 supply session and outgoing review contracts. [Q20](questions.md#q20-workflow-triggers).

### Non-goals

Arbitrary webhooks or unapproved rule authoring.

## T3-28 · Set a dated deal goal

**Repo and lane.** Engine and App. Foreman and Deals.

### Drawn steps

Implement [T3-28 and DW-05, DW-06, DW-07, DW-08](flows.md#workflow-dates-and-notifications).

### Acceptance and proofs

| Criterion | Observable result                                                      | Proof and expected evidence                                                                                                                                                                                                                 |
| --------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-28     | The saved date goal shows evidence and routes eligible follow-up work. | With an approved synthetic goal, process relevant and irrelevant mail and a standing check. Verify the displayed progress and repeat the event without a duplicate draft. A missing no-charge path leaves the follow-up dependency blocked. |

### Files

- App. `src/ui/js/pipeline.ts`, `src/ui/deal-goal.tsx`, `test/deal-overview.browser.ts`.
- Engine, Foreman. `engine/deals/goal.ts`, `engine/deals/goal.test.ts`, `engine/deals/routes.ts`, `engine/doc-workflow-triggers.ts` if the approved event flow is reused, `schema/next.sql`, `schema/add-deal-goal.sql`, `docs/new-database.md`. Storage paths depend on Q21.

### Depends on

T3-04, T3-08, and T3-09. [Q21](questions.md#q21-dated-goals).

### Non-goals

Implementing general standing jobs or treating estimated signing as a committed goal.

## T3-32 · Reopen the last record closed beside a page

**Repo and lane.** App. Records.

### Drawn steps

Implement [T3-32 and DW-01, DW-04](flows.md#history-and-shared-record-controls).

### Acceptance and proofs

| Criterion | Observable result                                                | Proof and expected evidence                                                                                                                                                    |
| --------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T3-32     | The shortcut reopens the exact last record under current access. | Close A then B. Reopen B with the chord and verify focus, exact current data, and refusal after permission changes. Check editor focus and the browser-reserved chord per Q09. |

### Files

- App. `src/ui/keyboard-shortcuts.ts`, `src/ui/record-panel.ts`, `test/keyboard-shortcuts.browser.ts`, `test/page-panels-line-up.browser.ts`.

### Depends on

Approved page-aware panel contract and G18. [Q09](questions.md#q09-panel-and-shortcut).

### Non-goals

Reopening a browser tab or spreading a static record snapshot across sessions.

## T3-34 · Offer the previous deal team on Add deal

**Repo and lane.** App and Engine if a lookup is needed. Deals and Foreman if needed.

### Drawn steps

Implement [T3-34 and DW-01, DW-02](flows.md#deals-board-list-and-creation).

### Acceptance and proofs

| Criterion | Observable result                                          | Proof and expected evidence                                                                                                                                                                                       |
| --------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-34     | Only chosen people from the eligible prior team are added. | Use two same-name clients and several earlier deals. Select two people on one exact client's offered team. Verify one addition per person and role, partial failure reporting, and no change to the earlier deal. |

### Files

- App. `src/ui/js/pipeline.ts`, `src/ui/deal-room-forms.tsx`, `test/deal-room-forms.browser.ts`, `test/deal-form-clarity-browser.test.mjs`.
- Engine, Foreman. `engine/deals/participants.ts`, `engine/deals/routes.ts`, `engine/deals/routes.test.ts` if no existing read can supply the team.

### Depends on

Doc harness file handoff. Approved workflow and [Q15](questions.md#q15-previous-team).

### Non-goals

Copying tasks, offer terms, dates, or an entire deal.

## T3-35 · Keep bullets in plain text notes

**Repo and lane.** App. Records and Deals.

### Drawn steps

Implement [T3-35 and DW-02](flows.md#history-and-shared-record-controls).

### Acceptance and proofs

| Criterion | Observable result                                | Proof and expected evidence                                                                                                                                            |
| --------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-35     | The stored plain-text note keeps its list lines. | Enter within a bullet at a caret and paste several lines. Save and reopen the note on the deal and directory. Check undo, composition, whitespace, and escaped markup. |

### Files

- App. `src/ui/note-bullets.ts`, `src/ui/js/pipeline.ts`, `src/ui/js/workspace-business.ts`, `src/ui/js/leads-workspace-app.ts` where it has the editor, `test/pipeline-note-text-check.test.ts`, `test/note-record-links.browser.ts`.

### Depends on

Doc harness and Leads county file handoffs. Records owns the shared helper, its directory adapter and any bundle registration in `scripts/ui-bundle.mjs`. Deals owns the pipeline adapter.

### Non-goals

Rich text storage or changing current note saves.

## G02 · Warn before contract dates

**Repo and lane.** Engine and App. Foreman and Dates.

### Drawn steps

Implement [G02 and DW-05, DW-08](flows.md#workflow-dates-and-notifications).

### Acceptance and proofs

| Criterion | Observable result                                                  | Proof and expected evidence                                                                                                                                                                                                                                                    |
| --------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| G02       | A confirmed date produces one eligible warning on its Central day. | Exercise all initial offsets on deterministic Central dates including a clock change, a rerun, reassignment, resolution, and opted-out delivery. Seed two same-day critical dates. Verify distinct reminders and eligible pushes and replay either one without duplicating it. |

### Files

- App, Records. `src/worker.ts`, `test/worker-check.test.ts`, `scripts/ui-bundle.mjs` for any new settings route and entry.
- App, Dates. `settings.html`, `src/ui/date-reminder-settings.tsx`, `src/ui/home/home.tsx` conditional on the current row adapter, `js/calendar.js`, `test/calendar-dated-days.browser.ts`, `test/home-reminders-title.browser.ts`, `test/date-reminder-settings.browser.ts`.
- Engine, Foreman. `engine/deals/calendar.ts`, `engine/deals/calendar.test.ts`, `engine/home-inbox.ts`, `engine/home-inbox.test.ts`, `engine/updates.ts`, `engine/preferences.ts`, `engine/deals/date-warnings.ts`, `engine/deals/date-warnings.test.ts`, `engine/worker.ts`, `wrangler.jsonc` if the approved scheduler requires it, `schema/next.sql`, `schema/add-contract-date-warnings.sql`, `docs/new-database.md`.

### Depends on

Doc harness, Calendar/Today, approved push sender for phone delivery, and [Q23](questions.md#q23-contract-warnings). Any new storage uses exact-file production approval.

### Non-goals

Changing confirm and resolution rules, existing attention windows, or sending a digest.

## G05 · Choose or type a Central calendar date

**Repo and lane.** App. Dates and Deals, Records for lead and vendor editors.

### Drawn steps

Implement [G05 and DW-05](flows.md#workflow-dates-and-notifications).

### Acceptance and proofs

| Criterion | Observable result                                                      | Proof and expected evidence                                                                                                                                                                                           |
| --------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G05       | A chosen or typed date resolves consistently across supported editors. | Try each chip, a valid weekday, an explicit date, malformed text and a day at a Central year or clock boundary. Compare payloads across the editors and verify an existing snooze still returns at the approved time. |

### Files

- App. `js/business-date.js`, `js/business-date.d.ts`, `src/ui/date-input.ts`, `src/ui/js/pipeline.ts`, `src/ui/deal-room-forms.tsx`, `js/calendar.js`, `src/ui/js/workspace-business.ts`, `src/ui/js/leads-workspace-app.ts`, `src/ui/home/snooze-menu.tsx`, `test/business-date-check.test.ts`, `test/snooze-times.test.ts`, `test/deal-next-steps.browser.ts`.

### Depends on

Doc harness and Calendar/Today file handoffs. Dates supplies the control and parser. Records owns `scripts/ui-bundle.mjs` and directory/Leads adapters. Deals owns pipeline and deal-room adapters. [Q22](questions.md#q22-typed-dates).

### Non-goals

Changing contract dates by dragging or sending a date-time where a date is required.

## G09 · Open quick actions on directory rows

**Repo and lane.** App. Records.

### Drawn steps

Implement [G09 and DW-01, DW-02, DW-04](flows.md#history-and-shared-record-controls).

### Acceptance and proofs

| Criterion | Observable result                                          | Proof and expected evidence                                                                                                                                                                                           |
| --------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G09       | Each directory row exposes only its current quick actions. | Check right-click, keyboard, touch, Escape and click-away across Lead, Client and Vendor rows, with action eligibility, required confirmation and focus return. Keep the existing Deals and Home menu suites passing. |

### Files

- App. `src/ui/card-quick-menu.ts`, `src/ui/js/workspace-business.ts`, `src/ui/js/leads-workspace-app.ts`, `test/card-quick-menu.browser.ts`.

### Depends on

Leads county file handoff. G18 for new Open beside and Open as page integration where those actions depend on the shared route. [Q14](questions.md#q14-directory-actions).

### Non-goals

Introducing a new business action just to fill a menu.

## G10 · Scan and preview deal files

**Repo and lane.** App and Engine. Documents owns the viewer. Deals owns the deal-page mount. Foreman owns the engine read. Records owns the app proxy and bundle wiring.

### Drawn steps

Implement [G10 and DW-01, DW-03](flows.md#documents).

Deals replaces the engine-rendered filed list and its text dialog with the G10 list and viewer in `#workspace-documents`. Mount when Documents opens on a deal served from `next`, even when saves are off. Give the viewer the exact deal ID and authorized files from the signed-in deal detail. Use the signed-in byte and extraction reads for the selected file. Keep the upload form under `next_deal_saves` and refresh the viewer from the deal detail after a filing. Dispose of the viewer when the deal closes or changes. The legacy detail path keeps its existing `mountDealDocuments` call with `state.client`. [Engine list](https://github.com/DoctorCRE/doctorcre-app/blob/14bc49d294c82bd447199307096ad20e50b4fbd5/js/pipeline.js#L2092) · [Engine text dialog](https://github.com/DoctorCRE/doctorcre-app/blob/14bc49d294c82bd447199307096ad20e50b4fbd5/js/pipeline.js#L1740-L1806) · [Tab load](https://github.com/DoctorCRE/doctorcre-app/blob/14bc49d294c82bd447199307096ad20e50b4fbd5/js/pipeline.js#L1618) · [Document mounts and lifecycle](https://github.com/DoctorCRE/doctorcre-app/blob/14bc49d294c82bd447199307096ad20e50b4fbd5/js/pipeline.js#L2509-L2545)

### Acceptance and proofs

| Criterion | Observable result                                             | Proof and expected evidence                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G10       | Files are scannable and open their authorized, exact version. | Seed versions, multiple pages of results, disallowed bytes, and two kinds. Verify kind count scope, name search, two views, exact inline preview and source access, upload progress, and session expiry. Read the newest produced extraction with its ID, then fetch an earlier extraction by exact ID. Test current access, no produced text, a wrong-document extraction and the existing pages-only response. Keep current duplicate tests. |

On the paired app and engine heads, seed a next-schema deal with more authorized files than the first page can show. Sign in, open the deal through Deals, and open **Documents**. Verify that G10 renders and that the kind counts include later-page files. Open a later-page document, select a clause in the mounted viewer, and verify the selection carries the expected document ID, content hash, extraction ID, page, UTF-16 range, and exact quote for T3-15. Repeat with saves off and check that the viewer still opens while upload is unavailable.

### Files

- App, Documents. `src/ui/deal-documents.tsx`, `src/ui/deal-document-upload.tsx`, `css/deal-documents.css`, `test/deal-documents-browser.browser.ts`, `test/deal-documents-loaded-search-browser.test.mjs`.
- App, Deals. `src/ui/js/pipeline.ts` mounts the G10 viewer on the next-schema deal page and owns the signed-in walk with the coordinator.
- Engine, Foreman. `engine/attachments.ts`, `engine/attachments.test.ts`, `engine/deals/next-detail.ts`, `engine/deals/next-detail-files-and-mail.test.ts`, `engine/deals/routes.ts`, `engine/deals/document-text.test.ts`, `docs/new-database.md` for the extraction contract. Byte changes depend on the approved preview formats.
- App, Records. `src/worker.ts` and `test/worker-check.test.ts` for the extraction read through the proxy.

### Depends on

Shared Documents design and the T3-05 file handoff. Deals takes the Documents viewer and Records wiring heads and pins the Foreman extraction read before the walk. [Q16](questions.md#q16-documents).

### Non-goals

Automatic file conversion or making direct R2 objects public.

## G15 · Send an optional morning summary

**Repo and lane.** Engine and App. Foreman and Dates.

### Drawn steps

Implement [G15 and DW-05, DW-08](flows.md#workflow-dates-and-notifications).

### Acceptance and proofs

| Criterion | Observable result                                                 | Proof and expected evidence                                                                                                                                                                     |
| --------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G15       | Each opted-in partner gets one scheduled summary that opens Home. | Seed independent partner schedules. Test default off, one send at the selected Central time, repeated scheduling, quiet hours, expired run, and the exact Home destination and same-day counts. |

### Files

- App. `settings.html`, `src/ui/date-reminder-settings.tsx`, `test/date-reminder-settings.browser.ts`.
- Engine, Foreman. `engine/updates.ts`, `engine/preferences.ts`, `engine/morning-digest.ts`, `engine/morning-digest.test.ts`, `engine/worker.ts`, `wrangler.jsonc` if the approved scheduler requires it, `schema/next.sql`, `schema/add-morning-digest.sql`, `docs/new-database.md`.

### Depends on

Approved sender and G02 warning read. Early release without warnings requires Q24 approval. Records owns any settings proxy and bundle registration. [Q24](questions.md#q24-morning-digest).

### Non-goals

Sending a Doc job or a second notification on every refresh.

## G18 · Expand the side panel to a page and return

**Repo and lane.** App. Records and Deals.

### Drawn steps

Implement [G18 and DW-01, DW-02, DW-04](flows.md#history-and-shared-record-controls).

### Acceptance and proofs

| Criterion | Observable result                                                      | Proof and expected evidence                                                                                                                                                                                       |
| --------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G18       | The full page round trip preserves record identity and return context. | Open one record beside a filtered list, expand and return. Verify exact record, list state, focus and history on desktop and phone. Exercise dirty input, unavailable records and the applicable top-line action. |

### Files

- App, Records. `src/ui/record-panel.ts`, `js/app-shell.js`, `src/ui/js/workspace-business.ts`, `src/ui/js/leads-workspace-app.ts`, `scripts/ui-bundle.mjs`, `test/page-panels-line-up.browser.ts`.
- App, Deals. `src/ui/js/pipeline.ts` and `test/deal-overview.browser.ts` take the shared panel head and mount Deals.

### Depends on

Approved page-aware panel design and app shell reservation. [Q09](questions.md#q09-panel-and-shortcut).

### Non-goals

A new status save door or replacing Today outside the approved panel scope.
