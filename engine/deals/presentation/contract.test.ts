import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
	type CandidateInput,
	candidateBatchSchema,
	type Presentation,
} from "../../../shared/presentation.ts";
import { projectWebsitePresentation } from "../../../shared/presentation-release.ts";

test("candidate batches reject unsupported units and unsourced numbers", () => {
	const candidate = {
		source: { kind: "partner", rowKey: "one", attestation: "Measured suite" },
		identity: { address: { street: "Example Arcade" } },
		offering: "lease",
		facts: {},
		media: [],
	};
	const check = (offeredArea: object) =>
		candidateBatchSchema.safeParse({
			schemaVersion: 1,
			candidates: [{ ...candidate, facts: { offeredArea } }],
		}).success;
	assert.equal(
		check({
			state: "sourced",
			value: { amount: 3, unit: "desk" },
			evidence: [candidate.source],
		}),
		false,
	);
	assert.equal(
		check({
			state: "sourced",
			value: { amount: 3, unit: "sq_ft" },
			evidence: [],
		}),
		false,
	);
	assert.equal(
		check({
			state: "sourced",
			value: { amount: 3, unit: "sq_ft" },
			evidence: [candidate.source],
		}),
		true,
	);
});

test("website keeps distinct suites while compatibility follows the first reviewed suite", () => {
	const propertyId = randomUUID();
	const first = randomUUID();
	const second = randomUUID();
	const firstPhoto = randomUUID();
	const secondPhoto = randomUUID();
	const candidate = (
		id: string,
		suite: string,
		cropId: string,
		amount: number,
	) => {
		const source = {
			kind: "listing",
			documentId: randomUUID(),
			digest: "a".repeat(64),
			page: 1,
			anchor: "line one",
			provider: "Example listings",
		} satisfies CandidateInput["source"];
		return {
			id,
			source,
			propertyId,
			identity: { address: { street: "Example Arcade" }, suite },
			offering: "lease",
			facts: {
				offeredArea: {
					state: "sourced",
					value: { unit: "sq_ft", amount },
					evidence: [source],
				},
			},
			media: [{ cropId, kind: "photo", approval: "website" }],
		} satisfies Presentation["candidates"][string];
	};
	const draft: Presentation = {
		candidates: {
			[first]: candidate(first, "A", firstPhoto, 500),
			[second]: candidate(second, "B", secondPhoto, 800),
		},
		websiteOrder: [second, first],
		brand: { kind: "practice" },
	};
	const result = projectWebsitePresentation(draft);
	assert.deepEqual(
		result.candidates.map((row) => [
			row.id,
			row.media[0]?.cropId,
			row.facts.offeredArea,
		]),
		[
			[
				second,
				secondPhoto,
				{
					state: "sourced",
					value: { unit: "sq_ft", amount: 800 },
					evidence: [{ provider: "Example listings", page: 1 }],
				},
			],
			[
				first,
				firstPhoto,
				{
					state: "sourced",
					value: { unit: "sq_ft", amount: 500 },
					evidence: [{ provider: "Example listings", page: 1 }],
				},
			],
		],
	);
	assert.deepEqual(result.compatibility, [
		{ propertyId, candidateId: second, photoCropId: secondPhoto },
	]);
	assert.deepEqual(
		projectWebsitePresentation({
			...draft,
			candidates: {
				...draft.candidates,
				[second]: { ...candidate(second, "B", secondPhoto, 800), media: [] },
			},
		}).compatibility,
		[{ propertyId, candidateId: second }],
	);
});

test("Doc review binds a revision and guidance names only supported targets", async () => {
	const { factSchema, reviewTargetSchema, stopSchema } = await import(
		"../../../shared/presentation.ts"
	);
	const { presentationGuidanceSchema } = await import(
		"../../../shared/presentation-guidance.ts"
	);
	const { z } = await import("zod");
	const review = {
		kind: "tour",
		revision: 3,
		digest: "a".repeat(64),
		planBase: null,
		tourReleaseBase: null,
		pdf: "b".repeat(64),
	} satisfies import("../../../shared/presentation.ts").ReviewTarget;
	assert.deepEqual(reviewTargetSchema.parse(review), review);
	assert.equal(
		reviewTargetSchema.safeParse({ ...review, revision: 0 }).success,
		false,
	);
	const stop: import("../../../shared/presentation.ts").Stop = {
		id: randomUUID(),
		candidateId: randomUUID(),
		destination: { state: "pending" },
	};
	assert.equal(stopSchema.safeParse(stop).success, true);
	assert.equal(
		stopSchema.safeParse({ ...stop, appointmentLocal: "24:00" }).success,
		false,
	);
	assert.equal(
		factSchema(z.number()).safeParse({
			state: "sourced",
			value: 100,
			evidence: [],
		}).success,
		false,
	);
	const alias = {
		itemId: randomUUID(),
		version: 1,
		kind: "heading_alias",
		provider: "Example provider",
		heading: "Space available",
		field: "offeredArea",
		unit: "sq_ft",
	};
	assert.equal(
		presentationGuidanceSchema.safeParse({ ...alias, field: "accessRole" })
			.success,
		false,
	);
	const read: import("../../../shared/presentation-guidance.ts").PresentationGuidanceReader =
		async () => [presentationGuidanceSchema.parse(alias)];
	assert.deepEqual(
		await read({
			dealId: randomUUID(),
			partnerId: randomUUID(),
			effectiveOn: "2030-01-01",
		}),
		[alias],
	);
});
