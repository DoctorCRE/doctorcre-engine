import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type {
	Candidate,
	ListingFacts,
	Presentation,
} from "../../../shared/presentation.ts";
import { guidanceFixture } from "../../knowledge/presentation.test-support.ts";
import type { GuidanceBody } from "../../knowledge/presentation.ts";
import { SaveRefusal } from "../../save.ts";
import {
	readPresentationLessons,
	requireCurrentGuidance,
	resolveHeadingAlias,
	stagePresentationLesson,
} from "./doc-guidance.ts";

const provider = "Example Listing Co";
const documentId = randomUUID();
const listing = (anchor: string) => ({
	kind: "listing" as const,
	documentId,
	digest: "a".repeat(64),
	page: 1,
	anchor,
	provider,
});
const offered = (amount: number, anchor = "Page 1 row 1 · Space available") =>
	({
		offeredArea: {
			state: "sourced",
			value: { amount, unit: "sq_ft" },
			evidence: [listing(anchor)],
		},
	}) satisfies ListingFacts;

function presentation(id: string, facts: ListingFacts): Presentation {
	const candidate: Candidate = {
		id,
		source: listing("Page 1 details"),
		identity: {
			address: { street: "100 Example Way", city: "Sampleton", region: "AR" },
			suite: "Suite 210",
		},
		offering: "lease",
		facts: {
			...facts,
			use: {
				state: "sourced",
				value: "Example medical office",
				evidence: [listing("Page 1 row 1 · Property type")],
			},
			yearBuilt: {
				state: "conflict",
				choices: [
					{
						state: "sourced",
						value: 1987,
						evidence: [listing("Page 1 row 2 · Year built")],
					},
					{
						state: "sourced",
						value: 1988,
						evidence: [listing("Page 1 row 2 · Year built")],
					},
				],
			},
		},
		media: [],
	};
	return {
		candidates: { [id]: candidate },
		websiteOrder: [id],
		brand: { kind: "practice" },
	};
}

type Fixture = Awaited<ReturnType<typeof guidanceFixture>>;
async function saveRevisions(
	f: Fixture,
	deal: string,
	user: string,
	revisions: Presentation[],
) {
	for (const saved of revisions)
		await f.db.query(
			`insert into deal_presentation_revision (deal_id, revision, presentation, saved_by)
			select $1, coalesce(max(revision), 0) + 1, $2, $3 from deal_presentation_revision where deal_id = $1`,
			[deal, JSON.stringify(saved), user],
		);
}

const aliasBody: Extract<GuidanceBody, { kind: "heading_alias" }> = {
	kind: "heading_alias",
	provider,
	heading: "Space available",
	field: "offeredArea",
	unit: "sq_ft",
};

test("a correction repeated across deals suggests a value-free alias that stages once", async (t) => {
	const f = await guidanceFixture(t);
	const one = randomUUID();
	const two = randomUUID();
	await saveRevisions(f, f.deal, f.joe, [
		presentation(one, {}),
		presentation(one, offered(2400)),
	]);
	const lessons = (user: "joe" | "dell") =>
		f.as(user, (tx) => readPresentationLessons(tx));
	assert.deepEqual(
		(await lessons("joe")).suggestions,
		[],
		"one deal is not yet a pattern",
	);
	await saveRevisions(f, f.otherDeal, f.joe, [
		presentation(two, {}),
		presentation(two, offered(1800, "Page 2 row 4 · Space available")),
		presentation(two, offered(1850, "Page 2 row 4 · Space available")),
	]);
	const { suggestions } = await lessons("joe");
	assert.deepEqual(suggestions, [
		{ body: aliasBody, deals: 2, corrections: 3 },
	]);
	assert.doesNotMatch(
		JSON.stringify(suggestions),
		/2400|1800|1850|Example Way|Suite 210/,
	);
	await saveRevisions(f, f.deal, f.dell, [presentation(one, offered(2400))]);
	await saveRevisions(f, f.otherDeal, f.dell, [
		presentation(two, offered(1850, "Page 2 row 4 · Space available")),
	]);
	assert.deepEqual(
		(await lessons("dell")).suggestions,
		[],
		"one partner's corrections stay private evidence",
	);

	const staged = await f.as("joe", (tx) =>
		stagePresentationLesson(tx, {
			dealId: f.deal,
			scope: "personal",
			body: aliasBody,
		}),
	);
	assert.equal(staged.staged, true);
	const after = await lessons("joe");
	assert.deepEqual(
		after.suggestions,
		[],
		"a staged lesson is not suggested again",
	);
	assert.deepEqual(after.reviews, [
		{
			itemId: staged.itemId,
			version: staged.version,
			status: "proposed",
			scope: "personal",
			body: aliasBody,
		},
	]);
	assert.deepEqual(
		await f.as("joe", (tx) =>
			stagePresentationLesson(tx, {
				dealId: f.deal,
				scope: "personal",
				body: aliasBody,
			}),
		),
		{ ...staged, staged: false },
	);
});

test("only listing corrections, not imports or partner attestations, suggest an alias", async (t) => {
	const f = await guidanceFixture(t);
	for (const deal of [f.deal, f.otherDeal]) {
		const id = randomUUID();
		await saveRevisions(f, deal, f.joe, [
			{ candidates: {}, websiteOrder: [], brand: { kind: "practice" } },
			presentation(id, offered(1200)),
			presentation(id, offered(1200)),
			presentation(id, {
				offeredArea: {
					state: "sourced",
					value: { amount: 1300, unit: "sq_ft" },
					evidence: [
						{
							kind: "partner",
							rowKey: "area",
							attestation: "Measured on site",
						},
					],
				},
			}),
		]);
	}
	assert.deepEqual(
		(await f.as("joe", (tx) => readPresentationLessons(tx))).suggestions,
		[],
	);
});

test("a lesson naming the deal's client facts is refused for every scope", async (t) => {
	const f = await guidanceFixture(t);
	await saveRevisions(f, f.deal, f.joe, [
		presentation(randomUUID(), offered(2400)),
	]);
	const copy = (text: string) =>
		({ kind: "presentation_copy", text }) satisfies GuidanceBody;
	for (const [scope, body] of [
		["shared", copy("Mention the 2,400 square feet first.")],
		["personal", copy("Open with 100 example way.")],
		["shared", copy("Lead with Suite 210.")],
		["personal", copy("Say it suits an example medical office.")],
		["shared", copy("Treat Example Cedar Lease as the model.")],
		["personal", copy("Note it was built around 1987.")],
		["shared", { ...aliasBody, heading: "100 Example Way" }],
	] as const)
		await assert.rejects(
			f.as("joe", (tx) =>
				stagePresentationLesson(tx, { dealId: f.deal, scope, body }),
			),
			(error) =>
				error instanceof SaveRefusal &&
				error.refusal.status === 422 &&
				error.refusal.error === "invalid_field_value",
			JSON.stringify(body),
		);
	const saved = await f.as("joe", (tx) =>
		stagePresentationLesson(tx, {
			dealId: f.deal,
			scope: "shared",
			body: {
				kind: "presentation_copy",
				text: "Lead each card with the parking ratio.",
			},
		}),
	);
	assert.equal(saved.staged, true);
	const { rows } = await f.db.query<{
		locator: string | null;
		deal_id: string | null;
	}>("select locator, deal_id from knowledge_source where item_id = $1", [
		saved.itemId,
	]);
	assert.deepEqual(rows, [
		{ locator: "Accepted presentation corrections", deal_id: null },
	]);
});

test("an alias whose field never takes its unit is refused", async (t) => {
	const f = await guidanceFixture(t);
	await assert.rejects(
		f.as("joe", (tx) =>
			stagePresentationLesson(tx, {
				dealId: f.deal,
				scope: "shared",
				body: { ...aliasBody, unit: "USD" },
			}),
		),
		(error) =>
			error instanceof SaveRefusal &&
			error.refusal.status === 422 &&
			error.refusal.error === "invalid_field_value",
	);
});

const ref = (version: number) => ({ itemId: randomUUID(), version });
const approvedAlias = (overrides: Partial<typeof aliasBody> = {}) => ({
	...aliasBody,
	...ref(1),
	...overrides,
});

test("an approved alias resolves only its exact provider heading and never a looser unit", () => {
	const exact = approvedAlias();
	const copy = {
		kind: "presentation_copy" as const,
		text: "Example",
		...ref(1),
	};
	assert.deepEqual(
		resolveHeadingAlias([copy, exact], {
			provider,
			heading: "Space available",
		}),
		{ field: "offeredArea", unit: "sq_ft", itemId: exact.itemId, version: 1 },
	);
	for (const heading of [
		{ provider, heading: "space available" },
		{ provider, heading: "Space available now" },
		{ provider: "Other Listing Co", heading: "Space available" },
	])
		assert.equal(
			resolveHeadingAlias([exact], heading),
			null,
			JSON.stringify(heading),
		);
	assert.equal(
		resolveHeadingAlias([approvedAlias({ unit: "USD" })], {
			provider,
			heading: "Space available",
		}),
		null,
		"an area field never takes a dollar unit",
	);
	assert.equal(
		resolveHeadingAlias([approvedAlias({ field: "yearBuilt", unit: "text" })], {
			provider,
			heading: "Space available",
		}),
		null,
	);
	assert.equal(
		resolveHeadingAlias([exact, approvedAlias({ field: "buildingArea" })], {
			provider,
			heading: "Space available",
		}),
		null,
		"conflicting aliases resolve nothing",
	);
});

test("a reviewed change bound to an older guidance revision is refused", async () => {
	const current = approvedAlias();
	const scope = {
		dealId: randomUUID(),
		partnerId: randomUUID(),
		effectiveOn: "2030-01-01",
	};
	const read = async () => [current];
	assert.deepEqual(
		await requireCurrentGuidance(read, scope, [
			{ itemId: current.itemId, version: 1 },
		]),
		[current],
	);
	for (const bound of [
		[{ itemId: current.itemId, version: 2 }],
		[{ itemId: randomUUID(), version: 1 }],
	])
		await assert.rejects(
			requireCurrentGuidance(read, scope, bound),
			(error) =>
				error instanceof SaveRefusal &&
				error.refusal.status === 409 &&
				error.refusal.error === "version_conflict",
		);
});
