# Flows

Slices, trace rows and review findings cite these step IDs. Never renumber a step.

The actors are the Engine sweep (runs on the existing one-minute Worker cron), a partner's Mac running Doc link, the optional backup runner, Joe and Dell. A **job** is one piece of work Doc does for one event. A **work item** is the finished result a partner approves or rejects. Every example uses synthetic records.

## DL-1 Record a business event once

- Inputs: the Engine sweep reads current records each minute and the existing write paths call the same detector after commit. Event kinds and their source rows:

  | Event kind | Source and trigger | Occurrence key |
  | --- | --- | --- |
  | `date_ahead` | A confirmed `critical_date` (status `open`) whose `due_on` is 180, 90, 30 or 7 days away in Central time. Option notices use all four windows, other kinds use 30 and 7. | `date_ahead:<critical_date id>:<due_on>:<window>` |
  | `development_match` | A Territory Radar match that affects a client or open deal (#3446 locations). | `development_match:<radar item id>:<record id>` |
  | `deal_no_next_step` | An open deal with no open next step for 2 business days. | `deal_no_next_step:<deal id>:<last step closed at>` |
  | `deal_quiet` | The existing quiet-deal rule in the deal attention sweep. | `deal_quiet:<deal id>:<last activity id>` |
  | `email_unanswered` | An inbound email filed to a deal or client, addressed to the partner, with no reply after 1 business day. | `email_unanswered:<activity id>` |
  | `signed_document_filed` | A deal document saved with a signed kind (lease, amendment, LOI, representation agreement). | `signed_document_filed:<document id>` |
  | `call_finished` | A call summary saved for a deal or client. | `call_finished:<activity id>` |
  | `portal_upload` | A client portal upload recorded. | `portal_upload:<upload id>` |
  | `website_inquiry` | A new marketing inquiry recorded. | `website_inquiry:<inquiry id>` |
  | `collector_failed` | A research source whose last good read is older than its expected interval (#3446 source health). | `collector_failed:<source>:<last good read>` |

- Result: one event row per occurrence key. The **owner** is the ball-holder rule already approved in Attention OS (deal owner, else sole To partner, else the record's owner). Refusals: `already_recorded` (same key, no new row), `suppressed` (a partner rejected the same record and kind with **Already handled** and the source has not changed since), `switched_off` (the owner turned off that kind, or the feature the event comes from is turned off per Q3), `moment_passed` (the due date or reply window is already past).
- Saved fields: `doc_event.occurrence_key text unique`, `kind text`, `owner_user_id uuid`, `record_kind text`, `record_id uuid`, `source_version text` (the source row's change ID), `detected_at timestamptz`, `expires_at timestamptz` (the due date or the end of the reply window), `job_id uuid null`.
- Effects: DL-2 queues one job. A repeated sweep or a retried write adds nothing.

## DL-2 Queue one Doc job for the event

- Inputs: a new `doc_event` row. Only the Engine queues jobs. Partners never queue background jobs directly; Ask Doc keeps its own chat queue.
- Result: one queued job in the **background** lane, with the job kind's run-length and spend ceilings copied from the kind table (Q8). Refusal: `kind_paused` when the owner paused Doc's background work in Settings, and the event stays recorded with no job.
- Saved fields: `doc_work.id uuid`, `event_id uuid unique`, `owner_user_id`, `lane text = 'background'`, `state text = 'queued'`, `attempts smallint = 0`, `run_ceiling_seconds int`, `spend_ceiling_cents int`, `expires_at` (from the event), `claim_id null`, `claim_until null`.
- Effects: Home's Doc strip counts the job as **Doc is working** once claimed, or **waiting on your Mac** when no runner can claim it (DL-15).

## DL-3 Hand every run a short brief of the business

- Inputs: once per partner per Central day at 5:30 AM, and again after a partner asks for a refresh. Built by the Engine from existing reads only, with no model call.
- Result: a brief of at most 6 KB: open deals by phase, deals with a confirmed date in the next 30 days, open deals with no next step, unpaid invoices past due, this week's opportunities count, the partner's undecided work items, the partner's preferences and the five most recent rejection reasons. Refusal: none. A failed source is listed as **unavailable** and the rest of the brief is kept.
- Saved fields: `doc_brief.owner_user_id`, `on_date date`, `body jsonb`, `sources jsonb` (each line's source record), `built_at`, unique (`owner_user_id`, `on_date`).
- Effects: every chat and background claim carries the brief. Inbound mail claims never carry it, so the mail lane is unchanged.

## DL-4 Claim one job per lane

- Inputs: a runner (a partner's Mac, or the backup runner per Q1) asks for work. Three lanes: **chat** (Ask Doc turns and Home rewrites), **mail** (unattended inbound mail judgments), **background** (DL-2 jobs).
- Result: the runner receives at most one claim per lane per partner. A running background job no longer blocks a chat turn, and a mail batch no longer blocks either. Refusals: `lane_busy` (that lane already has a live claim for that partner), `runner_not_allowed` (backup runner for a kind marked Mac-only, or backup switched off), `expired` (the job's `expires_at` passed; the job is marked `expired` and leaves the queue).
- Saved fields: on the claimed row, `state = 'working'`, `claim_id uuid`, `claim_until = now() + 60 s`, `attempts + 1`, `runner text` (`mac` or `backup`).
- Effects: the claim carries the lane's tool policy. Chat keeps full local tools on the partner's Mac. Background gets the read-only book tools (#3442, #3448), the confirm-first proposal tools and no send or save tool. Mail stays tool-less.

## DL-5 Keep the claim while working

- Inputs: the runner renews the claim every 10 seconds while the job runs.
- Result: each renewal extends `claim_until` by 60 seconds until the job's run ceiling. The 45-second local cutoff is replaced by the job kind's run ceiling. Refusals: `ceiling_reached` (the run ceiling or spend ceiling passed; the job ends `failed` with reason `ceiling`), `claim_lost` (the claim ID no longer matches; the runner stops and discards output).
- Saved fields: `claim_until`, `renewed_at`, `spent_cents`.
- Effects: a runner that dies stops renewing. Within 60 seconds the claim lapses and the job returns to `queued`. After the third lapsed or failed attempt the job ends `failed` and DL-15 shows it.

## DL-6 Do the work with a view of the whole book

- Inputs: the claim payload holds the event facts (structured fields only), the DL-3 brief, the job kind's instruction row from Knowledge, the partner's preferences and the last 10 rejections, edits and undo reasons for that job kind (DL-13).
- Result: Doc reads what the event calls for through the book reads and proposes changes through confirm-first proposals: finish a step, add a next step, move a stage, log a call, enrol a lead, mark an invoice paid. Untrusted text (inbound email bodies, upload contents, inquiry text, call transcripts from the other party) never enters a run that holds tools. When a draft is needed, Doc hands DL-7 a writing request. Refusals: `needs_partner` (a fact only a partner knows; the item asks one question), `nothing_to_do` (the event no longer needs action, such as a reply already sent).
- Saved fields: none until DL-8. Reads are logged with the claim like Ask Doc reads.
- Effects: no business record changes and nothing is sent during the run.

## DL-7 Write drafts without tools

- Inputs: a writing request with the authorized thread text, record facts gathered in DL-6, the partner's style examples and intent. This is the isolated writer from #3447.
- Result: a draft subject and body, or `refused` when the thread is not visible to the partner or a contact hold applies.
- Saved fields: a `reply_draft` row with `status = 'pending_review'`, `proposed_by_job = 'doc_work'` and `doc_work_id`, or a lead touch draft for DL-17.
- Effects: the draft waits for DL-10. It is never scheduled or sent here.

## DL-8 Hand back the finished work

- Inputs: the runner's result for its claim, and the claim ID.
- Result: in one transaction the job ends `ready` with a work item, `nothing_to_do` with a one-line reason, or `failed`. A ready item holds a title, a one-sentence **why now**, up to three proposals and up to two drafts. Refusals: `claim_lost`, `stale_source` (the source changed during the run; the job returns to `queued` once), `invalid_result` (a proposal that fails its save door's checks; the item keeps the valid parts and says what was dropped).
- Saved fields: `doc_work.state`, `title text`, `why_now text`, `finished_at`, `proposal.doc_work_id` on each proposal, `reply_draft.doc_work_id` on each draft. A retry with the same claim ID returns the same item.
- Effects: the item joins the owner's ranked list (DL-9) and nobody else's.

## DL-9 Rank one list on Home

- Inputs: the signed-in partner's moves (the existing Home queue), ready work items, confirmed dates and meeting preps. One Engine function computes the order. Home and Doc's attention tool both read it.
- Result: the order recommended in Q6: (1) Tier 1 items (a confirmed date within 3 days, a partner ask, a blocked deal), (2) overdue by days late, (3) due today by time, (4) work items and moves by estimated fee, (5) oldest first. Each row shows its rank reason. The other partner's private items never appear, including in Cover. Refusal: none; a failed source is named and the rest stays ranked.
- Saved fields: none. The order is computed on read.
- Effects: Home's queue and Doc's **what needs me** answer show the same first item.

## DL-10 Approve with one tap

- Inputs: the owner taps **Approve** on a ready item, with the item's version.
- Result: every proposal in the item is applied through its existing save door in one transaction, and each draft moves to reply review as pending. Nothing is sent. Refusals: `changed` (the item or a source changed since it was shown; Home reloads the item), `not_yours` (another partner), `partial` is impossible because the transaction applies all or none.
- Saved fields: `doc_work.state = 'approved'`, `decided_at`, `decided_by_user_id`; each `proposal.status = 'accepted'` with the saved record; each `reply_draft` stays `pending_review`.
- Effects: the item leaves the list. **Undo** is offered when every included save supports it. Drafts appear in reply review for the mailbox owner to send.

## DL-11 Edit before approving

- Inputs: the owner changes a step's wording or due date, or a draft's text, then taps **Approve**.
- Result: as DL-10 with the edited values. Refusal: as DL-10.
- Saved fields: as DL-10, plus a learning signal `edited_before_approve` with the job kind and a short diff summary.
- Effects: DL-13 shows Doc the edit next time.

## DL-12 Reject with a reason

- Inputs: the owner taps **Not this**, then a reason chip (**Already handled**, **Not needed**, **Wrong record**, **Too early**, **Other…** with optional text).
- Result: nothing is saved to business records. Every proposal in the item is dismissed and every draft is discarded. Refusal: `changed`, as DL-10.
- Saved fields: `doc_work.state = 'rejected'`, `reject_reason`, `reject_note`; `proposal.status = 'dismissed'` with `dismiss_reason`; a learning signal `rejected_work` with the job kind and reason.
- Effects: **Already handled** suppresses the same record and event kind until its source changes (DL-1). **Too early** suppresses it until the next window. **Not needed** and **Wrong record** suppress only that occurrence.

## DL-13 Learn from rejections, edits and undo reasons

- Inputs: learning signals from DL-11 and DL-12, and the stored signal kinds that are not read today: dropped replies, dropped steps, dropped proposals, dropped Home cards, daily outreach skips and undone mail links.
- Result: each job kind's claim carries its partner's last 10 signals for that kind, newest first, as examples. A kind with three **Not needed** rejections in 30 days for the same partner is offered for pausing in Settings. The partner decides.
- Saved fields: `doc_preference_signal` rows with the new kinds `rejected_work` and `edited_before_approve`, each with `job_kind`.
- Effects: the next run of that kind sees what was turned down. Signals stay private to the partner who made them.

## DL-14 Remember and search across chats

- Inputs: in Ask Doc a partner asks Doc to remember something, or Doc proposes a note after the partner states a lasting fact about how they work.
- Result: the approved preference flow from the Doc harness: a pending memory card in chat, saved on **Confirm**. Doc can search the partner's own chats and confirmed notes. Refusals: notes cannot hold record facts that belong on a record (dates, amounts, contacts); Doc proposes the record change instead.
- Saved fields: a personal preference row with key `memory_note`, text up to 500 characters, scope personal.
- Effects: every later claim for that partner carries the notes. Settings lists them with **Delete**.

## DL-15 Show waiting, working and failed work

- Inputs: the queue state for the signed-in partner.
- Result: Home's Doc strip reads **Doc is working on 2** while jobs are claimed, **Doc is waiting on your Mac · 3 since 6:00 AM** when jobs are queued and the partner's Mac has not checked in for 2 minutes and the backup cannot take them, and **Doc couldn't finish 1** with **Retry** after a job ends `failed`. With the backup on (Q1), background jobs that waited 10 minutes run on the backup under the daily spend cap.
- Saved fields: `doc_work.state = 'failed'` with `failure text`, and on **Retry** a new attempt with `attempts` reset.
- Effects: nothing waits silently. A job whose moment passes while waiting ends `expired` and never appears late.

## DL-16 Follow up on quiet deals through Doc's own queue

- Inputs: the deal attention sweep's quiet-deal rule.
- Result: a `deal_quiet` event (DL-1) instead of a mail-judgment job for the unconfigured outside service. Doc prepares a next step and a follow-up draft as one work item.
- Saved fields: as DL-1 to DL-8. Existing queued follow-up jobs are converted to `deal_quiet` events once, keeping their deal and activity.
- Effects: quiet deals appear on Home as finished follow-ups. The outside-service sender is removed.

## DL-17 Work the practice pool into a short weekly list

- Inputs: Monday 5:30 AM Central, the existing weekly opportunities read for the partner, capped at 8 practices.
- Result: one work item per practice with a channel chosen from what the lead allows: an email touch when a usable address exists, a mailed letter when a mailing address exists, a walk-in stop on the week's visit plan, or a phone script when Q9 allows outbound calls. Holds, claims and opt-outs follow the existing contact rules. Refusal: `no_channel` (the practice stays in research and is not listed).
- Saved fields: as DL-8; each approved touch saves through the existing lead enrolment or visit plan, and a mailed letter saves as a lead activity of kind `mail` when the partner marks it sent.
- Effects: Leads keeps the full pool. Home shows at most 8 finished touches a week instead of a pool to browse.

## DL-18 Retire the separate Updates feed and stale suggestions

- Inputs: deal alerts, portal notices and watched-deal changes that today land in the Updates feed; undecided suggestions older than 21 days.
- Result: deal alerts and portal notices become DL-1 events. Tour feedback and partner asks stay Home moves. The unread badge counts the ranked list instead of the Updates feed. Undecided suggestions older than 21 days leave the ranked list and move to an **Older suggestions** shelf in Inbox, with **Clear all** for the partner. Nothing is decided for the partner.
- Saved fields: none for the shelf; it is a read filter. The Updates read stays for older clients until nothing calls it, then is removed.
- Effects: a partner checks one list. Old suggestions stop crowding it without being silently dismissed.
