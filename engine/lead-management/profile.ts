import { sql, type Transaction } from "kysely";
import {
	LEAD_PROFILE_VERSION,
	type LeadProfile,
	leadProfileSchema,
} from "../../shared/lead-management.ts";
import type { DB } from "../next-database.d.ts";
import { radarTimestamp } from "../territory-radar/snapshot.ts";
import { candidateFields, classifyCandidate } from "./classify.ts";
import { type CandidateRow, candidateById } from "./hub.ts";

type TimelineEntry = LeadProfile["timeline"][number];

async function workedLead(tx: Transaction<DB>, id: string) {
	const { rows } = await sql<{
		id: string;
		name: string;
		city: string | null;
		npi: string | null;
		estimated_lease_on: string | null;
		lease_estimate_source: string | null;
		segment: string | null;
		how_found: string | null;
		created_at: string;
	}>`
		select p.id, p.name, p.city, p.npi, p.how_found, p.created_at,
			r.estimated_lease_on::text, r.lease_estimate_source, r.segment
		from party p join party_role r on r.party_id = p.id and r.role = 'lead'
		where p.id = coalesce((select survivor_id from merged_party where id = ${id}), ${id}::uuid)
	`.execute(tx);
	return rows[0];
}

async function leadTimeline(
	tx: Transaction<DB>,
	candidate: string | null,
	party: string | null,
) {
	const { rows } = await sql<{ entry: TimelineEntry }>`
		select jsonb_build_object('kind', 'activity', 'id', a.id, 'happened_at', a.happened_at,
			'activity_kind', a.kind, 'summary', a.summary) as entry
		from activity_about aa join activity a on a.id = aa.activity_id where aa.party_id = ${party}
		union all
		select jsonb_build_object('kind', 'outreach_send', 'id', s.id,
			'happened_at', coalesce(s.sent_at, s.scheduled_for), 'status', s.status, 'subject', s.subject)
		from lead_sequence_enrollment e join lead_outreach_send s on s.enrollment_id = e.id
		where e.party_id = ${party} or e.candidate_id = ${candidate}
		union all
		select jsonb_build_object('kind', 'walk_in', 'id', w.id, 'happened_at', w.visited_at,
			'owner_user_id', w.owner_user_id, 'visited_at', w.visited_at, 'staff_contact_name', w.staff_contact_name,
			'outcome', w.outcome, 'notes', w.notes, 'next_visit_on', w.next_visit_on)
		from lead_walkin_log w where w.party_id = ${party} or w.candidate_id = ${candidate}
		union all
		select jsonb_build_object('kind', 'marketing_inquiry', 'id', i.id, 'happened_at', i.received_at,
			'summary', coalesce(i.note, i.offer))
		from marketing_inquiry i where i.party_id = ${party}
	`.execute(tx);
	return rows
		.map(({ entry }) => ({
			...entry,
			happened_at: radarTimestamp(entry.happened_at),
			...(entry.kind === "walk_in" && {
				visited_at: radarTimestamp(entry.visited_at),
			}),
		}))
		.sort(
			(left, right) =>
				Date.parse(right.happened_at) - Date.parse(left.happened_at) ||
				left.id.localeCompare(right.id),
		);
}

const countyCorridors = new Map([
	["FL:escambia", ["pensacola"]],
	["FL:santa rosa", ["santa-rosa"]],
	["FL:okaloosa", ["okaloosa"]],
	["FL:walton", ["south-walton"]],
	["FL:bay", ["bay"]],
	["FL:leon", ["tallahassee"]],
	["AL:mobile", ["mobile"]],
	["AL:baldwin", ["eastern-shore", "south-baldwin"]],
	["AL:houston", ["dothan"]],
]);

const cityCorridors = new Map([
	["pensacola", ["pensacola"]],
	["pace", ["santa-rosa"]],
	["destin", ["okaloosa"]],
	["santa rosa beach", ["south-walton"]],
	["panama city", ["bay"]],
	["tallahassee", ["tallahassee"]],
	["mobile", ["mobile"]],
	["daphne", ["eastern-shore"]],
	["gulf shores", ["south-baldwin"]],
	["dothan", ["dothan"]],
]);

async function nearbyRadar(
	tx: Transaction<DB>,
	place: { state: string | null; county: string | null; city: string | null },
) {
	const corridors =
		countyCorridors.get(`${place.state}:${place.county?.toLowerCase()}`) ??
		cityCorridors.get(place.city?.toLowerCase() ?? "");
	if (!corridors) return [];
	const { rows } = await sql<LeadProfile["territory_radar"][number]>`
		select id, title, summary, corridor, source_url, detected_at
		from territory_radar_item where corridor = any(${corridors}::text[])
		order by detected_at desc, id desc limit 3
	`.execute(tx);
	return rows.map((item) => ({
		...item,
		detected_at: radarTimestamp(item.detected_at),
	}));
}

export async function leadProfile(
	tx: Transaction<DB>,
	id: string,
): Promise<LeadProfile | null> {
	const original = await candidateById(tx, id);
	const party =
		!original || original.promoted_party_id
			? await workedLead(tx, original?.promoted_party_id ?? id)
			: undefined;
	if (!original && !party) return null;
	const candidate =
		original ??
		(
			await sql<CandidateRow>`
		select id, name, source, source_row, qualification, created_at, status, reason, promoted_party_id,
			estimated_lease_on::text, lease_estimate_source
		from candidate where promoted_party_id = ${party?.id ?? null}
		order by created_at, id limit 1
	`.execute(tx)
		).rows[0];
	const partyId = party?.id ?? null;
	const candidateId = candidate?.id ?? null;
	const field = candidateFields(candidate?.source_row);
	const estimated_lease_on =
		party?.estimated_lease_on ?? candidate?.estimated_lease_on ?? null;
	const facts = classifyCandidate(
		{
			source_row: candidate?.source_row ?? {
				city: party?.city,
				segment: party?.segment,
			},
			estimated_lease_on,
		},
		new Date(),
	);

	const [contact, signals, promotion, territory_radar, timeline] =
		await Promise.all([
			sql<Pick<LeadProfile, "emails" | "phones" | "do_not_contact">>`
			with addresses as (
				select address::text as email, is_primary from party_email where party_id = ${partyId}
				union all select ${facts.email}::text, true where ${partyId}::uuid is null and ${facts.email}::text is not null
			)
			select
				coalesce((select jsonb_agg(jsonb_build_object('email', a.email, 'status', coalesce(ch.status, 'unverified'))
					order by a.is_primary desc, a.email) from addresses a left join candidate_email_check ch using (email)), '[]') as emails,
				coalesce((select array_agg(number::text order by is_primary desc, number) from party_phone where party_id = ${partyId}),
					case when ${partyId}::uuid is null and ${facts.phone}::text is not null then array[${facts.phone}::text] else '{}' end) as phones,
				exists(select from active_do_not_contact where party_id = ${partyId})
				or exists(select from addresses a join party_email e on e.address = a.email
					join active_do_not_contact d on d.party_id = e.party_id)
				or exists(select from lead_sequence_enrollment e join addresses a on a.email = e.recipient_email
					where e.status = 'stopped_dnc') as do_not_contact
		`.execute(tx),
			sql<LeadProfile["provenance"]["signals"][number]>`
			select id, source_id, signal_kind, signal_date::text, summary, source_url, payload
			from candidate_signal where candidate_id = ${candidateId} order by signal_date desc nulls last, id
		`.execute(tx),
			candidate?.promoted_party_id
				? sql<NonNullable<LeadProfile["provenance"]["promotion"]>>`
				select changed_at as promoted_at, changed_by_user_id, changed_by_job, changed_for_user_id
				from change where table_name = 'candidate' and record = jsonb_build_object('id', ${candidateId}::uuid)
					and new_value->>'status' = 'promoted'
				order by id limit 1
			`
						.execute(tx)
						.then(({ rows }) => rows[0])
				: undefined,
			nearbyRadar(tx, { ...facts, city: party?.city ?? facts.city }),
			leadTimeline(tx, candidateId, partyId),
		]);
	const reachable = contact.rows[0];
	const npi = party?.npi ?? field("npi");
	const address = field("street_address", "practice_address", "address");
	const firstSeen = candidate?.created_at ?? party?.created_at;
	return leadProfileSchema.parse({
		schema_version: LEAD_PROFILE_VERSION,
		id: partyId ?? id,
		candidate_id: candidateId,
		party_id: partyId,
		name: party?.name ?? candidate?.name,
		practice_name: facts.practice_name,
		play_category: facts.play_category,
		vertical: facts.vertical,
		county: facts.county,
		city: party?.city ?? facts.city,
		state: facts.state,
		license: field("license", "license_number"),
		npi: npi && /^\d{10}$/.test(npi) ? npi : null,
		specialty: field("specialty", "taxonomy_label"),
		estimated_lease_on,
		lease_estimate_source:
			party?.lease_estimate_source ?? candidate?.lease_estimate_source ?? null,
		action_channel: reachable?.emails.length
			? "email"
			: facts.action_channel === "walk_in"
				? "walk_in"
				: "research",
		emails: reachable?.emails ?? [],
		phones: reachable?.phones ?? [],
		address: address === facts.email ? null : address,
		do_not_contact:
			candidate?.reason === "do_not_contact" ||
			reachable?.do_not_contact === true,
		provenance: {
			source: candidate?.source ?? party?.how_found ?? null,
			first_seen_at: firstSeen ? radarTimestamp(firstSeen) : null,
			signals: signals.rows,
			promotion: promotion
				? { ...promotion, promoted_at: radarTimestamp(promotion.promoted_at) }
				: null,
		},
		territory_radar,
		timeline,
	});
}
