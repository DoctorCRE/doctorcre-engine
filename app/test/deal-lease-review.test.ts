import assert from "node:assert/strict";
import { test } from "node:test";
import {
  attestable,
  candidateResponse,
  type LeaseCandidateRead,
  leaseAttempt,
  leaseCommand,
  leaseDraft,
  leaseReviewFiles,
  reviewEligible,
  saveRefusal,
} from "../src/ui/deal-lease-review-data.ts";

const documentId = "00000000-0000-4000-8000-000000000001";
const propertyId = "00000000-0000-4000-8000-000000000002";
const suiteId = "00000000-0000-4000-8000-000000000003";
const missing = { status: "missing" } as const;
const cited = (value: string) => ({ value, citations: [{ page: 1, start: 10, end: 20, method: "pdf_text" }] }) as const;
const found = (value: string) => ({ ...cited(value), status: "found" }) as const;

function candidate(target: LeaseCandidateRead["target"]) {
  return candidateResponse.parse({
    document_id: documentId,
    candidate: {
      document_id: documentId,
      document_type: "lease",
      executed: true,
      terms: {
        executed_on: found("2026-12-01"),
        commencement_on: found("2027-01-01"),
        expiration_on: found("2032-01-01"),
        premises_address: found("100 Example Way"),
        suite_label: found("210"),
        rent_per_sf_yr: { status: "contradictory", values: [cited("20.00"), cited("26.00")] },
        nnn_per_sf_yr: found("0.00"),
        term_months: missing,
        rent_starts_on: missing,
        rent_days_after_delivery: found("0"),
      },
      options: [{ number: 2, kind: found("renewal"), notice_on: found("2031-10-01"), terms: found("Five years") }],
    },
    target,
  });
}

test("lease review offers lease files and unlabeled PDFs, and nothing on a purchase or land deal", () => {
  const files = [
    { id: "lease", kind: "lease" },
    { id: "letter", kind: "commencement_letter" },
    { id: "budget", kind: null, content_type: "application/pdf" },
    { id: "plan", kind: "other", content_type: "image/jpeg" },
    { id: "loi", kind: "loi", content_type: "application/pdf" },
  ];
  const offered = (kind: string | null | undefined) => leaseReviewFiles(files, kind).map(({ id }) => id);
  for (const kind of ["lease", "sale_leaseback", null, undefined])
    assert.deepEqual(offered(kind), ["lease", "letter", "budget"], String(kind));
  for (const kind of ["purchase", "land"]) assert.deepEqual(offered(kind), [], kind);
});

test("the lease draft uses cited values and leaves conflicting and missing terms for review", () => {
  const draft = leaseDraft(candidate({ status: "resolved", property_id: propertyId, suite_ids: [suiteId] }));
  assert.deepEqual(draft.suiteIds, [suiteId]);
  assert.equal(draft.terms.rent_per_sf_yr, "");
  assert.equal(draft.terms.term_months, "");
  draft.terms.rent_per_sf_yr = "26.00";
  const result = leaseCommand(draft, 2, documentId);
  assert.ok(result.command);
  assert.deepEqual(result.command, {
    base_version: 2,
    document_id: documentId,
    property_id: propertyId,
    suite_ids: [suiteId],
    terms: {
      executed_on: "2026-12-01",
      commencement_on: "2027-01-01",
      expiration_on: "2032-01-01",
      rent_starts_on: null,
      rent_days_after_delivery: 0,
      term_months: null,
      rent_per_sf_yr: "26.00",
      nnn_per_sf_yr: "0.00",
    },
    options: [{ number: 2, kind: "renewal", notice_on: "2031-10-01", terms: "Five years" }],
  });
});

test("a retry reuses the lease command key until the terms or predecessor change", () => {
  const draft = leaseDraft(candidate({ status: "property_unresolved", choices: [propertyId] }));
  assert.equal(draft.propertyId, "");
  assert.equal(draft.suiteIds, null);
  draft.propertyId = propertyId;
  draft.suiteIds = [];
  const first = leaseCommand(draft, null, documentId);
  const rebased = leaseCommand(draft, 1, documentId);
  assert.ok(first.command);
  assert.ok(rebased.command);
  const attempt = leaseAttempt(first.command, null);
  assert.equal(leaseAttempt(first.command, attempt).body, attempt.body);
  const next = JSON.parse(leaseAttempt(rebased.command, attempt).body);
  assert.notEqual(next.idempotency_key, JSON.parse(attempt.body).idempotency_key);
  assert.equal(next.base_version, 1);
});

const extractionId = "00000000-0000-4000-8000-000000000004";

test("a saved lease prefills its own values, keeps the file's evidence apart and pins the reviewed file", () => {
  const observed = candidate({ status: "resolved", property_id: propertyId, suite_ids: [suiteId] });
  const saved = candidateResponse.parse({
    ...observed,
    candidate: {
      ...observed.candidate,
      terms: {
        ...observed.candidate.terms,
        rent_per_sf_yr: { status: "found", value: "26.50", citations: [] },
        rent_days_after_delivery: missing,
      },
      options: [],
    },
    observed: observed.candidate,
    target: { status: "resolved", property_id: propertyId, suite_ids: [] },
    base_version: 3,
    extraction_id: extractionId,
    coverage: "complete",
  });
  const draft = leaseDraft(saved);
  assert.equal(draft.terms.rent_per_sf_yr, "26.50");
  assert.equal(draft.terms.rent_days_after_delivery, "");
  assert.deepEqual(draft.suiteIds, []);
  assert.deepEqual(draft.options, []);
  assert.equal(saved.observed?.terms.rent_per_sf_yr.status, "contradictory");
  assert.equal(saved.observed?.options[0]?.number, 2);
  const result = leaseCommand(draft, saved.base_version ?? null, documentId, saved.extraction_id);
  assert.ok(result.command);
  assert.equal(result.command.base_version, 3);
  assert.equal(result.command.extraction_id, extractionId);
  assert.ok(reviewEligible(saved));
  assert.deepEqual(saveRefusal.parse({ error: "target_changed", hint: "Example" }), { error: "target_changed" });
});

test("incomplete text blocks the save and an older Engine response still reviews without a pinned file", () => {
  const older = candidate({ status: "resolved", property_id: propertyId, suite_ids: [suiteId] });
  assert.equal(older.observed, undefined);
  assert.equal(older.base_version, undefined);
  assert.ok(reviewEligible(older));
  const command = leaseCommand(leaseDraft(older), null, documentId, older.extraction_id);
  assert.ok(command.command);
  assert.equal("extraction_id" in command.command, false);
  for (const coverage of ["partial", "no_text", "unavailable"] as const)
    assert.equal(reviewEligible({ ...older, coverage }), false, coverage);
  assert.ok(reviewEligible({ ...older, coverage: "unknown" }));
});

test("an estimated commencement keeps the signed date in the proposed command", () => {
  const read = candidateResponse.parse({
    ...candidate({ status: "resolved", property_id: propertyId, suite_ids: [suiteId] }),
    commencement_locked: "2026-12-15",
  });
  const draft = leaseDraft(read);
  assert.equal(draft.terms.commencement_on, "2026-12-15");
});

test("a partner attests only a file the reader could not confirm, and only an attested command says so", () => {
  const read = candidate({ status: "resolved", property_id: propertyId, suite_ids: [suiteId] });
  const draft = leaseDraft(read);
  assert.equal(attestable(read), false);
  const unread = { ...read, coverage: "no_text" as const };
  assert.equal(attestable(unread), true);
  const unsigned = { ...read, candidate: { ...read.candidate, executed: false } };
  assert.equal(attestable(unsigned), true);
  assert.equal(attestable({ ...unsigned, review_issues: ["lease_suite_mismatch"] }), false);
  const attested = leaseCommand(draft, null, documentId, extractionId, true);
  assert.ok(attested.command);
  assert.equal(attested.command.attested_executed, true);
  const plain = leaseCommand(draft, null, documentId, extractionId);
  assert.ok(plain.command);
  assert.equal("attested_executed" in plain.command, false);
});
