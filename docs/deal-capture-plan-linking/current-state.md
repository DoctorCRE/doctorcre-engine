# Current behavior at the pinned base

The source pin is `5090759c1abb229dc03869fe76bc09b3171d476d` on `origin/main`, the merge of Wave 2 ([#2145](https://github.com/DoctorCRE/doctorcre-engine/pull/2145)). Wave 1 ([#2138](https://github.com/DoctorCRE/doctorcre-engine/pull/2138)) and Wave 2 are both live on production. The projection below checks committed code only. It cannot attest to deployed Workers, production rows, Outlook archives, R2 objects or the private extraction. Production counts and identifiers stay in the private plans repository.

## Keep-or-drop reconciliation for Wave 3

Every Wave 3 unit is in the shipped hydration script, `scripts/deal-data-hydration.ts`, its modules in `scripts/deal-data-hydration/` and their tests in `engine/deal-data-hydration/`. All of it is TypeScript on PostgreSQL 18 and runs in `npm run check:engine` and `.foreman/check.sh`.

| Unit                                                                                                                                              | Starting behavior and evidence at the pin                                                                                                                       | Recommended disposition                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1 and Wave 2 reads and doors (`deal_state`, `deal_step_evidence`, link ladder, lease candidate, occurrences, call purposes, invoice senders) | Shipped and live.                                                                                                                                               | **Keep** unchanged. Wave 3 only reads `deal_state` and pins the digests of the link and lease rule modules.                                                |
| Manifest (`manifestSchema`)                                                                                                                       | `{ sourceSnapshot, destination, businessDate, deals, facts }`. A reviewed `deals` list sets the scope. No cutoff, rule versions, per-source digests or gaps.    | **Change.** Drop `deals`. Add `cutoff`, `rules`, `sources` and `unavailable` (DC-21).                                                                      |
| Whole-manifest digest and clean revision (`digest(source)`, `git diff --quiet HEAD`)                                                              | The report pins the manifest bytes and the checked-out commit. Apply refuses a different manifest, build, destination, snapshot or business day.                | **Keep.** The digest now also covers the new pins.                                                                                                         |
| Open-deal scope (`scopeOf` with `countsAsOpenDeal` and the `local`/`national` cohort)                                                             | Only open board deals are in scope. Closed, lost and many parked deals are `out_of_scope`. The cohort means a local or national client.                         | **Drop.** Scope every `deal_state` row with its `cohort`, `parked` and phase (DC-21).                                                                      |
| Next-action coverage (`coverage`, the `next_step` lateral join)                                                                                   | Counts open deals with and without an ordinary next action. Meaningless for closed and lost deals.                                                              | **Drop.** Replaced by the portfolio summary (DC-22).                                                                                                       |
| Preview groups (`groups` keyed `cohort/table/state`)                                                                                              | Counts by the old cohort, table and state.                                                                                                                      | **Drop.** Replaced by `portfolioSummary` with cohort, parked, source, evidence and disposition (DC-22).                                                    |
| Read-only repeatable-read preview (`dryRun`)                                                                                                      | One read-only, repeatable-read transaction. Writes the private report `0600` create-only and prints counts and a digest.                                        | **Keep.** Add the pin check, summary and exception groups inside the same transaction (DC-22).                                                             |
| Decision states (`insert`, `already_present`, `protected`, `unresolved`, `out_of_scope`)                                                          | `compareCandidate` protects any slot a partner saved, removed or decided, and inserts only into a vacant slot with independent evidence.                        | **Keep** every state and reason.                                                                                                                           |
| Refusal owner (`owner: "operator" \| "partner"`)                                                                                                  | `unresolved` is always `operator` and `protected` is always `partner`, whatever the cause.                                                                      | **Change.** Every `unresolved` refusal names an `IssueKind`. `issueOwner` derives the owner (DC-23).                                                       |
| Candidate writers (`workflow`, `evidence`, `invoices`, `links`, `next-steps`, `plans`)                                                            | Each fact kind parses strictly and checks its target under the deal lock.                                                                                       | **Keep** the fact kinds, schemas and checks. Add the issue kind to each `unresolved` return (DC-23).                                                       |
| Insert-only writes (`insertCandidate`)                                                                                                            | Inserts one row from the reviewed values. No update, upsert or delete.                                                                                          | **Keep.** This is why newer partner work can never be overwritten.                                                                                         |
| Per-deal apply (`applyReviewed`, `lockDeal`, `sameEligibility`, `StaleDeal`)                                                                      | One session advisory lock, then one transaction per deal under the deal row lock. Rechecks eligibility, re-prepares, compares and refuses any drift as `stale`. | **Keep** the transaction. Recheck the rule pins per deal. Move the bundle comparison into the pure `bundleOutcome`. Compare the full `ScopeEntry` (DC-24). |
| Crash recovery (`committedAfter`, `already_committed`)                                                                                            | A target inserted by one `old_system` transaction after its reviewed audit cursor is recognized, so a rerun skips committed deals.                              | **Keep.**                                                                                                                                                  |
| Authorization (`rehearsal` or `production`, restore point, quiet window)                                                                          | Apply needs a private authorization pinning the report digest. Production also needs a restore point and a quiet window.                                        | **Keep.**                                                                                                                                                  |
| Job stamp (`engine.job = 'old_system'`, empty user)                                                                                               | Every insert is audited as the old-system job with no partner.                                                                                                  | **Keep.** No partner stamp and no phase or outbound table is ever written.                                                                                 |
| Schema                                                                                                                                            | `deal_state` and every target table exist.                                                                                                                      | **Keep.** Wave 3 adds no table, column, constraint or grant.                                                                                               |

## Mounted routes and entry points at the pin

| Entry point                                                                       | Baseline behavior                                                                                         |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `node scripts/deal-data-hydration.ts preview MANIFEST REPORT`                     | Read-only preview of open deals. Writes the private report and prints counts and its digest.              |
| `node scripts/deal-data-hydration.ts apply MANIFEST REPORT OUTCOME AUTHORIZATION` | Per-deal apply of a reviewed report. Writes the private outcome file and prints outcome counts.           |
| `dryRun`, `applyReviewed`, `prepareHydration` exports                             | Imported only by `engine/deal-data-hydration/*.test.ts`.                                                  |
| `deal_state` view                                                                 | Read by the board, deal pages, Plan, Doc, Ontology and the link ladder. Not read by the hydration script. |
| Worker routes                                                                     | None mounts the hydration script. Wave 3 adds no route.                                                   |
| `scripts/deal-data-hydration/portfolio.ts`                                        | Absent. Added by W3-A.                                                                                    |

## Executable source inventory

Each row is `id|repo|expected|path|extended regex`. Run the Bash block from the repository root. The verifier reads this drawing and the pinned Git objects. It never queries a database.

```text
W2-LINK-LADDER|engine|present|engine/activity/link-ladder.ts|export function linkLadder
W2-LEASE-CANDIDATE|engine|present|engine/deals/lease-candidate.ts|export function leaseCandidateOf
W2-CAL-OCCURRENCE|engine|present|schema/next.sql|create table calendar_occurrence \(
W2-CALL-PURPOSE|engine|present|schema/next.sql|create table call_purpose \(
W2-INV-SENDERS|engine|present|engine/invoice-evidence.ts|/invoice-emails/senders
STATE-VIEW|engine|present|schema/next.sql|create view deal_state as
STATE-COHORTS|engine|present|schema/next.sql|else 'closed_won' end as cohort,
STATE-PARKED|engine|present|schema/next.sql|d\.parking_reason is not null as parked,
STATE-GRANT|engine|present|schema/next.sql|grant select on deal_state to engine, engine_reader;
WORKFLOW-REVISION|engine|present|schema/next.sql|create function current_knowledge_revision\(
BOARD-SELECT|engine|present|engine/deals/next-board.ts|export const selectNextDeals = \(
BOARD-OPEN-TEST|engine|present|engine/deals/next-board.ts|export const countsAsOpenDeal = sql
LOCK-DEAL|engine|present|engine/deals/next-change.ts|export async function lockDeal\(tx: Transaction<DB>, deal_id: string\)
HYD-MANIFEST|engine|present|scripts/deal-data-hydration.ts|const manifestSchema = z\.strictObject\(\{
HYD-MANIFEST-DEALS|engine|present|scripts/deal-data-hydration.ts|deals: z\.array\(uuid\),
HYD-NO-CUTOFF|engine|absent|scripts/deal-data-hydration.ts|cutoff
HYD-NO-RULE-PINS|engine|absent|scripts/deal-data-hydration.ts|pinDifferences|link-ladder|lease-candidate
HYD-NO-SOURCE-LIST|engine|absent|scripts/deal-data-hydration.ts|unavailable|out_of_retention
HYD-OPEN-FILTER|engine|present|scripts/deal-data-hydration.ts|\.where\(countsAsOpenDeal\)
HYD-NEXT-STEP-JOIN|engine|present|scripts/deal-data-hydration.ts|\.selectFrom\("next_step as step"\)
HYD-LOCAL-NATIONAL|engine|present|scripts/deal-data-hydration.ts|cohort: row\.account_client_id \? "national" : "local"
HYD-NO-DEAL-STATE|engine|absent|scripts/deal-data-hydration.ts|deal_state
HYD-SOURCE-DIGEST|engine|present|scripts/deal-data-hydration.ts|sourceDigest: digest\(source\)
HYD-CLEAN-REVISION|engine|present|scripts/deal-data-hydration.ts|execFileSync\("git", \["diff", "--quiet", "HEAD"\]\)
HYD-READ-ONLY|engine|present|scripts/deal-data-hydration.ts|\.setAccessMode\("read only"\)
HYD-REPEATABLE-READ|engine|present|scripts/deal-data-hydration.ts|\.setIsolationLevel\("repeatable read"\)
HYD-GROUPS|engine|present|scripts/deal-data-hydration.ts|\[row\.cohort \?\? "outside", row\.table, row\.state\]\.join\("/"\)
HYD-COVERAGE|engine|present|scripts/deal-data-hydration.ts|const coverage = \(\["local", "national"\]
HYD-NO-SUMMARY|engine|absent|scripts/deal-data-hydration.ts|portfolioSummary|exceptionGroups|bundleOutcome
HYD-COUNTS-ONLY|engine|present|scripts/deal-data-hydration.ts|stdout carries evidence-free counts only
HYD-PRIVATE-FILES|engine|present|scripts/deal-data-hydration.ts|mode: 0o600, flag: "wx"
HYD-RUN-LOCK|engine|present|scripts/deal-data-hydration.ts|pg_advisory_lock\(hashtextextended\('doctorcre deal hydration', 0\)\)
HYD-DEAL-LOCK|engine|present|scripts/deal-data-hydration.ts|await lockDeal\(tx, deal\);
HYD-ELIGIBILITY|engine|present|scripts/deal-data-hydration.ts|function sameEligibility\(
HYD-STALE|engine|present|scripts/deal-data-hydration.ts|class StaleDeal extends Error \{\}
HYD-RECOVERY|engine|present|scripts/deal-data-hydration.ts|status: "already_committed"
HYD-JOB-STAMP|engine|present|scripts/deal-data-hydration.ts|set_config\('engine\.job', 'old_system', true\)
HYD-AUTHORIZATION|engine|present|scripts/deal-data-hydration.ts|environment: z\.enum\(\["rehearsal", "production"\]\)
HYD-OUTCOME-COUNTS|engine|present|scripts/deal-data-hydration.ts|JSON\.stringify\(\{ outcomes: counts \}\)
REC-COHORT|engine|present|scripts/deal-data-hydration/reconcile.ts|export type Cohort = "local" \| "national";
REC-OWNER|engine|present|scripts/deal-data-hydration/reconcile.ts|owner: "operator" \| "partner" \| null;
REC-NO-ISSUE|engine|absent|scripts/deal-data-hydration/reconcile.ts|IssueKind|issue:
REC-REFUSAL|engine|present|scripts/deal-data-hydration/reconcile.ts|type Refusal = \{ state: "protected" \| "unresolved"; reason: string \};
REC-OUT-OF-SCOPE|engine|present|scripts/deal-data-hydration/reconcile.ts|deal is outside the reviewed active cohort
REC-PARTNER-WINS|engine|present|scripts/deal-data-hydration/reconcile.ts|prior decision in this slot
REC-INSERT-ONLY|engine|present|scripts/deal-data-hydration/reconcile.ts|insert into \$\{target\} \(\$\{columns\}\)
REC-NO-UPSERT|engine|absent|scripts/deal-data-hydration/reconcile.ts|on conflict|do update
REC-NO-PHASE-TABLE|engine|absent|scripts/deal-data-hydration/reconcile.ts|deal_phase_change
REC-TARGET-IDENTITY|engine|present|scripts/deal-data-hydration/reconcile.ts|export function targetIdentity
REC-COMMITTED-AFTER|engine|present|scripts/deal-data-hydration/reconcile.ts|export async function committedAfter
REC-CONSTRAINT|engine|present|scripts/deal-data-hydration/reconcile.ts|export function applyConstraint
TEST-APPLY|engine|present|engine/deal-data-hydration/reconcile.test.ts|preview, atomic apply, recovery and an independent deal's constraint refusal
TEST-PROJECTION|engine|present|engine/deal-data-hydration/projection.test.ts|replays with zero inserts
TEST-LOCAL-COHORT|engine|present|engine/deal-data-hydration/evidence.test.ts|compareCandidate\(tx, good, "local"\)
CHECK-RUNS-TESTS|engine|present|scripts/database-check.ts|globSync\("engine/\*\*/\*\.test\.ts"\)
REPLAY-ADAPTER|engine|present|.claude/skills/verify-engine/replay.py|def fixture_events\(root\)
```

````bash
set -euo pipefail
root=$(git -C "${1:-.}" rev-parse --show-toplevel)
drawing=${2:-"$root/docs/deal-capture-plan-linking/current-state.md"}
pin=5090759c1abb229dc03869fe76bc09b3171d476d

if ! rows=$(awk '
	$0 == "```text" { count++; open = 1; next }
	open && $0 == "```" { open = 0; next }
	open { print }
	END { if (count != 1 || open) exit 1 }
' "$drawing"); then
	echo "FAIL probe fence: expected one closed text fence" >&2
	exit 1
fi
expected_ids="W2-LINK-LADDER W2-LEASE-CANDIDATE W2-CAL-OCCURRENCE W2-CALL-PURPOSE W2-INV-SENDERS STATE-VIEW STATE-COHORTS STATE-PARKED STATE-GRANT WORKFLOW-REVISION BOARD-SELECT BOARD-OPEN-TEST LOCK-DEAL HYD-MANIFEST HYD-MANIFEST-DEALS HYD-NO-CUTOFF HYD-NO-RULE-PINS HYD-NO-SOURCE-LIST HYD-OPEN-FILTER HYD-NEXT-STEP-JOIN HYD-LOCAL-NATIONAL HYD-NO-DEAL-STATE HYD-SOURCE-DIGEST HYD-CLEAN-REVISION HYD-READ-ONLY HYD-REPEATABLE-READ HYD-GROUPS HYD-COVERAGE HYD-NO-SUMMARY HYD-COUNTS-ONLY HYD-PRIVATE-FILES HYD-RUN-LOCK HYD-DEAL-LOCK HYD-ELIGIBILITY HYD-STALE HYD-RECOVERY HYD-JOB-STAMP HYD-AUTHORIZATION HYD-OUTCOME-COUNTS REC-COHORT REC-OWNER REC-NO-ISSUE REC-REFUSAL REC-OUT-OF-SCOPE REC-PARTNER-WINS REC-INSERT-ONLY REC-NO-UPSERT REC-NO-PHASE-TABLE REC-TARGET-IDENTITY REC-COMMITTED-AFTER REC-CONSTRAINT TEST-APPLY TEST-PROJECTION TEST-LOCAL-COHORT CHECK-RUNS-TESTS REPLAY-ADAPTER"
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

1. **Inverted expectation.** Flip `HYD-NO-CUTOFF` from `absent` to `present`. The verifier fails on `HYD-NO-CUTOFF`.
2. **Missing fence.** Remove the whole `text` fence. The verifier fails before any probe runs.
3. **Dropped row.** Delete the `REPLAY-ADAPTER` row and keep the fence. The verifier fails the ordered ID check.

`````sh
set -eu
drawing=docs/deal-capture-plan-linking/current-state.md
scratch=$(mktemp -d "$PWD/.scratch.XXXXXX")
awk '$0 == "````bash" { run = 1; next } run && $0 == "````" { exit } run' "$drawing" > "$scratch/probe"
bash "$scratch/probe" . "$drawing"
sed 's/^HYD-NO-CUTOFF|engine|absent|/HYD-NO-CUTOFF|engine|present|/' "$drawing" > "$scratch/inverted"
awk '$0 == "```text" { skip = 1; next } skip && $0 == "```" { skip = 0; next } !skip' "$drawing" > "$scratch/missing-fence"
sed '/^REPLAY-ADAPTER|/d' "$drawing" > "$scratch/dropped-row"
for control in inverted missing-fence dropped-row; do
	status=0
	result=$(bash "$scratch/probe" . "$scratch/$control" 2>&1) || status=$?
	printf '%s (exit %s)\n%s\n' "$control" "$status" "$result"
	test "$status" -eq 1
done
`````

The recorded results are in [verification](verification.md#gate-1-results).
