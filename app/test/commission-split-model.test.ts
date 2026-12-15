import assert from "node:assert/strict";
import test from "node:test";
import {
  brokerageChoices,
  commissionSplitDraft,
  complement,
  type PartnerSplit,
  type SplitDraft,
  splitSaveBody,
} from "../src/ui/commission-split-model.ts";

const startingTier = { from_volume: "0.00", agent_share: "0.55425" };
const graduationTier = { from_volume: null, agent_share: "0.65" };
const sample: PartnerSplit = {
  user: "joe",
  partner_user: "dell",
  partner_share: "0.25375",
  brokerage: { party_id: "00000000-0000-4000-8000-000000000011", name: "Example Grove Realty" },
  tiers: [startingTier, graduationTier],
  closed_volume: "1234.50",
  next_agent_share: "0.55425",
  base_version: 7,
};

test("Displays precise percentages and saves the full plan with an unset graduation threshold", () => {
  const draft = commissionSplitDraft(sample);
  assert.equal(draft.partner, "25.375");
  assert.equal(draft.agent, "55.425");
  assert.equal(complement(draft.agent), "44.575%");
  assert.equal(draft.threshold, "");
  assert.deepEqual(splitSaveBody(sample, "dell", draft), {
    base_version: 7,
    partner_user: "dell",
    partner_share: "0.25375",
    brokerage: { party_id: sample.brokerage?.party_id },
    tiers: [
      { from_volume: "0", agent_share: "0.55425" },
      { from_volume: null, agent_share: "0.65" },
    ],
  });
});

test("Offers brokerages by party ID and sends a name for a new company", () => {
  const choices = brokerageChoices([sample, { ...sample, user: "dell" }]);
  assert.deepEqual(choices, [sample.brokerage]);
  const body = splitSaveBody(sample, "dell", {
    ...commissionSplitDraft(sample),
    brokerage: "new",
    brokerageName: " Example Elm Realty ",
  });
  assert.notEqual(typeof body, "string");
  if (typeof body !== "string") assert.deepEqual(body.brokerage, { name: "Example Elm Realty" });
});

test("Validates ranges, precision, brokerage selection and step-ups before saving", () => {
  const draft = commissionSplitDraft(sample);
  for (const edit of [
    { partner: "" },
    { partner: "50.001" },
    { partner: "25.0001" },
    { agent: "0" },
    { agent: "101" },
    { graduate: "54" },
    { threshold: "0" },
    { threshold: "5.111" },
    { threshold: "900", graduate: "" },
    { brokerage: null },
    { brokerage: "new", brokerageName: " " },
  ] satisfies Partial<SplitDraft>[]) {
    assert.equal(typeof splitSaveBody(sample, "dell", { ...draft, ...edit }), "string", JSON.stringify(edit));
  }
  assert.equal(complement(""), "—");
  assert.equal(complement("0.001"), "99.999%");
  assert.equal(complement("100"), "0%");
});

test("Keeps intermediate tiers when editing the starting split or final graduation", () => {
  const plan = {
    ...sample,
    tiers: [startingTier, { from_volume: "875.00", agent_share: "0.62" }, graduationTier],
  };
  const draft = { ...commissionSplitDraft(plan), agent: "56", threshold: "1200.50" };
  const body = splitSaveBody(plan, "dell", draft);
  assert.notEqual(typeof body, "string");
  if (typeof body !== "string") {
    assert.deepEqual(body.tiers, [
      { from_volume: "0", agent_share: "0.56" },
      { from_volume: "875.00", agent_share: "0.62" },
      { from_volume: "1200.50", agent_share: "0.65" },
    ]);
  }
  assert.equal(typeof splitSaveBody(plan, "dell", { ...draft, agent: "63" }), "string");
  assert.equal(typeof splitSaveBody(plan, "dell", { ...draft, threshold: "775" }), "string");
});
