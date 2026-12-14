import assert from "node:assert/strict";
import test from "node:test";
import {
  buildClientSummary,
  buildCoachingNotes,
  buildCounterDraft,
  buildNegotiationGrid,
  type NegotiationRound,
} from "../../shared/negotiation.ts";

const PROP_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROP_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const LOI = "33333333-3333-4333-8333-333333333333";
const TODAY = "2026-12-14";
const labels = new Map([
  [PROP_A, "Example Medical Center Suite 100"],
  [PROP_B, "Sample Plaza Suite 200"],
]);
const documentNames = new Map([[LOI, "Sample LOI"]]);

function round(fields: Partial<NegotiationRound> & Pick<NegotiationRound, "round" | "from_role">): NegotiationRound {
  return {
    id: `00000000-0000-4000-8000-${String(fields.round).padStart(12, "0")}`,
    property_id: PROP_A,
    status: "open",
    expires_on: null,
    rent_per_sf_yr: null,
    nnn_per_sf_yr: null,
    term_months: null,
    ti_per_sf: null,
    free_rent_months: null,
    escalation_pct: null,
    other_terms: null,
    documents: [],
    claims: [],
    ...fields,
  };
}

const firstQuote = round({
  round: 1,
  from_role: "listing_agent",
  status: "countered",
  rent_per_sf_yr: 30,
  term_months: 84,
  expires_on: "2026-12-01",
  other_terms: "Landlord may relocate tenant; Personal guaranty required",
  documents: [{ document_id: LOI, version: 1 }],
});
const counter = round({
  round: 2,
  from_role: "client",
  status: "countered",
  rent_per_sf_yr: 26,
  term_months: 60,
  ti_per_sf: 40,
  expires_on: "2026-12-20",
  other_terms: "Exclusive use for dental; No relocation\nTwo 5-year renewal options",
});
const latestQuote = round({
  round: 3,
  from_role: "listing_agent",
  rent_per_sf_yr: 28.5,
  term_months: 72,
  ti_per_sf: 25,
  expires_on: "2026-12-22",
  other_terms:
    "Landlord may relocate tenant with 90 days notice; Two 5-year renewal options; Personal guaranty capped at 12 months; ",
  documents: [{ document_id: LOI, version: 2 }],
  claims: [
    {
      claim_type: "finality",
      claim_type_label: "Best and final",
      floor_rent_per_sf_yr: 27.75,
      quote: "Twenty-seven seventy-five is as low as ownership goes.",
      note: null,
    },
  ],
});
const otherProperty = round({
  round: 4,
  property_id: PROP_B,
  from_role: "landlord",
  rent_per_sf_yr: 22.75,
  term_months: 60,
  expires_on: "2026-12-18",
  other_terms: "Free reserved parking",
});
const modeled = {
  property_id: PROP_A,
  based_on_round: 3,
  rent_per_sf_yr: 27.25,
  nnn_per_sf_yr: null,
  term_months: 60,
  ti_per_sf: 35,
  free_rent_months: 2,
  escalation_pct: 2.5,
};

const grid = () =>
  buildNegotiationGrid({
    rounds: [latestQuote, otherProperty, firstQuote, counter],
    modeled,
    propertyLabels: labels,
    today: TODAY,
  });
const propertyA = () => {
  const found = grid().properties.find((property) => property.propertyId === PROP_A);
  if (!found) throw Error("Missing property A");
  return found;
};

test("a superseded quote drops out of active comparison but stays in history", () => {
  const property = propertyA();
  assert.equal(property.positions.quoted?.round, 3);
  assert.deepEqual(property.economics.find((row) => row.term === "rent_per_sf_yr")?.values, {
    quoted: 28.5,
    countered: 26,
    modeled: 27.25,
    agreed: null,
  });
  assert.deepEqual(property.history, [{ round: 1, state: "quoted", reason: "Superseded by Round 3" }]);
  const texts = [buildClientSummary(property, { documentNames }), buildCounterDraft(property, { documentNames }).body];
  for (const text of texts) {
    assert.doesNotMatch(text, /\$30\.00/);
    assert.doesNotMatch(text, /Round 1\b/);
  }
  assert.match(texts[0] ?? "", /Round 3 \(Sample LOI v2\)/);
});

test("a second active property informs coaching but never the client summary or counter draft", () => {
  const property = propertyA();
  const coaching = buildCoachingNotes(grid(), PROP_A);
  assert.match(coaching, /Sample Plaza Suite 200/);
  assert.match(coaching, /\$22\.75\/SF\/yr/);
  assert.match(coaching, /Twenty-seven seventy-five/);
  assert.match(
    coaching,
    /Gaps:\n- Base rent: their quote \$28\.50\/SF\/yr · our counter \$26\.00\/SF\/yr · modeled \$27\.25\/SF\/yr/,
  );
  assert.equal(grid().properties[1]?.positions.modeled, undefined);
  const draft = buildCounterDraft(property, { documentNames });
  const outward = [buildClientSummary(property, { documentNames }), draft.subject, draft.body];
  for (const text of outward) {
    assert.doesNotMatch(text, /Sample Plaza/);
    assert.doesNotMatch(text, /22\.75/);
    assert.doesNotMatch(text, /parking/i);
    assert.doesNotMatch(text, /Twenty-seven seventy-five|27\.75|Best and final/);
    assert.doesNotMatch(text, /coach|leverage|alternative/i);
    assert.ok(!text.includes(PROP_B));
  }
});

test("quoted, countered, modeled and agreed stay isolated with nonfinancial terms and next expiry", () => {
  const property = propertyA();
  assert.deepEqual(
    Object.fromEntries(Object.entries(property.positions).map(([state, position]) => [state, position?.round])),
    { quoted: 3, countered: 2, modeled: 3 },
  );
  assert.equal(property.positions.modeled?.documents.length, 0);
  assert.deepEqual(property.positions.quoted?.documents, [{ document_id: LOI, version: 2 }]);
  const clause = (topic: string) => property.clauses.find((row) => row.topic === topic);
  assert.deepEqual(clause("relocation"), {
    topic: "relocation",
    label: "Relocation",
    protection: true,
    status: "redline",
    values: { quoted: "Landlord may relocate tenant with 90 days notice", countered: "No relocation", agreed: null },
  });
  assert.equal(clause("renewal")?.status, "aligned");
  assert.ok(property.clauses.every((row) => row.label.trim() !== ""));
  assert.equal(clause("exclusive")?.status, "requested");
  assert.equal(clause("guaranty")?.status, "offered");
  assert.equal(clause("guaranty")?.protection, false);
  assert.deepEqual(property.nextExpiry, { on: "2026-12-20", round: 2, state: "countered" });

  const draft = buildCounterDraft(property, { documentNames });
  assert.match(draft.body, /Base rent: \$27\.25\/SF\/yr/);
  assert.match(draft.body, /Relocation: No relocation/);
  assert.match(draft.body, /Exclusive use for dental/);
  assert.match(draft.body, /Round 3 \(Sample LOI v2\)/);
  const summary = buildClientSummary(property, { documentNames });
  assert.match(summary, /Open requests:\n- Exclusive use: Exclusive use for dental/);
  assert.match(summary, /Protections:/);
  assert.match(summary, /Next expiry: Dec 20, 2026 \(Round 2\)/);
  assert.doesNotMatch(summary, /27\.25/);

  const agreedGrid = buildNegotiationGrid({
    rounds: [firstQuote, { ...counter, status: "accepted" }, otherProperty],
    modeled: null,
    propertyLabels: labels,
    today: TODAY,
  });
  const agreed = agreedGrid.properties[0];
  assert.deepEqual(Object.keys(agreed?.positions ?? {}), ["agreed"]);
  assert.equal(agreed?.positions.agreed?.round, 2);
  assert.deepEqual(agreed?.history, [{ round: 1, state: "quoted", reason: "Closed by agreed Round 2" }]);
  assert.equal(agreed?.nextExpiry, null);
  assert.ok(agreed?.clauses.every((row) => row.status === "agreed"));
});

test("withdrawn and expired rounds leave the active columns", () => {
  const property = buildNegotiationGrid({
    rounds: [firstQuote, { ...latestQuote, status: "withdrawn" }, { ...counter, expires_on: "2026-12-10" }],
    modeled: null,
    propertyLabels: labels,
    today: TODAY,
  }).properties[0];
  assert.equal(property?.positions.quoted?.round, 1);
  assert.deepEqual(property?.history, [{ round: 3, state: "quoted", reason: "Withdrawn" }]);
  assert.equal(property?.nextExpiry, null);
});

test("no option is selected automatically", () => {
  const result = grid();
  assert.deepEqual(
    result.properties.map((property) => property.propertyId),
    [PROP_A, PROP_B],
  );
  const keys = JSON.stringify(result);
  assert.doesNotMatch(keys, /winner|recommend|preferred|selected|best_option|score/i);
  const coaching = buildCoachingNotes(result, PROP_A);
  assert.match(coaching, /Joe or Dell decides/);
  assert.doesNotMatch(coaching, /recommend|should (accept|choose|pick)|winner/i);
});
