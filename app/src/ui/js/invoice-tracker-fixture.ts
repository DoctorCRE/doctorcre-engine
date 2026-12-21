import { addDays, isCalendarDay, localToday } from "./calendar-model.ts";

export type InvoiceEntry = {
  deal_id: string | null | undefined;
  name: string;
  client_name?: string | null;
  owner: string;
  phase: string;
  lane: string;
  outcome: string;
  closed_on: string;
  invoiced_on: string | null;
  commission_id: string | null;
  gross_amount: string | null;
  status: string | null;
  base_version: number | null;
  commission_invoiced_on: string | null;
  received_on: string | null;
  due_on: string | null;
  as_of: string;
  payment_receipt_id?: string | null;
  [key: string]: unknown;
};

export type InvoiceSnapshot = {
  schema_version: "invoice-tracker.v1";
  actor: string;
  entries: InvoiceEntry[];
  observed_at: string;
  [key: string]: unknown;
};

export type InvoicePayment = {
  commission_id: string;
  base_version: number | null;
  received_on: string;
  idempotency_key: string;
};

export type InvoicePaymentReceipt = {
  ok: true;
  id: string;
  base_version: number;
  received_on: string;
};

export type InvoiceFixtureOptions = {
  actor?: string | undefined;
  entries?: readonly InvoiceEntry[] | undefined;
  today?: (() => string) | undefined;
};

export type InvoiceFixtureClient = {
  getInvoiceTracker(): Promise<InvoiceSnapshot>;
  markInvoicePaid(args: InvoicePayment): Promise<InvoicePaymentReceipt>;
};

const DEMO_NAMES = ["Harbor Renewal", "Oak Purchase", "Bay Relocation", "Cedar Expansion", "River Renewal"] as const;

export function invoiceTrackerFixture(today = localToday()): InvoiceSnapshot {
  const row = (n: number, age: number, amount: number, status = "invoiced", owner = "joe"): InvoiceEntry => ({
    deal_id: `demo-invoice-deal-${n}`,
    name: `Demo ${DEMO_NAMES[n - 1] ?? "Renewal"}`,
    client_name: `Demo Client ${n}`,
    owner,
    phase: "closed",
    lane: "territory",
    outcome: "won",
    closed_on: addDays(today, -age - 7),
    invoiced_on: addDays(today, -age),
    commission_id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    gross_amount: String(amount),
    status,
    base_version: 1,
    commission_invoiced_on: addDays(today, -age),
    received_on: status === "received" ? addDays(today, -2) : null,
    due_on: addDays(today, -age + 30),
    as_of: today,
  });
  const entries: InvoiceEntry[] = [
    row(1, 12, 12500),
    row(2, 44, 18500),
    row(3, 76, 7200, "invoiced", "dell"),
    row(4, 104, 9400),
    row(5, 18, 6500, "received"),
    {
      ...row(6, 0, 0),
      name: "Demo Meadow Renewal",
      invoiced_on: null,
      commission_id: null,
      gross_amount: null,
      status: null,
      base_version: null,
      commission_invoiced_on: null,
      received_on: null,
      due_on: null,
    },
  ];
  return { schema_version: "invoice-tracker.v1", actor: "joe", entries, observed_at: new Date().toISOString() };
}

function refusal(code: string): never {
  throw Object.assign(new Error(code), { payload: { error: code } });
}

function canonicalPaymentRequest(args: InvoicePayment): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(args)
        .filter(([key]) => key !== "idempotency_key")
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
  );
}

export function createInvoiceFixture({
  actor,
  entries,
  today = localToday,
}: InvoiceFixtureOptions = {}): InvoiceFixtureClient {
  const payload = invoiceTrackerFixture(today());
  payload.actor = actor || payload.actor;
  if (entries) payload.entries = structuredClone([...entries]);
  const receipts = new Map<string, { request: string; result: InvoicePaymentReceipt }>();
  return {
    async getInvoiceTracker() {
      return structuredClone({
        ...payload,
        entries: payload.entries.map((row) => ({ ...row, as_of: today() })),
        observed_at: new Date().toISOString(),
      });
    },
    async markInvoicePaid(args) {
      if (!args.idempotency_key) refusal("missing_idempotency_key");
      const request = canonicalPaymentRequest(args);
      const prior = receipts.get(args.idempotency_key);
      if (prior) {
        if (prior.request !== request) refusal("key_reuse");
        return structuredClone(prior.result);
      }
      const row = payload.entries.find((item) => item.commission_id === args.commission_id);
      if (!row?.commission_id) refusal("invoice_not_found");
      if (row.base_version !== args.base_version) refusal("version_conflict");
      if (row.status !== "invoiced") refusal("invoice_not_unpaid");
      if (!isCalendarDay(args.received_on)) refusal("invalid_received_on");
      if (
        (row.commission_invoiced_on !== null && args.received_on < row.commission_invoiced_on) ||
        args.received_on > today()
      ) {
        refusal("payment_date_out_of_range");
      }
      row.status = "received";
      row.received_on = args.received_on;
      row.base_version = (row.base_version ?? 0) + 1;
      const result: InvoicePaymentReceipt = {
        ok: true,
        id: row.commission_id,
        base_version: row.base_version,
        received_on: row.received_on,
      };
      receipts.set(args.idempotency_key, { request, result });
      return structuredClone(result);
    },
  };
}
