# Flows

Slices, trace rows and review findings cite these step IDs. Never renumber a step.

Every step reads the same Home payload Home reads today: the dashboard, meeting reviews, critical dates, meetings, tours, Doc watches and the Deal and Lead boards. No step adds an Engine route, query, field or command. The actor is the signed-in partner on their own Home. Partner Cover, the standalone Inbox and the legacy three-tile Home are out of scope and stay as they are.

## HM-1 Open Home in the remembered view

- Inputs: the signed-in partner opens `/` on a device. The device preference `doctorcre.home.view` holds `"desk"`, `"memo"`, nothing, or another value. Storage may be unavailable.
- Result: `"memo"` opens Memo. Anything else, including a missing value, an unknown value or storage that throws, opens Desk. A storage failure is not reported to the partner and does not block Home. Next: HM-3 chooses the open move.
- Saved fields: none on the Engine. The device preference is only read here.
- Effects: the header shows a two-option `Desk | Memo` switch with the current view pressed, beside the Central date. The preference is read before Home first draws, so a Memo partner never sees Desk flash first.

## HM-2 Switch between Desk and Memo

- Inputs: the partner presses Desk or Memo in the header switch, or uses the switch's keyboard arrows. Allowed only while no decision is mid-save (the same lock that disables the move filter today).
- Result: Home redraws in the chosen view from the data already loaded. The selected move stays selected. No read is repeated. While a decision is saving, the switch is disabled and nothing changes.
- Saved fields: device preference `doctorcre.home.view` = `"desk"` or `"memo"`. A failed write keeps the chosen view for this visit only.
- Effects: the pressed state moves. Focus stays on the switch. Reloading Home on the same device opens the chosen view. Another device keeps its own choice.

## HM-3 Pick the lead move

- Inputs: the ordered moves Home already builds (Overdue, Today, This week), each with its kind, group, due time and, for deal work, the estimated fee already in the Home read.
- Result: Home opens the lead move. Work already in motion, such as a reply waiting to send, is never the lead. Among the rest, in the earliest group that has any: (1) the most days late; (2) otherwise the nearest timed move today, a meeting prep or a confirmed date, by Central time; (3) otherwise the move with the largest estimated fee; (4) otherwise the first move in the queue. With no move needing a decision, nothing is selected and the empty message shows.
- Saved fields: none.
- Effects: Desk opens the lead in the Decision Workbench and marks its queue row. Memo expands the lead's card. Doc's read names the lead and why. A partner's own selection always wins until they leave Home or the move leaves the queue.

## HM-4 Read the day across the Day Ribbon (Desk)

- Inputs: today's or tomorrow's meetings and tours (as the schedule rail reads them now), the estimated fees on open moves, and the current private Doc watch result.
- Result: one horizontal band above the studio with up to three cells. **Schedule** lists the day's meetings as time-and-title chips in order, marks the next one and dims ended ones, and opens Calendar. **Stakes in play** shows the summed estimated fee of the distinct deals in today's open moves, the count of those deals and the overdue count. **Doc watch** shows the one watch result that needs the partner, opening the existing watch dialog. With no watch result needing attention, that cell is absent and the other two share the band. A failed meetings read says "Meetings unavailable." in the Schedule cell and the other cells still show.
- Saved fields: none.
- Effects: there is no third vertical rail. The ribbon is one line tall on desktop. When the Engine advances the agenda, Schedule reads Tomorrow and its Calendar link opens that day, as the rail does now.

## HM-5 Work the left column (Desk)

- Inputs: the same moves, filters and read statuses as today's Your Moves queue, plus Doc's read and the Deal and Lead boards.
- Result: a 360 to 380 pixel column from top to bottom: **Doc's read** (one short paragraph about all of today's moves, whatever the filter: HM-3's lead and the next meeting), the All, Email and Tasks filter with counts, the grouped moves with their domain-first tags, then the board counts at the foot. The Deal Board keeps Negotiating, Site Selection and Closing Soon. The Monday Territory Radar card follows the boards on the days it shows today. Changing the filter selects that filter's lead move.
- Saved fields: none.
- Effects: the column scrolls on its own. Inquiries, read-failure lines and No open moves keep their current wording and order inside the list.

## HM-6 Decide in the Decision Workbench (Desk)

- Inputs: the selected move.
- Result: the right workspace shows the same move card Home shows now, centered at 680 pixels with calm space either side: tag, title, facts, evidence, draft editing, Ask Doc under them and the same action buttons. Mark done, Snooze, Drop, scheduling and sending call the same Engine commands with the same bodies.
- Saved fields: whatever each existing action saves today, unchanged.
- Effects: the workbench scrolls on its own. A refresh that changes the open move updates its title, tag and facts in place, as now.

## HM-7 Open Doc beside the workbench

- Inputs: Alt+J, the navigation Ask Doc link, or sending a question from the workbench's Ask Doc box.
- Result: the Doc companion docks at the right as it does across the app. On Home the workbench gives up its outer calm space first, so the queue keeps its width and the move card fills what is left. Closing Doc gives the space back and the card returns to its centered 680 pixels. On a phone, Doc opens as today's full sheet and dismissing it returns to the same move.
- Saved fields: none.
- Effects: no horizontal scrolling at any width. Doc's suggested question follows the selected move, as now.

## HM-8 Read and act in the Monday Memo

- Inputs: the same moves, selection and actions as Desk.
- Result: one centered 680 pixel column: Doc's read as the memo's opening paragraph, then the moves under quiet Overdue, Today and This week labels. Exactly one move is expanded at a time, showing the same move card and actions as the workbench. Choosing another move collapses the open one and expands the new one. There is no filter, no queue column and no Day Ribbon. The Deal and Lead board counts and the Territory Radar card close the memo.
- Saved fields: none beyond each action's existing saves.
- Effects: the expanded card stays in view after it opens. Opening Doc docks it beside the memo, and the memo column narrows instead of the page scrolling sideways.

## HM-9 Finish a move in either view

- Inputs: Mark done, Snooze, Drop or a send on the selected move, in Desk or Memo.
- Result: after the Engine confirms, Home opens the next lead move by HM-3 in the same view. Undo appears where the change supports it. A version conflict, an uncertain outcome or a refusal shows its existing message and leaves the move selected.
- Saved fields: exactly what the action saves today. Desk and Memo send identical requests.
- Effects: Doc's read, the filter counts and Stakes in play update from the refreshed read.

## HM-10 Fit a phone and a tight desktop

- Inputs: a 390 by 844 touch screen, or a 1280 by 640 desktop window, in dark or light theme.
- Result: on the desktop window, Home fits one screen: the page never scrolls, the left column and workbench scroll on their own, and the ribbon stays one line. On the phone, Desk shows the next-meeting strip, Stakes in play and any watch result, then Doc's read, the filter and the moves, then the boards. Tapping a move opens today's detail sheet with its actions at the bottom. Memo on the phone shows Doc's read and the moves, and tapping a move opens the same sheet.
- Saved fields: none.
- Effects: every control on a touch screen is at least 44 by 44 pixels, and nothing overflows sideways.

## HM-11 Keep partial reads honest

- Inputs: any one of the dashboard, meetings, critical dates, meeting reviews, watches or boards failing or still loading.
- Result: each source shows its current status in its new place, and the rest of Home keeps working. Doc's read waits for the dashboard and says nothing about a source that failed. Stakes in play is absent until the dashboard loads. No open moves appears only after the dashboard, meeting reviews and critical dates load.
- Saved fields: none.
- Effects: no figure is invented or carried over from a failed read.
