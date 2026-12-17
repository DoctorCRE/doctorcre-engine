import assert from "node:assert/strict";
import test from "node:test";
import { compareOptions } from "../../shared/option-comparison.ts";
import {
  buildCounterofferEmail,
  buildCounterofferNote,
  buildVisualComparison,
  compareCounterofferScenario,
  computeOfferEstimates,
  type FiledOfferRound,
  formatEstimateValue,
  formatOfferClaimLabel,
  formatTermValue,
  groupAndCompareOfferRounds,
  parseDealOfferRounds,
  parseOptionalNumberInput,
  parseOtherTermsBullets,
  resolveOfferDisplayTerms,
  scenarioInputsFromOffer,
  stripInternalTags,
} from "../src/ui/offer-rounds.ts";

const DEAL_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_DEAL_ID = "22222222-2222-4222-8222-222222222222";
const PROP_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROP_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PARTY_CLIENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const PARTY_LANDLORD = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const DOC_1 = "33333333-3333-4333-8333-333333333333";
const DOC_2 = "44444444-4444-4444-8444-444444444444";

function sampleRawOffers() {
  return [
    {
      id: "00000000-0000-4000-8000-000000000003",
      deal_id: DEAL_ID,
      property_id: PROP_A,
      round: 3,
      answers_round: 1,
      from_party_id: PARTY_CLIENT,
      from_party_name: "Example Clinic",
      from_role: "client",
      from_role_label: "Client",
      offered_at: "2026-01-22T15:00:00Z",
      expires_on: "2026-02-10",
      status: "open",
      rent_per_sf_yr: 24.25,
      nnn_per_sf_yr: 6.2,
      term_months: 60,
      ti_per_sf: 12.5,
      free_rent_months: 1.5,
      escalation_pct: 2.75,
      commencement_on: null,
      commencement_days_after_delivery: 0,
      other_terms: "Two 5-year renewal options",
      submarket_condition: "balanced",
      documents: [{ document_id: DOC_2, version: 2 }],
      claims: [],
    },
    {
      id: "00000000-0000-4000-8000-000000000002",
      deal_id: DEAL_ID,
      property_id: PROP_B,
      round: 2,
      answers_round: null,
      from_party_id: PARTY_LANDLORD,
      from_party_name: null,
      from_role: "listing_agent",
      from_role_label: null,
      offered_at: "2026-01-12T15:00:00Z",
      expires_on: "2026-02-01",
      status: "countered",
      rent_per_sf_yr: 31,
      nnn_per_sf_yr: 0,
      term_months: 84,
      ti_per_sf: null,
      free_rent_months: 2,
      escalation_pct: 3,
      commencement_on: null,
      commencement_days_after_delivery: 90,
      other_terms: null,
      submarket_condition: "tight",
      documents: [],
      claims: [
        {
          claim_type: "finality",
          claim_type_label: null,
          floor_rent_per_sf_yr: null,
          quote: "This is our best and final offer.",
          note: null,
        },
      ],
    },
    {
      id: "00000000-0000-4000-8000-000000000001",
      deal_id: DEAL_ID,
      property_id: PROP_A,
      round: 1,
      answers_round: null,
      from_party_id: PARTY_CLIENT,
      from_party_name: "Example Clinic",
      from_role: "client",
      from_role_label: "Client",
      offered_at: "2026-01-02T15:00:00Z",
      expires_on: null,
      status: "countered",
      rent_per_sf_yr: 26.5,
      nnn_per_sf_yr: null,
      term_months: 48,
      ti_per_sf: 0,
      free_rent_months: 0,
      escalation_pct: 0,
      commencement_on: "2026-07-01",
      commencement_days_after_delivery: null,
      other_terms: null,
      submarket_condition: null,
      documents: [{ document_id: DOC_1, version: 1 }],
      claims: [
        {
          claim_type: "rent_floor",
          claim_type_label: "Rent floor",
          floor_rent_per_sf_yr: 25.75,
          quote: "Twenty-five seventy-five is our floor.",
          note: "Heard on Tuesday call.",
        },
      ],
    },
    {
      id: "00000000-0000-4000-8000-000000000004",
      deal_id: DEAL_ID,
      property_id: PROP_B,
      round: 4,
      answers_round: 2,
      from_party_id: PARTY_CLIENT,
      from_party_name: "Example Clinic",
      from_role: "client",
      from_role_label: "Client",
      offered_at: "2026-01-25T15:00:00Z",
      expires_on: null,
      status: "open",
      rent_per_sf_yr: 29.5,
      nnn_per_sf_yr: null,
      term_months: 60,
      ti_per_sf: 0,
      free_rent_months: 0,
      escalation_pct: null,
      commencement_on: null,
      commencement_days_after_delivery: 0,
      other_terms: null,
      submarket_condition: null,
      documents: [],
      claims: [],
    },
    {
      id: "00000000-0000-4000-8000-000000000099",
      deal_id: OTHER_DEAL_ID,
      property_id: PROP_A,
      round: 9,
      answers_round: null,
      from_party_id: PARTY_CLIENT,
      from_party_name: "Other Clinic",
      from_role: "client",
      from_role_label: "Client",
      offered_at: "2026-01-30T15:00:00Z",
      expires_on: null,
      status: "open",
      rent_per_sf_yr: 99,
      nnn_per_sf_yr: 9,
      term_months: 120,
      ti_per_sf: 50,
      free_rent_months: 6,
      escalation_pct: 4,
      commencement_on: null,
      commencement_days_after_delivery: null,
      other_terms: "Must never leak across deals",
      submarket_condition: null,
      documents: [],
      claims: [],
    },
  ];
}

test("parseDealOfferRounds excludes foreign deals and preserves zero vs null", () => {
  const parsed = parseDealOfferRounds(sampleRawOffers(), DEAL_ID);
  assert.equal(parsed.length, 4);
  assert.ok(parsed.every((offer) => offer.deal_id === DEAL_ID));

  const r1 = parsed.find((offer) => offer.round === 1);
  assert.ok(r1);
  assert.equal(r1.nnn_per_sf_yr, null);
  assert.equal(r1.ti_per_sf, 0);
  assert.equal(r1.free_rent_months, 0);
  assert.equal(r1.escalation_pct, 0);

  const r3 = parsed.find((offer) => offer.round === 3);
  assert.ok(r3);
  assert.equal(r3.commencement_days_after_delivery, 0);
  assert.equal(r3.commencement_on, null);
});

test("groupAndCompareOfferRounds compares only consecutive rounds within the same property (Q17)", () => {
  const parsed = parseDealOfferRounds(sampleRawOffers(), DEAL_ID);
  const labels = new Map([
    [PROP_A, "100 Example Road"],
    [PROP_B, "200 Example Avenue"],
  ]);
  const groups = groupAndCompareOfferRounds(parsed, DEAL_ID, labels);
  assert.equal(groups.length, 2);

  const groupA = groups[0];
  const groupB = groups[1];
  assert.ok(groupA && groupB);
  assert.equal(groupA.propertyId, PROP_A);
  assert.equal(groupA.propertyLabel, "100 Example Road");
  assert.deepEqual(
    groupA.rounds.map((entry) => entry.offer.round),
    [1, 3],
  );
  assert.equal(groupB.propertyId, PROP_B);
  assert.equal(groupB.propertyLabel, "200 Example Avenue");
  assert.deepEqual(
    groupB.rounds.map((entry) => entry.offer.round),
    [2, 4],
  );

  // First round on each property has no predecessor and never compares across properties.
  const a1 = groupA.rounds[0];
  const a3 = groupA.rounds[1];
  const b2 = groupB.rounds[0];
  const b4 = groupB.rounds[1];
  assert.ok(a1 && a3 && b2 && b4);

  assert.equal(a1.previousRoundNumber, null);
  assert.equal(a1.changes.rent_per_sf_yr.kind, "initial");
  assert.equal(b2.previousRoundNumber, null);
  assert.equal(b2.changes.rent_per_sf_yr.kind, "initial");
  assert.equal(b2.changedFieldCount, 0);

  // Property A Round 3 compares against Round 1 (not Property B Round 2).
  assert.equal(a3.previousRoundNumber, 1);
  assert.equal(a3.changes.rent_per_sf_yr.kind, "changed");
  assert.equal(a3.changes.rent_per_sf_yr.delta, -2.25);
  assert.equal(a3.changes.nnn_per_sf_yr.kind, "added"); // null -> 6.2
  assert.equal(a3.changes.term_months.kind, "changed");
  assert.equal(a3.changes.term_months.delta, 12);
  assert.equal(a3.changes.ti_per_sf.kind, "changed"); // 0 -> 12.5
  assert.equal(a3.changes.ti_per_sf.delta, 12.5);
  assert.equal(a3.changes.commencement.kind, "changed"); // 2026-07-01 -> 0 days after delivery

  // Property B Round 4 compares against Round 2: 0 vs null transitions are distinct changes!
  assert.equal(b4.previousRoundNumber, 2);
  assert.equal(b4.changes.nnn_per_sf_yr.kind, "cleared"); // 0 -> null
  assert.equal(b4.changes.ti_per_sf.kind, "added"); // null -> 0
  assert.equal(b4.changes.free_rent_months.kind, "changed"); // 2 -> 0
  assert.equal(b4.changes.free_rent_months.delta, -2);
  assert.equal(b4.changes.escalation_pct.kind, "cleared"); // 3 -> null
  assert.equal(b4.changes.commencement.kind, "changed"); // 90 days -> 0 days
  assert.equal(b4.changes.commencement.delta, -90);

  // Labels fall back cleanly when optional engine labels are null.
  assert.equal(a1.senderDisplay, "Example Clinic");
  assert.equal(a1.roleDisplay, "Client");
  assert.equal(b2.senderDisplay, "Listing agent");
  assert.equal(b2.roleDisplay, "Listing agent");
  const claimA1 = a1.offer.claims[0];
  const claimB2 = b2.offer.claims[0];
  assert.ok(claimA1 && claimB2);
  assert.equal(formatOfferClaimLabel(claimA1), "Rent floor");
  assert.equal(formatOfferClaimLabel(claimB2), "Finality");
});

test("formatTermValue distinguishes zero from unknown on every typed field", () => {
  const parsed = parseDealOfferRounds(sampleRawOffers(), DEAL_ID);
  const r1 = parsed.find((offer) => offer.round === 1);
  const r2 = parsed.find((offer) => offer.round === 2);
  const r3 = parsed.find((offer) => offer.round === 3);
  assert.ok(r1 && r2 && r3);

  assert.equal(formatTermValue("nnn_per_sf_yr", r1), "—");
  assert.equal(formatTermValue("nnn_per_sf_yr", r2), "$0.00/SF/yr");
  assert.equal(formatTermValue("ti_per_sf", r1), "$0.00/SF");
  assert.equal(formatTermValue("ti_per_sf", r2), "—");
  assert.equal(formatTermValue("free_rent_months", r1), "0 mo");
  assert.equal(formatTermValue("escalation_pct", r1), "0%/yr");
  assert.equal(formatTermValue("commencement", r3), "0 days after delivery");
  assert.equal(formatTermValue("commencement", r1), "2026-07-01");
});

test("offer estimates agree with the shared option comparison on free rent and net base rent", () => {
  const estimates = computeOfferEstimates({
    rent_per_sf_yr: 24,
    nnn_per_sf_yr: 6,
    term_months: 36,
    ti_per_sf: 0,
    free_rent_months: 3,
    escalation_pct: 3,
    square_feet: 3000,
    commission_rate_pct: null,
  });
  const [option] = compareOptions(
    [
      {
        id: "offer",
        label: "Example offer",
        kind: "lease",
        relocates: false,
        filed: {
          rentableSf: 3000,
          rentBasis: "nnn",
          baseRentPerSfYr: 24,
          nnnPerSfYr: 6,
          escalationPct: 3,
          freeRentMonths: 3,
          tiPerSf: 0,
          termMonths: 36,
          occupancyStart: null,
          purchasePrice: null,
        },
        assumptions: {
          approved: true,
          relocationCost: null,
          financing: null,
          closingCostPct: null,
          ownerOpexPerSfYr: null,
          exitAppreciationPctYr: null,
          sellingCostPct: null,
        },
      },
    ],
    36,
  );
  const sum = (key: string) => option?.lines.find((line) => line.key === key)?.cents?.reduce((a, b) => a + b, 0);
  assert.equal(estimates.freeRentValue.value, 18000);
  assert.equal(-(sum("freeRentAbatement") ?? 0) / 100, estimates.freeRentValue.value);
  assert.equal(
    ((sum("scheduledBaseRent") ?? 0) + (sum("freeRentAbatement") ?? 0)) / 100,
    estimates.netBaseRentTotal.value,
  );
  assert.equal((sum("opex") ?? 0) / 100, estimates.nnnTotal.value);
});

test("offer estimates retain exact decimal totals, partial terms and commission", () => {
  const terms = {
    rent_per_sf_yr: 0.1,
    nnn_per_sf_yr: 0.2,
    term_months: 12,
    ti_per_sf: 0,
    free_rent_months: 0,
    escalation_pct: 0,
    square_feet: 1,
    commission_rate_pct: 15,
  };
  const flat = computeOfferEstimates(terms);
  assert.equal(flat.totalLeaseValue.value, 0.3);
  assert.equal(flat.estimatedCommission.value, 0.015);
  const abated = computeOfferEstimates({ ...terms, rent_per_sf_yr: 0.3, free_rent_months: 4 });
  assert.equal(abated.freeRentValue.value, 0.1);
  assert.equal(abated.netBaseRentTotal.value, 0.2);
  assert.equal(abated.totalLeaseValue.value, 0.4);

  const stepped = computeOfferEstimates({
    ...terms,
    rent_per_sf_yr: 0.12,
    term_months: 13,
    free_rent_months: 12.5,
    escalation_pct: 20,
    square_feet: 250,
  });
  assert.equal(stepped.scheduledBaseRentPerSf.value, 0.132);
  assert.equal(stepped.freeRentValue.value, 31.5);
  assert.equal(stepped.netBaseRentTotal.value, 1.5);
  assert.deepEqual(
    formatEstimateValue(
      computeOfferEstimates({ ...terms, rent_per_sf_yr: 10.075 }).averageBaseRentPerSfYr,
      "rate_sf_yr",
    ),
    "$10.08/SF/yr",
  );
});

test("computeOfferEstimates computes deterministic worked examples and preserves unknown when inputs are blank (Q18)", () => {
  // Worked example 1: 0% escalation, 5-year term, 2,000 SF, 4% commission.
  const flat = computeOfferEstimates({
    rent_per_sf_yr: 28,
    nnn_per_sf_yr: 6,
    term_months: 60,
    ti_per_sf: 15,
    free_rent_months: 3,
    escalation_pct: 0,
    square_feet: 2000,
    commission_rate_pct: 4,
  });
  assert.equal(flat.scheduledBaseRentPerSf.value, 140);
  assert.equal(flat.scheduledBaseRentTotal.value, 280000);
  assert.equal(flat.freeRentValue.value, 14000);
  assert.equal(flat.netBaseRentTotal.value, 266000);
  assert.equal(flat.nnnTotal.value, 60000);
  assert.equal(flat.totalLeaseValue.value, 326000);
  assert.equal(flat.tiTotal.value, 30000);
  assert.equal(flat.averageBaseRentPerSfYr.value, 28);
  assert.equal(flat.netEffectiveRentPerSfYr.value, 23.6);
  assert.equal(flat.estimatedCommission.value, 10640);

  // Worked example 2: 3% annual escalation over 60 months, 3,000 SF, 1.5 free months, $0 TI, 0% commission.
  const escalated = computeOfferEstimates({
    rent_per_sf_yr: 30,
    nnn_per_sf_yr: 0,
    term_months: 60,
    ti_per_sf: 0,
    free_rent_months: 1.5,
    escalation_pct: 3,
    square_feet: 3000,
    commission_rate_pct: 0,
  });
  // 30 * (1 + 1.03 + 1.0609 + 1.092727 + 1.12550881) = 159.2740743
  assert.ok(escalated.scheduledBaseRentPerSf.value !== null);
  assert.ok(Math.abs(escalated.scheduledBaseRentPerSf.value - 159.2740743) < 1e-6);
  assert.equal(escalated.nnnTotal.value, 0);
  assert.equal(escalated.tiTotal.value, 0);
  assert.equal(escalated.estimatedCommission.value, 0);
  assert.equal(formatEstimateValue(escalated.tiTotal, "currency"), "$0");
  assert.equal(formatEstimateValue(escalated.estimatedCommission, "currency"), "$0");

  // Worked example 3: missing escalation on >12mo term, missing TI, missing SF -> unknown, NEVER invented zeros!
  const missing = computeOfferEstimates({
    rent_per_sf_yr: 28,
    nnn_per_sf_yr: null,
    term_months: 60,
    ti_per_sf: null,
    free_rent_months: null,
    escalation_pct: null,
    square_feet: null,
    commission_rate_pct: null,
  });
  assert.equal(missing.scheduledBaseRentPerSf.value, null);
  assert.equal(missing.freeRentValue.value, null);
  assert.equal(missing.nnnTotal.value, null);
  assert.equal(missing.totalLeaseValue.value, null);
  assert.equal(missing.tiTotal.value, null);
  assert.equal(missing.netEffectiveRentPerSfYr.value, null);
  assert.equal(missing.estimatedCommission.value, null);
  assert.equal(formatEstimateValue(missing.tiTotal, "currency"), "—");

  // Worked example 4: zero term avoids division by zero (NaN/Infinity).
  const zeroTerm = computeOfferEstimates({
    rent_per_sf_yr: 28,
    nnn_per_sf_yr: 6,
    term_months: 0,
    ti_per_sf: 10,
    free_rent_months: 0,
    escalation_pct: 0,
    square_feet: 2000,
    commission_rate_pct: 4,
  });
  assert.equal(zeroTerm.averageBaseRentPerSfYr.value, null);
  assert.equal(zeroTerm.netEffectiveRentPerSfYr.value, null);
  assert.equal(zeroTerm.totalLeaseValue.value, 0);
});

test("parseOptionalNumberInput distinguishes blank from 0 and rejects invalid input", () => {
  assert.deepEqual(parseOptionalNumberInput(""), { ok: true, value: null });
  assert.deepEqual(parseOptionalNumberInput("   "), { ok: true, value: null });
  assert.deepEqual(parseOptionalNumberInput("0"), { ok: true, value: 0 });
  assert.deepEqual(parseOptionalNumberInput("0", { positiveOnly: true }).ok, false);
  assert.deepEqual(parseOptionalNumberInput("-5").ok, false);
  assert.deepEqual(parseOptionalNumberInput("12.5", { integer: true }).ok, false);
  assert.deepEqual(parseOptionalNumberInput("60", { integer: true }), { ok: true, value: 60 });
});

test("compareCounterofferScenario and handoff builders keep filed round immutable and cite source versions", () => {
  const parsed = parseDealOfferRounds(sampleRawOffers(), DEAL_ID);
  const baseOffer: FiledOfferRound | undefined = parsed.find((offer) => offer.round === 3);
  assert.ok(baseOffer);
  const snapshot = JSON.stringify(baseOffer);

  const initialInputs = scenarioInputsFromOffer(baseOffer, { squareFeet: 2500, commissionRatePct: 4 });
  const proposedInputs = { ...initialInputs, rent_per_sf_yr: 22.5, ti_per_sf: 18 };
  const comparison = compareCounterofferScenario(baseOffer, proposedInputs, {
    squareFeet: 2500,
    commissionRatePct: 4,
  });

  // Filed round is untouched.
  assert.equal(JSON.stringify(baseOffer), snapshot);
  assert.equal(comparison.baseOffer.rent_per_sf_yr, 24.25);
  assert.equal(comparison.proposedInputs.rent_per_sf_yr, 22.5);
  assert.ok(comparison.changedTerms.some((change) => change.label === "Base rent"));
  assert.ok(comparison.changedTerms.some((change) => change.label === "TI allowance"));

  const docNames = new Map([[DOC_2, "Demo Counter LOI.pdf"]]);
  const note = buildCounterofferNote(comparison, {
    dealName: "Demo Dental Lease",
    propertyLabel: "100 Example Road",
    documentNames: docNames,
  });
  assert.equal(note.dealId, DEAL_ID);
  assert.equal(note.baseRound, 3);
  assert.deepEqual(note.sourceDocuments, baseOffer.documents);
  assert.match(note.text, /Proposed counteroffer/i);
  assert.match(note.text, /Round 3/);
  assert.match(note.text, /Demo Counter LOI\.pdf \(v2\)/);
  assert.match(note.text, /\$22\.50\/SF\/yr/);

  const email = buildCounterofferEmail(comparison, {
    dealName: "Demo Dental Lease",
    propertyLabel: "100 Example Road",
    documentNames: docNames,
  });
  assert.equal(email.dealId, DEAL_ID);
  assert.equal(email.baseRound, 3);
  assert.match(email.subject, /Counteroffer.*100 Example Road/i);
  assert.match(email.body, /Proposed terms/i);
  assert.match(email.body, /Round 3/);
  assert.match(email.body, /\$18\.00\/SF/);
});

test("stripInternalTags removes open-loops tracking tags without breaking punctuation", () => {
  assert.equal(
    stripInternalTags("Note: SETTLED terms per 2026-03-10 call (open-loops #83): base $17.00/SF"),
    "Note: SETTLED terms per 2026-03-10 call: base $17.00/SF",
  );
  assert.equal(stripInternalTags("Options: two 5-year renewals [open-loops #104]"), "Options: two 5-year renewals");
  assert.equal(
    stripInternalTags("Escalator: 3% annual open-loops #12; Deposit: 1 month"),
    "Escalator: 3% annual; Deposit: 1 month",
  );
});

test("parseOtherTermsBullets splits labeled sections, semicolons, and newlines into clean bullets", () => {
  assert.deepEqual(parseOtherTermsBullets(null), []);
  assert.deepEqual(
    parseOtherTermsBullets(
      "Escalator: 3% annual Options: three 5-year renewal options Note: SETTLED terms per call (open-loops #83): base $17.00/SF",
    ),
    [
      { label: "Escalator", text: "3% annual" },
      { label: "Options", text: "three 5-year renewal options" },
      { label: "Note", text: "SETTLED terms per call: base $17.00/SF" },
    ],
  );
  assert.deepEqual(
    parseOtherTermsBullets("OpEx: $6.50/SF; TI: $20/SF turnkey\nFree rent: 3 months; Deposit: 1 month base"),
    [
      { label: "OpEx", text: "$6.50/SF" },
      { label: "TI", text: "$20/SF turnkey" },
      { label: "Free rent", text: "3 months" },
      { label: "Deposit", text: "1 month base" },
    ],
  );
  assert.deepEqual(
    parseOtherTermsBullets("Exclusive use: general dentistry; Security deposit: 1 month; Annual escalation: 3%"),
    [
      { label: "Exclusive use", text: "general dentistry" },
      { label: "Security deposit", text: "1 month" },
      { label: "Annual escalation", text: "3%" },
    ],
  );
  assert.deepEqual(parseOtherTermsBullets("Two 5-year renewal options"), [
    { label: null, text: "Two 5-year renewal options" },
  ]);
  assert.deepEqual(
    parseOtherTermsBullets(
      "Lease Term: 10 years; Permitted Use: medical office; Monument Signage: yes; Rent Escalation: 3%",
    ),
    [
      { label: "Lease Term", text: "10 years" },
      { label: "Permitted Use", text: "medical office" },
      { label: "Monument Signage", text: "yes" },
      { label: "Rent Escalation", text: "3%" },
    ],
  );
  assert.deepEqual(
    parseOtherTermsBullets(
      "Patient Parking: 20 stalls; Base Rent Start: 90 days after delivery; Landlord Work / TI: $20/SF",
    ),
    [
      { label: "Patient Parking", text: "20 stalls" },
      { label: "Base Rent Start", text: "90 days after delivery" },
      { label: "Landlord Work / TI", text: "$20/SF" },
    ],
  );
});

test("resolveOfferDisplayTerms backfills null structured fields and omits pure duplicates while keeping nuance", () => {
  const [base] = parseDealOfferRounds(
    [
      {
        id: "00000000-0000-4000-8000-000000000010",
        deal_id: DEAL_ID,
        property_id: PROP_A,
        round: 1,
        answers_round: null,
        from_party_id: PARTY_LANDLORD,
        from_party_name: "Example Landlord",
        from_role: "landlord",
        from_role_label: "Landlord",
        offered_at: "2026-03-01T15:00:00Z",
        expires_on: null,
        status: "unknown",
        rent_per_sf_yr: 17,
        nnn_per_sf_yr: null,
        term_months: null,
        ti_per_sf: null,
        free_rent_months: null,
        escalation_pct: null,
        commencement_on: null,
        commencement_days_after_delivery: null,
        other_terms:
          "OpEx: $5.25/SF/yr Escalator: 3% annual Term: 5 years TI: $20/SF turnkey Free rent: 3 months Rent start: 90 days after delivery Options: three 5-year renewal options Deposit: 1 month base Note: Settled terms (open-loops #83)",
        submarket_condition: null,
        documents: [],
        claims: [],
      },
    ],
    DEAL_ID,
  );
  assert.ok(base);
  const resolved = resolveOfferDisplayTerms(base);
  // Original filed offer stays untouched.
  assert.equal(base.nnn_per_sf_yr, null);
  assert.equal(base.escalation_pct, null);
  // Effective display offer gets clean extracted values.
  assert.equal(resolved.effectiveOffer.nnn_per_sf_yr, 5.25);
  assert.equal(resolved.effectiveOffer.escalation_pct, 3);
  assert.equal(resolved.effectiveOffer.term_months, 60);
  assert.equal(resolved.effectiveOffer.ti_per_sf, 20);
  assert.equal(resolved.effectiveOffer.free_rent_months, 3);
  assert.equal(resolved.effectiveOffer.commencement_days_after_delivery, 90);
  // Pure scalar bullets are suppressed to avoid duplication; nuanced & extra bullets remain.
  assert.deepEqual(resolved.otherTermsBullets, [
    { label: "TI", text: "$20/SF turnkey" },
    { label: "Options", text: "three 5-year renewal options" },
    { label: "Deposit", text: "1 month base" },
    { label: "Note", text: "Settled terms" },
  ]);

  // Explicit 0 on a filed offer is never overwritten by other_terms.
  const zeroOffer: FiledOfferRound = {
    ...base,
    ti_per_sf: 0,
    free_rent_months: 0,
    other_terms: "TI: $20/SF; Free rent: 3 months",
  };
  const zeroResolved = resolveOfferDisplayTerms(zeroOffer);
  assert.equal(zeroResolved.effectiveOffer.ti_per_sf, 0);
  assert.equal(zeroResolved.effectiveOffer.free_rent_months, 0);
  assert.equal(zeroResolved.otherTermsBullets.length, 2);
});

test("groupAndCompareOfferRounds uses quiet status label for unknown status", () => {
  const [unknownOffer] = parseDealOfferRounds(
    [
      {
        id: "00000000-0000-4000-8000-000000000020",
        deal_id: DEAL_ID,
        property_id: PROP_A,
        round: 1,
        answers_round: null,
        from_party_id: PARTY_CLIENT,
        from_party_name: "Example Clinic",
        from_role: "client",
        from_role_label: "Client",
        offered_at: "2026-03-01T15:00:00Z",
        expires_on: null,
        status: "unknown",
        rent_per_sf_yr: 25,
        nnn_per_sf_yr: null,
        term_months: 60,
        ti_per_sf: null,
        free_rent_months: null,
        escalation_pct: null,
        commencement_on: null,
        commencement_days_after_delivery: null,
        other_terms: null,
        submarket_condition: null,
        documents: [],
        claims: [],
      },
    ],
    DEAL_ID,
  );
  assert.ok(unknownOffer);
  const [group] = groupAndCompareOfferRounds([unknownOffer], DEAL_ID);
  assert.ok(group?.rounds[0]);
  assert.equal(group.rounds[0].statusLabel, "No status");
});

test("buildVisualComparison produces proportional bars and Round 1 -> latest improvement deltas", () => {
  const parsed = parseDealOfferRounds(sampleRawOffers(), DEAL_ID);
  const labels = new Map([
    [PROP_A, "100 Example Road"],
    [PROP_B, "200 Example Avenue"],
  ]);
  const groups = groupAndCompareOfferRounds(parsed, DEAL_ID, labels);

  // Single-property focus computes Round 1 -> Round 3 deltas with tenant-rep direction.
  const cardsA = buildVisualComparison(groups, PROP_A);
  assert.deepEqual(
    cardsA.map((card) => card.key),
    ["rent_per_sf_yr", "ti_per_sf", "free_rent_months", "term_months"],
  );
  const rentCard = cardsA.find((card) => card.key === "rent_per_sf_yr");
  const tiCard = cardsA.find((card) => card.key === "ti_per_sf");
  const freeCard = cardsA.find((card) => card.key === "free_rent_months");
  const termCard = cardsA.find((card) => card.key === "term_months");
  assert.ok(rentCard && tiCard && freeCard && termCard);

  assert.equal(rentCard.latestValue, "$24.25/SF/yr");
  assert.equal(rentCard.delta?.direction, "better"); // 26.50 -> 24.25 is lower rent (better for tenant)
  assert.equal(rentCard.delta?.fromRound, 1);
  assert.equal(rentCard.delta?.toRound, 3);
  assert.equal(rentCard.bars.length, 2);
  assert.equal(rentCard.bars[0]?.widthPct, 100); // 26.5 is max
  assert.ok((rentCard.bars[1]?.widthPct ?? 0) > 90 && (rentCard.bars[1]?.widthPct ?? 0) < 93);

  assert.equal(tiCard.latestValue, "$12.50/SF");
  assert.equal(tiCard.delta?.direction, "better"); // $0 -> $12.50 is higher TI (better for tenant)
  assert.equal(tiCard.bars[0]?.widthPct, 0); // explicit 0 stays 0%
  assert.equal(tiCard.bars[1]?.widthPct, 100);

  assert.equal(freeCard.latestValue, "1.5 mo");
  assert.equal(freeCard.delta?.direction, "better"); // 0 -> 1.5 mo is more free rent (better for tenant)

  assert.equal(termCard.latestValue, "5 yr (60 mo)");
  assert.equal(termCard.delta?.direction, "neutral");

  // Multi-property comparison includes bars from both properties, omits null values, and omits an ambiguous single headline.
  const allCards = buildVisualComparison(groups, null);
  const allRent = allCards.find((card) => card.key === "rent_per_sf_yr");
  const allTi = allCards.find((card) => card.key === "ti_per_sf");
  assert.ok(allRent && allTi);
  assert.equal(allRent.latestValue, null);
  assert.equal(allRent.delta, null);
  assert.equal(allTi.latestValue, null);
  // Prop B Round 2 has ti_per_sf: null -> excluded from bars (3 bars total: A R1=0, A R3=12.5, B R4=0).
  assert.equal(allTi.bars.length, 3);
});

test("buildVisualComparison reports Not stated when the latest round leaves a metric blank", () => {
  const rounds = parseDealOfferRounds(
    [
      {
        id: "00000000-0000-4000-8000-000000000031",
        deal_id: DEAL_ID,
        property_id: PROP_A,
        round: 1,
        answers_round: null,
        from_party_id: PARTY_LANDLORD,
        from_party_name: "Example Landlord",
        from_role: "landlord",
        from_role_label: "Landlord",
        offered_at: "2026-03-01T15:00:00Z",
        expires_on: null,
        status: "countered",
        rent_per_sf_yr: 30,
        nnn_per_sf_yr: null,
        term_months: 60,
        ti_per_sf: 15,
        free_rent_months: null,
        escalation_pct: null,
        commencement_on: null,
        commencement_days_after_delivery: null,
        other_terms: null,
        submarket_condition: null,
        documents: [],
        claims: [],
      },
      {
        id: "00000000-0000-4000-8000-000000000032",
        deal_id: DEAL_ID,
        property_id: PROP_A,
        round: 2,
        answers_round: 1,
        from_party_id: PARTY_CLIENT,
        from_party_name: "Example Clinic",
        from_role: "client",
        from_role_label: "Client",
        offered_at: "2026-03-05T15:00:00Z",
        expires_on: null,
        status: "countered",
        rent_per_sf_yr: 25,
        nnn_per_sf_yr: null,
        term_months: 60,
        ti_per_sf: null,
        free_rent_months: null,
        escalation_pct: null,
        commencement_on: null,
        commencement_days_after_delivery: null,
        other_terms: null,
        submarket_condition: null,
        documents: [],
        claims: [],
      },
      {
        id: "00000000-0000-4000-8000-000000000033",
        deal_id: DEAL_ID,
        property_id: PROP_A,
        round: 3,
        answers_round: 2,
        from_party_id: PARTY_LANDLORD,
        from_party_name: "Example Landlord",
        from_role: "landlord",
        from_role_label: "Landlord",
        offered_at: "2026-03-10T15:00:00Z",
        expires_on: null,
        status: "open",
        rent_per_sf_yr: null,
        nnn_per_sf_yr: null,
        term_months: 72,
        ti_per_sf: null,
        free_rent_months: null,
        escalation_pct: null,
        commencement_on: null,
        commencement_days_after_delivery: null,
        other_terms: null,
        submarket_condition: null,
        documents: [],
        claims: [],
      },
    ],
    DEAL_ID,
  );
  const groups = groupAndCompareOfferRounds(rounds, DEAL_ID, new Map([[PROP_A, "100 Example Road"]]));
  const cards = buildVisualComparison(groups, PROP_A);
  const rentCard = cards.find((card) => card.key === "rent_per_sf_yr");
  const tiCard = cards.find((card) => card.key === "ti_per_sf");
  const termCard = cards.find((card) => card.key === "term_months");
  assert.ok(rentCard && tiCard && termCard);

  // Latest round (Round 3) omitted rent and TI: never present older rounds as the latest figure or delta.
  assert.equal(rentCard.latestValue, "Not stated");
  assert.equal(rentCard.delta, null);
  assert.equal(rentCard.bars.length, 2);
  assert.equal(tiCard.latestValue, "Not stated");
  assert.equal(tiCard.delta, null);
  assert.equal(tiCard.bars.length, 1);
  // Term was stated in Round 3: still shows latest value and delta vs Round 1.
  assert.equal(termCard.latestValue, "6 yr (72 mo)");
  assert.equal(termCard.delta?.fromRound, 1);
  assert.equal(termCard.delta?.toRound, 3);
});
