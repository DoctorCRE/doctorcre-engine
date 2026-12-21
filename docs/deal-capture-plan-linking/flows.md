# Deal capture and plan linking flows

Every step has a stable ID. Wave 1 (DC-1 to DC-11) shipped in [#2138](https://github.com/DoctorCRE/doctorcre-engine/pull/2138) and is live. Wave 2 (DC-12 to DC-20) is the executable batch for [#2140](https://github.com/DoctorCRE/doctorcre-engine/issues/2140). Wave 3 (DC-21 to DC-24) is drawn so the Wave 1 and Wave 2 shapes fit it and is built after its own Gate 1. Terms follow [the glossary](glossary.md). Owner rulings are in [decisions](decisions.md).

Refusals use the existing `Refusal(status, code)` envelope and `SaveRefusal`. A refusal leaves no partial write. Saves use the existing `answerNextSave` door with an idempotency key. Every new refusal code gets its hint in `HINTS` in `engine/answer.ts`, which types the code.

## Shared state

| State                                                                 | Owner                                        | Written by                                                       | Read by                                                                                |
| --------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `deal`, `deal_phase_change`, `imported_deal_board`                    | Existing deal records                        | Existing deal saves and imports                                  | DC-1 only. Every other reader goes through DC-1.                                       |
| `deal_state` view                                                     | DC-1 (shipped)                               | Never written. Derived on read.                                  | Board, deal detail, Plan, attention, workflow suggestions, Doc, Ontology, DC-13, DC-21 |
| `deal_todo_progress`, `playbook_completion`                           | Partner checks, skips and approved overrides | `complete_deal_todo`, `reopen_deal_todo`, `write_deal_todo_skip` | DC-4                                                                                   |
| `deal_step_evidence(deal)` read                                       | DC-2 (shipped), widened by DC-19             | Never written. Derived on read.                                  | DC-3, Doc, Ontology                                                                    |
| `typical_length`, `deal_plan_date`                                    | Existing timing and partner targets          | Existing saves                                                   | DC-6, DC-7                                                                             |
| `commission`, `commission_payment`, `deal_invoice`                    | DC-9 and DC-10 (shipped)                     | Existing doors and triggers                                      | DC-11, DC-20, Invoices                                                                 |
| `email`, `email_mailbox`, `email_recipient`                           | Existing mail capture                        | `POST /jobs/activities`                                          | DC-12, DC-13, DC-14                                                                    |
| `activity_about` deal links                                           | DC-13                                        | DC-13 on capture, partner link saves and accepted proposals      | DC-14, DC-2, Plan, Doc                                                                 |
| `change` rows for `activity_about` deletes, dismissed `proposal` rows | Existing partner decisions                   | Partner unlink and dismiss                                       | DC-13 as remembered decisions                                                          |
| `document`, `email_document`                                          | DC-14                                        | `POST /jobs/attachments`                                         | DC-15, Deal files, reply attachments                                                   |
| `document_extraction`                                                 | DC-15                                        | `POST /jobs/deals/:deal/documents/:document/extractions`         | DC-15 candidate read, DC-16                                                            |
| `lease`, `lease_version`, `lease_suite`, `lease_option`               | DC-16                                        | `POST /deals/:deal/leases`                                       | DC-2, DC-17, Doc, client leases                                                        |
| `critical_date`                                                       | Existing partner review                      | DC-17 proposals, then partner confirm or drop                    | Plan, attention, Doc, client portal                                                    |
| `calendar_agenda`                                                     | Existing rolling snapshot                    | `PUT /jobs/calendar/agenda`                                      | Home calendar, calendar review                                                         |
| `calendar_occurrence` table (new)                                     | DC-18                                        | `PUT /jobs/calendar/agenda`                                      | DC-18 attendance relation, Wave 3                                                      |
| `call_capture_session`, `call_capture_deal`, `call_capture_recipient` | Existing call capture                        | `/jobs/call-captures/:source` doors                              | DC-19                                                                                  |
| `call_purpose` table (new)                                            | DC-19                                        | `POST /jobs/call-captures/:source/report`                        | DC-2                                                                                   |
| `invoice_email`, `invoice_mailbox`                                    | Existing invoice capture                     | `POST /jobs/invoice-emails`, nightly dispatch                    | DC-20, held invoice review                                                             |

A derived read never writes `deal_todo_progress`, `playbook_completion`, `deal_plan_date`, `critical_date` status, `activity_about` or a phase row. Only an explicit partner save or an approved job save writes them.

## Wave 1. Accurate Plan from available facts (shipped in #2138)

### DC-1. One shared deal state

- **Input.** `deal.id`.
- **Output.** One `deal_state` row per deal: `deal_id uuid`, `phase text null`, `outcome text null check (outcome in ('won','lost'))`, `closed_on date null`, `invoiced_on date null`, `cohort text check (cohort in ('open','closed_won','lost'))`, `parked boolean`, `phase_source text check (phase_source in ('native','imported'))`, `phase_entered_on date null`, `phase_entry_basis text check (phase_entry_basis in ('recorded_move','imported_history','seeded_unknown'))`.
- **Rules.** A current imported board overlay supplies its recorded phase, outcome and close day. A repeated `closed` event keeps the imported close day while the deal stays closed, even if the recorded phase came later. A deal imported as `invoiced` keeps its recorded close day through installment application and undo while its phase history stays within `closed` and `invoiced` after import. Otherwise, a deal in `closed` or `invoiced` uses the Central day of its latest entry into `closed`. Later records that repeat `closed`, including invoice application and undo on an already closed deal, keep that day. A `dead` deal uses the Central day of its latest phase record. `invoiced_on` reads the `deal_invoiced` view. When `phase_entry_basis` is `seeded_unknown`, `phase_entered_on` is null. An imported history row with its own occurrence day gives `imported_history`. A native move gives `recorded_move`.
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
- **Rules.** One typed TypeScript table keyed by `todo_key` in `engine/deals/step-evidence.ts`. A key with no rule returns `none`. The step's rule picks one source to cite and treats the rest as corroboration. Two sources that give different days for a single occurrence return `conflict`. A generic note, an inactive portal and an unconfirmed calendar item never prove a step.
- **Additional proof.** Existing deal records can settle `market_survey`, `loi_submission`, `loi_grid`, `contract_draft`, and `attorney_comments`. A recorded commencement date leaves `commencement_letter` open for partner confirmation so DC-7 can still flag the forecast.
- **Migration.** [expand-deal-step-evidence.sql](../../schema/expand-deal-step-evidence.sql) has SHA-256 `822166e1ba4548dbf954b58541907e01dae503329e80c0741821c29a2adf0d21`.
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

## Wave 2. Deterministic live capture (executable batch)

Studio runs on each partner's Mac under the `mail_capture` job with `for_user` set to that partner. That partner is the acting mailbox below. Every Wave 2 job door refuses a missing `for_user` with the existing `422 actor_not_provisioned`.

### DC-12. Scoped capture identity

- **Input.** Each live item carries its mailbox (the acting partner), a source key, a content digest or revision, `occurred_at` and the capture time.

| Source              | Identity                                                       | Digest or revision                     | Repeat delivery                                                          |
| ------------------- | -------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------ |
| Mail message        | `(email_mailbox.user_id, email.message_id)`                    | The message is immutable once captured | Changes nothing. A second mailbox adds only its own `email_mailbox` row. |
| Mail attachment     | `(mailbox, message_id, attachment_key)` in Studio state        | SHA-256 of the bytes                   | Files once per `(deal_id, sha256)` through `document_deal_hash`          |
| Calendar occurrence | `calendar_occurrence (user_id, key)`                           | `revision`, raised by DC-18            | Unchanged times and status change only `observed_at`                     |
| Invoice mail        | `invoice_email.evidence_ref = 'mail:' \|\| sha256(message_id)` | The message is immutable               | Changes nothing. Both partners' copies share one reference.              |
| Call report         | `call_capture_session.source_session_id`                       | `report_hash`                          | Existing `409 key_reuse` for a changed report                            |

- **Rules.** Every Wave 2 door that names a message resolves it through `email_mailbox` for the acting mailbox. A message the acting mailbox does not hold refuses with the existing `409 email_not_stored`, even when another mailbox holds it. No source key is looked up across mailboxes.
- **Saved fields.** None new. The identities use existing keys and the two new tables below.
- **Access.** Job `mail_capture` only, scoped to `for_user`.

### DC-13. Deterministic deal link ladder

The Engine resolves outside addresses against people and companies on the deal, including current company contacts. The client rule uses direct client and client-contact addresses and current contacts at the client company. See [filing evidence](../../engine/activity/filing-evidence.ts) and the [link ladder](../../engine/activity/link-ladder.ts).

1. An explicit deal link takes precedence unless it conflicts with a partner-reviewed link. A reviewed link otherwise stands. A remembered partner unlink or dismissal stops inference for the message.
2. A single deal in the same mailbox conversation over the preceding 180 days links with `conversation`. Earlier messages filed only to the client can supply that history when the client has one deal and the history has no conflicting link or recorded unlink. A newly added outside address sends the message to review with `participants_expanded` if it belongs to another deal's client or client contact. Two or more prior deals return `several_deals`.
3. With no eligible conversation history, a participant address plus a matching property, attachment hash, or source ID can link with `compound`. Multiple matches return `several_deals` across all deal states.
4. With no compound match, exactly one open deal matching an outside client address links with `client`. Multiple open matches return `several_deals`. Zero matches return `no_match`.

Mail capture retains an otherwise unfiled message when its sender shares an app user's work domain or its subject or body clearly names an active, unparked deal, its client, or a linked street address. Obvious automated and bulk senders cannot qualify through this rule. The stored mailbox copy appears in the router queue and can queue a summary and eligible filing work. Mail with no qualifying reason still returns `422 about_nothing`. [Capture and queueing](../../engine/activity/next-record.ts)

The router's inferred deal filings remain proposals. A job adding a deal link to an existing message needs the acting mailbox's copy. A link that conflicts with a partner-reviewed deal returns `409 link_conflict`.

### DC-14. Accepted-link attachment replay

- **Input.** Studio uploads verified bytes with the existing `PUT /jobs/files/:sha256`, then posts `POST /jobs/attachments` with `{ idempotency_key, sha256, name, kind, message_id, attachment_key, bytes }` and no `deal_id`. Callers that name a `deal_id` keep today's behavior.
- **Decision.** The pure `attachmentDispositions(input)` in `engine/attachment-filing.ts`:

```ts
type AttachmentInput = {
	mailbox: string;
	mailboxes: string[];
	linked_deal_ids: string[];
	filed: { deal_id: string; sha256: string; document_id: string }[];
	attachments: {
		attachment_key: string;
		sha256: string;
		bytes: number;
		content_type: string;
		object: { sha256: string; bytes: number; content_type: string } | null;
	}[];
};
type Disposition =
	| { attachment_key: string; disposition: "file"; deal_id: string }
	| {
			attachment_key: string;
			disposition: "reuse_document";
			deal_id: string;
			document_id: string;
	  }
	| {
			attachment_key: string;
			disposition:
				| "not_in_mailbox"
				| "waiting_for_link"
				| "object_missing"
				| "object_mismatch";
	  };
```

- **Rules.** Checked in this order for each attachment, results in input order. The acting mailbox missing from the message's `mailboxes` gives `not_in_mailbox`. Distinct accepted deal links other than exactly one give `waiting_for_link`. No stored object gives `object_missing`. An object whose SHA-256, size or type differs gives `object_mismatch`. A document with the same SHA-256 already on that deal gives `reuse_document`. Otherwise `file`.
- **Effects.** The object is verified in R2 before the transaction. The transaction then inserts `document` for `file` and `email_document` for `file` and `reuse_document`. A `file` whose kind is not `other` and whose name matches one current version of that kind apart from version marks, copy numbers and status words becomes that version's replacement. Studio keeps a waiting attachment in its own state within the existing retention window and posts it again on each scan, so an accepted link files it on the next scan. The Studio folder-name rule `linked_deal` is deleted.
- **Saved fields.** `document (deal_id, kind, name, sha256, bytes, content_type, r2_bucket 'deal_documents', r2_key 'sha256/<sha256>')`, `email_document (email_activity_id, document_id)`.
- **Responses.** `201 { status: "filed", document_id, existing }`. `202 { status: "waiting_for_link" }`.
- **Errors.** `409 email_not_stored` for `not_in_mailbox`, `409 file_not_uploaded` for `object_missing`, `422 object_mismatch` for `object_mismatch`.
- **Access.** Job `mail_capture`, acting mailbox only. A second mailbox replaying the same message files nothing unless it holds that message, and reuses the same document when it does.

### DC-15. Executed lease and LOI candidate

- **Input.** Studio reads the page text of every filed PDF on the Mac, whatever its name or heading, and posts it to `POST /jobs/deals/:deal/documents/:document/extractions` with `{ idempotency_key, method: "pdf_text", extractor_version, model: null, text_format_version, sha256, coverage, pages: string[] }`. Pages keep their positions; a page that fails to read is an empty string. When the response says `structured_allowed: true` and `existing: false` and supplies a valid extraction ID, Studio sends the page text to its configured Claude CLI for one structured extraction attempt. Studio posts `{ idempotency_key, method: "structured_extraction", extractor_version, model, text_format_version, source_id, sha256, readings: LeaseReading[] }`, with `source_id` the PDF attempt's `extraction_id`. A valid empty `readings` records abstention. A missing provider, a malformed reply or an interrupted delivery leaves the PDF text as the only extraction.
- **Coverage.** `complete` has at least one page and text on every page. `partial` has text and blank or failed pages. `no_text` is readable and all blank. `unavailable` has no pages: the file failed to open, was encrypted or unsupported, failed without surviving text, or exceeded 1,000 pages or 500,000 code points. An older Studio omits `sha256` and `coverage`; the Engine then reads all blank as `no_text`, mixed blanks as `partial` and otherwise `unknown`. Only `complete` and `unknown` can establish execution.
- **Pure exports in `engine/deals/lease-candidate.ts`.** `leaseReadingsOf(pages)` parses the page text deterministically. `groundLeaseReadings(pages, readings)` checks each reading against its page once. `foldLeaseEvidence(document, evidence, executable)` combines stored evidence without pages. `leaseCandidateOf({ document_id, sha256, pages, readings })` does both for fixtures. `leaseTargetOf(...)` is DC-16.

```ts
type LeaseField =
	| "document_type"
	| "signature"
	| "executed_on"
	| "commencement_on"
	| "expiration_on"
	| "rent_starts_on"
	| "rent_days_after_delivery"
	| "term_months"
	| "rent_per_sf_yr"
	| "nnn_per_sf_yr"
	| "premises_address"
	| "suite_label"
	| "option_kind"
	| "option_notice_on"
	| "option_terms";
type LeaseReading = {
	field: LeaseField;
	value: string;
	option_number?: number;
	page: number;
	start: number;
	end: number;
	method: "pdf_text" | "structured_extraction";
	confidence?: number;
};
type Citation = {
	page: number;
	start: number;
	end: number;
	method: LeaseReading["method"];
};
type FieldValue =
	| { status: "found"; value: string; citations: Citation[] }
	| { status: "missing" }
	| {
			status: "contradictory";
			values: { value: string; citations: Citation[] }[];
	  };
type LeaseCandidate = {
	document_id: string;
	sha256: string;
	document_type: "lease" | "loi" | "other";
	executed: boolean;
	terms: Record<
		Exclude<LeaseField, "document_type" | "signature" | `option_${string}`>,
		FieldValue
	>;
	options: {
		number: number;
		kind: FieldValue;
		notice_on: FieldValue;
		terms: FieldValue;
	}[];
	problems: string[];
	savable: boolean;
};
```

- **Parser.** `LEASE` and `LEASE AGREEMENT` identify a base lease. An amendment counts as `other`. Execution requires a date of execution and named signatures from both parties. An effective date does not establish the signing date. Annual charges per square foot need both units in the cited passage.
- **Rules.** Invalid page or UTF-16 boundaries produce `citation_out_of_range`. A value that fails parsing or lacks support in the cited passage produces `<field>_invalid`. `confidence` is read by nothing. Equal values for one field merge their citations. Different values give `contradictory`. `executed` is true only when `signature` has both `landlord` and `tenant` and `executed_on` is found. `problems` names `document_not_executed`, `document_not_lease`, each missing `executed_on`, `commencement_on` or `expiration_on`, each contradictory field, and `dates_out_of_order` when expiration is not after commencement or is before execution. `savable` is true only when `problems` is empty. A draft or unsigned document is never savable.
- **Current evidence.** Each new attempt writes its grounded readings once to `document_extraction_projection` in the same transaction. Reads use the latest `pdf_text` attempt of a document with no successor, by `extracted_at` then `id`, whatever its status, plus the structured attempt bound to that exact attempt. A newer textless, unavailable or partial attempt therefore suppresses older suggestions. Reads, replays, summaries and lease saves fold stored evidence and never load pages, parse receipts or ground text. An attempt without a projection, from before this table, reads as missing terms, empty options, `other`, not executed and unresolved choices. So does a current PDF whose only history is imported `text_layer` or `legacy_fact_receipt` rows, with `extraction_id: null` and `coverage: "unknown"`.
- **Bounds.** A pinned structured attempt needs `source_id` and `sha256` together. It refuses `422 sha256_mismatch` for another file's hash, `404 not_found` for a source outside the document, `409 target_changed` when the source is not the current PDF or has another `text_format_version`, and `409 pdf_text_missing` when the source is textless or not `complete`. An unpinned attempt from an older Studio binds only to the one current, produced, projected `pdf_text` attempt of its format with `complete` or `unknown` coverage, and otherwise refuses `409 pdf_text_missing`. One structured attempt is allowed per document and `text_format_version`, whatever the model or file version, so a newer same-format PDF neither inherits a receipt nor resets the budget: another refuses `409 extraction_attempted`. The unique key on `document_extraction` makes a repeat with the same content return `existing: true`; the same key with other content refuses `409 target_changed`.
- **Saved fields.** `document_extraction` keeps the original attempt: `pdf_text` rows have status `produced`, `no_text` or `unavailable` and `model` null. `structured_extraction` rows have status `receipt_only`, empty `pages` and `receipt = { readings }`. `document_extraction_projection (extraction_id, source_id, coverage, grounded)` holds the PDF's coverage, or the structured attempt's source PDF, and `grounded = { v: 1, readings, problems }` with only accepted normalized values, zero-based pages and UTF-16 offsets.
- **Responses.** Extraction door `201 { extraction_id, existing, coverage, structured_allowed, candidate: { document_type, executed, savable, problems } }`. `structured_allowed` is true only for a newly saved `complete` PDF whose format has no structured attempt. Partner read `GET /deals/:deal/documents/:document/lease-candidate` returns `{ document_id, candidate: LeaseCandidate, target: LeaseTarget, base_version, extraction_id, coverage, observed? }` (DC-16).
- **Errors.** `403 unknown_job` for another job. `404 not_found` when the document is not on the deal, has a successor, the acting mailbox has no `email_document` path to it, or the read's PDF has no extraction history at all. `422 invalid_field_value` for a malformed body or a `coverage` the pages contradict.
- **Access.** The extraction door is job `mail_capture` only, and its projection insert must pass row security for that partner's mailbox. Partners read shared filed PDFs through `next_partner.lease_projection`. The candidate read never writes.

### DC-16. Property and deal resolution and the versioned lease save

- **Resolution.** `leaseTargetOf({ premises_address, suite_label, deal_properties: { property_id, address, suites: { suite_id, label }[] }[] })` returns `{ status: "resolved", property_id, suite_ids } | { status: "property_unresolved", choices: string[] }`. Addresses and labels compare lowercased with punctuation removed and spaces collapsed. With an address, exactly one deal property must match. Without one, the deal must have exactly one property. A suite label must match exactly one suite of that property. Otherwise `choices` lists the deal's property IDs in order.
- **Reopening.** When the deal's current lease version was saved by a partner for this same document, the candidate read prefills its terms, property, suites and numbered options as a whole over a usable projection. A corrected value is `found` with no citations, a cleared value is `missing` and an omitted option stays omitted. `suite_label` names the saved suites, whatever suite the file names now. The evidence candidate returns beside it as `observed`. Document type and execution stay grounded in the file. A later extraction never writes a lease version or changes its dates.
- **Input.** Partner save `POST /deals/:deal/leases` with `{ idempotency_key, base_version: number | null, extraction_id?, document_id, attested_executed?: boolean, property_id, suite_ids: uuid[], terms: { executed_on, commencement_on, expiration_on, rent_starts_on, rent_days_after_delivery, term_months, rent_per_sf_yr, nnn_per_sf_yr }, options: { number, kind, notice_on, terms }[] }`. The partner may correct a candidate value. The source document stays the one the candidate read. `attested_executed: true` is the partner's statement that the filed document is the executed lease when the reader could not confirm it, such as a scan or image signatures. The App offers it for any reviewed file that is not automatically eligible, unless an amendment has no matching saved lease.
- **Rules.** Lock the deal, then the document, and read the document again so a replacement that commits first refuses the save. Fold the current projection. A supplied `extraction_id` must still be the current PDF. `base_version` must equal the current `lease_version.version` for the deal's lease, or be null when there is none. The lease's party is the deal's client. `offer_id` is set only when the deal has exactly one accepted offer for that property. Another file, or an amendment or commencement letter, versions the lease only over the current lease's suites. Without attestation, the file's own premises, suite and commencement evidence must also agree. An attestation stands in for that evidence and for the execution check, so the partner's terms and commencement save as entered. It changes nothing for a file the reader already confirmed as an executed lease. One transaction saves `lease` when missing, the next `lease_version` with `document_id`, its `lease_suite` rows and `lease_option` rows, then calls `propose_critical_dates(deal)`.
- **Saved fields.** `lease (party_id, property_id, deal_id)`, `lease_version (lease_id, version, offer_id, document_id, executed_on, commencement_on, expiration_on, rent_starts_on, rent_days_after_delivery, term_months, rent_per_sf_yr, nnn_per_sf_yr)`, `lease_suite (lease_version_id, lease_id, property_id, suite_id)`, `lease_option (lease_version_id, number, kind, notice_on, terms)`.
- **Response.** `201 { ok: true, lease_id, lease_version_id, version, proposed: { kind, due_on }[] }`.
- **Errors.** `404 deal_not_found`. `404 not_found` when the document is not on the deal or has a successor. `409 target_changed` when the reviewed PDF is no longer current. `409 version_conflict` with `current_version`. `422 document_not_lease` when the candidate's type is not `lease` or a supplement and the save is not attested. `422 document_not_executed` when the candidate is not executed and the save is not attested. `422 property_unresolved` with `choices` when the property is not a deal property or a suite is not on it. `422 invalid_field_value` for a malformed body. Existing lease constraints such as `lease_dates_in_order` refuse with `database_refused_the_statement`.
- **Access.** Direct partner only. A job refuses with `403 unknown_job`.

### DC-17. Proposed lease dates

- **Rules.** `propose_critical_dates(wanted)` adds `('lease_commencement', l.commencement_on)` beside `rent_start`, for the lease the deal negotiated, when the date is present. `lease_end`, `rent_start`, `lease_commencement` and each `option_notice` stay deduplicated by `critical_date_generated_once` on lease version and option number. A new version proposes successors for its own dates. Confirmed dates of earlier versions keep their status and history and stay in partner review. No proposal sends a message or alert.
- **Saved fields.** `critical_date (deal_id, kind, due_on, source 'Signed lease', lease_version_id)` with status `proposed`.
- **Reads.** Doc's exact-deal read shows the proposals through `critical_dates` and the executed lease through the DC-2 `executed_lease` proof, which cites the lease version and its document name. The Ontology deal paths read the same DC-4 step states.
- **Migration.** `schema/add-live-capture-records.sql` replaces the function. A second application changes nothing.

### DC-18. Calendar occurrence relations

- **Input.** `PUT /jobs/calendar/agenda` adds optional `occurrences: { key, start, end, status: "scheduled" | "cancelled" }[]` (at most 500) beside the snapshot. Studio sends every observed occurrence in its window, including cancelled ones it hides from `items`.
- **Decision.** The pure `occurrenceChange({ stored, observed })`, with `stored: StoredOccurrence | null` and `observed: ObservedOccurrence`, in `engine/calendar/occurrences.ts`:

```ts
type StoredOccurrence = {
	revision: number;
	status: "scheduled" | "moved" | "cancelled";
	starts_at: string;
	ends_at: string;
	observed_at: string;
};
type ObservedOccurrence = {
	status: "scheduled" | "cancelled";
	starts_at: string;
	ends_at: string;
	observed_at: string;
};
type OccurrenceChange = {
	action: "insert" | "unchanged" | "moved" | "cancelled" | "restored" | "stale";
	row: StoredOccurrence;
};
```

- **Rules.** No stored row inserts revision 1 with the observed status. An observation older than the stored `observed_at` is `stale` and keeps the stored row. A cancellation of a live row is `cancelled`, keeps its times and raises the revision. A scheduled observation of a cancelled row is `restored` with status `scheduled` or `moved` by its times. Different times are `moved`. The same status and times are `unchanged` with only `observed_at` updated. Every action other than `unchanged` and `stale` raises the revision by one.
- **Relations.** Attendance stays the existing partner-confirmed meeting `activity` keyed by `(calendar_review_user_id, calendar_review_key)`, the same 16-hex key as the occurrence. A moved occurrence changes no activity, so it can never create a second attendance. The deal relation is the attended activity's `activity_about` link. An unconfirmed occurrence proves no step.
- **Saved fields.** Table `calendar_occurrence (user_id uuid not null references app_user, key text not null check (key ~ '^[a-f0-9]{16}$'), revision integer not null check (revision >= 1), status text not null check (status in ('scheduled','moved','cancelled')), starts_at timestamptz not null, ends_at timestamptz not null, observed_at timestamptz not null, primary key (user_id, key), check (ends_at >= starts_at))`. The engine may update `revision`, `status`, `starts_at`, `ends_at` and `observed_at`. It never deletes a row.
- **Errors.** Existing `400 invalid_json` and `422 invalid_field_value` for a malformed occurrence. A superseded snapshot (`409 agenda_superseded`) writes no occurrence.
- **Access.** Job `mail_capture`, rows keyed by the acting mailbox. Partners read only their own rows.

### DC-19. Per-deal call evidence

- **Input.** `POST /jobs/call-captures/:source/candidates` and `/report` each require `consent: "all_participants"`. `/report` also adds `purposes: { deal_id, todo_key, participant_party_ids: uuid[] }[]`. Both enter the existing `report_hash`, so a changed report refuses `409 key_reuse`.
- **Rules.** A missing `consent` or `"not_obtained"` on either route answers `422 invalid_field_value` and writes nothing. Each purpose names a deal in the report's `deal_ids`, an existing `todo.key` and at least one participant from that deal's `call_capture_recipient` rows. The DC-2 read adds `(todo_key, 'call_report', activity_id, day of happened_at in America/Chicago, 'Call with consent and a named purpose')` for each `call_purpose` row of the wanted deal whose activity is also linked to that deal. The DC-3 rule table accepts `call_report` for `requirements` only. A call filed to many deals proves nothing on a deal without its own purpose row.
- **Saved fields.** Table `call_purpose (activity_id uuid not null, activity_kind text generated always as ('call') stored, deal_id uuid not null references deal, todo_key text not null references todo, participant_party_ids uuid[] not null check (cardinality(participant_party_ids) >= 1), primary key (activity_id, deal_id, todo_key), foreign key (activity_id, activity_kind) references activity (id, kind))`. Insert only for the engine.
- **Errors.** `422 invalid_field_value` naming `purposes` or `consent`.
- **Access.** The existing call capture claim and owner checks.

### DC-20. Invoice mail capture

- **Input.** Studio reads `GET /jobs/invoice-emails/senders`, which returns `{ senders: string[] }` from `invoice_mailbox` for job `mail_capture`. For each captured message from one of those senders it posts the existing `POST /jobs/invoice-emails` once with `{ idempotency_key: uuid5 of ['invoice-email', evidence_ref], evidence_ref: 'mail:' || sha256(message_id), sender, deal_name: the subject without reply or forward prefixes, occurred_at }`.
- **Rules.** The capture door and the nightly dispatch keep their shapes. The dispatch matches at installment grain (DC-10, shipped). An ambiguous or unmatched invoice keeps `target` null and waits for the existing held invoice review.
- **Saved fields.** `invoice_email` as today.
- **Errors.** Existing capture refusals only. The senders read returns `403 unknown_job` for any other job.
- **Access.** Job `mail_capture`. No message is sent and no phase moves except through the existing approved dispatch rule.

## Wave 3. Portfolio backfill (drawn, later batch)

### DC-21. Portfolio manifest

`scripts/deal-data-hydration.ts` enumerates every `deal_state` row across `open`, `closed_won` and `lost`, including parked. It pins the workflow revision, link and parse versions, the source cutoff and every source digest. The manifest with real identifiers stays private.

### DC-22. Staging rehearsal

A repeatable-read, read-only transaction on the staging copy reports aggregates per cohort, source type, evidence type and disposition. No real identifier enters the public repository or CI.

### DC-23. Exception groups

Ambiguous matches and contradictory facts group by deal and issue with source locators and alternatives. Unreadable, out-of-retention and unsupported sources are separate from missing work. The partner resolves each group once through existing doors.

### DC-24. Bounded apply

One deal bundle per transaction under the deal lock, after rechecking digest, destination, source version and deal revision. No messages, phase moves or client effects. A crash resumes at the last committed bundle. A second run makes zero changes. Newer partner saves win.

## Replay contract for Wave 2

The integrated head exports these pure functions. The [replay fixture](replay-fixture.json) calls each with `(input, state)` and records the returned plain object as JSON. Expected results are in [verification](verification.md#synthetic-replay-checkpoints).

| Export                   | Module                            | Step        | Input                                                | Output             |
| ------------------------ | --------------------------------- | ----------- | ---------------------------------------------------- | ------------------ |
| `linkLadder`             | `engine/activity/link-ladder.ts`  | DC-13       | `LinkFacts`                                          | `LinkResult`       |
| `attachmentDispositions` | `engine/attachment-filing.ts`     | DC-14       | `AttachmentInput`                                    | `Disposition[]`    |
| `leaseCandidateOf`       | `engine/deals/lease-candidate.ts` | DC-15       | `{ document_id, sha256, pages, readings }`           | `LeaseCandidate`   |
| `leaseTargetOf`          | `engine/deals/lease-candidate.ts` | DC-16       | `{ premises_address, suite_label, deal_properties }` | `LeaseTarget`      |
| `occurrenceChange`       | `engine/calendar/occurrences.ts`  | DC-18       | `{ stored, observed }`                               | `OccurrenceChange` |
| `settleSteps` (shipped)  | `engine/deals/step-evidence.ts`   | DC-3, DC-19 | Wave 1 shape                                         | Wave 1 shape       |

The SQL halves stay database tests, not replay events: the `linkFacts` read, the DC-17 proposals, the DC-19 rows in `deal_step_evidence` and the DC-20 installment-grain match. The Studio halves stay Python tests.

## Forbidden in every wave

Wave 1: no inferred financial facts, fake phase events, automatically completed partner checks or new process gates. Wave 2: no cross-mailbox sharing, final lease terms from a draft, model-decided deal links, a model confidence that writes, a lease save without a partner, or outbound publication. Wave 3: no per-deal agent reconstruction, synthetic progress for missing proof or bulk overwrite of newer partner work. No wave adds a saved field, flag, guard, retry or halt that this drawing does not name.
