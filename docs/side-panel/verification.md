# Verify the drawing and the panel

## Check the drawing

Check that each SP flow ID occurs once. Each referenced step and question must exist, and each relative Markdown link must reach a file or heading. Run Biome on `docs/` and `git diff --check`. Inspect the URL and page tables against the existing links and owners in the pinned source.

Use the projection below to recheck the differences that G18, T3-32, and the Updates mount depend on. Each named source line describes the current code. A missing match means the base changed and the relevant keep-or-change row needs review. Run it with the pinned app checkout, then with the exact build base after approval. The final command deliberately expects the planned shortcut on the current base. It must fail there.

```sh
app=/Users/booko/doctorcre-app
app_head=35cd3de3fb4d3d471ce68cb125619ba5fdcf110f
has() { git -C "$app" show "$app_head:$1" | rg -nF -- "$2"; }

has js/app-layout.js 'id="appToday"'
has js/pipeline.js "\$('main').hidden = true; panel.hidden = false"
has js/workspace-business.js 'function panelIsModal()'
has js/workspace-business-model.js 'const record = params.get("record")'
has js/leads-workspace-app.js '"leadDetail").showModal()'
has js/notifications.js 'target="_blank" rel="noopener"'
has src/ui/keyboard-shortcuts.ts 'Cmd+Shift+T'
```

Compare every changed source with [Current state](current-state.md). A matched marker confirms the named behavior is still represented. The keep-or-change review also reads its surrounding conditions, routes, and relevant history.

## Check the implementation after approval

Use synthetic records and both partner sessions. Run the checks in light and dark at 1280x640, 1440x900, and 390px. Add 1920x1080 for one-screen fit. Verify keyboard and touch. The app check runs the owning screen tests and covers each flow that changes.

| Case  | Setup and action                                                                                                                                                                                                                              | Expected result                                                                                                                                                                                                                                                                                    |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SP-V1 | Visit SP-01 through SP-16 without a selection. Inspect and use each visible right-side control.                                                                                                                                               | Page contents match the page table. No extra permanent panel on Home or Doc. Calendar shows the selected empty day, a day with Late, and undated rows. The phone day list follows the grid. Desktop body regions fit and scroll without moving the outer page.                                     |
| SP-V2 | Open a deal with nine deduplicated activities, including a saved email summary, a call, and an email in the other partner's mailbox. Open a Plan bar and an Activity email.                                                                   | Overview shows the latest eight in order once. Exact links open the matching item. The other mailbox contributes only the permitted facts and never its summary. Empty activity and a refused read look different. Plan restores Milestones on close. Activity shows the authorized conversation.  |
| SP-V3 | For all four kinds, start on a filtered and scrolled host. Include same-name records and a directory party with two roles. Select **Open beside**, switch records, expand, return, and close. Repeat with the direct and legacy copied links. | The URL, kind, and ID identify one record at each step. The title receives focus when opened. The host stays usable on desktop and has trapped focus only in the phone drawer. The same view and row return. A removed row falls back to the heading. A direct full page has no false return link. |
| SP-V4 | From a beside entry, use Back, Forward, and reload while each mode is open. Repeat with a fresh tab and a direct beside link. Exercise dirty host and record editors, a refused save, and a pending save.                                     | Mode and selection restore from the URL. Valid same-tab history restores the host. Direct close has a local destination and the new tab has no inherited origin. Keeping edits restores the original location and focus. Discard changes leaves, and saves use the normal receipt or outcome path. |
| SP-V5 | Open A, replace with B while A's read is held, and resolve A last. Then close B, revoke access, and reopen B or revisit its URL. Repeat after switching accounts.                                                                             | Only the current record paints. An unavailable record displays no stale fields or actions and can close. An account change clears the old panel and navigation state.                                                                                                                              |
| SP-V6 | Close two records in the same host. Reopen, then exercise the browser-reserved key, a text field, phone commands, and reload. Check G09 context menu, keyboard, touch, Escape, and click-away.                                                | The app reopens the latest eligible close with focus on its title and a fresh read. Editor and browser keys keep their native behavior. The visible action works and the slot clears on reload. Row menus show only existing eligible actions, and normal opens and focus return still work.       |
| SP-V7 | Reuse the Workbench T3-02 late-commit fixture in both presentation modes. Open both partners' sessions and acknowledge visible snapshots out of order.                                                                                        | Both mounts show the authorized exact fields. Late changes and unopened detail remain unseen. Earlier receipts never move a partner backward. Updates marks and the other partner's record visit stay separate.                                                                                    |
| SP-V8 | Run Catch me up from one of two same-name deals. Reload its tour, open all four **Ask about this** links, and add eligible new activity.                                                                                                      | Each stop opens its exact context. The same deal reads back its authorized tour and offers **Rewrite** under the approved freshness rule. The other deal never receives the tour.                                                                                                                  |
| SP-V9 | Open a Calendar List step and date on the same record. In Updates open a tour event, a filing, and an Ask. Close each and continue across pages.                                                                                              | Each opens its own item, review, or record as drawn. The host returns to the exact source row and position. An Ask offers its own Reply. Filing checks, update marks, and record visit acknowledgments retain their separate meanings.                                                             |

[Workbench verification](../deal-workbench/verification.md) · [Doc skill verification](../doc-skills/slices.md#slice-t3-29--walk-through-a-deal-before-a-call) · [Home-mail verification](../home-mail/verification.md)
