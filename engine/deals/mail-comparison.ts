import { sql, type Transaction } from "kysely";
import type { FileTermField } from "../../shared/offer-reconciliation.ts";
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

export const inboundRollout = "2026-12-15T13:36:46Z";

export const currentMailFiles = sql<boolean>`not exists (
	select from jsonb_array_elements(c.report->'attachment_terms') term
	join document successor on successor.supersedes_id = (term->>'document_id')::uuid
)`;

// Shared by queue selection, capture under the email lock and owner reconciliation.
// A human link settles the ranking. Only a live correction can contest it.
export const inboundMail = sql`
 select a.activity_id,a.deal_id,u.id owner_user_id,c.id::text link_change_id,
   c.changed_at,c.changed_by_user_id,e.authored,e.body,e.sender,e.subject,e.conversation_id
 from activity_about a join deal d on d.id=a.deal_id
 join app_user u on u.id=d.owner_user_id and u.is_account_partner
 join email_mailbox m on m.activity_id=a.activity_id and m.user_id=u.id
 join email e on e.activity_id=m.activity_id
 join change c on c.table_name='activity_about' and c.action='insert'
  and c.record=jsonb_build_object('activity_id',a.activity_id,'deal_id',a.deal_id,
   'party_id',null,'property_id',null,'created_at',a.created_at)
 where not exists(select from party_email p join app_user partner on partner.id=p.party_id
    where partner.is_account_partner and p.address=e.sender)
  and not exists(select from activity_about b where b.activity_id=a.activity_id and b.deal_id<>a.deal_id)
  and not exists(select from proposal p where p.activity_id=a.activity_id
    and (p.kind='file_to_deal' or p.kind='possible_new_deal' and coalesce(p.filing_scope,'deal')<>'vendor')
    and (p.status='pending' or p.status='dismissed' and p.deal_id=a.deal_id))
  and coalesce((select phase from deal_phase_change where deal_id=d.id order by happened_at desc limit 1),'') not in ('closed','dead')`;

export const reviewedMail = (
	mailbox: string,
) => sql`select * from (${inboundMail}) filed
 where owner_user_id=(select id from app_user where slug=${mailbox}) and changed_by_user_id is not null and changed_at>=${inboundRollout}::timestamptz`;

export async function seedInboundMail(
	tx: Db,
	deal: string,
	source: { activity_id: string } | { document_id: string },
) {
	await sql`insert into doc_deal_decision(owner_user_id,activity_id,deal_id,source_session_id)
 select owner_user_id,activity_id,deal_id,null from (${inboundMail}) filed
 where deal_id=${deal} and ${
		"activity_id" in source
			? sql`activity_id=${source.activity_id}`
			: sql`exists(select from email_document ed where ed.document_id=${source.document_id}
 and ed.email_activity_id=filed.activity_id)`
 }
 on conflict do nothing`.execute(tx);
}

// The same-day query above answers whether to append a round, not what changed.
export async function comparisonRound(
	tx: Db,
	source: OfferRef & {
		activity_id: string;
		answers_round?: number | undefined;
	},
	happenedAt: string,
	offerId: string | null,
) {
	const { rows } = await sql<{
		terms: Record<FileTermField, number | null>;
		explicit: boolean;
		peers: string;
	}>`
 select to_jsonb(o) terms, o.round is not distinct from ${source.answers_round ?? null}::integer as explicit,
 count(*) over(partition by o.offered_at) peers
 from offer o left join offer current_offer on current_offer.id=${offerId}
 where o.deal_id=${source.deal_id} and o.property_id=${source.property_id}
 and o.offered_at<coalesce(current_offer.offered_at,${source.offered_at ?? happenedAt}::timestamptz)
 and (current_offer.id is null or o.round<current_offer.round)
 and not exists(select from deal_mail_change m where m.activity_id=${source.activity_id} and m.offer_id=o.id)
 order by explicit desc,o.offered_at desc limit 1`.execute(tx);
	const prior = rows[0];
	return prior && (prior.explicit || prior.peers === "1")
		? prior.terms
		: undefined;
}
