import { type RawBuilder, sql, type Transaction } from "kysely";
import type { HomeWarmReply } from "../../shared/home.ts";
import { homeContact } from "../home-contact.ts";
import type { DB } from "../next-database.d.ts";
import { candidateIdentity, prospectBlock } from "../prospect-eligibility.ts";
import { radarTimestamp } from "../territory-radar/snapshot.ts";
import { sourcePractice } from "./hub.ts";

export const warmReplyLastSentStep = (
	enrollmentId: RawBuilder<unknown>,
	stoppedAt: RawBuilder<unknown>,
) => sql`
	select s.step_order from lead_outreach_send s
	where s.enrollment_id = ${enrollmentId} and s.sent_at <= ${stoppedAt}
	order by s.sent_at desc, s.step_order desc limit 1
`;

export const warmReplyUnanswered = (
	party: RawBuilder<unknown>,
	stoppedAt: RawBuilder<unknown>,
	userId: string,
) => sql<boolean>`not exists (
	select from activity_about aa join activity a on a.id = aa.activity_id
	where aa.party_id = ${party} and a.happened_at > ${stoppedAt}
		and a.changed_by_job is distinct from 'lead_outreach'
		and (a.from_party_id = ${userId}::uuid or a.changed_by_user_id = ${userId}::uuid)
)`;

export function partnerWarmRepliesSql(
	userId: string,
	limit: number,
	now: string,
) {
	const party = sql.ref("p.id");
	const contact = homeContact(
		party,
		sql`(${now}::timestamptz at time zone 'America/Chicago')::date`,
	);
	const block = prospectBlock({
		party,
		...candidateIdentity(sql.ref("c.source_row")),
		email: sql.ref("e.recipient_email"),
	});
	return sql`coalesce((
		select jsonb_agg(row_to_json(warm))
		from (
			select e.id as enrollment_id, p.id as party_id, p.name,
				case when ${block} is null and coalesce(reach.contact->>'email' = e.recipient_email, true)
					then reach.contact end as contact, ${sourcePractice} as practice_name,
				e.stopped_at as replied_at, q.name as sequence_name, touch.step_order as touch
			from lead_sequence_enrollment e
			left join candidate c on c.id = e.candidate_id
			join party p on p.id = coalesce(c.promoted_party_id, e.party_id)
			join lead_sequence q on q.id = e.sequence_id
			cross join lateral (select ${contact} as contact) reach
			left join lateral (${warmReplyLastSentStep(sql.ref("e.id"), sql.ref("e.stopped_at"))}) touch on true
			where e.owner_user_id = ${userId} and e.status = 'stopped_reply'
				and e.stopped_at between ${now}::timestamptz - interval '30 days' and ${now}::timestamptz
				and ${warmReplyUnanswered(party, sql.ref("e.stopped_at"), userId)}
			order by e.stopped_at desc, e.id desc limit ${limit}
		) warm
	), '[]'::jsonb)`;
}

export const formatWarmReply = ({
	replied_at,
	...row
}: Omit<HomeWarmReply, "open_url">): HomeWarmReply => ({
	...row,
	replied_at: radarTimestamp(replied_at),
	open_url: `/leads/${row.party_id}`,
});

export async function partnerWarmReplies(
	db: Transaction<DB>,
	userId: string,
	limit: number,
	now: string,
): Promise<HomeWarmReply[]> {
	const {
		rows: [row],
	} = await sql<{ warm_replies: Omit<HomeWarmReply, "open_url">[] }>`
		select ${partnerWarmRepliesSql(userId, limit, now)} as warm_replies
	`.execute(db);
	return (row?.warm_replies ?? []).map(formatWarmReply);
}
