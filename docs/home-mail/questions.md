# Questions for Joe

## Q1 Inbox kinds

Should a conversation count once under each kind it contains or only under its leading kind, and should Inbox also show sender or record chips given the extra toolbar space they take (recommend each matching kind and decision-kind chips only)? [HM01](flows.md#home-and-covering)

## Q2 Exact reply source

Should the answered message get a jump link or a visual marker only, and should draft recovery add To, CC, attachments or the reason given the extra private storage and stale-selection checks (recommend the jump and the existing subject and body recovery)? [HM02](flows.md#home-and-covering)

## Q3 Cover and take

Should cover offer ordinary shared steps only or also checklist items, shared proposals or notices, and should it last for this visit or have a saved end time given the extra access and handover rules (recommend ordinary steps and this visit only)? [HM05–HM06](flows.md#home-and-covering)

## Q4 Quiet email drafts

Should a conversation containing only outbound mail get a draft too, given that it needs a new rule to choose the recipient (recommend starting with exact inbound mail only)? [HM07–HM08](flows.md#quiet-email-jobs)

## Q5 Send later clock

Should Monday 8 AM mean the next future occurrence or skip to the following week when selected on Monday, and should an ambiguous clock-change time require another pick or ask for an offset given the risk of choosing the wrong instant (recommend the next future Monday at 8 and ask for another pick)? [HM09](flows.md#mail-decisions)

## Q6 Schedule and dispatch

Should Cancel return to an editable draft or end delivery, should missed fixed-time sends expire or wait, and should a conditional send with late or uncertain answer evidence hold for review, expire or send despite the gap, given the risk of losing a draft or sending after an answer (recommend return to edit, keep fixed-time sends waiting, and hold uncertain conditional sends for review)? [HM09–HM10, HM22](flows.md#outlook-delivery)

## Q7 Newer reply evidence

Should incomplete capture hold release or show a warning and let the partner proceed, and should a blocked draft support a fresh approval after review or require a replacement given the risk of missing a real reply (recommend hold and allow explicit fresh approval after exact evidence is available)? [HM12](flows.md#newer-partner-reply)

## Q8 Email quote

Should each composer accept one contiguous quote from one message or several quotes with an expanded list, given the extra space and access checks (recommend one quote and one inline chip per composer)? [HM11](flows.md#mail-decisions)

## Q9 Proposed dates

Should Calendar count all visible entries in one total at every width or show a separate proposal count, given the space in the header (recommend one total at every width with proposals included)? [HM13](flows.md#calendar-today-and-updates)

## Q10 Calendar step actions

Should Calendar allow moving additional kinds beyond the current editable Calendar rows, given the extra eligibility and save rules (recommend starting with the full current editable set)? [HM14–HM15](flows.md#calendar-today-and-updates)

## Q11 Calendar List scope and order

In Both, should unassigned steps and non-deal rows share an Other group or have their own groups, given the extra headings versus easier scanning (recommend a separate Unassigned group and a labeled group for other records)? [HM16](flows.md#calendar-list-continuation)

## Q12 Updates kinds and marks

Should Your partner show an unread count, should Mark all cover the selected tab or all eligible personal updates, and should Client portal show as unavailable or wait offscreen until its events are agreed, given the extra tracking and event work (recommend no history unread count, Mark all for all eligible personal updates, and an unavailable portal tab without a count)? [HM17](flows.md#updates-tabs)

## Q13 Repeat and Undo

Should repeats follow the original cadence or completion day, should checklist steps repeat, and should Undo retire an untouched successor or leave both steps as saved, given cadence drift and the risk of discarding later work (recommend ordinary dated steps on the original cadence, month-end and leap-day handling from HM18, and direct or automatic Undo only with an untouched successor)? [HM18](flows.md#repeat-completion)

## Q14 Step item edits

Should an edited item keep its tick or clear it, and should a repeat copy the item list or start empty given the chance of carrying obsolete work (recommend keep the tick on the same item and copy the list with fresh unchecked items)? [HM19](flows.md#step-writes-and-partner-asks)

## Q15 Ask and assignment

Should reading clear an unanswered ask from Home or keep it there until Reply or Make it my step, and should notices cover only explicit partner assignments or automated assignments as well given the added Inbox traffic (recommend keep unresolved asks on Home and notify for explicit partner assignments only)? [HM20–HM21](flows.md#asks-and-assignments)

## Q16 Superseded on November 29, 2026

Joe replaced manual send confirmation with routine mailbox intake at about 4:30 PM Central.

> wait so youre asking if i should confirm something sent every time you send something? hell no, just look for yourself during the routine intake scans and update that way
>
> that way instead of asking me if it sent you can just place a green checkmark when its confirmed. before its confirmed it can have an orange clock representing 'pending'
>
> a red x could show if the email failed to send

[HM10](flows.md#outlook-delivery)

## Q17 Exact send evidence

What identity can the local Outlook sender and routine intake both verify for the same attempt, including after a lost response or a crash? Recommend proving a stable Outlook Sent item ID or Message-ID bound to the attempt on all local send paths. If that identity cannot be recovered, keep the send Pending. Identical content in the same dispatch window can come from an independent send. [HM10](flows.md#outlook-delivery)

## Q18 Late or missing outcomes

What definite evidence can mark an attempt Failed after the dispatch fence, and should a long-pending send get any follow-up? Recommend accepting an explicit Outlook failure tied to the exact attempt. Keep a missing or ambiguous item Pending regardless of elapsed time, avoid a new prompt, and offer **Send again** only when the evidence proves no send went out. [HM10](flows.md#outlook-delivery)

## Q19 Doc sends with separate recipient copies

How should a Doc new-email card summarize a send when recipients get separate copies and their outcomes differ? Recommend using the same intake outcomes per recipient, showing the marks alongside each copy on the card and in the filed message, and keeping the existing Retry control for copies with proven failure and no send. This needs a separate contract from the reply outbox. [Doc send](../screens/doc.md#approve-and-send)
