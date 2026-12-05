import type { JsonValue } from "e2e";

/** Synthetic invoice trackers for the Invoices spatial suite: a quiet month, an ordinary one and a heavy year. */
const today = "2026-12-03";
const day = (offset: number) =>
  new Date(Date.parse(`${today}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
const owners = ["joe", "dell"];
const names = [
  "Demo Harbor Renewal",
  "Demo Oak Purchase",
  "Demo Bay Relocation",
  "Demo Cedar Expansion",
  "Demo River Renewal",
  "Demo Meadow Family Dentistry Relocation and Second Location Build-Out",
];

type Entry = Record<string, JsonValue>;

/** One payment: unpaid when `paidAfter` is absent, paid that many days after its invoice. */
function payment(n: number, age: number, amount: string | null, paidAfter?: number): Entry {
  const invoiced = day(-age);
  return {
    deal_id: `demo-invoice-spatial-${n}`,
    name: `${names[n % names.length]} ${n}`,
    owner: owners[n % owners.length] ?? "joe",
    phase: "closed",
    lane: "territory",
    outcome: "won",
    closed_on: day(-age - 7),
    invoiced_on: invoiced,
    commission_id: `00000000-0000-4000-a000-${String(n).padStart(12, "0")}`,
    gross_amount: amount,
    status: paidAfter === undefined ? "invoiced" : "received",
    base_version: 1,
    commission_invoiced_on: invoiced,
    received_on: paidAfter === undefined ? null : day(-age + paidAfter),
    due_on: day(-age + 30),
    as_of: today,
  };
}

/** A closed deal with no recorded payment yet. */
function awaiting(n: number): Entry {
  return {
    ...payment(n, 0, null),
    commission_id: null,
    status: null,
    base_version: null,
    invoiced_on: null,
    commission_invoiced_on: null,
    due_on: null,
  };
}

const tracker = (entries: Entry[]): JsonValue => ({
  schema_version: "invoice-tracker.v1",
  actor: "joe",
  entries,
  observed_at: `${today}T16:00:00.000Z`,
});

export const sparseInvoices = tracker([payment(1, 12, "12500.00"), awaiting(2)]);

export const populatedInvoices = tracker([
  payment(1, 12, "12500.00"),
  payment(2, 44, "18500.00"),
  payment(3, 76, "7200.00"),
  payment(4, 104, null),
  payment(5, 18, "6500.00", 16),
  awaiting(6),
  awaiting(7),
  payment(8, 33, "999999999.99"),
  payment(9, 61, "4100.00", 40),
  payment(10, 95, "22000.00"),
]);

/** A year of closings: every age range, unknown amounts, paid history and long deal names. */
export const heavyInvoices = tracker(
  Array.from({ length: 72 }, (_, index) => {
    const n = index + 1;
    if (n % 9 === 0) return awaiting(n);
    const age = (n * 23) % 150;
    const amount = n % 7 === 0 ? null : `${1000 + n * 275}.00`;
    return n % 4 === 0 ? payment(n, age, amount, Math.min(age, 20)) : payment(n, age, amount);
  }),
);
