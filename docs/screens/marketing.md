# Marketing

Partners plan and review the week's social posts, keep LinkedIn day-7 numbers complete, browse the Campaign Book, approve what the brain learns and connect their social accounts for direct publishing. The screen holds no marketing rule. Approval modes, rotation, rest dates, freshness, review windows and refusals come from the Engine. [Marketing engine drawing](../marketing-engine/README.md) · [Control room drawing](../marketing-ui-v2/README.md) · [Direct publishing drawing](../marketing-direct-publishing/README.md)

Marketing opens in **Mine** with the signed-in partner's accounts and shared company accounts. When other owners are available, the toolbar offers **All partners** and a button for each other partner or company, named from the Engine's partner list. **All partners** and each owner view are read only for posts, social accounts and guidance. The selected view carries across every tab in the `partner` URL query. The partner buttons stay on screen while another week loads.

The address keeps only values the screen can use. An unknown `partner`, `tab`, `view`, `format`, `approval` or `post` value is removed once without adding a history entry, and the screen shows the default. A `sign_in` value is always removed the same way.

## Layout

Open **Marketing** from the sidebar or the phone's bottom navigation.

On a computer (1024px and wider) Marketing is one bordered surface under the tabs, and the page never scrolls. The partner buttons and the week sit in one bar, then the sync notice, then Mine's four cells or the team snapshot, then the tab's own filters. These rows hold their place when a post opens. The work fills the rest: each calendar day, the List, an open post, the LinkedIn posts, the Campaign Book, each scorecard section and each brain column scrolls itself, and a hairline marks more below. Below 1024px the page scrolls, sections stack, and the partner, view and filter choices each keep one row that slides sideways. On a touch screen every control is at least 44px tall.

## Status strip and team snapshot

**Mine** opens Queue on four cells: posts awaiting your approval, your next automatic post, your own LinkedIn sync, and how many Mine accounts have a post this week. The counts include shared company accounts, so they match the Mine queue below. Each cell opens its view: the needs-approval filter, that post's review, LinkedIn day 7, or the full week.

**All partners** opens Queue on a team snapshot with one row per partner and company: awaiting approval, scheduled, published, next automatic post, accounts posting, LinkedIn sync and day-7 numbers. Companies keep no LinkedIn sign-in. Below the table sit the shared Meta sync and any office Mac sync that belongs to no partner. The snapshot scrolls inside its frame when there are many owners. Below 1024px each row becomes a card.

## Sync notice

A partner's LinkedIn Chrome sync that stopped at a sign-in page asks that partner, in **Mine**, to sign in on the office Mac. Another partner's view names whose sync needs a sign-in. A sync stopped by a changed page says so with its reason. No other partner's notice appears in **Mine**, and **All partners** shows sync states in the snapshot instead of a notice.

## Queue

Queue opens as a Monday-to-Sunday **Calendar** in Central time, with today marked. Each card shows the platform, time, first image or a PDF or video tag, the status and, outside **Mine**, the owner. **List** (`view=list`) keeps the day-grouped list. The platform and focus filters apply to both. **Needs review**, **Revisions & Paused** and **Approved** show counts for the selected platform. A checkmark identifies a partner-approved post. Automatic posts show **Scheduled**.

A card or row opens the review workspace (`post`): beside the week on a computer, where the calendar slides to keep the card in view, and a sheet above the bottom menu on smaller screens. Escape or Close returns to the card. A carousel steps by Previous, Next, the thumbnails or the arrow keys. Open the quality summary to see each check's score, threshold and findings. A failed post says why in plain words, such as the account needing a new sign-in or the platform refusing it. Why this angle names each approved source and links it to Knowledge. While editing, Changes shows the words removed and added. **Save draft** keeps the caption for review. **Save & Approve** approves the new version in one step. A paused post or an open image revision blocks approval. When another edit lands first, the partner keeps their typed text and saves it onto the new version. Only the account owner or a partner using a shared company account can change a post, and only in **Mine**.

Click a slide or **Annotate image** to mark it with a numbered pin, a box or a freehand line. Each mark has a comment and, when the browser supports it, a dictation button. Submit the marks with an optional revision note. Open the revision banner to revisit the marks or dismiss the request. After a replacement arrives, **Compare v1 / v2** shows the original image, its marks and the current image.

**Pause** holds the post until a partner resumes it. **Change time** offers the next run, tomorrow at 8:30 AM Central, the next 8:30 AM Central slot available in the loaded queue for that account, and a manual Central-time picker. Approving, pausing or requesting an image revision opens the next post needing review on the selected platform when one is available. On desktop, **J** and **K** move through the visible queue, **A** approves and **P** pauses or resumes. Shortcuts stay out of fields and the annotator.

## LinkedIn day 7

The Chrome sync is the normal source. Each view shows its own partners' sync lines and the Meta sync. While a sync is current and nothing is missing, the tab shows those lines and any measured posts in a collapsed list. A post past day 7 without its numbers asks its owner or a partner using a shared company account for each number or the reason it was not measured. All fields are required. A Chrome-measured post can be corrected once. A hand entry is final.

## Templates

The current Campaign Book designs, newest first, filtered by format (`format`) and approval (`approval`). An HTML design shows a live preview drawn in a sandbox that runs no script and reaches no other site. Each card shows its approval, whether it is new in the last 60 days, the accounts resting from it until a date, filtered to the partner view, and its day-7 result. The design count sits beside the filters. The gallery is read only.

## Scorecard

Last week's day-7 coverage and best format follow the selected partner view, as do the top and bottom posts by account. Idea and template averages carry their real names. Attributed leads, link clicks, the AI writing check pass rate and cold audiences describe the team.

**Paid ads this month** sits beside **Last week** on a computer. It compares paid and organic human clicks and leads for the current Central month. Paid results include spend against the ceiling, Meta impressions and link clicks, and cost per lead, with one row per ad. The pane appears when the month has a ceiling, ad results or inquiries. Under each of the paid and organic totals, the inquiry line counts new leads, known contacts and submissions to review.

## Brain & voice

**Needs your review** lists drafts and proposals beside the active rules on a computer and above them on a phone. In **Mine**, approve or decline a revision in one click, edit a draft or proposed rule, or approve all waiting revisions together. Generated lessons support approval and decline. Approved revisions take effect that day.

In **Mine**, use **Add rule** to write a shared claim, playbook or visual rule, or a private voice guide. Edit and retire active rules in their own sections. If someone saves a newer version while you edit, the form keeps your text. **All partners** and individual owner views show shared guidance and shared waiting revisions. Each partner can see their private voice guide and private drafts only in **Mine**.

## Accounts

One card per social account: platform and handle, the owner outside **Mine**, the connection (connected, sign in again by a date, sign-in expired or not connected), which publisher posts it now (Blotato, or directly from a Central date) and who signed in when. **Mine** lists the partner's own accounts and the company accounts. The cut-over date is read only.

In **Mine**, accounts the partner may manage offer **Connect** when unconnected and **Disconnect** when connected. A connection that is expiring or expired also offers **Sign in again**. Both sign-in actions open the platform's sign-in. **Disconnect** asks for confirmation inline. Direct posts from the account stop until it is connected again. Owner views and **All partners** are read only. The sign-in result and a finished disconnect each show once as a status line.

## Paid ads

**Paid ads** (`tab=ads`) shows the same ad account in every partner view. The month strip shows spend and commitments against the ceiling. Each ad shows its Facebook Page, tracked link, creative details, audience, placements, Central schedule and spend against its daily and total caps.

**New ad** starts from a published Facebook post. **Housing special ad category** starts on, sets ages to 18–65, requires a city radius of at least 15 miles and clears ZIP targeting and interests. The form shows Meta's daily budget as you enter the daily cap. Editing a draft saves a new version. Account partners approve the exact version after reviewing the confirmation, and can resume a paused ad once Meta confirms the pause.

Any partner can pause or stop an active ad. **Stop** and **Stop every ad** ask for confirmation inline. The ad card shows when Meta still has to confirm a pause or stop. [Paid ads drawing](../marketing-paid-ads/README.md)
