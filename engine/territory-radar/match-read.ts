import { type Expression, type RawBuilder, sql } from "kysely";
import { asText } from "../reader.ts";
import {
	closedDevelopment,
	corridorPlaces,
	type LiveNeed,
	type MatchSignal,
	projectLiveMatches,
} from "./matches.ts";
import { activeRadar } from "./noise.ts";

export type MatchInputs = { signals: MatchSignal[]; needs: LiveNeed[] };

const partyUseOf = (party: Expression<unknown>) => sql`coalesce(
	(select nullif(v.vertical, 'Other') from client_vertical v where v.party_id = ${party}),
	(select btrim(sp.label) from party_specialty ps join specialty sp on sp.slug = ps.specialty
	where ps.person_id = ${party} and lower(btrim(sp.label)) not in ('', 'other')
	order by ps.specialty limit 1)
)`;

export const radarDealClients = (deal: Expression<unknown>) => sql`
	select p.id, p.city, ${partyUseOf(sql.ref("p.id"))} as use
	from deal_party dp join party p on p.id = dp.party_id
	where dp.deal_id = ${deal} and dp.role = 'client'`;

const leadTargets = sql`
	union all
	select 'lead', c.id, c.name, m.id, m.name,
		array_remove(array_prepend(c.city, m.places), null), c.vertical, c.estimated_lease_on, c.play_category
	from candidate c left join matched_market m on lower(c.city) = any(m.place_keys)
	where c.status = 'unreviewed' and c.play_category <> 'unclassified' and c.vertical <> 'other'
		and (m.id is not null or lower(c.city) in (select place from towns))
		and exists (select from candidate_signal s where s.candidate_id = c.id)
	union all
	select 'lead', p.id, p.name, m.id, m.name,
		array_remove(array_prepend(p.city, m.places), null), specialty.use, r.estimated_lease_on, r.segment
	from party_role r join party p on p.id = r.party_id
	cross join lateral (select ${partyUseOf(sql.ref("p.id"))} as use) specialty
	left join lateral (
		select m.* from matched_market m where lower(p.city) = any(m.place_keys)
		order by (lower(m.name) = lower(p.city)) desc, m.id limit 1
	) m on true
	where r.role = 'lead' and coalesce(r.stage, 'new') <> 'archived'
		and coalesce(r.disposition, '') <> 'dropped' and specialty.use is not null
		and (m.id is not null or lower(p.city) in (select place from towns))
		and not exists (select from deal_party dp join active_deal d on d.id = dp.deal_id
			where dp.party_id = p.id and dp.role = 'client')
`;

// Both partner reads supply radar_scope from the stories they are returning.
export function radarMatchInputsFor(deal?: Expression<string>) {
	const matchDeal = deal ? sql`and d.id = ${deal}::uuid` : sql``;
	return sql`
	(select coalesce(jsonb_agg(signal), '[]') from (
		select id, story_key, corridor, market_id, category, stage, confidence, title, summary,
			source_name, source_url, published_at, detected_at from radar_scope
	) signal) as signals,
	(with corridor_place(corridor, place) as (
		values ${sql.join(corridorPlaces.map(({ corridor, place }) => sql`(${corridor}::text, ${place}::text)`))}
	), towns as (
		select distinct place from corridor_place
		join radar_scope using (corridor) where market_id is null
	), matched_market as (
		select m.id, m.name, places,
			array(select lower(place) from unnest(places) place) as place_keys
		from market m cross join lateral (
			select array_prepend(m.name, array(select city from market_city where market_id = m.id)) as places
		) location
		where m.id in (select market_id from radar_scope)
			or lower(m.name) in (select place from towns)
			or m.id in (select market_id from market_city where lower(city) in (select place from towns))
	), active_deal as (
		select d.* from deal d join deal_state s on s.deal_id = d.id
		where s.cohort = 'open' and not s.parked
	), today as (
		select (now() at time zone 'America/Chicago')::date as day
	), targets as (
		select 'space_need' as kind, d.id, d.name, m.id as market_id, m.name as market_name,
			m.places, n.space_type as use, p.target_on as due, null::text as segment
		from space_need n join active_deal d on d.id = n.deal_id
		join matched_market m on m.id = coalesce(n.market_id, d.market_id)
		left join deal_plan_date p on p.deal_id = d.id and p.todo = 'move_in'
		where n.space_type is not null ${matchDeal}
		union all
		(select distinct on (d.id, client.use) 'space_need', d.id, d.name, m.id, m.name,
			array_remove(array_prepend(fallback.city, m.places), null), client.use, p.target_on, null
		from active_deal d
		cross join lateral (${radarDealClients(sql.ref("d.id"))}) client
		cross join lateral (select case when d.market_id is null then client.city end as city) fallback
		left join lateral (
			select m.* from matched_market m
			where m.id = d.market_id or lower(fallback.city) = any(m.place_keys)
			order by (lower(m.name) = lower(fallback.city)) desc nulls last, m.id
			limit 1
		) m on true
		left join deal_plan_date p on p.deal_id = d.id and p.todo = 'move_in'
		where client.use is not null and (m.id is not null or lower(fallback.city) in (select place from towns))
			${matchDeal}
			and not exists (select from space_need n where n.deal_id = d.id and n.space_type is not null)
		order by d.id, client.use, m.id nulls last, fallback.city nulls last, client.id)
		union all
		select 'renewal', coalesce(renewal.id, original.id), coalesce(renewal.name, original.name),
			m.id, m.name, m.places,
			coalesce(requirement.space_type, p.building_type), l.expiration_on, null
		from lease_ending l cross join today
		join party_role client on client.party_id = l.party_id and client.role = 'client'
		join property p on p.id = l.property_id
		left join deal original on original.id = l.deal_id
		left join lateral (
			select id, name, market_id from active_deal where renews_lease_id = l.lease_id
			order by created_at desc, id desc limit 1
		) renewal on true
		left join space_need requirement on requirement.deal_id = renewal.id and requirement.space_type is not null
		join matched_market m on m.id = coalesce(requirement.market_id, renewal.market_id, original.market_id)
			or (coalesce(requirement.market_id, renewal.market_id, original.market_id) is null
				and exists (select from market_county c where c.market_id = m.id and c.county_fips = p.county_fips))
		where coalesce(renewal.id, original.id) is not null and l.expiration_on >= today.day
			and (l.expiration_on <= today.day + interval '24 months' or exists (
				select from lease_option o where o.lease_version_id = l.id and o.kind = 'renewal'
					and o.notice_on between today.day and today.day + interval '24 months'
			))
			${deal ? sql`and coalesce(renewal.id, original.id) = ${deal}::uuid` : sql``}
		${deal ? sql`` : leadTargets}
	)
	select coalesce(jsonb_agg(targets order by kind, id, market_id, use), '[]') from targets) as needs`;
}

export const radarMatchInputs = radarMatchInputsFor();

// Scoped lead CTEs without a preselection cap: every nearby active story loads all of its items so whole-story conflict and withdrawal checks run before date filtering.
// Expects upstream CTEs `eligible` (party_id, disposition, estimated_lease_on, segment) and `verified_practice` (story_key).
export function leadRadarMatchCtes(partner: RawBuilder<unknown>) {
	return sql`
		corridor_place(corridor, place) as (
			values ${sql.join(corridorPlaces.map(({ corridor, place }) => sql`(${corridor}::text, ${place}::text)`))}
		),
		corridor_place_keys as (
			select distinct place from corridor_place
		),
		party_vertical as (
			select v.party_id, nullif(v.vertical, 'Other') as use
			from client_vertical v
			join eligible el on el.party_id = v.party_id
		),
		party_first_specialty as (
			select distinct on (ps.person_id) ps.person_id as party_id, btrim(sp.label) as use
			from party_specialty ps
			join eligible el on el.party_id = ps.person_id
			join specialty sp on sp.slug = ps.specialty
			where lower(btrim(sp.label)) not in ('', 'other')
			order by ps.person_id, ps.specialty
		),
		party_use as materialized (
			select
				el.party_id,
				coalesce(pv.use, pfs.use) as use,
				el.estimated_lease_on as due,
				el.segment
			from eligible el
			left join party_vertical pv on pv.party_id = el.party_id
			left join party_first_specialty pfs on pfs.party_id = el.party_id
			where coalesce(el.disposition, '') <> 'dropped'
				and coalesce(pv.use, pfs.use) is not null
		),
		lead_base as materialized (
			select
				p.id,
				p.name,
				p.city,
				lower(btrim(p.city)) as city_key,
				p.county_fips,
				pu.use,
				pu.due,
				pu.segment
			from party_use pu
			join party p on p.id = pu.party_id
		),
		city_market as (
			select
				city_key,
				case when count(*) = 1 then min(id::text)::uuid end as market_id
			from (
				select lower(btrim(name)) as city_key, id from market where exists (select from lead_base)
				union
				select lower(btrim(c.city)) as city_key, c.market_id as id from market_city c where exists (select from lead_base)
			) places
			group by city_key
		),
		county_market as (
			select
				county_fips,
				case when count(*) = 1 then min(market_id::text)::uuid end as market_id
			from market_county
			where exists (select from lead_base)
			group by county_fips
		),
		lead_markets as materialized (
			select
				lb.id,
				lb.name,
				lb.city,
				lb.use,
				lb.due,
				lb.segment,
				coalesce(cm.market_id, km.market_id) as resolved_market_id
			from lead_base lb
			left join city_market cm on cm.city_key = lb.city_key
			left join county_market km on cm.city_key is null and km.county_fips = lb.county_fips
			left join corridor_place_keys cpk on cpk.place = lb.city_key
			where coalesce(cm.market_id, km.market_id) is not null
				or cpk.place is not null
		),
		market_places as (
			select
				m.id,
				m.name,
				array_prepend(
					m.name,
					coalesce(array_agg(c.city) filter (where c.city is not null), '{}'::text[])
				) as places
			from market m
			left join market_city c on c.market_id = m.id
			where m.id in (select resolved_market_id from lead_markets where resolved_market_id is not null)
			group by m.id, m.name
		),
		lead_needs as materialized (
			select
				'lead'::text as kind,
				lm.id,
				lm.name,
				m.id as market_id,
				m.name as market_name,
				array_remove(array_prepend(nullif(btrim(lm.city), ''), m.places), null) as places,
				lm.use,
				lm.due,
				lm.segment
			from lead_markets lm
			left join market_places m on m.id = lm.resolved_market_id
		),
		radar_partner_state as materialized (
			select distinct on (i.story_key) i.story_key, s.state
			from territory_radar_partner_state s
			join territory_radar_item i on i.id = s.item_id
			where s.user_id = ${partner}
				and (exists (select from verified_practice) or exists (select from lead_needs))
			order by i.story_key, s.updated_at desc, s.item_id
		),
		radar_scope as materialized (
			select i.*
			from territory_radar_item i
			left join radar_partner_state ps on ps.story_key = i.story_key
			where exists (select from lead_needs)
				and ${activeRadar}
				and ps.state is distinct from 'dismissed'
		),
		needed_markets as (
			select distinct market_id from lead_needs where market_id is not null
		),
		needed_corridors as (
			select distinct cp.corridor
			from lead_needs n
			cross join lateral unnest(n.places) as np(place)
			join corridor_place cp on cp.place = lower(btrim(np.place))
		),
		nearby_stories as (
			select i.story_key
			from radar_scope i
			join needed_markets nm on nm.market_id = i.market_id
			union
			select i.story_key
			from radar_scope i
			join needed_corridors nc on nc.corridor = i.corridor
			where i.market_id is null
		),
		radar_signals as (
			select
				i.id,
				i.story_key,
				i.corridor,
				i.market_id,
				i.category,
				i.stage,
				i.confidence,
				i.title,
				i.summary,
				i.source_name,
				i.source_url,
				${asText(sql.ref("i.published_at"))} as published_at,
				${asText(sql.ref("i.detected_at"))} as detected_at
			from radar_scope i
			join nearby_stories using (story_key)
		)
	`;
}

export function radarStoryReads({ signals, needs }: MatchInputs) {
	const groups = new Map<string, MatchSignal[]>();
	for (const signal of signals) {
		const group = groups.get(signal.story_key) ?? [];
		group.push(signal);
		groups.set(signal.story_key, group);
	}
	return new Map(
		[...groups.values()].flatMap((group) => {
			const withdrawn = closedDevelopment(group);
			const live_matches = withdrawn
				? undefined
				: projectLiveMatches(group, needs);
			return group.map(
				({ id }) =>
					[
						id,
						{
							withdrawn,
							live_matches,
							source_item_ids: group
								.filter((signal) => signal.id !== id)
								.map((signal) => signal.id),
						},
					] as const,
			);
		}),
	);
}
