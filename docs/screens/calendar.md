# Calendar

Calendar can show both partners' dated next steps, critical dates, Outlook meetings, and planned tours.
Available items depend on the sign-in and data sources. With legacy sign-in and Deals routing off, Calendar shows only critical dates.

## What a partner sees and does

- **Month**, **Week**, and **Day** change the view. Previous and Next move through periods. **Today** opens today's Day view.
- Month shows items on each day. On a wide screen, a count opens items that do not fit; on a phone, the day shows all its items. Week shows the days and their items. Day shows an hourly timeline for timed meetings and a band above it for next steps, critical dates, all-day meetings, and date-only planned tours.
- Select a day or an item to open the day's list. An empty day says “No events scheduled.” The list opens beside the calendar on a wide screen and in a bottom sheet on a phone. Use **Close day** to close the list.
- The day's list shows each item's type, owner, and title. It also shows the related record, instruction, or time when available. Linked records open their pages.
- Late next steps remain on their due days and also appear in today's Late group.
- **Coming up** shows upcoming dates and their items in Week view and in phone Month view. Select a date to open its day list.
- The “without a date” chip opens a list of items whose dates could not be read. Linked deals open from the list.
- **Refresh** reads the calendar again.

## Critical dates

The switched Calendar shows proposed and confirmed dates on active, open deals.
It labels proposals and links dates to their deals. Partners confirm or resolve
dates on the deal. Home Coming up and Calendar List use confirmed dates.

With `DEALS_READ_SCHEMA=next`, `GET /api/engine/calendar/critical-dates` returns
`calendar-critical-dates.v1`. Each critical date has `id`, `deal_id`, `deal_name`,
`owner`, `kind`, `due_on`, `done: false`, and `status` set to `proposed` or
`confirmed`. The response includes each eligible date once, ordered by `due_on`
and then `id`. The legacy response retains its existing fields.
