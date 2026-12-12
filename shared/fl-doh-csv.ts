import { type CsvField, csvRecords } from "./csv.ts";
import {
	FL_PANHANDLE_ZIP3,
	type LeadRadarItem,
	type LeadVertical,
} from "./lead-management-wire.ts";

const professionNames = [
	"profession",
	"profession_name",
	"profession_description",
];
const licenseNumbers = [
	"license_number",
	"license_no",
	"lic_number",
	"license",
];
const statusNames = [
	"license_status",
	"status",
	"status_description",
	"license_status_description",
];
const issueDates = [
	"original_issue_date",
	"original_date",
	"original_license_date",
	"date_originally_issued",
	"issue_date",
	"date_issued",
];
const zipCodes = [
	"practice_zip",
	"practice_zip_code",
	"zip",
	"zip_code",
	"postal_code",
	"mailing_zip",
	"mailing_zip_code",
];

const professions: readonly (readonly [LeadVertical, RegExp])[] = [
	["dental", /\b(dent\w*|orthodont\w*)\b/],
	[
		"aprn",
		/\b(aprn|arnp|nurse practitioner|advanced practice registered nurse)\b/,
	],
	[
		"behavioral",
		/\b(behavioral|mental health|psycholog\w*|social work\w*|counsel\w*|marriage and family therap\w*)\b/,
	],
	[
		"therapy",
		/\b(physical therap\w*|occupational therap\w*|speech language patholog\w*|speech therap\w*)\b/,
	],
	["optometry", /\boptometr\w*\b/],
	["chiropractic", /\bchiro\w*\b/],
	["podiatry", /\bpodiatr\w*\b/],
	["veterinary", /\bvet\w*\b/],
	["medical", /\b(medic\w*|physician\w*|osteopath\w*)\b/],
];

function issueDate(value: string | null) {
	if (!value) return null;
	const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
	const date = us
		? [us[3], us[1]?.padStart(2, "0"), us[2]?.padStart(2, "0")].join("-")
		: value;
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
	const instant = new Date(date);
	return Number.isFinite(instant.getTime()) &&
		instant.toISOString().slice(0, 10) === date
		? date
		: null;
}

function licenseItem(
	field: CsvField,
	after: string,
	through: string,
): LeadRadarItem | null {
	const profession = field(...professionNames);
	const license = field(...licenseNumbers);
	const status = field(...statusNames);
	const zip = field(...zipCodes);
	const state = field(
		"practice_state",
		"state",
		"mailing_state",
	)?.toUpperCase();
	const issued = issueDate(field(...issueDates));
	if (
		!profession ||
		!license ||
		!status ||
		!/^(active|clear|active[\s,/-]+clear|clear[\s,/-]+active)$/i.test(status) ||
		!zip ||
		!/^\d{5}(?:-?\d{4})?$/.test(zip) ||
		!FL_PANHANDLE_ZIP3.some((prefix) => zip.startsWith(prefix)) ||
		(state && state !== "FL" && state !== "FLORIDA") ||
		!issued ||
		issued < after ||
		issued > through
	)
		return null;

	const words = profession
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim();
	const vertical = professions.find(([, pattern]) => pattern.test(words))?.[0];
	if (!vertical) return null;
	const business =
		/\b(facilit(?:y|ies)|offices?|establishments?|clinics?)\b/i.test(
			[words, field("license_type", "license_category", "licensee_type")]
				.filter(Boolean)
				.join(" "),
		);
	const person = [
		field("first_name", "licensee_first_name"),
		field("last_name", "licensee_last_name"),
	]
		.filter(Boolean)
		.join(" ");
	const named = field("licensee_name", "full_name", "name");
	const name = business
		? (field(
				"business_name",
				"facility_name",
				"office_name",
				"establishment_name",
				"organization_name",
				"dba_name",
			) ??
			named ??
			person)
		: person || named;
	if (!name) return null;

	const qualification = `Florida license issued for ${profession}`;
	return {
		source_key: ["fl-doh", words.replaceAll(" ", "-"), license].join(":"),
		name,
		qualification,
		source_row: {
			license,
			profession,
			zip,
			state: "FL",
			city: field("practice_city", "city", "mailing_city"),
			county: field("practice_county", "county", "mailing_county"),
			address: field(
				"practice_address",
				"address",
				"address_line_1",
				"mailing_address",
				"mailing_address_1",
			),
			kind: business ? "company" : "person",
			play_category: business ? "startup" : "associate",
			vertical,
		},
		estimated_lease_on: null,
		lease_estimate_source: null,
		signals: [
			{
				signal_kind: "license_issued",
				signal_date: issued,
				summary: qualification,
				source_url: null,
				payload: { profession, license },
			},
		],
	};
}

export function parseFlDohLicenses(text: string, asOf: Date) {
	const through = asOf.toISOString().slice(0, 10);
	const after = new Date(asOf.getTime() - 180 * 86_400_000)
		.toISOString()
		.slice(0, 10);
	const items: LeadRadarItem[] = [];
	let read = 0;
	for (const field of csvRecords(text, [
		professionNames,
		licenseNumbers,
		statusNames,
		issueDates,
		zipCodes,
	])) {
		read++;
		const item = licenseItem(field, after, through);
		if (item) items.push(item);
	}
	return { items, read, kept: items.length, skipped: read - items.length };
}
