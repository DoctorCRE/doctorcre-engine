# The new database

Use this guide for the brokerage meaning of records and the authority to change them. See the [database drawings](database/README.md) for relationships and [the schema](../schema/next.sql) for executable definitions.

## Records

A person or company can appear in several parts of the brokerage without a second party identity. Properties keep their own identities. Client, vendor and national account describe roles that can coexist. An introduction, a contact relationship and a deal assignment each describe a different fact about those parties.

[Allow party edits](../schema/allow-party-edits.sql), [Allow party relinks](../schema/allow-party-relinks.sql), [Outside id party index](../schema/add-outside-id-party-index.sql).

### Links

Keep the link to the exact record or evidence. A name can help find a record but is insufficient evidence of identity, especially for people with the same name, multiple locations of a practice and properties with multiple suites. Preserve a suite designation when it is part of the source.

### Rules the database enforces

The [schema](../schema/next.sql) holds business invariants. Unknown, unmeasured and inapplicable values have different meanings from zero or a recorded negative. Keep the partner's correction and its evidence distinguishable from the source they corrected.

### Users, jobs and who changed what

A user is a partner who can sign in. A job is software acting under its own attributable authority. Keep the original author, the partner who approved a save and the job that performed it distinct.

## Clients, brands and national accounts

A client can be a person or a company. A brand is a company, and a national account is a role of the brand that may have no client work of its own. A franchisee or member location keeps its own client identity. Its deal belongs to that location. Brand membership changes over time. Historical questions use the membership on the date being asked about. Current directories describe current membership.

A national account owner manages the relationship with the account. A deal owner is responsible for a location's transaction. Either partner may hold either role. Work with an active deal takes precedence over past client work, and a lead or a lost deal alone does not make someone a past client.

## Deals

A deal is the brokerage engagement. Its kind describes the transaction, its reason explains why it exists, its phase reflects progress, and its operating state says whether the partners are working it. A deal can have several candidate properties and more than one offer. A property on a shortlist is still a candidate until the partner identifies which property the evidence or outcome concerns.

[Deal field restore](../schema/add-deal-field-restore.sql), [Deal phase source event](../schema/add-deal-phase-source-event.sql), [Backfill deal phase source event](../schema/backfill-deal-phase-source-event.sql), [Screen query indexes](../schema/add-screen-query-indexes.sql).

### Deals reads for the app

The board answers what the partners can work now. It groups active work by its current phase and keeps parked work visible in its own lane. The board and Plan share one read of deal state. An imported phase position without a move does not establish when the deal entered the phase. [Deals screen](screens/deals.md), [Shared deal state migration](../schema/add-deal-state-and-step-evidence.sql).

### When a deal falls apart

Lost means the brokerage work ended. Parked means a partner set the work aside with a reason and can revive it in the same phase. Either outcome preserves negotiation history. An accepted round is still evidence of agreement on that round even if the deal is subsequently lost. A later accepted round supersedes the earlier current round.

### Offer rounds

An offer round records one version of the negotiation, who made it and the document that supports it. A signed lease is independent evidence of agreed terms. A party can propose a term without the other party accepting it. Preserve the actual source and make the level of commitment clear.

### Owner decision: unusual one-off terms

Keep rare negotiated terms as readable notes on their offer round with the document as the exact source. Give a term a common comparison category when it is genuinely used as one. An unusual term belongs in the record even when it cannot be compared across deals.

### Deal files and extracted text

A deal file and its exact version establish the source. Extracted text helps find and read evidence. It does not turn proposed terms into confirmed facts. A correction can identify a new source without rewriting the source already cited by a partner.

[Deal document comments](../schema/add-deal-document-comments.sql).

### Deal attention

Use the underlying late or blocked work to explain why a deal needs attention. A held or parked item can still belong to the engagement. The person responsible for deciding or acting can differ from the person who sourced the evidence. [Deal workspace](screens/deals.md#overview)

[Deal attention alerts](../schema/add-deal-attention-alerts.sql), [Deal watch xid8](../schema/add-deal-watch-xid8.sql).

### Checklist under the phases

A checklist or playbook advises a partner about phase work. A suggestion needs evidence of applicability to this deal. Only the partner makes the phase decision. Completion records actual work and can carry the partner's outcome wording.

[Checklist reminder door](../schema/add-checklist-reminder-door.sql), [Step item progress](../schema/add-step-item-progress.sql), [Post-close checklist upgrade](../schema/add-post-close-checklist-steps.sql).

[Filed email proof](../schema/add-deal-todo-mail-proof.sql) keeps each original quote and playbook revision separate from shared progress. A partner needs access to the source mailbox and the message must still be filed on that deal. Roll out in this order: apply the migration, upgrade Studio and let its running mail jobs finish, then switch the Engine. An earlier Studio run that overlaps the new Engine treats the Engine's HTTP 400 as accepted, clears its pending result and marks the message routed without saving anything. Roll back in the reverse order: the Engine first, then Studio. Each result identifies the filed message and the current step revision. The Engine rejects a missing or mismatched source, and result text that repeats the quote. Studio keeps a result the Engine refuses for its shape and classifies the email again when its saved result predates the source fields. Earlier results stay available without an invented quote.

### Deal plan

The plan separates historical phase dates, partner-confirmed dates and computed expectations. Compute expected dates from evidence and current assumptions. A partner's override is a promise or an explicit working date. Changing assumptions can change or remove a forecast without disturbing recorded commitments. Distinguish due dates that a partner owns from comparative durations used to reason about pacing.

### Open a client website

The partner approves the exact structured website revision before it appears in the signed-in client portal. An HTML-only Doc preview stays private. A later working edit requires fresh approval to publish. [Client portal on Deals](screens/deals.md#client-portal)

## Markets and territories

A property has a recorded market. A named market groups counties, so compare market terms on properties in those counties. A territory describes where a vendor can provide service and can span several places. A comparable comes from an evidenced transaction and retains its own geography. Service coverage does not relocate properties, and nearby evidence is not a transaction in the subject's market.

Use recorded property geography and reviewed closing evidence for what each can establish. A mailing city can differ from the municipality. Keep the closing town's source explicit. If a deal has more than one property, a partner can confirm the exact property that belongs to an outcome before it contributes to a comparison.

Brokerage coverage can be described by sets of geographic pieces. Unmapped and outside the named markets are distinct from no service coverage. Consult [market-term reads](../engine/deals/market-terms.ts) and [the territory drawing](database/tables/viewpoint-vendors-territories.md) for the concrete relationships.

[Party county](../schema/add-party-county.sql), [Backfill party counties](../schema/backfill-party-counties.sql), [Seed census counties](../schema/seed-census-counties.sql), [Propose party county ontology](../schema/propose-party-county-ontology.sql), [Approve party county ontology](../schema/approve-party-county-ontology.sql), [Match vendor territories](../schema/match-vendor-territories.sql).

## Vendors

A vendor's category says what they do. Stage describes progression in the relationship, relationship strength describes the evidence of familiarity, disposition describes the partner's judgment about working with them, and target describes desired attention. Each can change independently. Being asked to help on a deal or introduced to a client is not by itself evidence that the vendor was hired.

### Who knows whom

A recorded connection means the parties know each other. Someone who may introduce them is a possible route. An introduction records that a specific person brought the parties together. Keep the introducing person when known, preserve a genuinely unknown maker, and distinguish that history from current deal assignment. Approving an introduction email does not silently change the vendor's relationship assessment.

[Introduction job](../schema/add-introduction-job.sql), [Doc vendor outreach](../schema/add-doc-vendor-outreach.sql).

### Corporate vendor directory

The company's corporate directory is a separate source from the partners' vendor roster. A listed firm is not automatically a brokerage relationship. Preserve its corporate provenance and use a reviewed identity match when a partner connects a listed firm with their own vendor. [Vendor screen](screens/vendors.md)

[Corporate vendors](../schema/add-corporate-vendors.sql), [Copy corporate vendors](../schema/copy-corporate-vendors.sql).

## Leads and clients

A lead is actionable evidence of a possible client. A recognized sender or likely identity helps triage the message, but alone does not establish the person's identity or authority to create a client. Research can propose a match and explain the evidence. The partner decides whether to claim the work and confirm a client. A conversion keeps the history that explains why it happened.

Distinguish contactability, reachability and intent. A phone number can be unusable, a first contact may be an attempt, and an inbound notice may contain only incomplete evidence. A contact hold belongs to the party regardless of the route used to reach them.

[Lead documents](../schema/add-lead-documents.sql).

Apply the [weekly opportunities migration](../schema/add-weekly-opportunities.sql) before releasing the Engine opportunity routes on an existing database. A qualification based on email stays visible only while the reader can open its mailbox copy.

### Prospects and the Monday review

A prospect is work the partners may choose to pursue before there is an engagement. Shared visibility allows either partner to see it. Claiming it establishes responsibility. Conversion opens a deal and preserves the prospect's history. Flagging changes attention. Dropping records a decision with its reason and allows revival of the same identity where appropriate.

Monday review describes the work of the whole review week. Work considered that week stays in the review even if it closes, is lost or is dropped during the week. The reviewed mark represents the partners' shared pass. Opening a record for context should return the partner to that same review, rather than silently moving them to a different week or scope.

### Copying today's client research and practice types

The source of a historical practice label can matter when reviewing classification. See the [practice-type migration](../schema/add-client-practice-types.sql) and [approved ontology publication](../schema/approve-client-practice-types.sql) for the label transition.

## Leases and options

The lease is the tenant's contract for the property. Its brokerage deal is the work that negotiated it, if any. An externally negotiated lease still belongs in the lease record. A renewal is its own deal linked to the prior lease, and can have a successor tenant. The old agreement and its negotiation remain separate from the new lease.

A signed amendment or correction links to the exact lease version and source. Preserve the prior version. An option belongs to the version whose terms support it, including a notice retained by an amendment before the amendment date. Lease start, delivery, rent start, option notice and expiration are separate business events. Do not infer an unknown execution or commencement date from the number of months.

Record rent and NNN in annual dollars per square foot, tenant improvement allowance per square foot and escalation as an annual percent where that is the form of the signed terms. Keep the precise clause when the convention cannot express it.

<a name="L2124"></a>

### Critical dates

A filed deal PDF can propose fixed dates before a partner saves an offer or lease. Estimates and relative deadlines stay in the source for review. Confirmation is the partner's decision that the date is applicable and should be acted on. Preserve the source, including the exact version that establishes an option deadline. Calendar can show labeled proposals. Confirmed-only reminders are for commitments the partner has reviewed. The owner can reject a duplicate or a date that does not apply to a renewal.

An amendment proposes dates from its own version. An earlier confirmed date keeps its confirmation and source document. [Live capture records](../schema/add-live-capture-records.sql) · [Document date migration](../schema/add-document-critical-dates.sql) · [Contract date warnings](../schema/add-contract-date-warnings.sql)

## Space needs, suites and building owners

A space need expresses what a client is looking for, including range, timing and location. A suite is inventory in a building. An area requirement is not evidence a suite exists or is available. Keep the suite's own identity, floor or designation even where a building has several similar suites. The building owner, a speaker who represents the owner and an assigned vendor need separate links. Use the original listing or communication to support that attribution.

## Offer and tour reports from email

[Deal mail changes](../schema/add-deal-mail-change.sql) retain the filed email, exact quote, reported terms or ordered stops, comparison snapshot and resulting record or partner decision. The same report on the same email replays across mailboxes. Another message confirming the same record retains its own evidence. An offer comparison uses the same property, party and Chicago day. A tour comparison uses the planned date. Different reports stay pending for review in [Deals](screens/deals.md#overview).

## Tours as meetings

A planned tour outlines a potential visit and its stops. A visit the partners actually made is activity. An Outlook appointment is calendar evidence and can be shared by both partners. Keep a planned stop distinct from an observed visit and a confirmed meeting. A past meeting or tour can be reviewed for its outcome, not marked overdue merely because its date passed. When Outlook moves a meeting, the partner’s attendance confirmation remains tied to the same occurrence. [Calendar occurrences](database/tables/viewpoint-home-calendar.md#calendar-occurrence)

## Marketing

Standard posts with passing checks enter the review window ready to publish. Video, unapproved templates, rotation overrides and unresolved quality warnings require a partner to approve the exact text version. The Campaign Book holds the template sources, and the knowledge store holds approved marketing guidance and lessons.

Before moving an account's publishing cut-over, cancel any live posts that would change publishers. Keep the brokerage's brand terms in reviewed SQL outside this repository. [Direct publishing drawing](marketing-direct-publishing/README.md) · [Database migration](../schema/add-direct-publishing.sql)

Paid ads pin a published Facebook post's creative and require an account partner's approval before launch. The owner sets the monthly spend ceiling through reviewed SQL. [Paid ads drawing](marketing-paid-ads/README.md) · [Database migration](../schema/add-paid-ads.sql)

Compare post observations at seven days after publication so older posts do not win simply because they had longer to accumulate activity. Preserve the measurement date and publisher definitions. A channel may omit a measurement, report it too late for comparison, or hide it because of its own policy. Keep the reason with the observation. A measured zero is useful evidence. Missing is never zero.

## Commissions

Record installment invoices and receipts as they occur. Record the commission gross once it is known. A fee counts as fully received once the recorded installments cover the gross and each has a receipt. Preserve the terms that establish entitlement and the invoice or receipt that establishes what happened.

The other partner receives a share of the whole fee. Outside shares, including referrals, reduce what the closer splits with their brokerage. If the combined shares exceed the fee, keep the split pending until the partners resolve the conflict.

Open and reopened deals project as the next close from the live ladders. Closing a deal (or recording its commission row while already closed) freezes its partner and brokerage ladder rates onto the commission row, while keeping manual overrides distinct and untouched; reopening clears both frozen rates so a later close computes fresh. Frozen rates insulate closed deals from ladder edits, later closings and earlier deals reopening. When recorded gross on an earlier currently-closed deal is entered, corrected or removed, the database recomputes only the brokerage split rate (`closed_agent_share`, since `closed_closing_share` depends only on deal count) for that closer's later currently-closed deals using the brokerage split ladder as it stands at the time of the correction. The deal that reaches a new brokerage tier keeps its previous rate. An unset threshold has no effect. Estimates show projected dollars but add nothing to closed volume. Invoices show the signed-in partner's deal total only when the gross and brokerage terms yield an amount for every party.

Each partner's lifetime ladder counts deals that are currently closed. A deal takes its place when its current closed period starts. Later invoice entries and undos that leave the deal closed keep that place. A reopened deal drops out of the count and takes a new place if it closes again. Deals with the same close time sort by deal ID.

A won deal imported as Invoiced takes its place at midnight Central on its recorded closing day. A lost import or an import with a missing closing day cannot establish a closed period this way. Undoing an invoice restores Invoiced when that was the imported board phase at the time of the prior event, even if the recorded event named an earlier phase. A later move outside Closed and Invoiced ends the imported period.

On existing databases, apply the invoice occurrence migration, the commission order migration, the invoiced import migration, the [brokerage split migration](../schema/add-commission-brokerage-split.sql), the [commission fee rate migration](../schema/add-commission-fee-rate.sql), then the [closed commission shares migration](../schema/add-commission-closed-shares.sql). Open deals read live ladders; closed deals read manual overrides first, then their frozen rates. [Invoice occurrence migration](../schema/add-deal-invoice-occurrence.sql) · [Commission order migration](../schema/stabilize-commission-order.sql) · [Invoiced import migration](../schema/count-invoiced-imports-in-commission-order.sql)

### Invoices found in email

An email or attachment is evidence of an invoice; that evidence does not prove payment. File it against the exact deal and payment only when identifiable. Automatic matching requires exactly one installment with the mail date or with no invoice day. Let a partner settle ambiguity and keep the source visible. Keep missing amounts distinct from zero, and show known partial totals as partial. Close dates, invoice trigger dates, sent dates and received dates describe different events. [Invoices screen](screens/invoices.md) · [Invoice occurrence migration](../schema/add-deal-invoice-occurrence.sql)

A payment receipt email dates the one unpaid installment it matches, or creates a paid installment for an imported invoice. An undone receipt stays recorded and is never applied again. Removing an installment or clearing its received date undoes its receipts. Removing an installment also detaches its undone invoice emails, which keep their deal and history. Apply the [payment receipt undo migration](../schema/add-payment-receipt-undo.sql) before deploying code that edits installments or undoes receipts.

## Activity, emails and next steps

Activity records what happened, including attempted contacts. The same event can concern several records. An actionable next step says who should do what. It stays distinct from both an activity summary and a decision to approve a proposal. An ordinary deal step and a call follow-up represent separate work. A meeting follow-up has the identity of the meeting occurrence that created it.

Apply the mailed letter migration before deploying code that records mailed outreach. [Mailed letter migration](../schema/add-activity-mail-kind.sql)

### 18. Next steps

Moving, holding, completing and replacing a step have different meanings. Holding leaves work owned and open. Completion records an outcome where the partner has one. Strict Undo must respect the version the partner saw. A repeated request for the same completed save should recover the original result. A step drawn from email keeps who owes the action: the partner owes it when the mail asked them or they promised it, and the partner follows up when someone else owes it. Only a partner changes that purpose, and repeats and email settlement carry it forward. [Next-step implementation](../engine/next-steps.ts)

[Deal next step kinds](../schema/add-deal-next-step-kinds.sql), [Backfill deal next step kinds](../schema/backfill-deal-next-step-kinds.sql), [Next step repeat](../schema/add-next-step-repeat.sql), [Deal step completion outcome](../schema/add-deal-step-completion-outcome.sql), [Call review step merge](../schema/add-call-review-step-merge.sql), [Mail task purpose](../schema/add-mail-task-purpose.sql). Apply the mail task purpose after the repeat, completion outcome and email settlement migrations.

Apply the deal next date upgrade as the view owner on existing databases. In a historical replay, apply it after the call read and step-kind migrations. [Deal next date upgrade](../schema/optimize-deal-next-date.sql)

### Native deal call capture

A call can record an attempt, a reached conversation and an outcome supported by the capture. Preserve exact call and party identity. Partner calls are shared business activity while unfiled source evidence keeps its source authority. A consented call with a named requirements purpose can prove that step for the deal the purpose names. [Call purposes](database/tables/viewpoint-activity.md#call-purpose)

[Call capture sessions](../schema/add-call-capture-sessions.sql), [Private call log](../schema/add-private-call-log.sql), [Call read policies](../schema/add-call-read-policies.sql), [Remove call privacy](../schema/remove-call-privacy.sql).

### 19. Email and activity in

File mail when evidence ties it to a business record. The original mailbox retains the complete thread. One captured message can appear on multiple appropriate timelines. A summary is derived evidence and keeps its attribution.

[Filing directly to a Client or Lead](../schema/add-party-mail-filing.sql) shares that message on the record with both partners. It preserves existing deal links and records the role chosen at filing time, even if the lead later becomes a client. Access to the original mailbox, thread, attachments and drafts stays private.

When both mailboxes receive a message, only the partner whose copy triggered the [automatic filing](../schema/add-doc-handled-mail.sql) can undo it. Later decisions and work that depends on the filing take precedence.

[Deal filing reason](../schema/add-deal-filing-reason.sql), [Queue email filing](../schema/add-queue-email-filing.sql), [Queue email summary](../schema/add-queue-email-summary.sql), [Updates filing checks](../schema/add-updates-filing-checks.sql).

### 20. Attachments upload and open

An attachment's original message and exact document version establish its provenance. A filed pointer does not grant access to a mailbox or to an unrelated attachment.

### Authored text in Home email

Show the sender's authored message apart from quoted history, using evidence from the captured body. A classifier can help identify where the author's words end. It must preserve the text and its order and leave ambiguous material in the history. A clean-looking summary is not a substitute for the source.

[Email authored](../schema/add-email-authored.sql), [Email split job](../schema/add-email-split-job.sql).

<a name="L553-L561"></a>
<a name="L559"></a>

For example, an LOI counteroffer filed from email supplies evidence for a new round. The original message remains mail evidence, the round describes the counteroffer, and any next step or deal decision still needs its own authority.

### One entry for each message

Group the conversation without counting copies in multiple mailboxes as separate messages. Keep the partner's permission to read a body independent of the shared filing.

### Suggestions from mail, calls and meetings

The Engine can file decisively sourced facts while putting uncertain actions in front of a partner. A suggestion asks for a decision. It has no authority to perform the proposed save.

### 21. Suggestions stored and decided

Show the exact suggestion and source in the review. Revalidate the relevant business record when accepting it. An earlier suggestion can become stale as partners work the record.

<a name="L2458-L2459"></a>

### Open a suggestion from Home

Open the exact review rather than a generic queue. Preserve the scope to which the source and proposal belong and return the partner to their previous place.

### Mail priorities

Service urgency, explicitly assigned work and uncertain suggestions are different reasons for bringing mail to a partner's attention. Use evidence and the partner's mailbox access when projecting the queue.

### Home inbox reads for the app

Home distinguishes work the partner can act on, evidence requiring a decision, and work waiting on someone else. Show what is known even if an unrelated read fails. [Home](screens/home-inbox.md)

### Tuesday vendor focus

A private sprint records the partner’s choices. Counts use current records for that Central day so an undone step loses its credit. [Decision log](decisions.md), [migration](../schema/add-home-vendor-focus.sql).

### Saved action links

A saved link points to the exact review or record and still requires current authorization. The link alone does not confer authority to open private mail or decide an action.

## Reply drafts

Drafting text and sending mail are separate decisions. The mailbox partner reviews the exact body and recipients and has authority to approve delivery. A sent result requires actual delivery evidence. If delivery is ambiguous, keep it pending until that evidence resolves it. Drafts keep their source or explicit compose intent, including the exact document reviewed for an attachment.

A [reply rewrite](../schema/add-doc-draft-rewrite.sql) is a private preview on the mailbox owner's linked Mac. It stays out of chat history and prepaid backup. Install the [writing basis](../schema/add-doc-writing-basis.sql) before deploying Engine support for evidence-based email rewrites. The standing sweep removes previews after one day. The receipt keeps the request ID so a retry cannot recreate deleted wording.

### 22. Reply drafts and their delivery

Outbox work follows the partner's approval, including any explicit scheduled time. Maintain the distinction between the partner's approval, the job's delivery attempt and the resulting receipt.

A follow-up draft starts from deal mail in either direction that is still open after two business days. A promise binds its writer and a request binds its reader, so the draft is either the answer the partner owes or a chase of the other side. A chase waits until the day after a stated date, resolved from the day the email was sent; a vague date is asked about. An open step that already covers the action takes the place of a draft. Out-of-office replies never answer or open anything. A later answer from the other side, a later deal file, a do-not-contact hold or a parked or closed deal ends the follow-up.

[Reply draft release](../schema/add-reply-draft-release.sql), [Reply draft schedule](../schema/add-reply-draft-schedule.sql), [Reply draft doc origin](../schema/add-reply-draft-doc-origin.sql), [Failed reply drop](../schema/add-failed-reply-drop.sql), [Follow up draft job](../schema/add-follow-up-draft-job.sql).

### Open, save, or decline a reply draft from Home

Use the exact mailbox draft in the signed-in review. A different partner, including one covering the mailbox owner's Home, cannot assume reply authority from a shared deal link.

### Send a new email from Doc

A new message requires the partner to review its exact To and partner Cc addresses, text and attachments. Doc may prepare the draft. Sending is an independent action taken under mailbox authority. [Doc send review](screens/doc.md#approve-and-send)

Outside an email skill, Doc may draft a one-off email for a deal, lead or vendor it read in the turn. Its recipients must be that record's own contacts, and its attachments are files Doc found in the same turn. Approval checks each file's stored bytes and freezes them into every copy, so a file cannot change after approval.

[Doc new email](../schema/add-doc-new-email.sql), [Doc email attachments](../schema/add-doc-email-attachments.sql) and [required partner Cc](../schema/add-doc-email-partner-cc.sql).

### Draft from a company email template

Use an approved shared template as wording evidence and fill its slots with known values. Ask the partner about missing inputs before completing the draft. A draft from a template still needs the exact send review.

[Email templates](../schema/add-email-templates.sql).

## Doc conversations and turns

Doc works for the signed-in partner using that partner's plan and permissions. Private conversation history, personal preferences and a shared business record each have separate authority. A chat answer can reason about what to do. A confirmed save creates the business effect.

[Doc conversations](../schema/add-doc-conversations.sql), [Doc chat branches](../schema/add-doc-chat-branches.sql), [Doc child jobs](../schema/add-doc-child-jobs.sql).

### Private storage

Chat content and attached material remain in the owner's scope. A partner can review and share an exact read-only copy with an intended recipient. Sharing a copy does not publish the original conversation or broaden access to the underlying source records.

[Doc shared chats](../schema/add-doc-shared-chats.sql), [Doc local folder](../schema/add-doc-local-folder.sql).

### Continuity storage

Resuming work should preserve which exact record and prior result the partner was acting on. Treat evidence, private context and the next decision separately. Revising an earlier question preserves the completed branch.

[Doc continuity](../schema/add-doc-continuity.sql).

### Doc preferences

Doc judges which personal preferences apply to the task. A preference can guide the owner's work without becoming company policy or granting save or mailbox authority.

Install the [Doc memory note migration](../schema/add-doc-memory-notes.sql) before releasing the Engine. A confirmed memory note stays with its owner, including during Cover. Deleting it removes it from future claims. The original chat remains in the owner's chat history.

Install the [private draft learning tables](../schema/add-doc-preference-signal.sql) before the Engine starts recording accepted edits. They keep the partner's decisions and dated action references outside shared history. A saved reference survives the daily rewrite cleanup without retaining the instruction or wording.

Apply the [mail filing policy migration](../schema/add-doc-filing-policy-read.sql) before releasing automatic filing. **Always ask** keeps inferred deal links in review. A partner can still file explicitly.

[Doc preferences](../schema/add-doc-preferences.sql), [Approve doc preferences](../schema/approve-doc-preferences.sql).

### Doc background work

Run the [Doc loop migration](../schema/add-doc-loop.sql) with `psql -f` before enabling background detection, queueing or daily briefs. These records and their learning signals stay in the owning partner's scope during Cover.

### Email voice examples

Apply the [voice migration](../schema/add-doc-voice.sql) before enabling curation. Designate the approved curator once by partner ID in a separate private setup. Until then, partners can choose personal examples only.

Mailbox membership and a sender match cannot prove who wrote a message. The owner verifies it in Sent and writes a de-identified example. The curator reviews shared wording separately. Withdrawing a personal example leaves any published wording in place.

### Doc deal decisions

A shared filing or timeline note can support separate private messages. The deal owner reviews each audience independently. [Deal decisions](../schema/add-doc-deal-decisions.sql) keep the drafts and their evidence separate from shared history. A direct filing resolves the partner's earlier alternatives only when the email has one deal. A later suggestion remains a correction.

### Doc action approvals

A file or side effect requires a partner's approval for the exact proposed action where the surface calls for review. An approved action stays bound to the evidence and version the partner reviewed.

[Doc approval](../schema/add-doc-approval.sql), [Approve doc approval](../schema/approve-doc-approval.sql), [Doc confirmation grant](../schema/add-doc-confirmation-grant.sql).

### Model reads and links

Distinguish live records from approved guidance and from historical evidence. Use an exact source reference where available. When the evidence cannot settle a question, say what is missing. Model choice affects who answers a turn. It does not change who has authority over records, starts or saves.

[Ontology](../schema/add-ontology.sql), [Knowledge store](../schema/add-knowledge-store.sql), [Doc knowledge draft source lock](../schema/add-doc-knowledge-draft-source-lock.sql), [Knowledge shared evidence check](../schema/add-knowledge-shared-evidence-check.sql).

### Connect a Mac to Doc

The Mac uses the partner's selected plan and local tools. A connection is permission for that partner's work and jobs eligible for that plan. Revoking the link removes that authority. Follow the [setup guide](doc-harness/setup.md) for operations.

[Doc link](../schema/add-doc-link.sql), [Doc link backend](../schema/add-doc-link-backend.sql), [Doc link readiness](../schema/add-doc-link-readiness.sql), [Doc link readiness by kind](../schema/add-doc-link-readiness-by-kind.sql), [Mac runner](../scripts/doc-link.ts).

### Mail judgment jobs

Use the mailbox partner's authority and source scope for mail classification, authored-text splitting, summarization and filing judgment. The model can propose interpretations from the capture. It cannot invent source text or give another partner access to the original message.

[Doc judgment job](../schema/add-doc-judgment-job.sql).

### Model choice

Switch automatically between the partner’s providers only before the first model can start. Backup is a separate eligibility decision for waiting work. [Decision #1507](decisions.md#doc-model-choice-1507)

[Doc model choice](../schema/add-doc-model-choice.sql), [Approve doc model choice](../schema/approve-doc-model-choice.sql).

<a name="L2555"></a>

### Doc backup

Prepaid backup can answer eligible waiting work when the partner's Mac cannot take it. The boundary is whether a model run could already have started. A released Mac prompt or an initial backup request with unknown outcome may already consume the owner's plan or credits. An explicit credit refusal before the first model run is different from refusal after tools. Only the partner chooses to retry work that may have started.

[Doc turn claim](../schema/add-doc-turn-claim.sql), [Doc answered by](../schema/add-doc-answered-by.sql).

### Confirmed saves and receipts

Show the exact intended business effect and evidence before asking for confirmation. A plan can order dependent saves and expose a partial result honestly. The receipt records which actions actually landed. A retry should recover that result when attributable, with no second effect from the same approval.

[Doc save plans](../schema/add-doc-save-plans.sql).

### Live answer and Stop

Show progress as it becomes useful to the partner. Stop applies to the exact running turn. Keep the observable answer and any already confirmed effects available for review.

[Doc stop](../schema/add-doc-stop.sql).

### The next question

A follow-up can use prior context with the same access rules. A revision of one question should preserve the previously answered branch as history.

### Doc skill sessions

A skill session follows the partner's work on an exact record and can resume that work. Record the sourced result and the decision still required. Handing a result to Doc preserves record and evidence context.

[Doc deal tours](../schema/add-doc-deal-tours.sql), [Doc skill sessions](../schema/add-doc-skill-sessions.sql).

### Record skill results

Keep returned outputs attributable to their inputs. Recording a skill result does not confirm a proposed business change or mail delivery.

### Doc skill updates

Show the partner where the skill left work and how to continue. Private run context remains private when the result is associated with a shared record.

[Doc skill updates](../schema/add-doc-skill-updates.sql).

### Visual answers

Use a sourced table, chart or diagram when it explains an answer better than prose. Distinguish data and proposed terms from narrative or inferred values, and preserve a readable answer when an interactive element is unavailable.

## Global Search and Recent Activity

Search opens the exact authorized identity. Display names are discovery aids and can be shared by distinct people. Recent Activity reflects the partner's actual visits or work. [Search screen](screens/search.md)

## Territory Radar

Use the public source registry to trace a development back to its source. The Monday snapshot is shared. Each partner's watch state applies when the Engine reads that snapshot for them.

[Territory Radar database drawing](database/tables/viewpoint-territory-radar.md)
and [item location migration](../schema/add-territory-radar-location.sql).

## Change history

Keep original observations, corrections, approvals and effects attributable. An activity is evidence that something happened, while change history records how the stored representation evolved. Change identifiers are allocated before commit order is known. A lower identifier can become visible later. [Live channel](live-channel.md)

### Who did what

Credit the partner for the decision they approved, the job for its own action and the source for the fact it provided. Each answers a different question about ownership of the record.

### Filed by the assistant

Automated filing represents supported evidence that the Engine recorded. It does not stand in for a partner adjudicating an uncertain match or confirming action.

### Updates and notification settings

A shared record's activity can remain visible while notification decisions depend on the individual partner. Time-sensitive commitments, work the partner can decide later and quiet activity deserve different attention. A visit baseline acknowledges the exact authorized work represented to the viewer.

[Attention os](../schema/add-attention-os.sql), [Record seen](../schema/add-record-seen.sql), [Partner asks](../schema/add-partner-asks.sql), [Morning digest](../schema/add-morning-digest.sql), [Repair preference time zone](../schema/repair-preference-time-zone.sql).

### What every door shares

Browser sessions, registered jobs and inbound intake have separate authority. Apply access for the actor and exact record before accepting or revealing a proposed effect. [System ownership](system.md#who-owns-which-records)

[Own claude oauth](../schema/add-own-claude-oauth.sql), [Own claude proposals](../schema/add-own-claude-proposals.sql).

### Owner decisions

Consult [the decision log](decisions.md) for the rationale behind settled boundaries and the applicable [screen brief](screens/) for presentation.
