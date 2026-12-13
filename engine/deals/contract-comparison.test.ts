import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type ComparisonFacts,
	compareContract,
	type DraftFile,
	type SavedVersion,
} from "./contract-comparison.ts";
import type { GroundedEvidence } from "./lease-candidate.ts";

type Reading = GroundedEvidence["readings"][number];
const read = (
	field: Reading["field"],
	value: string,
	page: number,
	option_number?: number,
): Reading => ({
	field,
	value,
	page,
	start: 0,
	end: 10,
	method: "pdf_text",
	...(option_number === undefined ? {} : { option_number }),
});

const file = (
	coverage: DraftFile["coverage"],
	readings: Reading[] = [],
	problems: string[] = [],
): DraftFile => ({
	id: "draft",
	name: "Example lease redline",
	version: 2,
	sha256: "a".repeat(64),
	coverage,
	evidence:
		coverage === "complete" || coverage === "partial"
			? [{ readings, problems }]
			: [],
});

const priorVersion: SavedVersion = {
	version: 1,
	document_id: "signed",
	terms: {
		rent_per_sf_yr: "30.00",
		ti_per_sf: "40.00",
		expiration_on: "2032-01-31",
	},
	other_terms: "Guaranty capped at 12 months of base rent.",
	options: [
		{
			number: 1,
			kind: "renewal",
			notice_on: "2031-06-30",
			terms: "Five years at market",
		},
	],
};

const facts = (overrides: Partial<ComparisonFacts>): ComparisonFacts => ({
	deal: "Example Dental Suite",
	attorneys: [],
	file: null,
	offer: null,
	versions: [],
	...overrides,
});

const offer = {
	round: 2,
	terms: {
		rent_per_sf_yr: "30.00",
		ti_per_sf: "40.00",
		commencement_on: "2027-01-01",
	},
	other_terms:
		"Tenant may assign to an affiliate. Exclusive dental use in the center.",
};

test("a readable redline is compared with the accepted offer and the prior version with page citations", () => {
	const review = compareContract(
		facts({
			offer,
			versions: [priorVersion],
			file: file("complete", [
				read("rent_per_sf_yr", "32.00", 2),
				read("commencement_on", "2027-01-01", 1),
				read("option_kind", "renewal", 6, 1),
				read("option_notice_on", "2031-03-31", 6, 1),
			]),
		}),
	);
	assert.ok(review);
	assert.equal(review.draft, "Example lease redline version 2");
	assert.deepEqual(review.against, [
		"Accepted offer round 2",
		"Lease version 1",
	]);
	assert.deepEqual(review.unreadable_documents, []);
	const rent = review.findings.filter(({ clause }) => clause === "rent");
	assert.deepEqual(rent, [
		{
			clause: "rent",
			kind: "change",
			impact: "high",
			summary: "Base rent differs from accepted offer round 2.",
			page: 3,
			agreed_citation: "Accepted offer round 2: $30.00 per sq ft per year",
			draft_citation:
				"Example lease redline version 2, page 3: $32.00 per sq ft per year",
		},
		{
			clause: "rent",
			kind: "change",
			impact: "high",
			summary: "Base rent differs from lease version 1.",
			page: 3,
			agreed_citation: "Lease version 1: $30.00 per sq ft per year",
			draft_citation:
				"Example lease redline version 2, page 3: $32.00 per sq ft per year",
		},
	]);
	assert.partialDeepStrictEqual(
		review.findings.filter(({ clause }) => clause === "options"),
		[
			{
				kind: "change",
				page: 7,
				agreed_citation:
					"Lease version 1, option 1: renewal, notice by 2031-06-30, Five years at market",
				draft_citation:
					"Example lease redline version 2, page 7: renewal, notice by 2031-03-31",
			},
		],
	);
	assert.partialDeepStrictEqual(
		review.findings.find(({ clause }) => clause === "expiration"),
		{
			kind: "omission",
			agreed_citation: "Lease version 1: 2032-01-31",
			draft_citation:
				"Example lease redline version 2: Not found in readable pages",
		},
	);
	assert.equal(
		review.findings.some(({ clause }) => clause === "commencement"),
		false,
	);
	assert.equal(
		review.findings.some(({ clause }) => clause === "tenant_improvements"),
		false,
		"the reader never extracts allowances, so a readable file cannot prove one absent",
	);
	assert.ok(
		review.questions.includes(
			"Improvement allowance: Accepted offer round 2: $40.00 per sq ft. Does the draft carry this?",
		),
	);
	assert.ok(
		review.questions.includes(
			'Guaranty: Lease version 1: "Guaranty capped at 12 months of base rent." Does the draft carry this?',
		),
	);
});

test("a saved draft version cites its own record for allowance, guaranty and option changes", () => {
	const saved: SavedVersion = {
		version: 2,
		document_id: "draft",
		terms: {
			rent_per_sf_yr: "30.00",
			ti_per_sf: "35.00",
			expiration_on: "2032-01-31",
		},
		other_terms: "Personal guaranty for the full term.",
		options: [],
	};
	const review = compareContract(
		facts({
			offer,
			versions: [saved, priorVersion],
			file: file("complete", [read("rent_per_sf_yr", "30.00", 2)]),
		}),
	);
	assert.ok(review);
	assert.deepEqual(review.against, [
		"Accepted offer round 2",
		"Lease version 1",
	]);
	assert.partialDeepStrictEqual(
		review.findings.filter(({ clause }) => clause === "tenant_improvements"),
		[
			{
				kind: "change",
				page: null,
				agreed_citation: "Accepted offer round 2: $40.00 per sq ft",
				draft_citation: "Lease version 2: $35.00 per sq ft",
			},
			{ kind: "change", agreed_citation: "Lease version 1: $40.00 per sq ft" },
		],
	);
	assert.partialDeepStrictEqual(
		review.findings.find(({ clause }) => clause === "guaranty"),
		{
			kind: "change",
			impact: "high",
			agreed_citation:
				'Lease version 1: "Guaranty capped at 12 months of base rent."',
			draft_citation: 'Lease version 2: "Personal guaranty for the full term."',
		},
	);
	assert.partialDeepStrictEqual(
		review.findings.find(({ clause }) => clause === "options"),
		{
			kind: "omission",
			summary: "Option 1 in lease version 1 is missing from the draft.",
			draft_citation:
				"Example lease redline version 2: Not found in readable pages",
		},
	);
	assert.partialDeepStrictEqual(
		review.findings.filter(({ clause }) => clause === "assignment"),
		[
			{
				kind: "omission",
				agreed_citation:
					'Accepted offer round 2: "Tenant may assign to an affiliate."',
				draft_citation: "Lease version 2: No assignment terms recorded",
			},
		],
	);
	assert.equal(
		review.findings.some(({ clause }) => clause === "rent"),
		false,
	);
	const rank = { high: 0, medium: 1, low: 2 };
	const impacts = review.findings.map(({ impact }) => rank[impact]);
	assert.deepEqual(
		impacts,
		impacts.toSorted((a, b) => a - b),
	);
});

for (const coverage of ["no_text", "partial", "unavailable", null] as const) {
	test(`a ${coverage ?? "not yet read"} draft is flagged unreadable and never reported as an omission`, () => {
		const review = compareContract(
			facts({ offer, versions: [priorVersion], file: file(coverage) }),
		);
		assert.ok(review);
		assert.partialDeepStrictEqual(review.unreadable_documents, [
			{ id: "draft", name: "Example lease redline", version: 2, coverage },
		]);
		assert.equal(
			review.findings.some(({ kind }) => kind === "omission"),
			false,
		);
		const rent = review.findings.find(({ clause }) => clause === "rent");
		assert.partialDeepStrictEqual(rent, {
			kind: "unreadable",
			summary:
				"Verify base rent on scanned or unreadable pages. Cannot confirm omission.",
		});
		assert.match(
			rent?.draft_citation ?? "",
			/^Example lease redline version 2: Unreadable scan \(/,
		);
		assert.ok(
			review.questions.some((line) =>
				line.startsWith(
					"Send a readable copy of Example lease redline version 2;",
				),
			),
		);
	});
}

test("saved values, unrecorded terms and drafted options are never misreported", () => {
	const review = compareContract(
		facts({
			offer: {
				round: 1,
				terms: { rent_per_sf_yr: "30.00" },
				other_terms: "Tenant may assign to an affiliate. One renewal option.",
			},
			versions: [
				{
					version: 2,
					document_id: "draft",
					terms: { rent_per_sf_yr: "31.00" },
					other_terms: null,
					options: [],
				},
			],
			file: file("complete", [
				read("rent_per_sf_yr", "32.00", 2),
				read("option_kind", "renewal", 4, 1),
			]),
		}),
	);
	assert.ok(review);
	assert.deepEqual(review.findings, [
		{
			clause: "rent",
			kind: "change",
			impact: "high",
			summary: "Base rent differs from accepted offer round 1.",
			page: null,
			agreed_citation: "Accepted offer round 1: $30.00 per sq ft per year",
			draft_citation: "Lease version 2: $31.00 per sq ft per year",
		},
	]);
	assert.deepEqual(review.questions.slice(1), [
		'Assignment terms: Accepted offer round 1: "Tenant may assign to an affiliate." Does the draft carry this?',
	]);
});

test("a rejected reading cannot prove its field absent", () => {
	const review = compareContract(
		facts({
			offer: {
				round: 1,
				terms: { rent_per_sf_yr: "30.00" },
				other_terms: null,
			},
			file: file("complete", [], ["rent_per_sf_yr_invalid"]),
		}),
	);
	assert.ok(review);
	assert.deepEqual(review.findings, []);
	assert.deepEqual(review.questions, [
		"Base rent: Accepted offer round 1: $30.00 per sq ft per year. Does the draft carry this?",
	]);
});

test("a purchase contract is checked against the accepted round without inventing absent clauses", () => {
	const purchase = facts({
		offer: {
			round: 3,
			terms: {},
			other_terms: "Buyer may assign to an affiliate before closing.",
		},
		file: {
			...file("complete"),
			name: "Example purchase agreement",
			version: 1,
		},
	});
	const review = compareContract(purchase);
	assert.ok(review);
	assert.deepEqual(review.findings, []);
	assert.deepEqual(review.questions, [
		'Assignment terms: Accepted offer round 3: "Buyer may assign to an affiliate before closing." Does the draft carry this?',
	]);
	const scanned = compareContract({
		...purchase,
		file: {
			...file("partial"),
			name: "Example purchase agreement",
			version: 1,
		},
	});
	assert.partialDeepStrictEqual(scanned?.findings, [
		{
			clause: "assignment",
			kind: "unreadable",
			draft_citation:
				"Example purchase agreement version 1: Unreadable scan (some pages have no readable text)",
		},
	]);
	assert.equal(compareContract({ ...purchase, offer: null }), undefined);
});

test("the counsel note names the deal attorney, cites both versions and sends nothing", () => {
	const review = compareContract(
		facts({
			attorneys: [{ name: "Example Counsel", email: "counsel@example.test" }],
			offer,
			file: file("complete", [read("rent_per_sf_yr", "32.00", 2)]),
		}),
	);
	assert.ok(review);
	const { transmittal } = review;
	assert.equal(transmittal.to, "Example Counsel");
	assert.deepEqual(transmittal.emails, ["counsel@example.test"]);
	assert.equal(
		transmittal.subject,
		"Example Dental Suite: review of Example lease redline version 2",
	);
	assert.match(transmittal.body, /^Example Counsel,\n\n/);
	assert.match(
		transmittal.body,
		/1\. Rent \(page 3\)\. Base rent differs from accepted offer round 2\. Agreed: Accepted offer round 2: \$30\.00 per sq ft per year\. Draft: Example lease redline version 2, page 3: \$32\.00 per sq ft per year\./,
	);
	assert.match(
		transmittal.body,
		/A partner records the final terms on the deal\./,
	);
	const unnamed = compareContract(facts({ offer, file: file("no_text") }));
	assert.equal(unnamed?.transmittal.to, "Counsel");
	assert.deepEqual(unnamed?.transmittal.emails, []);
	assert.match(unnamed?.transmittal.body ?? "", /^Counsel,\n\n/);
	assert.match(
		unnamed?.transmittal.body ?? "",
		/- Send a readable copy of Example lease redline version 2; no page has readable text\./,
	);
});

test("nothing to compare returns no comparison", () => {
	assert.equal(compareContract(facts({})), undefined);
	assert.equal(compareContract(facts({ offer })), undefined);
	assert.equal(
		compareContract(facts({ file: file("no_text") })),
		undefined,
		"with nothing agreed there is nothing to compare",
	);
	assert.equal(
		compareContract(
			facts({
				offer: { round: 1, terms: { rent_per_sf_yr: "30" }, other_terms: null },
				file: file("complete", [read("rent_per_sf_yr", "30.00", 0)]),
			}),
		),
		undefined,
	);
});
