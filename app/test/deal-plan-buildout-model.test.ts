import assert from "node:assert/strict";
import test from "node:test";
import type { Bid } from "../../shared/buildout.ts";
import {
  allowanceText,
  answerText,
  changeOrderTotal,
  flagText,
  occupancyText,
  overageText,
  timingText,
} from "../src/ui/deal-plan-buildout-model.ts";

const bid = (overage: Bid["overage"]): Bid => ({
  file: { id: "bid", name: "Example bid.pdf" },
  contractor: null,
  readable: true,
  total_cents: 100_000,
  answers: {},
  open_trades: [],
  exclusions: [],
  overage,
});

test("an unpriced or excluded trade reads as open, never as $0", () => {
  assert.equal(answerText({ state: "open" }), "Not priced");
  assert.equal(answerText(undefined), "Not priced");
  assert.equal(answerText({ state: "excluded" }), "Excluded, not priced");
  assert.equal(answerText({ state: "priced", cents: 1_250_050 }), "$12,500.50");
  assert.equal(
    flagText({ kind: "unpriced_trades", bid: "Example bid.pdf", trades: ["HVAC", "Plumbing"] }),
    "Not priced in Example bid.pdf: HVAC, Plumbing. These stay open, never $0.",
  );
});

test("allowance words show the unit, the area and the source", () => {
  assert.equal(
    allowanceText({
      unit: "per_sf",
      per_sf_cents: 4000,
      area_sf: 2500,
      area_basis: "rentable",
      total_cents: 10_000_000,
      source: "Lease version 2",
    }),
    "$40.00 per sq ft × 2,500 rentable sq ft = $100,000.00 · Lease version 2",
  );
  assert.equal(
    allowanceText({
      unit: "per_sf",
      per_sf_cents: 4000,
      area_sf: null,
      area_basis: null,
      total_cents: null,
      source: "Accepted round 3",
    }),
    "$40.00 per sq ft · leased area not recorded · Accepted round 3",
  );
  assert.equal(
    allowanceText({ unit: "lump_sum", total_cents: 7_500_000, source: "Lease version 1" }),
    "$75,000.00 lump sum · Lease version 1",
  );
});

test("overage says when open items make it a floor", () => {
  assert.equal(
    overageText(bid({ state: "over", cents: 300_000, at_least: true })),
    "Over the allowance by at least $3,000.00",
  );
  assert.equal(
    overageText(bid({ state: "within", remaining_cents: 50_000, complete: false })),
    "Within the allowance by $500.00 before open items",
  );
});

test("delivery-based rent stays relative and occupancy reads apart from it", () => {
  assert.equal(
    timingText({ basis: "after_delivery", days: 90, source: "Lease version 2" }),
    "90 days after delivery · Lease version 2",
  );
  assert.equal(
    timingText({
      basis: "delivered",
      days: 90,
      on: "2027-04-15",
      source: "Lease version 2",
      delivery: { on: "2027-01-15", source: "Delivery notice.pdf" },
    }),
    "Apr 15, 2027, 90 days after delivery on Jan 15, 2027 · Lease version 2",
  );
  assert.equal(occupancyText({ state: "planned", on: "2027-06-01" }), "Planned move-in Jun 1, 2027");
  assert.equal(flagText({ kind: "rent_before_occupancy", days: 31 }), "Rent starts 31 days before occupancy.");
});

test("an unread change order keeps the change-order total open", () => {
  const file = (id: string) => ({ id, name: `${id}.pdf` });
  assert.equal(
    changeOrderTotal([
      { file: file("a"), cents: 250_000 },
      { file: file("b"), cents: 100_000 },
    ]),
    "Filed change orders · $3,500.00",
  );
  assert.equal(
    changeOrderTotal([
      { file: file("a"), cents: 250_000 },
      { file: file("b"), cents: null },
    ]),
    "Filed change orders · at least $2,500.00, 1 unread",
  );
  assert.equal(
    changeOrderTotal([
      { file: file("a"), cents: null },
      { file: file("b"), cents: null },
    ]),
    "Filed change orders · 2 unread",
  );
});

test("overage copy names no payer the lease does not support", () => {
  const over = flagText({ kind: "over_allowance", bid: "Example bid.pdf", cents: 300_000, at_least: false });
  assert.equal(over, "Example bid.pdf runs $3,000.00 over the allowance.");
  assert.doesNotMatch(`${over} ${overageText(bid({ state: "over", cents: 300_000, at_least: false }))}`, /tenant/i);
});
