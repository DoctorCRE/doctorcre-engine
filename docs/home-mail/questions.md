# Questions for Joe

Each recommendation is pending. The cited flow can proceed where the question leaves its behavior settled.

| ID  | Detail                                                              |
| --- | ------------------------------------------------------------------- |
| Q1  | [Inbox kinds](#q1-inbox-kinds)                                      |
| Q2  | [Reply review](#q2-reply-review)                                    |
| Q3  | [Cover and take](#q3-cover-and-take)                                |
| Q4  | [Quiet email drafts](#q4-quiet-email-drafts)                        |
| Q5  | [Send later clock](#q5-send-later-clock)                            |
| Q6  | [Schedule and dispatch](#q6-schedule-and-dispatch)                  |
| Q7  | [Newer reply evidence](#q7-newer-reply-evidence)                    |
| Q8  | [Email quote](#q8-email-quote)                                      |
| Q9  | [Proposed dates](#q9-proposed-dates)                                |
| Q10 | [Calendar step actions](#q10-calendar-step-actions)                 |
| Q11 | [Calendar List scope and order](#q11-calendar-list-scope-and-order) |
| Q12 | [Updates kinds and marks](#q12-updates-kinds-and-marks)             |
| Q13 | [Repeat and undo](#q13-repeat-and-undo)                             |
| Q14 | [Step item identity](#q14-step-item-identity)                       |
| Q15 | [Ask and assignment](#q15-ask-and-assignment)                       |

## Q1 Inbox kinds

HM01. Today a conversation row can have a reply and two filing decisions. Options are to count its leading decision only, count it once in each matching chip, or split it into rows. Leading-only hides subordinate work from its chip. Per-kind counts cannot be added together. Splitting repeats the conversation. Recommend one row per existing review key, once in each matching chip, with counts across eligible pending rows. Start with Replies, Steps, and Lease facts where those decisions exist, and use a plain label for any other approved decision kinds only after the label list is confirmed. Keep different conversations from the same sender separate. Sender grouping can hide unrelated requests and is a separate choice.

## Q2 Reply review

HM02. A draft can answer the second message in a thread whose oldest message opens first. Options are an exact source anchor inside the chronological thread or putting the answered message first. An anchor keeps context and existing reading order. Reordering makes the chronology harder to follow. Recommend keeping chronological order, making the answered message jumpable and identifiable, and restoring unsaved reply text, subject, and reason fields for the same signed-in partner and exact draft version with the existing session boundary. Decide whether To, CC and attachment selections restore too. Recommend restoring them if the version still matches, since restoring only the body can change the intended recipients or documents.

## Q3 Cover and take

HM05 and HM06. Dell can already see a shared call. Joe's private draft and mailbox-linked review require Joe's mailbox access. Cover can show shared actionable work and, optionally, a generic private-work count, or require a new mailbox delegation policy. Richer coverage carries private-source and send-authority costs. Recommend show and take ordinary shared open steps first, with no private items or counts. Block a take when the actor already owns an open ordinary step for that record. Preserve the original action, change the step owner through the versioned save, and stamp the actual actor. Confirm whether shared proposals, checklist items, and notices can be taken later, and whether coverage needs an explicit start/end state. Recommend no enduring cover state for the first slice.

## Q4 Quiet email drafts

HM07 and HM08. The attention rule can identify unanswered outgoing mail, while existing reply defaults address the answered email's sender. A draft can bind the latest external message from that party in the conversation and recheck the unanswered outgoing message, or it can extend the draft contract to address an outbound source's recipient. The latter reaches more conversations and widens recipient handling. Recommend first bind only an exact, visible incoming message from the same external party, with one unambiguous intended recipient. Leave the warning alone when no such message exists. Verify eligibility on both partners' mailboxes without a paid fallback. Credit setup happens separately through the secret channel.

## Q5 Send later clock

HM09. Decide when Tomorrow 8 AM and Monday 8 AM resolve if the saved zone differs from the device, the choice lands in the past, or a picked wall time falls across a clock change. Recommend use the saved partner zone, show the exact day and time before approval, take Monday to mean the next future Monday at 8 AM, and require a different selection for a past, nonexistent, or ambiguous picked time. Guessing an offset is faster at the cost of an unintended delivery time.

## Q6 Schedule and dispatch

HM09, HM10 and HM22. The outbox polls the approved list. A future time filter alone leaves a gap once the runner has read a row and Cancel arrives. Options are an engine-authorized claim on the approved revision or an Outlook-native delayed send. A claim keeps Cancel authoritative up to a named boundary and needs an engine/outbox change. Native delay puts cancellation and visibility on the Mac, with an unproven exact interface. Recommend the engine claim with an explicit queued cutoff, keep the current local sender and Sent reconciliation, and show overdue queued work as waiting for Outlook. Decide what Cancel returns to and whether missed delivery has an expiry. Recommend return to an editable draft with the original evidence and leave expiry out of fixed-time delivery. For Send if they haven't answered, recommend cancel release when an exact recorded answer from the intended recipient arrived by the cutoff. Hold rather than send when freshness or thread identity cannot be established. Decide whether to expire a held conditional reply or return it for review. Recommend return for review. Coordinate the outbox change through its current owner.

## Q7 Newer reply evidence

HM12. An approved draft may answer an older message and lack the other partner's mailbox copy. Options are to compare the exact conversation and sent identity against the draft's source and review basis, or infer matches by subject and recipients. Inference can block the wrong send or expose another thread. Recommend exact authorized conversation evidence and the timestamp at which the draft or last explicit review was based. If evidence is missing, explain what is available without claiming Outlook is current. Decide whether See it allows a separately confirmed replacement after rereading. Recommend require a new or refreshed explicit approval, with the newer message visible and the old release refused.

## Q8 Email quote

HM11. The approval covers selected words, an optional comment, and an exact return link. Options are one contiguous selection from a single message or a quote collection across messages. One selection uses today's source link and has a clear provenance boundary. A collection needs sequencing, sizing and access rules. Recommend one contiguous selection per chip and the existing composer input limit. For a reply, preview the literal quoted text before any send. For Ask Doc, treat the selected text as source data and keep the partner's optional comment distinct.

## Q9 Proposed dates

HM13. The current Calendar count describes all visible period items. A proposal could be included in that total with a visible label, excluded from the count, or shown as a separate number. An excluded proposal makes the count smaller than the visible grid. A separate number uses header space. Recommend a proposal label on the item and include it in Calendar's visible period total. Keep the confirmed-only Coming up tile and List date set. Confirm whether the secondary count can collapse to one total when space is narrow, or whether the count must show all parts. Recommend the one complete total at narrow widths.

## Q10 Calendar step actions

HM14 and HM15. The current dated reader displays partner deal, vendor, and building steps. The approved add flow also names leads. Creating a step the calendar cannot reread gives misleading success. Recommend include dated steps on eligible lead records in the signed-in Calendar projection for this path, or hold **Lead** in the picker until that read is approved. Recommend Date edit as the keyboard and touch alternative. Decide whether held, unowned, or checklist steps can be moved. Recommend allow only open steps with current edit access and the versioned date action. Preserve the existing conflict response when a day add would compete with another ordinary step.

## Q11 Calendar List scope and order

HM16. The existing combined read uses a dated Home subset. The approved List calls for every open step and includes No date. Decide whether held, unassigned, and non-deal steps appear and how deal grouping handles them. Recommend include active open steps including held and unassigned in Both, with owned rows under each owner and a labeled group for other records. Decide whether past confirmed dates appear in Late. Recommend Late for steps only and confirmed critical dates from today onward, per idea 6. Use Central day and existing business-week boundaries. Recommend a continuation over the same filter and a stable order ending with the record ID, reset on filter or group change. Decide whether a later save refreshes the active results or requires a full frozen snapshot. Recommend reread on refresh and discard the old cursor.

## Q12 Updates kinds and marks

HM17. Current unread counts refer to all eligible personal updates and changes live in a separate feed. Decide whether kind counts apply to those marked updates or add new read marks to shared change history. Recommend count only rows with the existing per-partner read state. Keep the filed review's checked state separate. Decide whether Mark all read affects all kinds or the current kind. Recommend all eligible unread updates in the signed-in partner's view at the action's cutoff, with an explicit label if a selected kind instead scopes the action. Keep new arrivals after that cutoff unread and retain first read times.

## Q13 Repeat and undo

HM18. A monthly step due January 31 might be completed weeks late. Scheduling from completion avoids back-to-back overdue steps but drifts from the original cadence. Scheduling from the due date keeps the cadence and may create a successor already late. Recommend keep the original cadence, use the next future occurrence, and cap short months at month end while preserving the anchor day for future months. Settle missing dates and leap-day/year behavior with the same rule. Recommend require a due date to set a repeat rule. Decide how Undo works once a successor exists. Recommend undo completion and remove the unmodified successor atomically, and refuse when that successor has been edited or used. Keep automatic vendor cadence separate, and confirm the rule's availability for manual vendor, client, lead, and checklist steps.

## Q14 Step item identity

HM19. Old imports carry strings and dated objects, with possible duplicate text. Using the array position is cheap but a reorder can tick another bullet. A stable item ID needs migration or assignment before an item can be ticked. Recommend stored stable IDs, preserving old shape and text when normalizing each step, and completion per item with actor and time. Confirm whether the item editor keeps completion on text edit and whether a repeated step carries its item list. Recommend preserve completion when the same identified item is edited, reset it on a new item, and copy any recurring list with fresh IDs and unchecked items.

## Q15 Ask and assignment

HM20 and HM21. A pasted note may contain an @name without intending an ask. Plain text parsing can create false notices and multiple aliases. Recommend explicit recipient selection for one other partner, persisting that intent. Use one linked notice across Home and Updates for each saved ask or explicit partner assignment. Decide whether marking read also resolves the Home ask, and which assignments include automation or reassignment. Recommend read and answered be distinct, with ask resolution on a saved reply or step. Start with explicit human assignments. If Make it my step finds another open step, recommend keep both the note and ask accessible and show the normal conflict rather than replacing work.
