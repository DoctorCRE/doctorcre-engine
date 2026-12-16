import { z } from "zod";
import type {
  Candidate,
  EvidenceRef,
  Fact,
  ListingFacts,
  Presentation,
  PresentationDraft,
  PresentationSave,
} from "../../../../shared/presentation-wire.ts";

const point = z.tuple([z.number(), z.number()]);
const evidence = z.discriminatedUnion("kind", [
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
  z.strictObject({
    kind: z.literal("research"),
    provider: z.string(),
    recordKey: z.string(),
    field: z.string(),
    asOf: z.string().optional(),
    retrievedOn: z.string(),
    dataset: z.string(),
    sourceUrl: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal("partner"),
    rowKey: z.string(),
    attestation: z.string(),
    documentId: z.string().optional(),
  }),
]) satisfies z.ZodType<EvidenceRef>;

function fact<T>(value: z.ZodType<T>) {
  const sourced = z.strictObject({ state: z.literal("sourced"), value, evidence: z.tuple([evidence], evidence) });
  return z
    .discriminatedUnion("state", [
      sourced,
      z.strictObject({ state: z.literal("conflict"), choices: z.tuple([sourced, sourced], sourced) }),
      z.strictObject({ state: z.literal("unknown"), reason: z.enum(["not_reported", "unavailable", "unconfirmed"]) }),
    ])
    .optional() satisfies z.ZodType<Fact<T> | undefined>;
}

const area = fact(z.strictObject({ amount: z.number(), unit: z.enum(["sq_ft", "acre"]) }));
const rate = fact(
  z.strictObject({
    amount: z.union([z.number(), z.tuple([z.number(), z.number()])]),
    unit: z.enum(["USD_per_sq_ft", "USD"]),
    period: z.enum(["month", "year"]),
    basis: z.enum(["base", "all_in", "nnn", "cam"]),
  }),
);
const assessed = fact(z.strictObject({ amount: z.number(), unit: z.literal("USD"), taxYear: z.int() }));
const text = fact(z.string());
const facts = z.strictObject({
  buildingArea: area,
  offeredArea: area,
  leasedArea: area,
  landArea: area,
  salePrice: fact(z.strictObject({ amount: z.number(), unit: z.literal("USD") })),
  leaseRate: rate,
  operatingExpenses: rate,
  tenantAllowance: fact(z.strictObject({ amount: z.number(), unit: z.enum(["USD", "USD_per_sq_ft"]) })),
  yearBuilt: fact(z.int()),
  use: text,
  parking: text,
  availability: text,
  parcelId: text,
  ownerOfRecord: text,
  assessedValue: assessed,
  marketValue: assessed,
  taxableValue: assessed,
  landUse: text,
  zoning: fact(z.array(z.string())),
}) satisfies z.ZodType<ListingFacts>;

const candidate = z.strictObject({
  id: z.string(),
  source: evidence,
  identity: z.strictObject({
    address: z.strictObject({
      street: z.string(),
      city: z.string().optional(),
      region: z.string().optional(),
      postalCode: z.string().optional(),
    }),
    suite: z.string().optional(),
    listingKey: z.string().optional(),
  }),
  propertyId: z.string().optional(),
  offering: z.enum(["sale", "lease", "sale_and_lease"]),
  facts,
  locator: z
    .strictObject({ point, precision: z.enum(["approximate", "reviewed_destination"]), source: evidence })
    .optional(),
  media: z.array(
    z.strictObject({
      cropId: z.string(),
      kind: z.enum(["photo", "floor_plan"]),
      approval: z.enum(["held", "website", "tour", "both"]),
    }),
  ),
  websiteNote: z.string().optional(),
}) satisfies z.ZodType<Candidate>;

const tourPlan = z.strictObject({ planId: z.string(), baseRevision: z.int() });
const presentation = z.strictObject({
  candidates: z.record(z.string(), candidate),
  websiteOrder: z.array(z.string()),
  tour: z
    .strictObject({
      target: z.union([z.strictObject({ date: z.string(), timeZone: z.string() }), tourPlan]),
      stops: z.array(
        z.strictObject({
          id: z.string(),
          candidateId: z.string(),
          appointmentLocal: z.string().optional(),
          visitMinutes: z.int().optional(),
          destination: z.discriminatedUnion("state", [
            z.strictObject({ state: z.literal("pending") }),
            z.strictObject({ state: z.literal("reviewed"), point, address: z.string(), source: evidence }),
          ]),
        }),
      ),
    })
    .optional(),
  brand: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("practice") }),
    z.strictObject({ kind: z.literal("approved"), brandId: z.string() }),
  ]),
}) satisfies z.ZodType<Presentation>;

export const presentationSaveSchema = z.strictObject({
  revision: z.int(),
  presentation,
  replayed: z.literal(true).optional(),
}) satisfies z.ZodType<PresentationSave>;

export const presentationDraftSchema = z.strictObject({
  revision: z.int(),
  presentation,
  properties: z.array(z.strictObject({ id: z.string(), address: z.string(), name: z.string().nullable() })),
}) satisfies z.ZodType<PresentationDraft>;
