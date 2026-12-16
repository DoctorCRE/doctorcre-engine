# Verification

`tw check-gate1 docs/doc-runs-the-loop --at <drawing commit>` checks the committed folder. Add `--board <board-dir>` for approval. Keep the receipt in the dispatch brief.

## Synthetic scenario

The fixture clock is Tuesday 2026-12-15 06:00 Central. Partners are Joe and Dell. The synthetic client is Maple Grove Pediatric Dental (made-up), contact Dr. Ana Rivera at `ana@maplegrove.example.test`. Its open renewal deal **Maple Grove renewal** is owned by Joe. A recorded lease version for Suite 210 has a renewal option (number 1) with a notice date of 2027-06-13, and a confirmed critical date of kind `option_notice` due 2027-06-13 (180 days after 2026-12-15). The deal has no open next step. Dell owns a separate deal with nothing due. Joe's mailbox holds one inbound email from the client, filed to the deal, answered the same day, so it raises no event.

Reset by reloading the fixture into a throwaway Postgres 18 and resetting the fixture clock. The Doc runner is the scripted test driver the Doc link tests already use, which returns a fixed result per job kind and records the tools offered to each claim.

This one sequence separates a real build from a convincing demo. A demo that queues a job per sweep shows two items at S05. A demo that writes the step at finish time shows a step at S04. A demo that keeps the old one-claim rule fails S09. A demo that hands tools to mail fails S07.

| Checkpoint | Step | Action | Expected | Preview text |
| --- | --- | --- | --- | --- |
| S01 | DL-1 | Run the 06:00 sweep. | One `doc_event` with key `date_ahead:<critical date id>:2027-06-13:180`, owner Joe, `expires_at` 2027-06-13. One `doc_work` row, lane `background`, state `queued`. | |
| S02 | DL-8 | Let Joe's scripted Mac claim and finish the job. Read Joe's Home list. | The first row reads **Renewal notice in 180 days** for Maple Grove renewal, with why now "Option 1 notice is due Jun 13, 2027" and two parts: next step "Confirm renewal plan with Dr. Rivera", due 2027-01-15, owner Joe; reminder email draft to Dr. Rivera. The claim carried the brief, the book read tools and no send tool. | Renewal notice in 180 days |
| S03 | DL-10 | Joe taps **Approve** with the shown version. | One open next step saved on the deal, due 2027-01-15. The draft is `pending_review` in Joe's reply review. Zero emails scheduled or sent. The item leaves the list. `doc_work.state = 'approved'`. | |
| S04 | DL-12 | Reset. Repeat S01 and S02, then Joe taps **Not this** and **Already handled**. | No next step saved. The draft is discarded. The proposal is `dismissed` with reason `Already handled`. One `rejected_work` signal for kind `date_ahead`. | |
| S05 | DL-1 | Run the sweep twice more the same morning, and once at 06:00 the next day. Touch the critical date's note without changing its date. | No new event, no new job, no new item. The 90-day window on 2027-03-15 would raise a new occurrence only if the source changed after the rejection. | |
| S06 | DL-9 | Sign in as Dell, including Partner Cover for Joe. | Dell's list holds none of Joe's work items, drafts or Joe's mailbox-derived rows. Dell's own deal shows nothing due. | |
| S07 | DL-4 | While S02's background job is working, queue one inbound mail judgment for Joe. | The mail claim is granted in the mail lane at the same time. It offers no tools and carries no brief. Its result is unchanged from the base for the same email. | |
| S08 | DL-15 | Reset. Stop the scripted Mac before S02 and leave backup off. Advance the clock 5 minutes. | Joe's Home strip reads **Doc is waiting on your Mac · 1 since 6:00 AM**. Restarting the Mac produces S02's item with no duplicate. | |
| S09 | DL-5 | Make the scripted background job take 3 minutes. Send an Ask Doc question meanwhile. | The background claim is renewed and finishes after 3 minutes. The chat turn is claimed and answered while it runs. Neither run is cut at 45 seconds. | |

## Must stay unchanged

- No business record changes and no email is sent or scheduled without a partner's tap (S03 and S04 counts).
- Inbound mail runs stay tool-less and isolated (S07).
- The other partner's private items never appear (S06).
- Interactive Ask Doc on the partner's Mac keeps full local tools (S09 claim shows the same tool set as the base).

## Checks on the integrated build

| Assertion | Step | How it is checked |
| --- | --- | --- |
| Every event kind produces its occurrence key and refuses repeats, passed moments and suppressed records | DL-1 | Table test over the ten kinds in the events module, against the fixture database |
| A job past its run or spend ceiling ends `failed` with reason `ceiling` and never writes an item | DL-5 | Doc link lease test with a scripted driver that keeps renewing |
| A result whose source changed during the run is requeued once, then accepted against the new source | DL-8 | Work finish test with a concurrent source update |
| A tool-holding claim never contains inbound email text, upload contents or inquiry text | DL-6 | Claim payload test for `email_unanswered`, `portal_upload` and `website_inquiry` |
| Approve applies all proposals or none | DL-10 | Work decision test where the second proposal's save door refuses |
| Home and Doc's attention tool return the same first item | DL-9 | Rank test reading both callers on one fixture |
| A claim for a kind carries that kind's last 10 signals and only the owner's | DL-13 | Learning claim test with signals from both partners |
| A memory note is saved only on Confirm and appears in the next claim | DL-14 | Preference flow test with the `memory_note` key |
| Queued quiet-deal follow-ups convert once and the outside-service sender is gone | DL-16 | Migration test plus a grep that the outside-service dispatch is absent |
| A practice with no allowed channel is never listed, and at most 8 items appear | DL-17 | Weekly list test over the opportunities fixture |
| Suggestions older than 21 days are off the ranked list and on the Inbox shelf, still pending | DL-18 | Rank read and shelf read on one fixture |
| The phone and desktop list render in both themes with each mockup state | DL-9 to DL-15 | App browser test at 1440 × 900 and 390 × 844, dark and light |

## After release

The coordinator checks production read-only the morning after deploy: count of `doc_work` rows by state for each partner, the newest item's rank reason on Home, and that no `reply_draft` from `doc_work` left `pending_review` without a partner send. Stop and switch the event sweep off (the existing feature switch per kind) if any business record changed without a decision row, or if a mail claim offered tools.
