import { sql, type Transaction } from "kysely";
import type { z } from "zod";
import type { reviewActivityInput } from "../../shared/opportunities.ts";
import { Refusal } from "../answer.ts";
import { heldParties } from "../contact-holds.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";

type Review = z.infer<typeof reviewActivityInput>;

export const sharedConversation = sql<boolean>`
	(a.kind in ('call', 'meeting') and a.reached)
	or (a.kind = 'email' and a.from_party_id = link.party_id and not exists (
		select from app_user u where u.is_account_partner
			and not exists (select from email_mailbox box where box.activity_id = a.id and box.user_id = u.id)
	))
`;

export async function recordOpportunityReview(
	tx: Transaction<DB>,
	viewer: string,
	party: string,
	review: Review,
) {
	const absent = () => new SaveRefusal(new Refusal(404, "not_found"));
	const {
		rows: [lead],
	} = await sql<{ id: string }>`
		select p.id from party p join party_role r on r.party_id = p.id and r.role = 'lead'
		where p.id = ${party}::uuid and not exists (select from merged_party old where old.id = p.id)
			and r.stage <> 'archived' and r.owner_user_id = ${viewer}::uuid
			and not exists (select from (${heldParties}) h where h.party_id = p.id)
			and not exists (
				select from lead_sequence_enrollment e left join candidate c on c.id = e.candidate_id
				where coalesce(c.promoted_party_id, e.party_id) = p.id
					and e.owner_user_id <> ${viewer}::uuid and e.status in ('draft_batch', 'active', 'paused')
			)
		for update of p, r
	`.execute(tx);
	if (!lead) throw absent();
	const source =
		review.kind === "trial"
			? sql`select s.id from lead_outreach_send s join lead_sequence_enrollment e on e.id = s.enrollment_id
			left join candidate c on c.id = e.candidate_id
			where s.id = ${review.activity_id}::uuid and coalesce(c.promoted_party_id, e.party_id) = ${party}::uuid
				and s.owner_user_id = ${viewer}::uuid and s.status = 'sent' and s.sent_item_id is not null
				and s.sent_at <= statement_timestamp()
				and (s.sent_at at time zone 'America/Chicago')::date = ${review.evidence_on}::date
			for share of s`
			: sql`select a.id from activity a join activity_about link on link.activity_id = a.id
			where a.id = ${review.activity_id}::uuid and link.party_id = ${party}::uuid
				and a.happened_at <= statement_timestamp()
				and (a.happened_at at time zone 'America/Chicago')::date = ${review.evidence_on}::date
				and (${sharedConversation})
			for share of a`;
	if (!(await source.execute(tx)).rows.length) throw absent();
	const reason = review.kind === "qualification" ? review.reason : null;
	const arm = review.kind === "trial" ? review.arm : null;
	const timing = review.kind === "trial" ? review.timing : null;
	const {
		rows: [created],
	} = await sql<{ activity_id: string }>`
		insert into lead_opportunity_review (activity_id, review_kind, party_id, reviewer_id, evidence_on, reason, arm, timing)
		values (${review.activity_id}, ${review.kind}, ${party}, ${viewer}, ${review.evidence_on}, ${reason}, ${arm}, ${timing})
		on conflict (activity_id, review_kind) do nothing returning activity_id
	`.execute(tx);
	if (!created) {
		const {
			rows: [same],
		} = await sql<{ activity_id: string }>`
			select activity_id from lead_opportunity_review
			where activity_id = ${review.activity_id}::uuid and review_kind = ${review.kind} and party_id = ${party}::uuid
				and reviewer_id = ${viewer}::uuid and evidence_on = ${review.evidence_on}::date
				and reason is not distinct from ${reason} and arm is not distinct from ${arm}
				and timing is not distinct from ${timing}
		`.execute(tx);
		if (!same) throw new SaveRefusal(new Refusal(409, "version_conflict"));
	}
	return { activity_id: review.activity_id, kind: review.kind };
}

export async function readOpportunityReviewSources(
	tx: Transaction<DB>,
	viewer: string,
	party: string,
) {
	const { rows } = await sql<{
		id: string;
		kind: "qualification" | "trial";
		on: string;
		label: string;
	}>`
		with own as (select party_id from party_role where party_id = ${party}::uuid
			and role = 'lead' and owner_user_id = ${viewer}::uuid and stage <> 'archived')
		select a.id, 'qualification' as kind, (a.happened_at at time zone 'America/Chicago')::date::text as "on",
			case a.kind when 'call' then 'Filed call' when 'email' then 'Shared reply' else 'Filed meeting' end as label
		from own join activity_about link using (party_id) join activity a on a.id = link.activity_id
		where (${sharedConversation}) and a.happened_at <= statement_timestamp()
			and not exists (select from lead_opportunity_review r where r.qualification_activity_id = a.id)
		union all
		select s.id, 'trial', (s.sent_at at time zone 'America/Chicago')::date::text, s.subject
		from lead_outreach_send s join lead_sequence_enrollment e on e.id = s.enrollment_id
		left join candidate c on c.id = e.candidate_id
		join own on own.party_id = coalesce(c.promoted_party_id, e.party_id)
		where s.owner_user_id = ${viewer}::uuid and s.status = 'sent' and s.sent_at <= statement_timestamp()
			and not exists (select from lead_opportunity_review r where r.delivered_send_id = s.id)
		order by "on" desc, id
	`.execute(tx);
	return rows;
}
