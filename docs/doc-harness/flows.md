# Doc flows

The diagrams show the main path. Each failure goes to one exit box. Use the [outcome table](#outcomes-to-check) for the exact screen and stored result.

## F1 Ask

```mermaid
flowchart TD
  Ask["Check the ask and save a queued turn"] --> Claim["Claim the turn"]
  Claim --> Read["Read current facts and relevant knowledge"]
  Read --> Answer["Validate and save the answer"]
  Ask -. fails .-> Exit["Show the matched turn outcome<br/>Keep only the state listed below"]
  Claim -. fails .-> Exit
  Read -. fails .-> Exit
  Answer -. fails .-> Exit
```

Accept a signed-in question up to 4,000 characters with its request key and optional exact context. The first ask creates the chat and turn together. A draft review binds the exact pending draft, version, and mailbox email. Claim the oldest available turn before mail with one slot per partner. A fresh claim has its own lease and evidence. The runner has up to 45 seconds in a 60-second lease and gets up to 12 prior answered turns. All reads share four slots. The app reloads the saved state for the current partner.

## F2 Clarify

Resolve exact record IDs before using facts. Return accessible matches with exact IDs and links. For a tie, save a clarification and show those choices. Same-name deal chips show recorded phase and owner when available. Number indistinguishable matches and ask the partner to open the linked records before choosing. With no match or an unavailable record, ask for an accessible one. Mail needs an exact activity ID from the partner's mailbox. A clarification has no save card. A reply starts a new turn that rereads the selected record by ID before using its facts.

## F3 Answer or fail

Read current facts. Load one approved playbook only when an explicit request or trusted app launch identifies its workflow. A picked record supplies the subject. Use `read_playbook` and `read_guidance` for approved notes and data. Distinguish ties with accessible titles and exact IDs, empty results, unavailable reads, and result pages with exact accessible IDs and a cursor when more guidance is available. Recheck a selected playbook by ID under the same filters. Answer from the available evidence and say when knowledge is unavailable. A failed required record read fails the turn. A general or local answer can omit Doc sources when the claim returned no Doc records and there is no proposal. [Playbook read contract](playbooks.md#read-approved-playbooks-and-guidance) · [Q13](questions.md#q13-record-selection-and-playbooks)

Validate current-claim sources and proposal targets before saving the answer, provider and any proposal. Record the pinned approved playbook revision and any guidance revisions supplied as evidence in `doc_knowledge_revision` with the answer. A new turn reads the current approved revision. Show exact sources and provider attribution. Label computed plan dates as expected. Compare facts in prose to the returned evidence in staging.

## F4 Propose and confirm

```mermaid
flowchart TD
  Card["Show the editable reply proposal"] --> Confirm["Partner confirms the exact change"]
  Confirm --> Save["Check target and save with a receipt"]
  Save --> Review["For a reply, open exact review"]
  Review --> Send["Partner submits separately in review"]
  Card -. fails .-> Exit["Show the matched save outcome<br/>Keep edits or return the prior receipt"]
  Confirm -. fails .-> Exit
  Save -. fails .-> Exit
  Review -. fails .-> Exit
  Send -. fails .-> Exit
```

An answered turn can hold a proposal without a business save. The app sends the turn ID, a separate save key and any edits. The engine rechecks access and version, then commits the result, receipt and confirmation together. A note goes to Activity and the confirming partner owns a new step. A new reply starts at version 1. A revision changes only the subject or body. In reply review the partner checks recipients and uses **Send reply**. Submission freezes the approved values for delivery under [door 22](../new-database.md#22-reply-drafts-and-their-delivery).

### Why Doc acted on a reply draft

A completed reply proposal stores a plain-text reason and exact evidence references including the bound email. When a partner confirms, the original result and timestamp come from the existing confirmation receipt.

In F3, save a basis with the validated `reply_draft` proposal in `doc_turn.answer`. It contains one plain-text sentence, exact source references by kind and ID, and any knowledge or ontology revisions the proposal used. Require the proposal's target email in the source list. Check every source against the current claim's validated answer sources. Check knowledge references against `doc_knowledge_revision` pins and ontology references against the turn's validated [definition pins](tools.md#read-the-ontology) in the same commit. Reject invalid references under F3's completion rules. The engine supplies source labels and links. The reason describes the proposed reply, even when the partner edits it before saving.

In F4, display **Why Doc acted** as an expandable detail on the reply card and on its saved result when the partner reopens the chat. The detail shows these fields.

| Field            | What the partner sees                                                                                                                                                                                                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Action**       | Prepare a reply to the exact review email, linked by subject.                                                                                                                                                                                                                        |
| **Records used** | The source email and other action source chips. Show the title and version for each pinned definition, playbook, or guidance revision used. Open available sources through their authorized links.                                                                                   |
| **Doc's reason** | The saved sentence, such as “The broker asked for a tour time, and you supplied one.”                                                                                                                                                                                                |
| **Confirmed by** | “Awaiting your confirmation” before F4 succeeds. After it succeeds, show the confirming partner's name and the time on the save receipt.                                                                                                                                             |
| **Outcome**      | “Draft proposed”, “Draft saved”, or “Opened your saved draft. Doc's new wording was not saved.” A saved outcome links to the exact review from the receipt. A new draft shows its initial version, 1. A refused save shows the existing F4 message and keeps the proposal and edits. |

Use `doc_turn.confirmation_key` to read the `doc-confirmation` receipt in `save_receipt`. Resolve the confirmed actor from the turn owner, whose signed-in confirmation committed the save. Take the time from `save_receipt.created_at` and read `id`, `existing` and `href` from `save_receipt.answer -> 'result'`. Replay uses that receipt even if the draft later changes. F6 standing grants cover only Q1 actions. F4 confirmation supplies the actor and approval for this draft. Its outcome records preparation and saving. Reply review continues to show submission and delivery under door 22.

Before returning an ask, chat, or confirmation response, including replay, the engine projects the entire saved answer, proposal, explanation, and confirmation for the signed-in partner. Check current access to each exact mailbox activity under the existing [Doc mail read](tools.md#tools-in-the-first-workflows) and to every other source and pinned revision. Replaced or retired revisions remain available under current source and scope access. Use the [Home email identity rules](../new-database.md#one-entry-for-each-message) on authorized copies. Return one accessible citation per message. A revoked or suppressed duplicate copy contributes no source ID, label, subject, link, or quoted evidence to any field. Do not retarget a saved proposal or its receipt to a different copy. [Q16](questions.md#q16-historical-definition-access)

If access to the exact proposal target is lost or it is no longer the selected copy, return “Source unavailable” in place of the target and omit the proposal, its text, and its save action. If any evidence used by the answer or draft becomes unavailable, withhold the answer text, draft subject and body, and **Doc's reason**. Treat those free-text fields as a whole because they can repeat evidence outside the source chips. Show “Email evidence unavailable” and offer a fresh read of the authorized target when available. Preserve the proposal where its exact target and evidence still pass the checks. Check the returned draft separately and omit its ID and review link if the partner cannot open it. Keep the saved answer and receipt for private storage and replay checks.

Before handing history to a later Mac or backup claim, apply the same current access and duplicate checks server-side. Omit an affected turn from model history when its question or answer could repeat unavailable evidence. Keep the stored basis, explanation projection, and receipt out of model history. Older proposals still go through the same projection.

## F5 Mac waiting and provider fallback

Chat and mail each have a real CLI readiness probe with a plain reason when unavailable. Ask Doc uses the chat result. A sign-out or plan limit before the first model starts requeues the turn so the ready second choice can claim it. After model start, sign-out, a plan limit, or loss of the claim leaves a failed turn for the partner to retry. Show the provider and reset time when known. Existing drivers recheck sign-in after 30 seconds and a plan limit without a reset after five minutes. [Picker](setup.md#ask-doc-picker) · [Q11](questions.md#q11-provider-fallback-and-retry)

## F6 Approve an action

```mermaid
flowchart TD
  Check["Check proposed action under Q1"] --> Ask["Show approval card when a grant is needed"]
  Ask --> Grant["Partner approves and engine saves one scoped grant"]
  Grant --> Run["Dispatch the approved action while the claim is live"]
  Check -. fails .-> Exit["Show the matched approval outcome<br/>Leave dispatch blocked when required"]
  Ask -. fails .-> Exit
  Grant -. fails .-> Exit
  Run -. fails .-> Exit
```

For a file write, resolve the proposed target to the actual file before showing the card. Bind the pending action to that resolved file and the exact bytes. Show a preview of the immediate write and the scope of later writes on the card, including for long or non-text files. A byte count and hash alone are not an approval option. File writes stay off until their slice is built with this rule. A standing grant covers the exact resolved target and permitted kind of write, including later writes with different bytes. At dispatch, resolve the target again and check it still identifies the approved file, the write is within the grant, and the pending action retains its approved bytes. Refuse dispatch if any check fails.

Check every covered action before dispatch. A matching active grant allows the action without another prompt. Bind a new approval request to the partner, turn, claim and exact action. Show the scope in Ask Doc and let the grant owner revoke it in Settings. An approval writes a grant, and F4 still controls business saves and reply submission. Only the originating Mac can dispatch the pending action within its live claim and model window. A later claim cannot dispatch an action under the expired request or its approval. Returning a committed decision receipt still performs no dispatch. The first driver proof counts a synthetic side effect. It runs zero times while approval is pending or denied and exactly once for the exact action approved on its live claim. The same suite covers unsupported routes, grant revocation and old-claim replay. [Q1](questions.md#q1-standing-grant-scope) · [Q11](questions.md#q11-provider-fallback-and-retry)

## F7 Unattended mail

```mermaid
flowchart TD
  Queue["Queue judgment for an exact mailbox email"] --> Claim["Claim current input and hash"]
  Claim --> Judge["Run the job without tools"]
  Judge --> Save["Apply the existing job save rules"]
  Queue -. fails .-> Exit["Use the matched mail outcome<br/>Queue, end, or leave a Home review as listed"]
  Claim -. fails .-> Exit
  Judge -. fails .-> Exit
  Save -. fails .-> Exit
```

Queue summary, filing, split and introduction jobs under the existing intake rules. A mail-ready Mac uses its configured mail backend after waiting chats. Give it the job instructions and the claimed email as evidence. Mail gets no tools or Doc credential under [Q2](questions.md#q2-unattended-mail). Keep existing summary limits and filing, split and introduction rules. [Mail judgment](../new-database.md#mail-judgment-jobs)

## F8 Prepaid backup

When enabled, backup uses the same lease and result checks for eligible chat, summary or filing. It considers the readiness of that kind or the two-minute wait. A requeued chat starts a fresh wait. Mail uses creation time. Split and introduction stay on the Mac. Backup checks chat first, runs at most one item per partner per tick, and labels chat answers **Answered by backup**. A credit refusal on the first chat request requeues the turn for an eligible runner and records a fresh queue-wait timestamp. That timestamp and the test runner record of the refusal are the evidence for this run. Do not persist a separate attempt history until retrieval of earlier attempts is needed. A credit refusal after a tool call leaves a failed turn for the partner to retry. Keep purchases and automatic reload off. [Q12](questions.md#q12-prepaid-backup-credit-refusals) · [Shipped backup behavior before Q12](../new-database.md#doc-backup)

When `DEAL_DOCUMENTS` is available, backup chat uses the same Word and Excel template tool as the Mac. The tool protects Excel formulas and stages a private preview. Filing waits for partner confirmation. Without the binding, Doc explains that it cannot fill the template. [Template previews](../screens/doc.md#use-brokerage-knowledge-and-company-templates)

## F10 File or dismiss an exact email

Bind an authorized mailbox activity to the exact pending `proposal_id` from Home. If the partner gives only an email, find its visible pending filing cards and ask when several fit. Preview the selected open deal and any reason requirement. Link to that exact Home review. When there is no pending filing review, show the authorized subject, date and state. Link an existing exact destination only when the partner can open it. The filing action appears only on an eligible Home review. Only the signed-in partner's accept or dismiss action calls the decision door with its save key and required reason. Home settles pending siblings of the same filing kind for the same deal in the same mailbox conversation. Unrelated reviews stay pending. [Q14](questions.md#q14-home-filing-siblings) · [Door 21](../new-database.md#21-suggestions-stored-and-decided)

An exact filing link uses the leading card’s waiting state, so a snoozed group opens read-only.

## Outcomes to check

| Step and outcome                                                                         | What the partner sees                                                                                                                     | What is saved                                                                                                                                                             |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 Signed out, missing write proofs or invalid input                                     | Sign in when expired. Otherwise show the refusal.                                                                                         | No new turn.                                                                                                                                                              |
| F1 Unknown or foreign draft, or stale draft context                                      | Unavailable for unknown or foreign. Fresh review for a changed or finished draft.                                                         | No new turn or retry.                                                                                                                                                     |
| F1 Same key and request                                                                  | Show the saved turn if it is queued, working or answered. Use the F3 retry outcome if it failed.                                          | Replay creates no turn.                                                                                                                                                   |
| F1 Changed request under the same key or new key in a busy chat                          | Show `key_reuse` or `turn_in_progress`, respectively.                                                                                     | Keep the original turn.                                                                                                                                                   |
| F1 Chat reload fails or chat is missing                                                  | Offer read retry on failure, **New chat** for discarded old history, or **Conversation unavailable** for an unknown chat.                 | Keep chat state.                                                                                                                                                          |
| F2 Ambiguous or unavailable subject                                                      | Ask for the exact accessible record or mail review.                                                                                       | Clarification and authorized choices when available.                                                                                                                      |
| F3 Knowledge unavailable or empty                                                        | Answer from verified evidence and name the missing knowledge.                                                                             | Save the answer and its authorized evidence.                                                                                                                              |
| F3 Playbook query matches more than ten topics                                           | Ask the partner to narrow the topic or filters before choosing a playbook.                                                                | Save a clarification.                                                                                                                                                     |
| F3 Another guidance page remains when the read budget is spent                           | Show the verified partial answer and offer a narrower follow-up. Start the next claim with fresh filters.                                 | Save the answer with the authorized guidance already read.                                                                                                                |
| F3 Guidance cursor requires a restart at the read limit                                  | Say the guidance changed. Answer from other verified evidence and offer a narrower follow-up. Start with a fresh query on the next claim. | Save the answer with the other authorized evidence.                                                                                                                       |
| F3 Top playbooks tie                                                                     | Ask the partner to choose an accessible title. Recheck the chosen ID with the same filters on the next turn.                              | Save a clarification.                                                                                                                                                     |
| F3 Required record read or runner fails                                                  | Show the failed turn.                                                                                                                     | Save failed state.                                                                                                                                                        |
| F3 Completion returns 422                                                                | A corrected result may still be accepted within the lease. The current Mac posts `failed` on its next attempt.                            | Leave claim open on 422. Save failed state if the Mac's failed completion succeeds.                                                                                       |
| F3 Lost completion response or temporary failure                                         | Retry completion with the same claim within its lease. The app shows the saved state.                                                     | A committed result stays saved. A missing, foreign, expired or completed claim returns 404.                                                                               |
| F3 Latest eligible failed turn retried with its original key and request                 | Show the same question back in the queue.                                                                                                 | Requeue that turn without creating a new one.                                                                                                                             |
| F3 Failed retry superseded or bound draft changed or gone                                | Keep the superseded question in history or offer fresh draft review.                                                                      | Keep the failed turn without requeueing it.                                                                                                                               |
| F4 Save response lost or same key and edits replayed                                     | Retry the same request and show the original receipt when available.                                                                      | At most one confirmation and business change.                                                                                                                             |
| F4 Invalid edit, missing write proof, changed key use, already confirmed, or no proposal | Show the refusal and keep edits. An expired session returns to sign-in.                                                                   | No new change.                                                                                                                                                            |
| F4 Target stale, open step exists, or draft changed or finished                          | Keep edits. Link to the record for target or step conflicts. Open fresh review for a draft conflict.                                      | No change.                                                                                                                                                                |
| F4 Existing draft for the same email or pending mailbox conversation                     | Link to the exact existing draft and say the new text was unused.                                                                         | Save confirmation and receipt. Preserve draft text.                                                                                                                       |
| F4 Draft save succeeds and review fails to open                                          | Show that the draft was saved. Offer to reopen the exact review using the receipt's `href`.                                               | Keep the draft and confirmation receipt. Reopening makes no second save or submission.                                                                                    |
| F4 Separate reply submission refused or delivery fails                                   | Show the review refusal. Retry only a failure before dispatch. Check delivery when a prior attempt is unconfirmed.                        | Keep the draft or the recorded delivery state under door 22.                                                                                                              |
| F5 No link, unavailable Mac, busy slot, or sign-out or plan limit before model start     | Show setup, the readiness reason, or free-slot wait. Show the ready fallback when it takes the claim.                                     | Keep the queued turn. A blocker records chat readiness.                                                                                                                   |
| F5 Link revoked or lease expires before model start without completion                   | A revoked link stops polling. A queued turn can be claimed again.                                                                         | Keep the turn and use a fresh claim on reclaim.                                                                                                                           |
| F5 Sign-out, plan limit, or claim loss after model start                                 | Show the failed turn with **Retry**.                                                                                                      | Keep the failed turn for F3 retry. Automatic restart after model start needs a separate decision.                                                                         |
| F6 Denied, unauthorized, conflicting or superseded decision                              | Close on denial. Show refusal for the other cases.                                                                                        | No grant or dispatch.                                                                                                                                                     |
| F6 Committed decision response lost or replayed after reclaim                            | Return the saved receipt for the same request and decision key.                                                                           | No second grant or dispatch.                                                                                                                                              |
| F6 First approval for a superseded claim reaches the engine after reclaim                | Refuse the approval. The card says "Doc lost this turn; ask again".                                                                       | No decision receipt, grant or dispatch.                                                                                                                                   |
| F6 Model times out before lease expiry with approval pending                             | Close the pending card and show the failed turn. Refuse a first decision after the model window closes.                                   | Save no new grant or dispatch. If failure was not recorded before lease expiry, expiry leaves the started turn failed and eligible for F3 retry.                          |
| F6 First approval reaches the engine after lease expiry and before any later claim       | Refuse the first approval. The card says "Doc lost this turn; ask again".                                                                 | Save no grant or dispatch. A later claim cannot use the expired request. [Q1](questions.md#q1-standing-grant-scope) · [Q11](questions.md#q11-provider-fallback-and-retry) |
| F6 Grant revoked                                                                         | Settings shows the revoked grant is unavailable for later actions.                                                                        | Record revocation. No later dispatch under that grant.                                                                                                                    |
| F7 Mail unready, plan blocked or failed                                                  | No chat turn. Eligible work waits or goes to backup. A failed filing can appear in Home if it has a destination.                          | Requeue on sign-out or limit and update mail readiness. A live failed completion ends the job even if the source changed.                                                 |
| F7 Invalid result                                                                        | A filing review can appear in the same attempt when a destination exists.                                                                 | Return 422 with the claim open. Accept correction within the lease. The current Mac next attempts to post failed.                                                         |
| F7 Lease expires before completion                                                       | The email can wait for another eligible runner.                                                                                           | Reclaim under a fresh lease and input hash.                                                                                                                               |
| F7 Changed input, stale claim or completed replay                                        | No extra chat or review.                                                                                                                  | Reject an answered result against changed input. Return 404 for missing, foreign, expired or completed claims.                                                            |
| F7 Valid result, existing record wins                                                    | Existing record stays visible. Empty or newly unverified filing can leave a Home review when a destination exists.                        | Keep the first summary, completed split, prior filing decision or matching introduction. Record the job result under existing rules.                                      |
| F8 Backup credits refused on first chat request                                          | The question waits for an eligible runner.                                                                                                | Requeue the turn. Preserve Mac readiness and stop sends for the tick. Later ticks try at most one request while credits stay exhausted.                                   |
| F8 Backup credits refused after a chat tool call                                         | Show the failed turn with **Retry**.                                                                                                      | Save failed state. Preserve Mac readiness and stop sends for the tick.                                                                                                    |
| F8 Backup credits refused during mail judgment                                           | No chat turn.                                                                                                                             | Return the mail job to the queue. Preserve Mac readiness and stop sends for the tick.                                                                                     |
| F9 Preference missing, invalid or unauthorized                                           | Show the refusal for an invalid or unauthorized action. Use the key default when no row exists.                                           | No preference change. A valid delete removes the row.                                                                                                                     |
| F10 No eligible filing review, receipt replay or already decided                         | Follow Q5 for missing review. Show the original receipt on replay or the settled state on `already_decided`.                              | No new decision on these exits.                                                                                                                                           |

## Not drawn yet

- [Live answer and Stop](../new-database.md#live-answer-and-stop) and the waiting question.
- [Visual answers](../new-database.md#visual-answers), suggestions and chat attachments.
- [Record-button sessions](../new-database.md#doc-skill-sessions), new outgoing mail and later provider drivers.
- [Additional business tools](tools.md#not-drawn-yet) beyond the first workflows.
