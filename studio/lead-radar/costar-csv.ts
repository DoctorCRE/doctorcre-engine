import type {
	ActionChannel,
	LeadPlayCategory,
	LeadRadarIngest,
	LeaseBucket,
} from "../../shared/lead-management.ts";

export type LeadRadarItem = LeadRadarIngest["items"][number];

export const COSTAR_SOURCE_ID = "costar-lease-csv";
const LEASE_ESTIMATE_SOURCE = "CoStar lease-event estimate, month precision";
const EMAIL = /^[^@\s,;<>]+@[^@\s,;<>]+\.[a-z]{2,}$/;
const INSTITUTIONAL =
	/\b(?:hospital|health system|medical center|university|college|county|state of|department of|veterans|va)\b/i;
const MONTHS = [
	"jan",
	"feb",
	"mar",
	"apr",
	"may",
	"jun",
	"jul",
	"aug",
	"sep",
	"oct",
	"nov",
	"dec",
];

function readQuotedCell(text: string, start: number) {
	let value = "";
	let from = start + 1;
	for (;;) {
		const quote = text.indexOf('"', from);
		if (quote < 0) throw new Error("csv_unterminated_quote");
		value += text.slice(from, quote);
		if (text[quote + 1] !== '"') {
			const next = quote + 1;
			if (next < text.length && !",\r\n".includes(text.charAt(next)))
				throw new Error("csv_text_after_quote");
			return { value, next };
		}
		value += '"';
		from = quote + 2;
	}
}

function readPlainCell(text: string, start: number) {
	let stop = start;
	while (stop < text.length && !",\r\n".includes(text.charAt(stop))) stop++;
	return { value: text.slice(start, stop), next: stop };
}

export function* csvRows(text: string): Generator<string[]> {
	const end = text.length;
	let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
	while (at < end) {
		const row: string[] = [];
		for (;;) {
			const cell =
				text[at] === '"' ? readQuotedCell(text, at) : readPlainCell(text, at);
			row.push(cell.value);
			at = cell.next;
			if (text[at] !== ",") break;
			at++;
		}
		if (text[at] === "\r") at++;
		if (text[at] === "\n") at++;
		yield row;
	}
}

export type CsvField = (...aliases: string[]) => string | null;

const headerKey = (name: string) =>
	name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim();

export function* csvRecords(text: string): Generator<CsvField> {
	const rows = csvRows(text);
	const header = rows.next();
	if (header.done) return;
	const index = new Map(header.value.map((name, i) => [headerKey(name), i]));
	for (const row of rows) {
		if (row.every((cell) => cell.trim() === "")) continue;
		yield (...aliases) => {
			for (const alias of aliases) {
				const position = index.get(headerKey(alias));
				const value = position === undefined ? "" : row[position]?.trim();
				if (value) return value;
			}
			return null;
		};
	}
}

function leaseMonth(text: string): { year: number; month: number } | null {
	const value = text.trim().toLowerCase();
	const iso = /^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/.exec(value);
	const slashed = /^(\d{1,2})\/(?:\d{1,2}\/)?(\d{4}|\d{2})$/.exec(value);
	const named = /^([a-z]{3})[a-z]*\.?[\s,-]+(\d{4})$/.exec(value);
	const [year, month] = iso
		? [Number(iso[1]), Number(iso[2])]
		: slashed
			? [
					Number(slashed[2]) + (slashed[2]?.length === 2 ? 2000 : 0),
					Number(slashed[1]),
				]
			: named
				? [Number(named[2]), MONTHS.indexOf(named[1] ?? "") + 1]
				: [0, 0];
	return month >= 1 && month <= 12 && year >= 2000 ? { year, month } : null;
}

function leaseBucket(
	lease: { year: number; month: number },
	asOf: Date,
): LeaseBucket | null {
	const months =
		lease.year * 12 +
		lease.month -
		(asOf.getUTCFullYear() * 12 + asOf.getUTCMonth() + 1);
	if (months < 0) return "past_due";
	if (months < 12) return "0_12m";
	if (months < 24) return "12_24m";
	return months < 36 ? "24_36m" : null;
}

const LEASE_TIER = {
	past_due: "T1",
	"0_12m": "T1",
	"12_24m": "T2",
	"24_36m": "T3",
} as const satisfies Record<LeaseBucket, string>;

type Occupancy = "tenant" | "owner_occupier" | "institutional";

function occupancy(field: CsvField, name: string): Occupancy {
	const stated = field(
		"Occupancy Type",
		"Occupancy",
		"Owner Occupied",
		"Owner/Tenant",
	);
	if (
		stated &&
		/^(?:y|yes|true|owner|owner[\s-]occupied|owner user)$/i.test(stated)
	)
		return "owner_occupier";
	return INSTITUTIONAL.test(name) ? "institutional" : "tenant";
}

const keyPart = (value: string | null) =>
	(value ?? "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");

function leaseMetadata(field: CsvField, asOf: Date) {
	const expiration = field(
		"Lease Expiration",
		"Lease Expiration Date",
		"Expiration Date",
		"Lease Expires",
		"Exp Date",
	);
	const lease = expiration ? leaseMonth(expiration) : null;
	const estimated_lease_on = lease
		? `${lease.year}-${String(lease.month).padStart(2, "0")}-01`
		: null;
	const bucket = lease ? leaseBucket(lease, asOf) : null;
	const tier = bucket ? LEASE_TIER[bucket] : null;
	return { estimated_lease_on, bucket, tier };
}

function buildCostarItem(field: CsvField, asOf: Date): LeadRadarItem | null {
	const name = field(
		"Tenant Name",
		"Tenant",
		"Company Name",
		"Company",
		"Business Name",
	);
	const address = field(
		"Address",
		"Building Address",
		"Property Address",
		"Street Address",
	);
	if (!name || !address) return null;
	const suite = field("Suite", "Floor/Suite", "Unit");
	const zip = field("Zip", "Zip Code", "Postal Code");
	const email = field("Email", "Contact Email", "Tenant Email")?.toLowerCase();
	const usableEmail = email && EMAIL.test(email) ? email : null;
	const { estimated_lease_on, bucket, tier } = leaseMetadata(field, asOf);
	const kind = occupancy(field, name);
	const play_category: LeadPlayCategory =
		kind === "owner_occupier" ? "expansion" : "lease_renewal";
	const action_channel: ActionChannel = usableEmail ? "email" : "walk_in";
	const id = field("Tenant ID", "Lease ID", "Comp ID", "Record ID");
	const source_key = id
		? `costar:${keyPart(id)}`
		: `costar:${[name, address, suite, zip].map(keyPart).join("|")}`;
	const where = [address, suite, field("City"), field("State"), zip]
		.filter(Boolean)
		.join(", ");
	return {
		source_key,
		source_row: {
			source: COSTAR_SOURCE_ID,
			name,
			contact_name: field("Contact Name", "Contact", "Tenant Contact"),
			email: usableEmail,
			phone: field("Phone", "Contact Phone", "Tenant Phone", "Phone Number"),
			address,
			suite,
			city: field("City"),
			state: field("State"),
			zip,
			county: field("County"),
			industry: field("Industry", "Tenant Industry", "Occupant Type", "Use"),
			square_feet: field("SF Occupied", "Square Feet", "SF Leased", "Size"),
			occupancy: kind,
			play_category,
			action_channel,
			lease_bucket: bucket,
			lease_tier: tier,
		},
		name,
		qualification: tier
			? `${tier} lease event at ${where}`
			: `Lease event at ${where}`,
		estimated_lease_on,
		lease_estimate_source: estimated_lease_on ? LEASE_ESTIMATE_SOURCE : null,
		signals: [
			{
				signal_kind: "lease_event",
				signal_date: estimated_lease_on,
				summary: estimated_lease_on
					? `Lease expires about ${estimated_lease_on.slice(0, 7)}`
					: "Lease event without an expiration month",
				source_url: null,
				payload: { occupancy: kind, lease_tier: tier },
			},
		],
	};
}

export function readCostarCsv(
	text: string,
	asOf: Date,
): { items: LeadRadarItem[]; skipped: number } {
	const items: LeadRadarItem[] = [];
	let skipped = 0;
	for (const field of csvRecords(text)) {
		const item = buildCostarItem(field, asOf);
		if (item) items.push(item);
		else skipped++;
	}
	return { items, skipped };
}
