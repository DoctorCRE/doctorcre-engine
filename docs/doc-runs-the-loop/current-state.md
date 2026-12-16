# Current state at the pin

At the base Doc answers when a partner asks, on that partner's Mac, one claim at a time across chat, rewrites and mail. A run is cut off locally at 45 seconds inside a 60-second claim set once at claim time. A claim knows only the dates of the request and the run. The pieces this plan reuses already exist: the suggestion queue with its decision and dismiss-reason columns, Home marks and drop reasons, confirmed critical dates with option notices, the deal attention sweep and its quiet-deal rule, the preference-signal store, the approved preference flow, standing jobs, watches, the Doc backup runner, the Home queue and Doc's attention tool. What is missing is anything that starts Doc from a business event, separate lanes, claim renewal, a brief of the business, a place for finished work, one ranking and a path from rejections back into prompts.

## Keep or drop

| Unit | Behavior and evidence at the pin | Disposition |
| --- | --- | --- |
| Claim and run length | A claim lasts 60 seconds, set once ([doc-queue](../../engine/doc-queue.ts) `leaseEnd`, line 141). The Mac cuts each run at 45 seconds ([doc-link](../../scripts/doc-link.ts) line 1341). Its 10-second heartbeat asks for a new claim; it does not extend the running one. | **Change.** Renew the running claim every 10 seconds up to a per-kind ceiling (DL-5). |
| One claim per partner | Any live claim in chat, rewrite or mail blocks every other queue for that partner ([doc-queue](../../engine/doc-queue.ts) `blocked`, lines 1169-1175). | **Change.** One live claim per lane: chat, mail, background (DL-4). |
| What a run knows | The claim carries the Central dates of request and run only ([doc-queue](../../engine/doc-queue.ts) lines 617-620). | **Change.** Add the daily brief to chat and background claims, not to mail (DL-3). |
| Read budget | 16 record reads and 4 knowledge reads per turn ([doc-tools](../../engine/doc-tools.ts) line 1726). | **Keep for chat. Change for background:** the per-kind ceiling replaces the read count (Q8). The file is leased by #3442 tonight. |
| Book-wide reads | In flight as #3442 and #3448. | **Keep and reuse.** Background jobs use the same read tools. No second read path. |
| Mail judgments | Tool-less on purpose ([doc-link](../../scripts/doc-link.ts) `allowMailTools = false`, line 239). | **Keep unchanged.** Own lane, no tools, no brief. |
| Lead child jobs and Home notes | Run with no tools ([child protocol](../../engine/doc-child-protocol.ts) line 92). | **Keep.** Lead child jobs stay interactive in Ask Doc. Background jobs are a separate lane with read tools. |
| Backup runner | Off in production (`DOC_BACKUP` false in `wrangler.jsonc`). Standing runs never use it ([doc-queue](../../engine/doc-queue.ts) line 1130). | **Keep switched off** until Q1. Background jobs may use it only when Q1 says yes, under a daily cap. |
| Standing jobs | Partner-written scheduled instructions that start a chat ([doc-standing-jobs](../../engine/doc-standing-jobs.ts)). Never used. | **Keep** as the partner's own schedule tool. Doc's event jobs do not reuse them; an event job has no chat. |
| Watches | Deterministic private watches on meetings, follow-ups and lease notices ([doc-watches](../../engine/doc-watches.ts)). Never used. | **Keep.** A watch result that needs attention raises a DL-1 event instead of a separate Home cell, after Q4. |
| Preferences and grants | Typed preference rows and confirmation grants ([doc-preferences](../../engine/doc-preferences.ts), [doc-approval](../../engine/doc-approval.ts)). Never used. | **Keep.** Memory notes are a new personal key on the same flow (DL-14). Grants stay for Ask Doc actions only; background jobs never act on a grant. |
| Child jobs | Lead child jobs in one chat ([doc-child-jobs](../../engine/doc-child-jobs.ts)). Never used. | **Keep** as is. |
| Learning signals | Nine signal kinds are stored; only the three draft-length kinds are read back ([learning](../../engine/doc-preference-learning.ts) line 220). | **Change.** Read all kinds per job kind, add `rejected_work` and `edited_before_approve` (DL-13). |
| Suggestions | One decision queue with kinds for next step, finish a step, stage moves, log a call and leads, with dismiss reasons (`proposal` in `schema/next.sql`). Mostly undecided or rejected. | **Change.** Add a Doc-work source so a proposal can come from a job. Keep every existing kind and save door. Old undecided ones go to an Inbox shelf (DL-18). |
| Quiet-deal follow-up drafts | Queued as mail jobs for an outside service that is switched off ([follow-up-queue](../../engine/follow-up-queue.ts) line 95, [follow-up-openai](../../engine/follow-up-openai.ts) lines 185-190). Never completed. | **Drop the outside-service sender.** Route through DL-16. Convert queued rows once. |
| Three rankings | The App sorts moves by group, days late, time and fee ([move-queue](../../app/src/ui/home/move-queue.ts) lines 582-592). The Engine inbox sorts newest first ([home-inbox](../../engine/home-inbox.ts) line 1089). Doc's attention tool sorts by tier, days late and due date ([doc-attention](../../engine/doc-attention.ts) lines 148-155). | **Change to one.** One Engine rank read by Home and Doc (DL-9). The App sort is removed once Home reads the Engine order. |
| Updates feed | The screen is already folded into Home ([Home brief](../screens/home-inbox.md)). The Engine feed still holds deal alerts and portal notices, and the shell badge counts its unread rows ([shell](../../app/js/shell.js) line 167). | **Change.** Deal alerts and portal notices become events. Badge counts the ranked list. Feed read removed after its last caller (DL-18). |
| Weekly opportunities | The approved weekly practice read exists ([routes](../../engine/opportunities/routes.ts)). | **Keep and reuse** as the input for DL-17. |
| Partner asks, tour feedback, meeting prep, confirmed dates | Existing Home moves. | **Keep** as moves in the one ranked list. |

## Source inventory

One row per kept unit (`present`) and per new unit (`absent`), as `id|repo|present or absent|path|extended regex`. `tw check-gate1` runs every row with `git grep -E` at the base in plan.json and proves the check with three negative controls. Run `tw lock` after changing rows.

Probe lock: 33 035c401b2e7f

```text
K-claim-lease|repo|present|engine/doc-queue.ts|clock_timestamp\(\) \+ interval '60 seconds'
K-local-cutoff|repo|present|scripts/doc-link.ts|Math\.min\(45_000, expires - 15_000 - startedAt\)
K-one-claim|repo|present|engine/doc-queue.ts|and \(select until from blocked\) is null
K-date-only|repo|present|engine/doc-queue.ts|'today', \(now\(\) at time zone 'America/Chicago'\)::date
K-read-limit|repo|present|engine/doc-tools.ts|const readLimits = \{ reads: 16, knowledge_reads: 4 \}
K-backup-off|repo|present|wrangler.jsonc|"DOC_BACKUP": "false"
K-standing-mac-only|repo|present|engine/doc-queue.ts|and \(not \$\{standingRun\} or \$\{runner !== "backup"
K-mail-tool-less|repo|present|scripts/doc-link.ts|const allowMailTools = false;
K-child-no-tools|repo|present|engine/doc-child-protocol.ts|Do not use tools, send anything or propose a business write
K-proposal-kinds|repo|present|schema/next.sql|kind in \('next_step', 'next_step_done', 'phase_move', 'new_lead', 'lead_stage_move'
K-dismiss-reason|repo|present|schema/next.sql|constraint proposal_dismiss_reason check
K-critical-date|repo|present|schema/next.sql|kind text not null check \(kind in \('loi_expiry', 'option_notice'
K-signal-kinds|repo|present|engine/doc-preference-learning.ts|\| "undo_mail_link";
K-signals-read|repo|present|engine/doc-preference-learning.ts|signal in \('shorter_drafts_for', 'shorter_drafts_against', 'drop_reply_too_short'\)
K-follow-up-queue|repo|present|engine/follow-up-queue.ts|gen_random_uuid\(\), 'follow_up_draft', deal_id
K-follow-up-outside|repo|present|engine/follow-up-openai.ts|env\.FOLLOW_UP_OPENAI_ENABLED !== "true"
K-app-rank|repo|present|app/src/ui/home/move-queue.ts|export function leadMove\(
K-inbox-order|repo|present|engine/home-inbox.ts|b\.activity_at\.localeCompare\(a\.activity_at\)
K-doc-rank|repo|present|engine/doc-attention.ts|Number\(b\.tier === 1\) - Number\(a\.tier === 1\)
K-alerts-to-feed|repo|present|engine/deals/attention-alerts.ts|insert into home_update \(user_id, deal_id, what, held_until\)
K-updates-badge|repo|present|app/js/shell.js|const feed = await client\.updatesCount\(\);
K-updates-folded|repo|present|docs/screens/home-inbox.md|Updates is no longer a separate screen
K-standing-jobs|repo|present|engine/doc-standing-jobs.ts|const standingJobInput = z\.strictObject
K-memory-flow|repo|present|docs/doc-harness/memory.md|Mail, prior answers and model guesses cannot create preferences
K-weekly-read|repo|present|engine/opportunities/routes.ts|opportunit
N-event-table|repo|absent|schema/next.sql|create table doc_event
N-work-table|repo|absent|schema/next.sql|create table doc_work
N-brief-table|repo|absent|schema/next.sql|create table doc_brief
N-claim-renewal|repo|absent|engine/doc-queue.ts|renewDocClaim|run_ceiling_seconds
N-background-lane|repo|absent|engine/doc-queue.ts|'background'
N-work-signal|repo|absent|engine/doc-preference-learning.ts|rejected_work|edited_before_approve
N-memory-note|repo|absent|engine/doc-preferences.ts|memory_note
N-waiting-strip|repo|absent|app/src/ui/home/move-queue.ts|waiting on your Mac
```

## Entry points at the pin

| Entry | Evidence |
| --- | --- |
| One-minute Worker cron | `wrangler.jsonc` `triggers.crons` |
| Doc link claim | `POST /api/engine/doc/link/claim` ([routes](../../engine/doc-link-routes.ts)) |
| Deal attention sweep | `sweepDealAttentionAlerts` ([attention-alerts](../../engine/deals/attention-alerts.ts)) |
| Home queue | v6 dashboard read ([home-inbox](../../engine/home-inbox.ts)) and the App's move queue |
| Doc attention tool | `readDocAttention` ([doc-attention](../../engine/doc-attention.ts)) |
| Weekly opportunities | [opportunities routes](../../engine/opportunities/routes.ts) |
