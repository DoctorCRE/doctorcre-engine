import type { InvoicePaidReceipt, InvoiceTracker } from "../../../shared/invoices.ts";
import { LEAD_WORKSPACE_VERSION, type LeadWorkspace } from "../../../shared/leads.ts";

export function hasLeadWorkspaceEnvelope(payload: unknown) {
  const version = { schema_version: LEAD_WORKSPACE_VERSION } satisfies Pick<LeadWorkspace, "schema_version">;
  return (
    payload !== null &&
    typeof payload === "object" &&
    "schema_version" in payload &&
    payload.schema_version === version.schema_version &&
    "leads" in payload &&
    Array.isArray(payload.leads)
  );
}

export function hasInvoiceTrackerEnvelope(payload: unknown) {
  const version = { schema_version: "invoice-tracker.v1" } satisfies Pick<InvoiceTracker, "schema_version">;
  return (
    payload !== null &&
    typeof payload === "object" &&
    "schema_version" in payload &&
    payload.schema_version === version.schema_version &&
    "actor" in payload &&
    typeof payload.actor === "string" &&
    "entries" in payload &&
    Array.isArray(payload.entries)
  );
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
