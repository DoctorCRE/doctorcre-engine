# Decisions

## Engineering

**2. Public repository.** Public visibility lets the project use the merge queue and CI. Public development requires made-up tests and source stripped of business data.

**3. GitHub tracks engineering work.** Use issues, PRs and the project board for engineering decisions. The business database belongs to the partners' brokerage work.

**7. Test real SQL on disposable PostgreSQL.** Exercise the same PostgreSQL features as production, including extensions and concurrent transactions. Use synthetic data and disposable servers. [Local check](../README.md#local-check-with-docker)

**8. Release the App and Engine together.** Select both artifacts from one tested commit. Keep the previously deployed App compatible during the Engine-first release so a partial rollout leaves a working pair. A database migration failure needs a forward fix. [Releases](system.md#releasing-the-app-and-engine)

**9. Keep brokerage reads current.** Avoid infrastructure query caching for the business database. A reader should see one coherent transaction snapshot and see a committed change on a new read.

**11. The owner authorizes changes to repository rules.** Follow CODEOWNERS and the ordinary review and merge queue. Record the owner's requested change in the governing issue. [Repository instructions](../AGENTS.md)

**Concurrent checks use separate local servers.** Per-check databases still share the server's connection and lock limits. Give concurrent builders separate disposable servers. [Local check](../README.md#local-check-with-docker)

**207. Run the Engine beside its database.** A read may use several sequential queries in one transaction, so placement near the database reduces repeated round trips. Optimize for the complete screen read.

**209. Gr8r Studio is a visual reference.** Follow the clarity of the boards, lists, calendar and file drop. Implement independently using DoctorCRE's own code. [Design principles](design-principles.md)

**211. Verify Engine changes against the actual behavior.** The repo's Foreman verifier is an owner-approved targeted skill. Use synthetic requests and report anything that requires the running deployment. [Engine verification](../.claude/skills/verify-engine/SKILL.md)

**App traffic enters the Engine's placed default door with a door key (#3629).** Cloudflare placement applies only to the default `fetch()` handler and drops `ctx.props`. The default entrypoint checks `x-doctorcre-door` against `APP_DOOR_KEY` in constant time and matches the request URL origin to `PARTNER_APP_ORIGIN`, `CLIENT_PORTAL_ORIGIN` or `MARKETING_INQUIRY_ORIGIN`, stripping the header before dispatching. Requests without the header keep using the public router except on the internal origin, and invalid keys or unmatched origins return 404 without falling through. With the `PLACED_ENGINE` binding and a configured door key, scheduled jobs and `LiveDoor` callbacks send authenticated POSTs to `INTERNAL_DOOR_ORIGIN` through the Engine's default `fetch()` handler. If the binding or key is missing, they run directly.

## Brokerage records

**People and companies stay in one list.** A single person or firm can have several roles and relationships. Keep a stable identity wherever one of those roles appears.

**Only file mail about a record.** The mailbox stays the complete record. Shared filing needs a supported association to brokerage work, with sender and message evidence preserved.

**Studio may file a clear single-deal email match.** The 2026-12-11 owner ruling supersedes Q4 for Studio routing. The router may file with verbatim evidence and confidence of at least 0.85 when no other open deal serves an external participant. A conversation already filed to one open deal may add outside participants unless an added participant is a client on a competing open deal. Partners review competing matches, and their existing suppressions stay in force.

**Not measured is a reason.** An unavailable marketing measurement explains why it is missing. A reported zero means the publisher measured zero.

**Compare posts at day seven.** Compare equal-age observations and preserve the date when the observation was made. Keep the publisher's metric meaning attached to the evidence.

**Keep history through privileges.** Grant the writer enough access to record a business change and its history without granting it ordinary update or delete access to that history. Use the restricted owner operation when approved privacy removal requires it. This distinction keeps the identity of the decision and its effect visible even when the current record has changed.

**Keep platform credentials outside business records.** Publisher and sign-in credentials are operational secrets. Preserve the fact of publication without putting sign-in secrets alongside it.

**Users are people.** A partner owns decisions and may act under sign-in. Background jobs retain their own attribution, even when processing that partner's work.

**Contact holds and external IDs belong to the party.** The same person or firm retains contact authority and external identity across lead, client and vendor contexts. A provider identifier can support a match without establishing a franchise relationship.

**A signature adds a channel, and only a partner changes the primary (2026-12-12, #2915).** Mail adds an evidenced channel beside the verified ones. A partner names the person, label and primary before a primary changes. A work number can serve several people without merging them. A personal address or number belongs to one. A merged-away ID reads as the party it merged into.

**Territories describe service coverage.** Compose territories from geographic pieces the partners can review. A vendor can serve several markets without having a property or practice located in each. A territory expresses the offer of service, a market names a place for brokerage work, and a transaction supplies evidence about a specific property. Do not derive one from the name of another. [Markets and territories](new-database.md#markets-and-territories)

**A confirmed duplicate merge leaves one identity.** Move the relationships and remove the duplicate when they can be made coherent. If two histories conflict, let the partner settle identity before choosing what survives.

**Vendor category describes the role.** Classification explains the service offered. It may coexist with other roles on the same firm.

**Vendor disposition and target sit beside stage.** Assessment, relationship progress and desired attention answer different questions and can change independently.

**Owners may remove retained personal wording when the underlying record is removed.** Preserve audit meaning where possible while honoring the authorized removal of sensitive content.

**Record gross commission once.** Keep the gross agreement, partner allocation and evidence of payment distinct. The ladder ranks each currently closed deal from the start of its current closure. [Commission rules](new-database.md#commissions)

**Keep the partner share independent of referrals.** Only the closer splits the remaining fee with their brokerage. Use prior closed volume so a deal earns one rate even when it crosses a threshold. A deal can override either split without changing the plan. [Commission rules](new-database.md#commissions)

**Count won Invoiced imports from their recorded closing day.** Use midnight Central for the ladder. Applying or undoing an installment keeps that place until the deal reopens or is lost. [Commission rules](new-database.md#commissions)

**Use the full deal name on its board card.** The name identifies the actual deal the partner is choosing. Keep a separate compact label only where the specific surface has an approved need.

**Monday review covers the whole week.** Keep work in its review week when it closes or is dropped during that week. The review is shared by both partners and stays in place while a partner opens an individual record.

**A partner confirms researched client identity.** Research can propose a match from evidence. The partner decides whether the lead is a specific existing client or warrants a new record.

**Home email cleanup requires evidence.** Separate authored wording from quoted conversation without rewriting either. Preserve the captured message when a boundary cannot be determined confidently.

**Earn the right to be on Home.** Nothing reaches a partner's Home by default. Before admitting an extracted step or inbox item, try every disproof against the database and mail history. Disproofs include a copy on mail addressed to others, a partner-led broadcast, no open deal of that partner's for the account or contact, an ended or parked deal, a later email, document or meeting showing the work done or replaced, and a duplicate of an open step. Every mail intake run re-checks open Home items and settles proven done or canceled work with a link to its proof. The Deal Page still lists a deal's unfinished steps. (#2588)

**Synthesize and connect dots; do not itemize.** On deal cards, status briefs and touchpoints, connect related emails, notes, offers and calls into one 2-to-3-line status. It says what happened and where the deal stands. Raw notes and emails stay in the activity or evidence drawer instead of separate entries a partner must piece together.

**Activity summaries lead with the recorded outcome (2026-12-12, #2945).** Use plain English across partner views. Omit redundant property addresses and `Re:` or `Fwd:` prefixes without changing names or acronyms. Use the sender's deal or relationship role only when the record identifies both uniquely. Otherwise keep the recorded sender label. Use Central time for "today", "yesterday" and weekdays through six days ago, then give the month and day with the year if different. A plan or confirmation of availability never proves attendance. Activity, Evidence and Contacts retain verbatim subjects, bodies, timestamps and full names. [Design principles](design-principles.md#10-labels-and-wording-name-the-thing-and-skip-the-explanation)

**210. Deal and vendor calls are shared business.** Both partners can see business calls and meetings. The recorder keeps the call follow-up. Mailbox ownership continues to govern mail bodies and sending. [Call read policy migration](../schema/remove-call-privacy.sql)

**165. An automatic phase move needs its source and receipt.** Use the exact triggering activity to explain the move and keep the previous phase for Undo. A partner accepting a suggestion owns that decision. Undo depends on the exact move still being current. An invoice date is separate evidence and can make a historical closing require a different correction.

**Keep the recorded close day through later installments.** Applying or undoing another installment on an imported Invoiced deal keeps the recorded close day. A deal that reopens and closes again gets the new close day.

**A partner's correction outranks a payment receipt (#3878).** Undoing a receipt reverses only its own effect. It clears the received date, or removes the installment the receipt created. Any later partner change to that installment refuses the undo. Clearing its received date or removing it marks its receipts undone, and the nightly job never applies an undone receipt again. [Payment receipt undo migration](../schema/add-payment-receipt-undo.sql)

<a name="L330"></a>

**169. Deal activity needs recorded events.** A phase position alone does not establish when a move occurred. Activity history should show the phase changes and notes that have source evidence. [Deal Activity](screens/deals.md#activity)

**Keep the meeting occurrence on its follow-up.** Repeated processing of the same exact occurrence, deal and assignee must not create a second ordinary step. A stale observation must still be checked before reusing a step. [Next steps](new-database.md#18-next-steps) ([#1957](https://github.com/DoctorCRE/doctorcre-engine/issues/1957))

**A plan's expected dates are computed.** Display expectations as forecasts based on current evidence. Preserve recorded dates and intentional partner overrides as separate commitments. [Deal plan](new-database.md#deal-plan)

**Live towns and reviewed closing towns use different evidence.** A municipality used for a live property view does not establish the exact closing location. Keep source and confidence with the reported location.

**A partner confirms the closing property.** When the evidence points to several properties, ask the partner to identify the exact one before using the closing in comparisons.

**Scheduled mail waits for the approved instant.** The mailbox owner reviews the exact words, recipients, attachments and local send time before approving. Keep uncertainty about delivery visible. [Reply drafts](new-database.md#reply-drafts)

**Corporate firms sit outside the local vendor roster.** Directory firms are relationships to explore. Show the partners' network first and label corporate sourcing, which alone does not qualify a firm as a partner vendor. [Corporate vendor directory](new-database.md#corporate-vendor-directory)

**Workflow gates advise the partner.** Show missing proof and ask for a reason at the phase decision. A partner can proceed with open proof. Shared workflow guidance and actual deal progress remain distinct. [Deal workflow playbook](screens/deals.md#deal-workflow-playbook)

**An email reports progress.** Show the filed message separately from a partner’s confirmation. Keep the original completion and any partner edits, skips or corrections when later mail arrives. [Deal workflow playbook](screens/deals.md#deal-workflow-playbook)

**A deal's origin is one saved answer, and only a referral earns credit (2026-12-24, #4350).** A partner answers how each deal arrived. A source is credited only while the answer is a referral and still names the deal's current client. A client's recorded referrer and a vendor's introductions are evidence to confirm, so credit counts start low and grow as partners answer. Existing deals were not backfilled. If a cited introduction is moved or changed so it no longer matches, the referral keeps its credit and loses the citation. [Deal team migration](../schema/add-relationships-deal-team.sql)

**A service seat follows the deal's current client (2026-12-24, #4350).** The client's answer and the names offered belong to the client who was asked. A new client opens the question again and keeps the earlier answers as history. Offering names is not an introduction, and choosing a provider does not change how the deal arrived. [Deal team migration](../schema/add-relationships-deal-team.sql)

**Partners share exact relationship counts and contact evidence (2026-12-24, #4350).** The owner ruled that Joe and Dell each see exact counts and the date, direction and number of contacts from both mailboxes. Mail bodies stay with the mailbox owner. Client portal roles get no access.

**An introduction ask lives on an ordinary Home step (2026-12-24, #4354).** Ending the step anywhere closes the ask. Reopening the step leaves the ask closed. Record the introduction once it happens. [Introductions migration](../schema/add-relationships-introductions.sql)

**Leave to use a name stays with the partner who received it (2026-12-24, #4354).** The expiry day is the first day the partner can no longer use the name. Using or withdrawing the permission ends it. [Introductions migration](../schema/add-relationships-introductions.sql)

**Either partner reviews an introduction found in either mailbox (2026-12-24, #4354).** Under the owner's ruling, both read a finished introduction finding and its quote. Every other mail judgment stays with the mailbox owner. A dismissal belongs to the email and the people in it, so a later job cannot bring it back. [Introductions migration](../schema/add-relationships-introductions.sql)

**Silence about a source is never a conclusion (2026-12-24, #4356).** Referrals shows the last contact on record. A vendor known outside recorded calls and mail is marked off the system, which replaces that wording and never creates a Home step. [Referrals migration](../schema/add-relationships-referrals.sql)

**After a call, a partner saves only what was said (2026-12-24, #4356).** A deal's opening and its closing are each thanked once. A source has one current answer about each person or firm, and it creates no introduction, lead stage, vendor level or credit. [Referrals migration](../schema/add-relationships-referrals.sql)

**Coverage and the origin review never save a guess (2026-12-24, #4356).** Leaving a person or firm out of Coverage changes nothing on a record. Skipping a deal in the origin review leaves it unanswered. **Don't know** counts as answered and never as resolved.

## Home Desk and Memo

**Lead selection keeps the queue order.** A higher-priority move can open farther down the list, so partners can keep scanning moves in the same order.

**Compose Doc's read on the device.** Both views summarize the loaded moves and meetings directly from the existing Home reads.

**Use one phone detail sheet.** Desk and Memo both open the same sheet to keep the move actions within reach.

**Keep both Desk work areas when Doc docks.** The workbench gives up its outer space first. At narrow desktop widths the queue has a 300 px floor and the card reflows.

**Give the Home work areas the space below the Day Ribbon.** Schedule fills the ribbon through Calendar, with space for a Doc watch when it needs attention. The queue and workbench sit directly below. All includes outreach drafts in Today, and Leads shows only outreach drafts. Read Territory Radar on its dedicated page. [#3293](https://github.com/DoctorCRE/doctorcre-engine/issues/3293)

## Sign-in, live and Doc

**One partner per browser context.** Keep the sign-in on the App origin and let the Engine check eligibility. Use separate browser profiles or a private window for separate partner sessions. [Sign-in](sign-in.md)

**A Home note authorizes one internal change to one revision.** A partner may leave a card before Doc finishes. The Engine rechecks access and the selected item before it acts. Doc may edit the partner's open step, defer a reminder, dismiss an obsolete suggestion, manage a private watch or keep private guidance. Only an explicit request can add the partner's exact words to a shared record. Sending, filing, publication and approval stay separate. A mixed request waits for review. Continuing in Ask Doc grants no background authority. [Home card notes](screens/doc.md#leave-a-note-on-home)

**195. Doc uses the partner's own plan first.** Use the selected provider on the partner's authorized Mac and eligible prepaid backup only within the dispatch boundary. Jobs do not gain a right to use another partner's plan.

**197. A personal Mac controls its Doc tools.** Use the approved Doc link tools without loading unrelated managed Claude Code settings. A laptop setup that cannot establish its configuration needs the partner's attention. [Doc link setup](doc-harness/setup.md)

**204. Backup protects the model-start boundary.** Waiting work can fall back within the grace rules. Once a prompt grant or backup request could have started a run, leave Retry to the partner. An explicit pre-run credit refusal is distinct from failure after the model uses tools. [Doc backup](new-database.md#doc-backup)

**217. Run the Doc link on the always-on Studio for the partner whose laptop sleeps.** A managed deny-only Claude Code file is allowed on that Studio because it can only reduce access. Other settings, hooks or managed tools would change what the partner authorized for the Doc runner. [Mac setup](doc-harness/setup.md)

**218. Each partner chooses which model answers.** A partner can choose a first provider and a fallback on their own plan. The runner can move to the fallback before the first model starts, while a failure after the start leaves Retry to the partner. A separate second opinion can run by request. [Doc model choice](#doc-model-choice-1507)

**219. Doc uses the partner's approved local tools.** Personal tooling can supply an answer for private chat. Engine approval still governs lasting saves. Keep the local runner's tool and filesystem authority confined to the selected work.

**220. Use a visual when it answers better.** A table, chart or diagram should show the evidence and limitations needed to understand it. Keep the answer readable without the interactive element.

**221. Use one Durable Object for the live channel.** Centralize connection and audience routing so every tab does not poll the business database. Use the channel for invalidation and the authorized ordinary read for content. [Live channel](live-channel.md)

<a name="L430"></a>

**222. Change IDs do not establish commit order.** A lower ID can commit after a higher ID. The live channel orders its own invalidations. A record visit acknowledges exact authorized changes represented to the viewer. [Where notices come from](live-channel.md#where-notices-come-from)

**Doc reads approved playbooks and guidance from the database.** Keep shared approved revisions and their sources available to the partners and their assistants. A private chat impression does not become company guidance.

**Doc distinguishes a search match from a detail read.** A search match can identify a candidate. For a selected deal update, comparison or one-off outreach, require the current details of each subject. Validate the exact proposed targets against the cited records before showing the partner a change. A correction has the original claim's permissions and budget. [Doc evidence and corrections](doc-harness/tools.md#evidence-and-corrections)

**One ontology links brokerage concepts to evidence.** Use common definitions for Doc, screens and jobs. Keep exact source citations and approval attached to the revision from which an assertion is made. [Ontology drawing](ontology/model.md)

### Doc model choice (#1507)

234\. **Doc's model choice keeps the start boundary and publishes approved definitions (2026-11-28).** The owner approved keeping the explicit Codex setup command and switching automatically to the second chat provider only before the first model starts. Once a turn starts, a failure leaves Retry and the next claim begins with fresh evidence. A schema migration proposes technical catalog revisions and a separate approval file approves those exact revisions and publishes them as the approving partner. Run the approval file after that partner signs off on both file hashes. [Model choice](new-database.md#model-choice) (#1507).

### Personal preferences and shared authority

**Doc judges whether a preference applies.** Personal preferences guide judgment. They do not supply missing evidence, override current approval or become instructions for the other partner.

**251. Both partners can connect their own Claude.** Use App OAuth consent and each partner's own access. The connector can show app-visible records and propose supported saves. The owning partner confirms the exact save in the App. [Own Claude](own-claude.md)

**Share filed email within App authority.** Partners may read a shared filed body when their App access permits it. Access to the shared record does not grant access to unrelated mailbox content or authority to edit or send a draft.

**Company email templates keep unresolved slots visible.** Use approved template wording and exact evidence for each fill. Ask for a value when the evidence does not identify one. Template text comes from private company files and stays out of the public repo. [Doc templates](screens/doc.md#use-company-knowledge-and-templates)

**Open-diagram is an optional local tool.** Doc can use it on the partner's Mac. A missing tool does not block ordinary chat. The partner chooses whether to approve any lasting artifact effect.

**Doc uses approved brokerage knowledge and company templates.** Keep current guidance distinct from a historical lesson. Preview generated artifacts privately and preserve their exact sources through approval. [Knowledge](screens/knowledge.md)

**A partner can propose or approve shared Knowledge from Doc.** Approval applies to the reviewed revision. A source attached to shared Knowledge must be accessible to both partners. A historical lesson does not silently replace approved guidance.

**Say what matters in the fewest possible words (2026-12-10, #2687).** Every task, next step, note, touchpoint summary, status line, and UI label uses the fewest words possible while keeping concrete facts (object, numbers, deadline, why). Drop implied filler grammar; verbatim emails and full notes stay intact in Activity and evidence. [Design principles](design-principles.md#10-labels-and-wording-name-the-thing-and-skip-the-explanation)

**Review conflicting mail on a deal (#2779).** The same calendar day can contain several counteroffers or tour routes. Preserve the source for each report and hold changes and reported acceptances for a partner to verify. Recording a report grants no authority to negotiate or send. [Deals](screens/deals.md#overview)

### Lead management Batch 2

**Accept local mail-server checks for outreach by default (2026-12-13, #4463).** `allow_mx_only` defaults to `true`, so a `local-mx` result of `mx_ok` can qualify. Set `allow_mx_only` to `false` to require paid verification.

**Start with one sending mailbox.** Keep Joe's Studio outbox active for the first week. Both partners can prepare batches and hold recipients. Dell can enable his own Studio outbox after the first week.

**A partner's saved wording replaces a drafted touch (2026-12-14, #3273).** Drafts are filled from the campaign templates when read. Wording a partner saves for a touch is kept per enrollment and used in place of the template text in the preview, its fingerprint and the queued send. It is trimmed of leading and trailing spaces and otherwise kept as typed, and Home shows it unchanged. [Home](screens/home-inbox.md)

**Check Florida formations each business morning.** Run Sunbiz capture at 7 a.m. Central from Monday through Saturday alongside practice website enrichment and enrolled mailbox checks.

**Interpret evidence once, where it enters the system.** Use explicit records and exact calculations whenever they answer the question. Interpret free text in an authorized background job and keep the source revision and supporting passage. A missing match never proves absence, completion, consent or a change. Reads show current permitted results and keep unresolved work visible. A partner's correction governs the same decision across reprocessing. New evidence can raise a new question without overwriting the prior decision. Keep private replay cases outside the public repository and test the failure with invented examples.

**Weekly call week (#3569).** A call covers the previous wrap through its own wrap. The first call starts seven Central calendar days before its wrap. Each call is labeled by its Monday, and a late upload joins the selected call. [Approved drawing](https://github.com/DoctorCRE/doctorcre-engine/issues/3569)

**Weekly call consent and retention (#3569).** Everyone on the call agrees before a recording or import starts, and the screen shows when it expires. The Mac transcribes locally. Raw media and unfiled transcripts expire after seven days. Confirmed excerpts stay as shared deal notes.

**Weekly update edits stay within verified facts (#3569).** Partners and Doc may change tone and length using safe wording for facts already verified. A sentence without a verified fact is checked or removed before a weekly draft saves.

**Review weekly opportunities together (#3346).** Use one Central week review that remains available after the shared marks are saved. A confirmed reminder can return early on new practice-linked evidence relevant to its action. Credit follows the dated evidence through signed representation and received fees. Competing origins stay unknown. [Approved drawing](weekly-opportunities/README.md)

**Keep Tuesday vendor choices private (#3449).** The partner hosts each proposed meeting solo. Home computes candidates from current evidence and stores only explicit partner choices in an additive table. Row security binds access to the direct partner, and the Engine can update only the choice column to advance an exit to a wrap. [Migration](../schema/add-home-vendor-focus.sql)

**Catch up missed contract date warnings before their due date (#3740).** Reverses the 2026-12-01 Q23 ruling that left missed warning days unsent. When an open confirmed critical date enters a warning window late or after a missed sweep while still on or before its due date, catch up only the single most-urgent passed offset on today's Central schedule while keeping `effective_from` evaluated against the original warning day so schedule edits stay future-only. A caught-up warning scheduled within three Central days of due is urgent and suppresses the `critical-date` near-deadline fallback.

**Portal mail comes from the partner's own name (2026-12-20, #3752).** Owner ruling: a portal invite reads like it comes from Joe or Dell as part of their process. Invites, message notices and sign-in mail keep the verified portal address but show the partner's name, and sign-in mail falls back to "Client Portal" when no single partner owns the contact's deals. Wording stays generic and never says "your broker".

**Background Doc reads the email it answers (2026-12-20, #3764).** Owner ruling: unattended Doc may read the body of the email it is asked to answer. It stays tool-less. A claim carries that email's written text, recent messages in the same conversation from the partner's own mailbox, and the deal's open steps, open contract dates, recent activity, call summary and inquiry note, with the matched task guidance. The prompt treats all of that text as untrusted quoted data.

**Show Home mail cards immediately by default and capture Outlook every 10 minutes (#3747).** Tier-2 proposals and reply drafts still record an `attention_release_assignment` row, but default `release_at` to `null` (immediate Home visibility) unless the recipient explicitly opts into scheduled sweep holds (`user_preference.sweep_holds_enabled = true`). `reconcile_proposal_release()` follows the same opt-in rule on proposal ball handoff. The Studio Outlook intake LaunchAgent runs at login and every tenth minute around the clock (`RunAtLoad` and a `StartCalendarInterval` schedule, so a wake from sleep catches up at once, #3932) behind its exclusive lock file. [Migration](../schema/add-sweep-holds-opt-in.sql)

**Hold cold-outreach follow-ups until threaded sending exists (2026-12-20, #3774).** Owner ruling: cold-outreach follow-ups must reply in the same chain as the previous outreach, never send as a fresh email. Only Touch 1 (`step_order = 1`) may leave `GET /jobs/lead-outreach/due` as a new message; later steps stay `queued` with their scheduled time preserved until threaded reply sending is in place. [Leads](screens/leads.md)

**Cold follow-ups go 14 and 30 days after Touch 1, and each sent touch keeps its Message-ID (2026-12-20, #3788).** Owner ruling: the first cold-outreach follow-up goes 14 days after Touch 1, the second 30 days after, then the sequence stops. The migration raises shorter step 2 and step 3 delays to 14 and 30, keeps longer ones a partner set, and moves each queued follow-up to the first weekday on or after its new day, at the same Central time. Each `sent` receipt stores the touch's Message-ID in `lead_outreach_send.sent_message_id`, bare like `email.message_id`, so a threaded follow-up can reply to it. Older senders may omit it. Follow-ups stay held as #3774 set. [Migration](../schema/add-outreach-followup-prep.sql)

**First-time senders appear as one quiet daily line on Home (2026-12-20, #3770).** Owner Decision 4 revises **Only file mail about a record** and **Earn the right to be on Home**. Both keep their intent. Mail from a sender no record knows is still filed against nothing and never raises a Home card, badge or alert. Its mailbox owner alone keeps a private row with the sender, subject, a 280-character preview and the received time. Home shows one line a day, "N emails from new senders today", counting what capture recorded in that Central day. The line opens a list where the partner can start a lead or mark the email Not ours. Not ours stays off the line for that sender's later mail in the same mailbox. A started lead takes the sender's address, so later mail files normally. Bulk mail stays refused, and so does mail that does not name the partner in To or Cc. No model call decides it. Mail captured before this change is not backfilled.

**Freeze commission split rates at deal close (#3769).** Closing a deal freezes its ladder rates into `commission.closed_closing_share` and `commission.closed_agent_share` in the same transaction; manual overrides (`closing_share`, `agent_share`) still win on read and stay untouched across close and reopen, and reopening clears both frozen columns so a later close computes fresh. Frozen rates protect closed deals from ladder edits, later closings and earlier deals reopening, while entering, correcting or removing recorded `gross` on an earlier currently-closed deal recomputes `closed_agent_share` (the only rate that depends on prior closed volume; `closed_closing_share` depends only on closed deal count) for that closer's later currently-closed deals in the same transaction. That recompute reads the brokerage split ladder as it stands at the time of the correction. [Commission rules](new-database.md#commissions) · [Migration](../schema/add-commission-closed-shares.sql)

**Publish passing unapproved marketing posts unless a partner objects, and never publish quality- or AI-flagged posts (2026-12-20, #3766).** Owner ruling: "January posts go out unless he objects. An unapproved post publishes at its time. It is no longer cancelled." Follow-up ruling: "Flagged posts should be rewritten bc they didn't pass the check obviously. Never settle for a post that is flagged for quality or ai." `post_flagged_never_scheduled` replaces `post_approved_before_scheduled`, refusing `scheduled`, `publishing`, or `published` whenever `quality_warning` or `ai_detector_warning` is in `approval_reasons`, approved or not, and `POST .../approval` refuses `409 quality_flagged`. A post carrying only non-quality reasons (`new_template`, `video`, `rotation_override`) or no reasons publishes at its scheduled time unless a partner pauses it, requests an image revision, or cancels it; `review_close` promotes unheld non-flagged drafts to `scheduled` with `no_response` at window close instead of pausing or cancelling. `approval_reasons` and generated `approval_mode` keep their columns; `post_checked_before_auto` stays gated on `auto_window`; Studio writer rewrites and banked-post checks follow in #3772. [Migration](../schema/publish-unapproved-marketing-posts.sql)

**Never queue a marketing post flagged for quality or AI writing (2026-12-20, #3772).** Owner ruling: "Flagged posts should be rewritten bc they didn't pass the check obviously. Never settle for a post that is flagged for quality or ai". The Studio gives each slot two ideas of three attempts each and queues only a post whose checks all pass. A slot that cannot pass is saved and cancelled at once with its findings as the reason. Plan drafts and older flagged drafts wait until the revisions job's recheck replaces or cancels them through intake. [Studio marketing](../studio/marketing/README.md#recheck-flagged-drafts)

**Doc marks unambiguous playbook steps done under Doc handled with Undo, and completed workflow steps tick the playbook (2026-12-20, #3798).** Completing an open deal next step now ticks `deal_todo_progress` for any accepted `workflow_step` proposal linked by `proposal.id` or `proposal.merged_step_id` without overwriting existing completions or skips. Background `doc_work` can record unambiguous applicable playbook completions via `write_auto_deal_todo_result` and `doc_handled_playbook_step`, shown under `GET /handled?view=updates` with one-tap Undo (`POST /handled/undo`) that clears the step when untouched or refuses `409 version_conflict` after partner edits. [Migration](../schema/add-doc-acts-playbook.sql)

**Background Doc drafts cold-outreach follow-ups fresh from practice facts and Touch 1 (2026-12-20, #3812).** Owner ruling 8: Touch 2 (14d) and Touch 3 (30d) cold follow-ups are drafted fresh by background Doc (`outreach_followup_draft`) within 3 days of `scheduled_for` once prior touches are sent, using stored practice facts and the actual prior sent touch(es). Validated copy updates only queued, un-personalized `step_order > 1` rows owned by the partner (`subject`, `body`, recomputed `body_sha256`, `personalized_at = now()`), rejecting placeholders, over-length text, and brokerage conflation. All `step_order > 1` sends remain held in `dueOutreach` until threaded Outlook reply sending lands (#3768), and follow-up release also requires `personalized_at is not null` so static templates can never slip through once threading turns on. [Migration](../schema/add-outreach-followup-doc.sql)

**A partner's "Not mine" stays remembered as an undoable exclusion rule (2026-12-20, #3853).** Dropping a Home card can save a `doc_exclusion_rule` for its sender address, sender domain or deal in the same transaction as the drop; Settings can also hold kind-of-work rules. Background Doc event admission records a matching occurrence without work, so it never reaches that partner's queue and counts once against each rule that matched; the other partner's queue is untouched, and partner-started work (deal notes, weekly call and update) is never excluded. Undo revokes the rule for new occurrences. [Migration](../schema/add-doc-exclusion-rules.sql)

**Doc fills a deal's empty kind, reason, market or closed value from clear evidence under Doc handled with Undo (2026-12-21, #3868).** Background `doc_work` gets `missing_deal_facts`, the valid choices and a filed document's extracted text when the link sends `Doc-Work-Deal-Facts-Context: 1`; only such a claim asks for `deal_fact_fills`, and only for the claim's own deal. They go through `write_auto_deal_fact`, which locks the deal and fills only a field that is still empty: a partner's value is always kept. Each fill is a `doc_handled_deal_fact` row shown under `GET /handled?view=updates&deal_facts=1`, which App tabs before #3868 never send. Undo empties the field only while it still holds Doc's value and Doc's fill is that field's latest change; after any partner edit, including a target town chosen in Doc's market and later cleared, it refuses `409 version_conflict`. Renewal is not offered because a renewal must also name the lease it renews. [Migration](../schema/add-doc-acts-deal-facts.sql)

**Doc links an outside participant a filed deal email proves, adding the contact when no record holds them, under Doc handled with Undo (2027-01-01, #4449).** Background `doc_work` offers the source email's outside people to a link that sends `Doc-Work-Deal-Contacts-Context: 1`, and only such a claim asks for `deal_contacts`. Inbound mail offers its sender, and a partner's own mail its To recipients, never a copied person. The Engine rechecks each answer against the mail: one quote must name the person, a separate sentence must state their role on the claim's own deal, and both must be newly written text. A title alone, a shared inbox, a signature that disagrees with the sender, another deal or an unproven role adds nothing. The whole message counts, not only the quotes: forwarded, quoted, conditional or second-hand words, a role that is still tentative or that anything else in the thread disputes, a second sender claiming it, two proposed roles, "the property" in a thread that names another place, a deal that is not active, and a site set aside or left unnamed on a deal with several all stay for a partner. A landlord is stored as `property_owner` and their broker as `landlord_rep`. One exact holder of the address with the same name is linked unchanged. Several holders, a different name or someone else of that name is left for a partner. Doc adds deal contacts one at a time and locks the holder before it checks them, so a simultaneous correction or a second spelling cannot slip past. A new contact gets only the phone, company and title in their own signature, and never a client status or portal access. Undo removes the link while it stands as Doc made it, then the contact and company Doc added if nobody has changed or used them. It names any record that stays, and refuses `409 version_conflict` when the link was removed or recreated or another record depends on it. Doc does not add that person to that deal again after an Undo or a partner's removal. [Evidence rules](../engine/doc-contact-evidence.ts) · [Migration](../schema/add-doc-acts-deal-contacts.sql)

**Home sets aside prompts that later facts answered as a read rule, without changing their records (2026-12-24, #4338).** Ready `doc_work` of a repeated kind (quiet deal, missing next step, unanswered email) shows only its newest result for the same record or email thread, whatever the partner decided on that newest copy. A pending reply draft or unanswered-email work leaves once either partner sends a later email addressed to the person who asked, on the thread or about the same deal (#4403); a forward or a copy does not count. A reply alone leaves the suggested next step pending. A commission or payout payment prompt leaves once every recorded installment is received and covers a recorded gross, and only when its whole text, apart from the deal's name, is a single check on that payment; a prompt with any other words stays. A quiet-deal follow-up Doc prepared before the close or invoice was recorded leaves, even when the recorded day is earlier, and one prepared later the same day stays; other work on a closed deal stays. [Rules](../engine/superseded-prompts.ts)

**Dismiss a reply draft once its partner replies, and keep one pending draft per partner and conversation (2027-01-01, #4467).** When a partner's own email first reaches their mailbox, the Engine dismisses that partner's pending drafts in the conversation addressed to the same person, from emails no later than the reply. A follow-up waits for the one person it would go to. A forward or a copy does not count, and a draft for a newer email stays. Storing a draft from any source dismisses all but the one for the newest email. Neither dismissal counts as a partner's drop reason, and Home shows both as replaced. The read rule in #4338 still hides drafts the other partner answered. [Drafts](../engine/reply-draft-store.ts)

**Keep one pending next step per deal and email thread (2027-01-01, #4448).** Doc combines multiple asks into one step. A newer suggestion on the same deal and thread withdraws the earlier pending step, even when the wording changes. Without a thread ID, the rule applies to the individual email. Linking an email to a deal automatically settles the filing questions the link answers. Home hides cards that lose their last pending action and keeps work that never had actions, including Field Notes. A new quiet spell or unanswered exchange can raise a fresh reminder.

**Home shows a suggested step once, inside the ready Doc work that proposed it (2026-12-24, #4346).** The rule follows `proposal.doc_work_id`, never wording. The ready work keeps its row because its replies reach review only after approval; the pending `next_step` leaves the Home queue, counts and Doc's read. Work that would refuse a decision, because its source changed or a part belongs to the other partner, claims nothing, and neither does work whose step carries an open partner ask. The row takes the earliest due date of the steps it claims, so an overdue step keeps its place. Dropping a Home card leaves a claimed step pending with its work. Inbox shows no Doc work, so its list still shows the suggestion while its badge keeps Home's count.
