# Lanes

- **Drawing.** This folder at the drawing commit recorded in the Gate 1 packet. Brief: [README](README.md). Plan index: [foreman-plan.yaml](foreman-plan.yaml).
- **Human Gate 1 approval.** Blank until the owner approves the drawing commit, the keep-or-drop table and the runner. No builder starts while blank.
- **Base.** `5090759c1abb229dc03869fe76bc09b3171d476d`. 56 of 56 source probes pass. 3 of 3 negative controls fail as expected ([results](verification.md#gate-1-results)).
- **Agent cap.** One builder at a time. W3-B starts on its lane when W3-A is finished, because it imports W3-A's types and functions.
- **Integration.** One batch branch combining the two lanes, then `npm run check` as the repository check.

## Why two lanes

The pure report module and the database runner share no file. Keeping the pure module on its own lane lets Foreman build, verify and replay it alone before any database code depends on it. Every edit to the shipped hydration script, its modules and their database tests sits on the second lane, so a change to `reconcile.ts` or the runner never races another builder. The lanes run in order because the runner imports the report module. No file appears in two lanes.

## Lanes

| Lane                    | Starts from | Slices in order | Exclusive write files                                                                                                                                       |
| ----------------------- | ----------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lane-portfolio-report` | The base    | W3-A            | `scripts/deal-data-hydration/portfolio.ts` and `engine/deal-data-hydration/portfolio.test.ts`, both new.                                                    |
| `lane-portfolio-run`    | W3-A's head | W3-B            | `scripts/deal-data-hydration.ts`, the seven shipped modules in `scripts/deal-data-hydration/` and the eight shipped tests in `engine/deal-data-hydration/`. |

## Serialized shared files

None. Each file belongs to one slice.

## Cross-lane contracts

| Producer | Consumer | Contract that must match at integration                                                                                                                                                     |
| -------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W3-A     | W3-B     | The `portfolio.ts` types and the signatures of `pinDifferences`, `portfolioSummary`, `exceptionGroups` and `bundleOutcome` in [flows](flows.md#wave-3-portfolio-backfill-executable-batch). |
| Shipped  | W3-A     | `targetIdentity` in `scripts/deal-data-hydration/reconcile.ts` keeps its signature and output. W3-B must not change it.                                                                     |

## Integration order

1. Start the batch branch at W3-A's head.
2. Merge W3-B's head. The lanes share no file, so a textual conflict means a lane wrote outside its list. Stop and report it.
3. Run `npm run check`, the base projection, the integrated-head projection in [verification](verification.md) and the Foreman replay on the combined head.
