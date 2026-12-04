# Slices

Wave 1 is one executable batch for [#2133](https://github.com/DoctorCRE/doctorcre-engine/issues/2133). [slices.yaml](slices.yaml) is the machine copy Foreman reads. This page adds the drawn steps, ordering and proofs for people. File lists are exact. Lanes are in [lanes](lanes.md).

Every builder brief carries the filled Gate 1 Proof block from the time-warp slice template. A builder whose checkout does not descend from the approved drawing commit stops with `BLOCKED: Gate 1 unverified` before editing.

## Wave 1. Executable batch

### W1-A. Every deal screen, Doc and the suggestion job read one deal state and one set of step proof

- **Drawn steps.** DC-1 to DC-5, and the read half of DC-6 (track, forecast kind and lengths by forecast kind).
- **Lane.** `lane-records`, first.
- **depends_on.** None.
- **Makes real.** The `deal_state` view, the `deal_step_evidence` read, `track` and `forecast_kind` in the workflow plan, `engine/deals/step-evidence.ts` with `settleSteps`, and every listed consumer on that one result. Deletes `evidenceOf`, the proof-over-skip merge and the per-reader board fragments once unused.
- **Files.** `schema/next.sql`, `schema/add-deal-state-and-step-evidence.sql` (new), `engine/deals/shared.ts`, `engine/deals/next-read.ts`, `engine/deals/next-board.ts`, `engine/deals/next-detail.ts`, `engine/deals/plan-read.ts`, `engine/deals/plan-read.test.ts`, `engine/deals/checklist.ts`, `engine/deals/checklist.test.ts`, `engine/deals/step-evidence.ts` (new), `engine/deals/step-evidence.test.ts` (new), `engine/deals/deal-state.test.ts` (new), `engine/deals/attention-alerts.ts`, `engine/deals/workflow-suggestion-read.ts`, `engine/deals/workflow-suggestions.ts`, `engine/deals/workflow-suggestions.test.ts`, `engine/deals/next-detail-plans.test.ts`, `engine/deals/open-deal-plans.test.ts`, `engine/doc-reads.ts`, `engine/doc-knowledge.ts`, `engine/workflow/playbook-graph.ts`, `engine/ontology/connections.ts`, `docs/database/.tbls.yml`, `docs/database/tables/README.md`, `docs/database/tables/next.deal_state.md` (new), `docs/database/tables/viewpoint-deals.md`, `docs/database/tables/viewpoint-workflows.md`, `docs/new-database.md`.

| Criterion | Observable result                                                                                                                                       | Proof                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| A1        | Board, detail, attention and Ontology paths return the pin's phase, outcome, closed day and invoiced day for open, parked, won, lost and overlay deals. | Database test over a synthetic portfolio comparing the view with the pin's expressions. |
| A2        | A seed-only phase reads `seeded_unknown` with no entry day. A native move reads `recorded_move`.                                                        | Database test.                                                                          |
| A3        | Steps carry `track`. A reason-selected Lease with null kind reads lease lengths.                                                                        | Database test on `workflow_plan_for_deal` and `planFactsOf`.                            |
| A4        | The Wave 1 sources prove their steps with source and day. Note, inactive portal, unknown offer and unconfirmed invitation leave steps open.             | `step-evidence.test.ts` and a database test of `deal_step_evidence`.                    |
| A5        | Skip beats proof. A check stays. Different days give one conflict. Reopen leaves proof visible.                                                         | `step-evidence.test.ts`.                                                                |
| A6        | No read writes progress, journal, plan dates, critical dates or phase rows.                                                                             | Database test comparing `change` rows before and after each read.                       |
| A7        | Suggestions skip settled steps. Plan, board, detail and suggestions agree per step.                                                                     | `workflow-suggestions.test.ts` and `next-detail-plans.test.ts`.                         |
| A8        | Migration is idempotent. `evidence.cedar_settle` returns the drawn states.                                                                              | Migration test and the Foreman replay.                                                  |

### W1-B. Plan forecasts follow the workflow's main path and never go blank

- **Drawn steps.** DC-6 (forecast half), DC-7, DC-8.
- **Lane.** `lane-forecast`. Starts from W1-A's finished commit.
- **depends_on.** W1-A, which supplies `track`, `forecast_kind`, lengths by forecast kind and the DC-1 entry fields in the Plan input.
- **Makes real.** The pure exported `forecastChain` in `engine/deals/plan.ts`, called by `planOf`, and the DC-8 alert inputs in `forecastAttention`.
- **Files.** `engine/deals/plan.ts`, `engine/deals/plan.test.ts`, `engine/deals/calendar-plans.test.ts`, `docs/screens/deals.md`.

| Criterion | Observable result                                                                                                | Proof                                                        |
| --------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| B1        | Reason-selected Lease shows an expected signing day.                                                             | `plan.test.ts`.                                              |
| B2        | An untimed alongside or partner-checked step moves no downstream day.                                            | `plan.test.ts`.                                              |
| B3        | A confirmed target with no length appears and anchors what follows.                                              | `plan.test.ts`.                                              |
| B4        | A main step with no length and no target ends only later estimates and is named in the gap.                      | `plan.test.ts`.                                              |
| B5        | Seed-only entry has unknown age and no alert. Lost, closed and parked deals raise no new alert.                  | `plan.test.ts`.                                              |
| B6        | Move-in and check-in keep their own dates. Recorded, confirmed and estimated bars stay distinct on the Plan tab. | Drive the Plan tab on the offline App with a synthetic deal. |
| B7        | `forecast.reason_selected_lease` and `forecast.seed_only_entry` return the drawn chains.                         | Foreman replay.                                              |

### W1-C. Real invoices and receipts record before commission splits exist

- **Drawn steps.** DC-9, DC-10, DC-11.
- **Lane.** `lane-records`, after W1-A.
- **depends_on.** W1-A, which owns the shared schema file and the evidence rule table that gains the invoice and receipt rules.
- **Makes real.** The installment door on the existing `invoicePayment` router, the `deal_invoice` table and compatibility `deal_invoiced` view, installment-grain matching, and `engine/deals/invoice-occurrence.ts` with `invoiceStatusOf`.
- **Files.** `schema/next.sql`, `schema/add-deal-invoice-occurrence.sql` (new), `engine/deals/invoice-occurrence.ts` (new), `engine/deals/invoice-occurrence.test.ts` (new), `engine/deals/invoice.ts`, `engine/deals/invoice.test.ts`, `engine/deals/step-evidence.ts`, `engine/deals/step-evidence.test.ts`, `engine/deals/next-read.ts`, `engine/invoice-payment.ts`, `engine/invoice-installment.test.ts` (new), `engine/invoices.ts`, `engine/invoice-application.test.ts`, `engine/held-invoices.test.ts`, `shared/invoices.ts`, `docs/database/.tbls.yml`, `docs/database/tables/README.md`, `docs/database/tables/next.deal_invoice.md` (new), `docs/database/tables/next.deal_invoiced.md`, `docs/database/tables/next.commission.md`, `docs/database/tables/next.commission_payment.md`, `docs/database/tables/viewpoint-commissions.md`, `docs/database/tables/viewpoint-invoices.md`, `docs/new-database.md`, `docs/screens/invoices.md`.

| Criterion | Observable result                                                                                                                                            | Proof                                      |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| C1        | No ladder, no gross: an installment saves with an invoice day and is later marked paid. Invoices shows the known amount, the rest unknown and split pending. | `invoice-installment.test.ts`.             |
| C2        | With a gross saved, an over-total installment is refused with `payments_exceed_gross` and nothing saves.                                                     | `invoice-installment.test.ts`.             |
| C3        | Imported markers become imported occurrences. Invoiced day, board column and open-name reservation match the pin.                                            | Database test.                             |
| C4        | Two installments on different days each match their own mail once. A repeat changes nothing.                                                                 | `invoice-application.test.ts`.             |
| C5        | Same-day native installment links the imported occurrence and keeps provenance. Different day keeps both and shows a conflict.                               | Database test and `step-evidence.test.ts`. |
| C6        | Fee receipt is proved only for a complete, fully received schedule.                                                                                          | `invoice-occurrence.test.ts`.              |
| C7        | Migration is idempotent on the W1-A schema. `money.schedule_without_tiers` returns the drawn status.                                                         | Migration test and the Foreman replay.     |

## Wave 2. Roadmap slices (not in this batch)

| Slice | Drawn steps         | Outcome                                                                                                         | Main files at the pin                                                                                                                                  |
| ----- | ------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| W2-A  | DC-12, DC-13, DC-14 | Mail links to the right deal by fixed rules and accepted links file their attachments from that mailbox only.   | `engine/activity/next-record.ts`, `engine/activity/filing-evidence.ts`, `engine/attachments.ts`, `studio/mail/intake.py`, `studio/mail/router.py`      |
| W2-B  | DC-15, DC-16, DC-17 | A signed lease or LOI files once, resolves its property and deal, saves a lease version and proposes its dates. | `engine/attachments.ts`, `schema/next.sql`, `engine/doc-ontology.ts`, `engine/ontology/connections.ts`                                                 |
| W2-C  | DC-18, DC-19, DC-20 | Calendar occurrences, per-deal call proof and invoice mail capture feed the same evidence read.                 | `engine/calendar/next-agenda.ts`, `engine/calendar/meetings.ts`, `engine/deals/call-capture.ts`, `studio/mail/agenda.py`, `studio/nightly/dispatch.py` |

## Wave 3. Roadmap slices (not in this batch)

| Slice | Drawn steps         | Outcome                                                                                        | Main files at the pin                                                       |
| ----- | ------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| W3-A  | DC-21, DC-22, DC-23 | A full-portfolio manifest rehearses on staging and groups exceptions for one partner pass.     | `scripts/deal-data-hydration.ts`, `scripts/deal-data-hydration/evidence.ts` |
| W3-B  | DC-24               | Approved bundles apply one deal at a time with no client effects, and a rerun changes nothing. | `scripts/deal-data-hydration.ts`                                            |

Wave 2 and Wave 3 each need their own Gate 1 approval on a revision of this drawing. Their file lists are recorded again against that later base.
