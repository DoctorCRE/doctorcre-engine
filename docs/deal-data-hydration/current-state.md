# Current behavior at the pinned base

The source pin is `a2e581a36055f8785d79030b76e4b2372a37b8b8` from `origin/main`. The projection below checks committed code. It cannot attest to deployed constraints, production row coverage, mailbox permissions, or file bytes. A private audit shows gaps in ordinary action pairs, workflow progress, and linked records. A gap means a value is absent or unrepresented in its current projection. It does not establish a recoverable source.

## Keep-or-drop reconciliation

| Unit                              | Evidence at the pin                                                                                                                                                                                                             | Recommended disposition                                                                                                                                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Active deal scope                 | `engine/deals/next-board.ts` contains `isOpenBoardDeal`, `countsAsOpenDeal` and the account projection. Local counting has a phase placement requirement. National grouping uses the existing board relationship.               | Keep Next eligibility and account classification. Drop legacy lane, presentation order, and audit samples as eligibility inputs. Ask before extending the write set.                                              |
| Workflow readiness                | `schema/enforce-workflow-proposal-key.sql` can fill keys, settle decisions and add the constraint. `schema/next.sql` uses validated constraint presence for the calendar and omits that enforcement DDL from the base snapshot. | Keep Wave 0 as a deployed prerequisite with exact reconciliation. Drop label-only or phase-only completion inference and any live replay of the installer from this batch.                                        |
| Progress, completions and targets | Progress has a stable deal/to-do key. The completion trigger requires a current partner-checked step. The plan date writer persists clears as null.                                                                             | Keep all current rows and history, including null tombstones and reopen/skip decisions. Use present-day partner confirmation for newly recorded completion. Queue unclear historical claims.                      |
| Ordinary dated action             | The board picks ordinary action text separately from `deal_next_date`. The legacy copy resolves old action/note overlap and writes stable step IDs, but works at a broader import scope.                                        | Keep the ordinary step predicate, existing identity and transition behavior, and existing Home marks. Measure the action's own date. Drop bare-date fallbacks and direct historical-copy execution in production. |
| Property, party and relationships | The legacy copy traverses premises and property survivors, and maps current participant roles and party survivors. Current `party_link` identity is symmetric or directed depending on kind.                                    | Keep exact mapped identities and retained removals or ends. Drop matching by name, address text, or incidental contact.                                                                                           |
| Critical dates and files          | Date transitions require partner status decisions. The initial copy can bypass that trigger. The file copy can update on ID conflict. The schema versions deal files and identifies their bytes.                                | Keep transition and file integrity checks. Reuse the mapping and drop trigger disabling, conflict updates, relationship rewrites and by-name filing for this run.                                                 |
| Leases and options                | The legacy copy distinguishes signed version chains and reports option notes it did not parse. Next has current versions, options and suite relations.                                                                          | Keep signed chain and same-deal/client/property requirements. Drop free-text option inference and extraneous writes to renewal or historical deals.                                                               |
| Commission and invoice lifecycle  | The payment and evidence structures are distinct. The tracker derives statuses from payment dates. A typed invoice date changes the active board predicate via `deal_invoiced`.                                                 | Keep exact payment and evidence identities, existing invoice apply/undo and paid semantics. Refer cohort transitions to the owner. Drop unproven dates, synthetic receipt links and guessed splits.               |
| Space needs                       | Source mapping has exact deal resolution and typed source constraints. Workspace detail has client-fit logic, while explicit `space_need` reads at the pin include Doc and vendor context.                                      | Keep the typed mapping, existing consumers and deleted/changed needs. A new partner workspace presentation requires an owner decision.                                                                            |
| Tours                             | The mounted plan read uses separate plan and stop records with a revision and completion/cancellation. The old schema has tour activity evidence.                                                                               | Keep existing plans, transitions and revision. A past activity can show past evidence. Drop automatic conversion of calendar mentions into bookings.                                                              |

## Mounted entry points

| Entry point                                                                                | Baseline behavior                                                                                                              |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/engine/deals` (Local and National Accounts), `GET /api/engine/deals/:deal`       | Board and detail project Next condition, action and records. Detail combines plan, checklist, dates, link and evidence fields. |
| `GET /api/engine/deals/:deal/workflow-playbook`, `POST /api/engine/deals/:deal/plan-dates` | Read the deal's workflow and save applicable partner target dates through existing versions.                                   |
| `GET /api/engine/deals/:deal/documents/:document/text`                                     | Read the exact eligible filed document's text. A stored row alone does not verify object availability.                         |
| `GET /api/engine/clients/:client/leases`, `GET /api/engine/leases-ending`                  | Read current lease versions through the signed-in binding and existing date selections.                                        |
| `GET /api/engine/invoices`                                                                 | Read invoice tracker; projected amounts, status and dates come from payment rows.                                              |
| `GET /api/engine/deals/:deal/tours` and tour item/save routes                              | Read planned, completed and cancelled tours and their ordered stops. Saves use the existing plan revision.                     |
| `GET /api/engine/home/inbox`, `GET /api/engine/home/today`                                 | Project the signed-in partner's eligible work and dates with the existing visibility, hold and schedule rules.                 |

## Executable source inventory

Each row is `id|repo|expected|path|extended regex`. Extract the Bash block below and run it from the repository root. The verifier reads the working drawing and projects the specified Git object. It never queries a live database.

```text
SCOPE-ACTIVE|engine|present|engine/deals/next-board.ts|export const countsAsOpenDeal = sql
SCOPE-ACCOUNT|engine|present|engine/deals/next-board.ts|account_client_id is not null or coalesce
SCOPE-MAP|engine|present|schema/copy-deals.sql|insert into outside_id \(source, value, deal_id\)
WF-CHECK|engine|present|schema/enforce-workflow-proposal-key.sql|check \(kind <> 'workflow_step' or todo_key is not null\)
WF-BASE|engine|absent|schema/next.sql|add constraint workflow_proposal_requires_key
WF-VALID|engine|present|schema/next.sql|conname = 'workflow_proposal_requires_key' and convalidated
WF-SETTLE|engine|present|schema/enforce-workflow-proposal-key.sql|status in \('accepted', 'dismissed'\)
WF-CURRENT|engine|present|schema/next.sql|create function workflow_plan_for_deal\(
WF-PROGRESS|engine|present|schema/next.sql|create table deal_todo_progress
WF-PARTNER|engine|present|schema/next.sql|Completion requires a current, applicable partner-checked to-do
WF-DATE-CLEAR|engine|present|schema/next.sql|update deal_plan_date set target_on = null
STEP-ORDINARY|engine|present|engine/deals/next-board.ts|status = 'open' and item_title is null and call_activity_id is null
STEP-DATE|engine|present|engine/deals/next-board.ts|select due_on::text from deal_next_date
STEP-SOURCE|engine|present|schema/copy-deal-next-steps.sql|from public.next_action n
STEP-CONFLICT|engine|present|schema/next.sql|create unique index next_step_one_open_per_owner
EVIDENCE-PROPERTY|engine|present|schema/copy-deals.sql|from public.premises p join public.premises_space
EVIDENCE-PARTY|engine|present|schema/copy-deals.sql|current_membership_overlaps_history
EVIDENCE-LINK|engine|present|schema/next.sql|create unique index party_link_knows_once
EVIDENCE-DATE|engine|present|schema/next.sql|critical_date_starts_proposed
EVIDENCE-DATE-COPY|engine|present|schema/copy-critical-dates.sql|disable trigger critical_date_transition
EVIDENCE-FILE-COPY|engine|present|schema/copy-deal-files.sql|on conflict \(id\) do update set deal_id
EVIDENCE-FILE-HASH|engine|present|schema/next.sql|create unique index document_deal_hash
EVIDENCE-LEASE|engine|present|schema/next.sql|create view current_lease
EVIDENCE-OPTION|engine|present|schema/copy-leases.sql|option_terms_unparsed
EVIDENCE-PAYMENT|engine|present|schema/next.sql|constraint commission_payment_received_after_invoice
EVIDENCE-INVOICE|engine|present|schema/next.sql|foreign key \(payment_id, deal_id\) references commission_payment
EVIDENCE-NEED|engine|present|schema/next.sql|constraint space_need_vendor_source_whole
EVIDENCE-DETAIL-NEED|engine|absent|engine/deals/next-detail.ts|space_need
EVIDENCE-TOUR|engine|present|schema/next.sql|create table tour_stop
WRITE-AUDIT|engine|present|schema/next.sql|create function record_change\(
READ-NATIONAL|engine|present|engine/deals/next-board.ts|function readNextBoardWithHeadline
READ-DETAIL|engine|present|engine/deals/next-detail.ts|export async function readNextDealDetail\(
READ-LEASES|engine|present|engine/deals/client-leases.ts|/leases-ending
READ-INVOICES|engine|present|engine/invoices.ts|\.leftJoin\("commission_payment as p"
READ-TOURS|engine|present|engine/deals/tours.ts|const toursPath = "/deals/:deal/tours"
READ-HOME|engine|present|engine/home-inbox.ts|homeInbox.get\("/home/inbox"
```

````bash
set -euo pipefail
root=$(git -C "${1:-.}" rev-parse --show-toplevel)
drawing=${2:-"$root/docs/deal-data-hydration/current-state.md"}
pin=a2e581a36055f8785d79030b76e4b2372a37b8b8

if ! rows=$(awk '
	$0 == "```text" { count++; open = 1; next }
	open && $0 == "```" { open = 0; next }
	open { print }
	END { if (count != 1 || open) exit 1 }
' "$drawing"); then
	echo "FAIL probe fence: expected one closed text fence" >&2
	exit 1
fi
expected_ids="SCOPE-ACTIVE SCOPE-ACCOUNT SCOPE-MAP WF-CHECK WF-BASE WF-VALID WF-SETTLE WF-CURRENT WF-PROGRESS WF-PARTNER WF-DATE-CLEAR STEP-ORDINARY STEP-DATE STEP-SOURCE STEP-CONFLICT EVIDENCE-PROPERTY EVIDENCE-PARTY EVIDENCE-LINK EVIDENCE-DATE EVIDENCE-DATE-COPY EVIDENCE-FILE-COPY EVIDENCE-FILE-HASH EVIDENCE-LEASE EVIDENCE-OPTION EVIDENCE-PAYMENT EVIDENCE-INVOICE EVIDENCE-NEED EVIDENCE-DETAIL-NEED EVIDENCE-TOUR WRITE-AUDIT READ-NATIONAL READ-DETAIL READ-LEASES READ-INVOICES READ-TOURS READ-HOME"
ids=$(printf '%s\n' "$rows" | cut -d '|' -f 1 | paste -sd ' ' -)
if [[ "$ids" != "$expected_ids" ]]; then
	echo "FAIL ordered probe IDs" >&2
	exit 1
fi

count=0
while IFS='|' read -r id repo expected path pattern; do
	[[ "$repo" == engine && "$expected" =~ ^(present|absent)$ && -n "$pattern" ]]
	git -C "$root" cat-file -e "$pin:$path"
	actual=present
	if git -C "$root" grep -q -E -e "$pattern" "$pin" -- "$path"; then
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

Create temporary copies of this file and use the same verifier and pin.

1. Flip `WF-BASE` from absent to present. The exact ID must fail the source check.
2. Remove the complete text fence. The verifier must fail before probing.
3. Drop the `READ-HOME` row and preserve the fence. The verifier must fail the ordered IDs check.

The following reproduces the base result and all three controls. A test script extracted from an unmodified drawing runs against every variant.

`````sh
set -eu
drawing=docs/deal-data-hydration/current-state.md
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
awk '$0 == "````bash" { run = 1; next } run && $0 == "````" { exit } run' "$drawing" > "$scratch/probe"
bash "$scratch/probe" . "$drawing"
sed 's/^WF-BASE|engine|absent|/WF-BASE|engine|present|/' "$drawing" > "$scratch/inverted"
awk '$0 == "```text" { skip = 1; next } skip && $0 == "```" { skip = 0; next } !skip' "$drawing" > "$scratch/missing-fence"
sed '/^READ-HOME|/d' "$drawing" > "$scratch/dropped-row"
for control in inverted missing-fence dropped-row; do
  status=0
  result=$(bash "$scratch/probe" . "$scratch/$control" 2>&1) || status=$?
  printf '%s (exit %s)\n%s\n' "$control" "$status" "$result"
  test "$status" -eq 1
done
`````

[Exact results](README.md#gate-1-proof)
