# Calendar

Calendar can show both partners' dated next steps, critical dates, Outlook meetings, and planned tours.
Available items depend on the sign-in and data sources. With legacy sign-in and Deals routing off, Calendar shows only critical dates.

## What a partner sees and does

- Switch between **Month**, **Week**, **Day**, and **List**. A phone opens on **List** unless the address names a view; a computer opens on **Month**. On a phone the List view keeps its controls on one row and leaves out the period and count, since the agenda names its own days. Month, Week and Day keep Previous, Next, the period, **Today** and the view switcher on one row. Previous and Next move by one month, week, or day. **Today** opens Day view and focuses today's date.
- Month shows items on each day. On a wide screen, a count opens items that do not fit. On a phone, the day shows all its items. Week shows the days and their items.
- Day shows a 24-hour timeline in Central time, with timed Outlook meetings at their start times. Overlapping meetings sit side by side. An all-day band above the timeline holds next steps, critical dates, all-day meetings, and date-only planned tours.
- The Month, Week, and Day toolbar counts items by type for the period shown. It counts each late step once when today is in the period. The count stays readable when the toolbar wraps, and the Updated time stays with Refresh. [Header design rule](../design-principles.md#2-header-height-one-bar-and-one-toolbar-row)
- Select a day or an item to open the day's list. An empty day says “No events scheduled.” The list opens beside the calendar on a wide screen and in a bottom sheet on a phone. Use **Close day** to close the list.
- The day's list shows each item's type, owner, and title. It also shows the related record, instruction, or time when available. Linked records open their pages.
- Late next steps remain on their due days and also appear in today's Late group.
- **Coming up** shows upcoming dates and their items in Week view and in phone Month view. Select a date to open its day list.
- In Month, Week, and Day, a separate “without a date” chip appears when Calendar has items with unreadable dates. Select it to see those items and open their linked deals.
- **Refresh** reads the calendar again.

## Critical dates

The switched Calendar shows proposed and confirmed dates on active, open deals.
It labels proposals and links dates to their deals. Partners confirm or resolve
dates on the deal. Home Coming up and Calendar List use confirmed dates.

With `DEALS_READ_SCHEMA=next`, `GET /api/engine/calendar/critical-dates` returns
`calendar-critical-dates.v1`. Each critical date has `id`, `deal_id`, `deal_name`,
`owner`, `kind`, `due_on`, `done: false`, and `status` set to `proposed` or
`confirmed`. Both statuses have `movable: false`. The response includes each
eligible date once, ordered by `due_on` and then `id`. The legacy response
retains its existing fields.

## Next steps

The switched response includes `next_steps` for dated open steps on deals,
leads, vendors, and buildings. Each row has the exact step `id`, its `record_kind`
and `record_id`, the saved Central `due_on`, and `movable: true`. `change_id` is
the latest numeric step change ID, or `0` when the step has no history.
For Lead steps, `open_url` opens the lead by party ID or opens its Prospects
follow-up when the record is in that lane.

To move a step, send its `id` in the save path and its `change_id` as
`seen_change_id` with `strict_version: true`. Calendar skips the save when the
selected day equals `due_on`. Undo sends `undo_move: true`, the move's returned
`change_id`, and the original day. A regular move sends no Undo flag. On
`409 version_conflict`, reread the step to show its current date. [Door 18](../new-database.md#18-next-steps)

To add a step on a day, use Door 18 with `deal_id` for a deal or `party_id` for
a lead or vendor and the selected `due_on`. On `409 open_step_exists`, the
existing step keeps its date. After a successful add, reread Calendar using the
returned `next_step_id` to identify the new row.

## Calendar List

- **Both**, **Joe**, and **Dell** filter by the step owner or the deal owner for a contract date. Both includes unassigned steps. List includes every open step, including past, held and undated steps, and confirmed dates on active open deals from today forward.
- Time order shows **Late**, **Today**, **This week**, **Next week**, **Later**, and **No date**. Day boundaries are Central. After Today, the week groups run through this Friday and next Friday. Deal order groups rows by deal, followed by **Unassigned** and **Other records** where applicable.
- Open a row beside List to see its exact step or critical date on the related deal, lead, client, or vendor. Close to return to the owner filter, grouping and exact row position. A row without a supported side-panel destination stays in List and can show its existing record link when available.
- A change to the owner or grouping, a refresh after saving, or a new Central day starts the list again.

[Calendar List engine read](../new-database.md#calendar-list-read) · [Open beside](../side-panel/flows.md)
