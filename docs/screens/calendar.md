# Calendar

Calendar answers when either partner's work and commitments happen. It shows dated next steps, proposed and confirmed critical dates, Outlook meetings and planned tours in Central time. A shared meeting appears once with both owners. A meeting spanning midnight remains on its start day.

## What a partner sees and does

A phone defaults to List and a computer to Month unless the address names a view. On a phone List keeps its controls on one row without a period or count; Month, Week and Day keep navigation, period, Today and the view switcher on one row. Below 360px wide the view switcher takes its own row and List hides the Updated time from sight, keeping it for screen readers.

The Calendar toolbar deliberately retains the period count by item type in Month, Week and Day. Count a late step once when today is in the displayed period. On a computer the toolbar is one row; a narrow one shows the views as icons. Keep Updated beside Refresh. [Header design rule](../design-principles.md#2-header-height-one-bar-and-one-toolbar-row)

From 1024px wide Calendar is one bordered surface that fills the screen without page scroll, and the day's sheet or a List item opens beside it on a seam. Narrower, the day opens as a bottom sheet. A phone, or a turned touch screen, reads Month and Week as rows by day, and the turned screen scrolls to a full-height Day timeline. A list or column that scrolls shows a solid line at the edge that hides more.

The wide Month fits the complete grid on screen, with a per-day overflow count. Day separates timed meetings from all-day work and preserves real overlaps. Late steps remain on their due day and also appear by name today. Past meetings and tours are settled, not late. **Today** opens and focuses today's Day view without opening its sheet.

An item shows its type and owner, the action or title, its related record, and its time or lateness when known. Keep the selected day and last successful result after a failed refresh and offer Retry. A signed-out view clears private data.

## Critical dates

Open a proposal on its deal to confirm or resolve it. Calendar labels proposals and includes them in the toolbar count. Home Coming up and Calendar List show confirmed dates only. Dates with an unreadable day stay reachable from the header rather than being assigned a day.

## Next steps

A move starts on the step's saved due date, which can differ from today's Late group. The keyboard and touch route support the same move as drag. Undo restores the prior date only while the observed move still owns that version. A newer save becomes the displayed date. If an open ordinary step already exists for the chosen owner and record, show it rather than silently overwriting it. [Next-step boundary](../new-database.md#18-next-steps)

## Calendar List

List includes held and undated open steps. Both includes unassigned work. Group by Central time or by deal. Opening the exact item beside List preserves the owner, grouping and position when the partner returns. [Open beside](../side-panel/flows.md)
