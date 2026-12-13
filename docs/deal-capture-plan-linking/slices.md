# Slices

Wave 2 is one executable batch for [#2140](https://github.com/DoctorCRE/doctorcre-engine/issues/2140). [slices.yaml](slices.yaml) is the machine copy Foreman reads, with the exact criteria. This page adds the drawn steps, ordering and proofs for people. File lists are exact. A builder that needs a file outside its list stops and reports it. Lanes are in [lanes](lanes.md).

Every builder brief carries the filled Gate 1 Proof block from the time-warp slice template. A builder whose checkout does not descend from the approved drawing commit stops with `BLOCKED: Gate 1 unverified` before editing.

## Wave 1. Shipped

| Slice | Drawn steps   | Outcome                                                                                      | Delivered                                                              |
| ----- | ------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| W1-A  | DC-1 to DC-5  | Every deal screen, Doc and the suggestion job read one deal state and one set of step proof. | [#2138](https://github.com/DoctorCRE/doctorcre-engine/pull/2138), live |
| W1-B  | DC-6 to DC-8  | Plan forecasts follow the workflow's main path and never go blank.                           | [#2138](https://github.com/DoctorCRE/doctorcre-engine/pull/2138), live |
| W1-C  | DC-9 to DC-11 | Real invoices and receipts record before commission splits exist.                            | [#2138](https://github.com/DoctorCRE/doctorcre-engine/pull/2138), live |

## Wave 2. Executable batch

### W2-A. Mail links to the right deal by fixed rules and files its attachments from its own mailbox

- **Drawn steps.** DC-12 and DC-13, and the Engine half of DC-14.
- **Lane.** `lane-mail-and-lease`, first.
- **depends_on.** None.
- **Makes real.** `linkLadder` and its fact read, the ladder in `recordEmail` in place of `knownMailDestination`, judged deals as proposals, `409 link_conflict`, mailbox-scoped message lookup and `attachmentDispositions` behind `POST /jobs/attachments`.
- **Files.** `engine/activity/link-ladder.ts` (new), `engine/activity/link-ladder.test.ts` (new), `engine/activity/filing-evidence.ts`, `engine/activity/filing-judgment.ts`, `engine/activity/next-record.ts`, `engine/activity/next-record.test.ts`, `engine/activity/automatic-filing.test.ts`, `engine/attachment-filing.ts` (new), `engine/attachment-filing.test.ts` (new), `engine/attachments.ts`, `engine/attachments.test.ts`, `engine/doc-link.test.ts`, `engine/doc-link-mac.test.ts`, `engine/doc-link-mac-workflows.test.ts`, `engine/doc-mcp-workflows.test.ts`, `engine/answer.ts`.

| Criterion | Observable result                                                                                                  | Proof                                                  |
| --------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| A1        | Same-mailbox conversation within 180 days with the same outside people links. Another mailbox's filing does not.   | `link-ladder.test.ts` and `next-record.test.ts`.       |
| A2        | A new outside address, an open and a closed match, and no match each wait for review with their reason.            | `link-ladder.test.ts` and `automatic-filing.test.ts`.  |
| A3        | A partner unlink or dismissal blocks both inferred rungs for that message.                                         | `automatic-filing.test.ts`.                            |
| A4        | A job link beside another reviewed deal is refused with `409 link_conflict`.                                       | `next-record.test.ts`.                                 |
| A5        | A judged deal becomes a review proposal and never a saved link. Verified vendor filing is unchanged.               | `automatic-filing.test.ts`.                            |
| A6        | Attachments file once on one accepted link, wait otherwise, file after the link is accepted and reuse equal bytes. | `attachments.test.ts` and `attachment-filing.test.ts`. |
| A7        | Wrong mailbox, missing object and mismatched object refuse as drawn with no write.                                 | `attachments.test.ts`.                                 |
| A8        | The `links.*` and `attachments.*` replay events return the drawn results.                                          | Foreman replay.                                        |

### W2-B. A signed lease is read with page citations and saved by a partner as a lease version

- **Drawn steps.** The Engine half of DC-15, and DC-16.
- **Lane.** `lane-mail-and-lease`, after W2-A.
- **depends_on.** W2-A, which owns `engine/answer.ts` first and makes the acting mailbox's `email_document` path the extraction door checks.
- **Makes real.** `leaseReadingsOf`, `leaseCandidateOf` and `leaseTargetOf`, the extraction job door, the partner candidate read and the partner lease save that calls `propose_critical_dates`.
- **Files.** `engine/deals/lease-candidate.ts` (new), `engine/deals/lease-candidate.test.ts` (new), `engine/deals/lease-intake.ts` (new), `engine/deals/lease-intake.test.ts` (new), `engine/worker.ts`, `engine/answer.ts`.

| Criterion | Observable result                                                                                                                                                 | Proof                      |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| B1        | An executed synthetic lease yields cited readings for every drawn field.                                                                                          | `lease-candidate.test.ts`. |
| B2        | A draft is never savable. Contradictions keep both citations. Out-of-range readings drop. Confidence changes nothing.                                             | `lease-candidate.test.ts`. |
| B3        | Extraction saves once per cache key with its projection, and the structured attempt is pinned and bounded as drawn. A foreign mailbox or replaced file reads 404. | `lease-intake.test.ts`.    |
| B4        | A partner save writes the lease version, suites and options once, runs the date proposals and refuses a stale base.                                               | `lease-intake.test.ts`.    |
| B5        | Draft, LOI, unknown property and foreign suite refuse as drawn. A job is refused.                                                                                 | `lease-intake.test.ts`.    |
| B6        | The `lease.*` replay events return the drawn results.                                                                                                             | Foreman replay.            |

### W2-C. Lease dates, calendar changes and per-deal calls become records the Plan can trust

- **Drawn steps.** DC-17, the Engine half of DC-18, and DC-19.
- **Lane.** `lane-records`.
- **depends_on.** None.
- **Makes real.** The commencement proposal, the `calendar_occurrence` table with `occurrenceChange` behind the agenda door, the `call_purpose` table with the report's consent and purposes, the `call_report` evidence row and its `requirements` rule, and one migration for all three.
- **Files.** `schema/next.sql`, `schema/add-live-capture-records.sql` (new), `engine/calendar/occurrences.ts` (new), `engine/calendar/occurrences.test.ts` (new), `engine/calendar/next-agenda.ts`, `engine/calendar/next-agenda.test.ts`, `shared/calendar.ts`, `engine/deals/call-capture.ts`, `engine/deals/call-context.test.ts`, `engine/deals/call-outcomes.test.ts`, `engine/deals/step-evidence.ts`, `engine/deals/step-evidence.test.ts`, `engine/doc-link-lease.test.ts`, `engine/next-database.test.ts`, `engine/ontology/catalog.test.ts`, `docs/database/.tbls.yml`, `docs/database/README.md`, `docs/database/tables/README.md`, `docs/database/tables/next.calendar_occurrence.md` (new), `docs/database/tables/next.call_purpose.md` (new), `docs/database/tables/viewpoint-activity.md`, `docs/database/tables/viewpoint-deals.md`, `docs/database/tables/viewpoint-home-calendar.md`, `docs/database/tables/viewpoint-users-jobs.md`, `docs/database/tables/viewpoint-workflows.md`, `docs/new-database.md`.

| Criterion | Observable result                                                                                                   | Proof                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| C1        | Commencement is proposed once per lease version for the negotiated lease, never for a renewed one.                  | `next-database.test.ts`.                                    |
| C2        | A new version proposes successors and keeps confirmed history. Doc shows the proposal and the cited lease document. | `next-database.test.ts` and `doc-link-lease.test.ts`.       |
| C3        | Occurrences move, cancel and ignore stale or superseded uploads as drawn.                                           | `occurrences.test.ts` and `next-agenda.test.ts`.            |
| C4        | A moved attended meeting keeps one activity. An unconfirmed occurrence proves nothing.                              | `next-agenda.test.ts`.                                      |
| C5        | Consent and a purpose prove `requirements` for that deal only. No consent saves nothing. Bad purposes refuse.       | `call-outcomes.test.ts` and `step-evidence.test.ts`.        |
| C6        | The migration is idempotent, grants are as drawn, and the `calendar.*` and `calls.*` replay events match.           | `next-database.test.ts`, migration test and Foreman replay. |

### W2-D. Studio sends attachments, lease text, calendar changes and invoice mail through the Engine doors

- **Drawn steps.** The Studio halves of DC-14, DC-15 and DC-18, and DC-20.
- **Lane.** `lane-studio-capture`.
- **depends_on.** None. It builds against the drawn door contracts in [flows](flows.md), and its Python tests fake the Engine doors. Integration proves the pairing.
- **Makes real.** Attachment posting by message with waiting retries, the local PDF text reader and its single bounded structured attempt, cancelled and moved occurrences in the agenda upload, the invoice senders read and invoice mail capture.
- **Reader choice.** `pypdf` reads page text. It is a maintained pure-Python package with a documented `PdfReader(...).pages[i].extract_text()` entry point. The builder imports it only at the reader boundary, as `live.py` does for `websockets`, so the tests stay hermetic. macOS PDFKit through a Swift helper was the other option checked and needs a compiled helper.
- **Files.** `studio/mail/intake.py`, `studio/mail/agenda.py`, `studio/mail/lease_text.py` (new), `studio/mail/__main__.py`, `studio/mail/requirements.txt`, `studio/mail/README.md`, `studio/mail/tests/test_ports.py`, `studio/mail/tests/test_lease_text.py` (new), `engine/invoice-evidence.ts`, `engine/invoice-evidence.test.ts`.

| Criterion | Observable result                                                                                                      | Proof                                           |
| --------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| D1        | Attachments post by message, wait and retry on later scans, with no folder rule.                                       | `test_ports.py`.                                |
| D2        | Every filed PDF posts its page text and coverage once, and one structured attempt runs only when the Engine allows it. | `test_lease_text.py`.                           |
| D3        | Cancelled and moved occurrences are sent while agenda items still hide cancelled meetings.                             | `test_ports.py`.                                |
| D4        | Trusted-sender invoice mail posts once with the drawn reference. The senders read answers only `mail_capture`.         | `test_ports.py` and `invoice-evidence.test.ts`. |

The Studio tests run with `python3 -m unittest discover -s studio/mail/tests`. They are not part of `npm run check` at the pin, so the batch records that run in its PR.

## Wave 3. Roadmap slices (not in this batch)

| Slice | Drawn steps         | Outcome                                                                                        | Main files at the pin                                                       |
| ----- | ------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| W3-A  | DC-21, DC-22, DC-23 | A full-portfolio manifest rehearses on staging and groups exceptions for one partner pass.     | `scripts/deal-data-hydration.ts`, `scripts/deal-data-hydration/evidence.ts` |
| W3-B  | DC-24               | Approved bundles apply one deal at a time with no client effects, and a rerun changes nothing. | `scripts/deal-data-hydration.ts`                                            |

Wave 3 needs its own Gate 1 approval on a revision of this drawing. Its file list is recorded again against that later base.
