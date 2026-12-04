import assert from "node:assert/strict";
import { test } from "node:test";
import fixture from "../../docs/deal-capture-plan-linking/replay-starting-state.json" with {
	type: "json",
};
import {
	leaseCandidateOf,
	leaseReadingsOf,
	leaseTargetOf,
} from "./lease-candidate.ts";

const document_id = "00000000-0000-4000-8000-0000000000d3";
const sha256 = "a".repeat(64);
const { lease_pages: pages, draft_pages: draft } = fixture;

test("the replay parser emits the exact lease and draft citations", () => {
	assert.deepEqual(leaseReadingsOf(pages), fixture.lease_readings.slice(0, -1));
	assert.deepEqual(leaseReadingsOf(draft), fixture.draft_readings);
});

test("lease.executed_candidate preserves both cited rent values and ignores confidence", () => {
	const structured = {
		field: "rent_per_sf_yr",
		value: "34.00",
		page: 1,
		start: 70,
		end: 87,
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
						citations: [{ page: 1, start: 81, end: 87, method: "pdf_text" }],
					},
					{
						value: "34.00",
						citations: [
							{ page: 1, start: 70, end: 87, method: "structured_extraction" },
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
		pages[1]?.slice(structured.start, structured.end),
		"Base Rent: $32.50",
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
		problems: ["document_not_executed", "executed_on_missing"],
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
			{ page: 1, start: 81, end: 87, method: "pdf_text" },
			{ page: 1, start: 70, end: 87, method: "structured_extraction" },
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
			["nnn_per_sf_yr", "4.50", null, "$4.50"],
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
