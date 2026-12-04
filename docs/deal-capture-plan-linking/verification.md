# Verification

## Verify the drawing

1. Run the source inventory and the three negative controls with the `sh` block at the end of [current state](current-state.md#negative-controls) from the repository root. The base run must print `PASS ... 64/64 source probes` and each control must exit 1.
2. Validate the Foreman package against Foreman's own loaders: `LargePlan` reads [foreman-plan.yaml](foreman-plan.yaml) at the drawing commit, `clean_slices` checks every listed path at the base, `resolve_lanes` checks lane assignment, ordering and disjoint ownership, and `read_replay_pins` checks the fixture and the tracked adapter.
3. Render `views/*.mmd` with `@mermaid-js/mermaid-cli` 11.4.2 and Foreman's `mermaid.json` (`layout: "elk"`, `htmlLabels: false`). The check reports label and node overlaps, connectors crossing nodes or labels, and connectors crossing each other. Every view must report zero.

## Gate 1 results

Recorded by the designer on the drawing commit.

```text
PASS ff2a593d39182ce0bcfa1b6e9cafa4935dc3dff9: 64/64 source probes
inverted (exit 1)
FAIL STATE-VIEW: expected present, found absent
missing-fence (exit 1)
FAIL probe fence: expected one closed text fence
dropped-row (exit 1)
FAIL ordered probe IDs
```

```text
overview: 10 nodes, 10 connectors, 5 labels, 0 problems
wave1-plan-and-money: 22 nodes, 23 connectors, 12 labels, 0 problems
wave2-live-capture: 20 nodes, 17 connectors, 11 labels, 0 problems
wave3-portfolio-backfill: 11 nodes, 12 connectors, 7 labels, 0 problems
```

The crossing check was itself tested on a complete three-by-three graph, which cannot be drawn without crossings. It reported 9 crossings and exited 1.

Foreman's loaders from `bookout-labs/tools` main at `7d1391a05` accepted the package read at the drawing commit:

```text
index keys: base brief decisions drawing fixture glossary integration keep_or_drop lanes projection slices starting_state
slices in dependency order: shared read, forecast, money
lane lane-records: 2 slices, 47 files, no prerequisites
lane lane-forecast: 1 slice, 4 files, prerequisite: shared read
lane file overlap: none
integration projection_check: repository check
fixture: DoctorCRE/doctorcre-engine#2133, .claude/skills/verify-engine/replay.py tracked at base, foreman-doctorcre-replay:1, 120 s, 5 events
starting state: UTF-8 JSON object
```

Adding `schema/next.sql` to the forecast slice made `resolve_lanes` refuse the plan with "schema/next.sql is owned by both lane lane-records and lane lane-forecast", so the disjointness check is live. The adapter's own `fixture_events` parser also accepted the fixture, and every `$state` reference resolves in the starting state.

## Synthetic replay checkpoints

The [fixture](replay-fixture.json) runs on the integrated head in the `foreman-doctorcre-replay:1` image with the [starting state](replay-starting-state.json). Every name, day and amount is made up. The Gate 2 trace writer derives the authoritative expected trace from this drawing. The designer's checkpoints below are what that trace must reach.

| Observation                      | Checkpoint                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `evidence.cedar_settle`          | `intro_call` is `open` because an invitation never proves a step. `plan_tour_route` is `partner_skipped` by `dell` although a tour route exists. `loi_submission` is `open` because the offer's status is unknown. `executed_lease` is `proved_on_day` on 2026-10-15 from the current lease. `send_benefit_summary` is `partner_checked` by `joe`. `invoice_recorded` is `conflict` with both invoice occurrences cited. |
| `forecast.reason_selected_lease` | `gap` is null and `expected_signing_on` is 2027-01-27. The partner checks `offer_strategy` and `legal_readiness` and the alongside `send_benefit_summary` do not move the chain. The target 2027-01-08 on `business_terms`, which has no typical length, anchors `contract_draft` and `executed_lease`. `stale` is null.                                                                                                 |
| `forecast.seed_only_entry`       | The current step's age is unknown, `stale` is null and the parked deal raises no alert.                                                                                                                                                                                                                                                                                                                                  |
| `money.schedule_without_tiers`   | `invoiced_on` is 2026-11-02, `schedule` is `unknown`, `received` is `partial` and `allocation` is `pending`.                                                                                                                                                                                                                                                                                                             |
| `snapshot.final`                 | Records the two synthetic deals. No event writes saved state.                                                                                                                                                                                                                                                                                                                                                            |

## Response and contract projection on the integrated head

Run this from the repository root on the combined head after both lanes merge. Each row must match. It complements `npm run check`, which runs the behavior tests named in [slices](slices.md).

```sh
set -eu
head=$(git rev-parse HEAD)
while IFS='|' read -r id expected file pattern; do
	if git grep -q -E -e "$pattern" "$head" -- "$file"; then actual=present; else actual=absent; fi
	test "$actual" = "$expected" || { echo "FAIL $id: expected $expected, found $actual"; exit 1; }
done <<'ROWS'
STATE-VIEW|present|schema/next.sql|create view deal_state
STATE-MIGRATION|present|schema/add-deal-state-and-step-evidence.sql|create (or replace )?view deal_state
EVID-READ|present|schema/next.sql|function deal_step_evidence\(
EVID-TRACK|present|schema/next.sql|'track', s\.track
EVID-PROFILE|present|schema/next.sql|'forecast_kind'
EVID-SETTLE|present|engine/deals/step-evidence.ts|export function settleSteps
EVID-OLD-RULES|absent|engine/deals/checklist.ts|function evidenceOf
EVID-LENGTHS|absent|engine/deals/plan-read.ts|lengths: typicalLengthsOf\(kind\)
FC-CHAIN|present|engine/deals/plan.ts|export function forecastChain
FC-KIND-GAP|absent|engine/deals/plan.ts|kind_not_recorded
MONEY-OCCURRENCE|present|schema/next.sql|create table deal_invoice \(
MONEY-VIEW|present|schema/next.sql|create (or replace )?view deal_invoiced as
MONEY-VETO|absent|schema/next.sql|di\.invoiced_on <> evidence\.email_date
MONEY-GROSS|absent|schema/next.sql|sum\(p\.amount\) > coalesce\(min\(m\.gross\), 0\)
MONEY-DOOR|present|engine/invoice-payment.ts|/deals/:deal/commission-installments
MONEY-STATUS|present|engine/deals/invoice-occurrence.ts|export function invoiceStatusOf
ROWS
echo "PASS integrated projection on $head"
```

Contract assertions the batch tests must make:

- `GET /deals` and `GET /deals/:deal` return the same phase, outcome, closed day and invoiced day as at the pin for the synthetic portfolio, and every Plan step carries one of the six step states.
- `POST /deals/:deal/commission-installments` answers `200 { ok, id, base_version }`, or `404 deal_not_found`, `409 version_conflict` with `current_version`, `422 invalid_amount`, `422 payments_exceed_gross` or `422 invoice_date_in_future`, each with no partial write.
- `POST /invoices/mark-paid`, `POST /jobs/invoice-emails` and `POST /deals/:deal/held-invoices/:invoice/apply` keep their current request and response shapes.
- Plan, board timeline, detail, attention and the suggestion job never change `deal_todo_progress`, `playbook_completion`, `deal_plan_date`, `critical_date` or `deal_phase_change`.

## On the real screen

After merge the coordinator checks a production-copy deal of each kind (Lease, Purchase, unknown kind, lost or parked) on the Plan tab and Invoices. Done steps show their source, open steps name what is missing, and expected signing appears with any gap named. Record the check in the PR.
