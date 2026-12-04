# Slices

Wave 3 is one executable batch for [#2147](https://github.com/DoctorCRE/doctorcre-engine/issues/2147). [slices.yaml](slices.yaml) is the machine copy Foreman reads, with the exact criteria. This page adds the drawn steps, ordering and proofs for people. File lists are exact. A builder that needs a file outside its list stops and reports it. Lanes are in [lanes](lanes.md).

Every builder brief carries the filled Gate 1 Proof block from the time-warp slice template. A builder whose checkout does not descend from the approved drawing commit stops with `BLOCKED: Gate 1 unverified` before editing.

## Wave 1. Shipped

| Slice | Drawn steps   | Outcome                                                                                      | Delivered                                                              |
| ----- | ------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| W1-A  | DC-1 to DC-5  | Every deal screen, Doc and the suggestion job read one deal state and one set of step proof. | [#2138](https://github.com/DoctorCRE/doctorcre-engine/pull/2138), live |
| W1-B  | DC-6 to DC-8  | Plan forecasts follow the workflow's main path and never go blank.                           | [#2138](https://github.com/DoctorCRE/doctorcre-engine/pull/2138), live |
| W1-C  | DC-9 to DC-11 | Real invoices and receipts record before commission splits exist.                            | [#2138](https://github.com/DoctorCRE/doctorcre-engine/pull/2138), live |

## Wave 2. Shipped

| Slice | Drawn steps                                     | Outcome                                                                                           | Delivered                                                              |
| ----- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| W2-A  | DC-12, DC-13, Engine half of DC-14              | Mail links to the right deal by fixed rules and files its attachments from its own mailbox.       | [#2145](https://github.com/DoctorCRE/doctorcre-engine/pull/2145), live |
| W2-B  | Engine half of DC-15, DC-16                     | A signed lease is read with page citations and saved by a partner as a lease version.             | [#2145](https://github.com/DoctorCRE/doctorcre-engine/pull/2145), live |
| W2-C  | DC-17, Engine half of DC-18, DC-19              | Lease dates, calendar changes and per-deal calls become records the Plan can trust.               | [#2145](https://github.com/DoctorCRE/doctorcre-engine/pull/2145), live |
| W2-D  | Studio halves of DC-14, DC-15, DC-18, and DC-20 | Studio sends attachments, lease text, calendar changes and invoice mail through the Engine doors. | [#2145](https://github.com/DoctorCRE/doctorcre-engine/pull/2145), live |

## Wave 3. Executable batch

Wave 3 changes no schema, door, Worker route, App screen or Studio file. Every file below is TypeScript, and every test runs in `npm run check:engine` and `.foreman/check.sh`.

### W3-A. The backfill report pins its rules, counts every cohort and groups exceptions without identifiers

- **Drawn steps.** The pure halves of DC-21 to DC-24.
- **Lane.** `lane-portfolio-report`.
- **depends_on.** None.
- **Makes real.** The new pure module with `DealCohort`, `ScopeEntry`, `IssueKind`, `issueOwner`, `Unavailable`, `RulePins`, `PortfolioDecision`, `pinDifferences`, `portfolioSummary`, `exceptionGroups` and `bundleOutcome`, exactly as drawn in [flows](flows.md#wave-3-portfolio-backfill-executable-batch). It imports only `targetIdentity` from the shipped `reconcile.ts` and `isDeepStrictEqual` from `node:util`. Export only what the tests and W3-B import, so `knip` stays clean.
- **Files.** `scripts/deal-data-hydration/portfolio.ts` (new), `engine/deal-data-hydration/portfolio.test.ts` (new).

| Criterion | Observable result                                                                                                                           | Proof                |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| A1        | Equal pins give no difference. A changed link or parse digest and a moved, added or removed workflow are named in the drawn order.          | `portfolio.test.ts`. |
| A2        | The summary counts every cohort with parked apart, every decision by source, evidence and disposition, exceptions by issue, and gaps.       | `portfolio.test.ts`. |
| A3        | The summary's JSON holds no deal ID, source record, row value, locator or name from its input.                                              | `portfolio.test.ts`. |
| A4        | Exceptions group once per deal and issue with owners and alternatives. Partner work kept never appears. Gaps group apart by deal.           | `portfolio.test.ts`. |
| A5        | A bundle writes when unchanged, is already committed after a crash, and is stale after a partner save, a cursor move or a partial recovery. | `portfolio.test.ts`. |
| A6        | The `manifest.*`, `rehearsal.*`, `exceptions.*` and `apply.*` replay events return the drawn results.                                       | Foreman replay.      |

### W3-B. Every open, closed and lost deal rehearses, groups its exceptions and applies one deal at a time

- **Drawn steps.** The database halves of DC-21 to DC-24.
- **Lane.** `lane-portfolio-run`.
- **depends_on.** W3-A, whose types and pure functions this slice imports.
- **Makes real.** The new manifest, whole-portfolio `scopeOf` over `deal_state`, the rule pin read and check in preview and apply, the report with summary and exception groups and the summary-only stdout, `Refusal` with an issue kind at every `unresolved` site, `compareCandidate` taking `scoped`, `Decision` without `cohort` and `owner`, the per-deal pin recheck, `sameScope` and `bundleOutcome` in apply. It deletes the `deals` list, `countsAsOpenDeal` scope, the `local`/`national` cohort, the next-action join, `groups` and `coverage`.
- **Files.** `scripts/deal-data-hydration.ts`, `scripts/deal-data-hydration/reconcile.ts`, `scripts/deal-data-hydration/workflow.ts`, `scripts/deal-data-hydration/evidence.ts`, `scripts/deal-data-hydration/invoices.ts`, `scripts/deal-data-hydration/links.ts`, `scripts/deal-data-hydration/next-steps.ts`, `scripts/deal-data-hydration/plans.ts`, `engine/deal-data-hydration/reconcile.test.ts`, `engine/deal-data-hydration/projection.test.ts`, `engine/deal-data-hydration/workflow.test.ts`, `engine/deal-data-hydration/evidence.test.ts`, `engine/deal-data-hydration/invoices.test.ts`, `engine/deal-data-hydration/links.test.ts`, `engine/deal-data-hydration/next-steps.test.ts`, `engine/deal-data-hydration/plans.test.ts`.

| Criterion | Observable result                                                                                                                                     | Proof                                         |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| B1        | A manifest missing its pins, repeating a source kind, naming an unlisted source or keeping the old `deals` list fails to parse before any read.       | `reconcile.test.ts`.                          |
| B2        | Open, parked, closed won and lost synthetic deals are all in scope with their cohort, parked flag and phase. An unknown deal is outside.              | `reconcile.test.ts` and `projection.test.ts`. |
| B3        | A moved workflow revision or a changed rule digest refuses preview and apply with no write. A revision published mid-apply makes the next deal stale. | `workflow.test.ts` and `reconcile.test.ts`.   |
| B4        | Preview is read-only and repeatable-read, writes the full private report and prints only the summary and digest, with no synthetic identifier.        | `projection.test.ts`.                         |
| B5        | Each module's unresolved decision carries the drawn issue kind and its shipped reason. Partner work kept carries none.                                | The six module tests and `reconcile.test.ts`. |
| B6        | A rerun after a failure between deals resumes. A second apply changes nothing. A fresh preview has no insert.                                         | `reconcile.test.ts` and `projection.test.ts`. |
| B7        | A partner save after the preview makes that deal stale, keeps the partner's value and shows as kept on the next preview.                              | `reconcile.test.ts`.                          |
| B8        | Apply inserts only, audits each row as `old_system` with no user, adds no phase move and leaves every deal's cohort, parking and phase unchanged.     | `projection.test.ts`.                         |

## After merge

The coordinator runs the staging rehearsal sequence in [DC-22](flows.md#dc-22-staging-rehearsal) with the private manifest, takes the partner-owned exception groups to the partners privately, and records only the summary counts and digests in the PR. Production follows the same sequence after its own authorization.
