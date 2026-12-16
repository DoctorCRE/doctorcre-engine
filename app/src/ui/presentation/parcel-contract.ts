import { z } from "zod";
import type { Candidate, EvidenceRef, Fact, ListingFacts } from "../../../../shared/presentation-wire.ts";

export const SUPPORTED_PARCEL_COUNTIES = [
  { fips: "48453", label: "Travis County, TX (48453) · Appraisal, Tax & Austin Zoning" },
  { fips: "48491", label: "Williamson County, TX (48491) · StratMap partial" },
  { fips: "48029", label: "Bexar County, TX (48029) · StratMap partial" },
  { fips: "48113", label: "Dallas County, TX (48113) · StratMap partial" },
  { fips: "48201", label: "Harris County, TX (48201) · StratMap partial" },
] as const;

const STREET_ABBREVIATIONS: Readonly<Record<string, string>> = {
  AVENUE: "AVE",
  BOULEVARD: "BLVD",
  CIRCLE: "CIR",
  COURT: "CT",
  DRIVE: "DR",
  EAST: "E",
  EXPRESSWAY: "EXPY",
  FREEWAY: "FWY",
  HIGHWAY: "HWY",
  LANE: "LN",
  NORTH: "N",
  NORTHEAST: "NE",
  NORTHWEST: "NW",
  PARKWAY: "PKWY",
  PLACE: "PL",
  ROAD: "RD",
  SOUTH: "S",
  SOUTHEAST: "SE",
  SOUTHWEST: "SW",
  STREET: "ST",
  TERRACE: "TER",
  TRAIL: "TRL",
  WAY: "WAY",
  WEST: "W",
};

function normalizeSitusStreet(street: string): string {
  const cleaned = street.toUpperCase().replace(/[.,#]/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  return cleaned
    .split(" ")
    .map((token) => STREET_ABBREVIATIONS[token] ?? token)
    .join(" ");
}

function normalizeOptional(value: string | undefined): string {
  return value ? value.trim().toUpperCase().replace(/\s+/g, " ") : "";
}

export function candidateIdentityKey(
  candidateId: string,
  identity: Candidate["identity"],
  offering: Candidate["offering"],
): string {
  return JSON.stringify([
    candidateId.toLowerCase(),
    normalizeSitusStreet(identity.address.street),
    normalizeOptional(identity.address.city),
    normalizeOptional(identity.address.region),
    normalizeOptional(identity.address.postalCode),
    normalizeOptional(identity.suite),
    normalizeOptional(identity.listingKey),
    offering,
  ]);
}

const researchEvidenceSchema = z.strictObject({
  kind: z.literal("research"),
  provider: z.string(),
  recordKey: z.string(),
  field: z.string(),
  asOf: z.string().optional(),
  retrievedOn: z.string(),
  dataset: z.string(),
  sourceUrl: z.string().optional(),
});

const evidenceSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("listing"),
    documentId: z.string(),
    digest: z.string(),
    page: z.int(),
    anchor: z.string(),
    bounds: z.strictObject({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).optional(),
    provider: z.string(),
    reportDate: z.string().optional(),
  }),
  researchEvidenceSchema,
  z.strictObject({
    kind: z.literal("partner"),
    rowKey: z.string(),
    attestation: z.string(),
    documentId: z.string().optional(),
  }),
]) satisfies z.ZodType<EvidenceRef>;

function factSchema<T>(value: z.ZodType<T>) {
  const sourced = z.strictObject({
    state: z.literal("sourced"),
    value,
    evidence: z.tuple([evidenceSchema], evidenceSchema),
  });
  return z
    .discriminatedUnion("state", [
      sourced,
      z.strictObject({ state: z.literal("conflict"), choices: z.tuple([sourced, sourced], sourced) }),
      z.strictObject({ state: z.literal("unknown"), reason: z.enum(["not_reported", "unavailable", "unconfirmed"]) }),
    ])
    .optional() satisfies z.ZodType<Fact<T> | undefined>;
}

const areaFact = factSchema(z.strictObject({ amount: z.number(), unit: z.enum(["sq_ft", "acre"]) }));
const assessedFact = factSchema(z.strictObject({ amount: z.number(), unit: z.literal("USD"), taxYear: z.int() }));
const rateFact = factSchema(
  z.strictObject({
    amount: z.union([z.number(), z.tuple([z.number(), z.number()])]),
    unit: z.enum(["USD_per_sq_ft", "USD"]),
    period: z.enum(["month", "year"]),
    basis: z.enum(["base", "all_in", "nnn", "cam"]),
  }),
);
const textFact = factSchema(z.string());

const parcelFactsSchema = z.strictObject({
  buildingArea: areaFact,
  offeredArea: areaFact,
  leasedArea: areaFact,
  landArea: areaFact,
  salePrice: factSchema(z.strictObject({ amount: z.number(), unit: z.literal("USD") })),
  leaseRate: rateFact,
  operatingExpenses: rateFact,
  tenantAllowance: factSchema(z.strictObject({ amount: z.number(), unit: z.enum(["USD", "USD_per_sq_ft"]) })),
  yearBuilt: factSchema(z.int()),
  use: textFact,
  parking: textFact,
  availability: textFact,
  parcelId: textFact,
  ownerOfRecord: textFact,
  assessedValue: assessedFact,
  marketValue: assessedFact,
  taxableValue: assessedFact,
  landUse: textFact,
  zoning: factSchema(z.array(z.string())),
}) satisfies z.ZodType<ListingFacts>;

const parcelChoiceSchema = z.strictObject({
  parcelKey: z.string(),
  countyFips: z.string(),
  parcelId: z.string(),
  geoId: z.string().optional(),
  situsAddress: z.string().optional(),
  ownerOfRecord: z.string().optional(),
  taxYear: z.int().optional(),
  marketValueUsd: z.number().optional(),
  landUse: z.string().optional(),
  provider: z.string(),
  asOf: z.string().optional(),
});

const parcelSourceStatusSchema = z.strictObject({
  source: z.enum(["stratmap", "travis_cad", "travis_tax", "austin_zoning"]),
  provider: z.string(),
  status: z.enum(["matched", "ambiguous", "no_match", "unsupported", "unavailable"]),
  dataset: z.string().optional(),
  rollStatus: z.enum(["certified", "preliminary", "supplemental"]).optional(),
  taxYear: z.int().optional(),
  asOf: z.string().optional(),
  retrievedOn: z.string(),
  reason: z.string().optional(),
});

const parcelTaxSummarySchema = z.strictObject({
  taxYear: z.int(),
  billedAmountUsd: z.number().optional(),
  paidAmountUsd: z.number().optional(),
  delinquent: z.boolean(),
  delinquentAmountUsd: z.number().optional(),
  evidence: researchEvidenceSchema,
});

const matchedParcelSchema = z.strictObject({
  parcelKey: z.string(),
  countyFips: z.string(),
  parcelId: z.string(),
  geoId: z.string().optional(),
  situsAddress: z.string().optional(),
  rollStatus: z.enum(["certified", "preliminary", "supplemental"]).optional(),
  facts: parcelFactsSchema,
  taxSummary: parcelTaxSummarySchema.optional(),
});

const baseFields = {
  candidateId: z.string(),
  baseRevision: z.int(),
  identityKey: z.string(),
  countyFips: z.string().nullable(),
  adapterVersion: z.string(),
  retrievedOn: z.string(),
  sources: z.array(parcelSourceStatusSchema),
};

export const parcelLookupResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ ...baseFields, status: z.literal("matched"), parcel: matchedParcelSchema }),
  z.strictObject({
    ...baseFields,
    status: z.literal("ambiguous"),
    matches: z.tuple([parcelChoiceSchema, parcelChoiceSchema], parcelChoiceSchema),
  }),
  z.strictObject({ ...baseFields, status: z.literal("no_match"), reason: z.string() }),
  z.strictObject({ ...baseFields, status: z.literal("unsupported"), reason: z.string() }),
  z.strictObject({ ...baseFields, status: z.literal("unavailable"), reason: z.string() }),
]);
export type ParcelLookupResult = z.infer<typeof parcelLookupResultSchema>;

export type ParcelLookupRequest = {
  candidateId: string;
  baseRevision: number;
  identity: Candidate["identity"];
  offering: Candidate["offering"];
  countyFips?: string | undefined;
  parcelId?: string | undefined;
  geoId?: string | undefined;
};

type SourcedFact<T> = Extract<Fact<T>, { state: "sourced" }>;

function factValueKey(value: unknown): string {
  if (Array.isArray(value)) {
    return JSON.stringify(value.map((item) => (typeof item === "string" ? item.trim().toUpperCase() : item)));
  }
  if (typeof value === "string") return JSON.stringify(value.trim().toUpperCase());
  if (typeof value === "object" && value !== null) {
    return JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
  }
  return JSON.stringify(value);
}

function evidenceKey(ref: EvidenceRef): string {
  switch (ref.kind) {
    case "listing":
      return `listing:${ref.documentId}:${ref.digest}:${ref.page}:${ref.anchor}`;
    case "research":
      return `research:${ref.provider}:${ref.dataset}:${ref.recordKey}:${ref.field}`;
    case "partner":
      return `partner:${ref.rowKey}:${ref.attestation}`;
  }
}

function mergeEvidence(
  existing: readonly [EvidenceRef, ...EvidenceRef[]],
  incoming: readonly [EvidenceRef, ...EvidenceRef[]],
): [EvidenceRef, ...EvidenceRef[]] {
  const seen = new Set(existing.map(evidenceKey));
  const merged: [EvidenceRef, ...EvidenceRef[]] = [...existing];
  for (const ref of incoming) {
    const key = evidenceKey(ref);
    if (seen.has(key) || merged.length >= 12) continue;
    seen.add(key);
    merged.push(ref);
  }
  return merged;
}

function foldSourcedChoice<T>(existing: Fact<T> | undefined, incoming: SourcedFact<T>): Fact<T> {
  if (!existing || existing.state === "unknown") return incoming;
  const incomingKey = factValueKey(incoming.value);
  if (existing.state === "sourced") {
    if (factValueKey(existing.value) === incomingKey) {
      return {
        state: "sourced",
        value: existing.value,
        evidence: mergeEvidence(existing.evidence, incoming.evidence),
      };
    }
    return { state: "conflict", choices: [existing, incoming] };
  }
  let matched = false;
  const updated = existing.choices.map((choice) => {
    if (factValueKey(choice.value) !== incomingKey) return choice;
    matched = true;
    return {
      state: "sourced" as const,
      value: choice.value,
      evidence: mergeEvidence(choice.evidence, incoming.evidence),
    };
  });
  if (!matched && updated.length < 12) updated.push(incoming);
  const [first, second, ...rest] = updated;
  if (!first || !second) return incoming;
  return { state: "conflict", choices: [first, second, ...rest] };
}

function mergeSingleFact<T>(existing: Fact<T> | undefined, incoming: Fact<T> | undefined): Fact<T> | undefined {
  if (!incoming) return existing;
  if (incoming.state === "unknown") {
    if (existing && existing.state !== "unknown") return existing;
    return incoming;
  }
  if (incoming.state === "sourced") return foldSourcedChoice(existing, incoming);
  let current = existing;
  for (const choice of incoming.choices) {
    current = foldSourcedChoice(current, choice);
  }
  return current;
}

export function mergeCandidateParcelFacts(
  existing: ListingFacts,
  incoming: ListingFacts,
  options: { includeOwnerOfRecord: boolean },
): ListingFacts {
  const parcelId = mergeSingleFact(existing.parcelId, incoming.parcelId);
  const ownerOfRecord = options.includeOwnerOfRecord
    ? mergeSingleFact(existing.ownerOfRecord, incoming.ownerOfRecord)
    : existing.ownerOfRecord;
  const assessedValue = mergeSingleFact(existing.assessedValue, incoming.assessedValue);
  const marketValue = mergeSingleFact(existing.marketValue, incoming.marketValue);
  const taxableValue = mergeSingleFact(existing.taxableValue, incoming.taxableValue);
  const buildingArea = mergeSingleFact(existing.buildingArea, incoming.buildingArea);
  const landArea = mergeSingleFact(existing.landArea, incoming.landArea);
  const yearBuilt = mergeSingleFact(existing.yearBuilt, incoming.yearBuilt);
  const landUse = mergeSingleFact(existing.landUse, incoming.landUse);
  const zoning = mergeSingleFact(existing.zoning, incoming.zoning);
  return {
    ...existing,
    ...(parcelId !== undefined && { parcelId }),
    ...(ownerOfRecord !== undefined && { ownerOfRecord }),
    ...(assessedValue !== undefined && { assessedValue }),
    ...(marketValue !== undefined && { marketValue }),
    ...(taxableValue !== undefined && { taxableValue }),
    ...(buildingArea !== undefined && { buildingArea }),
    ...(landArea !== undefined && { landArea }),
    ...(yearBuilt !== undefined && { yearBuilt }),
    ...(landUse !== undefined && { landUse }),
    ...(zoning !== undefined && { zoning }),
  };
}
