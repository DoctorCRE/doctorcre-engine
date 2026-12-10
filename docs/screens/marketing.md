# Marketing

Partners plan and review the week's social posts, keep LinkedIn day-7 numbers complete, browse the Campaign Book, approve what the brain learns and connect their social accounts for direct publishing. The screen holds no marketing rule. Approval modes, rotation, rest dates, freshness, review windows and refusals come from the Engine. [Marketing engine drawing](../marketing-engine/README.md) · [Control room drawing](../marketing-ui-v2/README.md) · [Direct publishing drawing](../marketing-direct-publishing/README.md)

Marketing opens in **Mine** with the signed-in partner's accounts and shared company accounts. When other owners are available, the band offers **All**, **Mine**, and a button for each other partner or company, named from the Engine's partner list. **All** and each owner view are read only for posts, social accounts and guidance. The selected view carries across every tab in the `partner` URL query. The partner buttons stay on screen while another week loads.

The address keeps only values the screen can use. An unknown `partner`, `tab`, `view`, `format`, `approval` or `post` value is removed once without adding a history entry, and the screen shows the default. A `sign_in` value is always removed the same way.

## Layout

Open **Marketing** from the sidebar or the phone's bottom navigation.

The header holds five tabs (Queue, Scorecard, Paid ads, Campaign Book, Accounts) and a quiet **New post** button, which opens Ask Doc because Doc drafts new posts. **Brain & voice** (`tab=brain`) and **LinkedIn day 7** (`tab=linkedin`) open from Accounts; while either shows, Accounts stays the selected tab and **Back to Accounts** returns there. The band under it holds the week stepper, Calendar or List, the partner view, a **N need approval** quick filter and **Filter** for channel and status (All, Needs approval, Approved, Published). A chosen filter shows as a chip with a remove button. When something is unhealthy the band shows one warning, and choosing it opens Accounts; when a desktop band gets tight the warning shortens to a few words (**Sign-in needed**, **Sync needs sign-in** or **Sync stopped**), then the band spaces its controls closer, and only a band too narrow even for that keeps the glyph alone. The full message stays as its tooltip and accessible label. A broken account sign-in comes first, then a LinkedIn sync waiting on a sign-in, then a LinkedIn page that changed, then a Meta or LinkedIn sync with no run in 48 hours (**Numbers stopped syncing**). Healthy shows nothing. The status line at the foot of the window gives the week's scheduled count and last week's reach.

On a computer (1024px and wider) the page never scrolls. The week, each tab and the 432px review pane scroll inside their own frames, and from 1280px and wider all seven day columns fit inside the week beside the docked pane without scrolling sideways. Below 1024px the page scrolls and the header and band condense to three rows plus a warning row only when a sync broke. On a touch screen every control is at least 44px.

## Queue

Queue opens as a Monday-to-Sunday **Calendar** in Central time. Each day heading shows the weekday and date, with today's date circled. Each post tile shows a 5:4 thumbnail (the first image, or a plain block with the first words and the PDF or video tag), the channel and time, one status (Needs approval, Approved or Published, or Paused, Image revision, Failed or Cancelled) on one line whenever the day is wide enough and, outside **Mine**, the owner. **List** (`view=list`) groups the same posts by day with 48px thumbnails. The quick filter and **Filter** apply to both.

Every drafted or scheduled post either **needs approval** or is **approved**, and a post that went live is **published**. A scheduled post whose latest text nobody approved needs approval, as does a paused post or one with an open image revision.

**Mine** is review-first. On arrival the earliest post that needs approval and is not paused or waiting on an image revision is selected and open in the pane beside the week. The pane shows Details or Doc: the full preview, Quality, Angle with each approved source linked to Knowledge, and Schedule. Its action bar offers **Approve**, **Edit** and **Skip this week**. After Approve the tile updates, the next waiting post opens, and a toast offers **Undo** for five seconds. Undo saves the same words again as a new, unapproved version. Skip this week pauses the post, and its Undo resumes it. With nothing waiting, or once the pane closes, the pane shows the week: how many posts need approval (or **All posts approved**), the needs approval, approved and published counts, accounts posting, the next automatic post and the LinkedIn sync. **All** shows a team snapshot there instead, with one card per partner and company: needs approval, approved, published, next automatic post, accounts posting, LinkedIn sync and day-7 numbers. Companies keep no LinkedIn sign-in. The shared Meta sync and any office Mac sync that belongs to no partner follow the cards.

On a phone the week reads as an agenda grouped by day. Tapping a post opens a full-width sheet with the same preview and the same three actions. The week summary or team snapshot follows the agenda.

A tile or row opens its post (`post`). Escape or Close returns to the tile. A carousel steps by Previous, Next, the thumbnails or the arrow keys. A video plays inline, and once a 9:16 Reel loads, **Safe zones** shades the top bar, caption area and side buttons that cover it on Instagram and Facebook. On Facebook, Instagram and LinkedIn, **Feed** cuts the caption where the feed hides the rest behind "… more" (125 characters, or 210 characters or three lines on LinkedIn), and an Instagram carousel notes that a reshow opens on slide 2. Editing always shows the whole caption. Open Quality to see each check's score, threshold and findings. A failed post says why in plain words, such as the account needing a new sign-in or the platform refusing it. **Edit** opens the caption with Changes showing the words removed and added. **Save draft** keeps the caption for review. **Save & Approve** approves the new version in one step. A paused post or an open image revision blocks approval. When another edit lands first, the partner keeps their typed text and saves it onto the new version. Only the account owner or a partner using a shared company account can change a post, and only in **Mine**.

Click a slide or **Annotate image** to mark it with a numbered pin, a box or a freehand line. Each mark has a comment and, when the browser supports it, a dictation button. Submit the marks with an optional revision note. Open the revision banner to revisit the marks or dismiss the request. After a replacement arrives, **Compare v1 / v2** shows the original image, its marks and the current image.

**Change time** offers the next run, tomorrow at 8:30 AM Central, the next 8:30 AM Central slot available in the loaded queue for that account, and a manual Central-time picker. On a computer, **J** and **K** move through the visible queue, **A** approves and **P** skips or resumes. Shortcuts stay out of fields and the annotator.

## LinkedIn day 7

Open it from **Accounts** with **LinkedIn day-7 entries**. A partner's LinkedIn Chrome sync that stopped at a sign-in page asks that partner, in **Mine**, to sign in on the office Mac. Another partner's view names whose sync needs a sign-in. A sync stopped because LinkedIn changed its layout says so with its reason. **All** shows sync states in the team snapshot instead.

The Chrome sync is the normal source. Each view shows its own partners' sync lines and the Meta sync. While a sync is current and nothing is missing, the tab shows those lines and any measured posts in a collapsed list. A post past day 7 without its numbers asks its owner or a partner using a shared company account for each number or the reason it was not measured. All fields are required. A Chrome-measured post can be corrected once. A hand entry is final.

## Campaign Book

The current designs, newest first, filtered by format (`format`) and approval (`approval`). An HTML design shows a live preview drawn in a sandbox that runs no script and reaches no other site. Each card shows its approval, whether it is new in the last 60 days, the accounts resting from it until a date, filtered to the partner view, and its day-7 result. The design count sits beside the filters. The gallery is read only.

## Scorecard

**Last week** spans the top as a row of numbers: day-7 coverage and best format, which follow the selected partner view, then the team's attributed leads, 30-day link clicks and AI writing check. **Channel rankings** span the width below it with one column per channel. The other sections pair up in columns at least 400px wide, one column on a phone, and long handles or captions wrap inside their own section. Top and bottom posts by account follow the partner view. Idea and template averages carry their real names. **Channel rankings** show one block per channel for posts 7 to 30 days old, busiest channel first: post and view counts, the median rate and its basis, and the best three and weakest post, each with its rate against the median and its 90% lower bound. Posts are never ranked across channels. A channel under the sample floor shows **Too few posts to rank**. Outside **All** the posts follow the partner view while the counts and median stay team-wide. **Top ideas and templates** lists the team averages. **Cold audiences** gives the team's count of audiences with no post in four weeks, with practice types, practice stages and markets each folded under its own count.

**Paid ads this month** compares paid and organic human clicks and leads for the current Central month. Paid results include spend against the ceiling, Meta impressions and link clicks, and cost per lead, with one row per ad. The pane appears when the month has a ceiling, ad results or inquiries. Under each of the paid and organic totals, the inquiry line counts new leads, known contacts and submissions to review. **How they heard about us** groups the month's inquiry answers, ignoring case and spacing, into the top eight with a share bar each, then other answers and no answer.

## Brain & voice

Open it from **Accounts**. **Needs your review** lists drafts and proposals beside the active rules on a computer and above them on a phone. In **Mine**, approve or decline a revision in one click, edit a draft or proposed rule, or approve all waiting revisions together. Generated lessons support approval and decline. Approved revisions take effect that day.

In **Mine**, use **Add rule** to write a shared claim, playbook or visual rule, or a private voice guide. Edit and retire active rules in their own sections. If someone saves a newer version while you edit, the form keeps your text. **All** and individual owner views show shared guidance and shared waiting revisions. Each partner can see their private voice guide and private drafts only in **Mine**.

## Accounts

**Syncs** comes first: the automatic stats pulls that keep Scorecard numbers current. Meta stats pull Instagram and Facebook reach, clicks and saves. The office's LinkedIn stats and each partner's in view pull 7-day views and clicks from LinkedIn in Chrome on the office Mac. Each row shows its state (Current, Some stats missing, Needs sign-in on office Mac, LinkedIn layout changed or No stats pulled yet) and when it last pulled. A source with no pull in 48 hours shows **No stats pulled in 48 hours**.

One card per social account: platform and handle, the owner outside **Mine**, the connection (connected, sign in again by a date, sign-in expired or not connected), which publisher posts it now (Blotato, or directly from a Central date) and who signed in when. **Mine** lists the partner's own accounts and the company accounts. The cut-over date is read only.

In **Mine**, accounts the partner may manage offer **Connect** when unconnected and **Disconnect** when connected. A connection that is expiring or expired also offers **Sign in again**. Both sign-in actions open the platform's sign-in. **Disconnect** asks for confirmation inline. Direct posts from the account stop until it is connected again. Owner views and **All** are read only. The sign-in result and a finished disconnect each show once as a status line. **Tools & voice** at the end opens **Brain & voice** and **LinkedIn day-7 entries**.

## Paid ads

**Paid ads** (`tab=ads`) shows the same ad account in every partner view. The month strip shows spend and commitments against the ceiling. Each ad shows its Facebook Page, tracked link, creative details, audience, placements, Central schedule and spend against its daily and total caps.

**New ad** starts from a published Facebook post. **Housing special ad category** starts on, sets ages to 18–65, requires a city radius of at least 15 miles and clears ZIP targeting and interests. The form shows Meta's daily budget as you enter the daily cap. Editing a draft saves a new version. Account partners approve the exact version after reviewing the confirmation, and can resume a paused ad once Meta confirms the pause.

Any partner can pause or stop an active ad. **Stop** and **Stop every ad** ask for confirmation inline. The ad card shows when Meta still has to confirm a pause or stop. [Paid ads drawing](../marketing-paid-ads/README.md)
