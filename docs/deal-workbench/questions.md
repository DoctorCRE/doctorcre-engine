# Questions for the owner

All questions below are open. Recommendations describe what the owner can approve. Slices may use the parts of the drawing that are already settled. A builder needs a recorded decision before implementing a branch marked here.

## Q01 Folded columns

Board and List share an in-memory collapsed phase set. A reload forgets it.

Remember Board folds for the signed-in partner on that device. Sharing the folds with List keeps the two matched but makes a Board fold hide rows in List.

**Recommendation.** Keep Board phase folds per partner on the device. Let List manage its own grouping and folds.

## Q02 List values and preferences

Phase groups and fixed columns exist. The board returns client, market, last touch and first phase dates. A phase can be revisited. The first step shown can belong to the client.

Use latest entry into the current phase or count from the first entry. Keep the current default columns or start with all. Allow an inline edit on the exact visible writable step or limit it to a step owned by the deal.

**Recommendation.** Count from the latest phase entry, keep the current default columns, and offer the date only for an exact writable step. Keep group and column choices on the device. Group missing values as **Not recorded**.

## Q03 Partner choices

Suggestion acceptance supports an owner party ID. The current app edit sends the wording and date.

Use an existing authorized partner list if it provides exact active IDs, or approve a narrow read. A displayed username would need a second mapping that can go stale.

**Recommendation.** Reuse an ID-bearing partner list if the current implementation exposes one. Otherwise approve a signed-in read of eligible partners and keep unavailable owners out of the choices.

## Q04 Website properties

Tour properties currently come from deal-linked rows or property search. The website registration only knows site access.

Read the most recent published set after the website design lands, or own another copy in the tour UI. The copy can drift. A temporarily unavailable set can show a retry or silently fall back.

**Recommendation.** Use the most recent published set at open. Show unavailable separately from an absent or empty site and allow search. Preserve a chosen stop if the site later removes it.

## Q05 Packet facts

A saved tour has a date and ordered stops. Copy stop list gives text. A stop can have no confirmed time or photo.

Print recorded facts and omit unknown values, or require an entered time for every stop and persist new facts before printing. A template with extra required fields makes incomplete plans harder to share.

**Recommendation.** Confirm a minimal cover and one page per property. Print times and photos when recorded. Leave missing facts out. Settle time entry and persistence in the tour contract before promising times.

## Q06 Lease window and renewal

`lease_ending` suppresses a predecessor when a renewal produces a recorded lease. The Add deal picker and engine already accept the lease ID. An open renewal can exist without a new lease.

Show all rows and allow another draft, or retain the lease with an **Open renewal** link while an active renewal exists. An option can have several notice dates or none.

**Recommendation.** Use the Central window inclusive of today and the next 24 months. Show the next recorded applicable option notice, and open an existing active renewal in place of starting another. Confirm what happens with several active renewals.

## Q07 Forecast and completion

Existing typical lengths are lease-scoped. The checklist names purchase and land tasks. Attention and Plan consume overlapping evidence, including document requests and saved completions.

Publish the purchase and land timing values and applicable evidence rules together, or infer missing durations and completion from older activity. Inference risks inventing dates and counting incomplete work. A compact check can exclude inapplicable items or name them outside the count.

**Recommendation.** Approve the workflow revision, both length sets, completion predicates, and fix destinations on reviewed examples. Exclude inapplicable items from the count. Keep missing evidence and an explicit override visible.

## Q08 Since your last visit

Change IDs currently support save conflicts. There is no visit mark on the target surfaces. A background refresh can arrive while a partner reads an older snapshot.

Acknowledge on visible open, explicit dismissal, or each inspected field. Opening is less work. Per-field marks persist more state. A first visit can show all history or establish a baseline.

**Recommendation.** Establish the first baseline and acknowledge only the visible snapshot the partner opened. Keep its summary visible during that visit. Use a per-partner, per-record boundary and approve a policy for history too old to reconstruct.

## Q09 Panel and shortcut

Some lists open a record beside the list. The app uses full-page links and phone sheets today. Browsers can reserve `Cmd+Shift+T`.

Share one page-aware route design or implement a separate back stack per screen. Keep the last close in the active tab or persist it through reload. Define what to do with dirty input and offer a visible reopen action if the browser intercepts the chord.

**Recommendation.** Use the approved panel contract, same-tab reopen, and existing dirty-editor handling. Carry the exact return context. Confirm the status line by record kind and a visible fallback where the chord is unavailable.

## Q10 Restore and Undo

Activity keeps native and copied change rows. The current phase Undo is narrower. Some copied rows contain a partial old payload.

Approve a short field allowlist or expose every editable field. A multi-field restore can be atomic or partially apply. A short Undo window limits delayed conflicts but needs an explicit duration.

**Recommendation.** Start with current editable scalar deal fields with verified before values. Apply a selected set atomically. Display unknown older values as unknown. Use the current deal Undo window if the owner confirms it and show conflicts before retrying.

## Q11 Record preview

Record links open exact routes. Some rows already provide owner or other facts. A phone long press can also open the row menu.

Derive facts from each current read or add a summary door for links without a read. Reserve long press on the linked name for the preview, or combine preview and actions on touch where targets overlap.

**Recommendation.** Start with one existing authorized read. Approve the applicable fact list by record kind and give the linked name a preview distinct from row quick actions.

## Q12 Saved views

Search has partner-scoped device views. Deals List, Leads, Clients, and Vendors have different filter models.

Keep only chips and sort per partner and list, or also save grouping and columns. Invalid filters can be ignored with feedback or make the whole view unusable.

**Recommendation.** Start with approved filters and sort. Match Search's same-name replacement behavior. Ignore unavailable options and identify the ones omitted.

## Q13 Bullets

Notes save plain text. Enter in a textarea inserts a newline.

Continue dash bullets only or also normalize supported pasted bullet glyphs. Enter on an empty bullet can end the list or add another bullet.

**Recommendation.** Continue dash bullets, preserve pasted text literally, and end a list on an empty bullet. Keep native paste, undo, and composition behavior.

## Q14 Directory actions

Home and Deals already have context menus with actions available on their rows. Lead, client, and vendor pages each have different save rules.

Share menu mechanics and approve a per-kind matrix, or use one fixed menu with disabled entries the row cannot use. The fixed menu exposes irrelevant actions.

**Recommendation.** Show existing actions only. Approve the exact matrix for each kind and state. Keep move, park, and other confirmations where their current action requires them.

## Q15 Previous team

Add deal chooses a client and the deal page can add one participant. The same client can have multiple past deals and multiple people in the same role.

Pick the most recent eligible closed deal or include still-open deals. A failed add can leave the deal and successful people saved or undo a valid creation.

**Recommendation.** Choose the most recent eligible closed deal. Offer the recorded lender, attorney, and broker roles the partner can add. Keep the created deal and successful additions and let the partner retry the failed person.

## Q16 Documents

Documents searches and filters loaded records and opens extracted text. The bytes door sends an attachment. Some file types have no safe inline renderer.

Keep counts scoped to loaded files with a clear label or add a full count/search contract. Choose PDF and image previews first or render all files using conversions. Source links can show the source facts the engine already has or wait for a consolidated evidence read.

**Recommendation.** Use exact existing version access and native PDF/image preview where support is confirmed. Retain text/download for other formats. Label loaded counts unless a complete count read is approved. Show only recorded accessible sources.

## Q17 Round comparisons

The legacy deal response has `negotiation_rounds`. The current deal response omits the typed `offer` rows. An imported amount may lack a comparable unit.

Compare only typed fields or derive missing fields from imported payloads. Mark changes across different properties as ordinary deltas or separate the comparisons.

**Recommendation.** Use typed values, exact source documents, and recorded claims. Show unavailable fields and units as unknown. Ask which properties or rounds can be compared before showing a cross-property change.

## Q18 Offer calculation

The ledger has offer fields and separate commission schedules. One round can lack size, escalation details, or which charges are abated.

Agree on term cost, annual versus monthly units, TI treatment, free months, escalation, average rent, and commission basis, or show simpler known subtotals. False precision could shape a real counteroffer.

**Recommendation.** Approve one worked example per covered lease pattern, including missing inputs, before calculating totals. Show only supported estimates with the recorded inputs.

## Q19 Clause comments

Extracted text identifies an immutable file version and page. There is no shared comment write. A newer file can alter or remove the selected words.

Pin the selection to its original version, or attempt to carry comments onto later text. Comments can be team-shared or private until the partner files them. Sending can retain comments or mark a sent group.

**Recommendation.** Pin version, page, range, and quoted text. Approve comment visibility, edit/delete policy, and whether a sent group is marked. Keep recipient choice and exact quote review in the email flow.

## Q20 Workflow triggers

The engine already makes checklist suggestions and accepts trusted lead intake and phase saves. The queue names examples, not the complete rule table.

Start with an approved fixed ruleset or build a rule editor. Decide who owns each run and which retry produces a fresh draft. A rule editor adds durable configuration and failure paths.

**Recommendation.** Approve event, eligibility, actor, exact output, and repeat behavior for each initial rule. Show the approved set and run outcomes in Settings. Leave arbitrary rule authoring out unless approved.

## Q21 Dated goals

The engine has forecast evidence. It has no deal goal fact. Standing jobs and automatic follow-up have separate contracts.

Model a single dated milestone with existing evidence or open-ended goal text requiring interpretation. Decide how to record manual changes, completion, cancellation, and what makes it stalled.

**Recommendation.** Start with one dated milestone drawn from approved workflow facts. Route stalls via the approved no-charge drafting dependency. Ask the owner to confirm supported goal types and what closes them.

## Q22 Typed dates

Business day calculation uses Central. Home Snooze already has Tomorrow, Next week, and a calendar. Text such as `fri` can refer to two weeks.

Accept a small grammar or accept free text. A rolling year guess for `dec 4` can surprise a partner editing a past date.

**Recommendation.** Approve the chips and a small unambiguous grammar. Show the resolved calendar date before saving. Ask for a year or explicit day when context leaves more than one credible date.

## Q23 Contract warnings

Calendar reads confirmed deadlines and Home has a separate due-date window. The first offsets and opt-in 8 AM phone delivery are approved.

Keep one schedule per owner or a shared team schedule. A change before delivery can cancel or move the queued warning. Missed days can be replayed or skipped.

**Recommendation.** Use each owner's schedule. Send at most one per current date, offset, and owner. Re-evaluate status and owner before delivery. Ask the owner how to handle schedule edits, overdue changes, and missed days.

## Q24 Morning digest

Home owns today's meeting and late-step counts. Push delivery already has separate opt-in settings.

Use a fixed brief with meeting and late-step counts plus G02 when ready, or permit configurable sections. Decide how quiet hours and a missed run affect delivery.

**Recommendation.** Start with an opt-in time in Central, fixed Home counts, and a contract warning only after G02. Respect quiet hours and skip a missed digest once it would no longer be a morning summary.
