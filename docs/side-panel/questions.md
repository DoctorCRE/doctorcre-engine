# Questions for Joe

## SP-Q01 Where Today goes

**Decision.** Keep Calendar's own agenda and remove the generic Today panel and toggle from the pages drawn here, or keep Today available on demand alongside the new page layouts?

**Example and recommendation.** Open Deals Board with no record selected and use the whole width for deals. To check today's work, open Home or Calendar. Remove the generic toggle on the drawn pages. Keeping it would preserve a familiar shortcut but would make a page support two sets of right-hand content. The old Today preferences for Board, List, and Vendors would no longer apply on those pages. [Page layouts](flows.md#contents-by-page-and-view) · [Deals Board](../screens/deals.md#deal-board) · [Vendors](../screens/vendors.md#categories)

## SP-Q02 Deal communication

**Decision.** Give the right side the eight rows already drawn for Latest activity, or keep all eight in the middle and add a separate communications-only summary?

**Example and recommendation.** Put the eight rows on the right once. For a recent email and call about tour timing, use their saved summaries where permitted, with the same dates and exact Activity links. Keep the note box, next steps, Ask Doc work, Invoice, People, and other deal controls in the main view. This replaces the old placement with one list and keeps its non-mail events. A separate summary would give email more room at the cost of two lists and a new rule for what each shows. [Deal Overview](README.md#deal-overview) · [Latest activity and deal controls](../screens/deals.md#the-rest-of-overview)

Use the existing order and deduplication for the eight rows. Each row shows what happened, who when known, and when. Use saved summaries or the existing event title. For filed email, use the [SP-B deal communication read](slices.md#sp-b-deal-communication-read) for the subject and authorized summary. Open the exact email body in the app's existing thread view. A recent deal with no events says **No activity yet**. A failed read offers Retry. [Deal Activity](../screens/deals.md#activity)

## SP-Q03 Leaving an edit

**Decision.** Ask before dropping an unsaved edit, or carry drafts between the drawer, full page, and reload?

**Example and recommendation.** If you type a new lead archive reason beside the board and choose **Open as page**, keep the editor open until you save through its existing form or confirm leaving. Offer **Keep editing** and **Discard changes** at the attempted move. Apply the same guard to a dirty editor in the host if changing views would remove it. Preserve input and focus when the partner stays or a save fails. If a save is pending, keep its existing outcome or retry flow attached to the editor before leaving. Clean or saved edits switch directly. While a dirty form can be lost to browser reload or a hard navigation, use the browser's leave warning when it is available. On a same-document Back or Forward cancellation, restore the original location and focus with the draft intact. Keep each existing editor's recovery for unconfirmed saves. Extending that recovery to every unsaved form would add draft storage and version rules. [Navigation](flows.md#open-expand-return-and-close) · [DW-02](../deal-workbench/flows.md#shared-contracts)

## SP-Q04 Reopen and status actions

[Issue #2362](https://github.com/DoctorCRE/doctorcre-engine/issues/2362) removed the header backup from Leads and the Clients and Vendors directories. Those screens use the keyboard shortcut.

**Decision.** Approve the Workbench Q09 recommendation for a visible **Reopen last record** backup and existing status actions, or keep a reopen slot across reload or add new status actions?

**Example and recommendation.** Close a client then a vendor beside the same host. The next **Reopen last record** opens the vendor. Put the backup in the host's existing actions when there is a slot for that host and no record is open. Keep one slot in memory for the signed-in partner during the current document visit, scoped to its originating host view. Close and Back from beside to the host can set the slot. Sign-out, reload, or leaving the document clears it. An unavailable reopened record uses the standard unavailable view. Use `Cmd+Shift+T` when the browser delivers it and the app can handle it outside an editor or modal. The visible action also works on a phone. This avoids storing the last record across sessions. [Workbench Q09](../deal-workbench/questions.md#q09-panel-and-shortcut)

A deal shows its phase, owner, and applicable existing receipt action or Revive. A lead shows stage and owner, with Claim or Check outcome when the existing rules show it. A client shows its existing status and owner. A vendor shows its existing relationship control and owner. Existing eligibility and confirmation rules apply. Other actions stay with their existing controls. [Record contracts](flows.md#inputs-and-outputs-for-other-drawings)

## SP-Q05 Directory page links

**Decision.** Keep existing copied links opening directory cards and add a full-page mode behind **Open as page**, or make copied directory links open the full page by default?

**Example and recommendation.** Keep a client link from Search or an old message opening the Clients card. Use a separate full-page mode for an explicit choice and reuse the card's content and actions. This preserves shared links and the drawn Search destinations. Switching the default would also change Global Search and links already shared. [Exact routes](flows.md#exact-route-by-record-kind) · [Search destinations](../screens/search.md)

## Existing drawing choices

Keep these decisions with their owning drawings. Apply the recommendation when that drawing's owner approves it.

| Choice                                                                    | Recommendation                                                                                                |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| [Workbench Q08](../deal-workbench/questions.md#q08-since-your-last-visit) | Establish the first visible visit as the baseline and acknowledge the exact visible snapshot on later visits. |
| [Workbench Q14](../deal-workbench/questions.md#q14-directory-actions)     | Put directory actions in an explicit row menu when the linked name already handles long-press preview.        |
| [Doc skills Q16](../doc-skills/questions.md)                              | Save the Catch me up tour per partner and offer Rewrite when new activity arrives.                            |
| [Home-mail Q9 and Q12](../home-mail/questions.md)                         | Let Home-mail decide proposed-date inclusion and Updates counts and marks. Keep exact destinations here.      |

After approval, the coordinator should carry the answers to [System](../system.md) and the Deals, Leads, and Vendors screen drawings for Today, the Deals Overview drawing for the activity placement, and the Workbench Q09 reference for reopen. The newer Home-mail drawing proposes showing unconfirmed dates in Calendar's grid while the current Calendar screen keeps proposals on deals. Its existing question owns that difference. [Home-mail Calendar flows](../home-mail/flows.md#calendar-today-and-updates) · [Calendar](../screens/calendar.md)
