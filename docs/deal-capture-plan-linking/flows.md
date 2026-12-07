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

- **Input.** One captured message and the facts `linkFacts(tx, mailbox, message)` in `engine/activity/filing-evidence.ts` reads for it. The pure decision is `linkLadder(facts)` in `engine/activity/link-ladder.ts`:

```ts
type LinkFacts = {
	item: {
		mailbox: string;
		occurred_on: string;
		conversation_id: string | null;
		external_addresses: string[];
		explicit_deal_id: string | null;
		corroborators: string[];
	};
	conversation: {
		mailbox: string;
		deal_id: string;
		occurred_on: string;
		external_addresses: string[];
	}[];
	deals: {
		deal_id: string;
		cohort: "open" | "closed_won" | "lost";
		party_addresses: string[];
		corroborators: string[];
	}[];
	decisions: { deal_id: string; decision: "unlinked" | "dismissed" }[];
	reviewed_deal_id: string | null;
};
type LinkResult =
	| {
			outcome: "linked";
			deal_id: string;
			rule: "explicit" | "reviewed" | "conversation" | "compound";
	  }
	| {
			outcome: "review";
			reason:
				| "remembered_decision"
				| "participants_expanded"
				| "several_deals"
				| "no_match";
	  }
	| { outcome: "conflict"; code: "link_conflict"; reviewed_deal_id: string };
```

- **Facts.** Addresses are lowercased. `explicit_deal_id` is a deal named by the capture request's own `about` (a known sent-draft origin or a partner-filed destination). `conversation` uses earlier messages in the same conversation that are filed to a deal or linked to a client party with exactly one client deal, provided the party-linked message has no conflicting deal link or partner unlink for that deal. `deals` lists every deal in `deal_state`, every cohort and parked included, whose `deal_party` people have an address among the item's. A corroborator is one of `property:<uuid>` (the deal property's street address appears in the subject or body, case and spacing ignored), `document:<sha256>` (an attachment already filed on that deal) or `source:<system>:<id>` (one of the deal's `outside_id` values appears as a word in the subject). `decisions` are this message's partner unlinks (deleted `activity_about` rows in `change` by a user) and dismissed `file_to_deal` proposals. `reviewed_deal_id` is a deal link on this message that a partner saved (its `change` insert row has a user).
- **Rules, in order.**
  1. An explicit binding links, unless a reviewed link names another deal, which returns `conflict`.
  2. A reviewed link stands, with rule `reviewed`.
  3. Any remembered decision returns `review` with `remembered_decision`. Steps 4 and 5 never run for that message.
  4. Conversation. Keep only `conversation` rows from the same mailbox dated 0 to 180 days before the item. One distinct deal links with rule `conversation` when every item address is among those rows' addresses. A new outside address returns `participants_expanded`. Two or more deals return `several_deals`. No row falls through to step 5.
  5. Compound. A deal qualifies when it shares an address and a corroborator with the item. Exactly one links with rule `compound`. Two or more return `several_deals`, even when the others are closed or lost. None returns `no_match`.
- **Effects.** `recordEmail` inserts the `activity_about` deal link only for `linked`. `review` keeps today's filing review proposal path. The model router's `file_to_deal` output stays a proposal and never links. The first-delivery vendor party link stays as it is, because it links a vendor, not a deal. The receipt of `POST /jobs/activities` adds `link: LinkResult`.
- **Saved fields.** `activity_about (activity_id, deal_id)` for `linked`. Nothing else.
- **Errors.** `POST /jobs/activities/:activity_id/about` from a job refuses a deal link with `409 link_conflict` and `{ reviewed_deal_id }` when a reviewed link names another deal. Capture itself never refuses for a link outcome.
- **Access.** Job `mail_capture`, acting mailbox only. Partner link saves are unchanged.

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
- **Effects.** The object is verified in R2 before the transaction. The transaction then inserts `document` for `file` and `email_document` for `file` and `reuse_document`. Studio keeps a waiting attachment in its own state within the existing retention window and posts it again on each scan, so an accepted link files it on the next scan. The Studio folder-name rule `linked_deal` is deleted.
- **Saved fields.** `document (deal_id, kind, name, sha256, bytes, content_type, r2_bucket 'deal_documents', r2_key 'sha256/<sha256>')`, `email_document (email_activity_id, document_id)`.
- **Responses.** `201 { status: "filed", document_id, existing }`. `202 { status: "waiting_for_link" }`.
- **Errors.** `409 email_not_stored` for `not_in_mailbox`, `409 file_not_uploaded` for `object_missing`, `422 object_mismatch` for `object_mismatch`.
- **Access.** Job `mail_capture`, acting mailbox only. A second mailbox replaying the same message files nothing unless it holds that message, and reuses the same document when it does.

### DC-15. Executed lease and LOI candidate

- **Input.** Studio reads the page text of a filed PDF on the Mac and posts it to `POST /jobs/deals/:deal/documents/:document/extractions` with `{ idempotency_key, method: "pdf_text", extractor_version, model: null, text_format_version, pages: string[] }`. When the response's candidate is not savable, Studio may make one structured extraction attempt with the local Claude command already used by the mail router and post `{ idempotency_key, method: "structured_extraction", extractor_version, model, text_format_version, readings: LeaseReading[] }`.
- **Pure exports in `engine/deals/lease-candidate.ts`.** `leaseReadingsOf(pages)` parses the page text deterministically. `leaseCandidateOf({ document_id, sha256, pages, readings })` combines readings. `leaseTargetOf(...)` is DC-16.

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

- **Parser.** `leaseReadingsOf` reads a title line (`LEASE`, `LEASE AGREEMENT` or `AMENDMENT` gives `lease`, `LETTER OF INTENT` gives `loi`), labeled values (`Effective Date` or `Date of Execution`, `Commencement Date`, `Expiration Date`, `Rent Commencement Date`, `Term`, `Base Rent`, `NNN` or `Operating Expenses`, `Premises`, `Suite`) and signature blocks (`LANDLORD:` or `TENANT:` followed by `By:` and a nonblank signature). Dates are `Month D, YYYY`, `MM/DD/YYYY` or `YYYY-MM-DD` and are stored as ISO dates. Each reading cites the exact page and character range of its source text.
- **Rules.** A reading whose page or range falls outside `pages` is dropped with `citation_out_of_range`. A value that fails its field's parser is dropped with `<field>_invalid`. `confidence` is read by nothing. Equal values for one field merge their citations. Different values give `contradictory`. `executed` is true only when `signature` has both `landlord` and `tenant` and `executed_on` is found. `problems` names `document_not_executed`, `document_not_lease`, each missing `executed_on`, `commencement_on` or `expiration_on`, each contradictory field, and `dates_out_of_order` when expiration is not after commencement or is before execution. `savable` is true only when `problems` is empty. A draft or unsigned document is never savable.
- **Bounds.** A structured attempt refuses `409 pdf_text_missing` without an earlier `pdf_text` row, `409 parsing_sufficient` when that row's candidate is already savable and `409 extraction_attempted` when another structured row exists for the document and `text_format_version`. The existing unique key on `document_extraction` makes a repeat return `existing: true`.
- **Saved fields.** `document_extraction (document_id, deal_id, extracted_at, method, extractor_version, model, text_format_version, status, pages, receipt)`. `pdf_text` rows have status `produced` or `no_text` and `model` null. `structured_extraction` rows have status `receipt_only`, empty `pages` and `receipt = { readings }`, with citations into the `pdf_text` row's pages.
- **Responses.** Extraction door `201 { extraction_id, existing, candidate: { document_type, executed, savable, problems } }`. Partner read `GET /deals/:deal/documents/:document/lease-candidate` returns `{ document_id, candidate: LeaseCandidate, target: LeaseTarget }` from every stored extraction of the document.
- **Errors.** `404 not_found` when the document is not on the deal, the acting mailbox has no `email_document` path to it, or no extraction exists for the read. `422 invalid_field_value` for a malformed body.
- **Access.** The extraction door is job `mail_capture` only. The candidate read is partner only and never writes.

### DC-16. Property and deal resolution and the versioned lease save

- **Resolution.** `leaseTargetOf({ premises_address, suite_label, deal_properties: { property_id, address, suites: { suite_id, label }[] }[] })` returns `{ status: "resolved", property_id, suite_ids } | { status: "property_unresolved", choices: string[] }`. Addresses and labels compare lowercased with punctuation removed and spaces collapsed. With an address, exactly one deal property must match. Without one, the deal must have exactly one property. A suite label must match exactly one suite of that property. Otherwise `choices` lists the deal's property IDs in order.
- **Input.** Partner save `POST /deals/:deal/leases` with `{ idempotency_key, base_version: number | null, document_id, property_id, suite_ids: uuid[], terms: { executed_on, commencement_on, expiration_on, rent_starts_on, rent_days_after_delivery, term_months, rent_per_sf_yr, nnn_per_sf_yr }, options: { number, kind, notice_on, terms }[] }`. The partner may correct a candidate value. The source document stays the one the candidate read.
- **Rules.** Under the deal row lock, recompute the candidate from the stored extractions. `base_version` must equal the current `lease_version.version` for the deal's lease, or be null when there is none. The lease's party is the deal's client. `offer_id` is set only when the deal has exactly one accepted offer for that property. One transaction saves `lease` when missing, the next `lease_version` with `document_id`, its `lease_suite` rows and `lease_option` rows, then calls `propose_critical_dates(deal)`.
- **Saved fields.** `lease (party_id, property_id, deal_id)`, `lease_version (lease_id, version, offer_id, document_id, executed_on, commencement_on, expiration_on, rent_starts_on, rent_days_after_delivery, term_months, rent_per_sf_yr, nnn_per_sf_yr)`, `lease_suite (lease_version_id, lease_id, property_id, suite_id)`, `lease_option (lease_version_id, number, kind, notice_on, terms)`.
- **Response.** `201 { ok: true, lease_id, lease_version_id, version, proposed: { kind, due_on }[] }`.
- **Errors.** `404 deal_not_found`. `404 not_found` when the document is not on the deal. `409 version_conflict` with `current_version`. `422 document_not_lease` when the candidate's type is not `lease`. `422 document_not_executed` when the candidate is not executed. `422 property_unresolved` with `choices` when the property is not a deal property or a suite is not on it. `422 invalid_field_value` for a malformed body. Existing lease constraints such as `lease_dates_in_order` refuse with `database_refused_the_statement`.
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

- **Input.** `POST /jobs/call-captures/:source/report` adds optional `consent: "all_participants" | "not_obtained"` and `purposes: { deal_id, todo_key, participant_party_ids: uuid[] }[]`. Both enter the existing `report_hash`, so a changed report refuses `409 key_reuse`.
- **Rules.** `purposes` requires `consent`. Each purpose names a deal in the report's `deal_ids`, an existing `todo.key` and at least one participant from that deal's `call_capture_recipient` rows. Purposes save only when `consent` is `all_participants`. The DC-2 read adds `(todo_key, 'call_report', activity_id, day of happened_at in America/Chicago, 'Call with consent and a named purpose')` for each `call_purpose` row of the wanted deal whose activity is also linked to that deal. The DC-3 rule table accepts `call_report` for `requirements` only. A call filed to many deals proves nothing on a deal without its own purpose row.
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
