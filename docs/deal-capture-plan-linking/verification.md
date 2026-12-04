# Verification

## Verify the drawing

1. Run the source inventory and the three negative controls with the `sh` block at the end of [current state](current-state.md#negative-controls) from the repository root. The base run must print `PASS ... 56/56 source probes` and each control must exit 1.
2. Validate the Foreman package against Foreman's own loaders: `LargePlan` reads [foreman-plan.yaml](foreman-plan.yaml) at the drawing commit, `clean_slices` checks every listed path at the base, `resolve_lanes` checks lane assignment, ordering and disjoint ownership, and `read_replay_pins` checks the fixture and the tracked adapter. The adapter's own `fixture_events` must parse every event, and every `$state` reference must name a field of the starting state.
3. Render `views/*.mmd` with `@mermaid-js/mermaid-cli` 11.4.2 and Foreman's `render.mjs` and `mermaid.json` (`layout: "elk"`, `htmlLabels: false`). It fails on any label overlapping a node or label and any connector crossing a node or label. A second pass checks connectors against each other. Every view must report zero.
4. Run `npx biome check docs/deal-capture-plan-linking/` from the repository root with the repository's own `node_modules`. It must exit 0.

## Gate 1 results

Recorded by the designer on the drawing commit against `5090759c1abb229dc03869fe76bc09b3171d476d`.

```text
PASS 5090759c1abb229dc03869fe76bc09b3171d476d: 56/56 source probes
inverted (exit 1)
FAIL HYD-NO-CUTOFF: expected present, found absent
missing-fence (exit 1)
FAIL probe fence: expected one closed text fence
dropped-row (exit 1)
FAIL ordered probe IDs
```

```text
SVG overlap check passed for 4 diagrams.
overview: 10 nodes, 10 connectors, 5 labels, 0 connector crossings
wave1-plan-and-money: 22 nodes, 23 connectors, 12 labels, 0 connector crossings
wave2-live-capture: 21 nodes, 22 connectors, 16 labels, 0 connector crossings
wave3-portfolio-backfill: 14 nodes, 16 connectors, 11 labels, 0 connector crossings
```

The connector check was itself tested on a complete three-by-three graph, which cannot be drawn without crossings. It reported 9 crossings. Only `overview` and `wave3-portfolio-backfill` changed in this revision. The other two views were re-rendered for the check and kept as committed.

Foreman's loaders from `bookout-labs/tools` main at `522ed70d3` accepted the package read at drawing commit `828e22197a2519f2566ca0ded1ff939139cf91b1`:

```text
index keys: base brief decisions drawing fixture glossary integration keep_or_drop lanes projection slices starting_state
slices in dependency order: W3-A report, W3-B runner
lane lane-portfolio-report: 1 slice, 2 files, waits for 0 upstream slices
lane lane-portfolio-run: 1 slice, 16 files, waits for 1 upstream slice
lane file overlap: none, 18 distinct files
integration projection_check: repository check
fixture: DoctorCRE/doctorcre-engine#2147, .claude/skills/verify-engine/replay.py tracked at base, foreman-doctorcre-replay:1, 120 s, 9 events, 9 observations
starting state: UTF-8 JSON object, 17 fields
```

Adding `scripts/deal-data-hydration/reconcile.ts` to the report slice made `resolve_lanes` refuse the plan with "scripts/deal-data-hydration/reconcile.ts is owned by both lane lane-portfolio-report and lane lane-portfolio-run.", so the disjointness check is live. The pinned adapter's own `fixture_events` parsed all 9 events, its `resolve` and `route` accepted each one, and all 23 `$state` references name a field of the starting state. `npx biome check docs/deal-capture-plan-linking/` exited 0 with warnings only, as at the base. The only change after that commit is this results section.

## Synthetic replay checkpoints

The [fixture](replay-fixture.json) runs on the integrated head in the `foreman-doctorcre-replay:1` image with the [starting state](replay-starting-state.json). Every deal, name, record, locator, digest, day and amount is made up. The four deals cover every cohort: Example Cedar Dental is open, Example Birch Orthodontics is open and parked, Example Aspen Endodontics is closed won and Example Willow Pediatrics is lost. A fifth deal ID is outside the portfolio. The Gate 2 trace writer derives the authoritative expected trace from this drawing. The designer's checkpoints below are what that trace must reach. A throwaway reference of the drawn functions, not committed, produced exactly these results.

| Observation                 | Checkpoint                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest.pins_match`       | `[]`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `manifest.workflow_moved`   | `[{ pin: "workflow", workflow: <lease workflow>, pinned: 3, current: 4 }]`. The renewal workflow and both rule digests match, so nothing else is named.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `rehearsal.summary`         | `deals` is open 1, open parked 1, closed won 1, lost 1. `decisions`, in order: open `old_system` `deal_plan_date` protected 1, open `old_system` `next_step` insert 1, open parked `document_store` `document` insert 1, closed won `document_store` `document` unresolved 2, closed won `old_system` `commission_payment` unresolved 1, lost `old_system` `critical_date` already present 1, lost `old_system` `lease_version` unresolved 1, outside `old_system` `next_step` out of scope 1. `exceptions`: `ambiguous_match` partner 1 group 2 items, `contradictory_fact` partner 1 group 1 item, `needs_partner_save` partner 1 group 1 item. `unavailable`: open parked `calendar` unsupported 1, closed won `document_store` unreadable 1, lost `mail` out of retention 1. The JSON holds no deal ID, record, row value, locator or name. |
| `exceptions.grouped`        | Three groups in order: Aspen `ambiguous_match` with both signed lease files, each listing both proposed rows as alternatives; Aspen `needs_partner_save` with the installment whose invoice day would change the deal's cohort; Willow `contradictory_fact` with the lease version whose document belongs to another deal. Cedar's partner-cleared target is in no group. `unavailable` groups Aspen's unreadable scan, Birch's unsupported calendar and Willow's aged-out mail by deal, apart from the exceptions.                                                                                                                                                                                                                                                                                                                             |
| `apply.fresh_bundle`        | `{ status: "write", keys: [<Cedar next action target>] }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `apply.resume_after_crash`  | `{ status: "already_committed", keys: [<Cedar next action target>] }`. The row is already present and the audit log shows one `old_system` insert after the reviewed cursor.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `apply.partner_saved_since` | `{ status: "stale", key: <Cedar next action target> }`. A partner decision moved the cursor and made the slot protected, so nothing is written.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `rehearsal.second_run`      | The same as `rehearsal.summary` except that Cedar's next action and Birch's document are already present. No row has disposition `insert`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `snapshot.final`            | Records the four synthetic deals, the four source kinds and the cutoff. No event writes saved state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

## Response and contract projection on the integrated head

Run this from the repository root on the combined head after the two lanes merge. Each row must match. It complements `npm run check`, which runs the behavior tests named in [slices](slices.md).

```sh
set -eu
head=$(git rev-parse HEAD)
while IFS='|' read -r id expected file pattern; do
	if git grep -q -E -e "$pattern" "$head" -- "$file"; then actual=present; else actual=absent; fi
	test "$actual" = "$expected" || { echo "FAIL $id: expected $expected, found $actual"; exit 1; }
done <<'ROWS'
PURE-PINS|present|scripts/deal-data-hydration/portfolio.ts|export function pinDifferences
PURE-SUMMARY|present|scripts/deal-data-hydration/portfolio.ts|export function portfolioSummary
PURE-GROUPS|present|scripts/deal-data-hydration/portfolio.ts|export function exceptionGroups
PURE-BUNDLE|present|scripts/deal-data-hydration/portfolio.ts|export function bundleOutcome
PURE-OWNER|present|scripts/deal-data-hydration/portfolio.ts|needs_partner_save: "partner"
PURE-NO-DATABASE|absent|scripts/deal-data-hydration/portfolio.ts|from "kysely"|from "pg"
RUN-CUTOFF|present|scripts/deal-data-hydration.ts|cutoff:
RUN-SOURCES|present|scripts/deal-data-hydration.ts|unavailable:
RUN-NO-DEALS-LIST|absent|scripts/deal-data-hydration.ts|deals: z\.array\(uuid\)
RUN-DEAL-STATE|present|scripts/deal-data-hydration.ts|deal_state
RUN-NO-OPEN-FILTER|absent|scripts/deal-data-hydration.ts|countsAsOpenDeal
RUN-NO-LOCAL-NATIONAL|absent|scripts/deal-data-hydration.ts|"national" : "local"
RUN-NO-COVERAGE|absent|scripts/deal-data-hydration.ts|const coverage =
RUN-PINS|present|scripts/deal-data-hydration.ts|Pinned rules differ
RUN-SUMMARY-ONLY|present|scripts/deal-data-hydration.ts|portfolioSummary
RUN-BUNDLE|present|scripts/deal-data-hydration.ts|bundleOutcome
RUN-READ-ONLY|present|scripts/deal-data-hydration.ts|\.setAccessMode\("read only"\)
RUN-DEAL-LOCK|present|scripts/deal-data-hydration.ts|await lockDeal\(tx, deal\);
RUN-JOB-STAMP|present|scripts/deal-data-hydration.ts|set_config\('engine\.job', 'old_system', true\)
REC-ISSUE|present|scripts/deal-data-hydration/reconcile.ts|issue: IssueKind
REC-NO-OWNER|absent|scripts/deal-data-hydration/reconcile.ts|owner: "operator" \| "partner" \| null;
REC-NO-COHORT|absent|scripts/deal-data-hydration/reconcile.ts|export type Cohort = "local" \| "national";
REC-INSERT-ONLY|present|scripts/deal-data-hydration/reconcile.ts|insert into \$\{target\} \(\$\{columns\}\)
REC-NO-UPSERT|absent|scripts/deal-data-hydration/reconcile.ts|on conflict|do update
REC-NO-PHASE-TABLE|absent|scripts/deal-data-hydration/reconcile.ts|deal_phase_change
SCHEMA-UNCHANGED|absent|schema/next.sql|portfolio|exception_group|hydration_run
ROWS
test -z "$(git diff --name-only 5090759c1abb229dc03869fe76bc09b3171d476d "$head" -- schema/ engine/worker.ts app/ studio/ .github/)"
echo "PASS integrated projection on $head"
```

Contract assertions the batch tests must make:

- `preview` keeps its argument list and writes the private report create-only with mode `0600`. Its stdout is exactly `{ summary, digest }`. A run that fails prints only the fixed failure line.
- `apply` keeps its argument list, authorization file and outcome statuses `committed`, `already_committed`, `stale` and `constraint_refusal`. Its stdout is exactly `{ outcomes }`, and it exits 1 when any deal is `stale` or `constraint_refusal`.
- A manifest change of any byte changes `sourceDigest`, and apply refuses the reviewed report.
- No Wave 3 run updates or deletes a row, writes `deal_phase_change`, stamps a user, calls a Worker door or sends anything.
- No schema file, Worker route, App file or Studio file changes in the batch.

## On staging and production

After merge the coordinator runs the [DC-22](flows.md#dc-22-staging-rehearsal) sequence on the staging branch with the private manifest: preview, partner review of the partner-owned groups, preview again, apply as `rehearsal`, a final preview with no `insert`, and a second apply with every deal `already_committed`. The PR records only the printed summaries, outcome counts and report digests. The coordinator then checks a won and a lost deal's Plan and history on the staging screen. Production repeats the sequence under its own authorization with a restore point and a quiet window.
