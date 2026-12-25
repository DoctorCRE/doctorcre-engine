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
import { reachablePracticeEmail } from "../opportunities/week.ts";
import { isProspect, recentPartnerContact } from "../prospect-eligibility.ts";
import type { Reader } from "../reader.ts";
import { isUuid } from "../uuid.ts";
import { readMarketingInsights } from "./marketing.ts";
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
};

function bestInsightsByParty(
	candidates: readonly InsightCandidate[],
	eligible: ReadonlySet<string>,
) {
	const best = new Map<string, RecordInsight>();
	for (const candidate of candidates) {
		const partyId = candidate.partyId.toLowerCase();
		if (!eligible.has(partyId)) continue;
		const insight = decodeRecordInsight(candidate.insight);
		if (!insight) continue;
		const current = best.get(partyId);
		if (!current || compareRecordInsights(insight, current) < 0) {
			best.set(partyId, insight);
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
	const { rows } = await sql<EligibleLeadRow>`
		with holds as materialized (${contactHolds}),
		requested as (
			select distinct id
			from unnest(${partyIds}::uuid[]) as id
		)
		select
			r.party_id,
			(
				(r.owner_user_id is null or r.owner_user_id = ${viewer}::uuid)
				and ${reachablePracticeEmail(sql.ref("r.party_id"), asOf)}
				and not ${recentPartnerContact(sql.ref("r.party_id"), "shared")}
			) as opener_allowed
		from requested req
		join party p on p.id = req.id
		join party_role r on r.party_id = p.id and r.role = 'lead'
		where exists (
				select from app_user u
				where u.id = ${viewer}::uuid and u.is_account_partner
			)
			and r.stage = any(${ELIGIBLE_LEAD_STAGES}::text[])
			and ${isProspect(sql.ref("r.party_id"))}
			and not exists (select from merged_party old where old.id = r.party_id)
			and not exists (
				select from deal_party dp
				join deal_state ds using (deal_id)
				where dp.party_id = r.party_id
					and dp.role in ('client', 'client_contact', 'lead')
					and ds.cohort = 'open'
			)
			and not (
				r.party_id in (select party_id from holds where party_id is not null)
				or exists (
					select from party_email e
					join holds h on h.address = e.address
					where e.party_id = r.party_id
				)
				or exists (
					select from party_phone ph
					where ph.party_id = r.party_id
						and ${refusedPhone(sql.ref("ph.number"))}
				)
			)
	`.execute(tx);
	return rows;
}

export async function readRecordInsights(
	tx: Pick<Reader, "getExecutor">,
	viewer: string,
	subjects: readonly InsightSubject[],
	asOf: string,
): Promise<Map<InsightSubjectKey, RecordInsight>> {
	const winners = new Map<InsightSubjectKey, RecordInsight>();
	if (subjects.length === 0 || !isUuid(viewer)) return winners;

	const keysByParty = leadKeysByPartyId(subjects);
	const requestedIds = [...keysByParty.keys()];
	if (requestedIds.length === 0) return winners;

	let resolved: Map<string, RecordInsight> | null;
	// A read-only transaction releases the savepoint on commit, keeping Leads detail within its 12-call budget.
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
		resolved = bestInsightsByParty([...marketing, ...research], eligibleSet);
	} catch {
		await sql`rollback to savepoint record_insights`.execute(tx);
		resolved = null;
	}
	if (!resolved) return winners;
	for (const [partyId, insight] of resolved) {
		const keys = keysByParty.get(partyId);
		if (!keys) continue;
		for (const key of keys) winners.set(key, insight);
	}
	return winners;
}
