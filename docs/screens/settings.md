# Settings

Settings is where a partner changes how the app works for them. It opens from the account menu.

## Layout

The header says Settings and shows links to the sections available to the signed-in partner. The sections sit in one column up to 720px wide aligned with the title, each under its heading with a hairline between them. Each setting is one row: its name and a short hint on the left, its control on the right.

App status shows the verified Outlook reply sender for the signed-in mailbox or explains why scheduling is paused. Refresh checks the mailbox and the app build again.

The sections are App status, General, Notifications, Theme, Contract-date warnings, Commission splits, Sign-ins, Claude connections and, when Doc is linked, the Doc sections.

## Saving

A section with fields to fill has one Save. It is neutral while nothing has changed and turns orange once something in that section has. After a save it goes back to neutral. A switch or a menu that applies on its own, such as Open on, saves when it changes.

## Commission splits

Joe and Dell each have a card with their current split and closed volume. Save applies to that card. A blank graduation threshold keeps the graduation inactive. If another save changed the card while it was open, reload Settings to see the current rules.

## Single-key shortcuts

General has a Single-key shortcuts switch. It is on by default. Off, single letters such as J, K and E do nothing, while shortcuts that use Command or Control keep working. The choice is kept on this device.

## Theme

Your theme choice applies immediately on this device, including in read-only sessions. The account menu remembers the last light and dark theme you chose when you switch between modes.

## Phone

On a phone the column fills the width inside the side gutters, the section links take a full scrolling line under the title, every control is at least 44px tall and nothing scrolls sideways.

## Doc preferences

When Doc suggests shorter drafts, the card appears below Draft length with three dated examples visible only to the signed-in partner. **Use** sets Draft length to **Short**. **Undo** restores the previous choice and stays available across reloads until the partner undoes or changes the setting. **Dismiss** closes the suggestion and leaves Draft length as it was.

### Remembered exclusions

Lists the signed-in partner's own **Not mine, remember this** rules with their reason and how many times each has blocked background Doc work, with the date of the last block. **Undo** stops the rule for new work. A read-only session sees the list with Undo turned off.

### Writing voice

Search your sent email and open a candidate in private review. If its wording is unavailable, verify it in Sent. Start with 12 client and 12 vendor examples across the four purposes when available. Skip generated, bulk, automatic, forwarded and uncertain messages. Write a new, de-identified example on an unrelated topic. Keep the rhythm and the ask in your own words.

Choose the audience and purpose, confirm that you sent and wrote the email, then review the exact sample under **Only me**. Check which model will process a draft before using a personal example. A Mac can call a remote model.

Both partners can read **House**. The designated partner can preview and approve an **Email example** or **Email profile**. For an **Email example**, write a new, de-identified example on an unrelated topic. Keep the rhythm and the ask in your own words. For an **Email profile**, describe the email style in your own words. To replace an item, withdraw it and approve the new text. Each example can be withdrawn from its own destination.

Under **Conversational voice**, write de-identified guidance with a shared source. Save a draft and open its exact revision in Knowledge to submit and publish it. To withdraw existing guidance, prepare a withdrawal, then submit and retire that revision in Knowledge.

## Source activity

Under App status, an Engine partner can choose Check sources to read a private snapshot. Check again requests a fresh snapshot. Neither action runs a job or changes Settings. Each row shows the latest successful observation when recorded, its age when checked and a recovery step when attention is needed. The public Status page has no source readings.

- Mail shows the mail collector's latest check, including checks that find no new mail. It turns Behind once a check is overdue by half its schedule, never sooner than 30 minutes, or when the latest check failed. A partner whose collector has never reported a check falls back to the last mail save.
- Calls and publications show the last recorded save. After 24 quiet hours their state is Unknown because silence alone says little about the connection. Additional mailbox enrollment is unreported. A scheduled post more than 15 minutes overdue or still publishing past that window shows Behind and the oldest due time.
- Outlook agenda age follows Calendar's 18-hour limit. Doc shows Current while the Mac's live link is connected. Otherwise it uses its 30-second recorded Mac heartbeat. The nightly checklist uses its most recent successful run, including empty runs, with 36 hours allowed for scheduling variation.
- Lead Radar checks each enabled automatic feed against its cadence. A failed collection or an empty collection after earlier writes from the same source shows Behind with its outcome. Territory Radar checks weekly and shows Behind when a source fails. An overdue feed shows Behind even if another feed recently succeeded. A missing or future reading gives Unknown.
- Deal PDF text checks current PDF versions with recorded bytes for produced text. The oldest unresolved time is the earliest filing without text. A receipt alone cannot establish searchable text.

These are stored observations. They cannot verify device connectivity, file retrieval or every nightly task. Mail, calendar, calls and Mac heartbeat belong to the signed-in partner. Shared jobs, publications and deal files reflect the brokerage.
