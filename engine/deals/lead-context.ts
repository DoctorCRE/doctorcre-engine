import { type Expression, sql } from "kysely";
import { z } from "zod";
import type { DealLeadHistory, DealRadarMatch } from "../../shared/deals.ts";
import { isoMillis } from "../answer.ts";
import { sourceInMailbox } from "../home-email-thread.ts";
import { isVisibleLeadNote } from "../leads/note-noise.ts";
import {
	type MatchInputs,
	radarDealClients,
	radarMatchInputsFor,
} from "../territory-radar/match-read.ts";
import {
	closedDevelopment,
	corridorPlaces,
	projectLiveMatches,
} from "../territory-radar/matches.ts";
import { activeRadar } from "../territory-radar/noise.ts";

const HISTORY_LIMIT = 30;
const RADAR_LIMIT = 10;
const httpUrl = z.url({ protocol: /^https?$/ });
const sourceUrl = (raw: string | null) =>
	raw && /^https?:\/\//i.test(raw)
		? (httpUrl.safeParse(raw).data ?? null)
		: null;

const leadHistoryOf = (
	deal: Expression<string>,
	opened: Expression<unknown>,
	userId: string,
) => sql<DealLeadHistory | null>`(
		with clients as (
			select party_id from deal_party where deal_id = ${deal}::uuid and role in ('client', 'client_contact')
		), parties as (
			select party_id from clients
			union
			select lead.party_id from party_role lead join clients on lead.lead_client_id = clients.party_id
			where lead.role = 'lead'
		), history as (
			select distinct activity_id from parties join activity_about using (party_id)
		), earlier as (
			select a.id, a.kind, a.happened_at,
				coalesce(nullif(btrim(e.subject), ''), nullif(btrim(a.summary), ''), initcap(a.kind)) as summary,
				case when length(e.body) > 8000 then left(e.body, 8000) || '…' else e.body end as body
			from history join activity a on a.id = history.activity_id
			left join email e on e.activity_id = a.id
			where a.happened_at < ${opened}
				and case when a.kind = 'email'
					then ${sourceInMailbox(sql.ref("e.activity_id"), userId, { requireMailbox: true })}
					else a.changed_for_user_id is null or a.changed_for_user_id = ${userId}::uuid end
				and (a.kind <> 'note' or ${isVisibleLeadNote(sql.ref("a.summary"))})
		), activity_page as (
			select id, kind, summary, ${isoMillis(sql.ref("happened_at"))} as occurred_at, body
			from earlier a where not exists (select from activity_about filed
				where filed.activity_id = a.id and filed.deal_id = ${deal}::uuid)
			order by happened_at desc, id desc limit ${HISTORY_LIMIT}
		), file_links as (
			select file.document_id, doc.created_at as at
			from parties join party_document file using (party_id)
			join document doc on doc.id = file.document_id
			where doc.created_at < ${opened}
			union all
			select file.document_id, doc.created_at
			from parties join lead_document file on file.lead_id = parties.party_id
			join document doc on doc.id = file.document_id
			where doc.created_at < ${opened}
			union all
			select file.document_id, a.happened_at
			from earlier a join email_document file on file.email_activity_id = a.id
		), file_page as (
			select doc.id, doc.name, max(link.at) as at
			from file_links link join document doc on doc.id = link.document_id
			where doc.deal_id is distinct from ${deal}::uuid
				and not exists (select from document filed where filed.deal_id = ${deal}::uuid and filed.sha256 = doc.sha256)
			group by doc.id, doc.name order by at desc, doc.id desc limit ${HISTORY_LIMIT}
		), research_page as (
			select signal.id, signal.summary, source.name as source_name, signal.source_url, signal.signal_date as date
			from parties join candidate c on c.promoted_party_id = parties.party_id
			join candidate_signal signal on signal.candidate_id = c.id
			join lead_radar_source source on source.id = signal.source_id
			where signal.signal_date is null or signal.signal_date < (${opened} at time zone 'America/Chicago')::date
			union all
			select r.id, replace(initcap(r.kind), '_', ' ') || case when r.found then '' else ' · No findings' end,
				r.source, null, (r.observed_at at time zone 'America/Chicago')::date
			from clients join client_research r using (party_id)
			where r.observed_at < ${opened}
				and (r.changed_for_user_id is null or r.changed_for_user_id = ${userId}::uuid)
			order by date desc nulls last, id desc limit ${HISTORY_LIMIT}
		)
		select jsonb_build_object(
			'activities', (select coalesce(jsonb_agg(a order by occurred_at desc, id desc), '[]') from activity_page a),
			'documents', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name,
				'href', '/api/engine/documents/' || id) order by at desc, id desc), '[]') from file_page),
			'research', (select coalesce(jsonb_agg(r order by date desc nulls last, id desc), '[]') from research_page r)
		)
	)`;

export function linkLeadResearch(
	history: DealLeadHistory | null,
): DealLeadHistory | undefined {
	if (
		!history ||
		!(
			history.activities.length ||
			history.documents.length ||
			history.research.length
		)
	)
		return;
	return {
		...history,
		research: history.research.map((record) => ({
			...record,
			source_url: sourceUrl(record.source_url),
		})),
	};
}

const dealRadarInputsOf = (deal: Expression<string>, userId: string) =>
	sql<MatchInputs | null>`(
		with target as (
			select d.id from deal d join deal_state s on s.deal_id = d.id
			where d.id = ${deal}::uuid and s.cohort = 'open' and not s.parked
				and (d.renews_lease_id is not null
					or exists (select from lease_ending l where l.deal_id = d.id)
					or exists (select from space_need n where n.deal_id = d.id and n.space_type is not null)
					or exists (select from (${radarDealClients(sql.ref("d.id"))}) client
						where client.use is not null and (d.market_id is not null or client.city is not null)))
		), partner_state as (
			select distinct on (i.story_key) i.story_key, s.state
			from territory_radar_partner_state s join territory_radar_item i on i.id = s.item_id
			where s.user_id = ${userId}::uuid
			order by i.story_key, s.updated_at desc, s.item_id
		), radar_scope as (
			select i.* from target cross join territory_radar_item i
			left join partner_state s on s.story_key = i.story_key
			where ${activeRadar} and s.state is distinct from 'dismissed'
		), deal_needs as (
			select need from (select ${radarMatchInputsFor(deal)}) inputs
			cross join lateral jsonb_array_elements(inputs.needs) need
		), corridor_place(corridor, place) as (
			values ${sql.join(corridorPlaces.map(({ corridor, place }) => sql`(${corridor}::text, ${place}::text)`))}
		), nearby_stories as (
			select distinct i.story_key from radar_scope i
			where exists (select from deal_needs n where i.market_id = (n.need->>'market_id')::uuid
				or (i.market_id is null and exists (
					select from corridor_place c, jsonb_array_elements_text(n.need->'places') p(place)
					where i.corridor = c.corridor and c.place = lower(btrim(p.place))
				)))
		)
		select jsonb_build_object(
			'needs', (select coalesce(jsonb_agg(need), '[]') from deal_needs),
			'signals', (select coalesce(jsonb_agg(signal), '[]') from (
				select i.id, i.story_key, i.corridor, i.market_id, i.category, i.stage, i.confidence, i.title,
					i.summary, i.source_name, i.source_url, i.published_at, i.detected_at
				from radar_scope i join nearby_stories using (story_key)
			) signal)
		) from target
	)`;

type ContextRecords = { history: DealLeadHistory; radar: MatchInputs | null };

export const dealContextOf = (
	deal: Expression<string>,
	opened: Expression<unknown>,
	signedIn: boolean,
	viewer: string | undefined,
) =>
	signedIn && viewer
		? sql<ContextRecords | null>`jsonb_build_object(
			'history', ${leadHistoryOf(deal, opened, viewer)},
			'radar', ${dealRadarInputsOf(deal, viewer)}
		)`
		: sql<ContextRecords | null>`null`;

export function dealRadarMatches(input: MatchInputs | null): DealRadarMatch[] {
	if (!input?.needs.length) return [];

	const { needs, signals } = input;
	signals.sort(
		(a, b) =>
			Date.parse(a.detected_at) - Date.parse(b.detected_at) ||
			a.id.localeCompare(b.id),
	);
	const stories = Map.groupBy(signals, (signal) => signal.story_key);
	const matches: DealRadarMatch[] = [];
	for (const group of Array.from(stories.values()).reverse()) {
		const [first] = group;
		if (!first || closedDevelopment(group) || !projectLiveMatches(group, needs))
			continue;
		matches.push({
			id: first.id,
			title: first.title,
			source_name: first.source_name,
			source_url: sourceUrl(first.source_url),
			stage: first.stage,
			date: new Date(first.published_at ?? first.detected_at).toISOString(),
			href: `/territory-radar?${new URLSearchParams({ view: "all", item: first.id, q: first.title })}`,
		});
		if (matches.length === RADAR_LIMIT) break;
	}
	return matches;
}
