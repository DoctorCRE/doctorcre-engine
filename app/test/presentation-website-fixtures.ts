import type { Candidate, EvidenceRef, Presentation } from "../../shared/presentation-wire.ts";

export const ids = {
  saleOnly: "6c1f7a52-0b8e-4c1e-9f3a-1d2b3c4d5e01",
  leaseOnly: "6c1f7a52-0b8e-4c1e-9f3a-1d2b3c4d5e02",
  both: "6c1f7a52-0b8e-4c1e-9f3a-1d2b3c4d5e03",
  unpinned: "6c1f7a52-0b8e-4c1e-9f3a-1d2b3c4d5e04",
  property: "0d9e8f7a-6b5c-4d3e-8f2a-1b0c9d8e7f01",
  photo: "a1a1a1a1-b2b2-4c3c-8d4d-e5e5e5e5e501",
  heldPhoto: "a1a1a1a1-b2b2-4c3c-8d4d-e5e5e5e5e502",
  plan: "a1a1a1a1-b2b2-4c3c-8d4d-e5e5e5e5e503",
  logo: "a1a1a1a1-b2b2-4c3c-8d4d-e5e5e5e5e504",
};

const listing = (page: number): EvidenceRef => ({
  kind: "listing",
  documentId: "f0f0f0f0-0000-4000-8000-000000000001",
  digest: "0".repeat(64),
  page,
  anchor: `row-${page}`,
  provider: "Example Listings",
  reportDate: "2026-11-02",
});
const county: EvidenceRef = {
  kind: "research",
  provider: "Example County Appraisal",
  recordKey: "R-1001",
  field: "market",
  asOf: "2026-01-01",
  retrievedOn: "2026-12-01",
  dataset: "certified roll",
};

function candidate(id: string, street: string, extra: Partial<Candidate>): Candidate {
  return {
    id,
    source: listing(1),
    identity: { address: { street, city: "Sampletown", region: "TX", postalCode: "78000" } },
    offering: "lease",
    facts: {},
    media: [],
    ...extra,
  };
}

export const saleCandidate = candidate(ids.saleOnly, "100 Example Way", {
  offering: "sale",
  propertyId: ids.property,
  facts: {
    salePrice: { state: "sourced", value: { amount: 1_250_000, unit: "USD" }, evidence: [listing(2)] },
    buildingArea: { state: "sourced", value: { amount: 6_400, unit: "sq_ft" }, evidence: [listing(2)] },
    marketValue: {
      state: "conflict",
      choices: [
        { state: "sourced", value: { amount: 1_100_000, unit: "USD", taxYear: 2026 }, evidence: [county] },
        { state: "sourced", value: { amount: 1_180_000, unit: "USD", taxYear: 2026 }, evidence: [listing(3)] },
      ],
    },
    yearBuilt: { state: "unknown", reason: "not_reported" },
  },
  locator: { point: [-97.75, 30.27], precision: "approximate", source: listing(1) },
  media: [
    { cropId: ids.heldPhoto, kind: "photo", approval: "held" },
    { cropId: ids.photo, kind: "photo", approval: "website" },
  ],
});

export const leaseCandidate = candidate(ids.leaseOnly, "200 Sample Parkway", {
  identity: { address: { street: "200 Sample Parkway", city: "Sampletown", region: "TX" }, suite: "210" },
  propertyId: ids.property,
  facts: {
    leaseRate: {
      state: "sourced",
      value: { amount: [28.5, 31], unit: "USD_per_sq_ft", period: "year", basis: "nnn" },
      evidence: [listing(4)],
    },
    offeredArea: { state: "sourced", value: { amount: 2_150, unit: "sq_ft" }, evidence: [listing(4)] },
    tenantAllowance: { state: "unknown", reason: "unconfirmed" },
  },
  locator: { point: [-97.73, 30.29], precision: "reviewed_destination", source: listing(1) },
  media: [{ cropId: ids.plan, kind: "floor_plan", approval: "both" }],
  websiteNote: "Ground-floor suite beside the main entrance.",
});

export const mixedCandidate = candidate(ids.both, "300 Placeholder Court", {
  offering: "sale_and_lease",
  facts: {
    salePrice: { state: "sourced", value: { amount: 2_400_000, unit: "USD" }, evidence: [listing(5)] },
    leaseRate: {
      state: "sourced",
      value: { amount: 3_200, unit: "USD", period: "month", basis: "all_in" },
      evidence: [listing(5)],
    },
  },
  locator: { point: [-97.74, 30.28], precision: "approximate", source: listing(1) },
});

export const unpinnedCandidate = candidate(ids.unpinned, "400 Demo Road", {
  facts: { leaseRate: { state: "unknown", reason: "not_reported" } },
});

export function presentationOf(candidates: Candidate[]): Presentation {
  return {
    candidates: Object.fromEntries(candidates.map((candidate) => [candidate.id, candidate])),
    websiteOrder: candidates.map(({ id }) => id),
    brand: { kind: "practice" },
  };
}

export const practiceBrand = {
  name: "Example Practice Advisors",
  disclosure: "Example Practice Advisors represents the client in this search.",
  primaryColor: "#123456",
  accentColor: "#c2550a",
  logoAssetId: ids.logo,
};
