import { sql, type Transaction } from "kysely";
import type { z } from "zod";
import type { reviewActivityInput } from "../../shared/opportunities.ts";
import { Refusal } from "../answer.ts";
import { practiceContactHeld } from "../contact-holds.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";
import { timingSourcesAtTouch } from "./week.ts";

type Review = z.infer<typeof reviewActivityInput>;

export const sharedConversation = sql<boolean>`
	a.kind = 'meeting' or (a.kind = 'call' and a.reached)
	or (a.kind = 'email' and a.from_party_id = link.party_id and not exists (
		select from app_user u where u.is_account_partner
			and not exists (select from email_mailbox box where box.activity_id = a.id and box.user_id = u.id)
	))
`;

const activityRevision = sql<string>`coalesce((select max(id) from change
	where table_name = 'activity' and record = jsonb_build_object('id', a.id)), 0)::text`;

const trialRecipient = sql`coalesce(c.promoted_party_id, e.party_id) = e_target.party_id
	and s.recipient_email = e.recipient_email and not exists (
		select from party_email other where other.address = s.recipient_email
			and other.party_id <> e_target.party_id
	)`;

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
			and not ${practiceContactHeld(sql.ref("p.id"))}
			and not exists (
				select from lead_sequence_enrollment e left join candidate c on c.id = e.candidate_id
				where coalesce(c.promoted_party_id, e.party_id) = p.id
					and e.owner_user_id <> ${viewer}::uuid and e.status in ('draft_batch', 'active', 'paused')
			)
		for update of p, r
	`.execute(tx);
	if (!lead) throw absent();
	if (review.kind === "trial") {
		const {
			rows: [source],
		} = await sql<{ at: string }>`
			select s.sent_at::text as at from lead_outreach_send s join lead_sequence_enrollment e on e.id = s.enrollment_id
			left join candidate c on c.id = e.candidate_id
			cross join (select ${party}::uuid as party_id) e_target
			where s.id = ${review.activity_id}::uuid and ${trialRecipient}
				and s.owner_user_id = ${viewer}::uuid and s.status = 'sent' and s.sent_item_id is not null
				and s.sent_at <= statement_timestamp()
				and (s.sent_at at time zone 'America/Chicago')::date = ${review.evidence_on}::date
			for share of s, e`.execute(tx);
		if (!source) throw absent();
		if (
			review.timing !== "unknown" &&
			!(await timingSourcesAtTouch(tx, viewer, party, source.at)).some(
				({ id, band }) =>
					id === review.timing_source_id && band === review.timing,
			)
		)
			throw new SaveRefusal(
				new Refusal(422, "invalid_field_value", {
					fields: ["timing_source_id"],
				}),
			);
	} else {
		const {
			rows: [source],
		} = await sql`
			select a.id from activity a join activity_about link on link.activity_id = a.id
			where a.id = ${review.activity_id}::uuid and link.party_id = ${party}::uuid
				and a.happened_at <= statement_timestamp()
				and (a.happened_at at time zone 'America/Chicago')::date = ${review.evidence_on}::date
				and (${sharedConversation})
			for share of a`.execute(tx);
		if (!source) throw absent();
		const {
			rows: [actual],
		} = await sql<{ revision: string }>`
			select ${activityRevision} as revision from activity a where a.id = ${review.activity_id}::uuid
		`.execute(tx);
		if (actual?.revision !== review.activity_revision)
			throw new SaveRefusal(new Refusal(409, "version_conflict"));
	}
	const reason = review.kind === "qualification" ? review.reason : null;
	const arm = review.kind === "trial" ? review.arm : null;
	const timing = review.kind === "trial" ? review.timing : null;
	const {
		rows: [created],
	} = await sql<{ reviewed_at: string }>`
		insert into lead_opportunity_review (activity_id, review_kind, party_id, reviewer_id, evidence_on, reason, arm, timing)
		values (${review.activity_id}, ${review.kind}, ${party}, ${viewer}, ${review.evidence_on}, ${reason}, ${arm}, ${timing})
		on conflict (activity_id, review_kind) do nothing returning reviewed_at
	`.execute(tx);
	if (!created) {
		const {
			rows: [same],
		} = await sql<{ reviewed_at: string }>`
			select reviewed_at from lead_opportunity_review
			where activity_id = ${review.activity_id}::uuid and review_kind = ${review.kind} and party_id = ${party}::uuid
				and (reviewer_id, reviewer_is_partner) = (${viewer}::uuid, true) and evidence_on = ${review.evidence_on}::date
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
	const { rows: qualifications } = await sql<{
		id: string;
		on: string;
		label: string;
		detail: string | null;
		href: string;
		activity_revision: string;
	}>`
		with own as (select party_id from party_role where party_id = ${party}::uuid
			and role = 'lead' and owner_user_id = ${viewer}::uuid and stage <> 'archived')
		select a.id, (a.happened_at at time zone 'America/Chicago')::date::text as "on", ${activityRevision} as activity_revision,
			case a.kind when 'call' then 'Filed call' when 'email' then 'Shared reply' else 'Filed meeting' end as label,
			left(coalesce(nullif(btrim(a.summary), ''), nullif(btrim(mail.subject), '')), 120) as detail,
			'/leads/' || own.party_id || '?activity=' || a.id as href
		from own join activity_about link using (party_id) join activity a on a.id = link.activity_id
		left join email mail on mail.activity_id = a.id
		where (${sharedConversation}) and a.happened_at <= statement_timestamp()
			and not exists (select from lead_opportunity_review r where r.qualification_activity_id = a.id)
	`.execute(tx);
	const { rows: trials } = await sql<{
		id: string;
		on: string;
		label: string;
		at: string;
	}>`
		select s.id, (s.sent_at at time zone 'America/Chicago')::date::text as "on", s.subject as label, s.sent_at::text as at
		from lead_outreach_send s join lead_sequence_enrollment e on e.id = s.enrollment_id
		left join candidate c on c.id = e.candidate_id
		join party_role e_target on e_target.party_id = ${party}::uuid
			and e_target.role = 'lead' and e_target.owner_user_id = ${viewer}::uuid and e_target.stage <> 'archived'
		where ${trialRecipient} and s.owner_user_id = ${viewer}::uuid and s.status = 'sent'
			and s.sent_item_id is not null and s.sent_at <= statement_timestamp()
			and not exists (select from lead_opportunity_review r where r.delivered_send_id = s.id)
	`.execute(tx);
	const sources = qualifications.map((row) => ({
		...row,
		kind: "qualification" as const,
	}));
	const delivered = [];
	for (const { at, ...row } of trials)
		delivered.push({
			...row,
			kind: "trial" as const,
			timing_sources: await timingSourcesAtTouch(tx, viewer, party, at),
		});
	return [...sources, ...delivered].sort(
		(a, b) => b.on.localeCompare(a.on) || a.id.localeCompare(b.id),
	);
}
