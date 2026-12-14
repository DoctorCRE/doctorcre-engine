import assert from "node:assert/strict";
import { test } from "node:test";
import fixture from "../../docs/deal-capture-plan-linking/replay-starting-state.json" with {
	type: "json",
};
import {
	foldLeaseEvidence,
	groundLeaseReadings,
	leaseCandidateOf,
	leaseReadingsOf,
	leaseTargetOf,
} from "./lease-candidate.ts";
import { groundedEvidence, storedEvidence } from "./lease-projection.ts";

const document_id = "00000000-0000-4000-8000-0000000000d3";
const sha256 = "a".repeat(64);
const { lease_pages: pages, draft_pages: draft } = fixture;

test("the replay parser emits the exact lease and draft citations", () => {
	assert.deepEqual(leaseReadingsOf(pages), fixture.lease_readings.slice(0, -1));
	assert.deepEqual(leaseReadingsOf(draft), [
		fixture.draft_readings[0],
		{
			field: "draft",
			value: "draft",
			page: 0,
			start: 16,
			end: 36,
			method: "pdf_text",
		},
		...fixture.draft_readings.slice(1),
	]);
});

test("lease.executed_candidate preserves both cited rent values and ignores confidence", () => {
	const structured = {
		field: "rent_per_sf_yr",
		value: "34.00",
		page: 3,
		start: 0,
		end: 30,
		method: "structured_extraction",
	} as const;
	const readings = [...leaseReadingsOf(pages), structured];
	const candidate = leaseCandidateOf({ document_id, sha256, pages, readings });
	assert.deepEqual(candidate, {
		document_id,
		sha256,
		document_type: "lease",
		executed: true,
		terms: {
			commencement_estimate_on: { status: "missing" },
			delivery_on: { status: "missing" },
			executed_on: found("2026-10-15", 0, 134, 150),
			commencement_on: found("2027-01-01", 1, 19, 34),
			expiration_on: found("2036-12-31", 1, 52, 69),
			rent_starts_on: { status: "missing" },
			rent_days_after_delivery: { status: "missing" },
			term_months: { status: "missing" },
			rent_per_sf_yr: {
				status: "contradictory",
				values: [
					{
						value: "32.50",
						citations: [{ page: 1, start: 81, end: 112, method: "pdf_text" }],
					},
					{
						value: "34.00",
						citations: [
							{ page: 3, start: 0, end: 30, method: "structured_extraction" },
						],
					},
				],
			},
			nnn_per_sf_yr: { status: "missing" },
			premises_address: found("100 Example Way", 0, 91, 106),
			suite_label: found("210", 0, 114, 117),
		},
		options: [],
		problems: ["rent_per_sf_yr_contradictory"],
		savable: false,
	});
	assert.equal(
		pages[3]?.slice(structured.start, structured.end),
		"Base annual rent: $34.00/SF/yr",
	);
	assert.deepEqual(
		leaseCandidateOf({
			document_id,
			sha256,
			pages,
			readings: [
				...leaseReadingsOf(pages),
				{ ...structured, confidence: 0.99 },
			],
		}),
		candidate,
	);
});

function found(value: string, page: number, start: number, end: number) {
	return {
		status: "found",
		value,
		citations: [{ page, start, end, method: "pdf_text" }],
	};
}

test("lease.unsigned_draft has dates and cannot be saved", () => {
	const candidate = leaseCandidateOf({
		document_id: "00000000-0000-4000-8000-0000000000d2",
		sha256: "9".repeat(64),
		pages: draft,
		readings: leaseReadingsOf(draft),
	});
	assert.deepEqual(candidate, {
		document_id: "00000000-0000-4000-8000-0000000000d2",
		sha256: "9".repeat(64),
		document_type: "lease",
		executed: false,
		terms: {
			commencement_estimate_on: { status: "missing" },
			delivery_on: { status: "missing" },
			executed_on: { status: "missing" },
			commencement_on: found("2027-01-01", 0, 56, 71),
			expiration_on: found("2036-12-31", 0, 89, 106),
			rent_starts_on: { status: "missing" },
			rent_days_after_delivery: { status: "missing" },
			term_months: { status: "missing" },
			rent_per_sf_yr: { status: "missing" },
			nnn_per_sf_yr: { status: "missing" },
			premises_address: { status: "missing" },
			suite_label: { status: "missing" },
		},
		options: [],
		problems: [
			"document_draft",
			"document_not_executed",
			"executed_on_missing",
		],
		savable: false,
	});
});

test("field validation drops bad source ranges and values and merges equal readings", () => {
	const readings = leaseReadingsOf(pages);
	const rent = readings.find(({ field }) => field === "rent_per_sf_yr");
	assert.ok(rent);
	const candidate = leaseCandidateOf({
		document_id,
		sha256,
		pages,
		readings: [
			...readings,
			{ ...rent, value: "80", page: 3 },
			{ ...rent, value: "70", start: -1 },
			{ ...rent, value: "60", end: 113 },
			{ ...rent, value: "50", end: rent.start },
			{ ...rent, value: "40", start: rent.start + 0.5 },
			{ ...rent, value: "invalid" },
			{ ...rent, value: "32.5", start: 70, method: "structured_extraction" },
		],
	});
	assert.deepEqual(
		new Set(candidate.problems),
		new Set(["citation_out_of_range", "rent_per_sf_yr_invalid"]),
	);
	assert.deepEqual(candidate.terms.rent_per_sf_yr, {
		status: "found",
		value: "32.50",
		citations: [
			{ page: 1, start: 81, end: 112, method: "pdf_text" },
			{ page: 1, start: 70, end: 112, method: "structured_extraction" },
		],
	});
	assert.equal(candidate.savable, false);
	assert.equal(
		leaseCandidateOf({ document_id, sha256, pages, readings: [] })
			.document_type,
		"other",
	);
});

test("the parser reads rent commencement, NNN, term and numbered options", () => {
	const extra = [
		"Rent Commencement Date: 02/01/2027",
		"Term: 10 years",
		"Operating Expenses: $4.50 per square foot per year",
		"Option 1 Kind: Renewal",
		"Option 1 Notice Date: 2036-09-30",
		"Option 1 Terms: One additional five-year term",
		"Option 2 Kind: Expansion",
	].join("\n");
	const readings = leaseReadingsOf([
		extra,
		"Rent Commencement Date: 90 days after delivery",
	]);
	assert.deepEqual(
		readings.map(({ field, value, option_number, page, start, end }) => [
			field,
			value,
			option_number ?? null,
			[extra, "Rent Commencement Date: 90 days after delivery"][page]?.slice(
				start,
				end,
			),
		]),
		[
			["rent_starts_on", "2027-02-01", null, "02/01/2027"],
			["term_months", "120", null, "10 years"],
			["nnn_per_sf_yr", "4.50", null, "$4.50 per square foot per year"],
			["option_kind", "renewal", 1, "Renewal"],
			["option_notice_on", "2036-09-30", 1, "2036-09-30"],
			[
				"option_terms",
				"One additional five-year term",
				1,
				"One additional five-year term",
			],
			["option_kind", "expansion", 2, "Expansion"],
			["rent_days_after_delivery", "90", null, "90 days after delivery"],
		],
	);
	const input = [...pages, extra];
	const candidate = leaseCandidateOf({
		document_id,
		sha256,
		pages: input,
		readings: leaseReadingsOf(input),
	});
	assert.equal(candidate.savable, true);
	assert.deepEqual(
		candidate.options.map(({ number, kind }) => [
			number,
			kind.status === "found" ? kind.value : null,
		]),
		[
			[1, "renewal"],
			[2, "expansion"],
		],
	);
});

test("execution requires both signatures and chronology is checked", () => {
	const invalid = [
		"AMENDMENT\r\nDate of Execution: 12/01/2026\r\nCommencement Date: 2027-01-01\r\nExpiration Date: 2026-11-01",
		"LANDLORD: Example Landlord\r\nBy: /s/ Example Signer\r\nTENANT: Example Tenant\r\nBy: /s/ Example Tenant",
	];
	const result = leaseCandidateOf({
		document_id,
		sha256,
		pages: invalid,
		readings: leaseReadingsOf(invalid),
	});
	assert.deepEqual(result.problems, ["dates_out_of_order"]);
	assert.equal(result.executed, true);
	const tenantOnly = [...pages.slice(0, 2), ...draft.slice(1)];
	assert.equal(
		leaseCandidateOf({
			document_id,
			sha256,
			pages: tenantOnly,
			readings: leaseReadingsOf(tenantOnly),
		}).executed,
		false,
	);
	assert.deepEqual(
		leaseReadingsOf(["TENANT: Example Tenant\nBy: ______\nNext line"]),
		[],
	);
});

function parsedLease(text: string) {
	const pages = [text];
	return leaseCandidateOf({
		document_id,
		sha256,
		pages,
		readings: leaseReadingsOf(pages),
	});
}

const signed = [
	"LEASE",
	"Date of Execution: 2026-10-15",
	"Commencement Date: 2027-01-01",
	"Expiration Date: 2036-12-31",
	"Base rent: $32.50/SF/yr",
	"LANDLORD: Example Owner",
	"By: Example Signer",
	"TENANT: Example Tenant",
	"By: Example Doctor",
].join("\n");

test("execution requires an execution date and two signed blocks", () => {
	const candidate = parsedLease(signed);
	assert.equal(candidate.savable, true);
	assert.equal(candidate.executed, true);
	assert.partialDeepStrictEqual(candidate.terms.rent_per_sf_yr, {
		status: "found",
		value: "32.50",
	});
	const effective = parsedLease(
		signed.replace("Date of Execution", "Effective Date"),
	);
	assert.deepEqual(effective.terms.executed_on, { status: "missing" });
	assert.equal(effective.executed, false);
	for (const placeholder of [
		"TBD",
		"TBD, Manager",
		"/s/ N.A., DDS",
		"Example Signer, Pending",
		"[Signature]",
		"____",
		"N/A",
		"Pending",
		"/s/ TBD",
		"To be signed",
		"Not signed",
		"Signature pending",
		"Placeholder",
	]) {
		const unsigned = parsedLease(
			signed.replace("By: Example Doctor", `By: ${placeholder}`),
		);
		assert.equal(unsigned.executed, false, placeholder);
		assert.equal(unsigned.savable, false, placeholder);
	}
});

test("named signatures can include credentials and corporate titles", () => {
	for (const suffix of ["DDS", "MD", "its Member", "Managing Partner", "Jr."]) {
		const candidate = parsedLease(
			signed
				.replace("Example Signer", "Jane Roe, Manager")
				.replace("Example Doctor", `/s/ Jane Doe, ${suffix}`),
		);
		assert.equal(candidate.executed, true, suffix);
		assert.equal(candidate.savable, true, suffix);
	}
});

test("monthly, total and ambiguous charges do not supply annual rates per square foot", () => {
	for (const amount of [
		"$3200 per month",
		"$3200",
		"$3200 per year",
		"$20/SF",
		"$20/SF/mo",
	]) {
		assert.deepEqual(
			leaseReadingsOf([`Base rent: ${amount}\nNNN: ${amount}`]),
			[],
		);
	}
});

test("amendment titles do not authorize a base lease", () => {
	for (const title of [
		"FIRST AMENDMENT TO LEASE",
		"AMENDMENT",
		"AMENDMENT\nLEASE",
	]) {
		const candidate = parsedLease(signed.replace("LEASE", title));
		assert.equal(
			candidate.document_type,
			title.includes("\n") ? "other" : "amendment",
		);
	}
});

for (const [field, value, text, quote = text] of [
	[
		"executed_on",
		"2026-10-15",
		"Lease Date: October 15, 2026",
		"October 15, 2026",
	],
	[
		"executed_on",
		"2026-10-15",
		"made and entered into as of October 15, 2026",
		"October 15, 2026",
	],
	["expiration_on", "2036-12-31", "expires on 12/31/2036."],
	["rent_per_sf_yr", "32.50", "$32.50 per rentable square foot per annum"],
	["rent_per_sf_yr", "32.50", "The rate is $32.50/RSF/yr.", "$32.50"],
	["rent_per_sf_yr", "32.50", "Annual rent: $32.50 per sq ft", "$32.50"],
	["nnn_per_sf_yr", "4.50", "Expenses are $4.50 PSF annually."],
	["term_months", "120", "ten (10) years"],
	["term_months", "120", "ten (10) years", "10"],
	["term_months", "120", "Term: 10 years", "10"],
	["term_months", "120", "Initial term (months): 120", "120"],
	["term_months", "60", "for five years from delivery"],
	["rent_days_after_delivery", "45", "forty-five days after delivery"],
	["rent_days_after_delivery", "90", "Rent days after delivery: 90", "90"],
	[
		"premises_address",
		"100 Example Way",
		"located at 100 EXAMPLE Way, Suite 210",
	],
	["suite_label", "210", "The leased space is in suite 210."],
	["suite_label", "210", "Premises: 100 Example Way, Suite 210", "210"],
] as const) {
	test(`structured ${field} cites "${quote}" in "${text}"`, () => {
		const start = text.indexOf(quote);
		const citation = {
			page: 0,
			start,
			end: start + quote.length,
			method: "structured_extraction",
		} as const;
		const candidate = leaseCandidateOf({
			document_id,
			sha256,
			pages: [text],
			readings: [{ field, value, ...citation }],
		});
		assert.deepEqual(candidate.terms[field], {
			status: "found",
			value,
			citations: [citation],
		});
	});
}

test("a cited option kind retains its normalized spelling", () => {
	const text = "Option 1 Kind: early_termination";
	const candidate = leaseCandidateOf({
		document_id,
		sha256,
		pages: [text],
		readings: [
			{
				field: "option_kind",
				value: "early_termination",
				option_number: 1,
				page: 0,
				start: text.indexOf("early"),
				end: text.length,
				method: "structured_extraction",
			},
		],
	});
	assert.partialDeepStrictEqual(candidate.options, [
		{ number: 1, kind: { value: "early_termination" } },
	]);
});

test("a citation must support the field, normalized value and units", () => {
	const rent = "Base rent: $32.50 per square foot per year";
	for (const [field, value, text, quote = text] of [
		["term_months", "999", "LEASE"],
		["term_months", "10", "Term: 10 years"],
		["term_months", "10", "Term: 10 years", "10"],
		["term_months", "10", "ten (10) years"],
		["term_months", "60", "five months"],
		["term_months", "999", "Parking: 999", "999"],
		["term_months", "999", "Suite: 999", "999"],
		["rent_per_sf_yr", "34", rent],
		["rent_per_sf_yr", "32.50", rent, "2.50"],
		["rent_per_sf_yr", "2.50", "$32.50/SF/yr", "2.50/SF/yr"],
		["rent_per_sf_yr", "3200", "$3200 per month"],
		["rent_per_sf_yr", "3200", "$3200"],
		["rent_per_sf_yr", "3200", "$3200 per month and $32.50/SF/yr", "$3200"],
		["rent_per_sf_yr", "32.50", "$32.50\nper SF per year", "$32.50"],
		[
			"executed_on",
			"2026-10-15",
			"Effective Date: October 15, 2026",
			"October 15, 2026",
		],
		["executed_on", "2026-10-15", "Lease Date: October 16, 2026"],
		[
			"executed_on",
			"2026-10-15",
			"Effective Date: October 15, 2026 (not signed)",
		],
		["suite_label", "21", "Suite 210"],
		["rent_per_sf_yr", "32.50", rent, "Base rent: $32.50"],
		["nnn_per_sf_yr", "3200", "NNN: $3200 per month"],
		["document_type", "lease", "FIRST AMENDMENT TO LEASE", "LEASE"],
		["document_type", "lease", "AMENDMENT\nLEASE"],
		["expiration_on", "2026-01-01", "Effective Date: 2026-01-01", "2026-01-01"],
		["option_kind", "renewal", "Option 1 Kind: Renewal"],
	] as const) {
		const start = text.indexOf(quote);
		const candidate = leaseCandidateOf({
			document_id,
			sha256,
			pages: [text],
			readings: [
				{
					field,
					value,
					page: 0,
					start,
					end: start + quote.length,
					method: "structured_extraction",
					option_number: field === "option_kind" ? 2 : undefined,
				},
			],
		});
		assert.ok(candidate.problems.includes(`${field}_invalid`), text);
		if (field === "document_type")
			assert.equal(candidate.document_type, "other");
		else if (field === "option_kind") assert.deepEqual(candidate.options, []);
		else assert.deepEqual(candidate.terms[field], { status: "missing" });
	}
});

test("lease evidence rejects a split UTF-16 character at either boundary", () => {
	const reading = {
		field: "term_months",
		value: "12",
		page: 0,
		method: "structured_extraction",
	} as const;
	for (const [start, end] of [
		[0, 1],
		[1, 2],
	] as const) {
		const candidate = leaseCandidateOf({
			document_id,
			sha256,
			pages: ["📄"],
			readings: [{ ...reading, start, end }],
		});
		assert.ok(candidate.problems.includes("citation_out_of_range"));
		assert.deepEqual(candidate.terms.term_months, { status: "missing" });
	}
});

test("lease.target resolves its exact suite or returns deal properties in order", () => {
	const [property] = fixture.cedar_properties;
	assert.ok(property);
	const [suite] = property.suites;
	assert.ok(suite);
	const deal_properties = fixture.cedar_properties;
	assert.deepEqual(
		leaseTargetOf({
			premises_address: "100 Example Way",
			suite_label: "210",
			deal_properties,
		}),
		{
			status: "resolved",
			property_id: property.property_id,
			suite_ids: [suite.suite_id],
		},
	);
	assert.deepEqual(
		leaseTargetOf({
			premises_address: " 100  EXAMPLE Way. ",
			suite_label: "210.",
			deal_properties,
		}),
		{
			status: "resolved",
			property_id: property.property_id,
			suite_ids: [suite.suite_id],
		},
	);
	assert.deepEqual(
		leaseTargetOf({
			premises_address: null,
			suite_label: null,
			deal_properties,
		}),
		{
			status: "resolved",
			property_id: property.property_id,
			suite_ids: [],
		},
	);
	assert.deepEqual(
		leaseTargetOf({
			premises_address: null,
			suite_label: "999",
			deal_properties,
		}),
		{
			status: "property_unresolved",
			choices: [property.property_id],
		},
	);
	const ambiguous = [
		...deal_properties,
		{ ...property, property_id: "second" },
	];
	for (const premises_address of [null, "100 Example Way", "999 Example Way"]) {
		assert.deepEqual(
			leaseTargetOf({
				premises_address,
				suite_label: "210",
				deal_properties: ambiguous,
			}),
			{
				status: "property_unresolved",
				choices: [property.property_id, "second"],
			},
		);
	}
});

test("stored grounded evidence folds without pages exactly as the pages do", () => {
	const structured = (
		field: Parameters<typeof groundLeaseReadings>[1][number]["field"],
		value: string,
		page: number,
		quote: string,
		text: readonly string[],
		extra = {},
	) => {
		const start = text[page]?.indexOf(quote) ?? -1;
		assert.ok(start >= 0, quote);
		return {
			field,
			value,
			page,
			start,
			end: start + quote.length,
			method: "structured_extraction",
			...extra,
		} as const;
	};
	const options = [
		"Option 1 Kind: renewal\nOption 1 Notice Date: 2036-09-30\nOption 1 Terms: Example option",
		"Option 2 Kind: early termination\nOption 2 Terms: Example exit",
	];
	const unsigned = [
		"LEASE\nBase rent: $3200 per month\nLANDLORD: Example Owner\nBy: TBD\nPremises: 1\u{1f600} Example Way",
	];
	const cases = [
		{
			pages,
			readings: [
				...leaseReadingsOf(pages),
				structured(
					"rent_per_sf_yr",
					"34.00",
					3,
					"Base annual rent: $34.00/SF/yr",
					pages,
					{
						confidence: 0.99,
					},
				),
				structured(
					"expiration_on",
					"12/31/2036",
					1,
					"December 31, 2036",
					pages,
				),
				structured("expiration_on", "2027-01-01", 1, "January 1, 2027", pages),
			],
		},
		{ pages: options, readings: leaseReadingsOf(options) },
		{
			pages: unsigned,
			readings: [
				...leaseReadingsOf(unsigned),
				structured("rent_per_sf_yr", "3200.00", 0, "$3200 per month", unsigned),
				structured(
					"signature",
					"landlord",
					0,
					"LANDLORD: Example Owner\nBy: TBD",
					unsigned,
				),
				{
					...structured(
						"premises_address",
						"Example Way",
						0,
						"Example Way",
						unsigned,
					),
					start: (unsigned[0]?.indexOf("\u{1f600}") ?? 0) + 1,
				},
			],
		},
	];
	for (const source of cases) {
		const fresh = groundLeaseReadings(source.pages, source.readings);
		const stored = groundedEvidence.parse(
			JSON.parse(JSON.stringify(storedEvidence(fresh))),
		);
		assert.ok(stored.readings.every((reading) => !("confidence" in reading)));
		assert.deepEqual(
			foldLeaseEvidence({ document_id, sha256 }, [stored]),
			leaseCandidateOf({ document_id, sha256, ...source }),
		);
	}
	const [lease, numbered, rejected] = cases.map((source) =>
		leaseCandidateOf({ document_id, sha256, ...source }),
	);
	assert.deepEqual(lease?.terms.expiration_on, {
		status: "found",
		value: "2036-12-31",
		citations: [
			{ page: 1, start: 52, end: 69, method: "pdf_text" },
			{ page: 1, start: 52, end: 69, method: "structured_extraction" },
		],
	});
	assert.equal(lease?.terms.rent_per_sf_yr.status, "contradictory");
	assert.deepEqual(lease?.problems, [
		"expiration_on_invalid",
		"rent_per_sf_yr_contradictory",
	]);
	assert.deepEqual(
		numbered?.options.map(({ number, kind }) => [number, kind]),
		[
			[1, found("renewal", 0, 15, 22)],
			[2, found("early_termination", 1, 15, 32)],
		],
	);
	assert.deepEqual(rejected?.problems.slice(0, 3), [
		"rent_per_sf_yr_invalid",
		"signature_invalid",
		"citation_out_of_range",
	]);
});

test("supplemental lease evidence distinguishes estimates, delivery and option windows", () => {
	const text = [
		"FIRST AMENDMENT TO LEASE",
		"Execution Date: 2027-01-03",
		"Estimated Commencement Date: 2027-02-01",
		"Possession Date: 2027-01-02",
		"Rent Commencement Date: 30 days after delivery",
		"Option 1 Kind: Early termination",
		"Option 1 Window Opens: 2030-01-01",
		"Option 1 Window Closes: 2030-02-01",
		"Option 1 Notice: 90 days before expiration",
		"Option 1 Terms: Pay three months' rent",
		"LANDLORD: Example Owner",
		"By: Joan Sample",
		"TENANT: Example Tenant",
		"By: Dale Sample",
	].join("\n");
	const start = text.indexOf("2027-02-01");
	const candidate = leaseCandidateOf({
		document_id,
		sha256,
		pages: [text],
		readings: [
			...leaseReadingsOf([text]),
			{
				field: "commencement_on",
				value: "2027-02-01",
				page: 0,
				start,
				end: start + 10,
				method: "structured_extraction",
			},
		],
	});
	assert.partialDeepStrictEqual(candidate, {
		document_type: "amendment",
		executed: true,
		terms: {
			commencement_on: { status: "missing" },
			commencement_estimate_on: {
				status: "found",
				value: "2027-02-01",
				citations: [
					{ method: "pdf_text", page: 0, start, end: start + 10 },
					{ method: "structured_extraction", page: 0, start, end: start + 10 },
				],
			},
			delivery_on: { status: "found", value: "2027-01-02" },
			rent_days_after_delivery: { status: "found", value: "30" },
		},
	});
	assert.partialDeepStrictEqual(candidate.options[0], {
		kind: { status: "found", value: "early_termination" },
		window_opens_on: { status: "found", value: "2030-01-01" },
		window_closes_on: { status: "found", value: "2030-02-01" },
		notice_days_before_expiration: { status: "found", value: "90" },
		terms: { status: "found", value: "Pay three months' rent" },
	});
	assert.ok(candidate.problems.includes("commencement_estimated"));
});
