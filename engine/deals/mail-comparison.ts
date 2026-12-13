import { sql, type Transaction } from "kysely";
import type { DB, JsonObject } from "../next-database.d.ts";
import { sortedHash } from "../save.ts";

type Db = Transaction<DB>;
type Baseline = {
	id: string;
	revision: number;
	fields: JsonObject;
	completed: boolean;
};
type OfferRef = {
	deal_id: string;
	property_id: string;
	from_party_id: string;
	offered_at?: string | undefined;
};

export async function offerRounds(db: Db, ref: OfferRef, happenedAt: string) {
	const { rows } = await sql<Baseline>`
		select o.id, o.round as revision, false as completed,
			jsonb_strip_nulls(jsonb_build_object(
				'property_id', o.property_id, 'from_party_id', o.from_party_id, 'from_role', o.from_role,
				'status', o.status, 'answers_round', o.answers_round, 'expires_on', o.expires_on,
				'rent_per_sf_yr', o.rent_per_sf_yr, 'nnn_per_sf_yr', o.nnn_per_sf_yr, 'term_months', o.term_months,
				'ti_per_sf', o.ti_per_sf, 'free_rent_months', o.free_rent_months, 'escalation_pct', o.escalation_pct,
				'commencement_on', o.commencement_on, 'commencement_days_after_delivery', o.commencement_days_after_delivery,
				'other_terms', o.other_terms,
				'offered_at', case when ${ref.offered_at !== undefined} then
					to_char(o.offered_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end
			)) as fields
		from offer o
		where o.deal_id = ${ref.deal_id} and o.property_id = ${ref.property_id} and o.from_party_id = ${ref.from_party_id}
			and (o.offered_at at time zone 'America/Chicago')::date =
				(${ref.offered_at ?? happenedAt}::timestamptz at time zone 'America/Chicago')::date
		order by o.round desc
		-- Earlier rounds are history: terms that return to one are a new counter.
		limit 1
	`.execute(db);
	return rows;
}

export async function tourPlans(
	db: Db,
	ref: { deal_id: string; planned_on: string },
) {
	const { rows } = await sql<Baseline>`
		select t.id, t.revision, t.completed_activity_id is not null as completed,
			jsonb_strip_nulls(jsonb_build_object(
				'planned_on', t.planned_on, 'planned_start_time', t.planned_start_time, 'notes', t.notes,
				'stops', (select jsonb_agg(jsonb_build_object(
					'property_id', s.property_id, 'planned_start_time', s.planned_start_time
				) order by s.position) from tour_stop s where s.tour_plan_id = t.id)
			)) as fields
		from tour_plan t
		where t.deal_id = ${ref.deal_id} and t.planned_on = ${ref.planned_on} and t.cancelled_at is null
		order by t.created_at desc, t.id
	`.execute(db);
	return rows;
}

const labels = {
	from_role: "Role",
	status: "Reported status",
	answers_round: "Answers round",
	expires_on: "Expiry",
	rent_per_sf_yr: "Rent ($/sf/year)",
	nnn_per_sf_yr: "NNN ($/sf/year)",
	term_months: "Term (months)",
	ti_per_sf: "TI ($/sf)",
	free_rent_months: "Free rent (months)",
	escalation_pct: "Annual increase (%)",
	commencement_on: "Commencement",
	commencement_days_after_delivery: "Days after delivery",
	other_terms: "Other terms",
	offered_at: "Offer time (UTC)",
	planned_start_time: "Tour start",
	notes: "Notes",
};

type Addresses = Map<string, string>;
function stopLabels(fields: JsonObject, addresses: Addresses) {
	const stops = fields.stops;
	return Array.isArray(stops)
		? stops.map((stop) => {
				if (!stop || typeof stop !== "object" || Array.isArray(stop))
					return "Unknown";
				return [
					addresses.get(String(stop.property_id)) ?? "Unknown property",
					stop.planned_start_time,
				]
					.filter(Boolean)
					.join(" · ");
			})
		: [];
}

export function comparison(
	report: JsonObject,
	targets: Baseline[],
	addresses: Addresses,
) {
	const prior = targets[0];
	const fields = prior?.fields ?? {};
	const differences: { label: string; before: string; after: string }[] = [];
	function difference(label: string, before: unknown, after: unknown) {
		if (before !== after)
			differences.push({
				label,
				before: String(before ?? "Not recorded"),
				after: String(after ?? "Not stated"),
			});
	}
	for (const [key, label] of Object.entries(labels))
		difference(label, fields[key], report[key]);
	const before = stopLabels(fields, addresses);
	const after = stopLabels(report, addresses);
	for (let i = 0; i < Math.max(before.length, after.length); i++)
		difference(`Stop ${i + 1}`, before[i], after[i]);
	const actions: string[] = [];
	if (!targets.some((row) => sortedHash(report) === sortedHash(row.fields))) {
		if (report.property_id) actions.push("round");
		else {
			if (prior && !prior.completed && targets.length === 1)
				actions.push("replace");
			actions.push("separate");
		}
	}
	return {
		version: sortedHash({ report, targets }),
		differences,
		actions: [...actions, "dismiss"],
	};
}
