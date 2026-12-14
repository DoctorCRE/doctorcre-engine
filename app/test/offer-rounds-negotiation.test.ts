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
  offer_id: latestQuote.id,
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
  for (const text of outward(property)) {
    assert.doesNotMatch(text, /\$30\.00/);
    assert.doesNotMatch(text, /Round 1\b/);
    assert.match(text, /Round 3 \(document v2\)/);
  }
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
  for (const text of outward(property)) {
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
    canonical: true,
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

  const draft = buildCounterDraft(property)?.body ?? "";
  assert.match(draft, /Round 3 \(document v2\)/);
  assert.match(draft, /Proposed terms:\n- Base rent: \$27\.25\/SF\/yr/);
  assert.match(
    draft,
    /Other terms, as set out in our Round 2:\n- Relocation \(protection\): redline\n- Renewal option \(protection\): same both sides\n- Exclusive use \(protection\): open request\n/,
  );
  assert.doesNotMatch(draft, /guaranty/i);
  const summary = buildClientSummary(property);
  assert.match(summary, /- Personal guaranty: their term/);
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

const modeledOn = (offer: NegotiationRound, rent: number) => ({
  offer_id: offer.id,
  property_id: offer.property_id,
  based_on_round: offer.round,
  rent_per_sf_yr: rent,
  nnn_per_sf_yr: null,
  term_months: offer.term_months,
  ti_per_sf: null,
  free_rent_months: null,
  escalation_pct: null,
});
const only = (rounds: readonly NegotiationRound[], modeledTerms: ReturnType<typeof modeledOn> | null = null) => {
  const found = buildNegotiationGrid({ rounds, modeled: modeledTerms, propertyLabels: labels, today: TODAY })
    .properties[0];
  if (!found) throw Error("Missing property");
  return found;
};
const outward = (property: ReturnType<typeof only>) => {
  const draft = buildCounterDraft(property);
  return [buildClientSummary(property), draft ? `${draft.subject}\n${draft.body}` : ""];
};

test("free-text remarks inside known and unknown clauses stay out of the client summary and counter draft", () => {
  const property = only([
    latestQuote,
    {
      ...counter,
      other_terms:
        "No relocation, match Site B Example Owner at $22.75; Match Site B, Example Owner at $22.75\nExclusive use for dental",
    },
  ]);
  assert.equal(property.clauses.find((row) => row.topic === "relocation")?.status, "redline");
  for (const text of outward(property)) {
    assert.doesNotMatch(text, /Site B|Example Owner|22\.75|dental|No relocation|90 days/);
    assert.match(text, /Relocation/);
    assert.match(text, /Exclusive use/);
  }
  assert.match(
    buildCoachingNotes(
      buildNegotiationGrid({ rounds: [latestQuote, counter], modeled: null, propertyLabels: labels, today: TODAY }),
      PROP_A,
    ),
    /Partner coaching/,
  );
});

test("a free-text property label stays on the partner's screen, never in the client summary or counter draft", () => {
  const leaky = "backup to Site B at $22.75";
  const grid = buildNegotiationGrid({
    rounds: [latestQuote, counter],
    modeled: null,
    propertyLabels: new Map([[PROP_A, leaky]]),
    today: TODAY,
  });
  const property = grid.properties[0];
  if (!property) throw Error("Missing property");
  assert.equal(property.label, leaky);
  const [summary = "", draft = ""] = outward(property);
  for (const text of [summary, draft]) assert.doesNotMatch(text, /Site B|backup|22\.75/);
  assert.match(summary, /^Negotiation summary\nTheir quote: Round 3/);
  assert.match(draft, /^Proposed counter \(response to Round 3\)\n/);
  assert.match(draft, /In response to Round 3 \(document v2\), here is our proposal\./);
  assert.match(
    buildCoachingNotes(grid, PROP_A),
    /Partner coaching \(internal, never send\): backup to Site B at \$22\.75/,
  );
});

test("a model from a superseded, withdrawn, rejected or agreed round never joins the grid or counter draft", () => {
  const active = only([firstQuote, counter, latestQuote], modeledOn(latestQuote, 27.25));
  assert.equal(active.positions.modeled?.round, 3);
  const retired = [
    { modeledRent: /\$30\.00/, property: only([firstQuote, counter, latestQuote], modeledOn(firstQuote, 30)) },
    {
      modeledRent: /27\.25/,
      property: only(
        [
          firstQuote,
          counter,
          { ...latestQuote, status: "withdrawn" },
          round({ round: 4, from_role: "listing_agent", rent_per_sf_yr: 29 }),
        ],
        modeledOn(latestQuote, 27.25),
      ),
    },
    {
      modeledRent: /27\.25/,
      property: only([firstQuote, counter, { ...latestQuote, status: "rejected" }], modeledOn(latestQuote, 27.25)),
    },
    {
      modeledRent: /26\.50/,
      property: only([firstQuote, { ...counter, status: "accepted" }], modeledOn(counter, 26.5)),
    },
    {
      modeledRent: /27\.25/,
      property: only(
        [firstQuote, counter, latestQuote, round({ round: 5, from_role: "listing_agent", rent_per_sf_yr: 28 })],
        modeledOn(latestQuote, 27.25),
      ),
    },
  ];
  for (const { modeledRent, property } of retired) {
    assert.equal(property.positions.modeled, undefined);
    assert.ok(property.economics.every((row) => row.values.modeled === null));
    for (const text of outward(property)) assert.doesNotMatch(text, modeledRent);
  }
});

test("a client contact's round is our counter, not their quote", () => {
  const property = only([firstQuote, round({ round: 2, from_role: "client_contact", rent_per_sf_yr: 26 })]);
  assert.equal(property.positions.quoted?.round, 1);
  assert.equal(property.positions.countered?.round, 2);
  assert.deepEqual(property.history, []);
});

test("agreed-only and quote-only states never claim nothing is agreed or ask to approve an empty proposal", () => {
  const agreed = only([{ ...firstQuote, status: "accepted" }]);
  const summary = buildClientSummary(agreed);
  assert.match(summary, /Agreed: Round 1/);
  assert.doesNotMatch(summary, /Nothing here is accepted/);
  assert.equal(buildCounterDraft(agreed), null);
  assert.equal(buildCounterDraft(only([latestQuote])), null);
  assert.equal(
    buildCounterDraft(only([latestQuote, round({ round: 4, from_role: "client", other_terms: "Match Site B" })])),
    null,
  );
  assert.match(buildClientSummary(only([latestQuote])), /Nothing here is accepted or chosen yet\./);
});

test("right of first offer and right of first refusal stay distinct protections", () => {
  const property = only([
    { ...latestQuote, other_terms: "Right of first offer on Suite 110; Right of first refusal on Suite 120" },
  ]);
  assert.deepEqual(
    property.clauses.map(({ label, protection }) => [label, protection]),
    [
      ["Right of first offer", true],
      ["Right of first refusal", true],
    ],
  );
});

test("coaching ties an alternative's expiry to the round that actually expires", () => {
  const coaching = buildCoachingNotes(
    buildNegotiationGrid({
      rounds: [
        latestQuote,
        { ...otherProperty, expires_on: "2026-12-15" },
        round({ round: 5, property_id: PROP_B, from_role: "client", rent_per_sf_yr: 21, expires_on: "2026-12-14" }),
      ],
      modeled: null,
      propertyLabels: labels,
      today: TODAY,
    }),
    PROP_A,
  );
  const line = coaching.split("\n").find((entry) => entry.startsWith("- Sample Plaza"));
  assert.match(line ?? "", /their quote Round 4 · base rent \$22\.75\/SF\/yr/);
  assert.match(line ?? "", /Dec 14, 2026 \(Round 5, our counter\)/);
  assert.doesNotMatch(line ?? "", /expires Dec 14, 2026$/);
});
