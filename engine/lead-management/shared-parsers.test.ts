import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCoStar } from "../../shared/costar-csv.ts";
import { csvRecords, csvRows } from "../../shared/csv.ts";
import { parseFlDohLicenses } from "../../shared/fl-doh-csv.ts";
import {
	leadCampaignScorecardSchema,
	leadProfileSchema,
	leadProfileV2Schema,
	leadRadarEnrichSchema,
	leadRadarIngestSchema,
} from "../../shared/lead-management.ts";

const asOf = new Date("2026-07-01T14:00:00Z");

function fixtures(rows: string, separator: string) {
	return rows.trim().replaceAll("|", separator).replaceAll("\n", "\r\n");
}

for (const separator of [",", "\t"]) {
	const format = separator === "," ? "CSV" : "TSV";
	test(`${format} reads BOM, quoted delimiters, doubled quotes and multiline cells`, () => {
		const input = `\uFEFF${fixtures(
			`"Practice, Name"|Contact_Email|Notes
"Example ""West"", Dental"|contact@example.test|"Line 1
Line 2"
Example East|east@example.test|`,
			separator,
		)}`;
		const [header, first, second] = [...csvRows(input)];
		assert.deepEqual(header, ["Practice, Name", "Contact_Email", "Notes"]);
		assert.deepEqual(first, [
			'Example "West", Dental',
			"contact@example.test",
			"Line 1\r\nLine 2",
		]);
		assert.deepEqual(second, ["Example East", "east@example.test", ""]);
		assert.deepEqual(
			[...csvRecords(input)].map((field) => field("email", "contact email")),
			["contact@example.test", "east@example.test"],
		);
	});

	test(`CoStar ${format} preserves the Engine keys and maps lease tiers and occupancy`, () => {
		const { items, skipped } = parseCoStar(
			fixtures(
				`Tenant Name|Property Address|Suite|ZIP Code|Lease ID|Lease Expiration Date|Occupancy Type|Contact Name|Tenant Email
Example Dental|1 Fixture Way|Suite 2|32301|Lease 1|Jul 2026|Tenant|Example Contact|
Example Optometry|2 Fixture Way|A|32401||7/24/27|Owner-Occupied||
Example Hospital|3 Fixture Way||32501|Lease 3|2028-07-10|||practice@example.test
Example Clinic|4 Fixture Way|||||||
Example Date Error|||||2026-13-01|||
|5 Fixture Way|||Lease 5|Jul 2026|||`,
				separator,
			),
			asOf,
		);
		assert.equal(skipped, 2);
		assert.deepEqual(
			items.map(({ source_key, estimated_lease_on, source_row }) => [
				source_key,
				estimated_lease_on,
				source_row.lease_tier,
				source_row.occupancy,
				source_row.play_category,
				source_row.action_channel,
			]),
			[
				[
					"costar:lease-1",
					"2026-07-01",
					"T1",
					"tenant",
					"lease_renewal",
					"walk_in",
				],
				[
					"costar:example-optometry|2-fixture-way|a|32401",
					"2027-07-01",
					"T2",
					"owner_occupier",
					"expansion",
					"walk_in",
				],
				[
					"costar:lease-3",
					"2028-07-01",
					"T3",
					"institutional",
					"lease_renewal",
					"email",
				],
				[
					"costar:example-clinic|4-fixture-way||",
					null,
					null,
					"tenant",
					"lease_renewal",
					"walk_in",
				],
			],
		);
		assert.equal(items[0]?.source_row.contact_name, "Example Contact");
		assert.equal(
			items[0]?.lease_estimate_source,
			"CoStar lease-event estimate, month precision",
		);
		assert.equal(items[0]?.signals[0]?.signal_date, "2026-07-01");
		assertIngest("costar-lease-csv", items);
	});

	test(`FL DOH ${format} includes the ZIP and issue-date boundaries and maps office licenses`, () => {
		const { items, read, kept, skipped } = parseFlDohLicenses(
			fixtures(
				`Profession Name|License Number|First Name|Last Name|Business Name|License Status|Original Issue Date|Mailing Zip Code|Mailing State
Dentist|F322|Example|Outside||Active|06/30/2026|32201|FL
Dentist|F323|Example|Cutoff||Clear|01/02/2026|32301-1234|FL
Dental Office|F324|||Example Office|Active|07/01/2026|32401|FLORIDA
Advanced Practice Registered Nurse|F325|Example|Nurse||Active|2026-06-30|32501|FL
Dentist|F326|Example|Outside||Active|06/30/2026|32601|FL
Dentist|Fold|Example|Old||Active|01/01/2026|32301|FL
Dentist|Ffuture|Example|Future||Active|07/02/2026|32301|FL
Dentist|Finactive|Example|Inactive||Inactive|06/30/2026|32301|FL
Accountant|Fother|Example|Other||Active|06/30/2026|32301|FL
Dentist|Fbad|Example|Bad Date||Active|02/30/2026|32301|FL
Dentist|Fal|Example|Other State||Active|06/30/2026|32301|AL`,
				separator,
			),
			asOf,
		);
		assert.deepEqual(
			{ read, kept, skipped },
			{ read: 11, kept: 3, skipped: 8 },
		);
		assert.deepEqual(
			items.map(({ source_key, source_row, signals }) => [
				source_key,
				source_row.play_category,
				source_row.vertical,
				source_row.kind,
				signals[0]?.signal_kind,
				signals[0]?.signal_date,
			]),
			[
				[
					"fl-doh:dentist:F323",
					"associate",
					"dental",
					"person",
					"license_issued",
					"2026-01-02",
				],
				[
					"fl-doh:dental-office:F324",
					"startup",
					"dental",
					"company",
					"license_issued",
					"2026-07-01",
				],
				[
					"fl-doh:advanced-practice-registered-nurse:F325",
					"associate",
					"aprn",
					"person",
					"license_issued",
					"2026-06-30",
				],
			],
		);
		assertIngest("fl-doh-licensure", items);
	});
}

function assertIngest(source: string, items: unknown[]) {
	const batch = {
		schema_version: "lead-radar-ingest.v1",
		run_key: "00000000-0000-4000-8000-000000002723",
		source_id: source,
		started_at: asOf.toISOString(),
		finished_at: asOf.toISOString(),
		items,
	};
	const parsed = leadRadarIngestSchema.parse(batch);
	assert.ok(parsed.items.every((item) => item.match_only === false));
	const [first] = parsed.items;
	assert.ok(first);
	const matched = leadRadarIngestSchema.parse({
		...batch,
		items: [{ ...first, match_only: true }],
	});
	assert.equal(matched.items[0]?.match_only, true);
}

test("parsers refuse missing headers, malformed quoting and inconsistent row widths", () => {
	for (const text of ["", "\uFEFF\r\n", "unknown,fields\r\nExample,Data"]) {
		assert.throws(() => parseCoStar(text, asOf), { message: "invalid_csv" });
		assert.throws(() => parseFlDohLicenses(text, asOf), {
			message: "invalid_csv",
		});
	}
	for (const text of [
		'Tenant Name,Lease ID\r\n"Unfinished,1',
		'Tenant Name,Lease ID\r\n"Example"x,1',
		"Tenant Name,Lease ID\r\nExample",
	]) {
		assert.throws(() => parseCoStar(text, asOf), { message: "invalid_csv" });
	}
	assert.throws(
		() =>
			parseFlDohLicenses(
				'Profession,License Number,Status,Issue Date,ZIP\n"Dentist',
				asOf,
			),
		{ message: "invalid_csv" },
	);
});

test("FL DOH returns zero counts for a valid header with no records", () => {
	assert.deepEqual(
		parseFlDohLicenses("Profession,License Number,Status,Issue Date,ZIP", asOf),
		{ items: [], read: 0, kept: 0, skipped: 0 },
	);
});

test("FL DOH reads the state's original-date header after a spreadsheet export", () => {
	const csv =
		"Profession-Name,License-Number,Status,Original-Date,Zip-Code,First-Name,Last-Name\nDentist,F100,CLEAR/ACTIVE,06/01/2026,32501,Example,Licensee";
	const { items, kept } = parseFlDohLicenses(csv, asOf);
	assert.equal(kept, 1);
	assert.equal(items[0]?.source_key, "fl-doh:dentist:F100");
	assert.equal(items[0]?.signals[0]?.signal_date, "2026-06-01");
});

test("Batch 2 wire schemas keep v1 profiles strict and validate the new payloads", () => {
	const id = "00000000-0000-4000-8000-000000002723";
	const profile = {
		id,
		candidate_id: id,
		party_id: null,
		name: "Example Prospect",
		practice_name: null,
		play_category: "associate",
		vertical: "dental",
		action_channel: "research",
		county: null,
		city: null,
		state: null,
		license: null,
		npi: null,
		specialty: null,
		estimated_lease_on: null,
		lease_estimate_source: null,
		address: null,
		emails: [],
		phones: [],
		do_not_contact: false,
		provenance: {
			source: null,
			first_seen_at: null,
			signals: [],
			promotion: null,
		},
		territory_radar: [],
		timeline: [],
	};
	const v1 = { schema_version: "lead-profile.v1", ...profile };
	const enrolled_by = { first_name: "Example", status: "active" };
	const v2 = { ...v1, schema_version: "lead-profile.v2", enrolled_by };
	assert.deepEqual(leadProfileSchema.parse(v1), v1);
	assert.equal(
		leadProfileSchema.safeParse({ ...v1, enrolled_by }).success,
		false,
	);
	assert.deepEqual(leadProfileV2Schema.parse(v2), v2);
	const stageFields = {
		stage: "outreach_active",
		owner: "example_partner",
		base_version: 42,
	};
	assert.deepEqual(leadProfileV2Schema.parse({ ...v2, ...stageFields }), {
		...v2,
		...stageFields,
	});
	const empty = { stage: null, owner: null, base_version: null };
	assert.deepEqual(leadProfileV2Schema.parse({ ...v2, ...empty }), {
		...v2,
		...empty,
	});
	assert.equal(
		leadProfileSchema.safeParse({ ...v1, ...stageFields }).success,
		false,
	);
	assert.equal(
		leadProfileV2Schema.safeParse({ ...v2, stage: "future_stage" }).success,
		false,
	);

	const score = {
		enrolled: 1,
		sent: 1,
		replied: 0,
		positive: 0,
		bounced: 0,
		promoted: 0,
		deals_opened: 0,
	};
	const scorecard = {
		schema_version: "lead-campaign-scorecard.v1",
		sequences: [
			{
				sequence_id: id,
				slug: "example",
				name: "Example",
				totals: score,
				touches: [{ step_order: 1, ...score }],
			},
		],
		by_play: [{ play_category: "associate", ...score }],
		by_vertical: [{ vertical: "dental", ...score }],
		by_county: [{ county: "Example", ...score }],
		generated_at: asOf.toISOString(),
	};
	assert.deepEqual(leadCampaignScorecardSchema.parse(scorecard), scorecard);

	const noContact = {
		candidate_id: id,
		website_url: "https://example.test",
		found_on_url: null,
		email: null,
		check: null,
	};
	const email = "practice@example.test";
	const contact = {
		...noContact,
		email,
		found_on_url: "https://example.test/contact",
		check: {
			email,
			status: "mx_ok",
			provider: "local-mx",
			checked_at: asOf.toISOString(),
		},
	};
	const enrich = {
		schema_version: "lead-radar-enrich.v1",
		items: [noContact, contact],
	};
	assert.deepEqual(leadRadarEnrichSchema.parse(enrich), enrich);
	assert.equal(
		leadRadarEnrichSchema.safeParse({
			...enrich,
			items: [{ ...contact, email: "other@example.test" }],
		}).success,
		false,
	);
});
