# Build slices

These are the issue specifications for the approved ideas. Each slice names the repository or owner and a proof. File paths are expected write sets for lane planning. Files the base lacks are proposed names. The coordinator finalizes paths, slice issue numbers, and migration ownership when the drawing is approved. A storage change requires its own reviewed production approval.

Every engine slice also updates the affected contract in `docs/new-database.md`, any changed screen specs, and `schema/next.sql` plus its generated database diagrams and types when its approved migration changes the schema. These common files belong to Engine Foreman. Run each engine or app proof through that repository's `npm run check` and use the screen checks in the [drawing index](README.md).

[Lanes](lanes.md) · [Open choices](questions.md) · [Base evidence](reconcile.md)

## Slice D-D1 · Start a skill for an exact record

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) D-D1.1–D-D1.2.

### Acceptance and proofs

| Criterion | Observable result                                                                    | Proof and expected evidence                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-D1      | The same skill and exact record return the expected private session and four states. | Launch twice for one deal and once for a same-name lead. Reopen each state and check the exact links. Try a mismatched kind and a foreign session. |

### Files

- Engine `src/doc.ts`, `src/doc-queue.ts`, `src/doc-reads.ts`, `src/doc-link-routes.ts`, `src/doc-tools.ts`, `src/deals/next-detail.ts`, `src/leads/board.ts`, `src/leads/detail.ts`, `src/doc.test.ts`, `schema/add-doc-skill-sessions.sql`.
- App `js/pipeline.js`, `src/ui/doc-chat.tsx`, `test/doc-chat.browser.ts`, `test/deal-overview.browser.ts`.

### depends_on

- Doc harness, Leads county (engine #1605), app #1791 handoff where it touches the same files, Q01 and Q07 session and runner contract.

### Non-goals

- Skill content, email transport, and vendor-specific launch.

## Slice D-D3 · Send the exact approved new draft

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) D-D3.1–D-D3.2.

### Acceptance and proofs

| Criterion | Observable result                                                                                            | Proof and expected evidence                                                                                                                                                                                                                             |
| --------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-D3      | Only signed-in approval can send the edited payload, and each confirmed copy files to the exact record once. | Use a fake mailbox with two recipients. Capture values before and after approval. Reproduce a lost response, a known-unsent copy and an uncertain copy. Check that Retry never resends sent or uncertain copies. Exercise the separate Home reply flow. |

### Files

- Engine `src/doc-confirmation.ts`, `src/doc.ts`, `src/reply-drafts.ts`, `src/doc.test.ts`, `src/reply-drafts.test.ts`, `schema/add-doc-new-email.sql`.
- App `src/ui/doc-chat.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- Doc harness F4, D-D1, Q02 and Q03 delivery contract.

### Non-goals

- Changes to Home's reply route, scheduled sends or any unapproved external transport work.

## Slice D-D5 · Notify when a skill finishes or asks

**Repository and owner** Engine (Foreman).

### Drawn steps

- [Flows](flows.md) D-D5.1.

### Acceptance and proofs

| Criterion | Observable result                                                                                               | Proof and expected evidence                                                                                                                 |
| --------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| D-D5      | Each committed question and result gives one owner Update and one eligible push. Reload opens the exact target. | Commit and replay one question and one result. Check both partners. Exercise quiet hours and disabled push with existing delivery fixtures. |

### Files

- Engine `src/doc-queue.ts`, `src/updates.ts`, `src/updates.test.ts`, `src/home-inbox-reviews-updates.ts`.

### depends_on

- Doc harness, D-D1, Q04 publisher and foreground behavior.

### Non-goals

- Standing job notification semantics and new push infrastructure.

## Slice D-D6 · File a document from a skill chat

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) D-D6.1.

### Acceptance and proofs

| Criterion | Observable result                                                                                                  | Proof and expected evidence                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| D-D6      | A drop files once under the exact record, shows the exact document chip and gives Doc its ordered extracted pages. | Drop a synthetic PDF into each eligible skill record type. Try a replay, foreign document ID and unsupported input. |

### Files

- Engine `src/attachments.ts`, `src/attachments.test.ts`, `src/deals/routes.ts`, `src/leads/routes.ts`, `src/doc-tools.ts`, `src/doc-mcp.test.ts`.
- App `src/ui/doc-chat.tsx`, `src/ui/deal-document-upload.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- D-D1, Q05 lead and extraction contract, coordinated file ownership with Doc-file.

### Non-goals

- General private PDF and photo attachment handling.

## Slice D-D7 · Open Reach out from a lead

**Repository and owner** App.

### Drawn steps

- [Flows](flows.md) D-D7.1.

### Acceptance and proofs

| Criterion | Observable result                                                                                           | Proof and expected evidence                                                                                                       |
| --------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| D-D7      | Reach out opens the exact lead's skill and edited email follows D-D3. The old strip and Home link are gone. | Open two same-name leads on desktop and phone. Approve one edited draft, check its target and verify the old controls are absent. |

### Files

- App `js/leads-workspace-app.js`, `js/workspace-command-center.js`, `src/ui/contact-reasons.tsx`, `src/ui/doc-chat.tsx`, `test/leads-workspace.test.mjs`, `test/home-drop-reasons.test.ts`, `test/doc-chat.browser.ts`.

### depends_on

- Leads county, D-D1, D-D3, and D-D8.4 for the live skill run.

### Non-goals

- Retiring any shared engine reporting contract used by other callers.

## Slice D-D8 · Give Doc four record skills

**Repository and owner** Doc link and partner-owned skills.

### Drawn steps

- [Flows](flows.md) D-D8.1–D-D8.4.

### Acceptance and proofs

| Criterion | Observable result                                                                       | Proof and expected evidence                                                                                                                                                                             |
| --------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-D8      | Each skill uses known facts first and returns its approved result for the exact record. | Run four synthetic inputs. Check the website property question and deal link, requirement facts and missing-recipient question, filed LOI sheet with source versions, and editable lead outreach draft. |

### Files

- Partner-owned skills. Exact installed skill and test paths are an output of the Q07 inventory. Mac lane owns these paths once pinned.

### depends_on

- D-D1 claim contract, D-D6 for filed inputs, D-D3 for email completion, and Q07 inventory and permissions.

### Non-goals

- New general tool grants or a website publication authorization inferred from skill launch.

## Slice V-outreach · Draft email from a vendor card

**Repository and owner** Engine (Foreman), App, partner-owned skill.

### Drawn steps

- [Flows](flows.md) V-outreach.1–V-outreach.2.

### Acceptance and proofs

| Criterion  | Observable result                                                                                      | Proof and expected evidence                                                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V-outreach | The vendor card shows the right action or contact state. Only permitted mail appears in Conversations. | Use four vendor fixtures for eligible, several contacts, missing address and Do not contact. Change a restriction after drafting and verify dispatch refuses. Approve and file a permitted draft. |

### Files

- Engine `src/doc.ts`, `src/doc-tools.ts`, `src/vendors/read.ts`, `src/vendors/read.test.ts`, `src/doc.test.ts`.
- App `js/workspace-business.js`, `src/ui/vendor-relationship.ts`, `src/ui/doc-chat.tsx`, `test/vendor-relationship.test.ts`, `test/doc-chat.browser.ts`.
- Partner-owned skills. Exact installed skill and test paths are an output of the Q07 inventory. Mac lane owns these paths once pinned.

### depends_on

- D-D1, D-D3, Q07 and Q08 skill and contact contract.

### Non-goals

- Bulk vendor mail or a different relationship redesign.

## Slice Doc-stop · Stop a running Doc question

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) Doc-stop.1.

### Acceptance and proofs

| Criterion | Observable result                                                                         | Proof and expected evidence                                                                                                                      |
| --------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Doc-stop  | Stop settles queued and working turns. Late results cannot publish an answer or proposal. | Stop both kinds, replay cancel, expire a requested lease and post a stale Mac result. Check Stopped after reload and 409 after a completed turn. |

### Files

- Engine `src/doc.ts`, `src/doc-queue.ts`, `src/doc-link-routes.ts`, `src/doc-backup.ts`, `scripts/doc-link.ts`, `scripts/doc-link-backends.ts`, `src/doc.test.ts`, `src/doc-link.test.ts`, `src/doc-link-mac.test.ts`, `schema/add-doc-stop.sql`.
- App `src/ui/doc-chat.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- Doc harness, Q09 interruption and in-flight effects.

### Non-goals

- Streaming final answers or an extra pending ordinary turn.

## Slice Doc-file · Attach a PDF or photo to a question

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) Doc-file.1.

### Acceptance and proofs

| Criterion | Observable result                                                                               | Proof and expected evidence                                                                                                                       |
| --------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Doc-file  | Only the authorized question can read its PDF or photo. The chip can be removed before sending. | Add and remove both types. Send with the remaining chip. Exercise foreign access, invalid inputs, expiration and absence from business Documents. |

### Files

- Engine `src/doc.ts`, `src/doc-tools.ts`, `src/doc.test.ts`, `src/doc-mcp.test.ts`, `schema/add-doc-attachments.sql`.
- App `src/ui/doc-chat.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- Doc harness, Q06 attachment contract, coordinated file ownership with D-D6.

### Non-goals

- Filing to a business record or making the attachment available in shared and secondary claims without approval.

## Slice T3-08 · Run standing jobs and deliver to the chosen chat

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) T3-08.1–T3-08.2.

### Acceptance and proofs

| Criterion | Observable result                                                                              | Proof and expected evidence                                                                                                                                                      |
| --------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-08     | The schedule catches up under the approved rule and each run delivers once to its chosen chat. | Use a controlled clock and fake runner. Cover recurrence, one-time jobs, repeated ticks, Mac recovery, Pause, Edit and Run now. Check the last-run read and Home line dismissal. |

### Files

- Engine `src/doc.ts`, `src/doc-queue.ts`, `src/worker-entry.ts`, `src/doc-standing-jobs.ts`, `src/doc-standing-jobs.test.ts`, `schema/add-doc-standing-jobs.sql`.
- App `settings.html`, `src/ui/doc-chat.tsx`, `src/ui/home/inbox.tsx`, `test/doc-chat.browser.ts`, `test/home-sections-browser.test.mjs`.

### depends_on

- Doc harness, Q10 timed-job contract.

### Non-goals

- Event-triggered jobs, scheduled sending or broad backup eligibility.

## Slice T3-10 · Edit and approve several proposed saves

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) T3-10.1–T3-10.2.

### Acceptance and proofs

| Criterion | Observable result                                                                             | Proof and expected evidence                                                                                                                                           |
| --------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-10     | Each selected and edited line gets its own outcome and receipt. Skipped lines stay untouched. | Untick one line, edit another, approve and force a dependent failure. Replay and check committed values once. Exercise Undo after success and after a competing edit. |

### Files

- Engine `src/doc.ts`, `src/doc-confirmation.ts`, `src/doc-record-save.ts`, `src/doc.test.ts`, `src/proposals.test.ts`, `schema/add-doc-save-plans.sql`.
- App `src/ui/doc-chat.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- Doc harness F4, Q11 actions, partial saves and Undo.

### Non-goals

- Email dispatch via plan approval or Undo for a door without a supported reversal.

## Slice T3-11 · Run several lead jobs from one chat

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) T3-11.1.

### Acceptance and proofs

| Criterion | Observable result                                                                                | Proof and expected evidence                                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| T3-11     | Each lead gets its own queued position, state and exact result link within the agreed Mac limit. | Run five exact lead jobs on a fake Mac. Check owner isolation, ordinary chat availability, child replay and Cmd+Enter opening an empty composer. |

### Files

- Engine `src/doc.ts`, `src/doc-queue.ts`, `src/doc-link-routes.ts`, `scripts/doc-link.ts`, `src/doc-link.test.ts`, `src/doc.test.ts`, `schema/add-doc-child-jobs.sql`.
- App `src/ui/doc-chat.tsx`, `js/leads-workspace-app.js`, `test/doc-chat.browser.ts`, `test/leads-workspace.test.mjs`.

### depends_on

- Doc harness, Leads county, D-D1 and D-D8 lead result contract, Q12 queue ownership and limits.

### Non-goals

- Removing the one-pending rule for ordinary questions or widening business-write permissions.

## Slice T3-17 · Compare two picked records

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) T3-17.1.

### Acceptance and proofs

| Criterion | Observable result                                                                                      | Proof and expected evidence                                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-17     | A turn carries two exact picks and cites both authorized records. Stored single-pick turns still open. | Pick same-name records in an existing chat. Check the ask, claim and links. Exercise duplicate and inaccessible picks and reload an old turn. |

### Files

- Engine `src/doc.ts`, `src/doc-reads.ts`, `src/doc-tools.ts`, `src/doc-prompt.ts`, `src/doc.test.ts`, `src/doc-mcp.test.ts`.
- App `src/ui/doc-chat.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- Doc harness, Q13 kinds and turn context.

### Non-goals

- Replacing the model's answer table without the existing phone readability test.

## Slice T3-19 · Show per-action assistant choices

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) T3-19.1.

### Acceptance and proofs

| Criterion | Observable result                                                                 | Proof and expected evidence                                                                                                                           |
| --------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-19     | Settings shows effective per-action choices and owner locks. Sending always asks. | Use two partners. Check defaults, override, lock, denied change and job read-back. Approve a native action grant and verify it cannot dispatch email. |

### Files

- Engine `src/doc-preferences.ts`, `src/doc-preferences.test.ts`, `src/doc-confirmation.ts`, `src/worker.ts`, `schema/add-doc-action-preferences.sql`.
- App `settings.html`, `src/ui/doc-preference-settings.tsx`, `src/ui/doc-chat.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- Doc harness, Q14 action list, defaults and locks.

### Non-goals

- A global autonomy switch or new permissions for mail sending.

## Slice T3-25 · Share a read-only copy of a chat

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) T3-25.1.

### Acceptance and proofs

| Criterion | Observable result                                                                 | Proof and expected evidence                                                                                                                                        |
| --------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T3-25     | The recipient gets only the approved read-only view and can start their own chat. | Share a fixture with a common deal and private mail. Check projected free text and unavailable actions. Continue and verify the origin and receipts are unchanged. |

### Files

- Engine `src/doc.ts`, `src/doc-reads.ts`, `src/doc.test.ts`, `schema/add-doc-shared-chats.sql`.
- App `src/ui/doc-chat.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- Doc harness, Q15 access and continuation rules, Q06 for any copied attachment.

### Non-goals

- Transfer of chat ownership, confirmation authority or standing grants.

## Slice T3-29 · Walk through a deal before a call

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) T3-29.1.

### Acceptance and proofs

| Criterion | Observable result                                                                   | Proof and expected evidence                                                                                                                      |
| --------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| T3-29     | The panel shows the four sourced stops and opens Ask about this with exact context. | Start on a deal with a last offer and overdue work. Add activity and verify Rewrite. Open another deal and check the previous context stays out. |

### Files

- Engine `src/doc.ts`, `src/doc-tools.ts`, `src/doc.test.ts`, `src/deals/next-detail.ts`.
- App `src/ui/deal-overview-side.ts`, `test/deal-overview-side.test.ts`, `test/deal-overview.browser.ts`.

### depends_on

- Page-aware panel, Doc harness, Q16 saved tour and freshness.

### Non-goals

- Building the page-aware panel, or changing any deal facts from the tour.

## Slice T3-30a · Recall a question or edit from here

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) T3-30a.1–T3-30a.2.

### Acceptance and proofs

| Criterion | Observable result                                                                                   | Proof and expected evidence                                                                                                                                 |
| --------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-30a    | Recall fills the empty composer without sending. Historical edit follows the approved history rule. | Press Up arrow in empty and filled composers. Edit an earlier turn with later activity and a confirmed save, then verify history, receipt and record state. |

### Files

- Engine `src/doc.ts`, `src/doc.test.ts`.
- App `src/ui/doc-chat.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- Doc harness, Q17 for historical edits, recall can proceed independently once its local behavior is settled.

### Non-goals

- Undo of business changes or retroactive replacement of completed answers.

## Slice T3-30b · Show a second model's answer

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) T3-30b.1.

### Acceptance and proofs

| Criterion | Observable result                                                                               | Proof and expected evidence                                                                                      |
| --------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| T3-30b    | Both answers show independently attributed sources. A failed second result preserves the first. | Use two fake choices with the same question and approved context. Inspect separate claims, then fail the second. |

### Files

- Engine `src/doc.ts`, `src/doc-queue.ts`, `src/doc-models.ts`, `src/doc.test.ts`, `src/doc-link-mac.test.ts`.
- App `src/ui/doc-chat.tsx`, `src/ui/doc-model-picker.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- Existing model picker, Doc harness, Q18 model eligibility, context and retention.

### Non-goals

- Paid provider enablement, consensus merging or changing the chosen default model.

## Builder report

For every slice, return the branch and head, step IDs implemented, changed paths and proof results. Cite any blocked requirement and the portion checked. The coordinator attaches the proof to that slice's issue.
