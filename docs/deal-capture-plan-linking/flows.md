# Deal capture and plan linking flows

Every step has a stable ID. Wave 1 (DC-1 to DC-11) is the executable batch. Wave 2 (DC-12 to DC-20) and Wave 3 (DC-21 to DC-24) are drawn so the Wave 1 shapes fit them. They are built only after a later Gate 1 on this drawing. Terms follow [the glossary](glossary.md). Owner decisions that change a step are in [questions](questions.md). Every step drawn here uses that page's recommended default until the owner rules.

Refusals use the existing `Refusal(status, code)` envelope and `SaveRefusal`. A refusal leaves no partial write. Partner saves use the existing `answerNextSave` door with an idempotency key and the exact base version.

## Shared state

| State                                                                     | Owner                                        | Written by                                                       | Read by                                                                               |
| ------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `deal`, `deal_phase_change`, `imported_deal_board`                        | Existing deal records                        | Existing deal saves and imports                                  | DC-1 only. Every other reader goes through DC-1.                                      |
| `deal_state` view (new)                                                   | DC-1                                         | Never written. Derived on read.                                  | Board, deal detail, Plan, attention, workflow suggestions, Doc, Ontology paths, DC-21 |
| `deal_todo_progress`                                                      | Partner checks, skips and approved overrides | `complete_deal_todo`, `reopen_deal_todo`, `write_deal_todo_skip` | DC-4                                                                                  |
| `playbook_completion`                                                     | Attributed check history                     | `complete_deal_todo`                                             | DC-4 for attribution only                                                             |
| `deal_step_evidence(deal)` read (new)                                     | DC-2                                         | Never written. Derived on read.                                  | DC-3                                                                                  |
| `typical_length`, `deal_plan_date`                                        | Existing timing and partner targets          | Existing saves                                                   | DC-6, DC-7                                                                            |
| `commission`, `commission_payment`, `commission_share`, `commission_tier` | Existing money records                       | DC-9 and the existing invoice and payment doors                  | DC-10, DC-11, Invoices, allocation view                                               |
| `deal_invoice` table (new)                                                | DC-10                                        | DC-10 triggers and the import copy                               | `deal_invoiced` view, DC-2, DC-11                                                     |
| `invoice_email`                                                           | Existing capture and application evidence    | Existing capture door and nightly dispatch                       | DC-10, DC-20                                                                          |

A derived read never writes `deal_todo_progress`, `playbook_completion`, `deal_plan_date`, `critical_date` or a phase row. Only an explicit partner save or an approved job save writes them.

## Wave 1. Accurate Plan from available facts

### DC-1. One shared deal state

- **Input.** `deal.id`.
- **Output.** One `deal_state` row per deal: `deal_id uuid`, `phase text null`, `outcome text null check (outcome in ('won','lost'))`, `closed_on date null`, `invoiced_on date null`, `cohort text check (cohort in ('open','closed_won','lost'))`, `parked boolean`, `phase_source text check (phase_source in ('native','imported'))`, `phase_entered_on date null`, `phase_entry_basis text check (phase_entry_basis in ('recorded_move','imported_history','seeded_unknown'))`.
- **Rules.** The phase, outcome, closed day and open test are today's board expressions in `engine/deals/shared.ts` moved into SQL unchanged. `invoiced_on` reads the `deal_invoiced` view. `phase_entry_basis` is `seeded_unknown` exactly when today's `seededWithoutMove` predicate holds, and then `phase_entered_on` is null. An imported history row with its own occurrence day gives `imported_history`. A native move gives `recorded_move`.
- **Saved fields.** None.
- **Errors.** None. A deal without a phase row has `phase` null and cohort `open`, as the board reads it today.
- **Access.** Granted to `engine_reader` and `engine` like the other deal views. No new grant to job roles.

### DC-2. Batched step evidence read

- **Input.** `deal.id` and the selected workflow from `workflow_plan_for_deal`.
- **Output.** `deal_step_evidence(deal uuid)` returns rows `(todo_key text, source_kind text, source_id text, occurred_on date null, detail text)` in deterministic order `(todo_key, occurred_on nulls last, source_kind, source_id)`.
- **Sources in Wave 1.** Existing facts only: the current lease with an executed date (`executed_lease`), its expiration (`expiration_recorded`), each `deal_invoice` occurrence (`invoice_recorded`), installments with receipts (`commission_received`), a noncancelled `tour_plan` with ordered stops (`plan_tour_route`), a completed tour with its linked activity (`tour_notes`), confirmed `introduction` rows in lender or vendor roles (`introduce_lenders`, `vendor_introductions`), and an accepted offer round (`business_terms`). A source with no verified relation to this exact deal is not returned.
- **Track.** `workflow_plan_for_deal` adds `'track', s.track` to each step object. Values are the existing `main`, `alongside`, `conditional` and `after_close`.
- **Forecast profile.** `workflow_plan_for_deal` adds `'forecast_kind'`: `renewal` when the selector is `renewal`, otherwise the workflow's `deal_kind`. Plan reads `typical_length` by `forecast_kind`, not by the nullable `deal.kind`. A renewal step with no `renewal` length reads the `lease` length for the same step (question 2).
- **Saved fields.** None. Stable read.
- **Errors.** None. An empty result means no proof.
- **Access.** `security definer`, scoped to the one deal, granted to the reader roles. It returns source identifiers and days. Source bodies stay behind their own reads (mail scope, document access).

### DC-3. Evidence rule table

- **Input.** One workflow step and the DC-2 rows for its `todo_key`.
- **Output.** `StepEvidence = { kind: "proved", source: SourceRef, corroborating: SourceRef[], occurred_on: string | null } | { kind: "conflict", sources: SourceRef[] } | { kind: "none" }`.
- **Rules.** One typed TypeScript table keyed by `todo_key` in `engine/deals/step-evidence.ts`. A key with no rule returns `none`. Two sources that agree on the fact cite the first in order as `source` and the rest as `corroborating`. Two sources with different `occurred_on` days for the same fact return `conflict`. A generic note, an inactive portal, an offer with status `unknown` and an unconfirmed calendar item never prove a step.
- **Saved fields.** None.

### DC-4. Precedence between partner choices and evidence

- **Input.** The step, its `deal_todo_progress` row and its DC-3 result.
- **Output.** `StepState = "partner_skipped" | "partner_checked" | "proved_on_day" | "proved_day_unknown" | "conflict" | "open"`, plus the source or the attributed partner.
- **Rules.** In order: an explicit skip, then a partner check, then proof, then conflict, then open. A partner check on an `evidence` step that was saved outside `complete_deal_todo` keeps its original stamps and shows as a legacy attestation. No journal row is created for it. Reopening a check clears only the check. Independent proof stays visible.
- **Saved fields.** None. A conflict is shown, never stored, in Wave 1.
- **Errors.** None.

### DC-5. Every consumer reads the same result

- **Input.** DC-1 and DC-4.
- **Output.** `planFactsOf`, `planChecklist`, `planForRead` and `boardTimeline` pass the DC-4 states into the checklist. Deal detail, the board timeline, attention alerts, the workflow suggestion job, Doc's exact-deal read and the Ontology deal paths read DC-1 and DC-4 instead of their own phase or completion expressions.
- **Rules.** The board columns and open counts stay identical to the pin. The suggestion job never proposes a step whose state is `proved_on_day`, `proved_day_unknown`, `partner_checked` or `partner_skipped`. The old `evidenceOf` and the automatic proof that overrode a skip are deleted.
- **Errors.** Existing read errors only.

### DC-6. Forecast profile and phase entry

- **Input.** DC-1 `phase_entered_on`, `phase_entry_basis`, `cohort`, `parked`, and DC-2 `forecast_kind` and lengths.
- **Output.** The forecast uses lengths for `forecast_kind`. A Lease workflow selected by a legacy reason forecasts. The persisted `deal.kind` and whether it was classified remain visible separately on the Plan.
- **Rules.** `seeded_unknown` gives a current step age of unknown, never a count from the import day. A `cohort` other than `open`, or `parked`, produces no new late-work alert.

### DC-7. Dependency-aware forecast

- **Input.** Steps in approved order with `track`, state, `typical_days`, confirmed `target_on` and `finished_on`.
- **Output.** `ForecastChain = { rows: ForecastRow[], expected_signing_on: string | null, gap: ForecastGap | null, stale: { phase: string, days: number } | null }`.
- **Rules.** Only `main` steps that are not partner-checked carry the chain. `alongside` steps and partner-checked steps get their own dates from the cursor where they start and never move it. A confirmed target anchors the chain even when the step has no typical length. A main step with neither a length nor a target ends only the estimates after it, and `gap` names that step. Move-in and the 90-day check-in keep their own dates. Recorded, confirmed and estimated dates keep today's display distinction.
- **Errors.** None. A gap is a value, not a failure.

### DC-8. Late-work alerts

- **Input.** DC-6 and DC-7.
- **Output.** `stale` and attention alerts.
- **Rules.** Alert only for an `open`, unparked deal whose current actionable main step has a trustworthy entry day or a confirmed target, and whose elapsed days exceed twice the typical length or pass the target. Lost, closed and parked deals produce no new alerts.

### DC-9. Record money before commission splits exist

- **Input.** A partner save `POST /deals/:deal/commission-installments` with `{ idempotency_key: uuid, base_version: number | null, amount: decimal string, invoiced_on: date | null }`.
- **Output.** `{ ok: true, id: uuid, base_version: number }`.
- **Rules.** Creates the deal's `commission` header with null `gross` when it is missing, then one `commission_payment`. `commission_adds_up` checks the payment sum only when `gross` is known. The ladder check keeps its current rule, which applies only once a gross is saved. With no ladder the allocation view returns no split rows, which the Invoices read shows as "split pending".
- **Saved fields.** `commission (deal_id, gross null)`, `commission_payment (id, deal_id, amount, invoiced_on)`.
- **Errors.** `404 deal_not_found`, `409 version_conflict` with `current_version`, `422 invalid_amount`, `422 payments_exceed_gross` (constraint `commission_payments_within_gross`), `422 invoice_date_in_future`.
- **Access.** Direct partner only. Jobs cannot call it.

### DC-10. One canonical invoice occurrence

- **Input.** Imported date-only invoice markers, installment invoice dates and applied invoice mail.
- **Output.** Table `deal_invoice (id uuid primary key, deal_id uuid not null references deal, invoiced_on date not null, source_kind text not null check (source_kind in ('imported','installment')), source_ref text not null check (source_ref ~ '\S'), payment_id uuid null, recorded_at timestamptz not null default now(), unique (source_kind, source_ref), unique (payment_id), foreign key (payment_id, deal_id) references commission_payment (id, deal_id))`. View `deal_invoiced` becomes `select deal_id, min(invoiced_on) from deal_invoice group by deal_id`.
- **Rules.** The migration copies every `imported_deal_invoiced` row as `imported` with `source_ref = 'imported:' || deal_id`. Inserting an imported marker does the same through a trigger. Setting a payment's `invoiced_on` writes an `installment` occurrence keyed by the payment ID. When an unlinked `imported` occurrence on the same deal has the same day, it takes the payment's ID instead, so one fact keeps its import provenance. A different day keeps both occurrences, and DC-3 reports the conflict. `invoice_email_target` drops the whole-deal earliest-date veto and matches at installment grain: exactly one installment on the deal whose `invoiced_on` is null or equal to the mail's date.
- **Saved fields.** `deal_invoice` rows above.
- **Errors.** Constraint `deal_invoice_payment_day` (deferred): a linked occurrence must carry its payment's `invoiced_on`.

### DC-11. Receipt and schedule completeness

- **Input.** `commission.gross`, installments and their receipts, and DC-10 occurrences.
- **Output.** `InvoiceStatus = { invoiced_on: string | null, schedule: "unknown" | "partial" | "complete", received: "none" | "partial" | "all", allocation: "pending" | "ready" }` from the pure `invoiceStatusOf` in `engine/deals/invoice-occurrence.ts`.
- **Rules.** `schedule` is `complete` only when `gross` is known and the installment amounts equal it. `received` is `all` only when the schedule is complete and every installment has `received_on`. `commission_received` is proved only by `received = "all"`. `allocation` is `ready` only when the gross is known and a ladder exists for the owner.

## Wave 2. Deterministic live capture (drawn, later batch)

### DC-12. Scoped capture identity

Every live source sends `(mailbox or source, source key, content hash or revision, occurred_at, observed_at)`. The Engine upserts the existing capture row by that identity. A repeat changes nothing. The source key is never shared across mailboxes.

### DC-13. Deterministic deal link ladder

1. An explicit binding: portal destination, partner save, call claim, known sent-draft origin or migrated outside ID.
2. An existing same-mailbox conversation already filed to exactly one deal, when the external participants are a subset and the day is inside the window.
3. A unique compound match of known external deal parties with a corroborating property, suite, document or source ID, compared against every allowed deal including closed ones.
4. Otherwise the item waits for partner review. A manual unlink or dismiss is remembered and blocks steps 2 and 3 for that item.

No model decides a deal link. Errors: `409 link_conflict` when the item already has a different reviewed link.

### DC-14. Accepted-link attachment replay

An accepted link, a reviewed equivalent or a later scan files each eligible attachment once. Bytes are checked (type, size, SHA-256) and written to R2 before the database transaction. The transaction records `document` and `email_document` after the object is verified. A replay after upload reuses the object. A replay after commit reuses the filing. A second mailbox replaying the same message gains no access to the first mailbox's filing.

### DC-15. Executed lease and LOI candidate

Deterministic PDF and text parsing first. One bounded extraction attempt only when parsing is insufficient, cached by source digest and parser version. Every value carries its page and range. Missing and contradictory values stay explicit. A model's confidence never writes.

### DC-16. Property and deal resolution and the versioned lease save

Resolve the deal, client and property by canonical ID, mapped outside ID or a uniquely verified address and suite. Under the deal lock, check the expected predecessor and save `lease`, `lease_version`, `lease_suite` and `lease_option` in one transaction, with the exact same-deal document. A draft or unsigned source stays a document with proposals. Errors: `409 version_conflict`, `422 property_unresolved`, `422 document_not_executed`.

### DC-17. Proposed lease dates

The same transaction calls `propose_critical_dates()`, extended to propose `lease_commencement` when explicit. `lease_end`, `rent_start` and each `option_notice` stay deduplicated by lease version and option number. Amendments propose successors. Confirmed dates keep their history and enter partner review. Doc and Ontology read the lease and its source through DC-1 and DC-2.

### DC-18. Calendar occurrence relations

A stable mailbox and occurrence key with its revision outlives the rolling agenda. Scheduled, moved and cancelled occurrences are stored as such. Attendance needs the existing partner confirmation. A moved occurrence updates its schedule and never duplicates attendance.

### DC-19. Per-deal call evidence

A call proves a step only for a deal where its reviewed report names that deal's purpose, the participants and consent. A call filed to many deals counts only where its purpose matches.

### DC-20. Invoice mail capture

The Studio intake posts trusted-sender invoice mail to the existing `/invoice-emails` capture door once per evidence reference. The existing nightly dispatch matches it at installment grain (DC-10). Ambiguous assignments wait for partner review.

## Wave 3. Portfolio backfill (drawn, later batch)

### DC-21. Portfolio manifest

`scripts/deal-data-hydration.ts` enumerates every `deal_state` row across `open`, `closed_won` and `lost`, including parked. It pins the workflow revision, link and parse versions, the source cutoff and every source digest. The manifest with real identifiers stays private.

### DC-22. Staging rehearsal

A repeatable-read, read-only transaction on the staging copy reports aggregates per cohort, source type, evidence type and disposition. No real identifier enters the public repository or CI.

### DC-23. Exception groups

Ambiguous matches and contradictory facts group by deal and issue with source locators and alternatives. Unreadable, out-of-retention and unsupported sources are separate from missing work. The partner resolves each group once through existing doors.

### DC-24. Bounded apply

One deal bundle per transaction under the deal lock, after rechecking digest, destination, source version and deal revision. No messages, phase moves or client effects. A crash resumes at the last committed bundle. A second run makes zero changes. Newer partner saves win.

## Replay contract for Wave 1

The integrated head exports three pure functions that the [replay fixture](replay-fixture.json) calls with `(input, state)`. Each returns a plain object, which the rig records as JSON.

| Export            | Module                               | Input                                                                                                                                                                                             | Output                                                                        |
| ----------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `settleSteps`     | `engine/deals/step-evidence.ts`      | `{ today, steps: { todo_key, phase, track, completion_mode }[], evidence: { todo_key, source_kind, source_id, occurred_on, detail }[], progress: { todo_key, completed_on, skip_reason, by }[] }` | `{ todo_key, state, source?, corroborating?, sources?, by? }[]` in step order |
| `forecastChain`   | `engine/deals/plan.ts`               | `{ today, cohort, parked, phase, phase_entered_on, phase_entry_basis, steps: { todo_key, phase, track, completion_mode, state, finished_on, typical_days, target_on }[] }`                        | `ForecastChain` (DC-7)                                                        |
| `invoiceStatusOf` | `engine/deals/invoice-occurrence.ts` | `{ gross, ladder, occurrences: { invoiced_on, source_kind, payment_id }[], installments: { id, amount, invoiced_on, received_on }[] }`                                                            | `InvoiceStatus` (DC-11)                                                       |

Installment-grain matching (DC-10) stays in SQL only. Its proof is a database test, not a replay event.

## Forbidden in every wave

Wave 1: no inferred financial facts, fake phase events, automatically completed partner checks or new process gates. Wave 2: no cross-mailbox sharing, final lease terms from a draft, model-decided deal links or outbound publication. Wave 3: no per-deal agent reconstruction, synthetic progress for missing proof or bulk overwrite of newer partner work. No wave adds a saved field, flag, guard, retry or halt that this drawing does not name.
