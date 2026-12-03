# Owner decisions

The owner approved Q1–Q7 as recommended on 2026-11-28. Q8 through Q16 record the owner's responses to questions 1 through 9 in the [pinned recommendations](https://github.com/DoctorCRE/doctorcre-plans/blob/033b88fa928bcb4a199f6ae46166a6510dab0046/wip/doc-harness-batch/questions.md).

## Earlier rulings

- Approvals happen in Ask Doc. A typed, revocable standing grant covers later actions of the same approved kind and scope. [F6](flows.md#f6-approve-an-action)
- Keep prepaid backup eligibility and included credits. Keep purchases and auto-reload off. [F8](flows.md#f8-prepaid-backup)
- Start with personal draft length and team comparison format. Team preferences need no approval to share. [Memory](memory.md)
- Build exact-email filing after the first workflow. Start with the existing Home review. [P3](playbooks.md#p3-exact-email-filing-comes-next)

## Q1 Standing grant scope

Start with ordinary authorized Doc reads. Require a scoped grant for native file writes, command execution, and actions that send or change data outside DoctorCRE. Show the target and capability limits in the grant scope. One decision covers repeat use within scope. A live approval resumes only its exact action. After lease expiry, the engine refuses a first approval and saves no grant. The card says "Doc lost this turn; ask again". The expired action stays blocked. Replay of an earlier decision returns its saved receipt. Use a CLI's native approval interface when it can defer the decision to Doc. Route applicable actions through Doc's tools when that interface lacks coverage. Prove pre-dispatch control before enabling each covered driver action. [Q11](#q11-provider-fallback-and-retry)

## Q2 Unattended mail

Keep the existing owner-controlled `allowMailTools` switch off. Leave jobs queued when the runner cannot isolate them. These jobs read outside email and run without a partner in the chat.

## Q3 Business confirmations

Preserve the current app confirmation and send rules. A standing grant authorizes the kind of tool action. The save or send confirmation binds the exact record, text, recipients and version for one transaction.

## Q4 Loading and evidence

Query by topic only when an explicit request or trusted app context identifies the workflow. A picked record supplies the subject. Use recorded deal and practice context for scope. Ask when the needed topic or subject is ambiguous. Show the available deal activity and add projection fields only when a trace case identifies a missing fact. Reuse decision 220's structured numeric checks for visuals. Keep the existing projection and source checks in S4 and have partners judge whether prose agrees with its sources in staging. [Q13](#q13-record-selection-and-playbooks)

## Q5 Filing without a review

When the exact email has no pending filing review, show the available source and its state. Define a separate door and approval if creating a filing review is needed.

## Q6 Later tools and sessions

Pick the next workflow after exact-email filing. Calendar booking, chat attachments and new-email sending need approved contracts. Share the approved result of a record-button session on the record and keep the conversation private. [Doc sessions](../new-database.md#doc-skill-sessions)

## Q7 Preference values and team edits

Both partners may edit the shared row with the ordinary write proofs. Leave rows unset until a partner chooses. Use the approved, checked-in preference-key definitions for the allowed values and defaults. [Q9](#q9-preference-choices)

| Preference                  | Default for an unset or deleted row                                   |
| --------------------------- | --------------------------------------------------------------------- |
| Personal draft length       | **Standard**, a concise reply with enough detail to answer the email. |
| Team deal comparison format | **Side-by-side table**, with one column per deal.                     |

## Q8 Approval for shared definitions

Approved as recommended on 2026-11-28. For the first technical catalog additions, use one SQL file to propose the definitions and an `approve-*.sql` file to approve the exact revisions and publish the successor. Run the approval file only after the coordinator matches the owner's recorded approval to that file and those versions. Record the approving partner and stamp the approval as Joe only when Joe approved it. Keep the first publication and its historical links intact. Use made-up data to prove the process while exact-version approval is pending. Give partners an approval screen before routine changes to shared business meanings. [Ontology delivery](../ontology/delivery.md#approve-successor-definitions)

## Q9 Preference choices

Approved as recommended on 2026-11-28. Use **Short**, **Standard**, and **Detailed** for personal draft length, and **Side-by-side table** and **One section per deal** for team comparison format. The approved names apply in the key definitions and wherever the choices are displayed. Keep **Standard** and **Side-by-side table** as defaults. A request such as "make this one short" applies only to that reply. [Preference rows](memory.md#preference-rows)

## Q10 Codex-only setup

Approved as recommended on 2026-11-28. Keep the explicit Codex setup command for the first release. Once the link registers the available providers, the Ask Doc picker changes the chat choice without another setup or credential. [Setup steps](setup.md#use-the-same-command-on-each-mac)

## Q11 Provider fallback and retry

Approved as recommended on 2026-11-28. Switch providers automatically only before the first model starts. After start, show a failed turn and require the partner to choose **Retry**. Automatic restart of a read-only turn needs a separate decision. Approval for an expired claim cannot dispatch its action on a later claim. [F5](flows.md#f5-mac-waiting-and-provider-fallback) · [F6](flows.md#f6-approve-an-action)

## Q12 Prepaid backup credit refusals

Approved as recommended on 2026-11-28. Requeue chat when the prepaid backup's first request is refused for credits. Require **Retry** when the refusal follows a tool call. Keep purchases and automatic reload off. [F8](flows.md#f8-prepaid-backup)

## Q13 Record selection and playbooks

Approved as recommended on 2026-11-28. A picked record identifies the subject. An explicit follow-up request or a named workflow launch identifies the playbook. [Q4](#q4-loading-and-evidence) · [P1](playbooks.md#p1-deal-follow-up)

## Q14 Home filing siblings

Approved as recommended on 2026-11-28. Keep Home's existing sibling rule for the same kind of filing to the same deal in the partner's mailbox conversation. Prove that Home acts on the exact review and settles its sibling. Include an unrelated email whose review stays pending. [F10](flows.md#f10-file-or-dismiss-an-exact-email)

## Q15 Proposed follow-on slices

Approved as recommended on 2026-11-28. Keep S8 and S9 proposed for a later batch. Record a separate approval date for each slice when the owner approves it. A first release that depends on both needs an explicit owner decision. [Proposed slices](slices.md#proposed-slices-for-the-ontology)

The owner approved S8 and S9 separately on 2026-12-02 and approved including both in the first release. [S8 approval](https://github.com/DoctorCRE/doctorcre-engine/issues/1889) · [S9 approval](https://github.com/DoctorCRE/doctorcre-engine/issues/1890)

## Q16 Historical definition access

Approved as recommended on 2026-11-28. An exact historical definition remains available after replacement or retirement while current access allows it. Use changes to source or scope access to withhold historical evidence in the first release. A separate withdrawal action needs a further decision if that control is needed. [Approved definitions](../ontology/model.md#approved-definitions) · [Why Doc acted](flows.md#why-doc-acted-on-a-reply-draft)

## Q17 Preference card state

Approved as recommended on 2026-11-28. Finish the turn and release its slot when the typed preference card appears. Keep the card on reload and return the same saved result on confirmation retry. [F9](memory.md#f9-save-or-remove-a-preference)

## Q18 Answering provider before an answer

Approved as recommended on 2026-11-28. Return an explicit null before an answer and the actual answering provider after completion. Keep the picker defaults. [Picker](setup.md#ask-doc-picker)

## Q19 Backup attempt evidence

Approved as recommended on 2026-11-28. Use the fresh queue-wait timestamp and test runner's refusal record. Add durable attempt history when earlier attempts need to be retrieved. [F8](flows.md#f8-prepaid-backup)

## Q20 File write approval

Approved as recommended on 2026-11-28. Bind the pending action to the resolved file and exact bytes. A standing grant covers that exact target and permitted write, including later different contents. Show that scope and resolve and recheck the target at dispatch. [F6](flows.md#f6-approve-an-action)

## Q21 Default comparison display

Approved as recommended on 2026-11-28. Use an ordinary answer table with one column per deal and exact source chips. Check phone readability and bring the typed table forward only if it fails. [Verification](verification.md#staging-run-through)

## Q22 Preference loading

Updated on 2026-11-29. The owner ruled that Doc judges relevance. Each turn claim loads all the acting partner's visible preferences. [Preference rows](memory.md#preference-rows)

## Questions for the owner

See [the ontology drawing](../ontology/README.md#questions-for-the-owner) for the open choices about the shared map and reply draft details.
