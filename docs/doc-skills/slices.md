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

- Engine `engine/doc.ts`, `engine/doc-queue.ts`, `engine/doc-reads.ts`, `engine/doc-link-routes.ts`, `engine/doc-tools.ts`, `engine/deals/next-detail.ts`, `engine/leads/board.ts`, `engine/leads/detail.ts`, `engine/doc.test.ts`, `schema/add-doc-skill-sessions.sql`.
- App `src/ui/js/pipeline.ts`, `src/ui/doc-chat.tsx`, `test/doc-chat.browser.ts`, `test/deal-overview.browser.ts`.

### depends_on

- Doc harness, Leads county (engine #1605), landed app #1796, and Q01 for visibility and deliberate reruns.

### Non-goals

- Skill content, email transport, and vendor-specific launch.

## Slice D-D3 · Send the exact approved new draft

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) D-D3.1–D-D3.2.

### Acceptance and proofs

| Criterion | Observable result                                                                                            | Proof and expected evidence                                                                                                                                                                                                                                                                                                                                                                |
| --------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D-D3      | Only signed-in approval can send the edited payload, and each confirmed copy files to the exact record once. | Use one Doc sender card with three recipient copies: one confirmed sent, one Pending and one proven not sent. Check each copy shows its own green check, orange clock or red x. Retry resends only the proven-unsent copy; the confirmed and Pending copies stay untouched. Capture values before and after approval, reproduce a lost response and exercise the separate Home reply flow. |

### Delivery boundary

Engine Foreman owns the signed-in approval, an intent for the exact new message and its authorized mailbox delivery handoff. Verify the existing CARR sender's support for a new message, stable per-recipient identity and Sent-folder evidence before choosing the adapter. Record the adapter owner, repository and agreed interface before dispatch. Existing Home reply and filing-review contracts remain in their own approved path. Exercise them against app #1796.

### Files

- Engine `engine/doc-confirmation.ts`, `engine/doc.ts`, `engine/reply-drafts.ts`, `engine/doc.test.ts`, `engine/reply-drafts.test.ts`, `schema/add-doc-new-email.sql`.
- App `src/ui/doc-chat.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- Doc harness F4, D-D1, verified transport handoff and [Home mail Q19](../home-mail/questions.md#q19-doc-sends-with-separate-recipient-copies) for per-copy display. Q03 remains open for shared-record visibility.

### Non-goals

- Changes to Home's reply route, scheduled sends or any unapproved external transport work.

## Slice D-D5 · Notify when a skill finishes or asks

**Repository and owner** Engine (Foreman).

### Drawn steps

- [Flows](flows.md) D-D5.1.

### Acceptance and proofs

| Criterion | Observable result                                                                                                                    | Proof and expected evidence                                                                                                                                                                                                                          |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-D5      | Each committed skill question or completed skill result gives one owner Update and one eligible push. Reload opens the exact target. | Commit and replay one skill question and one completed skill result. Check both partners. Complete an ordinary chat answer and assert zero Updates and push requests for it. Exercise quiet hours and disabled push with existing delivery fixtures. |

### Delivery boundary

The Engine admits one owner Update and one push event in the same transaction as Doc settles the question or result. The delivery runner checks opt-in and quiet hours, including when the chat is open, and passes eligible events to an injected sink. [Doc skill updates](../new-database.md#doc-skill-updates)

The runner leaves events pending until the CARR push admission service is bound as `DOC_SKILL_PUSH`.

### Files

- Engine `engine/doc-queue.ts`, `engine/doc-child-jobs.ts`, `engine/doc-skill-push.ts`, `engine/updates.ts`, and `engine/home-inbox-reviews-updates.ts`.

### depends_on

- Doc harness, D-D1, and Q04 foreground behavior.

An answered proposal waits for its outcome. The matching Update and eligible push are admitted in the transaction that files the workbook, verifies and registers the published website, or reconciles all recipient copies against Sent. A completed answer with no pending proposal can admit its result when the answer is saved.

### Non-goals

- Standing job notification semantics and push provider network calls.

## Slice D-D6 · File a document from a skill chat

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) D-D6.1.

### Acceptance and proofs

| Criterion | Observable result                                                                                                  | Proof and expected evidence                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| D-D6      | A drop files once under the exact record, shows the exact document chip and gives Doc its ordered extracted pages. | Drop a synthetic PDF into each eligible skill record type. Try a replay, foreign document ID and unsupported input. |

### Record doors

Use the existing signed-in deal file upload and filing sequence. The engine draws the same authorized sequence for leads: upload the bytes by hash, file their metadata to the exact lead, return its document ID and allow the current Doc claim to read the extracted text for that exact version. Include both record Documents reads in the proof. A chip can be removed while its filed copy remains available on the record.

### Files

- Engine `engine/attachments.ts`, `engine/attachments.test.ts`, `engine/deals/routes.ts`, `engine/leads/routes.ts`, `engine/doc-tools.ts`, `engine/doc-mcp.test.ts`.
- App `src/ui/doc-chat.tsx`, `src/ui/deal-document-upload.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- D-D1 and coordinated file ownership with Doc-file. Q05 decides whether deal drops ship first or both drop paths ship together, along with scan scope and deletion. Engine Foreman owns the lead filing path under either release order.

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

- App `src/ui/js/leads-workspace-app.ts`, `js/workspace-command-center.js`, `src/ui/contact-reasons.tsx`, `src/ui/doc-chat.tsx`, `test/leads-workspace.browser.ts`, `test/home-drop-reasons.test.ts`, `test/doc-chat.browser.ts`.

### depends_on

- Leads county, D-D1, D-D3, and D-D8.4 for the live skill run.

### Non-goals

- Retiring any shared engine reporting contract used by other callers.

## Slice D-D8 · Give Doc four record skills

**Repository and owner** Engine (Foreman), partner-owned skills.

### Drawn steps

- [Flows](flows.md) D-D8.1–D-D8.4.

### Acceptance and proofs

| Criterion             | Observable result                                                                                                   | Proof and expected evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-D8 reads and drafts | Each skill reads the exact record first and asks only for what is missing.                                          | Run all four skills with synthetic records and inspect the claim inputs. Check website property questions, requirement recipient questions, exact filed LOI versions and the editable outreach draft.                                                                                                                                                                                                                                                                                                                                                                                  |
| D-D8 website          | The verified site link opens from the exact deal. In preview-only mode, the result opens in the private skill chat. | Fake the authorized publisher. Read the deal before publication, after a failed publish, and after an invalid receipt. Assert that registration has yet to run and the new link is absent. Fail an update and check that the prior site still opens. Deny approval or change the target or bytes and check zero writes. Confirm, verify, register and open the exact site. Lose the publisher and registration responses in separate runs. Replay and check one deployment and one registration in each run. Exercise preview-only mode and check zero publish and registration calls. |
| D-D8 sheet and email  | The filed sheet resolves on the exact deal. Email goes through D-D3.                                                | Confirm, replay and read back the exact `document_id`. Deny or change the target or bytes and check zero writes. Force a failed filing and check that the skill stays short of done.                                                                                                                                                                                                                                                                                                                                                                                                   |
| D-D8 native writes    | Long and non-text native writes get an exact preview and scoped approval.                                           | Use a long fixture and a sheet or site asset. Check the preview and refusal for changed bytes, changed target or an expired claim.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

### Engine tools, result saves and publication

The Mac skill owner inventories the available installs and maintains skill content. Engine Foreman owns the typed skill tool surface and result verification. Inventory each skill's inputs, source reads, output bytes and format, and actual runner capabilities before adding a tool. Reuse authorized engine reads from D-D1 and D-D6 and send through D-D3 for both email skills.

- **Website.** The skill prepares a private preview and proposes the exact deal, site and asset bytes for approval. If Joe chooses preview only in Q07, return that preview in the skill chat as the result, with zero publisher or registration calls. An existing site keeps serving its last published version.
  1. If Q07 approves publication, Engine Foreman traces the installed caller, publisher and allowed target with the skill owner before wiring the handoff. The share Worker serves assets and checks access through [ClientWebsiteAccess](../new-database.md#open-a-client-website). The [current deployment](../system.md#the-switch-plan) uses a private share Worker version and asset deployment. CARR's `set-client-publication` edits an item in a deal projection. Use the actual asset publisher for this handoff.
  2. On signed-in confirmation, verify the exact deal and allowed site target. Ask the authorized publisher to deploy the approved assets with the confirmation key. For an update, the publisher verifies the candidate before switching the existing slug. A failed candidate leaves the prior version serving. The publisher returns a success receipt with the confirmation key, deal ID, site slug, canonical URL, deployed version ID and asset digest. A replay with the same key returns the original receipt for the same deployment. Foreman checks that the receipt matches the approval and uses the publisher's authorized read to verify the version served at the intended slug before any new registration. Save the verified receipt with the confirmation so registration can resume on retry.
  3. Only after verification, invoke the existing registration operation in `engine/deals/client-website.ts` under the signed-in partner’s authority. An update reuses its existing registration. Read back the exact deal and verify its portal URL against the receipt and its signed-in open path before reporting the published result. A failed or unverifiable first publish leaves a preview in the skill chat and no new deal link.

- **LOI sheet.** After the partner confirms the exact deal, file bytes and metadata, the engine uses the same authorization and storage as signed-in `PUT /api/engine/files/{sha256}` and `POST /api/engine/deals/{id}/documents`. Upload bytes first, then file `sha256`, name, kind, optional superseded document ID and the retry key. Return and link the exact `document_id` from that save and verify it in Documents.
- **Native writes.** The Mac applies [harness F6](../doc-harness/flows.md#f6-approve-an-action) before any native write. Preview the immediate content even for a long or non-text LOI sheet or website asset; a byte count and hash alone are insufficient. Bind the approved bytes to the resolved target, display the scope of any later grant, and recheck both before dispatch. Business filing and portal registration still go through signed-in confirmation.

### Files

- Engine `engine/doc-tools.ts`, `engine/doc-reads.ts`, `engine/doc-confirmation.ts`, `engine/deals/client-website.ts`, `engine/attachments.ts`, `scripts/doc-link.ts`, `engine/doc-mcp.test.ts`, `engine/doc.test.ts`, `engine/attachments.test.ts` and `engine/doc-link-mac.test.ts` for any new tool, confirmation adapter or F6 support these flows need.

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

| Criterion  | Observable result                                                                                                                         | Proof and expected evidence                                                                                                                                                                                                                                                                                                                           |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V-outreach | The authorized vendor read drives the same launch and skill status button, and approved mail appears in the exact vendor’s Conversations. | Check idle, working, needs input and dated done on that vendor read and card. Reload and reopen the same chat from each active state. Use eligible, multiple-contact, missing-address and Do not contact fixtures. Add a restriction after drafting and check dispatch refuses. Approve one permitted draft and verify its exact Conversations entry. |

### Files

- Engine `engine/doc.ts`, `engine/doc-tools.ts`, `engine/vendors/read.ts`, `engine/vendors/read.test.ts`, `engine/doc.test.ts`.
- App `src/ui/js/workspace-business.ts`, `src/ui/vendor-relationship.ts`, `src/ui/doc-chat.tsx`, `test/vendor-relationship.test.ts`, `test/doc-chat.browser.ts`.
- Partner-owned skills. Exact installed skill and test paths are an output of the Q07 inventory. Mac lane owns these paths once pinned.

### depends_on

- D-D1, D-D3, Q07 and Q08 skill and contact contract.

### Non-goals

- Bulk vendor mail or a different relationship redesign.

## Slice Doc-stop · Show Doc’s live answer and let the partner stop it

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) Doc-stop.1–Doc-stop.5. Includes the [one waiting question](../new-database.md#the-next-question) contract needed for cancellation.

### Acceptance and proofs

| Criterion         | Observable result                                                                                                                                                         | Proof and expected evidence                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Doc-stop.1 and .3 | Owner Stop settles queued immediately and working on acknowledgement or expiry. Replay returns the cancelled turn. A terminal cancelled row has no answer or claim state. | Test signed-in write proofs and foreign refusal, queued Stop and replay, HTTPS cancellation acknowledgement and requested expiry. Assert cleared claim fields and **Stopped** after reload. Exercise both race winners: committed answer first returns `409 turn_finished`; accepted cancel first rejects late answer or proposal. Test failed-turn conflict and expired or replaced claim results. |
| Doc-stop.2        | Live text replaces the working line and is replaced by the validated answer.                                                                                              | Drive a slow fake runner and check Bearer progress, engine-derived step, the 8,000-character cap, nullable progress on the authorized working read, and `404` for missing, foreign and expired claims. Submit partial markup and prove the app shows plain text with no links, sources, visuals or proposal until final validation.                                                                 |
| Doc-stop.4        | One waiting question can be edited or removed and a successor starts when the turn ahead ends.                                                                            | Queue one waiting question and reject another. Edit it, then Remove and verify immediate cancellation, replay and omission from the chat. In separate runs settle the turn ahead by answer, failure and cancellation and verify atomic promotion with fresh queue time.                                                                                                                             |
| Doc-stop.5        | Saved progress and cancel state invalidate only the owner’s tabs and claimable work wakes only the owner’s Mac.                                                           | Use two owner tabs, the other partner and both fake Mac sockets. Verify the owner tabs re-read the ordinary door after progress and settlement. Verify a promoted successor wakes only the owner’s Mac to claim over HTTPS. Check the running Mac stops on the progress reply and sends the cancellation result.                                                                                    |

### Files

- Engine `engine/doc.ts`, `engine/doc-queue.ts`, `engine/worker.ts`, `engine/doc-link-routes.ts`, `engine/doc-backup.ts`, `scripts/doc-link.ts`, `scripts/doc-link-backends.ts`, `engine/doc.test.ts`, `engine/doc-link.test.ts`, `engine/doc-link-mac.test.ts`, `schema/add-doc-stop.sql`. Foreman extends the U5 queue publisher and its tests on the landed U5 head.
- App `src/ui/doc-chat.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- Doc harness, then the [Foreman #1378 U5](https://github.com/DoctorCRE/doctorcre-engine/issues/1378) queue publisher before progress and cancel notices are added. The app uses the signed-in Doc read for both polling and the U16 tab invalidation. Retire the Ask Doc answer poll through U16 after the extended notices are available. Prove socket claim wakeup with the U6/U8 Mac path. Running cancellation uses HTTPS throughout. Q09 affects only any additional UI or backup interruption beyond this contract.

### Non-goals

- Token streaming on the final-answer door, a second waiting question, or discretionary backup-specific interruption.

## Slice Doc-file · Attach a PDF or photo to a question

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) Doc-file.1.

### Acceptance and proofs

| Criterion | Observable result                                                                               | Proof and expected evidence                                                                                                                       |
| --------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Doc-file  | Only the authorized question can read its PDF or photo. The chip can be removed before sending. | Add and remove both types. Send with the remaining chip. Exercise foreign access, invalid inputs, expiration and absence from business Documents. |

### Files

- Engine `engine/doc.ts`, `engine/doc-tools.ts`, `engine/doc.test.ts`, `engine/doc-mcp.test.ts`, `schema/add-doc-attachments.sql`.
- App `src/ui/doc-chat.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- Doc harness, Q06 retention, processors and exposure, plus the claim-scoped `read_attachment` storage and read design, coordinated file ownership with D-D6.

### Non-goals

- Filing to a business record or making the attachment available in shared and secondary claims without approval.

## Slice T3-08 · Run standing jobs and deliver to the chosen chat

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) T3-08.1–T3-08.2.

### Acceptance and proofs

| Criterion | Observable result                                                                              | Proof and expected evidence                                                                                                                                                                                                                |
| --------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T3-08     | The schedule catches up under the approved rule and each run delivers once to its chosen chat. | Use a controlled clock and fake runner. Cover recurrence, one-time jobs, repeated ticks, Mac recovery, Pause, Edit and Run now. Check both chat destination choices, the last-run read, claim preferences and Home line dismissal on open. |

### Files

- Engine `engine/doc.ts`, `engine/doc-queue.ts`, `engine/worker-entry.ts`, `engine/doc-standing-jobs.ts`, `engine/doc-standing-jobs.test.ts`, `schema/add-doc-standing-jobs.sql`.
- App `settings.html`, `src/ui/doc-chat.tsx`, `src/ui/home/inbox.tsx`, `test/doc-chat.browser.ts`, `test/home-sections-browser.browser.ts`.

### depends_on

- Doc harness, Q10 timed-job contract.

### Non-goals

- Event-triggered jobs, scheduled sending or broad backup eligibility.

## Slice T3-10 · Edit and approve several proposed saves

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) T3-10.1–T3-10.2.

### Acceptance and proofs

| Criterion | Observable result                                                                                  | Proof and expected evidence                                                                                                                                                                                                                                                                                                                                 |
| --------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-10     | One approval applies the edited selection in order. Each applied line has its own key and receipt. | Propose a new deal, client contact, three LOI dates and a requirement email draft. Edit a line, untick a line and approve once. Bind dependent saves to the exact created deal. Force a dependent failure, replay, and check changed values once. Verify supported Undo, including after a competing edit. The draft still needs separate approval to send. |

### Files

- Engine `engine/doc.ts`, `engine/doc-confirmation.ts`, `engine/doc-record-save.ts`, `engine/doc.test.ts`, `engine/proposals.test.ts`, `schema/add-doc-save-plans.sql`.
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

| Criterion | Observable result                                                                                                                  | Proof and expected evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-11     | Parallel child jobs show queue position and queued, working, ready and needs-answer states. Ready results save to their own leads. | Run five synthetic lead jobs on a fake Mac, including two same-name leads. Exercise all four states. Hold one child at a question while another is ready. Verify the question opens for an answer and the ready child opens its result beside the parent chat. After completion, read back each result and link from its exact lead and check another lead has none. Replay a child and check one result per child. Check second-partner isolation, ordinary chat availability, visible claim preferences and Cmd+Enter opening an empty composer. |

### Files

- Engine `engine/doc.ts`, `engine/doc-queue.ts`, `engine/doc-link-routes.ts`, `engine/leads/detail.ts`, `scripts/doc-link.ts`, `engine/doc-link.test.ts`, `engine/doc.test.ts`, `schema/add-doc-child-jobs.sql`.
- App `src/ui/doc-chat.tsx`, `src/ui/js/leads-workspace-app.ts`, `test/doc-chat.browser.ts`, `test/leads-workspace.browser.ts`.

### depends_on

- Doc harness, Leads county, D-D1 and D-D8 exact lead context and authorized reads, and Q12 capacity, fairness and retry or cancel behavior.

### Non-goals

- Changing the active and waiting limits for ordinary questions or widening business-write permissions.

## Slice T3-17 · Compare two picked records

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) T3-17.1.

### Acceptance and proofs

| Criterion         | Observable result                                                                                               | Proof and expected evidence                                                                                                                                                                                                                                                                                                                                                  |
| ----------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-17 exact picks | A turn carries two distinct exact picks and cites both authorized records. Stored single-pick turns still open. | Pick two same-name records with distinct IDs in an existing chat. Check the ask, claim and exact links. Submit the same ID twice and verify the engine rejects the comparison before queueing a turn. Exercise lost access according to Q13 and reload a legacy single-pick turn.                                                                                            |
| T3-17 layouts     | Both saved layouts work and an explicit one-time request overrides the saved format.                            | Use both partners and the same two accessible deals under each team setting. Check the claim includes all visible team and personal preferences and excludes the other partner’s private row. Render both formats at phone width. Ask in different words and test a one-turn override; check the next turn uses the saved setting and irrelevant draft length has no effect. |

### Files

- Engine `engine/doc.ts`, `engine/doc-reads.ts`, `engine/doc-tools.ts`, `engine/doc-prompt.ts`, `engine/doc.test.ts`, `engine/doc-mcp.test.ts`.
- App `src/ui/doc-chat.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- Doc harness, Q13 kinds and turn context.

### Non-goals

- Bringing forward the typed table before the existing phone readability check shows it is needed.

## Slice T3-19 · Show per-action assistant choices

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) T3-19.1.

### Acceptance and proofs

| Criterion | Observable result                                                                 | Proof and expected evidence                                                                                                                                                                                                              |
| --------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-19     | Settings shows effective per-action choices and owner locks. Sending always asks. | Use two partners. Check filing and next-step defaults, override, lock for both partners, denied change and job read-back independently of model preference selection. Approve a native action grant and verify it cannot dispatch email. |

### Settings API

`GET /api/engine/doc/action-preferences` returns `{ preferences }` with each action's effective choice, lock and fixed status. `POST /api/engine/doc/action-preferences` accepts `{ action_kind, choice }` and returns `{ ok: true }`. The signed-in partner can choose `current_rules` or `always_ask` for `filing` and `next_step`. A locked action returns 409. A null choice restores the default.

Always ask sends a Doc filing judgment to Home for partner review. Both choices keep the existing confirmation for Doc next-step proposals. Sending always requires approval.

### Files

- Engine `engine/doc-preferences.ts`, `engine/doc-preferences.test.ts`, `engine/doc-confirmation.ts`, `engine/worker.ts`, `schema/add-doc-action-preferences.sql`.
- App `settings.html`, `src/ui/doc-preference-settings.tsx`, `src/ui/doc-chat.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- Doc harness, Q14 for any additional autonomy.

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

- Engine `engine/doc.ts`, `engine/doc-reads.ts`, `engine/doc.test.ts`, `schema/add-doc-shared-chats.sql`.
- App `src/ui/doc-chat.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- Doc harness, Q15 access and continuation rules, Q06 for any copied attachment.

### Non-goals

- Transfer of chat ownership, confirmation authority or standing grants.

## Slice T3-29 · Walk through a deal before a call

**Repository and owner** Engine (Foreman), App, partner-owned Catch me up skill.

### Drawn steps

- [Flows](flows.md) T3-29.1.

### Acceptance and proofs

| Criterion | Observable result                                                                   | Proof and expected evidence                                                                                                                                                                                                                           |
| --------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-29     | The panel shows the four sourced stops and opens Ask about this with exact context. | Run the skill on a deal with a last offer and overdue work. Reload the exact saved tour, open the exact context from each stop, add activity and verify Rewrite. Verify the tour had visible claim preferences and another deal never gets this tour. |

### Files

- Engine `engine/doc.ts`, `engine/doc-tools.ts`, `engine/doc-reads.ts`, `engine/doc-queue.ts`, `engine/doc.test.ts`, `engine/deals/next-detail.ts` for the exact-deal claim, evidence and tour save/read-back.
- App `src/ui/deal-overview-side.ts`, `test/deal-overview-side.test.ts`, `test/deal-overview.browser.ts`.
- Mac lane owns the Catch me up skill and its fixture test. Pin the installed paths during skill inventory.

### depends_on

- Page-aware panel, Doc harness, D-D8 skill tool boundary and Q16 visibility and freshness.

### Non-goals

- Building the page-aware panel, or changing any deal facts from the tour.

## Slice T3-30a · Recall a question or edit from here

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) T3-30a.1–T3-30a.2.

### Acceptance and proofs

| Criterion | Observable result                                                                                                 | Proof and expected evidence                                                                                                                                 |
| --------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-30a    | Recall fills the empty composer without sending. Historical edit returns the active chat to the earlier question. | Press Up arrow in empty and filled composers. Edit an earlier turn with later activity and a confirmed save, then verify history, receipt and record state. |

### Files

- Engine `engine/doc.ts`, `engine/doc.test.ts`.
- App `src/ui/doc-chat.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- Doc harness, Q17 for historical edits, text recall can proceed independently.

### Non-goals

- Undo of business changes or retroactive replacement of completed answers.

## Slice T3-30b · Show a second model's answer

**Repository and owner** Engine (Foreman), App.

### Drawn steps

- [Flows](flows.md) T3-30b.1.

### Acceptance and proofs

| Criterion | Observable result                                                                               | Proof and expected evidence                                                                                                                                                                                         |
| --------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3-30b    | Both answers show independently attributed sources. A failed second result preserves the first. | Use two fake choices with the same question and approved context. Inspect separate claims with all visible preferences scoped to the acting partner. Fail the second and check the first answer and sources remain. |

### Files

- Engine `engine/doc.ts`, `engine/doc-queue.ts`, `engine/doc-models.ts`, `engine/doc.test.ts`, `engine/doc-link-mac.test.ts`.
- App `src/ui/doc-chat.tsx`, `src/ui/doc-model-picker.tsx`, `test/doc-chat.browser.ts`.

### depends_on

- Existing model picker, Doc harness, Q18 model eligibility, context and retention.

### Non-goals

- Paid provider enablement, consensus merging or changing the chosen default model.

## Builder report

For every slice, return the branch and head, step IDs implemented, changed paths and proof results. Cite any blocked requirement and the portion checked. The coordinator attaches the proof to that slice's issue.
