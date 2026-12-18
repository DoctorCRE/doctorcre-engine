# Current state at the pin

This drawing reads `origin/main` at `2e4b0439f17ff82270e47af9197d25062c11d630` (post-DoctorCRE v2 `#2531`). At this pin, the complete Territory Radar Engine backend is already live and tested: shared TypeScript contracts and display vocabularies (`shared/territory-radar.ts`), the signed-in partner feed, snapshot, and private Watch / Pin / Dismiss endpoints (`engine/territory-radar/routes.ts`, `snapshot.ts`, `partner-state.ts`), the Ask Doc search tool (`engine/territory-radar/doc-tool.ts`), and the App's safe citation rendering for `territory_radar_item` references (`app/src/ui/doc-chat.tsx`). The DoctorCRE v2 unified workspace shell (`app/css/tokens.css`, `app/css/primitives.css`, `app/css/app-shell.css`, `navigationGroups` in `app/src/ui/js/routes.ts`, and `DayRail` in `app/src/ui/home/home.tsx`) is live on `main`. The App Worker already forwards `/api/engine/*` (`GET`, `HEAD`, `POST`) directly to the Engine, the watch/session safety statechart is already modeled (`app/docs/statecharts/radar-watch-management.mmd`), and `app/scripts/ui-bundle.mjs` already bundles React TypeScript islands importing from `../shared`. What does not exist yet is the `/territory-radar` App screen, its navigation entry, and the Monday Morning Home Card.

## Keep or drop

| Unit                                      | Behavior and evidence at the pin                                                                                                                                                                                                                                            | Disposition                                                                                                                                      |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Shared Radar contract                     | Defines `RADAR_APP_PATH = "/territory-radar"`, 10 corridors, 11 categories, 10 stages, 3 confidence levels, 5 signal tiers, 3 partner states, and wire types (`shared/territory-radar.ts:3-327`).                                                                           | **Keep unchanged.** Import directly from App TypeScript UI modules via `SHARED_SOURCE = "../shared"`.                                            |
| Partner Radar API                         | Serves `GET /api/engine/territory-radar`, `POST /api/engine/territory-radar/items/:id/state`, and `GET /api/engine/territory-radar/snapshot` with `Cache-Control: private, no-store` (`engine/territory-radar/routes.ts:54-205`).                                           | **Keep unchanged.** Consume as-is; zero Engine edits in this batch.                                                                              |
| Snapshot composition & personalisation    | Composes Top 5 Don't-Miss, By Corridor (pinned first, up to 8 + `more`), Rumor Watch (up to 5), and collector `missing` flag; personalises per partner (`engine/territory-radar/snapshot.ts:100-301`).                                                                      | **Keep unchanged.** App renders the personalized snapshot directly and revalidates after dismiss/pin.                                            |
| Partner state persistence                 | Validates and upserts/deletes per-partner `watching` / `pinned` / `dismissed` / `null` state (`engine/territory-radar/partner-state.ts:18-81`).                                                                                                                             | **Keep unchanged.** Called optimistically with rollback from the reading pane (`TRU-8`).                                                         |
| Ask Doc Radar tool & citation rendering   | Engine registers `search_territory_radar` (`engine/territory-radar/doc-tool.ts:45-84`); App Doc chat already validates `https?://` and renders `territory_radar_item` links with `target="_blank" rel="noopener noreferrer"` (`app/src/ui/doc-chat.tsx:93,1472-1476,1636`). | **Keep unchanged.** Signal reading pane hands off into `/doc-chats#<hash>` (`TRU-9`).                                                            |
| Watch-state session statechart            | Models parallel `Read` (`Reading`/`Confirmed`/`Unavailable`/`Hidden`) × `Session` (`SignedIn`/`Retired`) with `RetiredConfirmed` and `RetiredReading` invariants (`app/docs/statecharts/radar-watch-management.mmd:1-29`).                                                  | **Keep and implement verbatim** in `app/src/ui/territory-radar/session-store.ts` (`TRU-10`).                                                     |
| App Worker `/api/engine/*` passthrough    | Forwards `GET`, `HEAD`, and `POST` under `/api/engine/*` to Engine and returns `503 engine_unavailable` on transport failure (`app/src/worker.ts:1216-1277`).                                                                                                               | **Keep unchanged.** All three Radar endpoints work through the existing proxy without Worker code changes.                                       |
| App route & navigation registry           | `routeEntries` / `routeContract` / `navigationItems` (`app/src/ui/js/routes.ts:5-134`) and `destinationIcons` (`app/js/navigation.js:47-59`) govern gated HTML routes and sidebar nav.                                                                                      | **Extend.** Add `/territory-radar` -> `territory-radar.html` and grouped sidebar nav entry + icon (reconciled onto `#2501` v2 sidebar on merge). |
| App React/TS island bundler               | `UI_ENTRIES` compiles `src/ui/*.tsx` islands with `SHARED_SOURCE = "../shared"` into `/js/ui-*.generated.js` (`app/scripts/ui-bundle.ts:11-120`).                                                                                                                           | **Extend.** Register `'ui-territory-radar': 'territory-radar'` (zero new `.mjs`/`.js` files).                                                    |
| Independent Home snapshot tile pattern    | `LeadBoardSnapshot` uses `useQuery`, `sessionFetch`, 10s `AbortSignal.timeout`, and strict Zod validation without blocking sibling Home tiles ([Lead Board at the pin][lead-board]).                                                                                        | **Keep pattern.** Mirror for `<TerritoryRadarHomeCard />` mounted in `app/src/ui/home/home.tsx` (`TRU-2`, `TRU-3`).                              |
| Session invalidation broadcast            | Home and App screens listen to `doctorcre-session-invalidated` to retire private session state (`app/src/ui/home/home.tsx:2963`).                                                                                                                                           | **Keep and subscribe** in both Home card and `/territory-radar` (`TRU-10`).                                                                      |
| Shared Details/Doc reading pane (`#2501`) | DoctorCRE v2 standardizes one `400px` docked desktop reading pane / phone bottom sheet on `app/css/tokens.css`, `app/css/primitives.css`, and `app/css/record-panel.css`.                                                                                                   | **Adopt on `#2501` merge.** Build `/territory-radar` reading pane natively on v2 primitives (`TRU-7`).                                           |
| Retired lease radar API                   | Legacy CARR lease radar API is retired and returns `404` (`app/test/worker-check.test.ts:229`).                                                                                                                                                                             | **Keep dropped.** Unrelated to Territory Radar; never resurrect.                                                                                 |

## Source inventory

One row per kept unit (`present`) and per new unit (`absent`), as `id|repo|present or absent|path|extended regex`. The path must exist at the pin. `tw check-gate1` runs every row with `git grep -E` at the base in `plan.json` and proves the check with three negative controls. Run `tw lock` after changing rows.

Probe lock: 23 6f5caacd6c4f

```text
K-shared-radar-path|engine|present|shared/territory-radar.ts|export const RADAR_APP_PATH = "/territory-radar"
K-shared-corridors|engine|present|shared/territory-radar.ts|export const RADAR_CORRIDORS = \[
K-engine-feed-route|engine|present|engine/territory-radar/routes.ts|territoryRadar\.get\("/territory-radar"
K-engine-state-route|engine|present|engine/territory-radar/routes.ts|territoryRadar\.post\("/territory-radar/items/:id/state"
K-engine-snapshot-route|engine|present|engine/territory-radar/routes.ts|territoryRadar\.get\("/territory-radar/snapshot"
K-engine-personal-snapshot|engine|present|engine/territory-radar/snapshot.ts|export async function personalSnapshot
K-engine-save-state|engine|present|engine/territory-radar/partner-state.ts|export async function saveRadarState
K-engine-doc-search|engine|present|engine/territory-radar/doc-tool.ts|export async function searchTerritoryRadar
K-engine-schedule-week|engine|present|engine/territory-radar/schedule.ts|export function radarWeekOf
K-watch-statechart-invariant|engine|present|app/docs/statecharts/radar-watch-management.mmd|never RetiredConfirmed
K-worker-engine-proxy|engine|present|app/src/worker.ts|pathname\.startsWith\('/api/engine/'\)
K-doc-chat-radar-ref|engine|present|app/src/ui/doc-chat.tsx|kind: z\.literal\("territory_radar_item"\)
K-home-lead-snapshot|engine|present|app/src/ui/home/lead-snapshot.tsx|export function LeadBoardSnapshot
K-home-session-invalidated|engine|present|app/src/ui/home/home.tsx|doctorcre-session-invalidated
K-ui-bundle-entries|engine|present|app/scripts/ui-bundle.mjs|export const UI_ENTRIES =
K-ui-bundle-shared|engine|present|app/scripts/ui-bundle.mjs|export const SHARED_SOURCE = "\.\./shared"
K-app-routes-table|engine|present|app/js/routes.js|export const routeEntries = \[
K-app-nav-icons|engine|present|app/js/navigation.js|const destinationIcons = \{
N-route-territory-radar|engine|absent|app/js/routes.js|/territory-radar
N-nav-territory-radar|engine|absent|app/js/navigation.js|/territory-radar
N-bundle-territory-radar|engine|absent|app/scripts/ui-bundle.mjs|ui-territory-radar
N-home-radar-card|engine|absent|app/src/ui/home/home.tsx|TerritoryRadarHomeCard
N-home-doc-radar|engine|absent|docs/screens/home-inbox.md|[Tt]erritory [Rr]adar
```

## Entry points at the pin

| Entry                                                | Evidence                                                                                                                                                                                           |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/engine/territory-radar`                    | `engine/territory-radar/routes.ts:160` (forwarded via `app/src/worker.ts:1216`)                                                                                                                    |
| `POST /api/engine/territory-radar/items/:id/state`   | `engine/territory-radar/routes.ts:174` (forwarded via `app/src/worker.ts:1216`)                                                                                                                    |
| `GET /api/engine/territory-radar/snapshot`           | `engine/territory-radar/routes.ts:188` (forwarded via `app/src/worker.ts:1216`)                                                                                                                    |
| Ask Doc `search_territory_radar` & citation renderer | `engine/territory-radar/doc-tool.ts:45` and `app/src/ui/doc-chat.tsx:93,1472,1636`                                                                                                                 |
| Watch/session statechart                             | `app/docs/statecharts/radar-watch-management.mmd:1-29`                                                                                                                                             |
| Home workspace & independent snapshot tiles          | `app/workspace.html:42`, `app/src/ui/home/home.tsx:2518-2528`, [Lead Board entry at the pin][lead-entry]                                                                                           |
| Not yet present at the pin                           | `/territory-radar` route, `app/territory-radar.html`, `app/src/ui/territory-radar/*`, `app/src/ui/home/territory-radar-card.tsx`, `app/css/territory-radar.css`, `docs/screens/territory-radar.md` |

[lead-board]: https://github.com/DoctorCRE/doctorcre-engine/blob/2e4b0439f17ff82270e47af9197d25062c11d630/app/src/ui/home/lead-snapshot.tsx#L15-L52
[lead-entry]: https://github.com/DoctorCRE/doctorcre-engine/blob/2e4b0439f17ff82270e47af9197d25062c11d630/app/src/ui/home/lead-snapshot.tsx#L27
