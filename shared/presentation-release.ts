import { z } from "zod";
import {
	type Candidate,
	candidateSchema,
	type EvidenceRef,
	type Fact,
	listingFacts,
	type Presentation,
	presentationDigestSchema,
	presentationPageSchema,
} from "./presentation.ts";

const citation = z.strictObject({
	provider: z.string().trim().min(1).max(300),
	reportDate: z.iso.date().optional(),
	page: presentationPageSchema.optional(),
});
const publicFacts = listingFacts(citation);
const publicMedia = z.strictObject({
	cropId: z.uuid(),
	kind: candidateSchema.shape.media.element.shape.kind,
});
const publicIdentity = candidateSchema.shape.identity.omit({
	listingKey: true,
});
const releaseCandidate = z.strictObject({
	id: z.uuid(),
	propertyId: z.uuid().optional(),
	identity: publicIdentity,
	offering: candidateSchema.shape.offering,
	facts: publicFacts,
	locator: candidateSchema.shape.locator
		.unwrap()
		.omit({ source: true })
		.optional(),
	media: z.array(publicMedia),
	websiteNote: candidateSchema.shape.websiteNote,
});
const compatibilityRow = z.strictObject({
	propertyId: z.uuid(),
	candidateId: z.uuid(),
	photoCropId: z.uuid().optional(),
});
const websitePresentationSchema = z.strictObject({
	candidates: z.array(releaseCandidate).max(100),
	compatibility: z.array(compatibilityRow).max(100),
});
export type WebsitePresentation = z.infer<typeof websitePresentationSchema>;

export const approvedBrandSchema = z.strictObject({
	name: z.string().trim().min(1).max(300),
	disclosure: z.string().trim().min(1).max(2400).optional(),
	primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
	accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
	logoAssetId: z.uuid().optional(),
});
const releaseFields = {
	schemaVersion: z.literal(1),
	templateVersion: z.int().positive(),
	brand: approvedBrandSchema,
	assets: z
		.array(z.strictObject({ id: z.uuid(), sha256: presentationDigestSchema }))
		.max(4000),
};
export const releaseProjectionSchema = z.discriminatedUnion("kind", [
	websitePresentationSchema.extend({
		...releaseFields,
		kind: z.literal("website"),
	}),
	z.strictObject({
		...releaseFields,
		kind: z.literal("tour"),
		itineraryId: z.uuid(),
		candidates: z.array(releaseCandidate).max(100),
		pdf: presentationDigestSchema,
	}),
]);
export type ReleaseProjection = z.infer<typeof releaseProjectionSchema>;

function publicCitation(evidence: EvidenceRef): z.infer<typeof citation> {
	switch (evidence.kind) {
		case "listing":
			return {
				provider: evidence.provider,
				...(evidence.reportDate && { reportDate: evidence.reportDate }),
				page: evidence.page,
			};
		case "research":
			return {
				provider: evidence.provider,
				...(evidence.asOf && { reportDate: evidence.asOf }),
			};
		case "partner":
			return { provider: "Broker" };
	}
}

function projectFact<T>(fact: Fact<T>) {
	const sourced = ({
		value,
		evidence,
	}: Extract<Fact<T>, { state: "sourced" }>) => ({
		state: "sourced",
		value,
		evidence: evidence.map(publicCitation),
	});
	switch (fact.state) {
		case "sourced":
			return sourced(fact);
		case "conflict":
			return { state: fact.state, choices: fact.choices.map(sourced) };
		case "unknown":
			return fact;
	}
}

function projectCandidate(
	candidate: Candidate,
	audience: "website" | "tour",
): z.infer<typeof releaseCandidate> {
	const {
		id,
		propertyId,
		offering,
		identity,
		facts,
		locator,
		media,
		websiteNote,
	} = candidate;
	return releaseCandidate.parse({
		id,
		propertyId,
		offering,
		identity: { address: identity.address, suite: identity.suite },
		facts: Object.fromEntries(
			Object.entries(facts).flatMap(([field, fact]) =>
				fact ? [[field, projectFact<unknown>(fact)]] : [],
			),
		),
		locator: locator && { point: locator.point, precision: locator.precision },
		media: media
			.filter(({ approval }) => approval === audience || approval === "both")
			.map(({ cropId, kind }) => ({ cropId, kind })),
		websiteNote: audience === "website" ? websiteNote : undefined,
	});
}

export function projectWebsitePresentation(
	presentation: Presentation,
): WebsitePresentation {
	const candidates = presentation.websiteOrder.map((id) => {
		const candidate = presentation.candidates[id];
		if (!candidate)
			throw new Error("Website order references a missing candidate");
		return projectCandidate(candidate, "website");
	});
	const compatibility = new Map<string, z.infer<typeof compatibilityRow>>();
	for (const { id, propertyId, media } of candidates) {
		if (!propertyId || compatibility.has(propertyId)) continue;
		const photo = media.find(({ kind }) => kind === "photo");
		compatibility.set(propertyId, {
			propertyId,
			candidateId: id,
			...(photo && { photoCropId: photo.cropId }),
		});
	}
	return websitePresentationSchema.parse({
		candidates,
		compatibility: [...compatibility.values()],
	});
}
