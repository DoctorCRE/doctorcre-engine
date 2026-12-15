import { inflateRawSync } from "node:zlib";
import { type CsvField, csvRecords } from "../../shared/csv.ts";
import {
	FL_PANHANDLE_ZIP3,
	type LeadPlayCategory,
	type LeadRadarItem,
	type LeadVertical,
} from "../../shared/lead-management-wire.ts";
import { practiceDomain } from "./enrich-contact.ts";

export const NPPES_SOURCE_ID = "nppes-weekly";
export const NPPES_INDEX_URL = "https://download.cms.gov/nppes/NPI_Files.html";
const NPPES_HOST = "download.cms.gov";
const WEEKLY_TOLERANCE_DAYS = 21;
const DAY = 86_400_000;

const TERRITORY_ZIP3 = {
	FL: FL_PANHANDLE_ZIP3,
	AL: ["363", "364", "365", "366"],
} as const;

const COUNTY_BY_CITY: Record<string, string> = {
	pensacola: "Escambia",
	cantonment: "Escambia",
	milton: "Santa Rosa",
	pace: "Santa Rosa",
	navarre: "Santa Rosa",
	"gulf breeze": "Santa Rosa",
	"fort walton beach": "Okaloosa",
	destin: "Okaloosa",
	crestview: "Okaloosa",
	niceville: "Okaloosa",
	"mary esther": "Okaloosa",
	"defuniak springs": "Walton",
	"santa rosa beach": "Walton",
	"miramar beach": "Walton",
	"panama city": "Bay",
	"panama city beach": "Bay",
	"lynn haven": "Bay",
	tallahassee: "Leon",
	mobile: "Mobile",
	saraland: "Mobile",
	semmes: "Mobile",
	theodore: "Mobile",
	daphne: "Baldwin",
	fairhope: "Baldwin",
	foley: "Baldwin",
	"gulf shores": "Baldwin",
	"orange beach": "Baldwin",
	"spanish fort": "Baldwin",
	"bay minette": "Baldwin",
	robertsdale: "Baldwin",
	dothan: "Houston",
};

// Hospitals and hospital units, DME, home health, transport and FQHCs are not practice prospects.
const EXCLUDED_TAXONOMY = ["27", "28", "332B", "251E", "34", "261QF0400X"];

const VERTICAL_TAXONOMY: [string, LeadVertical][] = [
	["1223", "dental"],
	["152W", "optometry"],
	["111N", "chiropractic"],
	["213E", "podiatry"],
	["2251", "therapy"],
	["225X", "therapy"],
	["235Z", "therapy"],
	["101Y", "behavioral"],
	["103T", "behavioral"],
	["1041", "behavioral"],
	["106H", "behavioral"],
	["363L", "aprn"],
	["364S", "aprn"],
	["207", "medical"],
	["208", "medical"],
	["363A", "medical"],
	["261QD0000X", "dental"],
];

export type WeeklyFile = { url: string; start: string; end: string };

function cmsDate(text: string) {
	return `20${text.slice(4, 6)}-${text.slice(0, 2)}-${text.slice(2, 4)}`;
}

export function cmsUrl(address: string, base?: string): URL {
	const url = new URL(address, base);
	if (url.protocol !== "https:" || url.hostname !== NPPES_HOST)
		throw new Error("nppes_host_refused");
	return url;
}

export function selectWeeklyFile(html: string, now: number): WeeklyFile {
	const files = [
		...html.matchAll(
			/href\s*=\s*["']([^"']*NPPES_Data_Dissemination_(\d{6})_(\d{6})_Weekly(?:_V2)?\.zip)["']/gi,
		),
	].map(([, href = "", start = "", end = ""]) => ({
		url: cmsUrl(href, NPPES_INDEX_URL).href,
		start: cmsDate(start),
		end: cmsDate(end),
	}));
	const fresh = files
		.filter(({ end }) => now - Date.parse(end) <= WEEKLY_TOLERANCE_DAYS * DAY)
		.sort((a, b) => b.end.localeCompare(a.end) || b.url.localeCompare(a.url));
	const [newest] = fresh;
	if (!newest)
		throw new Error(
			files.length ? "nppes_weekly_stale" : "nppes_index_changed",
		);
	return newest;
}

// Reads one member of an in-memory zip so the provider file never touches disk.
function readZipMember(
	zip: Uint8Array,
	match: (name: string) => boolean,
): Uint8Array | null {
	const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
	let end = zip.byteLength - 22;
	while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
	if (end < 0) throw new Error("zip_directory_missing");
	const entries = view.getUint16(end + 10, true);
	let at = view.getUint32(end + 16, true);
	const decoder = new TextDecoder();
	for (let n = 0; n < entries; n++) {
		if (view.getUint32(at, true) !== 0x02014b50)
			throw new Error("zip_entry_invalid");
		const method = view.getUint16(at + 10, true);
		const size = view.getUint32(at + 20, true);
		const nameLength = view.getUint16(at + 28, true);
		const skip = nameLength + view.getUint16(at + 30, true);
		const local = view.getUint32(at + 42, true);
		const name = decoder.decode(zip.subarray(at + 46, at + 46 + nameLength));
		at += 46 + skip + view.getUint16(at + 32, true);
		if (!match(name)) continue;
		if (size === 0xffffffff) throw new Error("zip64_unsupported");
		const data =
			local +
			30 +
			view.getUint16(local + 26, true) +
			view.getUint16(local + 28, true);
		const body = zip.subarray(data, data + size);
		if (method === 0) return body;
		if (method === 8) return inflateRawSync(body);
		throw new Error("zip_method_unsupported");
	}
	return null;
}

const isProviderFile = (name: string) =>
	/(?:^|\/)npidata_pfile_[^/]*\.csv$/i.test(name) && !/fileheader/i.test(name);
const websiteColumns = [
	"Provider Business Practice Location Address Website URL",
	"Provider Practice Website URL",
	"Provider Website URL",
	"Practice Website URL",
	"Website URL",
	"Website",
];

function primaryTaxonomy(field: CsvField): string | null {
	let first: string | null = null;
	for (let n = 1; n <= 15; n++) {
		const code = field(`Healthcare Provider Taxonomy Code_${n}`);
		if (!code) continue;
		first ??= code;
		if (field(`Healthcare Provider Primary Taxonomy Switch_${n}`) === "Y")
			return code;
	}
	return first;
}

const verticalFor = (taxonomy: string | null): LeadVertical =>
	VERTICAL_TAXONOMY.find(([prefix]) => taxonomy?.startsWith(prefix))?.[1] ??
	"other";

function usDate(text: string | null): string | null {
	const parts = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text ?? "");
	return parts ? `${parts[3]}-${parts[1]}-${parts[2]}` : null;
}

export function territory(state: string | null, zip: string | null) {
	const prefixes: readonly string[] | undefined =
		state === "FL" || state === "AL" ? TERRITORY_ZIP3[state] : undefined;
	return Boolean(zip && prefixes?.includes(zip.slice(0, 3)));
}

function providerName(field: CsvField, organization: boolean): string | null {
	if (organization)
		return field("Provider Organization Name (Legal Business Name)");
	const person = [
		field("Provider First Name"),
		field("Provider Last Name (Legal Name)"),
	]
		.filter(Boolean)
		.join(" ");
	const credential = field("Provider Credential Text");
	return person && (credential ? `${person}, ${credential}` : person);
}

function nppesPlayCategory(
	organization: boolean,
	vertical: LeadVertical,
): LeadPlayCategory {
	if (organization) return "startup";
	return vertical === "other" ? "unclassified" : "associate";
}

function buildNppesItem(
	field: CsvField,
	file: WeeklyFile,
): LeadRadarItem | null {
	const npi = field("NPI");
	const state = field("Provider Business Practice Location Address State Name");
	const zip =
		field("Provider Business Practice Location Address Postal Code")?.slice(
			0,
			5,
		) ?? null;
	const enumerated = usDate(field("Provider Enumeration Date"));
	const eligible =
		npi &&
		/^\d{10}$/.test(npi) &&
		!field("NPI Deactivation Date") &&
		enumerated &&
		enumerated >= file.start &&
		territory(state, zip);
	if (!eligible) return null;
	const taxonomy = primaryTaxonomy(field);
	if (EXCLUDED_TAXONOMY.some((prefix) => taxonomy?.startsWith(prefix)))
		return null;
	const organization = field("Entity Type Code") === "2";
	const name = providerName(field, organization);
	if (!name) return null;
	const vertical = verticalFor(taxonomy);
	const play_category = nppesPlayCategory(organization, vertical);
	const city = field("Provider Business Practice Location Address City Name");
	const county = COUNTY_BY_CITY[city?.toLowerCase() ?? ""] ?? null;
	const where = [city, state].filter(Boolean).join(", ");
	const website = practiceWebsite(field(...websiteColumns));
	return {
		source_key: `npi:${npi}`,
		source_row: {
			source: NPPES_SOURCE_ID,
			npi,
			entity_type: organization ? "organization" : "individual",
			name,
			taxonomy_code: taxonomy,
			vertical,
			play_category,
			address: field("Provider First Line Business Practice Location Address"),
			suite: field("Provider Second Line Business Practice Location Address"),
			city,
			state,
			zip,
			county,
			phone: field(
				"Provider Business Practice Location Address Telephone Number",
			),
			...(website && { website_url: website.href }),
			enumerated_on: enumerated,
		},
		name,
		qualification: `New ${organization ? "organization" : "provider"} NPI in ${where}`,
		estimated_lease_on: null,
		lease_estimate_source: null,
		signals: [
			{
				signal_kind: "nppes_new_npi",
				signal_date: enumerated,
				summary: `NPI ${npi} enumerated ${enumerated}${taxonomy ? ` (taxonomy ${taxonomy})` : ""}`,
				source_url: file.url,
				payload: { npi, taxonomy_code: taxonomy, week_end: file.end },
			},
		],
	};
}

function readNppesWeekly(csv: string, file: WeeklyFile): LeadRadarItem[] {
	const items: LeadRadarItem[] = [];
	for (const field of csvRecords(csv)) {
		const item = buildNppesItem(field, file);
		if (item) items.push(item);
	}
	return items;
}

function practiceWebsite(endpoint: string | null) {
	const url = endpoint && /^https?:\/\//i.test(endpoint) && URL.parse(endpoint);
	if (
		!url ||
		!practiceDomain(url.hostname) ||
		url.username ||
		url.password ||
		url.port ||
		/(?:^|[.-])(?:fhir|api|hl7|interop)(?:[.-]|$)/i.test(url.hostname) ||
		/(?:^|[/_-])(?:fhir|api|apis|hl7|smart|oauth2?|metadata|webservices|services|v[1-9]\d*)(?:[/_-]|$)/i.test(
			url.pathname.replace(/%[0-9a-f]{2}/gi, (part) =>
				String.fromCharCode(Number.parseInt(part.slice(1), 16)),
			),
		)
	)
		return null;
	url.search = "";
	url.hash = "";
	return url;
}

function applyEndpoint(item: LeadRadarItem, field: CsvField) {
	const endpoint = field("Endpoint");
	const type = field("Endpoint Type", "Endpoint Type Code")?.toUpperCase();
	const [signal] = item.signals;
	if (
		signal &&
		endpoint &&
		(type === "DIRECT" || /^mailto:|^[^:/]+@/i.test(endpoint))
	)
		signal.payload.direct_address_present = true;

	const url =
		practiceWebsite(field(...websiteColumns)) ??
		(!type || type === "OTHERS" ? practiceWebsite(endpoint) : null);
	if (!url) return;
	const saved = item.source_row.website_url;
	if (
		!saved ||
		(String(saved).startsWith("http:") && url.protocol === "https:")
	)
		item.source_row.website_url = url.href;
}

export function readNppesZip(zip: Uint8Array, file: WeeklyFile) {
	const decoder = new TextDecoder();
	const providers = readZipMember(zip, isProviderFile);
	if (!providers) throw new Error("nppes_member_missing");
	const items = readNppesWeekly(decoder.decode(providers), file);
	const endpoints = readZipMember(
		zip,
		(name) =>
			/(?:^|\/)endpoint_pfile_[^/]*\.csv$/i.test(name) &&
			!/fileheader/i.test(name),
	);
	if (!endpoints) return items;

	const byNpi = new Map(items.map((item) => [item.source_row.npi, item]));
	for (const field of csvRecords(decoder.decode(endpoints), [
		["NPI"],
		["Endpoint", ...websiteColumns],
	])) {
		const item = byNpi.get(field("NPI"));
		if (item) applyEndpoint(item, field);
	}
	return items;
}
