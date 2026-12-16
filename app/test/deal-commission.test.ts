import assert from "node:assert/strict";
import test from "node:test";
import { commissionCard, commissionSave } from "../src/ui/deal-commission.ts";

const commission = {
  base_version: 7,
  gross: null,
  expected: "8000.00",
  fee_rate: null,
  closing_share: null,
  agent_share: null,
};
const savedCommission = { ...commission, shares: [] };
const fields = { gross: "", expected: "8000.00", feeRate: "", partner: "", brokerage: "" };
const closer = { kind: "closing_user", name: "Joe Example", party_id: "a", share: "0.4125", amount: "3300.00" };

test("the estimate shows calculated parts without filling overrides", () => {
  const card = commissionCard(savedCommission, [
    closer,
    { kind: "referral", name: "Example Referrals", party_id: "b", share: "0.1", amount: "800.00" },
  ]);
  assert.equal(card.basis, "$8,000.00 (estimate)");
  assert.equal(card.partner, "");
  assert.equal(card.brokerage, "");
  assert.deepEqual(
    card.rows.map((row) => [row.name, row.percent, row.amount]),
    [
      ["Joe", "41.25%", "$3,300.00"],
      ["Example Referrals", "10%", "$800.00"],
    ],
  );
  assert.deepEqual(commissionSave(null, { ...fields, gross: "125", expected: "" }), {
    ...commission,
    expected: null,
    base_version: null,
    gross: "125",
  });
});

test("gross wins and saved overrides round trip independently of the split", () => {
  const saved = { ...commission, gross: "1200.00", closing_share: "0.75000", agent_share: "0.55123" };
  const card = commissionCard({ ...saved, shares: [] }, []);
  assert.equal(card.basis, "$1,200.00 gross");
  assert.equal(card.partner, "25");
  assert.equal(card.brokerage, "44.877");
  assert.deepEqual(
    commissionSave({ ...saved, shares: [] }, { ...fields, partner: card.partner, brokerage: card.brokerage }),
    { ...saved, gross: null },
  );
  assert.deepEqual(commissionSave({ ...saved, shares: [] }, { ...fields, gross: "9000" }), {
    ...commission,
    gross: "9000",
  });
});

test("a missing amount alone is not an outside share conflict", () => {
  assert.equal(commissionCard(savedCommission, [{ ...closer, amount: null }]).warning, null);
  const conflict = commissionCard(savedCommission, [{ ...closer, share: null, amount: null }]);
  assert.equal(conflict.warning, "Outside shares leave less than the partner's share");
  assert.equal(conflict.rows[0]?.amount, "—");
  assert.equal(conflict.rows[0]?.percent, "—");
});

test("fee and outside percentages save as fractions independently of the partner override", () => {
  const saved = { ...savedCommission, fee_rate: "0.04000" };
  assert.equal(commissionCard(saved, []).feeRate, "4% fee rate");
  assert.deepEqual(
    commissionSave(saved, { ...fields, expected: "", feeRate: "4", partner: "25" }, [
      { party_id: "b", kind: "referral", share: "12.345" },
    ]),
    {
      ...commission,
      fee_rate: "0.04000",
      expected: null,
      closing_share: "0.75000",
      shares: [{ party_id: "b", kind: "referral", share: "0.12345" }],
    },
  );
  assert.deepEqual(commissionSave(saved, fields, []), { ...commission, shares: [] });
});
