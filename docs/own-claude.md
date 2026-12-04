# Use your own Claude for brokerage work

Both partners can connect their own Claude to read the DoctorCRE records they can see in the App and propose supported actions. The connection belongs to the consenting partner. The Engine remains responsible for brokerage authorization and the App is where the partner reviews a proposed save.

## C1 Connect

Use the App's signed-in consent flow and the matching Engine connector address. Consent applies to that partner, environment and grant. Use separate staging and production connections. The partner can revoke access from their own account. [Sign-in and connector setup](sign-in.md#connect-claude-through-the-app-origin), [OAuth migration](../schema/add-own-claude-oauth.sql)

## C2 Read

Reads keep the same record scope as the App. Cite the exact accessible record or approved knowledge revision. Distinguish a reported fact from a suggestion and ask for clarification when several accessible people, deals or payments match the description.

[Search records](../engine/search/records.ts#L119), [deal scope](../engine/deals/routes.ts#L71), [deal detail](../engine/deals/next-detail.ts#L259), [step read](../engine/deals/plan-read.ts#L126), [read transaction](../engine/next-connection.ts#L66)

### Brokerage knowledge

Use current approved guidance for the task and identify historical lessons as historical. Keep applicable dates and the exact cited sources visible. A shared knowledge revision needs sources both partners can access. A partner's private conversation and attachments do not become shared guidance by appearing in an answer. [Knowledge screen](screens/knowledge.md), [knowledge storage](../schema/add-knowledge-store.sql)

## Propose and confirm a save

A proposal gives the signed-in partner a chance to inspect the exact target, evidence and business effect before accepting it. A request through Claude alone has no save authority. A denied, expired or stale proposal needs a new decision based on current evidence. Keep the original review and explain the specific change that made it stale.

Use the normal business rules when confirming. The confirmation belongs to the partner who consented and reviewed the action. If a response is lost, show the saved result when it can be attributed to that approval. A successful proposal, confirmation or draft is not evidence of delivery of mail. [Proposal schema](../schema/add-own-claude-proposals.sql), [review and decision implementation](../engine/own-claude/decision.ts)

[Confirmation](../engine/doc-confirmation.ts#L115)

## Answered questions

### Shared records and mailbox authority

A filed email can have a shared business record and a body held within a particular mailbox. Give partners the bodies of shared filed emails they can read in the App. This scope does not authorize browsing the other partner's mailbox or acting on an owned draft. Covering a partner's work or being the deal owner does not transfer mailbox authority.

[Activity read](../engine/activity/next-read.ts#L65), [filed mail](../engine/activity/next-read.ts#L118), [mailbox thread](../engine/home-email-thread.ts#L152-L169)

Reply edits and submission stay in the exact signed-in App review for the mailbox owner. Where a proposed workflow needs Claude to prepare reply text, establish the exact mailbox source and draft-origin handoff before enabling it. The owner separately approves the exact draft and recipients for sending. [Doc confirmation](../engine/doc-confirmation.ts#L163), [reply review](../engine/reply-drafts.ts#L258)

Verify the retained reads and proposals in staging with the consenting partner. Check separately that review, grant revocation and expired or stale requests preserve the limits the partner saw during consent.
