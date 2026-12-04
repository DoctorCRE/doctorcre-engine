# Lanes

- **Drawing.** This folder at the drawing commit recorded in the Gate 1 packet. Brief: [README](README.md). Plan index: [foreman-plan.yaml](foreman-plan.yaml).
- **Human Gate 1 approval.** Blank until the owner approves the drawing commit, the keep-or-drop table and the runner. No builder starts while blank.
- **Base.** `389798629070adb81430f9de7e9f7a2b39c6e5a4`. 64 of 64 source probes pass. 3 of 3 negative controls fail as expected ([results](verification.md#gate-1-results)).
- **Agent cap.** Two builders at once. W1-A runs alone first, then W1-B and W1-C run in parallel.
- **Integration.** One batch branch combining both lanes, then `npm run check` as the repository check.

## Why two lanes

Every schema change in this repository edits `schema/next.sql` as well as its migration file. W1-A and W1-C both change the schema, so they share one lane and run in order. The forecast work is pure TypeScript and gets its own lane. No file appears in both lanes.

## Lanes

| Lane            | Starts from            | Slices in order | Exclusive write files                                                                                                                                         |
| --------------- | ---------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lane-records`  | The base               | W1-A, then W1-C | Every file listed for W1-A and W1-C in [slices](slices.md). This includes the only edits to `schema/next.sql`, `docs/database/**` and `docs/new-database.md`. |
| `lane-forecast` | W1-A's finished commit | W1-B            | `engine/deals/plan.ts`, `engine/deals/plan.test.ts`, `engine/deals/calendar-plans.test.ts`, `docs/screens/deals.md`                                           |

## Serialized shared files

| File                                                                                | Owner          | Order                                                                                       |
| ----------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------- |
| `schema/next.sql`                                                                   | `lane-records` | W1-A, then W1-C                                                                             |
| `engine/deals/step-evidence.ts`, `engine/deals/step-evidence.test.ts`               | `lane-records` | W1-A creates them. W1-C adds the invoice and receipt rules.                                 |
| `engine/deals/next-read.ts`                                                         | `lane-records` | W1-A moves the imported invoice read to the shared state. W1-C points it at `deal_invoice`. |
| `docs/database/.tbls.yml`, `docs/database/tables/README.md`, `docs/new-database.md` | `lane-records` | W1-A, then W1-C                                                                             |

## Cross-lane contract

W1-B depends on the Plan input that W1-A produces. W1-A passes these fields to `planOf` and must keep their names: `cohort`, `parked`, `phase_entered_on`, `phase_entry_basis`, each checklist item's `track` and `completion_mode`, and `lengths` read by `forecast_kind`. W1-B declares them in its own `PlanFacts` type. Integration checks that the declared names match.

## Integration order

1. Start the batch branch at W1-C's head, which contains W1-A.
2. Merge W1-B's head. The lanes share no file, so a textual conflict means a lane wrote outside its list. Stop and report it.
3. Run `npm run check`, the base projection and the Foreman replay on the combined head.
