# Current state at the pin

This drawing reads `origin/main` at `03265a063dda169bee6dfad46c1052c5a6550c01` ("Show partner first names and clip notes cleanly", `#2704`). All three layers (Engine, App, and Studio) live in this repository, so one commit pins all three.

At the pin, `next.candidate` already holds all **9,938** rows copied from the legacy CARR `candidate_pool` (9,846 unreviewed, 87 suppressed, 5 promoted), complete with `source`, `source_key`, `source_row`, `estimated_lease_on`, `lease_estimate_source`, and the `candidate_review` trigger that prevents background jobs from promoting or declining candidates. However, only `engine/proposals.ts` and `engine/home-inbox-review.ts` read `next.candidate` (strictly for `outlook-intake` email leads). No collector writes new provider leads into `next.candidate`, no UI surfaces the 9,938-row reservoir or play-based tiles, no dedicated `/leads/:id` profile page exists, no inbound SOPs appear inside Leads, and no staggered outreach sequence dispatcher exists on top of `studio/mail/outbox.py`.

## Keep or drop

| Unit                                                         | Behavior and evidence at the pin                                                                                                                                                                         | Disposition                                                                                                                                                                             |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `next.candidate` table & `candidate_review` trigger          | Holds 9,938 copied reservoir rows; enforces human-only promote/decline and preserves provenance (`schema/next.sql:1063-1120`).                                                                           | **Keep and extend.** Add play/vertical read indexes and allow partner-sponsored promotion on positive reply; keep all 9,938 rows untouched.                                             |
| `next.party_role` (`role = 'lead'`) & five-lane Leads Kanban | Serves the ~407 worked leads on `/leads` (`engine/leads/board.ts`, `engine/leads/routes.ts`, `app/leads.html`, `app/src/ui/js/leads-workspace-app.ts`).                                                  | **Keep intact as the Board tab.** Wrap `/leads` with the five-tab Hub header (**Categories · Board · Campaigns · SOPs · Sources**) without regressing the no-scroll Kanban board.       |
| Existing Leads changes & claim routes                        | Handles claim, stage moves, notes, and lead updates on `/api/engine/leads/*` (`engine/leads/changes.ts:1-60`).                                                                                           | **Keep unchanged.** Worked-lead edits continue using these routes; new reservoir/campaign/profile routes mount under `/api/engine/lead-management/*`.                                   |
| Studio `/jobs/*` Access door & `jobStamp`                    | Authenticates Studio jobs via `JOBS_ACCESS_AUD` and `Engine-Job` header (`engine/worker.ts:413-418`).                                                                                                    | **Reuse.** Mount `leadManagementJobs` beside `territoryRadarJobs` with job slugs `lead_radar` and `lead_outreach`.                                                                      |
| Partner `/api/engine/*` door & `userStamp`                   | Authenticates signed-in partners (`engine/worker.ts:258-310`); App Worker forwards `/api/engine/*` (`app/src/worker.ts:1216`).                                                                           | **Reuse.** Mount `leadManagement` on `partnerApi` at `/api/engine`.                                                                                                                     |
| Studio `mail-contact-policy` DNC gate                        | Checks recipient emails against `active_do_not_contact` before dispatch (`engine/activity/mail-contact-policy.ts:25-60`).                                                                                | **Reuse.** Every outreach send passes DNC policy both at Engine scheduling time and Studio dispatch time.                                                                               |
| Studio AppleScript Outlook outbox (`press_outlook`)          | Sends approved plain-text drafts through local Outlook and verifies delivery in Sent (`studio/mail/outbox.py:346-420`, `studio/mail/outlook.py:247`).                                                    | **Extend.** Add `studio/mail/lead_outreach.py` called inside `sweep()` to dispatch due staggered outreach sends via `press_outlook` with Sent reconciliation.                           |
| Inbound email capture (`engine/leads/email-intake.ts`)       | Files captured partner mailbox emails into `next.activity` / `email` (`engine/leads/email-intake.ts:1-60`).                                                                                              | **Extend.** Call `stopOutreachOnReplyOrBounce` inside the filing transaction when an inbound message or NDR matches an active outreach enrollment.                                      |
| Territory Radar tables & studio collector pattern            | Proves the `studio/<feature>/` + `/jobs/<feature>/ingest` + `shared/<feature>.ts` pattern and holds 1,453 live corridor signals (`studio/territory-radar/runtime.ts`, `engine/territory-radar/jobs.ts`). | **Keep and cross-link.** Copy collector pattern for `studio/lead-radar/`; query `next.territory_radar_item` read-only on Lead Profiles for corridor context.                            |
| App React/TS island bundler & route table                    | `UI_ENTRIES` bundles `app/src/ui/*.tsx` with `../shared/*.ts` (`app/scripts/ui-bundle.ts:11-55`); `routeEntries` maps `/leads` (`app/src/ui/js/routes.ts:18`).                                           | **Extend.** Register `ui-lead-management` and `ui-lead-profile` islands plus `/leads/:id` -> `lead-profile.html`.                                                                       |
| Legacy `public.practice_origination_*` tables & CARR scripts | Empty (`0` rows) in `public`; CARR `radar-weekly` / `lead_signals.py` retired Dec 3–4.                                                                                                                   | **Drop / do not build on.** Keep existing `/api/engine/reasons-to-reach-out` untouched for compatibility, but route all new capture through `next.candidate` + `next.candidate_signal`. |

## Source inventory

One row per kept unit (`present`) and per new unit (`absent`), as `id|repo|present or absent|path|extended regex`. The path must exist at the pin. `tw check-gate1` runs every row with `git grep -E` at the base in `plan.json` and proves the check with three negative controls. Run `tw lock` after changing rows.

Probe lock: 22 ac87e3152ac5

```text
K-candidate-table|engine|present|schema/next.sql|^create table candidate \(
K-candidate-trigger|engine|present|schema/next.sql|create trigger candidate_review after insert or update on candidate
K-job-table|engine|present|schema/next.sql|^create table job \(
K-dnc-policy-route|engine|present|engine/activity/mail-contact-policy.ts|"/mail-contact-policy"
K-worker-jobs-door|engine|present|engine/worker.ts|accessDoor\("jobs", \(env\) => env\.JOBS_ACCESS_AUD\)
K-worker-partner-leads|engine|present|engine/worker.ts|partnerApi\.route\("/api/engine", leadChanges\)
K-worker-territory-jobs|engine|present|engine/worker.ts|app\.route\("/jobs", territoryRadarJobs\)
K-leads-routes|engine|present|engine/leads/routes.ts|leads\.get\("/leads"
K-leads-email-intake|engine|present|engine/leads/email-intake.ts|export const leadEmailIntake
K-territory-radar-item|engine|present|schema/next.sql|territory_radar_item
K-studio-outbox-sweep|engine|present|studio/mail/outbox.py|^def sweep\(
K-studio-press-outlook|engine|present|studio/mail/outlook.py|^def press_outlook\(
K-app-leads-route|engine|present|app/js/routes.js|\["/leads","leads\.html","/leads"\]
K-app-ui-entries|engine|present|app/scripts/ui-bundle.mjs|export const UI_ENTRIES =
K-app-shared-source|engine|present|app/scripts/ui-bundle.mjs|export const SHARED_SOURCE = "\.\./shared"
K-app-leads-html|engine|present|app/leads.html|ui-leads-workspace-app\.generated\.js
N-lead-mgmt-worker-mount|engine|absent|engine/worker.ts|leadManagementJobs|leadManagement
N-lead-mgmt-schema|engine|absent|schema/next.sql|lead_outreach_send|lead_sequence_enrollment
N-lead-mgmt-email-stop|engine|absent|engine/leads/email-intake.ts|stopOutreachOnReplyOrBounce
N-lead-mgmt-outbox-hook|engine|absent|studio/mail/outbox.py|sweep_lead_outreach
N-lead-mgmt-profile-route|engine|absent|app/js/routes.js|/leads/:id
N-lead-mgmt-ui-entry|engine|absent|app/scripts/ui-bundle.mjs|ui-lead-management
```

## Entry points at the pin

| Entry                                                  | Evidence                                                                                                                                                                                                                      |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/engine/leads`, `GET /api/engine/leads/:lead` | `engine/leads/routes.ts:44,105`                                                                                                                                                                                               |
| `POST /api/engine/leads/:lead/changes`                 | `engine/leads/changes.ts:60`                                                                                                                                                                                                  |
| `POST /jobs/mail-contact-policy`                       | `engine/activity/mail-contact-policy.ts:25`                                                                                                                                                                                   |
| `POST /jobs/leads/email-intake`                        | `engine/leads/email-intake.ts:1`                                                                                                                                                                                              |
| `studio/mail/outbox.py:sweep()` + `press_outlook()`    | `studio/mail/outbox.py:346`, `studio/mail/outlook.py:247`                                                                                                                                                                     |
| `/leads` App shell & bundle entries                    | `app/leads.html`, `app/src/ui/js/routes.ts:18`, `app/scripts/ui-bundle.ts:23`                                                                                                                                                 |
| Not yet present at the pin                             | `shared/lead-management.ts`, `schema/add-lead-management.sql`, `engine/lead-management/*`, `studio/lead-radar/*`, `studio/mail/lead_outreach.py`, `app/src/ui/lead-management/*`, `app/lead-profile.html`, `/leads/:id` route |
