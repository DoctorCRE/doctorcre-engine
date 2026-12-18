import type { InvoiceTracker } from "../../../../shared/invoices.ts";
import { AWAITING_INVOICE_PREFIX } from "../../../js/boot-mode.js";
import { isCalendarDay as date, localToday } from "../../../js/calendar-model.js";
import { isInvoiceBaseVersion, validateInvoiceSnapshot } from "../record-contracts.ts";

export { invoiceHref } from "../../../js/boot-mode.js";
export { isInvoiceBaseVersion };

const DAY = 86_400_000;
export const AGES: readonly string[] = ["0–30 days", "31–60 days", "61–90 days", "91+ days"];

type InvoicePayloadEntry = InvoiceTracker["entries"][number] & {
  is_national_account?: boolean | null | undefined;
  workspace_kind?: string | null | undefined;
  account_client_id?: string | null | undefined;
  [key: string]: unknown;
};

type ValidInvoicePayload = Omit<InvoiceTracker, "entries"> & {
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
  bucket: 0 | 1 | 2 | 3 | null;
  amount: number | null;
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

function invoiceAgeDays(
  status: "paid" | "unpaid" | "awaiting",
  invoiceDay: string | null,
  endDay: string | null,
): number | null {
  if (status === "awaiting" || !invoiceDay || !endDay) return null;
  return Math.max(0, Math.floor((Date.parse(endDay) - Date.parse(invoiceDay)) / DAY));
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
  const age = invoiceAgeDays(status, invoiceDay, status === "paid" ? row.received_on : today);
  return {
    ...row,
    key: invoiceKey(row),
    invoiceDay,
    status,
    age,
    bucket: invoiceBucket(age),
    amount: row.gross_amount === null ? null : Number(row.gross_amount),
    national: nationalAccount(row),
    splitLabel: splitLabel(payload, row),
    overdue: status === "unpaid" && row.due_on !== null && row.due_on < today,
    canMarkPaid: status === "unpaid" && Boolean(row.commission_id),
  };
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
        (b.age ?? -1) - (a.age ?? -1) ||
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

export const invoiceDate = (value: string | null | undefined): string =>
  value
    ? new Date(`${value}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
    : "—";
