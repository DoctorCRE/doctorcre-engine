import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type ComparisonFacts,
	compareContract,
	type DraftFile,
	type SavedVersion,
} from "./contract-comparison.ts";
import { groundLeaseReadings, leaseReadingsOf } from "./lease-candidate.ts";

// Every reading goes through the real reader and grounding on the page text it cites.
const file = (
	coverage: DraftFile["coverage"],
	pages: string[] = [],
	evidence: DraftFile["evidence"] = [
		groundLeaseReadings(pages, leaseReadingsOf(pages)),
	],
): DraftFile => ({
	id: "draft",
	name: "Example lease redline",
	version: 2,
	sha256: "a".repeat(64),
	coverage,
	pages,
	evidence,
});
const blank = "Intentionally left blank.";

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

const redline = [
	"LEASE AGREEMENT\nCommencement Date: 2027-01-01",
	blank,
	"Base rent: $32.00 per square foot per year",
	blank,
	blank,
	blank,
	"Option 1 kind: renewal\nOption 1 notice date: 2031-03-31",
];

test("a readable redline is compared with the accepted offer and the prior version with page citations", () => {
	const review = compareContract(
		facts({
			offer,
			versions: [priorVersion],
			file: file("complete", redline),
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
					"Example lease redline version 2, page 7: notice by 2031-03-31",
			},
		],
	);
	assert.ok(
		review.questions.includes(
			"Option 1 terms: Lease version 1, option 1: Five years at market. Does the draft carry this?",
		),
		"an option term the pages never state stays open",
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
	assert.deepEqual(
		review.findings
			.filter(({ kind }) => kind === "omission")
			.map(({ clause }) => clause)
			.sort(),
		["assignment", "exclusivity", "expiration", "guaranty"],
		"only clauses no readable page mentions are missing",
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
});

test("terms written in sentences the reader cannot parse stay open questions, never omissions", () => {
	const pages = [
		"Tenant shall pay base rent of $30.00 per square foot per year. The initial term is 60 months.",
	];
	const agreed = facts({
		offer: {
			round: 1,
			terms: { rent_per_sf_yr: "30.00", term_months: "60" },
			other_terms: null,
		},
	});
	for (const coverage of ["complete", "unknown"] as const) {
		const review = compareContract({
			...agreed,
			file: file(coverage, pages),
		});
		assert.ok(review);
		assert.deepEqual(review.findings, [], coverage);
		assert.deepEqual(review.questions, [
			"Base rent: Accepted offer round 1: $30.00 per sq ft per year. Does the draft carry this?",
			"Lease term: Accepted offer round 1: 60 months. Does the draft carry this?",
		]);
	}
	const unknown = compareContract({
		...agreed,
		file: file("unknown", [blank]),
	});
	assert.equal(
		unknown?.findings.some(({ kind }) => kind === "omission"),
		false,
		"pages of unknown coverage may not all have been read",
	);
});

test("a rejected reading is flagged unreadable instead of read as empty", () => {
	const review = compareContract(
		facts({
			offer: {
				round: 1,
				terms: { rent_per_sf_yr: "30.00" },
				other_terms: "Tenant may assign to an affiliate.",
			},
			file: file("complete", [blank], null),
		}),
	);
	assert.ok(review);
	assert.deepEqual(review.unreadable_documents, [
		{
			id: "draft",
			name: "Example lease redline",
			version: 2,
			coverage: "complete",
			reason: "its reading could not be used",
		},
	]);
	assert.deepEqual(
		review.findings.map(({ clause, kind }) => [clause, kind]),
		[
			["rent", "unreadable"],
			["assignment", "unreadable"],
		],
	);
});

test("clause wording on readable lease and purchase pages is compared with its page", () => {
	const lease = compareContract(
		facts({
			offer: {
				round: 1,
				terms: { commencement_days_after_delivery: "30" },
				other_terms: "Personal guaranty capped at 6 months of base rent.",
			},
			file: file("complete", [
				"LEASE AGREEMENT\nRent commencement: 60 days after delivery",
				"Guaranty: Unlimited",
			]),
		}),
	);
	assert.ok(lease);
	assert.deepEqual(lease.findings, [
		{
			clause: "guaranty",
			kind: "change",
			impact: "high",
			summary: "Guaranty differs from accepted offer round 1.",
			page: 2,
			agreed_citation:
				'Accepted offer round 1: "Personal guaranty capped at 6 months of base rent."',
			draft_citation:
				'Example lease redline version 2, page 2: "Guaranty: Unlimited"',
		},
	]);
	assert.deepEqual(lease.questions.slice(1), [
		"Commencement after delivery: Accepted offer round 1: 30 days after delivery. Does the draft carry this?",
	]);

	const purchase = compareContract(
		facts({
			offer: {
				round: 3,
				terms: {},
				other_terms:
					"Buyer may assign to an affiliate before closing. Personal guaranty capped at 6 months of base rent.",
			},
			file: {
				...file("complete", [
					"PURCHASE AGREEMENT\nAssignment: Buyer may not assign this agreement.",
					"Guaranty: Unlimited",
				]),
				name: "Example purchase agreement",
				version: 1,
			},
		}),
	);
	assert.partialDeepStrictEqual(purchase?.findings, [
		{
			clause: "guaranty",
			kind: "change",
			page: 2,
			draft_citation:
				'Example purchase agreement version 1, page 2: "Guaranty: Unlimited"',
		},
		{
			clause: "assignment",
			kind: "change",
			page: 1,
			agreed_citation:
				'Accepted offer round 3: "Buyer may assign to an affiliate before closing."',
			draft_citation:
				'Example purchase agreement version 1, page 1: "PURCHASE AGREEMENT Assignment: Buyer may not assign this agreement."',
		},
	]);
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
			file: file("complete", [
				"LEASE AGREEMENT",
				"Base rent: $30.00 per square foot per year",
			]),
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

test("terms lease intake cannot save stay open questions on a saved version", () => {
	const saved: SavedVersion = {
		version: 1,
		document_id: "draft",
		terms: {
			rent_per_sf_yr: "30.00",
			ti_per_sf: null,
			free_rent_months: null,
			escalation_pct: null,
			expiration_on: "2032-01-31",
		},
		other_terms: null,
		options: [],
	};
	const agreed = facts({
		offer: {
			round: 1,
			terms: {
				rent_per_sf_yr: "30.00",
				ti_per_sf: "40.00",
				free_rent_months: "3.0",
				escalation_pct: "3.00",
			},
			other_terms: "Tenant may assign to an affiliate.",
		},
		versions: [saved],
	});
	const pages = [
		"LEASE AGREEMENT\nBase rent: $30.00 per square foot per year\nTenant may assign to an affiliate.",
	];
	for (const draftFile of [null, file("complete", pages)]) {
		const review = compareContract({ ...agreed, file: draftFile });
		assert.ok(review);
		assert.deepEqual(review.findings, []);
		assert.deepEqual(review.questions, [
			"Improvement allowance: Accepted offer round 1: $40.00 per sq ft. Does the draft carry this?",
			"Free rent: Accepted offer round 1: 3 months. Does the draft carry this?",
			"Annual increase: Accepted offer round 1: 3% a year. Does the draft carry this?",
			...(draftFile
				? []
				: [
						'Assignment terms: Accepted offer round 1: "Tenant may assign to an affiliate." Does the draft carry this?',
					]),
		]);
	}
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

test("saved values and unrecorded terms are never misreported", () => {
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
			file: file("unknown", [
				"Base rent: $32.00 per square foot per year",
				"Option 1 kind: renewal",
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
	const pages = ["Monthly payment: $2,500"];
	const evidence = groundLeaseReadings(pages, [
		{
			field: "rent_per_sf_yr",
			value: "30.00",
			page: 0,
			start: 17,
			end: 23,
			method: "structured_extraction",
		},
	]);
	assert.deepEqual(evidence.problems, ["rent_per_sf_yr_invalid"]);
	const review = compareContract(
		facts({
			offer: {
				round: 1,
				terms: { rent_per_sf_yr: "30.00" },
				other_terms: null,
			},
			file: file("complete", pages, [evidence]),
		}),
	);
	assert.ok(review);
	assert.deepEqual(review.findings, []);
	assert.deepEqual(review.questions, [
		"Base rent: Accepted offer round 1: $30.00 per sq ft per year. Does the draft carry this?",
	]);
});

test("a promised option is matched by kind, unverified notice stays open and each change cites its own page", () => {
	const renewal = (pages: string[]) =>
		compareContract(
			facts({
				offer: {
					round: 1,
					terms: {},
					other_terms: "Tenant has one renewal option.",
				},
				file: file("complete", pages),
			}),
		);
	assert.deepEqual(renewal(["Option 1 kind: expansion"])?.findings, [
		{
			clause: "options",
			kind: "change",
			impact: "high",
			summary: "Options differs from accepted offer round 1.",
			page: 1,
			agreed_citation:
				'Accepted offer round 1: "Tenant has one renewal option."',
			draft_citation: "Example lease redline version 2, page 1: expansion",
		},
	]);
	assert.equal(renewal(["Option 1 kind: renewal"]), undefined);

	const prior = (pages: string[]) =>
		compareContract(
			facts({ versions: [priorVersion], file: file("complete", pages) }),
		);
	const kept = prior(["Option 1 kind: renewal"]);
	assert.equal(
		kept?.findings.some(({ clause }) => clause === "options"),
		false,
	);
	assert.ok(
		kept?.questions.includes(
			"Option 1 notice date and terms: Lease version 1, option 1: notice by 2031-06-30, Five years at market. Does the draft carry this?",
		),
	);
	const changed = prior([
		"Option 1 kind: expansion",
		"Option 1 notice date: 2031-06-30",
	]);
	assert.partialDeepStrictEqual(
		changed?.findings.filter(({ clause }) => clause === "options"),
		[
			{
				kind: "change",
				page: 1,
				draft_citation: "Example lease redline version 2, page 1: expansion",
			},
		],
	);
	assert.equal(
		changed?.questions.some((line) => line.startsWith("Option 1 terms")),
		false,
		"a different kind of option is a change, not an unverified one",
	);
});

test("saving a lease version with blank optional terms keeps the same open questions", () => {
	const pages = [
		"LEASE AGREEMENT",
		"Tenant shall pay base rent of $30.00 per square foot per year. The initial term is 60 months.",
	];
	const offerTerms = facts({
		offer: {
			round: 1,
			terms: { rent_per_sf_yr: "30.00", term_months: "60" },
			other_terms: null,
		},
	});
	const saved: SavedVersion = {
		version: 1,
		document_id: "draft",
		terms: {
			commencement_on: "2027-01-01",
			expiration_on: "2032-01-31",
			rent_per_sf_yr: null,
			term_months: null,
		},
		other_terms: null,
		options: [],
	};
	const questions = [
		"Base rent: Accepted offer round 1: $30.00 per sq ft per year. Does the draft carry this?",
		"Lease term: Accepted offer round 1: 60 months. Does the draft carry this?",
	];
	for (const coverage of ["complete", "unknown"] as const)
		for (const versions of [[], [saved]]) {
			const review = compareContract({
				...offerTerms,
				versions,
				file: file(coverage, pages),
			});
			assert.deepEqual(review?.findings, [], `${coverage} ${versions.length}`);
			assert.deepEqual(review?.questions, questions);
		}
	const recordOnly = compareContract({ ...offerTerms, versions: [saved] });
	assert.deepEqual(recordOnly?.findings, []);
	assert.deepEqual(recordOnly?.questions, questions);
});

test("a length stated without the word term is an open question, never an omission", () => {
	const review = compareContract(
		facts({
			offer: { round: 1, terms: { term_months: "60" }, other_terms: null },
			file: file("complete", ["The lease lasts 60 months."]),
		}),
	);
	assert.deepEqual(review?.findings, []);
	assert.deepEqual(review?.questions, [
		"Lease term: Accepted offer round 1: 60 months. Does the draft carry this?",
	]);
});

test("a clause the page states word for word matches across headings, wraps and capitals", () => {
	const guaranty = (page: string) =>
		compareContract(
			facts({
				offer: {
					round: 1,
					terms: {},
					other_terms: "Personal guaranty capped at 12 months of base rent.",
				},
				file: file("complete", [page]),
			}),
		);
	for (const page of [
		"Purchase Agreement\nPersonal guaranty capped at 12 months of base rent.",
		"Purchase Agreement\nPersonal guaranty capped at\n12 months of base rent.",
		"PERSONAL GUARANTY CAPPED AT\n12 MONTHS OF BASE RENT.",
	])
		assert.equal(guaranty(page), undefined, page);
	assert.ok(
		guaranty(
			"Personal guaranty capped at 12 months of base rent, increasing to 24 months on default.",
		),
		"a sentence that continues past the agreed wording is not the agreed wording",
	);
	const changed = guaranty(
		"LEASE AGREEMENT\n\nPERSONAL GUARANTY CAPPED AT\n24 MONTHS OF BASE RENT.",
	);
	const quoted =
		'Example lease redline version 2, page 1: "PERSONAL GUARANTY CAPPED AT 24 MONTHS OF BASE RENT."';
	assert.partialDeepStrictEqual(changed?.findings, [
		{
			clause: "guaranty",
			kind: "change",
			page: 1,
			draft_citation: quoted,
		},
	]);
	assert.ok(changed?.transmittal.body.includes(`Draft: ${quoted}`));
	assert.ok(changed?.questions[0]?.includes(quoted));
});

test("option details beyond a matching kind stay open beside every drafted option of that kind", () => {
	const promise = (other_terms: string, pages: string[]) =>
		compareContract(
			facts({
				offer: { round: 1, terms: {}, other_terms },
				file: file("complete", pages),
			}),
		);
	const rated =
		"Tenant has one five-year renewal option at $30 per square foot with notice by 2031-06-30.";
	for (const terms of ["Five years at $35 per square foot", "Five years"]) {
		const review = promise(rated, [
			`Option 1 kind: renewal\nOption 1 notice date: 2031-06-30\nOption 1 terms: ${terms}`,
		]);
		assert.deepEqual(review?.findings, [], terms);
		assert.deepEqual(review?.questions, [
			`Options: Accepted offer round 1: "${rated}" Draft: Example lease redline version 2, page 1: renewal, notice by 2031-06-30, ${terms}. Does the draft carry this?`,
		]);
	}

	const started = promise(
		"Tenant has one five-year renewal option beginning 2032-01-01 with notice by 2031-06-30.",
		[
			"Option 1 kind: renewal\nOption 1 notice date: 2031-06-30\nOption 1 terms: Five years",
		],
	);
	assert.deepEqual(
		started?.findings,
		[],
		"a start date is never read as the notice date",
	);
	assert.equal(started?.questions.length, 1);

	const both = promise(
		"Tenant has one five-year renewal option with notice by 2031-06-30. Tenant has an expansion option.",
		[
			"Option 1 kind: renewal\nOption 1 notice date: 2030-06-30\nOption 1 terms: Three years at market",
			"Option 2 kind: expansion",
		],
	);
	assert.deepEqual(both?.findings, []);
	assert.deepEqual(both?.questions, [
		'Options: Accepted offer round 1: "Tenant has one five-year renewal option with notice by 2031-06-30. Tenant has an expansion option." Draft: Example lease redline version 2, page 1: renewal, notice by 2030-06-30, Three years at market; Example lease redline version 2, page 2: expansion. Does the draft carry this?',
	]);

	const kindOnly = promise(
		"Tenant has one five-year renewal option with notice by 2031-06-30.",
		["Option 1 kind: renewal"],
	);
	assert.deepEqual(kindOnly?.questions, [
		'Options: Accepted offer round 1: "Tenant has one five-year renewal option with notice by 2031-06-30." Draft: Example lease redline version 2, page 1: renewal. Does the draft carry this?',
	]);
	assert.partialDeepStrictEqual(
		promise("Tenant has a renewal option and an expansion option.", [
			"Option 1 kind: renewal\nOption 1 notice date: 2031-06-30",
		])?.findings,
		[
			{
				clause: "options",
				kind: "change",
				draft_citation: "Example lease redline version 2, page 1: renewal",
			},
		],
		"a promised kind the draft lacks is a change",
	);
	assert.equal(
		promise(rated, [
			`Option 1 kind: renewal\nOption 1 notice date: 2031-06-30\nOption 1 terms: ${rated}`,
		]),
		undefined,
		"a promise the drafted option's terms state word for word matches",
	);
	assert.partialDeepStrictEqual(
		promise("Tenant has one renewal option.", [
			"Prior terms: Tenant has one renewal option.",
			"Option 1 kind: expansion",
		])?.findings,
		[
			{
				clause: "options",
				kind: "change",
				page: 2,
				draft_citation: "Example lease redline version 2, page 2: expansion",
			},
		],
		"a recital on the page never hides a kind the drafted options lack",
	);
});

test("a word-for-word sentence settles a clause only from a sentence start and with no other mention of it", () => {
	const review = (other_terms: string, pages: string[]) =>
		compareContract(
			facts({
				offer: { round: 1, terms: {}, other_terms },
				file: file("complete", pages),
			}),
		);
	assert.partialDeepStrictEqual(
		review("Tenant may assign to an affiliate.", [
			"Subject to Landlord's prior written consent, Tenant may assign to an affiliate.",
		])?.findings,
		[
			{
				clause: "assignment",
				kind: "change",
				draft_citation:
					'Example lease redline version 2, page 1: "Subject to Landlord\'s prior written consent, Tenant may assign to an affiliate."',
			},
		],
		"a condition before the agreed wording is part of the draft's sentence",
	);
	assert.ok(
		review("Tenant may assign to an affiliate.", [
			"Prior terms: Tenant may assign to an affiliate.",
		]),
		"a labeled recital is not the draft's own sentence",
	);
	const guaranty = "Personal guaranty capped at 12 months of base rent.";
	const exception = "The guaranty cap shall not apply following default.";
	const quoted = `Example lease redline version 2, page 2: "${exception}"`;
	const later = review(guaranty, [guaranty, exception]);
	assert.partialDeepStrictEqual(later?.findings, [
		{
			clause: "guaranty",
			kind: "change",
			page: 1,
			draft_citation: `Example lease redline version 2, page 1: "${guaranty}"; ${quoted}`,
		},
	]);
	assert.ok(later?.transmittal.body.includes(quoted));
	assert.partialDeepStrictEqual(
		review(guaranty, [`${guaranty}\n\n${exception}`])?.findings,
		[
			{
				clause: "guaranty",
				kind: "change",
				draft_citation: `Example lease redline version 2, page 1: "${guaranty} ${exception}"`,
			},
		],
		"a qualifying paragraph on the same page keeps the clause open",
	);
	assert.partialDeepStrictEqual(
		review(guaranty, [`${guaranty} ${exception}`])?.findings,
		[{ clause: "guaranty", kind: "change" }],
		"a qualifying sentence in the same paragraph keeps the clause open",
	);
});

test("option fields changed on separate pages are each cited on their own page", () => {
	const review = compareContract(
		facts({
			versions: [priorVersion],
			file: file("complete", [
				"Option 1 kind: renewal",
				"Option 1 notice date: 2030-06-30",
				"Option 1 terms: Three years at market",
			]),
		}),
	);
	assert.partialDeepStrictEqual(
		review?.findings.filter(({ clause }) => clause === "options"),
		[
			{
				kind: "change",
				page: 2,
				draft_citation:
					"Example lease redline version 2, page 2: notice by 2030-06-30; Example lease redline version 2, page 3: Three years at market",
			},
		],
	);
});

test("the counsel note names the deal attorney, cites both versions and sends nothing", () => {
	const review = compareContract(
		facts({
			attorneys: [{ name: "Example Counsel", email: "counsel@example.test" }],
			offer,
			file: file("complete", redline),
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
				file: file("complete", ["Base rent: $30.00 per square foot per year"]),
			}),
		),
		undefined,
	);
});

test("a clause name wrapped across lines is still found on the page", () => {
	const use = (page: string) =>
		compareContract(
			facts({
				offer: {
					round: 1,
					terms: {},
					other_terms: "Permitted use is dental offices.",
				},
				file: file("complete", [page]),
			}),
		);
	assert.equal(use("Permitted\nuse is dental offices."), undefined);
	assert.deepEqual(use("Permitted\nuse is retail only.")?.findings, [
		{
			clause: "use",
			kind: "change",
			impact: "medium",
			summary: "Permitted use differs from accepted offer round 1.",
			page: 1,
			agreed_citation:
				'Accepted offer round 1: "Permitted use is dental offices."',
			draft_citation:
				'Example lease redline version 2, page 1: "Permitted use is retail only."',
		},
	]);
});

test("conflicting or rejected option readings keep an option promise open beside every page", () => {
	const pages = [
		"Prior terms\nTenant has one renewal option.",
		"Amended rights\nExpansion only.",
	];
	const at = (page: number, word: string) => {
		const start = (pages[page] ?? "").indexOf(word);
		return { page, start, end: start + word.length };
	};
	const reading = (page: number, word: string) => ({
		field: "option_kind" as const,
		value: word,
		option_number: 1,
		method: "structured_extraction" as const,
		...at(page, word),
	});
	const conflicting = groundLeaseReadings(pages, [
		reading(0, "renewal"),
		reading(1, "Expansion"),
	]);
	const review = (evidence: DraftFile["evidence"]) =>
		compareContract(
			facts({
				offer: {
					round: 1,
					terms: {},
					other_terms: "Tenant has one renewal option.",
				},
				file: file("complete", pages, evidence),
			}),
		);
	const open = review([conflicting]);
	const both =
		"Example lease redline version 2, page 1: renewal; Example lease redline version 2, page 2: expansion";
	assert.deepEqual(open?.findings, []);
	assert.deepEqual(open?.questions, [
		`Options: Accepted offer round 1: "Tenant has one renewal option." Draft: ${both}. Does the draft carry this?`,
	]);
	assert.ok(open?.transmittal.body.includes(both));

	const rejected = groundLeaseReadings(pages, [
		{ ...reading(0, "renewal"), start: 0, end: 5 },
	]);
	assert.deepEqual(rejected.problems, ["option_kind_invalid"]);
	assert.deepEqual(review([rejected])?.questions, [
		'Options: Accepted offer round 1: "Tenant has one renewal option." Draft: Example lease redline version 2: an option reading could not be used. Does the draft carry this?',
	]);
});

test("a right the option reader never extracts is compared by its wording beside unrelated options", () => {
	const review = compareContract(
		facts({
			offer: {
				round: 1,
				terms: {},
				other_terms: "Tenant has a right of first refusal for ten days.",
			},
			file: file("complete", [
				"Tenant has a right of first refusal for five days.",
				"Option 1 kind: renewal",
			]),
		}),
	);
	const quoted =
		'Example lease redline version 2, page 1: "Tenant has a right of first refusal for five days."';
	assert.partialDeepStrictEqual(review?.findings, [
		{ clause: "options", kind: "change", page: 1 },
	]);
	assert.ok(review?.findings[0]?.draft_citation.startsWith(quoted));
	assert.ok(review?.transmittal.body.includes(quoted));
});

test("a conflicting option value cites every page it appears on", () => {
	const pages = [
		"Tenant has one renewal option.",
		"Option rights: expansion.",
		"Option rights restated: expansion.",
	];
	const reading = (page: number, word: string) => {
		const start = (pages[page] ?? "").indexOf(word);
		return {
			field: "option_kind" as const,
			value: word,
			option_number: 1,
			method: "structured_extraction" as const,
			page,
			start,
			end: start + word.length,
		};
	};
	const review = compareContract(
		facts({
			offer: {
				round: 1,
				terms: {},
				other_terms: "Tenant has one renewal option.",
			},
			file: file("complete", pages, [
				groundLeaseReadings(pages, [
					reading(0, "renewal"),
					reading(1, "expansion"),
					reading(2, "expansion"),
				]),
			]),
		}),
	);
	const all =
		"Example lease redline version 2, page 1: renewal; Example lease redline version 2, page 2: expansion; Example lease redline version 2, page 3: expansion";
	assert.deepEqual(review?.findings, []);
	assert.deepEqual(review?.questions, [
		`Options: Accepted offer round 1: "Tenant has one renewal option." Draft: ${all}. Does the draft carry this?`,
	]);
	assert.ok(review?.transmittal.body.includes(all));
});

test("conflicting option readings stay open beside the wording check for a right the reader never extracts", () => {
	const notice = (pages: string[], dates: [number, string][]) =>
		groundLeaseReadings(
			pages,
			dates.map(([page, date]) => {
				const start = (pages[page] ?? "").indexOf(date);
				return {
					field: "option_notice_on" as const,
					value: date,
					option_number: 1,
					method: "structured_extraction" as const,
					page,
					start,
					end: start + date.length,
				};
			}),
		);
	const review = (
		other_terms: string,
		pages: string[],
		dates: [number, string][],
	) =>
		compareContract(
			facts({
				offer: { round: 1, terms: {}, other_terms },
				file: file("complete", pages, [notice(pages, dates)]),
			}),
		);

	const purchase = "Tenant has a purchase option with notice by 2031-06-30.";
	const conflict =
		"Example lease redline version 2, page 1: notice by 2031-06-30; Example lease redline version 2, page 2: notice by 2031-03-31";
	const matched = review(
		purchase,
		[purchase, "Amended purchase right\nNotice by 2031-03-31."],
		[
			[0, "2031-06-30"],
			[1, "2031-03-31"],
		],
	);
	assert.deepEqual(matched?.findings, []);
	assert.deepEqual(matched?.questions, [
		`Options: Accepted offer round 1: "${purchase}" Draft: ${conflict}. Does the draft carry this?`,
	]);
	assert.ok(matched?.transmittal.body.includes(conflict));

	const both = review(
		"Tenant has a right of first refusal for ten days.",
		[
			"Tenant has a right of first refusal for five days.",
			"Notice by 2031-06-30.",
			"Notice by 2031-03-31.",
		],
		[
			[1, "2031-06-30"],
			[2, "2031-03-31"],
		],
	);
	assert.partialDeepStrictEqual(both?.findings, [
		{
			clause: "options",
			kind: "change",
			page: 1,
			draft_citation:
				'Example lease redline version 2, page 1: "Tenant has a right of first refusal for five days."',
		},
	]);
	assert.ok(
		both?.questions.includes(
			'Options: Accepted offer round 1: "Tenant has a right of first refusal for ten days." Draft: Example lease redline version 2, page 2: notice by 2031-06-30; Example lease redline version 2, page 3: notice by 2031-03-31. Does the draft carry this?',
		),
	);
});
