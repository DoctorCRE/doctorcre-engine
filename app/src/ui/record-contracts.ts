export { renderBillingReview } from "./billing-review.ts";

import type { InvoicePaidReceipt, InvoiceTracker } from "../../../shared/invoices.ts";
import { LEAD_WORKSPACE_VERSION, type LeadWorkspace, type NextLeadWorkspaceRow } from "../../../shared/leads.ts";

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const optionalText = (value: unknown) => value == null || typeof value === "string";

export function requireLeadProjection(condition: unknown, field?: string): asserts condition {
  if (!condition) throw Object.assign(new Error("Leads update unavailable"), { code: "invalid_projection", field });
}

type LeadRow = LeadWorkspace["leads"][number] & Partial<NextLeadWorkspaceRow>;
const leadText = [
  "registry_ref",
  "party_id",
  "doctor_name",
  "practice_name",
  "entity_name",
  "name",
  "owner",
  "city",
  "state",
  "specialty",
] as const satisfies (keyof LeadRow)[];
const leadFlags = [
  "is_client",
  "linked_client",
  "is_deal",
  "do_not_contact",
  "new_from_email",
] as const satisfies (keyof LeadRow)[];

export function validateLeadRow(value: unknown, parseTiming?: (value: unknown) => unknown) {
  const check: typeof requireLeadProjection = requireLeadProjection;
  check(record(value) && text(value.id), "id");
  const { id, stage, suppressed, market, score, possible_clients, last_stage_move, opportunity_timing } = value;
  check(text(stage), "stage");
  check(typeof suppressed === "boolean", "suppressed");
  const core = { id, stage, suppressed } satisfies Pick<LeadRow, "id" | "stage" | "suppressed">;
  for (const key of [...leadText, "vertical", "plan_type"]) check(optionalText(value[key]), key);
  check(market == null || (record(market) && text(market.id) && text(market.name)), "market");
  for (const key of [...leadFlags, "is_past_client"]) check(value[key] == null || typeof value[key] === "boolean", key);
  check(
    score == null || ((typeof score === "string" || typeof score === "number") && Number.isFinite(Number(score))),
    "score",
  );
  check(
    Array.isArray(possible_clients) &&
      possible_clients.every((match) => record(match) && text(match.client_id) && text(match.name)),
    "possible_clients",
  );
  check(last_stage_move == null || record(last_stage_move), "last_stage_move");
  if (opportunity_timing !== undefined && parseTiming) {
    try {
      parseTiming(opportunity_timing);
    } catch (error) {
      if (record(error)) Object.assign(error, { field: "opportunity_timing" });
      throw error;
    }
  }
  return { ...value, ...core };
}

export function readLeadWorkspace(
  payload: unknown,
  timestamp: (value: unknown) => unknown,
  parseTiming?: (value: unknown) => unknown,
) {
  requireLeadProjection(record(payload));
  const { schema_version, generated_at, leads, left_out } = payload;
  requireLeadProjection(
    schema_version === LEAD_WORKSPACE_VERSION &&
      typeof generated_at === "string" &&
      timestamp(generated_at) !== null &&
      Array.isArray(leads),
  );
  const envelope = { schema_version, generated_at, leads } satisfies Pick<
    LeadWorkspace,
    "schema_version" | "generated_at" | "leads"
  >;
  const failedFields = new Set();
  const kept = envelope.leads.flatMap((lead) => {
    try {
      return [validateLeadRow(lead, parseTiming)];
    } catch (error) {
      if (!record(error) || error.code !== "invalid_projection") throw error;
      failedFields.add(error.field);
      return [];
    }
  });
  requireLeadProjection(!envelope.leads.length || kept.length > 0);
  requireLeadProjection(new Set(kept.map((lead) => lead.id)).size === kept.length);
  if (kept.length === envelope.leads.length) return { ...payload, ...envelope };
  console.error(
    `Leads: ${envelope.leads.length - kept.length} left out; unreadable field: ${[...failedFields].join(", ")}`,
  );
  return {
    ...payload,
    ...envelope,
    leads: kept,
    left_out: (typeof left_out === "number" ? left_out : 0) + envelope.leads.length - kept.length,
  };
}

type InvoiceEntry = InvoiceTracker["entries"][number];
const invoiceDates = [
  "closed_on",
  "invoiced_on",
  "commission_invoiced_on",
  "received_on",
  "due_on",
] as const satisfies (keyof InvoiceEntry)[];
const invoiceLabels = ["owner", "lane", "outcome"] as const satisfies (keyof InvoiceEntry)[];

const money = (value: string | number) => /^\d+(\.\d{1,2})?$/.test(String(value)) && Number.isFinite(Number(value));

export function isInvoiceBaseVersion(value: unknown) {
  return value === null || (typeof value === "number" && Number.isInteger(value) && value > 0);
}

export function validateInvoiceSnapshot(
  payload: unknown,
  date: (value: unknown) => boolean,
  invoiceKey: (row: Pick<InvoiceEntry, "commission_id" | "deal_id">) => string,
) {
  if (!record(payload)) return false;
  const { schema_version, actor, observed_at, entries } = payload;
  if (
    schema_version !== "invoice-tracker.v1" ||
    typeof actor !== "string" ||
    typeof observed_at !== "string" ||
    !Number.isFinite(Date.parse(observed_at)) ||
    !Array.isArray(entries)
  )
    return false;
  const snapshot = { schema_version, actor, observed_at, entries } satisfies InvoiceTracker;
  const ids = new Set<string>();
  return snapshot.entries.every((value: unknown) => {
    if (!record(value)) return false;
    const { deal_id, name, as_of, commission_id, status, base_version, gross_amount, received_on } = value;
    const commission_invoiced_on = value["commission_invoiced_on" satisfies keyof InvoiceEntry];
    if (
      typeof deal_id !== "string" ||
      !deal_id ||
      typeof name !== "string" ||
      !invoiceDates.every((key) => value[key] === null || date(value[key])) ||
      !date(as_of) ||
      !invoiceLabels.every((key) => value[key] === null || typeof value[key] === "string")
    )
      return false;
    if (
      commission_id !== null &&
      (typeof commission_id !== "string" ||
        !commission_id ||
        (status !== "expected" && status !== "invoiced" && status !== "received") ||
        !isInvoiceBaseVersion(base_version))
    )
      return false;
    if (
      gross_amount !== null &&
      !((typeof gross_amount === "number" || typeof gross_amount === "string") && money(gross_amount))
    )
      return false;
    const suggested = value["suggested_amount" satisfies keyof InvoiceEntry];
    if (suggested != null && !(typeof suggested === "string" && money(suggested) && Number(suggested) > 0))
      return false;
    if (
      status === "received" &&
      (typeof received_on !== "string" ||
        typeof commission_invoiced_on !== "string" ||
        !date(received_on) ||
        !date(commission_invoiced_on) ||
        received_on < commission_invoiced_on)
    )
      return false;
    if (status === "invoiced" && !date(commission_invoiced_on)) return false;
    const key = invoiceKey({ deal_id, commission_id });
    if (ids.has(key)) return false;
    ids.add(key);
    return true;
  });
}

type ConfirmedInvoicePayment = Omit<InvoicePaidReceipt, "base_version"> & { base_version: number };

export function readInvoicePayment(value: unknown): ConfirmedInvoicePayment | null {
  if (
    !value ||
    typeof value !== "object" ||
    !("engine_receipt" in value) ||
    value.engine_receipt !== true ||
    !("ok" in value) ||
    value.ok !== true ||
    !("id" in value) ||
    typeof value.id !== "string" ||
    !("received_on" in value) ||
    typeof value.received_on !== "string" ||
    !("base_version" in value) ||
    typeof value.base_version !== "number" ||
    !Number.isSafeInteger(value.base_version) ||
    value.base_version <= 0
  )
    return null;
  const { ok, id, received_on, base_version } = value;
  return { ok, id, received_on, base_version };
}
