import { sql, type Transaction } from "kysely";
import type { LeadCampaignScorecard } from "../../shared/lead-management.ts";
import {
	LEAD_CAMPAIGN_SCORECARD_VERSION,
	type LeadCampaignScorecardCounts,
} from "../../shared/lead-management-wire.ts";
import { readMarketingAttribution } from "../marketing/ads/attribution.ts";
import type { DB } from "../next-database.d.ts";

const counts = sql`
	jsonb_build_object(
		'enrolled', count(*) filter (where event = 'enrolled'),
		'sent', count(*) filter (where event = 'sent'),
		'replied', count(*) filter (where event in ('reply', 'opt_out')),
		'positive', count(*) filter (where event = 'positive'),
		'bounced', count(*) filter (where event = 'bounce'),
		'promoted', count(*) filter (where event = 'promotion'),
		'deals_opened', count(distinct deal_id)
	)
`;
const emptyCounts: LeadCampaignScorecardCounts = {
	enrolled: 0,
	sent: 0,
	replied: 0,
	positive: 0,
	bounced: 0,
	promoted: 0,
	deals_opened: 0,
};

type ScorecardData = Omit<
	LeadCampaignScorecard,
	"schema_version" | "generated_at" | "attribution"
>;

export async function campaignScorecard(
	tx: Transaction<DB>,
): Promise<LeadCampaignScorecard> {
	const {
		rows: [data],
	} = await sql<ScorecardData>`
		with approved as (
			select e.id, e.sequence_id, e.approved_at, e.stopped_at, e.status,
				coalesce(c.play_category, 'unclassified') as play_category,
				coalesce(c.vertical, 'other') as vertical, coalesce(c.county, 'unclassified') as county,
				r.party_id as promoted_party_id, r.lead_client_id,
				case when e.status = 'stopped_reply' then (
					-- A prospect promoted by the reply starts Engaged in the same transaction.
					(c.changed_by_job = 'lead_outreach' and c.changed_at = e.changed_at and r.created_at = e.changed_at)
					or exists (
						select from lead_stage_move m
						join activity a on a.id = m.activity_id
						join email mail on mail.activity_id = a.id
						where m.party_id = coalesce(e.party_id, c.promoted_party_id) and m.to_stage = 'engaged'
							and m.changed_by_job = 'lead_outreach' and m.changed_for_user_id = e.owner_user_id
							and a.happened_at = e.stopped_at and mail.sender = e.recipient_email
					)
				) else false end as positive
			from lead_sequence_enrollment e
			left join candidate c on c.id = e.candidate_id
			left join party_role r on r.party_id = coalesce(e.party_id, c.promoted_party_id)
				and r.role = 'lead' and r.created_at > e.approved_at
			where e.approved_at is not null
		), lifecycle as (
			select a.*, touch.step_order
			from approved a
			left join lateral (
				select s.step_order from lead_outreach_send s
				where s.enrollment_id = a.id and s.sent_at <= a.stopped_at
				order by s.sent_at desc, s.step_order desc limit 1
			) touch on true
		), totals_events as (
			select a.id, l.step_order, v.event, null::uuid as deal_id
			from lifecycle l join approved a using (id)
			cross join lateral (values
				('enrolled', true),
				('reply', l.status = 'stopped_reply'),
				('opt_out', l.status = 'stopped_dnc'),
				('positive', l.positive),
				('promotion', l.promoted_party_id is not null)
			) v(event, present)
			where v.present
			union all
			select a.id, s.step_order, v.event, null::uuid
			from approved a join lead_outreach_send s on s.enrollment_id = a.id
			cross join lateral (values ('sent', s.sent_at is not null), ('bounce', s.status = 'bounced')) v(event, present)
			where v.present
			union all
			select l.id, l.step_order, 'deal', d.id
			from lifecycle l
			join deal_party dp on dp.party_id in (l.promoted_party_id, l.lead_client_id)
			join deal d on d.id = dp.deal_id and d.created_at > l.approved_at
		), totals as (
			select a.sequence_id, a.play_category, a.vertical, a.county, ${counts} as counts
			from totals_events v join approved a using (id)
			group by grouping sets ((a.sequence_id), (a.play_category), (a.vertical), (a.county))
		), touches as (
			select a.sequence_id, step_order, ${counts} as counts
			from (
				select * from totals_events where step_order is not null and event <> 'enrolled'
				union all
				select s.enrollment_id, s.step_order, 'enrolled', null::uuid from lead_outreach_send s
			) v join approved a using (id)
			group by a.sequence_id, step_order
		)
		select
			coalesce((
				select jsonb_agg(jsonb_build_object(
					'sequence_id', q.id, 'slug', q.slug, 'name', q.name,
					'totals', coalesce(t.counts, ${JSON.stringify(emptyCounts)}::jsonb),
					'touches', coalesce(steps.items, '[]'::jsonb)
				) order by q.slug)
				from lead_sequence q left join totals t on t.sequence_id = q.id
				cross join lateral (
					select jsonb_agg(jsonb_build_object('step_order', s.step_order)
						|| coalesce(touch.counts, ${JSON.stringify(emptyCounts)}::jsonb) order by s.step_order) as items
					from (
						select step_order from lead_sequence_step where sequence_id = q.id
						union select step_order from touches where sequence_id = q.id
					) s left join touches touch on touch.sequence_id = q.id and touch.step_order = s.step_order
				) steps
			), '[]') as sequences,
			coalesce(jsonb_agg(jsonb_build_object('play_category', play_category) || counts order by play_category)
				filter (where play_category is not null), '[]') as by_play,
			coalesce(jsonb_agg(jsonb_build_object('vertical', vertical) || counts order by vertical)
				filter (where vertical is not null), '[]') as by_vertical,
			coalesce(jsonb_agg(jsonb_build_object('county', county) || counts order by county)
				filter (where county is not null), '[]') as by_county
		from totals limit 1
	`.execute(tx);
	if (!data) throw new Error("Missing campaign scorecard");
	return {
		schema_version: LEAD_CAMPAIGN_SCORECARD_VERSION,
		generated_at: new Date().toISOString(),
		...data,
	};
}

export async function campaignScorecardWithAttribution(tx: Transaction<DB>) {
	const scorecard = await campaignScorecard(tx);
	return { ...scorecard, attribution: await readMarketingAttribution(tx) };
}
