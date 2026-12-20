import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	LEAD_CAMPAIGN_ROSTERS_V2_VERSION,
	LEAD_CAMPAIGN_ROSTERS_VERSION,
	type LeadCampaignRosters,
	type LeadCampaignRostersV2,
	type ROSTER_STATUSES,
} from "../../shared/lead-management-wire.ts";
import type { DB } from "../next-database.d.ts";
import { radarTimestamp } from "../territory-radar/snapshot.ts";
import { outreachSendHoldReason, sequences } from "./campaigns.ts";
import { partnerFirstName } from "./hub.ts";

const ROSTER_PAGE = 200;

export const rosterPageQuery = z.strictObject({
	sequence_id: z.uuid().optional(),
	offset: z.coerce.number().pipe(z.int().min(0)).default(0),
	contract: z.literal(LEAD_CAMPAIGN_ROSTERS_V2_VERSION).optional(),
});
type RosterPage = z.infer<typeof rosterPageQuery>;

type RosterStatus = (typeof ROSTER_STATUSES)[number];
type Person = LeadCampaignRosters["sequences"][number]["people"][number];
type PersonRow = Omit<Person, "last_sent" | "next_send"> & {
	sequence_id: string;
	last_step: number | null;
	last_at: string | null;
	next_step: number | null;
	next_at: string | null;
	next_hold_reason: string | null;
};
type CountRow = {
	sequence_id: string;
	status: RosterStatus;
	touch: number | null;
	count: number;
};

// Approved enrollments only: drafts and skipped picks never reached anyone.
const roster = sql`
	select e.id as enrollment_id, e.sequence_id,
		coalesce(e.party_id, c.promoted_party_id, e.candidate_id) as profile_id,
		coalesce(lp.name, c.name) as name, ${partnerFirstName} as partner,
		case e.status when 'stopped_reply' then 'replied'
			when 'active' then 'active' when 'paused' then 'paused' when 'completed' then 'completed'
			else 'stopped' end as status,
		e.stopped_at, e.approved_at,
		last.step_order as last_step, last.sent_at as last_at,
		next.step_order as next_step, next.scheduled_for as next_at, next.hold_reason as next_hold_reason
	from lead_sequence_enrollment e
	join party p on p.id = e.owner_user_id
	left join candidate c on c.id = e.candidate_id
	left join party lp on lp.id = coalesce(e.party_id, c.promoted_party_id)
	left join lateral (
		select step_order, sent_at from lead_outreach_send
		where enrollment_id = e.id and sent_at is not null
		order by sent_at desc, step_order desc limit 1
	) last on true
	left join lateral (
		select step_order, scheduled_for,
			${outreachSendHoldReason(sql.ref("step_order"), undefined, sql.ref("personalized_at"))} as hold_reason
		from lead_outreach_send
		where enrollment_id = e.id and status in ('queued', 'dispatched')
		order by scheduled_for, step_order limit 1
	) next on true
	where e.approved_at is not null
`;

const touch = (step: number | null, at: string | null) =>
	step !== null && at !== null
		? { step_order: step, at: radarTimestamp(at) }
		: null;

/** Every campaign's counts and one page of its people; a sequence_id narrows to that campaign's next page. */
export async function campaignRosters(
	tx: Transaction<DB>,
	{ sequence_id, offset, contract }: RosterPage = { offset: 0 },
): Promise<LeadCampaignRosters | LeadCampaignRostersV2> {
	const one = sequence_id ? sql`and e.sequence_id = ${sequence_id}` : sql``;
	const [all, counts, people] = await Promise.all([
		sequences(tx),
		sql<CountRow>`
			select sequence_id, status, case when status = 'active' then coalesce(last_step, next_step) end as touch,
				count(*)::int as count
			from (${roster} ${one}) r group by 1, 2, 3 limit 1000
		`.execute(tx),
		sql<PersonRow>`
			select * from (
				select r.*, row_number() over (partition by sequence_id order by
					array_position(array['active', 'paused', 'replied', 'completed', 'stopped'], status),
					coalesce(next_at, last_at, approved_at) desc, enrollment_id) as place
				from (${roster} ${one}) r
			) ranked where place > ${offset} and place <= ${offset + ROSTER_PAGE}
			order by sequence_id, place limit 5000
		`.execute(tx),
	]);
	const countsBy = Map.groupBy(counts.rows, ({ sequence_id }) => sequence_id);
	const peopleBy = Map.groupBy(people.rows, ({ sequence_id }) => sequence_id);
	const v2 = contract === LEAD_CAMPAIGN_ROSTERS_V2_VERSION;
	const summary = all
		.filter(({ id, active }) =>
			sequence_id ? id === sequence_id : active || countsBy.has(id),
		)
		.map(({ id, name, steps }) => {
			const tally = countsBy.get(id) ?? [];
			const total = (status: RosterStatus) =>
				tally
					.filter((row) => row.status === status)
					.reduce((sum, row) => sum + row.count, 0);
			return {
				sequence_id: id,
				name,
				enrolled: tally.reduce((sum, row) => sum + row.count, 0),
				counts: {
					active: total("active"),
					replied: total("replied"),
					completed: total("completed"),
					stopped: total("stopped"),
					touches: steps.map(({ step_order }) => ({
						step_order,
						count: tally
							.filter((row) => row.touch === step_order)
							.reduce((sum, row) => sum + row.count, 0),
					})),
				},
				rows: peopleBy.get(id) ?? [],
			};
		});
	if (v2) {
		return {
			schema_version: LEAD_CAMPAIGN_ROSTERS_V2_VERSION,
			sequences: summary.map(({ rows, ...item }) => ({
				...item,
				people: rows.map((row) => {
					const next = touch(row.next_step, row.next_at);
					return {
						enrollment_id: row.enrollment_id,
						profile_id: row.profile_id,
						name: row.name,
						partner: row.partner,
						status: row.status,
						last_sent: touch(row.last_step, row.last_at),
						next_send: next
							? { ...next, hold_reason: row.next_hold_reason }
							: null,
						stopped_at: row.stopped_at && radarTimestamp(row.stopped_at),
					};
				}),
			})),
		};
	}
	return {
		schema_version: LEAD_CAMPAIGN_ROSTERS_VERSION,
		sequences: summary.map(({ rows, ...item }) => ({
			...item,
			people: rows.map((row) => ({
				enrollment_id: row.enrollment_id,
				profile_id: row.profile_id,
				name: row.name,
				partner: row.partner,
				status: row.status,
				last_sent: touch(row.last_step, row.last_at),
				next_send: touch(row.next_step, row.next_at),
				stopped_at: row.stopped_at && radarTimestamp(row.stopped_at),
			})),
		})),
	};
}
