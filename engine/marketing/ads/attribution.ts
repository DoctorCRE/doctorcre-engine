import { sql, type Transaction } from "kysely";
import type { MarketingAttribution } from "../../../shared/marketing-attribution.ts";
import type { DB } from "../../next-database.d.ts";
import { disputed } from "../inquiries/policy.ts";

const conversation = sql`(a.kind = 'meeting' or (a.kind = 'call' and a.reached))`;

export async function readMarketingAttribution(
	db: Transaction<DB>,
	firstDay: string | null = null,
): Promise<MarketingAttribution> {
	const {
		rows: [result],
	} = await sql<MarketingAttribution>`
		with days as (
			select coalesce(${firstDay}::date, '-infinity') as starts_on,
				coalesce((${firstDay}::date + interval '1 month')::date, 'infinity') as ends_on
		), bounds as (
			select *, starts_on::timestamp at time zone 'America/Chicago' as starts_at,
				ends_on::timestamp at time zone 'America/Chicago' as ends_at
			from days
		), pins as (
			select m.party_id, m.post_id, l.ad_id,
				case when l.ad_id is not null then 'meta_ads' else p.platform end as channel,
				case m.how when 'tracked_link' then 'tracked' when 'lead_said' then 'self_reported' else 'recorded' end as origin
			from marketing_attribution m join post p on p.id = m.post_id
			left join tracked_link l on l.code = m.link_code
		), inquiries as (
			select i.id, i.party_id, i.email, i.received_at, l.ad_id,
				case when l.ad_id is not null then 'meta_ads' else p.platform end as channel,
				case when i.party_id is null or ${disputed}
					or (pin.origin is not null and person.how_found is distinct from 'marketing_post') then 'disputed'
					when pin.origin is not null then pin.origin
					when person.how_found = 'referral' then 'referral'
					when person.how_found not in ('not_recorded', 'marketing_post') then 'recorded'
					else 'unknown' end as origin
			from marketing_inquiry i join tracked_link l on l.code = i.link_code
			join post p on p.id = i.post_id
			left join party person on person.id = i.party_id
			left join pins pin on pin.party_id = i.party_id
			cross join bounds b
			where i.received_at >= b.starts_at and i.received_at < b.ends_at
		), inquiry_events as (
			select i.origin, i.channel, i.ad_id, 1 as unique_inquiries,
				(responses.actual or evidence.responded)::int as actual_responses,
				evidence.qualified::int as qualified_conversations, evidence.engaged::int as engagements,
				0 as executed_representation, 0 as wins, 0 as collected_revenue_cents,
				(i.origin <> 'disputed' and not prior.found)::int as first_touches,
				(i.origin <> 'disputed' and prior.found)::int as subsequent_touches
			from inquiries i
			cross join lateral (
				select exists (select from marketing_inquiry earlier where earlier.party_id = i.party_id
					and (earlier.received_at, earlier.id) < (i.received_at, i.id)) as found
			) prior
			cross join lateral (
				select exists (select from marketing_inquiry_response r where r.inquiry_id = i.id
					and r.action in ('reached', 'replied', 'opt_out')) as actual
			) responses
			cross join lateral (
				-- A filed activity can answer only the latest inquiry for that party at the time.
				select coalesce(bool_or(${conversation} or
					a.kind = 'email' and (a.from_party_id = i.party_id or e.sender = i.email)), false) as responded,
					coalesce(bool_or(${conversation} and m.id is not null), false) as qualified,
					coalesce(bool_or(a.kind = 'meeting' or a.kind = 'call' and a.reached and m.to_stage in ('engaged', 'opportunity')), false) as engaged
				from activity_about link join activity a on a.id = link.activity_id
				left join email e on a.kind = 'email' and e.activity_id = a.id
				left join lead_stage_move m on m.activity_id = a.id and m.party_id = i.party_id
					and m.strength = 'strong' and m.to_stage in ('qualified', 'engaged', 'opportunity')
				where i.origin <> 'disputed' and link.party_id = i.party_id
					and a.happened_at >= i.received_at and a.happened_at <= now()
					and not exists (select from marketing_inquiry later where later.party_id = i.party_id
						and (later.received_at, later.id) > (i.received_at, i.id) and later.received_at <= a.happened_at)
			) evidence
		), deal_sources as (
			select distinct d.id as deal_id, pin.post_id, pin.channel, pin.ad_id,
				case when (pin.origin is not null and p.how_found is distinct from 'marketing_post') or exists (
					select from marketing_inquiry i where i.party_id = p.id and i.outcome = 'new_lead'
						and i.received_at <= d.created_at and ${disputed}
				) then 'disputed' when p.how_found = 'referral' then 'referral' else coalesce(pin.origin, 'unknown') end as origin
			from deal d join deal_party dp on dp.deal_id = d.id and dp.role in ('client', 'client_contact', 'lead')
			join party p on p.id = dp.party_id and p.created_at <= d.created_at
			left join pins pin on pin.party_id = p.id
			where pin.origin is not null or p.how_found in ('marketing_post', 'referral') or exists (
				select from marketing_inquiry i where i.party_id = p.id and i.received_at <= d.created_at
			)
			union
			select i.deal_id, null, null, null, 'referral'
			from introduction i
			where i.deal_id is not null and i.confirmed and i.made_by = 'vendor'
		), deal_origins as (
			select deal_id,
				case when count(*) filter (where origin <> 'unknown') > 1 then 'disputed'
					else coalesce(max(origin) filter (where origin <> 'unknown'), 'unknown') end as origin,
				case when count(*) filter (where origin <> 'unknown') = 1 and not bool_or(origin = 'disputed') then max(channel) end as channel,
				case when count(*) filter (where origin <> 'unknown') = 1 and not bool_or(origin = 'disputed') then min(ad_id::text)::uuid end as ad_id
			from deal_sources group by deal_id
		), representation as (
			select f.deal_id, min(f.created_at) as signed_at
			from document f where f.kind = 'signed_representation_agreement' group by f.deal_id
		), payments as (
			select p.deal_id, sum(p.amount * 100) as cents
			from commission_payment p cross join bounds b
			where p.received_on >= b.starts_on and p.received_on < b.ends_on
			group by p.deal_id
		), deal_events as (
			select d.origin, d.channel, d.ad_id, 0 as unique_inquiries, 0 as actual_responses,
				0 as qualified_conversations, 0 as engagements,
				(case when r.signed_at >= b.starts_at and r.signed_at < b.ends_at then 1 else 0 end) as executed_representation,
				(case when s.outcome = 'won' and s.closed_on >= b.starts_on and s.closed_on < b.ends_on then 1 else 0 end) as wins,
				coalesce(p.cents, 0) as collected_revenue_cents, 0 as first_touches, 0 as subsequent_touches
			from deal_origins d join deal_state s using (deal_id)
			left join representation r using (deal_id)
			left join payments p using (deal_id)
			cross join bounds b
		), events as (
			select * from inquiry_events
			union all
			select * from deal_events where executed_representation > 0 or wins > 0 or collected_revenue_cents > 0
		), grouped as (
			select origin, channel, ad_id, grouping(origin) = 1 as is_total,
				coalesce(sum(unique_inquiries), 0) as unique_inquiries,
				coalesce(sum(actual_responses), 0) as actual_responses,
				coalesce(sum(qualified_conversations), 0) as qualified_conversations,
				coalesce(sum(engagements), 0) as engagements,
				coalesce(sum(executed_representation), 0) as executed_representation,
				coalesce(sum(wins), 0) as wins,
				coalesce(sum(collected_revenue_cents), 0) as collected_revenue_cents,
				coalesce(sum(first_touches), 0) as first_touches,
				coalesce(sum(subsequent_touches), 0) as subsequent_touches
			from events group by grouping sets ((origin, channel, ad_id), ())
		)
		select (select to_jsonb(g) - array['origin', 'channel', 'ad_id', 'is_total'] from grouped g where g.is_total) as totals,
			coalesce(jsonb_agg(to_jsonb(g) - 'is_total' || jsonb_build_object(
				'ad_name', a.name, 'campaign_id', c.external_id
			) order by case when g.origin = 'disputed' then 2 when g.origin = 'unknown' then 1 else 0 end,
				g.ad_id is null, g.channel, a.name, g.ad_id, g.origin), '[]') as sources
		from grouped g left join ad a on a.id = g.ad_id
		left join ad_handoff c on c.ad_id = g.ad_id and c.step = 'campaign'
		where not g.is_total
	`.execute(db);
	if (!result) throw new Error("Missing marketing attribution");
	return result;
}
