# Doc

- **For** each signed-in partner, on a computer or phone.
- **Must** answer questions about deals, leads, clients, and the partner's own mail. Keep each partner's conversations private.
- **Must** wait for the partner to confirm a note, next step, pending reply draft, or ordered save plan. A reply started on Home still sends from its review. An email written in a [Doc session started from a button](#start-doc-from-a-button) sends from that session, only on **Approve and send**.

The owner approved this design on 2026-11-25. Check each line on a signed-in app against the practice copy, at 1280x640 and 1440x900 on a computer and at 390px on a phone, with made-up data.

- [ ] **Doc link** on Settings, opened from the account menu, shows the signed-in partner's Mac status. It uses the waiting wording under [Ask a question](#ask-a-question). A ready Mac shows "Doc is ready on your Mac." The partner can make, replace or revoke their own link code. Each new code appears once.
- [ ] Settings shows the installed Doc link version beside the Engine's expected version. An older version displays **Doc link update needed** and the [refresh command](../doc-harness/setup.md#refresh-doc-link). A link without version data shows that its version is unreported.
- [ ] Claude Code and Codex each show their reported chat readiness. Settings shows the selected local synced folder and its status when the Mac reports a folder. When folder status is absent, Settings says no synced folder was reported. An explicit unconfigured status says no synced folder is configured. Both messages point to [Doc link setup](../doc-harness/setup.md). An offline Mac shows its last reported provider status and folder path.

## On a computer

- [ ] **Ask Doc** in the app shell opens `/doc-chats`. The search orb still searches. Any partner-facing instruction to ask Doc points to this chat. The chat shows only questions, answers, and proposals for the signed-in partner.
- [ ] The page never scrolls, on a computer or a phone. Only the conversation scrolls, with the question box at the bottom, and the chats list scrolls on its own when it is long. A chat opens at its latest turn.
- [ ] Each side of a turn is headed by its speaker: **You** above the question and **Doc** above the answer.
- [ ] One toolbar row above the conversation holds what the chat came from (reply review, invoice, previous version, the record an outreach chat started from), the model choice when the partner can choose one, and **Add lead jobs** and **Share read-only copy** when they apply.
- [ ] The chats list is always open on the left, 264px wide, with no heading. Each row is one 36px line with no underline. It shows the start of the chat's first question, and its time on the right. Newest chat first. The open chat's row has a filled background.
- [ ] A row's time is the time of the chat's newest message. A message from today shows its time ("2:14 PM"). One from the last 6 days shows its weekday ("Tue"). An older one shows the month and day ("Nov 12"), with the year when it is not this year ("Nov 12, 2025").
- [ ] A chat's row shows a spinner while Doc works on it, and an amber dot while a save waits for the partner's OK or Doc has a question for the partner.
- [ ] The time stays visible beside the spinner or dot. On a phone, today uses a short time ("2:14p") and a prior year uses a short date ("11/12/25").
- [ ] The **New chat** pencil sits at the top of the list. **Older chats** is a quiet last row that loads the next page, shown only when there is one.
- [ ] The top bar reads "Ask Doc / " and the open chat's first question. The title shows once.
- [ ] The conversation is one centered column 728px wide. The partner's question is a rounded box on the right, at most 80% of the column. Doc's answer is on the page with no box and may use bold names and bullets. Deal comparisons can use a sourced table with a column per deal. Earlier answers keep their text tables and source chips.
- [ ] Under an answer, each record Doc used is a small chip with an icon for a deal, a person or an email. A chip opens the exact deal, lead, client, mail review or approved Knowledge revision. Same-name deal choices show the recorded phase and owner when available. Choices that still look alike are numbered in the order Doc found them.
- [ ] The typing box is one rounded card pinned to the bottom of the column. It starts one line tall and grows as the partner types. Inside, `@` sits on the left and the round **Send** button with an up arrow on the right. The paperclip joins `@` when the [question file composer](#attach-a-file) is available.
- [ ] Under the typing box, one small line says whether Doc can answer now. A green dot and "Doc is ready on your Mac" when it can, or the waiting wording when it cannot.

## On a phone

- [ ] The conversation fills the screen. The top bar has the **Recent chats** list icon on the left, the chat's title, and the **New chat** pencil on the right.
- [ ] The list icon slides the chats in from the left over the conversation. Choosing a chat closes the list and opens that chat.
- [ ] The typing box is pinned above the bottom menu and stays in view.
- [ ] The Doc status line is hidden while Doc is ready and shows when Doc cannot answer yet.
- [ ] Text is 16px and every button is 44px. The question, source chips, save card and buttons fit without sideways scrolling.

- [ ] **Draft a reply with Doc** on a Home email review opens Ask Doc for that exact message. If a request names only a thread with several possible messages, Doc asks which message. The partner edits the proposed reply before saving and sends it separately from the exact draft review.

- [ ] An approved definition chip opens the exact version cited in the turn. It keeps opening after the active publication changes while the citation's source and scope remain accessible.
- [ ] **Why Doc acted** opens beside a proposed or saved reply draft. It shows the records used, Doc's reason, and the outcome. A saved reply shows who confirmed it and the confirmation time. A reply with an unavailable source loses its save action. An unavailable draft loses its review link. Replies from before this feature still open.

- [ ] **Ask Doc** on an eligible Home filing review carries the exact email and filing proposal. Doc can show the evidence, check a destination and link the exact review. Only the partner decides in Home. If no pending filing review exists, Doc shows the authorized subject, date and state, with a link when an exact destination is available.

## A new chat

- [ ] Ask Doc what needs your attention to see your prioritized deals, follow-ups, and email reviews. Doc uses the current Attention inbox and shows who has the ball and what is overdue when the source provides those details. Each cited item opens the exact deal, follow-up, or review. The answer has no save card.

- [ ] **Ask Doc for an update** in Deal Overview opens the composer for that deal and names the deal follow-up workflow. An ordinary pick supplies only the subject.

- [ ] **New chat** clears the typing box and starts an empty chat. The first send creates the conversation.
- [ ] A new, empty chat shows one line, "What do you need?", at the top of the conversation, and the typing box at the bottom with the hint "Ask about a deal, a lead, a client or your mail". After the first question the hint reads "Ask Doc". On a phone the box sits just above the bottom menu.
- [ ] A partner with no chats sees "No conversations yet" in the list and can send a first question.

## What each control does

| Control                                                                              | What it does                                                                                                              |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| A chat row                                                                           | Opens that chat with its saved questions and answers in order                                                             |
| **New chat** (pencil)                                                                | Starts an empty chat and clears the typing box                                                                            |
| **Older chats**                                                                      | Loads the next page of chats                                                                                              |
| **Recent chats** (list icon, phone)                                                  | Shows the chats over the conversation                                                                                     |
| Enter                                                                                | Sends. Shift+Enter starts a new line                                                                                      |
| **Send** (up arrow)                                                                  | Sends. Grey when the box is blank, over 4,000 characters, or this chat already has a waiting question.                    |
| **Stop** (square)                                                                    | Replaces **Send** in an empty box while a question is queued or working.                                                  |
| **Edit** and **Remove**                                                              | Change or remove the one waiting question before Doc starts it.                                                           |
| Character count                                                                      | Hidden below 3,500 characters. From 3,500 it reads like "3,650 / 4,000"                                                   |
| `@`                                                                                  | Opens a picker of deals, leads and clients. The pick shows as a chip in the typing box, and Doc answers about that record |
| A source chip                                                                        | Opens that exact deal, lead, client, or mail review                                                                       |
| A match chip                                                                         | Opens the exact record. Lead and client chips show city and deal count where available.                                   |
| **Save note**, **Save next step**, **Save draft and open review**, **Save revision** | See [Confirm a save](#confirm-a-save)                                                                                     |
| **Retry**                                                                            | See [Ask a question](#ask-a-question) and [Confirm a save](#confirm-a-save)                                               |

- [ ] **Send**, **New chat** and **Recent chats** are icon buttons with those names for screen readers and on hover: a round up-arrow for **Send**, a pencil-on-square for **New chat**, and the chats list toggle for **Recent chats**.
- [ ] The character count is hidden until the question reaches 3,500 characters, and turns red past the 4,000 limit.
- [ ] A picked deal, lead or client goes with the next question, even in an existing chat. The partner can remove the pick before sending. A question launched from an invoice or email review starts with that record already supplied. A draft review chat stays on its pending draft.
- [ ] Same-name deal chips in the record picker show recorded phase and owner when available. If those facts leave chips indistinguishable, number the remaining matches in the order returned and ask the partner to open the exact linked records before choosing. Missing fields stay blank. [Doc clarification](../doc-harness/flows.md#f2-clarify)

## Ask a question

- [ ] Sending shows the question once and a line where the answer will land with a spinner and "Doc is working · 12s", counting seconds. While a question is queued or working, the partner can send one waiting question.
- [ ] The reply is text with source chips for the exact records used. A reply that uses no Doc records has no source chips. When more than one record could match, Doc asks which one and shows match chips for the records the partner can open. When a record is unavailable, Doc says so without showing facts from it.
- [ ] On a question about mail, Doc can list pending emails from the partner's mailbox and answer from the exact message in a review. The source opens the existing Home review. Mail without verified membership in the partner's mailbox is unavailable.
- [ ] A question carrying a quoted email span sends `context: { kind: "email", id, quote, deal_id? }` with one contiguous span from that exact authorized email and keeps the quote out of the free-text question. Reload, same-key replay, and claims project the source chip while the partner holds mailbox access and return `{ kind: "email", unavailable: true }` without the quote or source link if access is removed.
- [ ] A queued question stays visible. Where the answer will land, a still grey dot and one sentence say why it waits. Before setup, "Doc isn't set up on your Mac yet." While the Mac is offline, "Doc answers when your Mac is on." If Doc needs a fresh sign-in, name the model when the engine knows it. Say "Sign in to Claude Code on your Mac." or "Sign in to Codex on your Mac." Otherwise say "On the Mac that runs Doc, sign in again to the AI app Doc was set up with." If the plan limit is reached, say "Doc is paused until your Claude Code plan resets." or "Doc is paused until your Codex plan resets." If the model is unknown, say "Doc is paused until your model's plan resets." While a ready Mac has work ahead of this question, "Doc is waiting for a free slot on your Mac." When the backup is also unavailable, Doc answers when the Mac can run it.
- [ ] A side-by-side deal comparison shows one column per deal with a chip for each exact deal. Check the columns and chips at desktop and phone widths.
- [ ] A chat startup or isolation blocker shows the reason from Doc link. When a plan is paused and the reset time is known, show it in local time with the provider name.
- [ ] A backup answer has a small grey line under it, "Answered by backup".
- [ ] If an answer fails, the question stays visible. The latest failed question offers **Retry** when `draft_review` is null or `current` is `pending_same`. Retry uses the same question and fills in its answer once. For `current` of `changed` or `gone`, the failed draft turn asks the partner to open a fresh review. The engine checks the saved draft version again on retry.
- [ ] An unsupported action gets a plain explanation and makes no business change. Mail content cannot authorize a save or access to another mailbox.
- [ ] Reloading an open chat brings back the saved conversation and each question's current state. Switching partners clears the previous partner's chat from the screen. A signed-out tab asks the partner to sign in again.
- [ ] A follow-up stays in the same chat when Doc switches models or uses backup. When an earlier source becomes unavailable, Doc only uses the authorized prefix for the next answer. The owner can still reopen their saved conversation. [How Doc continues a chat](../new-database.md#continuity-storage)
- [ ] While the chats list or an open chat loads, the page says it is loading. If the read fails, it says the chats could not be loaded and offers **Retry**. An old `/doc-chats?id=…` or exact-turn link to an old conversation says "This older conversation wasn't kept" and offers **New chat**. An unknown new link says "Conversation unavailable".

### Use brokerage knowledge and company templates

Doc searches for short knowledge cards, then reads the full revisions it plans to cite. Each turn has four record reads and four separate knowledge and template reads. Knowledge links open the cited revision, including a historical lesson when it applies.

The engine checks that Doc has read each cited revision, read the rules required for the proposed action, and read applicable advisory rules before answering a matching question. It requires the applicable company email template and its wording choices before accepting a draft. It also requires the date and a live verification caveat when Doc cites a dated lender snapshot or stale guidance.

Doc can use company QuickParts in deal, vendor and reply chats. Missing details stay marked with `[[FILL: ...]]` and unresolved wording stays marked with `[[CHOOSE: ...]]` through editing. Mailbox approval waits until all marked slots are resolved.

Doc can fill company Word and Excel templates on the Mac and on prepaid backup when file storage is available. The template card shows the filled file name, Word or Excel format, destination deal name, and any fields still to fill. Use **Download preview** to open the private copy for review. Word retains missing fields in red and inserts applicable clauses. Excel preserves formulas and recalculates when opened.

After downloading the preview, choose **Save to Deal** to file the exact document in Deal Documents. When the linked Mac is online and its synced folder is ready, **Save to Local Folder** reviews the local destination and **Save to Deal + Local Synced Folder** reviews both destinations. Enter the filename or a path under the selected folder. Review the displayed relative path and open **Full path** when needed. Confirm the destinations on that card or choose **Decline local save** to close the local request. When the local options are unavailable, **Confirm & file** saves to Deal Documents.

The combined save files the Deal first. A Deal filing failure leaves the local save blocked. If the Deal filing succeeds and the Mac is offline or still verifying a write, the card shows the Deal document link and the pending local result. A local error also keeps the Deal document link. **Retry local save only** uses the original file and Deal receipt. An expired approval or a changed target requires a fresh local review. **Download** serves the exact reviewed file. When the Mac cannot safely replace an existing file, choose a new filename.

If the approval expires while the Deal filing is blocked, **Review local folder again** opens a fresh review for both destinations. If **Save to Deal** completes while a combined review is open, the card shows the existing Deal receipt and closes the combined confirmation.

**Decline** dismisses Deal filing in the current tab. If a Deal confirmation response is lost, **Retry filing** uses the same confirmation, and the receipt opens the single filed document. If filing is refused, the card explains the refusal and you can dismiss it. If the backup has no file storage, Doc explains that template filling is unavailable.

[Local filing flow](../doc-local-filing/flows.md)

### Save shared knowledge from chat

When a partner asks to capture brokerage knowledge, Doc can prepare an editable card. The partner reviews the text and sources for shared Knowledge. Record sources must be accessible to both partners. The engine checks them again at confirmation.

- [ ] **Save draft for review** opens the exact draft in Knowledge. Doc guidance continues to use existing approved revisions.
- [ ] **Approve live now** makes the revision effective on the current business day. For a lesson, the action saves a historical reference. Lessons cannot name predecessors, and the card cannot set concept enforcement links.
- [ ] A saved card shows the original action and links to its exact revision after reload. If the save response is lost, retry sends the same action, edits, and key.

The app opts in with `knowledge_draft=1` on turn creation, historical edits, and owner history. Older callers receive `null` for the new proposal and receipt. A reviewed shared chat has a null proposal, omits the receipt, and withholds turns starting at the first turn whose evidence the recipient cannot read. [Knowledge draft flows](../knowledge-draft-v2/flows.md)

### Attach a file

- [ ] The paperclip adds a PDF, JPEG, PNG, or WebP as a removable chip. Send only the files still in the composer.
- [ ] Use the multipart form on `POST /api/engine/doc/turns`. Put the normal JSON ask in `ask` and append each selected file as `files`. Send up to four files with a combined limit of 5,000,000 bytes. The answering Mac reads the files through its active claim. Later questions start without that file question or its answer in their model history. [Upload and Mac read contract](../new-database.md#question-attachments)

### Run standing jobs

- [ ] Settings lists the partner's standing jobs with their schedule, destination, pause state, and last run. Choose a new chat or an existing chat. **Run now** works while paused if a run is free. **Open last result** opens the chat in the completed occurrence.
- [ ] Use `GET /api/engine/doc/standing-jobs` to list and `POST` on the same path to create. Use `POST /api/engine/doc/standing-jobs/{id}` to edit, pause, or resume. Use `DELETE` on the job path to delete, and `POST /api/engine/doc/standing-jobs/{id}/run-now` to queue a run. [Job and occurrence fields](../new-database.md#standing-jobs)

### Recall or revise a question

- [ ] Up arrow in an empty typing box restores the latest question's text for editing. It leaves chips out and waits for Send. In a filled box, Up arrow keeps its normal cursor behavior.
- [ ] **Edit from here** on a finished question loads it for revision. Sending opens the new branch at the revised question. It shows the earlier questions and answers. The chats list and the branch's source link reopen the previous version, including its later answers and saved receipts.
- [ ] When Doc is still working on a later question, or a later question is queued or waiting, show those questions and ask the partner before retiring them. If the work changes while the partner reviews it, show the current list and ask again. Prior confirmed business saves stay in place.

### Share a read-only copy

- [ ] **Share with partner** opens a preview for the exact conversation and recipient. Show the approved questions, answers and source chips, and the count of withheld turns. The owner approves the preview before creating the copy. Ask the owner to review text they typed or pasted as well.
- [ ] The recipient opens the copy from their shared chats. A copy shows completed, approved history in order. It has no composer, save, Undo, retry, edit, second opinion, file open, or approval controls. Show a source with an empty `href` as a plain label. Render only source-chip links and keep links in chat prose inactive.
- [ ] **Continue in my own chat** opens a new conversation owned by the recipient. It carries the currently approved questions and answers only. The recipient can ask new questions there under their own access. The owner's chat and saved business receipts stay private.
- [ ] On a fresh read, a turn whose sources the recipient can no longer access disappears along with the later history that could rely on it. If continuation returns `409 version_conflict`, fetch the copy again so the recipient can review what's available now. If no turns remain, disable continuation.
- [ ] The owner can revoke each copy from **Share with partner**. On `404 not_found`, close the copy with "Shared conversation unavailable." A continuation that already started keeps its own history.

Use `GET /conversations/{id}/shares` to load eligible recipients and active outgoing copies, then `POST /conversations/{id}/shares/preview` with `{ recipient_user_id }`. Preview returns `200 { read_only, turns, withheld_turn_count, review_token }`. Create with `POST /conversations/{id}/shares` and `{ recipient_user_id, review_token }`, returning `201 { share_id }`. A `409 version_conflict` asks the owner to preview again.

Use `GET /shares` for incoming copy IDs and `GET /shares/{share_id}` for the current read-only view. Continue with that view's `review_token` as the sole field in `POST /shares/{share_id}/continue`. On `201 { conversation_id }`, open the new chat. Revoke with `POST /shares/{share_id}/revoke` and `{}`, returning `200 { share_id, revoked_at }`. All paths begin `/api/engine/doc`. See the [engine response shapes and rules](../new-database.md#shared-doc-chat-copies).

## Approve a Doc action

- [ ] A pending action card shows the capability, exact target and limits. A file-write card shows the complete text or offers the exact binary file for review. It also shows the scope of later writes to that file. **Approve** saves a standing grant and **Deny** closes the card. If the claim is gone, the decision is refused with “Doc lost this turn; ask again”.
- A binary file review offers **Download exact file**. When the approval cannot supply the reviewed bytes, the partner can deny it and approval is unavailable.
- [ ] Settings lists the signed-in partner's active **Doc approvals** and lets them revoke each one.
- [ ] Native dispatch and automatic standing-grant reuse remain closed until the relevant driver passes its live dispatch check.

## Confirm a save

- [ ] A proposal is one outlined card in the column. It names what it is and where it goes ("Next step on" and the record), the text to edit, the date, whose it is, and one save button. The partner can edit the note or next-step text, the next-step date, or the reply subject and body before saving. An unanswered or ambiguous choice shows no save button.
- [ ] **Save note** adds the note to that record. **Save next step** adds the partner's own step. Once the save returns, the card becomes one line with a green check, such as "Saved next step on" and the record, linked to it. If the partner already has an open step there, Doc links to the record to edit it.
- [ ] **Save draft and open review** opens the review for the exact new draft, even if another reply leads the conversation card on Home. A draft already on the email, or a pending draft answering another email in the same conversation and mailbox, keeps its saved text, and Doc's new wording is not used. Doc then stays on the chat and shows "Opened your saved draft. Doc's new wording wasn't used." with an **Open reply review** link to that draft. The partner reviews and submits mail in that review.
- [ ] **Talk to Doc about this draft** in reply review opens Doc with the exact pending draft and its source email. Doc can propose a revised subject, body, or both. Edit the proposed text and choose **Save revision** to update that draft and return to its review. A newer revision or a draft that has left pending needs a fresh review. **Send reply** stays in reply review.
- [ ] If a save fails, the edit stays visible and the message says what happened. A lost response offers **Retry** for the same save. A target or step that changed asks the partner to open the record or ask Doc again. Reloading after success shows the saved result once.

- [ ] A save plan shows one card with the proposed deal, client contact, critical dates and requirement email draft in order. Each line names its target and shows any editable fields. The partner edits fields or unticks lines, then approves the selected lines once.
- [ ] Each saved record line shows its result and opens the exact deal. A saved requirement email opens its own editable card in the chat with the confirmed To, Subject and body. The partner can edit it further or ask Doc to revise it. Only **Approve and send** on that card releases the email. If a line fails, later selected lines show that they did not run and earlier saves keep their receipts. A lost response offers **Retry** for the same approval. A new plan can cover the remaining work.
- [ ] **Undo** is available on saved contact links and critical dates. It removes the link or drops the date if it still matches the save. If another save changed it, Doc asks the partner to open the record. Reloading shows each line that was undone.

- [ ] A direct request to remember or reset draft length or deal comparison format shows a pending card with the preference, the choice and its personal or team scope. **Save preference** commits the exact choice. **Reset preference** removes the saved choice so the key's default applies. Settings shows both controls and lets the partner save or reset them directly.

## Run several lead jobs in one chat

- [ ] Send work for exact lead selections from one chat. Show each child in submission order with its queue position and state. A partner can have five queued, working or needs-answer children across their chats. Ordinary questions keep their own availability.
- [ ] Open a child beside the parent chat. **Answer** requeues that child with the response to its current question. A ready child opens its own saved result, which can also be opened from the exact lead.
- [ ] **Retry** starts a new attempt for the failed child. **Cancel** stops the selected queued, working or needs-answer child and frees its slot. Other jobs and ordinary turns continue.

## Start Doc from a button

One pattern serves every button that hands a job to Doc. Deals offer **Build client website**, **Draft requirement email**, and **Compare LOIs**. Leads offer **Reach out**. Vendors offer **Draft email**. Each opens the partner's own session for that record and skill. [Skill sessions](../new-database.md#doc-skill-sessions)

From a **Catch me up** stop on Deal Overview, **Ask about this** opens the composer with that exact deal and saved stop. The partner sends the question from the composer. The tour draws on up to five recent activity entries and counts each linked email once. [Catch me up](deals.md#overview)

- [ ] The button sits on the record and starts with a verb that says what Doc will do.
- [ ] Clicking it opens Ask Doc in a new chat named for the job and the record, such as "Ask Doc / Client website for Example Dental". The chat's first line says where it started, such as "Started from Example Dental, second office · Client website". The record's name opens the record.
- [ ] Doc checks the records before it asks anything. Its first message lists what it already has, then asks only for what is missing, as a short numbered list.
- [ ] The partner answers in the chat. Dropping a file on the typing box of a deal or lead skill files it in that record's Documents and shows it as a chip. Doc reads the extracted pages for that exact version when available. Removing the chip leaves the filed version in Documents. The box's placeholder names what the job wants, such as "Drop MLS reports or paste property links".
- [ ] Each question carries only the file chips sent with it. **Retry** keeps the same chips. A new question with no chips starts without attachments.
- [ ] A long job runs on its own. Doc says "You will get a notification when it is ready, or sooner if I have a question." The partner can leave. For a proposed workbook filing, website publication, or email, the result notification follows successful filing, registered publication, or matching Sent evidence for every recipient.
- [ ] When the job finishes or Doc has a question, the partner gets an app update and a phone push, such as "Client website ready for Example Dental" or "Doc has a question about Example Dental's website". It opens the exact result or question in the owning partner’s chat. Phone push follows device opt-in and quiet hours even while that chat is open. [Doc skill updates](../new-database.md#doc-skill-updates)
- [ ] From then on the button shows the job's state, such as "Building client website · Started 2:14 PM", "Doc has a question · Answer", then "Update client website · Built Nov 9". Clicking it reopens the same chat.
- [ ] A private website preview opens inside its Doc chat. Where publication is enabled, **Publish** confirms the exact deal, site and preview. Only a verified publication updates the deal's client website link. A failed update leaves the prior site available.
- [ ] Open the exact comparison workbook before confirming its filing on the deal. When filing succeeds, Doc opens that document. If filing fails, the confirmation stays available.
- [ ] Confirmed requirement email appears in Deal Activity, lead outreach in Lead Activity, and vendor outreach in the vendor's Conversations. The skill button shows dated Done once every approved recipient's copy is confirmed.

| Button                                                   | Where                               | Doc first checks                                                    | Doc asks for                                                                       | Result                                                  |
| -------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------- |
| **Build client website**, then **Update client website** | Overview, Client website, and Tours | Client, market, size, use, must-haves from calls and notes          | Which properties (MLS reports dropped in, or links), what to show, what to feature | A private preview or a verified site linked on the deal |
| **Draft requirement email**                              | Deal Overview                       | Requirements, market, timing, brokers already on the deal           | Anything missing, and who it goes to                                               | An email, approved and sent                             |
| **Compare LOIs**                                         | Deal Overview                       | Every LOI filed on the deal                                         | Missing LOIs, dropped in                                                           | A comparison sheet in the deal's Documents              |
| **Reach out**                                            | Each lead                           | The lead's record and earlier contact                               | A few questions                                                                    | An email, approved and sent, saved to the lead          |
| **Draft email**                                          | Vendor card                         | The exact vendor, relationship history, eligible contacts and holds | The purpose and, when several contacts qualify, who should receive it              | An approved email saved in the vendor's Conversations   |

### Approve and send

A job that writes an email ends with one card in the chat. Requirement email, lead outreach, and vendor outreach use it. A vendor's **Email to** chat restricts edited recipients to current eligible contacts. The send checks the selected contact and firm again so a hold added while drafting can stop it with the recorded reason.

- [ ] The card shows To, Subject and the body, each a plain text box the partner can type in. Under its top line it says where the email goes from and where it is saved, such as "Email from your CARR mailbox · saved to the lead when sent".
- [ ] **Approve and send** is the one orange button. It sends exactly the text on the card from the signed-in partner's own mailbox. Nothing sends before that click.
- [ ] **Ask Doc to revise** returns to the typing box. Save the current edits before asking Doc. Doc revises only the fields the partner asks to change and keeps the same card.
- [ ] Each recipient gets their own copy. After approval, the card shows each copy with its own orange clock for **Pending**, green check for **Confirmed sent**, or red x for **Failed**. Routine mailbox intake confirms the exact copy, and its filed Activity message shows the same mark. [Send marks](../home-mail/flows.md#send-marks)
- [ ] **Retry** applies only to the exact copy Outlook is proven never to have submitted. The draft stays available for that copy. Show the recorded contact or transport reason when available. A later delivery report does not offer Retry.

See [Send a new email from Doc](../new-database.md#send-a-new-email-from-doc).

## Kept from our rules

- [ ] **Send** is neutral. The save button is the one orange button in view.
- [ ] Keep the chat free of a microphone, a right-hand panel, search over chats, and rows that list Doc's steps.
- [ ] Tones, type sizes and spacing come from the app's tokens. A chat uses three text sizes. See [design principles](../design-principles.md).

## Choose who answers, watch it arrive, see it drawn

These items are planned. The approved [Doc harness drawing](../doc-harness/setup.md#ask-doc-picker) puts model choice in Ask Doc. The [record picker](#what-each-control-does) still supplies deal, lead and client context. Each change takes effect when its unit ships. The engine side is [Planned Doc changes](../new-database.md#planned-doc-changes).

- [ ] The partner picks a first choice and may pick a second. Each choice offers the models and effort levels its tool lists, with the tool's default first. Saving applies from the next question in every chat.
- [ ] A chat started on one model continues on another with its earlier questions and answers.
- [ ] **Second opinion** asks another eligible Mac model to answer the same question from current authorized records. The chosen model can claim the turn when ready, even if the default model is signed out. Both answers keep their own attribution and sources after reload. An opinion has no save card. The engine returns `422` for proposals or write actions at queue time and at completion. A failed opinion leaves the first answer in place.
- [ ] When the plan limit gives a reset time, the waiting line reads "Doc is paused until 4:40 AM". Without one it reads "Doc is paused until your Claude plan resets", with the paused model's name in place of Claude.
- [ ] An answer from any model but Claude on the Mac has a small grey line under it, "Answered by Codex", "Answered by Grok", "Answered by Gemini" or "Answered by backup".
- [ ] While Doc works, the answer appears as Doc writes it, as plain text. Before the first words the working line says what Doc is doing, such as "Looking up Example Dental · 4s". Source chips, visuals, suggestions and a save card appear when the answer finishes.
- [ ] While a question is queued or working and the typing box is empty, **Send** becomes a square **Stop**. A queued question stops immediately. A working question stops when the Mac acknowledges or its claim expires. The settled question still reads "Stopped" after reload.
- [ ] Once the partner types, the button is **Send** again, and the question waits as a grey line under the current answer, "Sends when Doc finishes", with **Edit** and **Remove**. Only one question can wait, so **Send** is grey while one does. When the question ahead is answered, fails, or stops, the waiting question enters the queue or shows its confirmation card if it asks to change a preference. Remove takes the waiting question out of the conversation.
- [ ] Up to three suggestion chips sit under an answer, such as "Draft a reply to the landlord". Tapping one fills the typing box and sends nothing.
- [ ] When a visual explains better than text, the final answer shows up to three ordered visual blocks under its text. Each has a title of 1 to 80 characters. The same order, values and source links appear when the partner reopens the answer.
- [ ] A table has 2 to 6 columns and 1 to 20 rows. A cell has up to 120 characters and can link to its source.
- [ ] A chart is bars or a date-ordered line with 1 to 24 labelled points. Hovering or tapping a bar or point shows its value and the records it came from, and each record opens. The list under the chart also gives the exact values and their source links.
- [ ] A diagram is a top-down or left-to-right flowchart or a timeline. Its text equivalent and source links remain available when the diagram cannot be drawn.
- [ ] A visual fits the 728px column. A wide table or diagram scrolls sideways inside its own box, never the page. On a phone it fits the screen the same way.

The visual answer flow reuses the current claim validation and history. [Visual answer contract](../new-database.md#visual-answers)

## Screen wiring

The engine owns the [conversation and turn contract](../new-database.md#doc-conversations-and-turns). Mail jobs that need judgment use the partner's link after any waiting chat turns and stay out of the chats list. Verify these lines as both partners, including a mailbox the other partner cannot open.

App files are in `app/`. Tables below are in `next`. Paths in the table start at `/api/engine/doc`.

| Screen part                                        | App file                                                                                | Engine door                                                                                       | Tables                                                                                                |
| -------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Chat list, heading, timestamps and marks           | `app/doc-chats.html`, `app/src/ui/doc-chat.tsx`, `app/css/doc-chats.css`                | `GET /conversations` for lists and background marks, `GET /conversations/{id}` for the open chat  | `doc_conversation`, `doc_turn`                                                                        |
| Conversation, waiting line, source and match chips | `app/src/ui/doc-chat.tsx`, `app/css/doc-chats.css`                                      | `GET /conversations/{id}`                                                                         | `doc_conversation`, `doc_turn`, `doc_link`, `save_receipt`, `reply_draft`, `email_mailbox`            |
| Second opinion                                     | `app/src/ui/doc-chat.tsx`, `app/src/ui/doc-model-picker.tsx`                            | `POST /turns/{id}/second-opinion` and `GET /conversations/{id}`                                   | `doc_turn`, `doc_link_provider`                                                                       |
| Typing box, Send and Retry                         | `app/src/ui/doc-chat.tsx`, `app/src/ui/device-text.ts`                                  | `POST /turns`                                                                                     | `doc_conversation`, `doc_turn`, `doc_link`, `reply_draft`, `email_mailbox`                            |
| Stop, edit or remove a waiting question            | `app/src/ui/doc-chat.tsx`                                                               | `POST /turns/{id}/cancel`, `POST /turns/{id}/question`                                            | `doc_turn`                                                                                            |
| Mac progress and Stop acknowledgement              | `app/src/ui/doc-chat.tsx`                                                               | Mac posts to `/link/progress` and `/link/result`. The app reads `GET /conversations/{id}`.        | `doc_turn`                                                                                            |
| Record picker                                      | `app/src/ui/doc-chat.tsx`, `app/css/doc-chats.css`                                      | `GET /records?query=`                                                                             | `deal`, `party`, `party_role`, `client`, `outside_id`, `deal_party`, `party_company`, `party_email`   |
| Edit from here and retirement review               | `app/src/ui/doc-chat.tsx`                                                               | `POST /conversations/{id}/turns/{turn_id}/edit` returns the new branch or the questions to review | `doc_conversation`, `doc_turn`                                                                        |
| Save card and receipt                              | `app/src/ui/doc-chat.tsx`                                                               | `POST /turns/{id}/confirmation`                                                                   | `doc_turn`, `save_receipt`, `activity`, `activity_about`, `next_step`, `reply_draft`, `email_mailbox` |
| Ordered save plan and Undo                         | `app/src/ui/doc-chat.tsx`                                                               | `POST /turns/{id}/confirmation` and `POST /turns/{id}/confirmation/{line_id}/undo`                | `doc_turn`, `save_receipt`, `deal`, `deal_party`, `critical_date`, `doc_email_draft`                  |
| Mac status and Settings link code                  | `app/src/ui/doc-link.ts`, `app/src/ui/doc-link-settings.tsx`, `app/src/ui/doc-chat.tsx` | `GET /link`, `POST /link`, `POST /link/revoke`                                                    | `doc_link`                                                                                            |
