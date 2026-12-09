# Slices

Five slices, all `kind: feature`. [slices.yaml](slices.yaml) is the machine-readable source; titles there are exact. Issue numbers are filled in when the coordinator files the sub-issues of [#2251](https://github.com/DoctorCRE/doctorcre-engine/issues/2251).

| ID  | Slice                                                                                                       | Steps                                      | Lane            | Depends on | Proof                                                                            |
| --- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------ | --------------- | ---------- | -------------------------------------------------------------------------------- |
| E1  | Database holds approved ad versions, whole-cent caps and the monthly spend ceiling                          | Saved fields, PA-4 (ceiling), PA-11 (link) | `schema-api`    | —          | Database tests                                                                   |
| E2  | Partners draft, edit, approve and discard Meta ads and read paid results beside organic ones                | PA-1..PA-5, PA-11, PA-12                   | `schema-api`    | E1         | Unit and database tests                                                          |
| E3  | Meta ads adapter builds paused campaigns, verifies them against the approval and reads spend in whole cents | PA-7                                       | `meta-adapter`  | —          | Unit and fake-Graph tests                                                        |
| E4  | The Engine launches approved ads, guards every cap and applies partner pause, resume and stop               | PA-6, PA-8, PA-9, PA-10                    | `spend-control` | E2, E3     | Database and fake-Graph tests; local Worker drive; replay on the integrated head |
| A1  | Partners draft, approve and control paid ads and see cost per lead in Marketing                             | PA-13, PA-14                               | `app-ads`       | —          | App unit and browser tests                                                       |

## E1 · Database

`schema/add-paid-ads.sql` (new) and the same change in `schema/next.sql`: the tables `ad`, `ad_version`, `ad_approval`, `ad_spend_ceiling`, `ad_handoff`, `ad_control` and `ad_spend_reading`; `tracked_link.ad_id`; every constraint, trigger, index and grant named in [flows](flows.md#saved-fields). `ad_spend_ceiling` ships empty; the coordinator applies the owner's first months as reviewed SQL after deploy.

Also: `engine/marketing/ads/schema.test.ts` (rules and grants), `engine/ontology/catalog.test.ts` (rewind the new objects), `engine/next-database.test.ts` (grants), and the generated outputs a schema change rewrites: `engine/next-database.d.ts` (`npm run types:next`; ignored by git, listed so the write-set check never blocks a regenerated copy) and the `docs/database` pages from `docs/database/generate.sh`. The [#2172](https://github.com/DoctorCRE/doctorcre-engine/issues/2172) build was blocked when those generated paths were missing from the schema slice; every page the new foreign keys touch (`post`, `post_text`, `app_user`, `tracked_link`) is listed here for that reason.

## E2 · Drafts, approvals and paid results

New `engine/marketing/ads/rules.ts` (`adVersionInput`, `checkAdVersion`), `engine/marketing/ads/money.ts` (`costPerLead`) and `engine/marketing/ads/routes.ts` (router `paidAds`: PA-1 to PA-5 and PA-12), each with tests. Every save goes through `runNextSave`; every read has an order ending in a unique column and a limit. The router is mounted by E4, so E2's tests call it with `app.request`.

## E3 · Meta ads adapter

New `engine/marketing/ads/meta-ads.ts`: `metaDailyBudget`, `centsFromAmount`, the four bodies, `matchesApproval`, `metaOutcome`, `insightsUrl`, and the calls (`findByName`, `create`, `uploadImage`, `readBack`, `setStatus`, `readInsights`, `readEffectiveStatus`, `linkedInstagram`), with tests against a fake `fetch`. No database, no binding.

## E4 · Launcher, controls and guard

New `engine/marketing/ads/launcher.ts` (`launchStep`, `runAdLauncher`), `engine/marketing/ads/controls.ts` (router `adControls`: PA-8, and the shared `applyControl` record-call-settle path), and `engine/marketing/ads/guard.ts` (`guardAction`, `readSpend`, `runPaidAds`), each with tests. `engine/worker.ts` gains `partnerApi.route("/api/engine", paidAds)` and `partnerApi.route("/api/engine", adControls)`; `engine/worker-entry.ts` gains one `runPaidAds(env, scheduledAt)` call with its own `.catch` and the bindings type; `engine/worker-start-rpc.test.ts` follows the scheduled bindings.

## A1 · Paid ads tab and Scorecard

New `app/src/ui/marketing-ads.tsx` and `app/src/ui/marketing-ads-model.ts` with `app/test/marketing-ads-model.test.ts`; `app/src/ui/marketing.tsx` appends the tab and its wire schema; `app/src/ui/marketing-scorecard.tsx` adds the paid pane; `app/test/marketing.browser.ts`, `app/css/marketing.css` and `docs/screens/marketing.md` (a new `## Paid ads` section and the Scorecard pane) follow.
