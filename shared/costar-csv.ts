import { type CsvField, csvRecords } from "./csv.ts";
import type { LeadRadarItem } from "./lead-management-wire.ts";

const EMAIL =
	/^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;

const monthNames = [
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

function leaseMonth(value: string) {
	const iso = /^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/.exec(value);
	const us = /^(\d{1,2})\/(?:\d{1,2}\/)?(\d{4}|\d{2})$/.exec(value);
	const named = /^([a-z]{3})[a-z]*\.?[\s,-]+(\d{4})$/i.exec(value);
	const year = iso?.[1] ?? us?.[2] ?? named?.[2];
	const month =
		iso?.[2] ??
		us?.[1] ??
		(named && String(monthNames.indexOf(named[1]?.toLowerCase() ?? "") + 1));
	if (!year || !month) return null;
	const fourDigits = year.length === 2 ? `20${year}` : year;
	return Number(month) >= 1 && Number(month) <= 12
		? `${fourDigits}-${month.padStart(2, "0")}-01`
		: null;
}

const keyPart = (value: string | null) =>
	(value ?? "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");
const tenantNames = [
	"tenant_name",
	"tenant",
	"company_name",
	"company",
	"practice_name",
	"business_name",
	"name",
	"occupant",
];

function leaseTier(month: string | null, asOf: Date) {
	if (!month) return null;
	const months =
		Number(month.slice(0, 4)) * 12 +
		Number(month.slice(5, 7)) -
		(asOf.getUTCFullYear() * 12 + asOf.getUTCMonth() + 1);
	if (months < 12) return "T1";
	if (months < 24) return "T2";
	return months < 36 ? "T3" : null;
}

function coStarItem(field: CsvField, asOf: Date): LeadRadarItem | null {
	const name = field(...tenantNames);
	if (!name) return null;
	const estimate = field(
		"estimated_lease_on",
		"lease_expiration_date",
		"lease_expiration",
		"lease_expiry",
		"lease_end_date",
		"lease_end",
		"lease_event_date",
		"expiration_date",
		"lease_expires",
		"exp_date",
	);
	const estimated_lease_on = estimate ? leaseMonth(estimate) : null;
	if (estimate && !estimated_lease_on) return null;
	const address = field(
		"property_address",
		"building_address",
		"street_address",
		"address",
	);
	const city = field("city", "property_city");
	const state = field("state", "property_state");
	const suite = field("suite", "floor_suite", "unit");
	const zip = field("zip", "zip_code", "postal_code");
	const occupancy = field(
		"occupancy_type",
		"occupancy",
		"owner_occupied",
		"owner_tenant",
		"tenant_type",
		"classification",
	);
	const ownerOccupied =
		/^(?:y|yes|true|owner|owner[ _-]occup(?:ied|ier)|owner user)$/i.test(
			occupancy ?? "",
		);
	const kind = ownerOccupied
		? "owner_occupier"
		: /\b(?:hospital|health system|university|institutional)\b/i.test(
					`${name} ${occupancy ?? ""}`,
				)
			? "institutional"
			: "tenant";
	const id = field(
		"tenant_id",
		"lease_id",
		"comp_id",
		"record_id",
		"source_key",
		"external_id",
		"id",
	);
	const source_key = id
		? `costar:${keyPart(id)}`
		: `costar:${[name, address, suite, zip].map(keyPart).join("|")}`;
	const tier = leaseTier(estimated_lease_on, asOf);
	const email = field("email", "tenant_email", "contact_email");
	const segment =
		field("segment", "tier") ?? [tier, "lease event"].filter(Boolean).join(" ");
	return {
		source_key,
		name,
		qualification: segment,
		source_row: {
			segment,
			play_category: kind === "owner_occupier" ? "expansion" : "lease_renewal",
			occupancy: kind,
			lease_tier: tier,
			practice_name: name,
			kind: "company",
			address,
			suite,
			zip,
			city,
			state,
			county: field("county", "property_county"),
			vertical: field("vertical", "specialty"),
			email,
			contact_name: field("contact_name", "contact", "tenant_contact"),
			action_channel:
				email && EMAIL.test(email.toLowerCase()) ? "email" : "walk_in",
			phone: field("phone", "tenant_phone", "contact_phone"),
		},
		estimated_lease_on,
		lease_estimate_source: estimated_lease_on
			? "CoStar lease-event estimate, month precision"
			: null,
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

export function parseCoStar(text: string, asOf: Date) {
	const items: LeadRadarItem[] = [];
	let skipped = 0;
	for (const field of csvRecords(text, [tenantNames])) {
		const item = coStarItem(field, asOf);
		if (item) items.push(item);
		else skipped++;
	}
	return { items, skipped };
}
