import { sql } from "kysely";
import {
	closedDevelopment,
	corridorPlaces,
	type LiveNeed,
	type MatchSignal,
	projectLiveMatches,
} from "./matches.ts";

export type MatchInputs = { signals: MatchSignal[]; needs: LiveNeed[] };

// Both partner reads supply radar_scope from the stories they are returning.
export const radarMatchInputs = sql`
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
		select m.id, m.name, array(select city from market_city where market_id = m.id) as cities
		from market m where m.id in (select market_id from radar_scope)
			or lower(m.name) in (select place from towns)
			or m.id in (select market_id from market_city where lower(city) in (select place from towns))
	), active_deal as (
		select d.* from deal d join deal_state s on s.deal_id = d.id
		where s.cohort = 'open' and not s.parked
	), today as (
		select (now() at time zone 'America/Chicago')::date as day
	), targets as (
		select 'space_need' as kind, d.id, d.name, m.id as market_id, m.name as market_name,
			array_prepend(m.name, m.cities) as places, n.space_type as use, p.target_on as due, null::text as segment
		from space_need n join active_deal d on d.id = n.deal_id
		join matched_market m on m.id = coalesce(n.market_id, d.market_id)
		left join deal_plan_date p on p.deal_id = d.id and p.todo = 'move_in'
		where n.space_type is not null
		union all
		select 'renewal', coalesce(renewal.id, original.id), coalesce(renewal.name, original.name),
			m.id, m.name, array_prepend(m.name, m.cities),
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
		union all
		select 'lead', c.id, c.name, m.id, m.name, array[c.city], c.vertical, c.estimated_lease_on, c.play_category
		from candidate c left join matched_market m on lower(c.city) = any(
			array(select lower(city) from unnest(m.cities) city)
		)
		where c.status = 'unreviewed' and c.play_category <> 'unclassified' and c.vertical <> 'other'
			and (m.id is not null or lower(c.city) in (select place from towns))
			and exists (select from candidate_signal s where s.candidate_id = c.id)
	)
	select coalesce(jsonb_agg(targets order by kind, id, market_id, use), '[]') from targets) as needs`;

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
