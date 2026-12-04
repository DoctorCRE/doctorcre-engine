# Current behavior at the pinned base

The source pin is `ff2a593d39182ce0bcfa1b6e9cafa4935dc3dff9` on `origin/main`. The projection below checks committed code only. It cannot attest to deployed Workers, production rows, Outlook archives or R2 objects. The private December 4 audit supplied the production coverage findings. Its counts and identifiers stay in the private plans repository.

## Keep-or-drop reconciliation

| Unit                                                                               | Starting behavior and evidence at the pin                                                                                                                                                                       | Recommended disposition                                                                                                                                            |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Board state expressions (`engine/deals/shared.ts`)                                 | `boardPhase`, `isLostDeal`, `boardOutcome`, `boardClosedOn` and `openBoardDeal` are SQL fragments each reader joins on its own. The imported overlay wins when its phase instant equals the latest native move. | **Keep** the meaning row for row. **Move** it into the `deal_state` view (DC-1) and point every reader at the view. Delete the fragments once no reader uses them. |
| Seed test (`seededWithoutMove` in `engine/deals/plan-read.ts`)                     | Treats an `old_system` phase row whose two clocks match and that has no earlier row as having no known entry day.                                                                                               | **Keep** as the `seeded_unknown` basis in DC-1. Delete the inline copy after the view owns it.                                                                     |
| Four automatic proofs (`evidenceOf` in `engine/deals/checklist.ts`)                | Only executed lease, expiration, invoiced date and all-received installments can finish a step.                                                                                                                 | **Drop.** Replace with the DC-2 read and the DC-3 rule table, which keep those four rules and add the other Wave 1 sources.                                        |
| Proof overriding a skip (`settle` in `engine/deals/checklist.ts`)                  | `const complete = evidence && ...` is spread over the item, so automatic proof replaces a partner skip.                                                                                                         | **Drop.** DC-4 puts an explicit skip first.                                                                                                                        |
| Empty request list (`requests: []` in `planChecklist`)                             | The next-schema Plan never passes document requests.                                                                                                                                                            | **Keep** empty in Wave 1. Portal request receipts become a DC-2 source in Wave 2.                                                                                  |
| Partner checks (`deal_todo_progress`, `playbook_completion`, `complete_deal_todo`) | A direct check writes progress and the journal in one transaction. Reopen updates progress. Some evidence-mode progress rows were written outside this door.                                                    | **Keep** unchanged. DC-4 reads them. Rows saved outside the door show as legacy attestations. No journal rows are invented.                                        |
| Workflow plan JSON (`workflow_plan_for_deal`)                                      | Step objects omit `track`, so Plan serializes `alongside` steps into the main chain.                                                                                                                            | **Change.** Add `track` and `forecast_kind` (DC-2).                                                                                                                |
| Timing lookup (`lengths: typicalLengthsOf(kind)`)                                  | Reads lengths by the nullable `deal.kind`. A Lease workflow selected from a legacy reason finds no lengths and shows `kind_not_recorded`.                                                                       | **Change** to `forecast_kind` (DC-2, DC-6).                                                                                                                        |
| Forecast loop (`planOf` in `engine/deals/plan.ts`)                                 | One serial cursor through every unskipped row. Two named rows are off-chain. The first untimed row nulls the cursor, and a target date counts only where a length exists.                                       | **Change** to DC-7 with a pure `forecastChain` that `planOf` calls. Keep display states and the off-chain rows.                                                    |
| Late-work rule (`sat > 2 * typical_days`)                                          | Uses the same chain. Ages a seed-only phase from its import day.                                                                                                                                                | **Keep** the two-times threshold. **Change** its inputs per DC-8.                                                                                                  |
| Commission sum check (`commission_adds_up`)                                        | `sum(amount) > coalesce(min(gross), 0)` refuses every positive installment while the gross is unknown.                                                                                                          | **Change** to check only a known gross (DC-9).                                                                                                                     |
| Ladder rule (`commission_ladder_holds`)                                            | A saved gross needs the owner's ladder.                                                                                                                                                                         | **Keep.** It never blocks an installment with an unknown gross.                                                                                                    |
| Allocation view (`commission_split`)                                               | Inner join to the owner's ladder, so no ladder gives no rows.                                                                                                                                                   | **Keep.** No rows reads as "split pending" (DC-11).                                                                                                                |
| Invoiced view (`deal_invoiced`)                                                    | Earliest of installment dates and imported markers. Feeds the board, the open-name reservation and invoice matching.                                                                                            | **Keep** the name and columns as a compatibility view over `deal_invoice` (DC-10).                                                                                 |
| Imported invoice markers (`imported_deal_invoiced`)                                | Date-only markers with no amount or installment.                                                                                                                                                                | **Keep** as import source. Copy each into `deal_invoice` with its provenance (DC-10).                                                                              |
| Earliest-date veto (`invoice_email_target`)                                        | Refuses any invoice mail whose date differs from the deal's first invoice date, which blocks a second installment.                                                                                              | **Drop** the veto. Match at installment grain (DC-10).                                                                                                             |
| Invoice capture, held review and mark-paid doors                                   | `/invoice-emails`, `/deals/:deal/held-invoices/:invoice/apply` and `/invoices/mark-paid` exist with guarded versions.                                                                                           | **Keep** unchanged. Wave 2 adds the Studio sender (DC-20).                                                                                                         |
| Installment creation                                                               | No partner door creates a commission header or installment. Copies and tests insert them directly.                                                                                                              | **Add** the DC-9 partner door.                                                                                                                                     |
| Attachment door (`/jobs/attachments`, `/jobs/files/:sha256`)                       | Verifies R2 metadata, deduplicates by hash and links a stored email. Studio uploads only from one folder for one open deal.                                                                                     | **Keep.** Wave 2 adds accepted-link replay (DC-14).                                                                                                                |
| Lease records and `propose_critical_dates()`                                       | Versioned lease tables exist. The generator proposes lease end, rent start, option notices and offer expiry, with no normal intake caller and no commencement.                                                  | **Keep.** Wave 2 adds the save path and commencement (DC-16, DC-17).                                                                                               |
| Calendar agenda                                                                    | A rolling per-mailbox snapshot replaced on each upload.                                                                                                                                                         | **Keep** the snapshot. Wave 2 adds durable occurrences (DC-18).                                                                                                    |
| Hydration script (`scripts/deal-data-hydration.ts`)                                | Repeatable-read preview, per-deal locks and resume, scoped to open deals by `countsAsOpenDeal`.                                                                                                                 | **Keep.** Wave 3 widens it to every `deal_state` cohort (DC-21).                                                                                                   |

## Mounted routes and entry points at the pin

| Entry point                                                                                             | Baseline behavior                                                                                                  |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `GET /deals`, `GET /deals/:deal` (`engine/deals/routes.ts`)                                             | Board and deal detail, including the Plan timeline from `planForRead` and `boardTimeline`.                         |
| `POST /deals/:deal/workflow/todos/:todo/skip`, check and reopen (`engine/knowledge/workflow-routes.ts`) | Direct partner skip, check and reopen through `write_deal_todo_skip`, `complete_deal_todo` and `reopen_deal_todo`. |
| `POST /deals/:deal/plan-dates` (`engine/deals/plan-dates.ts`)                                           | Partner confirmed working dates.                                                                                   |
| `POST /jobs/deals/workflow-suggestions` (`engine/deals/workflow-suggestions.ts`)                        | Deterministic next-task proposals from the checklist.                                                              |
| `GET /invoices`, `POST /invoices/mark-paid`                                                             | Invoice tracker and guarded receipt save.                                                                          |
| `POST /jobs/invoice-emails`, `GET /jobs/invoice-emails`                                                 | Invoice mail capture and the nightly dispatch read.                                                                |
| `GET /deals/:deal/held-invoices`, `POST /deals/:deal/held-invoices/:invoice/apply`                      | Partner review of held invoice evidence.                                                                           |
| `POST /jobs/activities`, `POST /jobs/activities/:activity_id/about`                                     | Mail and activity capture with mailbox bindings.                                                                   |
| `PUT /jobs/files/:sha256`, `POST /jobs/attachments`                                                     | Verified attachment upload and filing.                                                                             |
| `PUT /jobs/calendar/agenda`                                                                             | Rolling agenda snapshot.                                                                                           |
| `POST /call-captures/:source/report`                                                                    | Scoped call filing.                                                                                                |
| `studio/nightly/dispatch.py` `invoices`                                                                 | Applies eligible captured invoice evidence.                                                                        |
| `POST /deals/:deal/commission-installments`                                                             | Not mounted. Added by DC-9.                                                                                        |

## Executable source inventory

Each row is `id|repo|expected|path|extended regex`. Run the Bash block from the repository root. The verifier reads this drawing and the pinned Git objects. It never queries a database.

```text
STATE-BOARD-PHASE|engine|present|engine/deals/shared.ts|export const boardPhase = sql
STATE-BOARD-LOST|engine|present|engine/deals/shared.ts|export const isLostDeal =
STATE-OPEN-TEST|engine|present|engine/deals/shared.ts|export const openBoardDeal =
STATE-VIEW|engine|absent|schema/next.sql|create view deal_state
STATE-SEED-TEST|engine|present|engine/deals/plan-read.ts|export const seededWithoutMove
STATE-BOARD-TIMELINE|engine|present|engine/deals/next-board.ts|boardTimeline
STATE-DETAIL-PLAN|engine|present|engine/deals/next-detail.ts|planForRead
STATE-ATTENTION-PLAN|engine|present|engine/deals/attention-alerts.ts|planForRead|planFactsOf
EVID-FOUR-RULES|engine|present|engine/deals/checklist.ts|function evidenceOf\(\{ deal, lease, commissions \}: Facts\)
EVID-PROOF-OVER-SKIP|engine|present|engine/deals/checklist.ts|const complete = evidence && \{ status: "complete" as const, \.\.\.evidence \}
EVID-NO-REQUESTS|engine|present|engine/deals/plan-read.ts|requests: \[\],
EVID-PLAN-FACTS|engine|present|engine/deals/plan-read.ts|export const planFactsOf =
EVID-BATCH-READ|engine|absent|engine/deals/plan-read.ts|step_evidence|stepEvidence|settleSteps
EVID-SUGGESTIONS|engine|present|engine/deals/workflow-suggestion-read.ts|planChecklist
EVID-PROGRESS|engine|present|schema/next.sql|create table deal_todo_progress \(
EVID-JOURNAL|engine|present|schema/next.sql|create table playbook_completion \(
EVID-CHECK-DOOR|engine|present|schema/next.sql|create function complete_deal_todo\(wanted_deal uuid
EVID-COMPLETION-MODES|engine|present|schema/next.sql|completion_mode in \('evidence', 'partner_checked', 'timing_only'\)
EVID-TODO-ROUTE|engine|present|engine/knowledge/workflow-routes.ts|const todoPath = "/deals/:deal/workflow/todos/:todo"
EVID-ONTOLOGY-PATHS|engine|present|engine/ontology/connections.ts|open_next_steps|next_step
FC-PLAN-JSON|engine|present|schema/next.sql|'completion_mode', todo\.completion_mode,
FC-TRACK-COLUMN|engine|present|schema/next.sql|add column track text not null default 'main'
FC-TRACK-IN-PLAN|engine|absent|schema/next.sql|'track', s\.track
FC-PROFILE-IN-PLAN|engine|absent|schema/next.sql|'forecast_kind'
FC-LENGTHS-BY-KIND|engine|present|engine/deals/plan-read.ts|lengths: typicalLengthsOf\(kind\)
FC-KIND-GAP|engine|present|engine/deals/plan.ts|if \(kind === null\) gap = \{ reason: "kind_not_recorded" \}
FC-OFF-CHAIN|engine|present|engine/deals/plan.ts|const OFF_CHAIN = new Set\(\["move_in", "check_in_90_day"\]\)
FC-CURSOR-NULL|engine|present|engine/deals/plan.ts|reason: "missing_todo_length"
FC-STALE-RULE|engine|present|engine/deals/plan.ts|sat > 2 \* typical_days
FC-CHAIN-EXPORT|engine|absent|engine/deals/plan.ts|export function forecastChain
FC-TARGETS|engine|present|engine/deals/plan-read.ts|from deal_plan_date
FC-TARGET-DOOR|engine|present|engine/deals/plan-dates.ts|"/deals/:deal/plan-dates"
FC-LENGTH-SEED|engine|present|schema/seed-typical-lengths.sql|'lease'
MONEY-GROSS-VETO|engine|present|schema/next.sql|sum\(p\.amount\) > coalesce\(min\(m\.gross\), 0\)
MONEY-LADDER-RULE|engine|present|schema/next.sql|constraint = 'commission_split_names_both_users'
MONEY-SPLIT-VIEW|engine|present|schema/next.sql|create view commission_split as
MONEY-INVOICED-VIEW|engine|present|schema/next.sql|create view deal_invoiced as
MONEY-IMPORTED|engine|present|schema/next.sql|create table imported_deal_invoiced \(
MONEY-EARLIEST-VETO|engine|present|schema/next.sql|di\.invoiced_on <> evidence\.email_date
MONEY-OCCURRENCE|engine|absent|schema/next.sql|create table deal_invoice \(
MONEY-RECEIVED-RULE|engine|present|engine/deals/checklist.ts|commissions\.every\(\(c\) => c\.status === "received"\)
MONEY-INSTALLMENT-DOOR|engine|absent|engine/invoice-payment.ts|commission-installments
MONEY-PAID-DOOR|engine|present|engine/invoice-payment.ts|"/invoices/mark-paid"
MONEY-CAPTURE-DOOR|engine|present|engine/invoice-evidence.ts|\.post\("/invoice-emails"
MONEY-HELD-DOOR|engine|present|engine/invoice-application.ts|/deals/:deal/held-invoices/:invoice/apply
MONEY-INVOICE-READ|engine|present|engine/deals/invoice.ts|export function invoiceOf
LIVE-ACTIVITY-DOOR|engine|present|engine/activity/next-record.ts|\.post\("/activities"
LIVE-ATTACH-DOOR|engine|present|engine/attachments.ts|export const attachments = new Hono
LIVE-ATTACH-FILES|engine|present|engine/attachments.ts|attachmentFiles\.put\("/files/:sha256"
LIVE-ATTACH-REPLAY|engine|absent|engine/attachments.ts|replay
LIVE-EMAIL-DOCUMENT|engine|present|schema/next.sql|create table email_document \(
LIVE-MAILBOX|engine|present|schema/next.sql|create table email_mailbox
LIVE-LEASE-VERSION|engine|present|schema/next.sql|create table lease_version \(
LIVE-EXTRACTION|engine|present|schema/next.sql|create table document_extraction
LIVE-PROPOSE-DATES|engine|present|schema/next.sql|create function propose_critical_dates\(wanted uuid\)
LIVE-COMMENCEMENT|engine|absent|schema/next.sql|'lease_commencement', l\.commencement_on
LIVE-AGENDA-DOOR|engine|present|engine/calendar/next-agenda.ts|nextAgenda\.put\("/calendar/agenda"
LIVE-OCCURRENCE|engine|absent|schema/next.sql|create table calendar_occurrence
LIVE-CALL-REPORT|engine|present|engine/deals/call-capture.ts|\.post\("/call-captures/:source/report"
LIVE-NIGHTLY-INVOICES|engine|present|studio/nightly/dispatch.py|def invoices\(engine
LIVE-INTAKE-INVOICES|engine|absent|studio/mail/intake.py|invoice-emails|invoice_email
BACKFILL-OPEN-ONLY|engine|present|scripts/deal-data-hydration.ts|\.where\(countsAsOpenDeal\)
BACKFILL-REPEATABLE|engine|present|scripts/deal-data-hydration.ts|setIsolationLevel\("repeatable read"\)
BACKFILL-PORTFOLIO|engine|absent|scripts/deal-data-hydration.ts|portfolio
```

````bash
set -euo pipefail
root=$(git -C "${1:-.}" rev-parse --show-toplevel)
drawing=${2:-"$root/docs/deal-capture-plan-linking/current-state.md"}
pin=ff2a593d39182ce0bcfa1b6e9cafa4935dc3dff9

if ! rows=$(awk '
	$0 == "```text" { count++; open = 1; next }
	open && $0 == "```" { open = 0; next }
	open { print }
	END { if (count != 1 || open) exit 1 }
' "$drawing"); then
	echo "FAIL probe fence: expected one closed text fence" >&2
	exit 1
fi
expected_ids="STATE-BOARD-PHASE STATE-BOARD-LOST STATE-OPEN-TEST STATE-VIEW STATE-SEED-TEST STATE-BOARD-TIMELINE STATE-DETAIL-PLAN STATE-ATTENTION-PLAN EVID-FOUR-RULES EVID-PROOF-OVER-SKIP EVID-NO-REQUESTS EVID-PLAN-FACTS EVID-BATCH-READ EVID-SUGGESTIONS EVID-PROGRESS EVID-JOURNAL EVID-CHECK-DOOR EVID-COMPLETION-MODES EVID-TODO-ROUTE EVID-ONTOLOGY-PATHS FC-PLAN-JSON FC-TRACK-COLUMN FC-TRACK-IN-PLAN FC-PROFILE-IN-PLAN FC-LENGTHS-BY-KIND FC-KIND-GAP FC-OFF-CHAIN FC-CURSOR-NULL FC-STALE-RULE FC-CHAIN-EXPORT FC-TARGETS FC-TARGET-DOOR FC-LENGTH-SEED MONEY-GROSS-VETO MONEY-LADDER-RULE MONEY-SPLIT-VIEW MONEY-INVOICED-VIEW MONEY-IMPORTED MONEY-EARLIEST-VETO MONEY-OCCURRENCE MONEY-RECEIVED-RULE MONEY-INSTALLMENT-DOOR MONEY-PAID-DOOR MONEY-CAPTURE-DOOR MONEY-HELD-DOOR MONEY-INVOICE-READ LIVE-ACTIVITY-DOOR LIVE-ATTACH-DOOR LIVE-ATTACH-FILES LIVE-ATTACH-REPLAY LIVE-EMAIL-DOCUMENT LIVE-MAILBOX LIVE-LEASE-VERSION LIVE-EXTRACTION LIVE-PROPOSE-DATES LIVE-COMMENCEMENT LIVE-AGENDA-DOOR LIVE-OCCURRENCE LIVE-CALL-REPORT LIVE-NIGHTLY-INVOICES LIVE-INTAKE-INVOICES BACKFILL-OPEN-ONLY BACKFILL-REPEATABLE BACKFILL-PORTFOLIO"
ids=$(printf '%s\n' "$rows" | cut -d '|' -f 1 | paste -sd ' ' -)
if [[ "$ids" != "$expected_ids" ]]; then
	echo "FAIL ordered probe IDs" >&2
	exit 1
fi

count=0
while IFS='|' read -r id repo expected file pattern; do
	[[ "$repo" == engine && "$expected" =~ ^(present|absent)$ && -n "$pattern" ]]
	git -C "$root" cat-file -e "$pin:$file"
	actual=present
	if git -C "$root" grep -q -E -e "$pattern" "$pin" -- "$file"; then
		:
	elif [[ $? -eq 1 ]]; then
		actual=absent
	else
		echo "FAIL $id: git grep failed" >&2
		exit 1
	fi
	if [[ "$actual" != "$expected" ]]; then
		echo "FAIL $id: expected $expected, found $actual" >&2
		exit 1
	fi
	count=$((count + 1))
done <<< "$rows"
printf 'PASS %s: %d/%d source probes\n' "$pin" "$count" "$count"
````

## Negative controls

Each control runs the verifier extracted from the unmodified drawing against a modified copy. Each must exit 1.

1. **Inverted expectation.** Flip `STATE-VIEW` from `absent` to `present`. The verifier fails on `STATE-VIEW`.
2. **Missing fence.** Remove the whole `text` fence. The verifier fails before any probe runs.
3. **Dropped row.** Delete the `BACKFILL-PORTFOLIO` row and keep the fence. The verifier fails the ordered ID check.

`````sh
set -eu
drawing=docs/deal-capture-plan-linking/current-state.md
scratch=$(mktemp -d "$PWD/.scratch.XXXXXX")
awk '$0 == "````bash" { run = 1; next } run && $0 == "````" { exit } run' "$drawing" > "$scratch/probe"
bash "$scratch/probe" . "$drawing"
sed 's/^STATE-VIEW|engine|absent|/STATE-VIEW|engine|present|/' "$drawing" > "$scratch/inverted"
awk '$0 == "```text" { skip = 1; next } skip && $0 == "```" { skip = 0; next } !skip' "$drawing" > "$scratch/missing-fence"
sed '/^BACKFILL-PORTFOLIO|/d' "$drawing" > "$scratch/dropped-row"
for control in inverted missing-fence dropped-row; do
	status=0
	result=$(bash "$scratch/probe" . "$scratch/$control" 2>&1) || status=$?
	printf '%s (exit %s)\n%s\n' "$control" "$status" "$result"
	test "$status" -eq 1
done
`````

The recorded results are in [verification](verification.md#gate-1-results).
