# Questions for the owner

Each question applies only to the linked part of the [drawing](flows.md).

## Q01 Folded columns

Should folding a Board phase also fold List, which keeps the two views aligned but can hide rows unexpectedly, or should List remember its own folds, as recommended?

## Q02 List values and preferences

Should List keep today's default columns and allow inline date edits only on deal steps, as recommended, or start with more columns or allow edits to writable borrowed client steps, which take more space or can change a date seen on another surface?

## Q04 Website properties

If the published website cannot be read or later removes a chosen property, should Tours show retry and search and keep the chosen stop, as recommended, or hide the site problem and remove retired stops, which can obscure a changed plan?

## Q05 Packet facts

Should the partner enter stop times and print the known optional property facts, as recommended, or should the packet calculate times from travel and dwell estimates or require missing facts, which adds inputs or blocks printing incomplete plans?

## Q06 Lease window and renewal

When a lease already has an open renewal link, should the row show **Renewing** with that link in place of **Start renewal**, as recommended to avoid duplicate work, or keep both actions so a partner can start a parallel renewal?

## Q07 Forecast and completion

Which purchase and land workflow revisions, typical lengths and evidence count toward progress, with approval of both sets against worked examples recommended over leaving unknown timings and counts blank until the rules are ready?

## Q08 Since your last visit

Should the first open establish a baseline and each visible open acknowledge that snapshot, as recommended for fewer clicks, or should the first open show all available history and later visits wait for explicit dismissal, which keeps the changes visible longer?

**Decision (2026-12-01, coordinator):** The first visible open establishes a baseline (zero unseen wall of old history) and each subsequent visible open acknowledges only that exact represented snapshot.

## Q09 Panel and shortcut

Should a visible **Reopen last record** action back up the browser-reserved shortcut within the current tab and should the panel show only approved status actions, as recommended, or should reopen survive reload or the status line gain more actions, which adds stored navigation or new behavior?

## Q10 Restore and Undo

Should Restore start with editable scalar fields and seven days of Undo, as recommended, or cover a broader set or a different window, which changes the number of interdependent edits or delayed conflicts to handle?

**Decision (2026-12-01, coordinator ruling per Standing Order #6):** Adopted recommendation — start with editable scalar deal fields (`name`, `kind`, `reason`, `owner_user_id`, `market_id`, `market_city`, `closed_value`, `parking_reason`, `parking_note`, `needs_attention`, `renews_lease_id`) and a seven-day receipt-based Undo window (`deal_field_restore`), keeping automatic phase Undo (`POST /deals/:deal/phase/undo`) separate.

## Q11 Record preview

Should each record's preview show its applicable recorded facts and use long press on the linked name, as recommended, or omit some facts or combine preview with row actions on touch, which makes the preview shorter or the menu larger?

## Q14 Directory actions

Where a directory row and its linked name share a touch target, should a visible row menu handle quick actions alongside the name preview, as recommended, or should long press open a combined menu, which adds choices to the gesture?

## Q15 Previous team

Should **Use the same team?** include the latest eligible prior deal even when it is still open, as recommended because it can have the most recent team, or use only closed deals, which avoids borrowing from active work but can offer an older team?

## Q16 Documents

Should in-app preview roll out to PDF and images first, as recommended to limit the initial work, or wait for more formats so more files can open inline at launch?

## Q17 Round comparisons

Should comparisons show changes only between consecutive rounds for the same property, as recommended, or also compare rounds across properties, which can put unlike units and terms side by side?

**Decision (2026-12-01, coordinator):** Compare changes only between consecutive filed rounds for the same property, preserving zero versus unknown, and never across properties.

## Q18 Offer calculation

Which worked examples should govern TI, free rent, escalation and commission estimates, with examples for each covered lease pattern recommended over starting with known subtotals alone, which would limit what a counteroffer comparison shows?

## Q19 Clause comments

Should clause comments be shared with both partners, editable and removable by their author, and stay on the document after sending, as recommended, or should they start private or mark sent groups, which adds visibility or delivery state to manage?

**Decision (2026-12-01, coordinator ruling per Standing Order #6):** Adopted recommendation. Clause comments are shared with both partners, editable and removable only by their author, and stay on the document after preparing or sending an email.

## Q20 Workflow triggers

Which initial event rules, partner assignments and outputs should appear in Settings, with a fixed approved set recommended over a rule editor that would add configuration and new failure paths?

## Q21 Dated goals

Should goals start as one dated milestone with an approved completion rule, cancellation and a defined stall condition, as recommended, or accept open-ended goals, which require more judgment to decide when work is complete or stalled?

## Q22 Typed dates

When text such as `fri` or `dec 4` has more than one credible date, should the editor ask for a specific day or year, as recommended, or use the next plausible date, which takes fewer clicks but can move a deadline unexpectedly?

## Q23 Contract warnings

Should schedule edits apply to future occurrences and missed days go unsent, as recommended to avoid stale alerts, or should active missed warnings catch up, which can send several together?

**Decision (updated 2026-12-20, #3740; supersedes 2026-12-01):** Catch up the single most-urgent missed offset (smallest `offset_days`) on today's delivery schedule while `due_on >= today`. Keep `effective_from` evaluated against each offset's original warning day so schedule edits remain future-only. A caught-up warning scheduled within 3 Central days of `due_on` is marked urgent and suppresses the `critical-date` near-deadline fallback. A push still unsent after its scheduled Central day is skipped as missed.

## Q24 Morning digest

May the digest launch before contract warnings are ready, how late may it arrive after quiet hours, and what should its one warning line show when several are due, with a joint launch, a noon Central cutoff, and a count for multiple warnings recommended to keep the summary current and brief?

**Decision (2026-12-01, coordinator ruling):** Launch jointly with contract date warnings, default OFF per partner with customizable Central morning delivery time (default `07:30`, strictly before `12:00`), enforce a `12:00` noon Central cutoff (skip/expire cleanly when delayed past noon; never send in the afternoon), open signed-in Home (`/`), and show one contract warning line with the single warning summary when 1 is due today or `<N> contract date warnings due today` when multiple are due today (omitted when 0 are due).
