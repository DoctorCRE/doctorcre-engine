# Verification

`tw check-gate1 docs/home-desk-memo --at <drawing commit>` checks the committed folder. Add `--board <board-dir>` for approval. Keep the receipt in the dispatch brief.

## Synthetic scenario

All records are made up. The partner is the fixture partner signed in through the existing Home browser harness (`app/test/home-columns-fixture.ts` routes). The clock is Monday, December 14, 2026, 8:05 AM Central. Each run starts from a fresh browser context with empty local storage, so the view preference starts missing. Reset by closing the context.

Starting Home read:

| Move | Source | Group | Deal | Estimated fee | State |
| --- | --- | --- | --- | --- | --- |
| Send the revised floor plan | next-step reminder, due today | Today | Harborview Family Dental | $18,400 | needs a decision |
| Re: Suite 300 counter | reply draft | Today | Brightwater Pediatrics | $54,200 | needs a decision |
| Elena Vance · Coastal Build-Out / Medical GC · Tampa | quiet vendor | Today | none | none | needs a decision |
| Confirmation to landlord | reply waiting to send | Today | Cypress Ridge Dermatology | $62,400 | in motion |

Meetings today: 10:30 AM "Expansion call" (Cypress Ridge Dermatology) and 1:30 PM "Lease review" (Meridian Medical Plaza). No tours, no meeting prep, no critical dates, no Doc watch result that needs attention.

Why this fixture reveals a wrong build: the queue's first row is the Harborview step, so a build that keeps "open the first row" opens the wrong move. The in-motion Cypress Ridge reply has the largest fee, so a build that ranks by fee without skipping work in motion opens the wrong move. Adding a meeting prep then shows whether time outranks fee.

| Checkpoint | Step | Action | Expected | Preview text |
| --- | --- | --- | --- | --- |
| S01 | HM-1, HM-4 | Open Home at 1280 by 640 with no saved view | Desk is pressed. The ribbon shows 10:30 AM Expansion call marked next, then 1:30 PM Lease review. Stakes in play reads $135,000 in 3 deals, none overdue. No Doc watch cell. No third column. The page does not scroll. | |
| S02 | HM-3, HM-5, HM-6 | Read the left column and workbench without clicking | The workbench shows "Re: Suite 300 counter" for Brightwater Pediatrics and its row is marked. Doc's read reads "4 moves. Start with Brightwater Pediatrics: largest fee today. Next meeting 10:30 AM." Filter counts read All 4, Email 2, Tasks 2. Deal Board counts sit at the column foot with Site Selection. | Start with Brightwater Pediatrics: largest fee today. |
| S03 | HM-3 | Reload with one change: a meeting prep brief for the 10:30 AM Expansion call on Cypress Ridge Dermatology | The workbench opens "Prep for Expansion call". Doc's read starts "5 moves. Start with Cypress Ridge Dermatology: 10:30 AM prep." The in-motion reply is still not selected. No Engine write was sent. | |
| S04 | HM-2, HM-8 | From S02, press Memo, then reload | Memo stays pressed after reload. One centered column shows Doc's read, then the moves with "Re: Suite 300 counter" expanded and the others collapsed. No filter, no ribbon, no queue column. Local storage holds the Memo preference. The Engine received reads only. | |
| S05 | HM-8, HM-9 | In Memo, choose Mark done on "Re: Suite 300 counter" and let the Engine confirm | The request body equals the one Desk sends for the same card. "Send the revised floor plan" expands next. Doc's read reads "3 moves. Start with Harborview Family Dental: largest fee today. Next meeting 10:30 AM." Undo is offered. Stakes in play would read $80,800 in 2 deals after switching back to Desk. | |
| S06 | HM-7, HM-10 | Switch to Desk at 1280 by 640 and press Alt+J | Doc docks at the right. The queue keeps its width. The workbench narrows instead of the page scrolling sideways: page scroll width equals its client width. Closing Doc returns the workbench to 680 pixels, centered. | |
| S07 | HM-10 | Open Home on a 390 by 844 touch screen in light theme, then dark theme, in both views | Every button and row is at least 44 by 44 pixels. No sideways overflow. Desk shows the next-meeting strip, Stakes in play, Doc's read, the filter, the moves and then the boards. Tapping a move opens the detail sheet with its actions at the bottom, in Desk and in Memo. | |
| S08 | HM-1, HM-2 | Open Home with local storage throwing on read and write, then press Memo | Desk opens. Memo shows after the press for this visit. No error message is shown and Home still loads its moves. | |

**Must stay unchanged in every row:** the set and order of Engine requests other than the confirmed action in S05; Partner Cover; the standalone Inbox; the legacy three-tile Home; the Deal Board's Negotiating, Site Selection and Closing Soon labels and counts.

## Checks on the integrated build

| Assertion | Step | How it is checked |
| --- | --- | --- |
| The lead rule's four tiers and the in-motion skip | HM-3 | Unit tests beside the moves queue: overdue most-late wins; nearest timed move wins over fee; largest fee wins; first row when no fees; in-motion never chosen; empty list chooses nothing |
| Doc's read wording, plural forms and missing next meeting | HM-3, HM-5 | Unit tests of the Doc's read composer with 1 move, overdue moves, a lead with no record name and no meeting ahead |
| Stakes in play counts each deal once and ignores moves without a fee | HM-4 | Unit test with two moves on the same deal and one with a null fee |
| The view preference reads only "memo" as Memo and survives a throwing storage | HM-1, HM-2 | Unit test of the preference helper with missing, unknown, "memo" and throwing storage |
| A failed meetings read shows in the ribbon and leaves moves working | HM-4, HM-11 | Browser test with the meetings route failing |
| The ribbon reads Tomorrow when the agenda advances | HM-4 | Browser test using the existing tomorrow-agenda fixture |
| Changing the filter selects that filter's lead | HM-5 | Browser test: Email filter opens the Brightwater reply; Tasks opens the Harborview step |
| No gradients, blur, raw colors or new font sizes in the changed styles | HM-10 | `npm run check` style and design lints already in the suite |
| Existing Home browser tests keep passing after the rail is removed | HM-4, HM-5 | Updated column, bento and calendar-fit browser tests |

## After release

The coordinator signs in to production as the owner through the Chrome extension, opens Home at 1280 by 640 and on a phone-sized window, confirms Desk opens with the ribbon and no third column, switches to Memo, reloads, and confirms Memo persists, then switches back to Desk. The check only reads and toggles the device preference: it takes no move action. If Home fails to load moves, a third column reappears, or the page scrolls sideways, revert the merge commit through the normal queue.
