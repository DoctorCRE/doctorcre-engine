import { sql, type Transaction } from "kysely";
import {
	LEAD_PROFILE_VERSION,
	type LeadProfile,
	leadProfileSchema,
	leadProfileV2Schema,
} from "../../shared/lead-management.ts";
import { LEAD_PROFILE_V2_VERSION } from "../../shared/lead-management-wire.ts";
import { prospectReason } from "../../shared/lead-priority.ts";
import { contactHolds } from "../contact-holds.ts";
import { currentLeadPractice, leadSpecialty } from "../leads/board.ts";
import { leadVersions } from "../leads/versions.ts";
import type { DB } from "../next-database.d.ts";
import {
	candidateIdentity,
	type ProspectBlock,
	prospectBlock,
} from "../prospect-eligibility.ts";
import { conversionStages } from "../prospects/membership.ts";
import { activeRadar } from "../territory-radar/noise.ts";
import { radarTimestamp } from "../territory-radar/snapshot.ts";
import { candidateFields, classifyCandidate } from "./classify.ts";
import {
	type CandidateRow,
	candidateById,
	heldEnrollment,
	latestWalkIn,
	type StoredClassification,
} from "./hub.ts";

type TimelineEntry = LeadProfile["timeline"][number];

async function workedLead(
	tx: Transaction<DB>,
	id: string,
	stageFields: boolean,
) {
	const { rows } = await sql<{
		id: string;
		name: string;
		practice_name: string | null;
		specialty: string | null;
		city: string | null;
		npi: string | null;
		estimated_lease_on: string | null;
		lease_estimate_source: string | null;
		segment: string | null;
		how_found: string | null;
		how_found_detail: string | null;
		can_convert: boolean;
		created_at: string;
		stage?: string | null;
		owner?: string | null;
		base_version?: string | null;
	}>`
		select p.id, p.name, p.city, p.npi, p.how_found, p.how_found_detail, p.created_at,
			r.estimated_lease_on::text, r.lease_estimate_source, r.segment,
			practice.name as practice_name, specialty.label as specialty,
			(r.stage in (${sql.join(conversionStages)}) and not exists(select from deal_party dp where dp.party_id = p.id)) as can_convert
			${stageFields ? sql`, r.stage, u.slug as owner, versions.base_version::text` : sql``}
		from party p join party_role r on r.party_id = p.id and r.role = 'lead'
		left join ${currentLeadPractice} practice on practice.person_id = p.id
		left join ${leadSpecialty} specialty on specialty.person_id = p.id
		${
			stageFields
				? sql`
			left join app_user u on u.id = r.owner_user_id
			left join lateral (${leadVersions(sql`p.id`)}) versions on true
		`
				: sql``
		}
		where p.id = coalesce((select survivor_id from merged_party where id = ${id}), ${id}::uuid)
		limit 1
	`.execute(tx);
	return rows[0];
}

async function leadTimeline(
	tx: Transaction<DB>,
	candidate: string | null,
	party: string | null,
) {
	const { rows } = await sql<{ entry: TimelineEntry }>`
		select entry from (
			select a.happened_at, a.id, jsonb_build_object('kind', 'activity', 'id', a.id, 'happened_at', a.happened_at,
				'activity_kind', a.kind, 'summary', a.summary) as entry
			from activity_about aa join activity a on a.id = aa.activity_id
			where aa.party_id = ${party}
				and (a.kind <> 'email' or exists (select from email_mailbox m
					where m.activity_id = a.id and m.user_id = knowledge_partner()))
			union all
			select coalesce(s.sent_at, s.scheduled_for), s.id, jsonb_build_object('kind', 'outreach_send', 'id', s.id,
				'happened_at', coalesce(s.sent_at, s.scheduled_for), 'status', s.status, 'subject', s.subject)
			from lead_sequence_enrollment e join lead_outreach_send s on s.enrollment_id = e.id
			where e.party_id = ${party} or e.candidate_id = ${candidate}
			union all
			select coalesce(w.visited_at, w.changed_at), w.id, jsonb_build_object('kind', 'walk_in', 'id', w.id,
				'happened_at', coalesce(w.visited_at, w.changed_at), 'owner_user_id', w.owner_user_id,
				'visited_at', w.visited_at, 'staff_contact_name', w.staff_contact_name, 'outcome', w.outcome,
				'notes', w.notes, 'next_visit_on', w.next_visit_on)
			from lead_walkin_log w where w.party_id = ${party} or w.candidate_id = ${candidate}
			union all
			select i.received_at, i.id, jsonb_build_object('kind', 'marketing_inquiry', 'id', i.id,
				'happened_at', i.received_at, 'summary', coalesce(i.note, i.offer))
			from marketing_inquiry i where i.party_id = ${party}
		) events
		order by happened_at desc, id asc
		limit 200
	`.execute(tx);
	return rows.map(({ entry }) => ({
		...entry,
		happened_at: radarTimestamp(entry.happened_at),
		...(entry.kind === "walk_in" && {
			visited_at: radarTimestamp(entry.visited_at),
		}),
	}));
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

export function visitCorridor(place: {
	state: string | null;
	county: string | null;
	city: string | null;
}) {
	const county = countyCorridors.get(
		`${place.state}:${place.county?.toLowerCase()}`,
	);
	if (county?.length === 1) return county[0];
	return place.state
		? cityCorridors
				.get(place.city?.toLowerCase() ?? "")
				?.find((corridor) => !county || county.includes(corridor))
		: undefined;
}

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
		from territory_radar_item i where ${activeRadar} and corridor = any(${corridors}::text[])
		order by detected_at desc, id desc limit 3
	`.execute(tx);
	return rows.map((item) => ({
		...item,
		detected_at: radarTimestamp(item.detected_at),
	}));
}

type WorkedLead = NonNullable<Awaited<ReturnType<typeof workedLead>>>;
type ProfileFacts = ReturnType<typeof classifyCandidate> & StoredClassification;

function workedLeadClassification(party?: WorkedLead): StoredClassification {
	const segment = (party?.segment ?? "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim();
	const reason = prospectReason({
		segment: party?.segment ?? null,
		est_lease_event: party?.estimated_lease_on ?? null,
	});
	const play_category =
		reason.kind === "unknown" ? "unclassified" : reason.kind;
	return {
		play_category,
		vertical: "other",
		action_channel:
			play_category === "lease_renewal" ||
			/\b(owner occup\w*|institutional)\b/.test(segment)
				? "walk_in"
				: "research",
		city: party?.city ?? null,
		county: null,
		state: null,
	};
}

async function resolveProfileRecords(
	tx: Transaction<DB>,
	id: string,
	stageFields: boolean,
) {
	const original = await candidateById(tx, id);
	const party =
		!original || original.promoted_party_id
			? await workedLead(tx, original?.promoted_party_id ?? id, stageFields)
			: undefined;
	if (!original && !party) return null;
	const candidate =
		original ??
		(
			await sql<CandidateRow>`
		select id, name, source, source_row, qualification, created_at, status, reason, promoted_party_id,
			estimated_lease_on::text, lease_estimate_source, play_category, vertical, action_channel, county, state, city
		from candidate where promoted_party_id = ${party?.id ?? null}
		order by created_at, id limit 1
	`.execute(tx)
		).rows[0];
	return { candidate, party };
}

async function loadProfileEvidence(
	tx: Transaction<DB>,
	{
		candidate,
		party,
		facts,
	}: {
		candidate: CandidateRow | undefined;
		party: WorkedLead | undefined;
		facts: ProfileFacts;
	},
) {
	const partyId = party?.id ?? null;
	const candidateId = candidate?.id ?? null;
	const source = candidate?.source ?? party?.how_found ?? null;
	const [contact, signals, promotion, territory_radar, timeline] =
		await Promise.all([
			sql<
				Pick<LeadProfile, "emails" | "phones" | "do_not_contact"> & {
					source_label: string | null;
					block: ProspectBlock | null;
					last_visit_outcome: string | null;
				}
			>`
			with addresses as (
				select address::text as email, is_primary from party_email where party_id = ${partyId}
				union all select ${facts.email}::text, true where ${partyId}::uuid is null and ${facts.email}::text is not null
			)
			select
				coalesce((select label from how_found where slug = ${source}),
					(select name from lead_radar_source where id = ${source}),
					initcap(translate(${source}::text, '_-', '  '))) as source_label,
				coalesce((select jsonb_agg(jsonb_build_object('email', a.email, 'status', coalesce(ch.status, 'unverified'))
					order by a.is_primary desc, a.email) from addresses a left join candidate_email_check ch using (email)), '[]') as emails,
				coalesce((select array_agg(number::text order by is_primary desc, number) from party_phone where party_id = ${partyId}),
					case when ${partyId}::uuid is null and ${facts.phone}::text is not null then array[${facts.phone}::text] else '{}' end) as phones,
				exists(select from (${contactHolds}) h
					where h.party_id = ${partyId} or h.address in (select email from addresses)) as do_not_contact,
				${prospectBlock({
					party: sql`${partyId}::uuid`,
					...candidateIdentity(
						sql`(select source_row from candidate where id = ${candidateId}::uuid)`,
					),
				})} as block,
				(select outcome from (${latestWalkIn(sql`${candidateId}::uuid`, sql`${partyId}::uuid`)}) visit) as last_visit_outcome
		`.execute(tx),
			sql<LeadProfile["provenance"]["signals"][number]>`
			select id, source_id, signal_kind, signal_date::text, summary, source_url, payload
			from candidate_signal where candidate_id = ${candidateId} order by signal_date desc nulls last, id limit 200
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
	return {
		reachable: contact.rows[0],
		signals: signals.rows,
		promotion,
		territory_radar,
		timeline,
	};
}

function profileChannel(
	reachable: Awaited<ReturnType<typeof loadProfileEvidence>>["reachable"],
	facts: ProfileFacts,
) {
	if (facts.play_category === "lease_renewal") {
		if (
			reachable?.emails.some(
				({ status }) => status === "verified" || status === "mx_ok",
			)
		)
			return "email";
		return reachable?.last_visit_outcome === "wrong_address"
			? "research"
			: "walk_in";
	}
	if (reachable?.emails.length) return "email";
	return facts.action_channel === "walk_in" ? "walk_in" : "research";
}

function normalizeNpi(value: string | null | undefined) {
	return value && /^\d{10}$/.test(value) ? value : null;
}

const reviewSummaries: Partial<Record<ProspectBlock, string>> = {
	existing_party:
		"Email, phone or NPI matches an existing contact. Review before claiming.",
	shared_phone: "Several people share this phone. Review before claiming.",
};

// The live identity check, shown beside the evidence so a hidden prospect says why.
function reviewSignal(id: string | null, block: ProspectBlock | null) {
	const summary = block && reviewSummaries[block];
	if (!id || !summary) return [];
	return [
		{
			id,
			source_id: "identity_check",
			signal_kind: "needs_review",
			signal_date: null,
			summary,
			source_url: null,
			payload: { reason: block },
		},
	];
}

function buildProvenance(
	candidate: CandidateRow | undefined,
	party: WorkedLead | undefined,
	evidence: Awaited<ReturnType<typeof loadProfileEvidence>>,
) {
	const firstSeen = candidate?.created_at ?? party?.created_at;
	return {
		source:
			party?.how_found === "cold_outreach" && party.how_found_detail
				? party.how_found_detail
				: (evidence.reachable?.source_label ?? null),
		first_seen_at: firstSeen ? radarTimestamp(firstSeen) : null,
		signals: [
			...reviewSignal(candidate?.id ?? null, evidence.reachable?.block ?? null),
			...evidence.signals,
		],
		promotion: evidence.promotion
			? {
					...evidence.promotion,
					promoted_at: radarTimestamp(evidence.promotion.promoted_at),
				}
			: null,
	};
}

async function profileWithEnrollment(
	tx: Transaction<DB>,
	profile: LeadProfile,
	canConvert: boolean | undefined,
	party: WorkedLead | undefined,
) {
	const {
		rows: [enrolled_by],
	} = await heldEnrollment(sql`
		e.candidate_id = ${profile.candidate_id} or e.party_id = ${profile.party_id}
		or e.recipient_email = any(${profile.emails.map(({ email }) => email)}::text[])
	`).execute(tx);
	return leadProfileV2Schema.parse({
		...profile,
		schema_version: LEAD_PROFILE_V2_VERSION,
		enrolled_by: enrolled_by ?? null,
		...(canConvert !== undefined && { can_convert: canConvert }),
		...(party?.stage !== undefined && {
			stage: party.stage,
			owner: party.owner,
			base_version:
				party.base_version == null ? null : Number(party.base_version),
		}),
	});
}

export async function leadProfile(
	tx: Transaction<DB>,
	id: string,
	{
		v2 = false,
		conversion = false,
		stageFields = false,
	}: {
		v2?: boolean;
		conversion?: boolean;
		stageFields?: boolean;
	} = {},
) {
	const resolved = await resolveProfileRecords(tx, id, stageFields);
	if (!resolved) return null;
	const { candidate, party } = resolved;
	const partyId = party?.id ?? null;
	const candidateId = candidate?.id ?? null;
	const field = candidateFields(candidate?.source_row);
	const estimated_lease_on =
		party?.estimated_lease_on ?? candidate?.estimated_lease_on ?? null;
	const contact = classifyCandidate(
		{
			source_row: candidate?.source_row ?? {
				city: party?.city,
				segment: party?.segment,
			},
			estimated_lease_on,
		},
		new Date(),
	);
	const facts = {
		...(candidate ?? workedLeadClassification(party)),
		...contact,
	};
	const evidence = await loadProfileEvidence(tx, { candidate, party, facts });
	const { reachable } = evidence;
	const address = field("street_address", "practice_address", "address");
	const profile = leadProfileSchema.parse({
		schema_version: LEAD_PROFILE_VERSION,
		id: partyId ?? id,
		candidate_id: candidateId,
		party_id: partyId,
		name: party?.name ?? candidate?.name,
		practice_name: facts.practice_name ?? party?.practice_name ?? null,
		play_category: facts.play_category,
		vertical: facts.vertical,
		county: facts.county,
		city: party?.city ?? facts.city,
		state: facts.state,
		license: field("license", "license_number"),
		npi: normalizeNpi(party?.npi ?? field("npi")),
		specialty: field("specialty", "taxonomy_label") ?? party?.specialty ?? null,
		estimated_lease_on,
		lease_estimate_source:
			party?.lease_estimate_source ?? candidate?.lease_estimate_source ?? null,
		action_channel: profileChannel(reachable, facts),
		emails: reachable?.emails ?? [],
		phones: reachable?.phones ?? [],
		address: address === facts.email ? null : address,
		do_not_contact:
			candidate?.reason === "do_not_contact" ||
			reachable?.do_not_contact === true ||
			reachable?.block === "do_not_contact",
		provenance: buildProvenance(candidate, party, evidence),
		territory_radar: evidence.territory_radar,
		timeline: evidence.timeline,
	});
	if (!v2) return profile;
	return profileWithEnrollment(
		tx,
		profile,
		conversion ? party?.can_convert === true : undefined,
		party,
	);
}
