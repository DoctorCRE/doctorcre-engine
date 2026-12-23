import { z } from "zod";
import {
  leaseCalendarChanges,
  leaseDocumentKinds,
  savedLeaseTerms,
  versionsExistingLease,
} from "../../../shared/lease-review.ts";

// Zod probes dynamic code support when compiling object schemas unless jitless is set.
z.config({ jitless: true });

const id = z.guid();
const version = z.int().min(1).max(2147483647);
const day = z.iso.date().refine((value) => !value.startsWith("0000-"));
const citation = z.object({
  page: z.int().nonnegative(),
  start: z.int().nonnegative(),
  end: z.int().positive(),
  method: z.enum(["pdf_text", "structured_extraction"]),
});
const cited = z.object({ value: z.string(), citations: z.array(citation) });
const field = z.discriminatedUnion("status", [
  cited.extend({ status: z.literal("found") }),
  z.object({ status: z.literal("missing") }),
  z.object({ status: z.literal("contradictory"), values: z.array(cited) }),
]);
export type LeaseField = z.infer<typeof field>;

const candidate = z.object({
  document_id: id,
  document_type: z.enum(leaseDocumentKinds),
  executed: z.boolean(),
  problems: z.array(z.string()).default([]),
  terms: z.object({
    executed_on: field,
    commencement_on: field,
    commencement_estimate_on: field.optional(),
    delivery_on: field.optional(),
    expiration_on: field,
    rent_starts_on: field,
    rent_days_after_delivery: field,
    term_months: field,
    rent_per_sf_yr: field,
    nnn_per_sf_yr: field,
    premises_address: field,
    suite_label: field,
  }),
  options: z.array(
    z.object({
      number: z.int(),
      kind: field,
      notice_on: field,
      terms: field,
      notice_days_before_expiration: field.optional(),
      window_opens_on: field.optional(),
      window_closes_on: field.optional(),
    }),
  ),
});

const valueTerms = z.record(z.enum(savedLeaseTerms), z.string().nullable());
const leaseValues = z.object({
  terms: valueTerms,
  options: z.array(
    z.object({
      number: z.int(),
      kind: z.string().nullable(),
      notice_on: day.nullable(),
      terms: z.string().nullable(),
    }),
  ),
});
const priorLease = leaseValues.extend({
  version,
  document_id: id,
  evidence_ref: z.string(),
  evidence: candidate.pick({ terms: true, options: true }).nullable().optional(),
});

export const candidateResponse = z.object({
  document_id: id,
  candidate,
  observed: candidate.optional(),
  prior: priorLease.nullable().optional(),
  proposed: leaseValues.optional(),
  negotiated: z
    .object({
      round: version,
      terms: z.partialRecord(z.enum([...savedLeaseTerms, "commencement_days_after_delivery"]), z.string().nullable()),
    })
    .nullable()
    .optional(),
  review_issues: z.array(z.string()).default([]),
  commencement_locked: day.nullable().optional(),
  target: z.discriminatedUnion("status", [
    z.object({ status: z.literal("resolved"), property_id: id, suite_ids: z.array(id) }),
    z.object({ status: z.literal("property_unresolved"), choices: z.array(id) }),
  ]),
  base_version: version.nullable().optional(),
  extraction_id: id.nullable().optional(),
  coverage: z.enum(["complete", "partial", "no_text", "unavailable", "unknown"]).optional(),
});
export type LeaseCandidateRead = z.infer<typeof candidateResponse>;

export const incompleteText = (read: LeaseCandidateRead) =>
  read.coverage === "partial" || read.coverage === "no_text" || read.coverage === "unavailable";

type FiledFile = { kind: string | null; content_type?: string | undefined };
const LEASE_FILE_KINDS = new Set(["lease", "amendment", "commencement_letter", "estoppel"]);
const isLeaseFile = ({ kind, content_type }: FiledFile) =>
  (kind !== null && LEASE_FILE_KINDS.has(kind)) ||
  ((kind === null || kind === "other") && content_type === "application/pdf");

/** Purchases and land deals save no lease of their own, so none of their files offers a lease review. */
export const leaseReviewFiles = <File extends FiledFile>(
  files: readonly File[],
  dealKind: string | null | undefined,
) => (dealKind === "purchase" || dealKind === "land" ? [] : files.filter(isLeaseFile));

export const reviewEligible = (read: LeaseCandidateRead) =>
  read.candidate.executed &&
  !incompleteText(read) &&
  (read.candidate.document_type === "lease" ||
    (versionsExistingLease(read.candidate.document_type) && !read.review_issues.includes("lease_suite_mismatch")));

export const attestable = (read: LeaseCandidateRead) =>
  !reviewEligible(read) && !read.review_issues.includes("lease_suite_mismatch");

export const dealResponse = z.object({
  deal_id: id,
  properties: z.array(z.object({ id, name: z.string().nullable(), address: z.string() })),
  lease: z
    .object({
      version,
      evidence_ref: z.string(),
      executed_on: day.nullable(),
      commencement_on: day.nullable(),
      expiration_on: day,
    })
    .nullable(),
});
export type LeaseDeal = z.infer<typeof dealResponse>;

export const leaseReceipt = z.object({
  ok: z.literal(true),
  lease_id: id,
  lease_version_id: id,
  version,
  proposed: z.array(z.object({ kind: z.string(), due_on: day })),
});
export type LeaseReceipt = z.infer<typeof leaseReceipt>;
export const saveRefusal = z.discriminatedUnion("error", [
  z.object({ error: z.literal("version_conflict"), current_version: version.nullable() }),
  z.object({ error: z.literal("target_changed") }),
  z.object({ error: z.literal("property_unresolved"), choices: z.array(id) }),
  z.object({ error: z.literal("invalid_field_value"), fields: z.array(z.string()).optional() }),
  z.object({ error: z.literal("document_not_executed") }),
  z.object({ error: z.literal("document_not_lease") }),
]);
export type SaveRefusal = z.infer<typeof saveRefusal>;

const optionKind = z.enum(["renewal", "expansion", "early_termination"]);
export const optionLabels: Record<z.infer<typeof optionKind>, string> = {
  renewal: "Renewal",
  expansion: "Expansion",
  early_termination: "Early termination",
};

export const termFields = {
  executed_on: { label: "Execution date", type: "date", required: true },
  commencement_on: { label: "Lease commencement", type: "date", required: true },
  expiration_on: { label: "Lease expiration", type: "date", required: true },
  rent_starts_on: { label: "Rent start", type: "date" },
  rent_days_after_delivery: {
    label: "Rent starts (days after delivery)",
    type: "number",
    min: 0,
    max: 2147483647,
    step: 1,
  },
  term_months: { label: "Term (months)", type: "number", min: 1, max: 2147483647, step: 1 },
  rent_per_sf_yr: { label: "Base rent ($/SF/yr)", type: "number", min: 0, max: 99999999.99, step: 0.01 },
  nnn_per_sf_yr: { label: "NNN ($/SF/yr)", type: "number", min: 0, max: 99999999.99, step: 0.01 },
} satisfies Record<
  string,
  { label: string; type: string; required?: boolean; min?: number; max?: number; step?: number }
>;
const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
export const dateLabel = (value: string) => {
  const date = Date.parse(value);
  return Number.isFinite(date) ? dateFormat.format(date) : value;
};
export const extractedValue = (source: LeaseField) => (source.status === "found" ? source.value : "");

type DraftOption = { number: number; kind: string; notice_on: string; terms: string; omitted: boolean };
export type LeaseDraft = {
  propertyId: string;
  suiteIds: string[] | null;
  terms: Record<keyof typeof termFields, string>;
  options: DraftOption[];
};

export function leaseDraft({ candidate, target, proposed, commencement_locked }: LeaseCandidateRead): LeaseDraft {
  const term = (key: keyof LeaseDraft["terms"]) =>
    proposed ? (proposed.terms[key] ?? "") : extractedValue(candidate.terms[key]);
  const options =
    proposed?.options ??
    candidate.options.map(({ number, kind, notice_on, terms }) => ({
      number,
      kind: extractedValue(kind),
      notice_on: extractedValue(notice_on),
      terms: extractedValue(terms),
    }));
  return {
    propertyId: target.status === "resolved" ? target.property_id : "",
    suiteIds: target.status === "resolved" ? target.suite_ids : null,
    terms: {
      executed_on: term("executed_on"),
      commencement_on: commencement_locked ?? term("commencement_on"),
      expiration_on: term("expiration_on"),
      rent_starts_on: term("rent_starts_on"),
      rent_days_after_delivery: term("rent_days_after_delivery"),
      term_months: term("term_months"),
      rent_per_sf_yr: term("rent_per_sf_yr"),
      nnn_per_sf_yr: term("nnn_per_sf_yr"),
    },
    options: options.map(({ number, kind, notice_on, terms }) => ({
      number,
      kind: kind ?? "",
      notice_on: notice_on ?? "",
      terms: terms ?? "",
      omitted: false,
    })),
  };
}

export function calendarPreview(prior: LeaseCandidateRead["prior"], draft: LeaseDraft) {
  return leaseCalendarChanges(prior ?? null, {
    terms: {
      ...draft.terms,
      commencement_on: day.safeParse(draft.terms.commencement_on).data ?? null,
      rent_starts_on: day.safeParse(draft.terms.rent_starts_on).data ?? null,
      expiration_on: day.safeParse(draft.terms.expiration_on).data ?? null,
    },
    options: draft.options
      .filter(({ omitted }) => !omitted)
      .map((option) => ({
        ...option,
        notice_on: day.safeParse(option.notice_on).data ?? null,
      })),
  });
}

const money = z.string().regex(/^\d{1,8}(?:\.\d{1,2})?$/);
const saveCommand = z.object({
  base_version: version.nullable(),
  extraction_id: id.optional(),
  document_id: id,
  attested_executed: z.literal(true).optional(),
  property_id: id,
  suite_ids: z.array(id),
  terms: z.object({
    executed_on: day,
    commencement_on: day,
    expiration_on: day,
    rent_starts_on: day.nullable(),
    rent_days_after_delivery: z.int().min(0).max(2147483647).nullable(),
    term_months: version.nullable(),
    rent_per_sf_yr: money.nullable(),
    nnn_per_sf_yr: money.nullable(),
  }),
  options: z.array(
    z.object({
      number: version.max(32767),
      kind: optionKind,
      notice_on: day,
      terms: z
        .string()
        .min(1)
        .refine((value) => !value.includes("\0")),
    }),
  ),
});
export const termKeys = saveCommand.shape.terms.keyof().options;
const optionalNumber = (value: string) => (value === "" ? null : Number(value));

export function leaseCommand(
  draft: LeaseDraft,
  base_version: number | null,
  document_id: string,
  extraction_id?: string | null,
  attested = false,
) {
  const terms = draft.terms;
  if (terms.expiration_on <= terms.commencement_on || terms.expiration_on < terms.executed_on)
    return { error: "The lease must end after commencement and on or after execution." };
  if (terms.rent_starts_on && terms.rent_days_after_delivery)
    return { error: "Enter a rent start date or the days after delivery." };

  const parsed = saveCommand.safeParse({
    base_version,
    ...(extraction_id && { extraction_id }),
    document_id,
    ...(attested && { attested_executed: true }),
    property_id: draft.propertyId,
    suite_ids: draft.suiteIds ?? [],
    terms: {
      ...terms,
      rent_starts_on: terms.rent_starts_on || null,
      rent_days_after_delivery: optionalNumber(terms.rent_days_after_delivery),
      term_months: optionalNumber(terms.term_months),
      rent_per_sf_yr: terms.rent_per_sf_yr || null,
      nnn_per_sf_yr: terms.nnn_per_sf_yr || null,
    },
    options: draft.options
      .filter(({ omitted }) => !omitted)
      .map(({ terms, ...option }) => ({
        ...option,
        terms: terms.trim(),
      })),
  });
  if (!parsed.success) return { error: "Check the lease dates, amounts and options." };
  return { command: parsed.data };
}

type LeaseCommand = z.infer<typeof saveCommand>;
export type LeaseAttempt = { payload: string; body: string };

export function leaseAttempt(command: LeaseCommand, previous: LeaseAttempt | null): LeaseAttempt {
  const payload = JSON.stringify(command);
  return previous?.payload === payload
    ? previous
    : { payload, body: JSON.stringify({ ...command, idempotency_key: crypto.randomUUID() }) };
}
