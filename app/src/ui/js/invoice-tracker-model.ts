import type { InvoiceTracker } from "../../../../shared/invoices.ts";
import { isInvoiceBaseVersion, validateInvoiceSnapshot } from "../record-contracts.ts";
import { AWAITING_INVOICE_PREFIX } from "./boot-mode.ts";
import { isCalendarDay as date, localToday } from "./calendar-model.ts";

export { invoiceHref } from "./boot-mode.ts";
export { isInvoiceBaseVersion };

const DAY = 86_400_000;
export const AGES: readonly string[] = ["0–30 days", "31–60 days", "61–90 days", "91+ days"];

type InvoicePayloadEntry = InvoiceTracker["entries"][number] & {
  is_national_account?: boolean | null | undefined;
  workspace_kind?: string | null | undefined;
  account_client_id?: string | null | undefined;
  [key: string]: unknown;
};

export type ValidInvoicePayload = Omit<InvoiceTracker, "entries"> & {
  entries: InvoicePayloadEntry[];
  your_take_by_deal?: Record<string, number | null | undefined> | undefined;
  invoice_status_by_deal?: Record<string, { allocation?: string | null | undefined } | undefined> | undefined;
  [key: string]: unknown;
};

export type ProjectedInvoice = InvoicePayloadEntry & {
  key: string;
  invoiceDay: string | null;
  status: "paid" | "unpaid" | "awaiting";
  age: number | null;
  closingAge: number | null;
  bucket: 0 | 1 | 2 | 3 | null;
  amount: number | null;
  dealCommission: number | null;
  suggestedAmount: number | null;
  national: boolean;
  splitLabel: string;
  overdue: boolean;
  canMarkPaid: boolean;
};

export type InvoiceBucketSummary = {
  label: string;
  index: number;
  count: number;
  unknown: number;
  amount: number;
};

export type InvoiceSummary = {
  unpaid: number;
  owed: number;
  unknown: number;
  awaiting: number;
  paid: number;
  buckets: InvoiceBucketSummary[];
};

const invoiceKey = (row: { commission_id?: unknown; deal_id?: unknown }): string =>
  typeof row.commission_id === "string" && row.commission_id
    ? row.commission_id
    : `${AWAITING_INVOICE_PREFIX}${String(row.deal_id ?? "")}`;

export function validInvoiceTracker(payload: unknown): payload is ValidInvoicePayload {
  return validateInvoiceSnapshot(payload, date, invoiceKey);
}

function splitLabel(payload: ValidInvoicePayload, row: InvoicePayloadEntry): string {
  const dealId = row.deal_id;
  if (!dealId) return "";
  const take = payload.your_take_by_deal?.[dealId];
  if (take != null) return `Your take ${invoiceMoney(take)} (deal)`;
  const pending = take === null || payload.invoice_status_by_deal?.[dealId]?.allocation === "pending";
  return row.commission_id && pending ? "Split pending" : "";
}

export const daysPastDue = (row: Pick<InvoiceTracker["entries"][number], "due_on">, today: string): number | null =>
  row.due_on ? Math.floor((Date.parse(today) - Date.parse(row.due_on)) / DAY) : null;

export function invoiceInstallmentVersion(
  rows: readonly { deal_id: string; commission_id: string | null; base_version: number | null }[],
  deal: string,
): number | null {
  return rows.reduce<number | null>(
    (version, row) =>
      row.deal_id === deal && row.commission_id && row.base_version !== null && row.base_version > (version ?? 0)
        ? row.base_version
        : version,
    null,
  );
}

// The Engine's flag decides; until it arrives, the deal's own national-account marks do, as on Deals.
const nationalAccount = (row: InvoicePayloadEntry): boolean =>
  typeof row.is_national_account === "boolean"
    ? row.is_national_account
    : row.workspace_kind === "national_account" || Boolean(row.account_client_id);

function invoiceStatus(row: InvoicePayloadEntry, invoiceDay: string | null): "paid" | "unpaid" | "awaiting" {
  if (row.status === "received") return "paid";
  if (invoiceDay && row.status !== "expected") return "unpaid";
  return "awaiting";
}

function daysBetween(start: string | null, end: string | null): number | null {
  if (!start || !end) return null;
  return Math.max(0, Math.floor((Date.parse(end) - Date.parse(start)) / DAY));
}

function invoiceBucket(age: number | null): 0 | 1 | 2 | 3 | null {
  if (age === null) return null;
  if (age > 90) return 3;
  if (age > 60) return 2;
  if (age > 30) return 1;
  return 0;
}

function projectInvoiceRow(payload: ValidInvoicePayload, row: InvoicePayloadEntry, today: string): ProjectedInvoice {
  const invoiceDay = row.commission_id ? row.commission_invoiced_on : row.invoiced_on;
  const status = invoiceStatus(row, invoiceDay);
  const age = status === "awaiting" ? null : daysBetween(invoiceDay, status === "paid" ? row.received_on : today);
  return {
    ...row,
    key: invoiceKey(row),
    invoiceDay,
    status,
    age,
    closingAge: status === "awaiting" ? daysBetween(row.closed_on, today) : null,
    bucket: invoiceBucket(age),
    amount: row.gross_amount === null ? null : Number(row.gross_amount),
    dealCommission:
      typeof row.deal_commission === "string" && /^\d+(\.\d{1,2})?$/.test(row.deal_commission)
        ? Number(row.deal_commission)
        : null,
    suggestedAmount: row.suggested_amount == null ? null : Number(row.suggested_amount),
    national: nationalAccount(row),
    splitLabel: splitLabel(payload, row),
    overdue: status === "unpaid" && row.due_on !== null && row.due_on < today,
    canMarkPaid: status === "unpaid" && Boolean(row.commission_id),
  };
}

function awaitingPriority(row: ProjectedInvoice): number {
  if (row.status !== "awaiting") return 0;
  return row.closed_on || row.dealCommission !== null ? 1 : 2;
}

// One projection decides status, invoice age and Home attention. Client-benefit
// values are deliberately outside this contract, including unknown amounts.
export function projectInvoices(
  payload: unknown,
  { today = localToday(), scope = "team" }: { today?: string | undefined; scope?: string | undefined } = {},
): ProjectedInvoice[] | null {
  if (!validInvoiceTracker(payload) || !date(today)) return null;
  return payload.entries
    .filter((row) => scope !== "mine" || row.owner === payload.actor)
    .map((row) => projectInvoiceRow(payload, row, today))
    .sort(
      (a, b) =>
        Number(b.overdue) - Number(a.overdue) ||
        Number(b.status === "unpaid") - Number(a.status === "unpaid") ||
        (b.age ?? -1) - (a.age ?? -1) ||
        awaitingPriority(a) - awaitingPriority(b) ||
        (a.status === "awaiting" && b.status === "awaiting"
          ? (b.closed_on ?? "").localeCompare(a.closed_on ?? "")
          : 0) ||
        (a.name ?? "").localeCompare(b.name ?? "") ||
        a.key.localeCompare(b.key),
    );
}

export function invoiceSummary(rows: readonly ProjectedInvoice[]): InvoiceSummary {
  const unpaid = rows.filter((row) => row.status === "unpaid");
  return {
    unpaid: unpaid.length,
    owed: unpaid.reduce((sum, row) => sum + (row.amount ?? 0), 0),
    unknown: unpaid.filter((row) => row.amount === null).length,
    awaiting: rows.filter((row) => row.status === "awaiting").length,
    paid: rows.filter((row) => row.status === "paid").length,
    buckets: AGES.map((label, index) => {
      const entries = unpaid.filter((row) => row.bucket === index);
      return {
        label,
        index,
        count: entries.length,
        unknown: entries.filter((row) => row.amount === null).length,
        amount: entries.reduce((sum, row) => sum + (row.amount ?? 0), 0),
      };
    }),
  };
}

export const invoiceMoney = (value: number | null): string =>
  value === null
    ? "—"
    : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(value);

export const dayCount = (days: number): string => `${days} ${days === 1 ? "day" : "days"}`;

type DocSuggestion = { label: string; question: string };

export function invoiceDocPrompts(row: ProjectedInvoice, installment: number | null) {
  const invoice = installment ? `installment ${installment} invoice` : "invoice";
  const missing = row.status === "unpaid" && row.amount === null;
  const opened =
    missing && row.invoiceDay && row.age !== null
      ? `, invoiced ${invoiceDate(row.invoiceDay)}, ${dayCount(row.age)} open`
      : "";
  const status = row.status === "awaiting" ? "awaiting invoice" : row.status;
  const subject = `the ${invoice}${row.amount === null ? "" : ` for ${invoiceMoney(row.amount)}`}${row.due_on ? ` due ${invoiceDate(row.due_on)}` : ""} (${status}${opened})`;
  const shown = row.suggestedAmount === null ? "" : ` The deal commission shows ${invoiceMoney(row.suggestedAmount)}.`;
  const reminder = missing
    ? `The amount for ${subject} is not recorded. Check the deal's commission terms, filed documents and emails to confirm it.${shown} Help me record the installment, then draft a payment reminder.`
    : `Draft a payment reminder for ${subject}.`;
  const history = {
    label: "Check payment history",
    question: `Find evidence for ${subject}. Which dates and payments are confirmed?`,
  };
  const suggestions: DocSuggestion[] =
    row.status === "awaiting"
      ? [{ label: "Check missing details", question: `What do we still need before sending ${subject}?` }]
      : missing
        ? [{ label: "Find amount & draft reminder", question: reminder }, history]
        : row.status === "unpaid"
          ? [history, { label: "Draft a reminder", question: reminder }]
          : [history];
  return { subject, reminder, suggestions };
}

export const invoiceDate = (value: string | null | undefined): string =>
  value
    ? new Date(`${value}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
    : "—";
