import { sql } from "kysely";
import {
	compareRecordInsights,
	decodeRecordInsight,
	type InsightSubject,
	type InsightSubjectKey,
	insightSubjectKey,
	type RecordInsight,
} from "../../shared/record-insight.ts";
import { contactHolds, refusedPhone } from "../contact-holds.ts";
import type { Reader } from "../reader.ts";
import { isUuid } from "../uuid.ts";
import { readMarketingInsights } from "./marketing.ts";
import { readLocalContextInsights } from "./radar.ts";
import { readResearchInsights } from "./research.ts";

const ELIGIBLE_LEAD_STAGES = [
	"new",
	"qualified",
	"outreach_active",
	"engaged",
	"nurture",
	"opportunity",
] as const;

type EligibleLeadRow = {
	party_id: string;
	opener_allowed: boolean;
};

type InsightCandidate = {
	partyId: string;
	insight: RecordInsight;
	corridor?: string | null;
};

function bestInsightsByParty(
	candidates: readonly InsightCandidate[],
	eligible: ReadonlySet<string>,
) {
	const best = new Map<string, Omit<InsightCandidate, "partyId">>();
	for (const candidate of candidates) {
		const partyId = candidate.partyId.toLowerCase();
		if (!eligible.has(partyId)) continue;
		const insight = decodeRecordInsight(candidate.insight);
		if (!insight) continue;
		const current = best.get(partyId);
		if (!current || compareRecordInsights(insight, current.insight) < 0) {
			best.set(partyId, { insight, corridor: candidate.corridor ?? null });
		}
	}
	return best;
}

function leadKeysByPartyId(subjects: readonly InsightSubject[]) {
	const keysByParty = new Map<string, InsightSubjectKey[]>();
	for (const subject of subjects) {
		if (subject.kind !== "lead" || !isUuid(subject.id)) continue;
		const partyId = subject.id.toLowerCase();
		const key = insightSubjectKey(subject);
		const keys = keysByParty.get(partyId);
		if (keys) {
			if (!keys.includes(key)) keys.push(key);
		} else {
			keysByParty.set(partyId, [key]);
		}
	}
	return keysByParty;
}

async function readEligibleLeads(
	tx: Pick<Reader, "getExecutor">,
	viewer: string,
	partyIds: readonly string[],
	asOf: string,
): Promise<EligibleLeadRow[]> {
	const at = sql`${asOf}::timestamptz`;
	const partner = sql`${viewer}::uuid`;
	const parties = sql`${partyIds}::uuid[]`;
	const { rows } = await sql<EligibleLeadRow>`
		with requested as materialized (
			select distinct id
			from unnest(${parties}) as id
		), holds as materialized (${contactHolds}),
		restricted as (
			select q.id from requested q join holds h on h.party_id = q.id
			union all
			select q.id from requested q join party_email e on e.party_id = q.id
			join holds h on h.address = e.address
			union all
			select q.id from requested q join party_phone ph on ph.party_id = q.id
			where ${refusedPhone(sql.ref("ph.number"))}
		), occupied_seats as materialized (
			select party_id, deal_id, role from deal_party
			where party_id = any(${parties}) and role in ('client', 'client_contact', 'lead')
		), deal_seats as (
			select dp.party_id from occupied_seats dp join deal_state ds using (deal_id)
			where ds.cohort = 'open'
				or (ds.cohort = 'closed_won' and dp.role in ('client', 'client_contact'))
		), eligible as materialized (
			select r.party_id, r.owner_user_id
			from party_role r
			left join merged_party old on old.id = r.party_id
			left join client c on c.party_id = r.party_id
			where r.party_id = any(${parties}) and r.role = 'lead'
				and r.stage = any(${ELIGIBLE_LEAD_STAGES}::text[])
				and r.lead_client_id is null
				and old.id is null and c.party_id is null
				and r.party_id not in (select party_id from deal_seats)
				and r.party_id not in (select id from restricted)
				and exists (
					select from app_user u where u.id = ${partner} and u.is_account_partner
				)
		), routes as materialized (
			select e.party_id,
				(check_email.status in ('verified', 'mx_ok') and check_email.checked_at <= ${at}) as verified
			from eligible q
			join party_email e on e.party_id = q.party_id and e.is_primary
			left join candidate_email_check check_email on check_email.email = e.address
			where (q.owner_user_id is null or q.owner_user_id = ${partner})
				and check_email.status is distinct from 'invalid'
				and check_email.status is distinct from 'role_address'
				and not exists (
					select from party_email other
					where other.party_id <> e.party_id and other.address = e.address
				)
		), contacts as materialized (
			select r.party_id, a.id, a.kind, a.happened_at, a.reached,
				a.changed_by_job, a.changed_by_user_id, a.from_party_id
			from routes r join activity_about aa on aa.party_id = r.party_id
			join activity a on a.id = aa.activity_id
			where a.kind in ('email', 'call', 'meeting')
				and a.happened_at >= least(${at} - interval '90 days', now() - interval '30 days')
		), private_mail as (
			select a.id from contacts a cross join app_user u
			where a.kind = 'email' and u.is_account_partner
				and not exists (
					select from email_mailbox box where box.activity_id = a.id and box.user_id = u.id
				)
		), recent_partner_contact as (
			select a.party_id from contacts a
			where a.happened_at > now() - interval '30 days'
				and a.changed_by_job is distinct from 'lead_outreach'
				and (a.changed_by_user_id is not null or a.from_party_id in (select id from app_user))
				and a.id not in (select id from private_mail)
		), reached as (
			select a.party_id from contacts a
			where (a.kind = 'meeting' or (a.kind = 'call' and a.reached))
				and a.happened_at between ${at} - interval '90 days' and ${at}
		)
		select q.party_id,
			(coalesce(r.verified, false) or q.party_id in (select party_id from reached))
				and q.party_id not in (select party_id from recent_partner_contact)
				as opener_allowed
		from eligible q left join routes r using (party_id)
	`.execute(tx);
	return rows;
}

export async function readRecordInsights(
	tx: Pick<Reader, "getExecutor">,
	viewer: string,
	subjects: readonly InsightSubject[],
	asOf: string,
	localContextCorridors?: Map<InsightSubjectKey, string>,
): Promise<Map<InsightSubjectKey, RecordInsight>> {
	const winners = new Map<InsightSubjectKey, RecordInsight>();
	if (subjects.length === 0 || !isUuid(viewer)) return winners;

	const keysByParty = leadKeysByPartyId(subjects);
	const requestedIds = [...keysByParty.keys()];
	if (requestedIds.length === 0) return winners;

	// Commit releases the savepoint without another round trip on the successful path.
	await sql`savepoint record_insights`.execute(tx);
	try {
		const eligible = await readEligibleLeads(tx, viewer, requestedIds, asOf);
		if (eligible.length === 0) return winners;

		const eligibleIds: string[] = [];
		const eligibleSet = new Set<string>();
		const openerAllowedPartyIds = new Set<string>();
		for (const row of eligible) {
			const partyId = row.party_id.toLowerCase();
			eligibleIds.push(partyId);
			eligibleSet.add(partyId);
			if (row.opener_allowed) openerAllowedPartyIds.add(partyId);
		}

		const marketing = await readMarketingInsights(
			tx,
			viewer,
			eligibleIds,
			asOf,
			{ openerAllowedPartyIds },
		);
		const research = await readResearchInsights(tx, viewer, eligibleIds, asOf);
		const local = await readLocalContextInsights(
			tx,
			viewer,
			eligibleIds,
			asOf,
			{
				openerAllowedPartyIds,
			},
		);
		const resolved = bestInsightsByParty(
			[...marketing, ...research, ...local],
			eligibleSet,
		);
		for (const [partyId, { insight, corridor }] of resolved) {
			for (const key of keysByParty.get(partyId) ?? []) {
				winners.set(key, insight);
				if (insight.kind === "local_context" && corridor)
					localContextCorridors?.set(key, corridor);
			}
		}
	} catch {
		await sql`rollback to savepoint record_insights`.execute(tx);
	}
	return winners;
}
