# Current state at the pin

At the base, the Engine-backed Home is one sheet with three columns: the Your Moves queue (400 pixels), the selected move's pane, and a 320 pixel day rail holding Today's Schedule, the Deal and Lead board counts and the Monday Territory Radar card. The queue already merges every move source into Overdue, Today and This week with domain-first tags, the All, Email and Tasks filter, and opens the first move in the queue. The move pane already carries the decision card, Ask Doc and the actions. The Doc companion already docks at the right and pads the app layout. This plan keeps all of that data, ordering and every action, removes the vertical rail, and adds the view switch, the ribbon, Doc's read, the lead-move rule and the Memo layout on the client only.

## Keep or drop

| Unit                                | Behavior and evidence at the pin                                                                                                               | Disposition                                                                                    |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Moves queue                         | Builds and orders all moves into Overdue, Today and This week (`app/src/ui/home/move-queue.ts:129`, groups at `:54`)                           | Keep as is. Both views read it.                                                                |
| Domain-first tags                   | `Deal · Draft ready` style categories (`app/src/ui/home/move-queue.ts:81`)                                                                     | Keep as is                                                                                     |
| Filter                              | All, Email, Tasks with counts (`app/src/ui/home/home.tsx:2476`)                                                                                | Keep in Desk. Memo shows no filter.                                                            |
| First-move selection                | `visibleMoves.find(...) ?? visibleMoves[0]` (`app/src/ui/home/home.tsx:1452`)                                                                  | Change: fall back to the lead move (HM-3) instead of the first row                             |
| Move pane                           | `MoveFocus` renders the decision card, Ask Doc and actions in the shared pane or phone sheet (`app/src/ui/home/move-focus.tsx:146`)            | Keep. Desk centers it at 680 pixels. Memo hosts it inline under the expanded row.              |
| Three-column grid                   | `grid-template-columns: 400px minmax(0, 1fr) 320px` (`app/css/home-dashboard.css:34`)                                                          | Change to a ribbon over two zones: a 360 to 380 pixel column and the workbench                 |
| Day rail                            | `DayRail` lists the schedule and hosts the board snapshots (`app/src/ui/home/today-meetings.tsx:200`, used at `app/src/ui/home/home.tsx:2568`) | Drop. Schedule moves to the ribbon. Boards move to the column foot (Desk) or memo foot (Memo). |
| Header schedule toggle              | Opens the rail as an overlay when the sheet is narrow (`app/css/home-dashboard.css:364`)                                                       | Drop. The ribbon is always visible.                                                            |
| Phone next-meeting strip            | `NextMeeting` above the queue on a phone (`app/src/ui/home/today-meetings.tsx:160`)                                                            | Keep on the phone as the ribbon's first line                                                   |
| Deal Board snapshot                 | Negotiating, Site Selection, Closing Soon; hosts Home's record panel ([Deal Board at the pin][deal-board])                                     | Keep, mounted in both views because it hosts the record panel                                  |
| Lead Board and Territory Radar card | `LeadBoardSnapshot`, `TerritoryRadarHomeCard` inside the rail (`app/src/ui/home/home.tsx:2587`)                                                | Keep, moved with the boards                                                                    |
| Doc watch on Home                   | `<DocWatches request home>` shows one highlighted result or nothing (`app/src/ui/home/home.tsx:2509`, `app/src/ui/doc-watches.tsx:489`)        | Keep the component unchanged. Move it from the top of the list to the ribbon's third cell.     |
| Doc companion docking               | `html[data-doc-open] #appLayout` pads the layout by the companion width (`app/css/doc-chats.css:617`)                                          | Keep unchanged. Home's own grid absorbs the narrower sheet.                                    |
| Estimated fee on cards              | `estimated_fee` in `HomeDealStakes` on every Home card (`shared/home.ts:18`)                                                                   | Keep. Read by the lead rule and Stakes in play, never written.                                 |
| Desk or Memo preference             | Nothing at the base                                                                                                                            | New, device-only                                                                               |
| Doc's read and Stakes in play       | Nothing at the base                                                                                                                            | New, composed on the device from loaded data                                                   |

## Source inventory

One row per kept unit (`present`) and per new unit (`absent`), as `id|repo|present or absent|path|extended regex`. The path must exist at the pin. `tw check-gate1` runs every row with `git grep -E` at the base in plan.json and proves the check with three negative controls. Run `tw lock` after changing rows.

Probe lock: 16 0b24645e36c4

```text
K-move-groups|repo|present|app/src/ui/home/move-queue.ts|export const moveGroups = \["Overdue", "Today", "This week"\]
K-queue-builder|repo|present|app/src/ui/home/move-queue.ts|export function queueMoves\(
K-first-move|repo|present|app/src/ui/home/home.tsx|visibleMoves\.find\(\(\{ id \}\) => id === moveId\) \?\? visibleMoves\[0\]
K-filter|repo|present|app/src/ui/home/home.tsx|aria-label="Filter Your Moves"
K-move-focus|repo|present|app/src/ui/home/move-focus.tsx|export function MoveFocus\(
K-three-columns|repo|present|app/css/home-dashboard.css|grid-template-columns: 400px minmax\(0, 1fr\) 320px
K-day-rail|repo|present|app/src/ui/home/today-meetings.tsx|export function DayRail\(
K-site-selection|repo|present|app/src/ui/home/deals-tile.tsx|\["Site Selection", data\.stages\.siteSelection
K-home-watch|repo|present|app/src/ui/home/home.tsx|<DocWatches request=\{docLinkRequest\} home scope=
K-doc-dock|repo|present|app/css/doc-chats.css|html\[data-doc-open\] #appLayout
K-fee|repo|present|shared/home.ts|estimated_fee: number \| null
N-lead-move|repo|absent|app/src/ui/home/move-queue.ts|export function leadMove
N-view-pref|repo|absent|app/src/ui/home/home.tsx|doctorcre\.home\.view
N-memo|repo|absent|app/css/home-dashboard.css|home-memo
N-ribbon|repo|absent|app/src/ui/home/today-meetings.tsx|DayRibbon
N-docs-read|repo|absent|app/src/ui/home/home.tsx|Doc.s read
```

## Entry points at the pin

| Entry              | Evidence                                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------------------- |
| Home route `/`     | `app/src/ui/home/home.tsx:3007` mounts `Home`, which renders `Inbox` with the Engine Home flag (`:2869`) |
| Engine Home layout | `app/src/ui/home/home.tsx:2464` renders the workspace when `redesigned` is true (`:716`)                 |
| Move selection     | `app/src/ui/home/home.tsx:1452`                                                                          |
| Doc companion      | `app/src/ui/doc-companion.ts:109` mounts `#docCompanion`, toggled by Alt+J at `:296`                     |
| Home styles        | `app/css/home-dashboard.css`, `app/css/home-today.css`                                                   |
| Screen brief       | `docs/screens/home-inbox.md`                                                                             |

[deal-board]: https://github.com/DoctorCRE/doctorcre-engine/blob/93e01a23e18feb2f08fdb89f87961c4e2fa71260/app/src/ui/home/deals-tile.tsx#L160
