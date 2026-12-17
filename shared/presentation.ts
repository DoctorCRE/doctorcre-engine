import { z } from "zod";
import type {
	Candidate,
	CandidateBatch,
	CandidateInput,
	EvidenceRef,
	ListingFacts,
	Presentation,
	PresentationCommand,
	PresentationDraft,
	PresentationEdit,
	PresentationSave,
	ReviewTarget,
	Stop,
} from "./presentation-wire.ts";

export type * from "./presentation-wire.ts";

const id = z.uuid().transform((value) => value.toLowerCase());
const label = z.string().trim().min(1).max(300);
const note = z.string().trim().min(1).max(2400);
export const presentationDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const baseRevision = z.int().min(0).max(2_147_483_646);
const revision = baseRevision.min(1);
export const presentationPageSchema = z.int().min(1).max(1000);
const point = z.tuple([
	z.number().min(-180).max(180),
	z.number().min(-90).max(90),
]);
const boxShape = {
	x: z.number().nonnegative().max(20_000),
	y: z.number().nonnegative().max(20_000),
	width: z.number().positive().max(20_000),
	height: z.number().positive().max(20_000),
};
const box = z.strictObject(boxShape);

const listingEvidence = z.strictObject({
	kind: z.literal("listing"),
	documentId: id,
	digest: presentationDigestSchema,
	page: presentationPageSchema,
	anchor: label,
	bounds: box.optional(),
	provider: label,
	reportDate: z.iso.date().optional(),
});
const researchEvidence = z.strictObject({
	kind: z.literal("research"),
	provider: label,
	recordKey: label,
	field: label,
	asOf: z.iso.date().optional(),
	retrievedOn: z.iso.date(),
	dataset: label,
	sourceUrl: z.httpUrl().max(2048).optional(),
});
const partnerEvidence = z.strictObject({
	kind: z.literal("partner"),
	rowKey: label,
	attestation: note,
	documentId: id.optional(),
});
const presentationEvidenceSchema = z.discriminatedUnion("kind", [
	listingEvidence,
	researchEvidence,
	partnerEvidence,
]) satisfies z.ZodType<EvidenceRef>;

function factStates<S extends z.ZodType, E extends z.ZodType>(
	value: S,
	evidence: E,
) {
	const sourced = z.strictObject({
		state: z.literal("sourced"),
		value,
		evidence: z
			.tuple([evidence], evidence)
			.refine((sources) => sources.length <= 12),
	});
	return z.discriminatedUnion("state", [
		sourced,
		z.strictObject({
			state: z.literal("conflict"),
			choices: z
				.tuple([sourced, sourced], sourced)
				.refine((choices) => choices.length <= 12),
		}),
		z.strictObject({
			state: z.literal("unknown"),
			reason: z.enum(["not_reported", "unavailable", "unconfirmed"]),
		}),
	]);
}

export function factSchema<S extends z.ZodType>(value: S) {
	return factStates(value, presentationEvidenceSchema);
}

const area = z.strictObject({
	amount: z.number().positive(),
	unit: z.enum(["sq_ft", "acre"]),
});
const price = z.strictObject({
	amount: z.number().nonnegative(),
	unit: z.literal("USD"),
});
const rateAmount = z.number().nonnegative();
const rate = z.strictObject({
	amount: z.union([
		rateAmount,
		z.tuple([rateAmount, rateAmount]).refine(([low, high]) => low <= high),
	]),
	unit: z.enum(["USD_per_sq_ft", "USD"]),
	period: z.enum(["month", "year"]),
	basis: z.enum(["base", "all_in", "nnn", "cam"]),
});
const assessedAmount = price.extend({ taxYear: z.int().min(1900).max(2200) });
const allowance = z.strictObject({
	amount: z.number().nonnegative(),
	unit: z.enum(["USD", "USD_per_sq_ft"]),
});
export const listingFactsSchema = listingFacts(
	presentationEvidenceSchema,
) satisfies z.ZodType<ListingFacts>;

export function listingFacts<E extends z.ZodType>(evidence: E) {
	return z.strictObject({
		buildingArea: factStates(area, evidence).optional(),
		offeredArea: factStates(area, evidence).optional(),
		leasedArea: factStates(area, evidence).optional(),
		landArea: factStates(area, evidence).optional(),
		salePrice: factStates(price, evidence).optional(),
		leaseRate: factStates(rate, evidence).optional(),
		operatingExpenses: factStates(rate, evidence).optional(),
		tenantAllowance: factStates(allowance, evidence).optional(),
		yearBuilt: factStates(z.int().min(1800).max(2100), evidence).optional(),
		use: factStates(label, evidence).optional(),
		parking: factStates(label, evidence).optional(),
		availability: factStates(label, evidence).optional(),
		parcelId: factStates(label, evidence).optional(),
		ownerOfRecord: factStates(label, evidence).optional(),
		assessedValue: factStates(assessedAmount, evidence).optional(),
		marketValue: factStates(assessedAmount, evidence).optional(),
		taxableValue: factStates(assessedAmount, evidence).optional(),
		landUse: factStates(label, evidence).optional(),
		zoning: factStates(z.array(label).min(1).max(20), evidence).optional(),
	});
}

const identity = z.strictObject({
	address: z.strictObject({
		street: label,
		city: label.optional(),
		region: z
			.string()
			.regex(/^[A-Z]{2}$/)
			.optional(),
		postalCode: z
			.string()
			.regex(/^\d{5}(?:-\d{4})?$/)
			.optional(),
	}),
	suite: label.optional(),
	listingKey: label.optional(),
});
const locator = z.strictObject({
	point,
	precision: z.enum(["approximate", "reviewed_destination"]),
	source: presentationEvidenceSchema,
});
const media = z.strictObject({
	cropId: id,
	kind: z.enum(["photo", "floor_plan"]),
	approval: z.enum(["held", "website", "tour", "both"]),
});
const mediaList = z.array(media).max(40);
const candidateInputSchema = z.strictObject({
	source: presentationEvidenceSchema,
	identity,
	propertyId: id.optional(),
	offering: z.enum(["sale", "lease", "sale_and_lease"]),
	facts: listingFactsSchema,
	locator: locator.optional(),
	media: mediaList,
}) satisfies z.ZodType<CandidateInput>;
export const candidateSchema = candidateInputSchema.extend({
	id,
	websiteNote: note.optional(),
}) satisfies z.ZodType<Candidate>;

export const candidateBatchSchema = z.strictObject({
	schemaVersion: z.literal(1),
	candidates: z.array(candidateInputSchema).min(1).max(100),
}) satisfies z.ZodType<CandidateBatch>;

const destination = z.discriminatedUnion("state", [
	z.strictObject({ state: z.literal("pending") }),
	z.strictObject({
		state: z.literal("reviewed"),
		point,
		address: label,
		source: presentationEvidenceSchema,
	}),
]);
export const stopSchema = z.strictObject({
	id,
	candidateId: id,
	appointmentLocal: z.iso.time({ precision: -1 }).optional(),
	visitMinutes: z.int().positive().max(1440).optional(),
	destination,
}) satisfies z.ZodType<Stop>;
const tourPlanRef = z.strictObject({ planId: id, baseRevision });
const tour = z.strictObject({
	target: z.union([
		z.strictObject({ date: z.iso.date(), timeZone: label }),
		tourPlanRef,
	]),
	stops: z.array(stopSchema).max(100),
});

const brand = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("practice") }),
	z.strictObject({ kind: z.literal("approved"), brandId: id }),
]);
const order = z
	.array(id)
	.max(100)
	.refine((ids) => ids.length === new Set(ids).size);
export const presentationSchema = z
	.strictObject({
		candidates: z.record(id, candidateSchema),
		websiteOrder: order,
		tour: tour.optional(),
		brand,
	})
	.refine(
		({ candidates, websiteOrder, tour }) =>
			Object.entries(candidates).every(
				([key, candidate]) => key === candidate.id,
			) &&
			websiteOrder.length === Object.keys(candidates).length &&
			websiteOrder.every((key) => Object.hasOwn(candidates, key)) &&
			(!tour ||
				(new Set(tour.stops.map((stop) => stop.id)).size ===
					tour.stops.length &&
					tour.stops.every(({ candidateId }) =>
						Object.hasOwn(candidates, candidateId),
					))),
	) satisfies z.ZodType<Presentation>;

export const reviewTargetSchema = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("website"),
		revision,
		digest: presentationDigestSchema,
		websiteBase: z.strictObject({ releaseId: id, revision }).nullable(),
	}),
	z.strictObject({
		kind: z.literal("tour"),
		revision,
		digest: presentationDigestSchema,
		planBase: tourPlanRef.nullable(),
		tourReleaseBase: z
			.strictObject({ releaseId: id, itineraryId: id })
			.nullable(),
		pdf: presentationDigestSchema,
	}),
]) satisfies z.ZodType<ReviewTarget>;

const presentationEditSchema = z.discriminatedUnion("op", [
	z.strictObject({ op: z.literal("dropCandidate"), candidateId: id }),
	z.strictObject({
		op: z.literal("setCandidateIdentity"),
		candidateId: id,
		identity,
		offering: candidateSchema.shape.offering,
	}),
	z.strictObject({ op: z.literal("setWebsiteOrder"), candidateIds: order }),
	z.strictObject({ op: z.literal("setTourOrder"), stopIds: order }),
	z.strictObject({ op: z.literal("setTour"), tour }),
	z.strictObject({
		op: z.literal("setSourcedFact"),
		candidateId: id,
		facts: listingFactsSchema,
	}),
	z.strictObject({
		op: z.literal("setWebsiteNote"),
		candidateId: id,
		note: note.nullable(),
	}),
	z.strictObject({
		op: z.literal("setMediaApproval"),
		candidateId: id,
		cropId: id,
		approval: media.shape.approval,
	}),
]) satisfies z.ZodType<PresentationEdit>;

export const presentationCommandSchema = z.discriminatedUnion("command", [
	z.strictObject({
		command: z.literal("stageCandidates"),
		baseRevision,
		idempotencyKey: id,
		batch: candidateBatchSchema,
	}),
	z.strictObject({
		command: z.literal("applyPresentationEdits"),
		baseRevision,
		idempotencyKey: id,
		operations: z.array(presentationEditSchema).min(1).max(100),
	}),
]) satisfies z.ZodType<PresentationCommand>;
const snapshot = { revision: baseRevision, presentation: presentationSchema };
export const presentationSaveSchema = z.strictObject({
	...snapshot,
	replayed: z.literal(true).optional(),
}) satisfies z.ZodType<PresentationSave>;
export const presentationDraftSchema = z.strictObject({
	...snapshot,
	properties: z.array(
		z.strictObject({ id, address: z.string(), name: z.string().nullable() }),
	),
}) satisfies z.ZodType<PresentationDraft>;
