# Current state at the pin

This drawing reads `origin/main` at `aa387f61a4d82db47bc8f91555d83d28ae2e0697` ("Automatically populate deal workflow task results and file clear matches from incoming deal emails", `#2720`). The Engine, App and Studio all live in this repository, so one commit pins all three.

Batch 1 (`#2705`, drawing in [../lead-management/](../lead-management/README.md)) is live at the pin. The pin already has the reservoir in `next.candidate` with the human-only `candidate_review` trigger, the Lead Radar job door (`/jobs/lead-radar/*`), weekly NPPES capture, two CoStar CSV parsers (one in the Engine, one in the Studio), the pluggable email verifier, the five-tab Leads Hub with Lead Profile, play sequences with batch approval and staggered sends, the Studio Outlook dispatcher, reply and bounce auto-stop, and the Home `quiet_follow_ups` list. The `pecos-quarterly` and `fl-doh-licensure` sources are seeded but disabled. No collector reads PECOS, Sunbiz or FL DOH. Ask Doc cannot read the reservoir. Campaign counts cover only today. Categories and candidates classify every row in JavaScript on each request. Inbound mail matches only sends already marked `sent`. One recipient can be drafted by two partners at once.

## Keep or drop

| Unit | Behavior and evidence at the pin | Disposition |
| --- | --- | --- |
| Lead Radar sources | Seeds `nppes-weekly`, `costar-lease-csv`, and disabled `pecos-quarterly` and `fl-doh-licensure` (`schema/add-lead-management.sql:286-291`). Cadence allows only weekly, quarterly and manual (`schema/add-lead-management.sql:73`). | **Change.** Enable PECOS and FL DOH, add `sunbiz-fl-daily` and `practice-website`, and allow `daily` (LM-2). |
| `next.candidate` and `candidate_review` | Reservoir rows with source facts in `source_row` JSON (`schema/next.sql:1063-1082`). | **Keep and extend.** Add stored generated classification columns and indexes (LM-2, LM-15). Rows and trigger unchanged. |
| JSON expression indexes | `candidate_status_segment` and `candidate_status_vertical` on `source_row` (`schema/add-lead-management.sql:18-23`). | **Drop.** Superseded by the stored-column indexes (LM-2). `candidate_email` stays. |
| TS classifier | `classifyCandidate` derives play, vertical, channel, place, email, phone and lease bucket from JSON (`engine/lead-management/classify.ts:115-168`). | **Change.** Play, vertical, channel and place move to immutable SQL functions behind the generated columns. TS keeps email, phone, practice name and lease bucket (LM-15). |
| Hub reservoir reads | `reservoir()` loads every unreviewed row and classifies in JS; candidates scan in pages of 250 (`engine/lead-management/hub.ts:54-75,138-184`). | **Replace** with indexed SQL over the stored columns, same response shapes (LM-15). |
| Engine CoStar parser | `csvRecords` and `parseCoStar` inside the hub (`engine/lead-management/hub.ts:352-593`), served by `POST /lead-management/imports/costar` (`engine/lead-management/routes.ts:209-224`). | **Move** to `shared/costar-csv.ts` and `shared/csv.ts` (LM-14). |
| Studio CoStar parser | Separate reader and mapper with its own `source_key` rule (`studio/lead-radar/costar-csv.ts:54-81,203-205,251`), also used by NPPES for CSV reading (`studio/lead-radar/nppes.ts:6`). | **Delete.** Studio uses the shared parser and reader (LM-14). |
| Ingest and matching | Upserts on `(source, source_key)` and matches across sources by name with address, lease date or phone, never NPI (`engine/lead-management/ingest.ts:157-172,174-260`). | **Extend** with NPI matching and `match_only` items (LM-6). |
| Email verifier | `LocalMxVerifier` by default and `HttpApiVerifier` when `EMAIL_VERIFY_PROVIDER` and key are set (`studio/lead-radar/verify-email.ts:256-270`). It checks only never-checked emails, weekly (`studio/lead-radar/runtime.ts:111-133`, `engine/lead-management/jobs.ts:94-112`). | **Keep and extend** with the enrolled upgrade queue and a daily run (LM-9). |
| NPPES weekly collector | Reads only `npidata_pfile_*.csv` from the weekly ZIP (`studio/lead-radar/nppes.ts:147-148,275-278`). | **Extend** to read `endpoint_pfile_*.csv` for practice websites (LM-7). |
| Sources read | Returns sources, the last 20 runs and email-check counts, with no verifier mode (`engine/lead-management/routes.ts:135-171`). | **Extend** with `verifier` (LM-9). |
| Enrollment drafts | Each enroll preview inserts `draft_batch` rows and never retires them (`engine/lead-management/campaigns.ts:568-579`). Only `active` email is unique (`schema/add-lead-management.sql:184-185`). | **Change.** Retire superseded drafts and hold one prospect per partner across draft and active (LM-2, LM-16). |
| Reply and bounce matching | Matches only `sent` sends with `sent_at <= happened_at` (`engine/lead-management/campaigns.ts:1075-1092`). Bounces move only from `sent` (`campaigns.ts:1036-1041`). Unmatched mail falls through to ordinary capture (`engine/leads/email-intake.ts:437-450`). A receipt on a decided send refuses `send_already_decided` (`campaigns.ts:900-901`). | **Change** for the send-proof window (LM-13). |
| Campaign counts | Sent, replied, bounced and auto-stopped counted for today only (`engine/lead-management/campaigns.ts:772-806`). | **Keep** and add the all-time scorecard read (LM-11). |
| Territory Radar Doc tool | `searchTerritoryRadar` (`engine/territory-radar/doc-tool.ts:45-84`) registered as `search_territory_radar` (`engine/doc-tools.ts:2756-2783`). App-path links are allowed in answers (`engine/doc-tools.ts:476-492`). | **Copy the pattern** for `search_lead_reservoir` (LM-10). |
| Home quiet follow-ups | v6 dashboard column `quiet_follow_ups` (`engine/home-inbox.ts:662-665,916-957`, `shared/home.ts:29-35`), parsed in `app/src/ui/home/dashboard-read.ts:79-110` and queued as a `quiet` move (`app/src/ui/home/move-queue.ts:13-18`). | **Copy the pattern** for `warm_replies` (LM-12, LM-21). |
| Lead Profile contract | The App parses `lead-profile.v1` with a strict schema (`app/src/ui/lead-management/client.ts:53`). | **Keep v1** and add `lead-profile.v2` behind `contract=` (LM-16). |
| Studio Outlook outbox | One config per partner; `owner` may be `joe` or `dell` (`studio/mail/__main__.py:56`). Lead outreach runs inside `sweep()` (`studio/mail/outbox.py:347,419-425`). The Engine never marks a send `dispatched` (`studio/mail/lead_outreach.py:104-126`). | **Keep untouched.** Document the second-partner install (LM-17). |
| Weekly Studio schedule | One LaunchAgent, Sunday 20:30 (`studio/lead-radar/launchd/com.doctorcre.lead-radar-weekly.plist`). | **Keep** and add a daily LaunchAgent (LM-4, LM-8, LM-9). |

## Source inventory

One row per kept unit (`present`) and per new unit (`absent`), as `id|repo|present or absent|path|extended regex`. The path must exist at the pin. `tw check-gate1` runs every row with `git grep -E` at the base in plan.json and proves the check with three negative controls. Run `tw lock` after changing rows.

Probe lock: 47 dff90ab40fcb

```text
K-source-pecos-seed|engine|present|schema/add-lead-management.sql|\('pecos-quarterly', 'CMS PECOS quarterly file', 'pecos', false, 'quarterly'\)
K-source-fl-doh-seed|engine|present|schema/add-lead-management.sql|\('fl-doh-licensure', 'Florida health licensure', 'fl-doh-licensure', false, 'manual'\)
K-source-cadence-check|engine|present|schema/next.sql|cadence text not null check \(cadence in \('weekly', 'quarterly', 'manual'\)\)
K-active-email-index|engine|present|schema/next.sql|^create unique index lead_sequence_enrollment_active_email
K-candidate-table|engine|present|schema/next.sql|^create table candidate \(
K-ingest-match|engine|present|engine/lead-management/ingest.ts|^const candidateMatch = \(sourceId: string\)
K-ingest-door|engine|present|engine/lead-management/jobs.ts|leadManagementJobs\.post\("/lead-radar/ingest"
K-email-pending-door|engine|present|engine/lead-management/jobs.ts|"/lead-radar/email-checks/pending"
K-classifier|engine|present|engine/lead-management/classify.ts|^export function classifyCandidate\(
K-hub-js-scan|engine|present|engine/lead-management/hub.ts|const scanSize = 250;
K-hub-costar-parser|engine|present|engine/lead-management/hub.ts|^export function parseCoStar\(
K-studio-costar-parser|engine|present|studio/lead-radar/costar-csv.ts|^export function readCostarCsv\(
K-costar-upload-route|engine|present|engine/lead-management/routes.ts|"/lead-management/imports/costar"
K-sources-route|engine|present|engine/lead-management/routes.ts|leadManagement\.get\("/lead-management/sources"
K-reply-match-sent-only|engine|present|engine/lead-management/campaigns.ts|and s\.status = 'sent' and s\.sent_at <= \$\{mail\.happened_at\}
K-receipt-decided-refusal|engine|present|engine/lead-management/campaigns.ts|LeadManagementError\(409, "send_already_decided"\)
K-enroll-draft-insert|engine|present|engine/lead-management/campaigns.ts|insert into lead_sequence_enrollment \(sequence_id, candidate_id, party_id, owner_user_id, recipient_email, batch_id\)
K-today-counts|engine|present|engine/lead-management/campaigns.ts|count\(\*\) filter \(where status = 'stopped_reply'\)::int as replied
K-radar-doc-tool|engine|present|engine/territory-radar/doc-tool.ts|^export async function searchTerritoryRadar\(
K-radar-doc-registration|engine|present|engine/doc-tools.ts|"search_territory_radar",
K-home-quiet-column|engine|present|engine/home-inbox.ts|^const quietFollowUpsColumn =
K-home-v6-contract|engine|present|shared/home.ts|quiet_follow_ups\?: HomeQuietFollowUp\[\];
K-app-quiet-move|engine|present|app/src/ui/home/move-queue.ts|\{ kind: "quiet"; quiet: HomeQuietFollowUp \}
K-app-costar-upload|engine|present|app/src/ui/lead-management/radar-view.tsx|function CoStarUpload\(
K-app-send-counts|engine|present|app/src/ui/lead-management/campaigns-view.tsx|function SendQueue\(
K-nppes-provider-file|engine|present|studio/lead-radar/nppes.ts|npidata_pfile_
K-verifier-from-env|engine|present|studio/lead-radar/verify-email.ts|^export function verifierFromEnv\(
K-studio-runtime-commands|engine|present|studio/lead-radar/runtime.ts|command === "import-costar"
K-studio-outbox-owners|engine|present|studio/mail/__main__.py|owner not in \{"joe", "dell"\}
K-studio-outreach-sweep|engine|present|studio/mail/lead_outreach.py|^def sweep_lead_outreach\(
N-batch2-sources|engine|absent|schema/next.sql|sunbiz-fl-daily
N-stored-classification|engine|absent|schema/next.sql|play_category text generated always
N-held-enrollment-index|engine|absent|schema/next.sql|lead_sequence_enrollment_held_
N-ingest-match-only|engine|absent|shared/lead-management.ts|match_only
N-shared-costar|engine|absent|engine/lead-management/hub.ts|shared/costar-csv
N-fl-doh-route|engine|absent|engine/lead-management/routes.ts|imports/fl-doh
N-scorecard-route|engine|absent|engine/lead-management/routes.ts|campaigns/scorecard
N-enrich-door|engine|absent|engine/lead-management/jobs.ts|lead-radar/enrich
N-reply-in-flight|engine|absent|engine/lead-management/campaigns.ts|in_flight|inFlight
N-reservoir-doc-tool|engine|absent|engine/doc-tools.ts|search_lead_reservoir
N-home-warm-replies|engine|absent|engine/home-inbox.ts|warm_replies
N-home-warm-contract|engine|absent|shared/home.ts|HomeWarmReply
N-nppes-endpoints|engine|absent|studio/lead-radar/nppes.ts|endpoint_pfile
N-studio-new-commands|engine|absent|studio/lead-radar/runtime.ts|import-fl-doh|sunbiz|pecos
N-app-fl-doh-upload|engine|absent|app/src/ui/lead-management/radar-view.tsx|FlDohUpload
N-app-scorecard|engine|absent|app/src/ui/lead-management/campaigns-view.tsx|Scorecard
N-second-outbox-guide|engine|absent|studio/mail/README.md|Dell
```

## Entry points at the pin

| Entry | Evidence |
| --- | --- |
| `POST /jobs/lead-radar/ingest`, `GET /jobs/lead-radar/sources`, `GET /jobs/lead-radar/email-checks/pending`, `POST /jobs/lead-radar/email-checks` | `engine/lead-management/jobs.ts:54-126` |
| `GET /jobs/lead-outreach/due`, `POST /jobs/lead-outreach/sends/:id/receipt` | `engine/lead-management/jobs.ts:147-183` |
| `GET /api/engine/lead-management/categories`, `/candidates`, `/profile/:id`, `/sources` | `engine/lead-management/routes.ts:123-171` |
| `POST /api/engine/lead-management/imports/costar`, `/campaigns/enroll`, `/campaigns/approve-batch` | `engine/lead-management/routes.ts:209-243` |
| Inbound outreach mail (`lead-outreach-inbound`) | `engine/leads/email-intake.ts:397-456` |
| `GET /api/engine/home/inbox?view=dashboard&contract=home-inbox.v6` | `engine/home-inbox.ts:1013-1050` |
| Ask Doc tool registry | `engine/doc-tools.ts:2756-2783` |
| Mounts | `engine/worker.ts:273` (partner), `engine/worker.ts:427` (jobs) |
| Studio commands `weekly`, `import-costar`, `verify-emails` | `studio/lead-radar/runtime.ts:136-155` |
| Studio outbox sweep | `studio/mail/outbox.py:347`, `studio/mail/lead_outreach.py:129` |
| Not yet present at the pin | `schema/add-lead-management-batch2.sql`, `shared/csv.ts`, `shared/costar-csv.ts`, `shared/fl-doh-csv.ts`, `engine/lead-management/{enrich,scorecard,doc-tool,warm-replies}.ts`, `studio/lead-radar/{pecos,sunbiz,enrich-contact}.ts`, `studio/lead-radar/launchd/com.doctorcre.lead-radar-daily.plist`, `app/src/ui/lead-management/scorecard-view.tsx` |
