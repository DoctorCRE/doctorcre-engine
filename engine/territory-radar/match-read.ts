import { type Expression, sql } from "kysely";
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

// Scoped lead read without a preselection cap: every nearby active story loads all of its items so whole-story conflict and withdrawal checks run before date filtering.
export function leadRadarMatchInputs(
	viewer: string,
	partyIds: readonly string[],
) {
	return sql<MatchInputs>`
		with requested as (
			select distinct id
			from unnest(${partyIds}::uuid[]) as id
		),
		corridor_place(corridor, place) as (
			values ${sql.join(corridorPlaces.map(({ corridor, place }) => sql`(${corridor}::text, ${place}::text)`))}
		),
		market_places as (
			select
				m.id,
				m.name,
				array_prepend(m.name, array(select c.city from market_city c where c.market_id = m.id)) as places
			from market m
		),
		city_market as (
			select
				city_key,
				case when count(*) = 1 then min(id::text)::uuid end as market_id
			from (
				select lower(btrim(name)) as city_key, id from market
				union
				select lower(btrim(c.city)) as city_key, c.market_id as id from market_city c
			) places
			group by city_key
		),
		county_market as (
			select
				county_fips,
				case when count(*) = 1 then min(market_id::text)::uuid end as market_id
			from market_county
			group by county_fips
		),
		lead_needs as materialized (
			select
				'lead'::text as kind,
				p.id,
				p.name,
				m.id as market_id,
				m.name as market_name,
				array_remove(array_prepend(nullif(btrim(p.city), ''), m.places), null) as places,
				specialty.use,
				r.estimated_lease_on as due,
				r.segment
			from requested req
			join party p on p.id = req.id
			join party_role r on r.party_id = p.id and r.role = 'lead'
			cross join lateral (select ${partyUseOf(sql.ref("p.id"))} as use) specialty
			left join city_market cm on cm.city_key = lower(btrim(p.city))
			left join county_market km on cm.city_key is null and km.county_fips = p.county_fips
			left join market_places m on m.id = coalesce(cm.market_id, km.market_id)
			where coalesce(r.stage, 'new') <> 'archived'
				and coalesce(r.disposition, '') <> 'dropped'
				and specialty.use is not null
				and (
					m.id is not null
					or exists (
						select from corridor_place cp
						where cp.place = lower(btrim(p.city))
					)
				)
				and not exists (
					select from deal_party dp
					join deal_state ds on ds.deal_id = dp.deal_id
					where dp.party_id = p.id
						and dp.role = 'client'
						and ds.cohort = 'open'
						and not ds.parked
				)
		),
		partner_state as (
			select distinct on (i.story_key) i.story_key, s.state
			from territory_radar_partner_state s
			join territory_radar_item i on i.id = s.item_id
			where s.user_id = ${viewer}::uuid
			order by i.story_key, s.updated_at desc, s.item_id
		),
		radar_scope as (
			select i.*
			from territory_radar_item i
			left join partner_state ps on ps.story_key = i.story_key
			where exists (select from lead_needs)
				and ${activeRadar}
				and ps.state is distinct from 'dismissed'
		),
		nearby_stories as (
			select distinct i.story_key
			from radar_scope i
			where exists (
				select from lead_needs n
				where i.market_id = n.market_id
					or (
						i.market_id is null
						and exists (
							select from corridor_place c, unnest(n.places) as p(place)
							where i.corridor = c.corridor
								and c.place = lower(btrim(p.place))
						)
					)
			)
		)
		select
			(select coalesce(jsonb_agg(signal), '[]'::jsonb) from (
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
					case when i.published_at is not null
						then (to_jsonb(i.published_at at time zone 'UTC')#>>'{}') || 'Z'
					end as published_at,
					(to_jsonb(i.detected_at at time zone 'UTC')#>>'{}') || 'Z' as detected_at
				from radar_scope i
				join nearby_stories using (story_key)
			) signal) as signals,
			(select coalesce(jsonb_agg(n order by n.id), '[]'::jsonb) from lead_needs n) as needs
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
