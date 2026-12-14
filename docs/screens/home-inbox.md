# Home

Home collects the moves, decisions, and meetings that need a partner's attention. The header shows the Central date, a **Desk | Memo** switch beside it, and **Ask Doc** (Alt+J) at the trailing edge. Each device remembers the choice in `doctorcre.home.view`. A missing, unrecognized, or unreadable preference opens Desk. Press either option or use the arrow keys while focused on the switch. The switch keeps focus and the selected move and uses the data already loaded. If the device cannot save a change, the chosen view lasts for the visit. A decision save disables the switch until it finishes. Partner Cover is in the sidebar account menu.

## Desk and Memo

Desk has a 48 px Day Ribbon above two work areas. A 360–380 px column starts with the **Doc's read** card, then shows the All, Email, and Tasks filters across the column with counts, the grouped moves, and the boards and Territory Radar at the foot. The **Decision Workbench** centers the selected move in a 680 px card. One header strip names the move's kind and record with Open deal or Open record. The title follows with the estimated fee and due date when known, then **Doc's take** when Doc drafted or prepared the move or it leads the queue, the facts on one card, the draft editor where available, Ask Doc, and the actions. A step's items list under its facts as rows with a status ring, each marked done or reopened in one click, never as checkboxes. The actions, including **Talk to Doc**, stay at the bottom of the workbench.

Memo puts **Doc's read** at the top of one centered, 680 px column. Moves follow under Overdue, Today, and This week. Opening a move collapses the previous card and brings the new one into view with the same evidence and actions as Desk. The open move's row keeps its kind, record and due date, and its title shows once, in the card. The boards and Territory Radar close the memo. The Day Ribbon and filters belong to Desk.

Doc docks on the right when opened with Alt+J, the navigation link, or a question sent from the move. Desk gives up the space around the workbench first. In a tight desktop window with Doc docked, the queue can narrow to 300 px and the card reflows. Memo narrows its column when Doc docks. Closing Doc restores the centered card or column.

At 1280 × 640, Desk fits the window with a one-line ribbon. The queue and workbench scroll independently. Home draws the queue, Doc's read and the workbench once the dashboard and critical dates have answered, holds the 48 px ribbon while calendar meetings load, and keeps an open move in place if later reads arrive. On a phone, Desk shows framed strips for the next meeting, Stakes in play, and any Doc watch above Doc's read, the filters, and the moves, each move on its own card. The boards follow the moves. Both views open a move in the same detail sheet with actions at the bottom. Doc opens as a full sheet and dismissing it returns to the same move. Both themes fit the viewport width and give each touch control a target of at least 44 × 44 px.

## Your Moves

The queue combines email, steps, dates, meeting prep and reviews, partner asks, and quiet leads and vendors. Tasks includes all work outside the Email filter. Snoozed and held work stays off Home until it returns, once. Work already in motion, such as a reply waiting to send, stays in the feed.

Home opens the lead move in the first group with a decision to make. The oldest overdue move takes priority, followed by the nearest scheduled move today, the largest estimated fee, and then the first eligible row. Work in motion is ineligible. The partner's own selection stays open until they leave Home or the move leaves the queue. Changing the Desk filter opens that filter's lead.

Doc's read uses the full queue in either view. It summarizes the move count, the lead and its reason, and the next meeting when available. When the queue holds work Doc prepared, a line under it counts the reply drafts waiting for review, the meeting briefs, and the replies already in motion. Home composes it on the device once the dashboard loads and leaves out information from failed reads.

A move whose saved subject is not a deal, such as a mail review or a client's own task, shows deal context from the strongest evidence only: an explicit deal or a building's only open deal, then the deal its exact source email or call is filed to, then the one open deal where the party is the represented client. More than one deal, a removed link, or parked or ended work at that step shows no deal rather than a different active one. The move still saves against its own IDs. A partner-owned task for a client with one active deal joins Home this way without replacing that deal's own tasks.

A request to file an email to a deal leaves Home, its counts and attention once the email sits on the proposed deal, or once a deal-only question is answered by filing the email to a deal after it was asked. A correction asked after the filing, a vendor question and a reply that failed to send stay. Accepting a filing request opened before that filing is refused as out of date, so it cannot move the email or create a second deal; the request and the email's link stay as they were. A partner's ask about such a request leaves Home and the attention badge with it, and a snooze it carried still holds its card. Email review titles name the email's subject so several emails from one sender stay distinct.

Home and Today leave out steps on parked deals and steps opened or due before a deal closed or died; the Deal Page still lists them. A step added after closing, such as a commission follow-up, still appears. An email that only copies the partner on mail addressed to someone else gets a summary but no move.

Each Your Moves tile leads with its record's domain, such as Deal, Lead, Client, Vendor Outreach, Vendor Nurture, or Building. A waiting action follows after a dot, such as Deal · Draft ready, Deal · File email, or Deal · Call follow-up. Work tied to an active deal reads Deal even when the contact is a vendor or the move is an email. A partner's ask names the partner after the dot. A confirmed date or meeting prep reads Deal · Dates or Deal · Prep. A reply draft takes the same deal or contact context from its own email's suggestions, never from another email in the thread or an open filing question. Two named deals show no deal. The reply still saves against its own draft. A review about a known contact with no deal leads with the contact's domain, such as Vendor Nurture · Review. An email with no record reads Email. A non-deal vendor with no recorded touch and no established or core relationship reads Vendor Outreach. Other non-deal vendors read Vendor Nurture. A service category never makes a vendor warm. A review card's action comes from its decision, so an older reply beside a filing request colors the tag as failed but never turns it into a Reply. A deal step keeps its instruction even when it mentions a vendor. The tile shows the record and due date when known, a dot for its line of work (red when late or failed), a Doc mark when Doc drafted or prepared it, and the deal's estimated fee. A step drawn from email adds **Action owed** when the partner owes it or **Follow up** when someone else does. When the email stated no date, the step stays under Today and the pane shows no due date.

Ask Doc from navigation offers a starting question about the selected move. With no move selected, it starts on Home. The Ask Doc box in the card scopes the question to the linked record. An inbox item or critical date linked to an open Local Deal shows the deal's stage, a distinct next step, and the last contact when available. Open record or Open deal in the card header goes to the source record or exact review.

A follow-up appears only in prep when a current meeting brief covers the same deal, occurrence and action. Cancelling the meeting, losing the brief or receiving a stale calendar restores the open action once. Held, snoozed and waiting steps stay out of prep. A snooze expires at the same instant for Home and the meeting brief. Your Moves and the Home badge drop the standalone reminder while the meeting covers it. The prep also shows recent deal activity. Open deal goes to the linked deal, and Ask Doc uses the deal's context.

Home reads carry the same estimated fee and target size as Deal detail. Moves and Today reminders with a deal ID use `deal_phase` for the phase label. Meeting prep uses its existing `phase`.

Quiet leads and vendors close out Today as Lead, Vendor Outreach or Vendor Nurture. Clients, deal clients, leads linked to a client and contacts under any hold never appear, and they are left out before each partner's list is cut to size. The tile names the contact and shows the company, specialty, and location when known. A nudge never offers an address that is held, even when the hold came through another contact who shares it. They have no due date and never count as overdue. The pane header names the contact, and the pane explains why to reach out and shows the last contact's date, kind, and summary when known. A long summary ends at a whole word with an ellipsis. Ask Doc starts with "Want me to check in with an email?"

For a quiet contact, warm reply, or Vendor Outreach or Vendor Nurture task with a contact, the signed-in partner can edit a draft in the pane. The draft uses contact details and a suggested check-in. A specialty reads "your work in" it; a job title reads "your work as" it, never as a specialty. It leaves out internal task wording. **Copy draft** works without an email address. **Open in Mail** appears when the contact has an address. Home never sends the draft.

A link above the moves opens **Inquiries** for unanswered requests assigned to this partner or available to claim. Reading a request leaves this reminder in place.

A warm reply to a campaign appears under **Today** for the partner who sent the outreach. The pane shows the sequence, touch and reply time. **Open** goes to the lead profile. The move clears after that partner logs a follow-up on the lead. A reply from a contact who has since become a client or come under a hold offers no outreach; the reply itself stays on the lead. When the lead's address is held through another contact, the move stays but offers no address.

Home orders confirmed dates and meeting prep by Central day and time. The viewer's dates come first on a tie. Warm replies appear before routine decisions in Today and replace older quiet reminders for the same lead. Quiet vendors and later follow-ups stay visible.

A failed or incomplete read identifies the affected source and keeps the other moves available. The queue shows **No open moves** only after the dashboard, meeting reviews, and critical dates have loaded, including when every item is snoozed or held.

Mark done advances to the next lead in the current view after the Engine confirms it and offers Undo when the change supports reversal. Snooze retains the underlying work and returns it at the chosen time. Drop collects a reason. Related copies of the same responsibility can share one decision while keeping their individual sources. A saved determination, a version conflict, and uncertainty about the outcome each have their own visible result.

## Schedule and boards

**Schedule** lays the day out on a 7 AM to 7 PM Central scale with hourly ticks. Each meeting's time and title chip starts at its time, and planned tours and all-day meetings sit before the scale. Ended meetings dim and the next meeting is highlighted. Today's ribbon marks the current time and says how long until the next meeting. The Calendar link ends the rail. When the Engine advances the agenda, Schedule and the phone Next strip show Tomorrow, and the Calendar link opens that day. When meetings fail to load, Schedule says **Meetings unavailable.** An ended meeting can require a separate outcome review. Confirmed critical dates from today through the next 14 days appear in Your Moves. A passed critical date has simply passed: it never appears under Overdue or reads as days late. Proposals stay in deal review. [Calendar](calendar.md#critical-dates)

**Stakes in play** holds its place in the ribbon and fills in after the dashboard loads. It shows the estimated fees for distinct deals in today's moves as one figure, the number of deals with a fee (or "No fees listed" when none carry a fee), and the overdue move count.

**Doc watch** appears when the current partner has a [watch result](doc.md#watch-this) that needs attention. A matching source takes priority. The cell opens the watch dialog. Doc-only and snoozed results stay out of the Home suggestion. An active watch leaves the business task count and the original move as they are.

Deal Board shows the active total in its heading and lists Negotiating, Site Selection, and Closing Soon below. The figures count active Local Deals from Research onward. Lead Board shows Hot Leads, Engaged, and ETL Sent. The Lead Board uses the Opportunity stage as its interim measure for ETL Sent. A failed read shows its own status and keeps any figures already loaded.

From Monday 06:30 through Wednesday 23:59 Central, the Monday Morning Territory Radar card follows the boards. It shows the week, the Top Don't-Miss count, stories and stage moves, and up to three top signals with corridor, a Moved from badge, confidence, and Pinned or Watching. Each signal opens on [Territory Radar](territory-radar.md), and Open Territory Radar opens the weekly snapshot. A missed Sunday harvest shows a warning with the last finish time. A quiet week shows one line and a link to All Signals. The card reads on its own: with no snapshot stored it stays hidden, and a failed read shows Retry and keeps any snapshot already loaded. Collapsing it lasts for that week in the browser session. Sign-out removes it at once.

## Email and Inbox

Home shows the latest email first and summarizes earlier emails in dated bullets. Expand the list to read those emails from newest to oldest.

Email reviews separate the latest sender's words from quoted history and link to the exact source. The mailbox owner edits and authorizes the draft and recipients. The Engine checks the mailbox’s Outlook sender before scheduling and again before release. If the sender is unavailable, the draft stays editable. A scheduled reply can still be cancelled before dispatch. Existing direct mailbox delivery remains separate. A reply with an uncertain outcome stays pending until it can be checked. [Reply drafts](../new-database.md#reply-drafts)

The standalone Inbox keeps the exact card links and shelves for work in progress, held, snoozed, done, and settled. Home omits completion history. Updates is no longer a separate screen; its address opens Home.

## Cover

Partner Cover exposes authorized shared responsibilities with their sources. Private email reviews and send authority stay with the mailbox owner. Partner asks retain the affected record and author.

## Reports

Reports opens the charts formerly reached from Home. Existing `/?view=charts` links still work. The counts cover the open board by phase, deal type, segment, market, attention, operating state, coverage, accounts, and owner, plus historical client fit. Slice controls filter the data already loaded. On a phone, chart sections stack in reading order.
