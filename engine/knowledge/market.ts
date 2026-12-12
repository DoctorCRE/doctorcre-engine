import { Hono } from "hono";
import { type Expression, sql, type Transaction } from "kysely";
import type {
	KnowledgeRevisionKey,
	KnowledgeSource,
} from "../../shared/knowledge.ts";
import { answerNextRead, checkFields, Refusal, refuse } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isStoredText, isUuid } from "../request-shape.ts";

type MarketRequest = {
	market_id: string;
	market_city?: string;
	deal_id?: string;
};

export type SourcedRevision = KnowledgeRevisionKey & {
	kind: string;
	title: string;
	notes: string | null;
	measure: string | null;
	unit: string | null;
	amount: string | null;
	upper_amount: string | null;
	denominator: string | null;
	denominator_unit: string | null;
	ratio: string | null;
	age_band: string | null;
	effective_on: string;
	last_checked_on: string;
	expires_on: string | null;
	sources: KnowledgeSource[];
	observed_on: string | null;
	freshness: { due_on: string; stale: boolean };
};

const checkDueOn = sql`least(r.expires_on, r.last_checked_on +
	case when r.measure in ('asking_rent', 'vacant_area') or i.kind = 'lender_term' then 90 else 365 end)`;

export const sourcedRevisionFields = sql`
	r.item_id, r.version, i.kind, r.title, r.notes, r.measure, r.unit,
	r.amount::text, r.upper_amount::text, r.denominator::text, r.denominator_unit,
	(r.amount / nullif(r.denominator, 0))::text as ratio,
	r.age_band, r.effective_on, r.last_checked_on, r.expires_on,
	source.sources, source.observed_on,
	jsonb_build_object('due_on', ${checkDueOn}, 'stale', ${checkDueOn} <= knowledge_business_day()) as freshness`;

export const accessibleRevisionSources = sql`
	select jsonb_agg(jsonb_build_object('id', s.id, 'observed_on', s.observed_on,
		'locator', s.locator, 'document_id', s.document_id, 'activity_id', s.activity_id,
		'deal_id', s.deal_id) order by s.observed_on desc nulls last, s.id) as sources,
		max(s.observed_on) as observed_on
	from knowledge_source s
	where (s.item_id, s.version) = (r.item_id, r.version)
		and knowledge_source_accessible(s.activity_id, s.document_id)
		and (s.deal_id is null or exists (select from deal d where d.id = s.deal_id))
	having count(*) > 0`;

export const dealKnowledgeTraits = (deal: Expression<string | null>) => sql`
	select d.id as deal_id, d.kind as deal_kind, client.party_id as client_party_id,
		pt.slug as practice_type, role.practice_stage
	from deal d
	left join deal_party client on client.deal_id = d.id and client.role = 'client'
	left join party_role role on role.party_id = client.party_id and role.role = 'client'
	left join client_vertical cv on cv.party_id = client.party_id
	left join practice_type pt on pt.label = cv.vertical
	where d.id = ${deal}`;

export const matchingKnowledgeTraits = (
	practiceCategory = sql<boolean>`false`,
) => sql`
	(s.deal_id is null or s.deal_id = traits.deal_id)
	and (s.deal_kind is null or s.deal_kind = traits.deal_kind)
	and (s.client_party_id is null or s.client_party_id = traits.client_party_id)
	and (s.practice_type is null or ${practiceCategory} or s.practice_type = traits.practice_type)
	and (s.practice_stage is null or s.practice_stage = traits.practice_stage)`;

type Town = { city: string; retired_on: string | null };
type Location = {
	market: { id: string; name: string };
	counties: string[];
	towns: Town[];
	deal_id: string | null;
	town: Town | null;
	town_choices: Town[];
};

const confirmedClosings = sql`
	select h.* from deal_town_history h
	where not exists (select from deal_town_history newer where newer.supersedes_id = h.id)`;

async function locationOf(
	db: Transaction<DB>,
	{ market_id, market_city, deal_id }: MarketRequest,
) {
	const city = market_city ?? null;
	const deal = deal_id ?? null;
	const result = await sql<{ location: Location | null }>`
		with market as (select m.* from market m where m.id = ${market_id}::uuid),
		town as (select t.city, t.retired_on from market_city t join market m on m.id = t.market_id),
		matching as (
			select t.* from town t
			where ${deal}::uuid is not null
				and knowledge_deal_geography_matches(${deal}::uuid, ${market_id}::uuid, t.city)
		), selected as (
			select * from town where city = ${city}::text
			union all
			select * from matching where ${city}::text is null and (select count(*) from matching) = 1
		)
		select (select jsonb_build_object(
			'market', jsonb_build_object('id', market.id, 'name', market.name),
			'counties', array(select county_fips from market_county where market_id = market.id order by county_fips),
			'towns', array(select to_jsonb(t) from town t where market_town_current(market.id, t.city) order by t.city),
			'deal_id', ${deal}::uuid,
			'town', (select to_jsonb(s) from selected s),
			'town_choices', array(select to_jsonb(t) from matching t order by t.city)
		) from market
		where knowledge_partner() is not null
			and (${city}::text is null or exists (select from selected))
			and (${deal}::uuid is null or exists (select from deal d where d.id = ${deal}::uuid)
				and knowledge_deal_geography_matches(${deal}::uuid, market.id, ${city}::text))
		) as location
	`.execute(db);
	return result.rows[0]?.location ?? null;
}

export type Observation = SourcedRevision & {
	market_city: string | null;
	practice_type: string | null;
	historical: boolean;
};

async function observationsOf(db: Transaction<DB>, location: Location) {
	const { market, deal_id, town, towns } = location;
	const cities = town ? [town.city] : deal_id ? [] : towns.map((t) => t.city);
	const { rows } = await sql<{ observation: Observation }>`
		with revisions as (
			select i.id, current.version, false as historical from knowledge_item i
			cross join lateral current_knowledge_revision(i.id) current
			where i.kind = 'market_observation'
			union all
			select r.item_id, r.version, true from knowledge_revision r
			join knowledge_item i on i.id = r.item_id
			where i.kind = 'market_observation' and r.status in ('approved', 'retired')
				and r.effective_on <= knowledge_business_day()
				and not market_town_current(${market.id}::uuid, ${town?.city ?? null}::text)
		)
		select to_jsonb(observation) as observation from (
			select distinct ${sourcedRevisionFields}, s.market_city, s.practice_type, candidate.historical
			from revisions candidate join knowledge_item i on i.id = candidate.id
			join knowledge_revision r on (r.item_id, r.version) = (candidate.id, candidate.version)
			join knowledge_scope s on (s.item_id, s.version) = (r.item_id, r.version)
			cross join lateral (${accessibleRevisionSources}) source
			left join lateral (${dealKnowledgeTraits(sql.val(deal_id))}) traits on true
			left join lateral workflow_plan_for_deal(traits.deal_id) workflow on true
			where s.market_id = ${market.id}::uuid
				and (s.workflow_id is null or s.workflow_id = (workflow #>> '{id}')::uuid)
				and (s.todo_key is null or exists (select from workflow_steps_for_deal(traits.deal_id) step
					where step.todo_key = s.todo_key))
				and ${matchingKnowledgeTraits(sql<boolean>`r.measure = 'practice_count'`)}
				and case when candidate.historical then s.market_city = ${town?.city ?? null}::text
					and source.observed_on is not null
				else s.market_city is null or (s.market_city = any(${cities}::text[])
					and market_town_current(s.market_id, s.market_city)) end
		) observation
		order by observation.market_city nulls first, observation.measure,
			coalesce(observation.practice_type, observation.age_band), observation.observed_on desc nulls last,
			observation.item_id, observation.version desc
	`.execute(db);
	return rows.map(({ observation }) => observation);
}

type Deal = {
	id: string;
	name: string;
	state: "open" | "completed" | "other";
	towns: string[];
	closing_properties: {
		id: string;
		property_id: string;
		city: string;
		closed_on: string;
	}[];
};

type VerifiedAgent = {
	party_id: string;
	name: string;
	market_city: string;
	completed_deals: number;
};

type Participant = {
	deal_id: string;
	party_id: string;
	role: string;
	name: string;
	period_id: string | null;
	started_at: string | null;
	ended_at: string | null;
	historical: boolean;
	verified_towns: string[];
};

async function marketDealsOf(db: Transaction<DB>, location: Location) {
	const { market, town } = location;
	const { rows } = await sql<{
		deals: Deal[];
		participants: Participant[];
		verified_listing_agents: VerifiedAgent[];
	}>`
		with closing as (${confirmedClosings}), market_deal as (
			select d.id, d.name,
				case when state.name_key is not null then 'open'
					when phase.phase is distinct from 'dead' and imported.outcome is distinct from 'lost'
					and (exists (select from closing h where h.deal_id = d.id)
						or phase.phase in ('closed', 'invoiced') or imported.outcome = 'won')
					then 'completed' else 'other' end as state,
				array(select t.city from market_city t where t.market_id = ${market.id}::uuid
					and knowledge_deal_geography_matches(d.id, t.market_id, t.city) order by t.city) as towns,
				array(select jsonb_build_object('id', h.id, 'property_id', h.property_id,
					'city', h.city, 'closed_on', h.closed_on) from closing h
					where h.deal_id = d.id and h.market_id = ${market.id}::uuid
						and state.name_key is null and phase.phase is distinct from 'dead'
						and imported.outcome is distinct from 'lost'
						and (${town?.city ?? null}::text is null or h.city = ${town?.city ?? null}::text)
					order by h.city, h.closed_on desc, h.property_id, h.id) as closing_properties
			from deal d
			join deal_open_name state on state.deal_id = d.id
			left join lateral (select p.phase, p.happened_at from deal_phase_change p
				where p.deal_id = d.id order by p.happened_at desc limit 1) phase on true
			left join imported_deal_board imported on imported.deal_id = d.id
				and imported.phase_at is not distinct from phase.happened_at
			where knowledge_deal_geography_matches(d.id, ${market.id}::uuid, ${town?.city ?? null}::text)
		), participant as (
			select dp.deal_id, dp.party_id, dp.role, p.name, null::uuid as period_id,
				null::timestamptz as started_at, null::timestamptz as ended_at, false as historical
			from market_deal d join deal_party dp on dp.deal_id = d.id join party p on p.id = dp.party_id
			union all
			select dp.deal_id, dp.party_id, dp.role, p.name, dp.id, dp.started_at, dp.ended_at, true
			from market_deal d join imported_deal_party dp on dp.deal_id = d.id join party p on p.id = dp.party_id
		), attributed as (
			select p.*, array(select distinct h.city from closing h
				join deal_town_history_agent agent on agent.history_id = h.id
				where (h.deal_id, agent.party_id) = (p.deal_id, p.party_id)
					and h.market_id = ${market.id}::uuid and p.role = 'listing_agent'
					and (${town?.city ?? null}::text is null or h.city = ${town?.city ?? null}::text)
					and (not p.historical or tstzrange(p.started_at, p.ended_at) @>
						coalesce(h.close_phase_at, h.closed_on::timestamp at time zone 'America/Chicago'))
				order by h.city) as verified_towns
			from participant p
		), agents as (
			select a.party_id, p.name, h.city as market_city, count(distinct d.id) as completed_deals
			from market_deal d join closing h on h.deal_id = d.id
			join deal_town_history_agent a on a.history_id = h.id join party p on p.id = a.party_id
			where d.state = 'completed' and h.market_id = ${market.id}::uuid
				and (${town?.city ?? null}::text is null or h.city = ${town?.city ?? null}::text)
			group by a.party_id, p.name, h.city
		)
		select array(select to_jsonb(d) from market_deal d order by d.name, d.id) as deals,
			array(select to_jsonb(p) from attributed p
				order by p.role, p.name, p.party_id, p.started_at nulls first, p.period_id, p.deal_id) as participants,
			array(select to_jsonb(a) from agents a order by a.market_city, a.name, a.party_id) as verified_listing_agents
	`.execute(db);
	return (
		rows[0] ?? { deals: [], participants: [], verified_listing_agents: [] }
	);
}

type Comparable = {
	id: string;
	deal_id: string | null;
	property: { id: string; name: string | null; address: string };
	kind: "offer" | "lease_version";
	number: number;
	status: string;
	recorded_on: string | null;
	unit: "usd_per_square_foot_per_year";
	rent: string | null;
	nnn: string | null;
	ti_per_sf: string | null;
	free_rent_months: string | null;
	term_months: number | null;
	escalation_pct: string | null;
	expense_structure: string | null;
	documents: { id: string; name: string }[];
	closing_id: string | null;
	market_city: string | null;
};

async function comparableRentsOf(
	db: Transaction<DB>,
	{ market, town }: Location,
) {
	const city = town?.city ?? null;
	const { rows } = await sql<{ comparable: Comparable }>`
		with closing as (${confirmedClosings}), terms as (
			select o.id, o.deal_id, o.property_id, 'offer' as kind, o.round as number,
				o.status, (o.offered_at at time zone 'America/Chicago')::date as recorded_on,
				o.rent_per_sf_yr::text as rent, o.nnn_per_sf_yr::text as nnn,
				o.ti_per_sf::text, o.free_rent_months::text, o.term_months, o.escalation_pct::text,
				null::text as expense_structure,
				array(select jsonb_build_object('id', doc.id, 'name', doc.name)
					from offer_document od join document doc on doc.id = od.document_id
					where od.offer_id = o.id and knowledge_source_accessible(null, doc.id)
					order by doc.name, doc.id) as documents
			from offer o join deal d on d.id = o.deal_id
			union all
			select v.id, l.deal_id, l.property_id, 'lease_version', v.version,
				case when exists (select from lease_version newer where newer.lease_id = v.lease_id
					and newer.version > v.version) then 'superseded' else 'current' end,
				v.executed_on, v.rent_per_sf_yr::text, v.nnn_per_sf_yr::text,
				v.ti_per_sf::text, v.free_rent_months::text, v.term_months, v.escalation_pct::text, v.expense_structure,
				array[jsonb_build_object('id', doc.id, 'name', doc.name)]
			from lease_version v join lease l on l.id = v.lease_id join document doc on doc.id = v.document_id
			where (l.deal_id is null or exists (select from deal d where d.id = l.deal_id))
				and knowledge_source_accessible(null, doc.id)
		), comparable as (
			select t.id, t.deal_id, jsonb_build_object('id', p.id, 'name', p.name, 'address', p.address) as property,
				t.kind, t.number, t.status, t.recorded_on, 'usd_per_square_foot_per_year' as unit,
				t.rent, t.nnn, t.ti_per_sf, t.free_rent_months, t.term_months, t.escalation_pct,
				t.expense_structure, t.documents, sealed.id as closing_id,
				coalesce(sealed.city, confirmation.city) as market_city
			from terms t join property p on p.id = t.property_id
			left join lateral (
				select candidate.id, candidate.market_id, candidate.city from (
					select h.id, h.market_id, h.city, count(*) over () as choices
					from closing h where (h.deal_id, h.property_id) = (t.deal_id, p.id)
					and exists (
						select from unnest(t.documents) as evidence
						join document doc on doc.id = (evidence ->> 'id')::uuid
						where h.evidence_locator = doc.id::text or h.evidence_locator = doc.r2_key
					)
				) candidate where candidate.choices = 1
			) sealed on true
			left join property_market_city confirmation on
				(confirmation.property_id, confirmation.market_id) = (p.id, ${market.id}::uuid)
				and property_town_current(confirmation)
			where case when sealed.id is not null then sealed.market_id = ${market.id}::uuid
				and (${city}::text is null or sealed.city = ${city}::text)
			else exists (select from market_county county where
				(county.market_id, county.county_fips) = (${market.id}::uuid, p.county_fips))
				and (${city}::text is null or confirmation.city = ${city}::text) end
		)
		select to_jsonb(c) as comparable from comparable c order by recorded_on desc nulls last, id, kind
	`.execute(db);
	return rows.map(({ comparable }) => comparable);
}

export async function dealMarketObservations(
	db: Transaction<DB>,
	market_id: string,
	deal_id: string,
) {
	const location = await locationOf(db, { market_id, deal_id });
	return location
		? { location, observations: await observationsOf(db, location) }
		: null;
}

export async function everythingAboutMarket(
	db: Transaction<DB>,
	request: MarketRequest,
) {
	const location = await locationOf(db, request);
	if (!location) return null;
	const observations = await observationsOf(db, location);
	const dealHistory = await marketDealsOf(db, location);
	const rents = await comparableRentsOf(db, location);
	return {
		...location,
		...dealHistory,
		deal_count: dealHistory.deals.length,
		observations,
		rents,
		coverage: [
			null,
			...(location.town
				? [location.town.city]
				: location.deal_id
					? []
					: location.towns.map((t) => t.city)),
		].map((market_city) => ({
			market_city,
			observations: observations.some((row) => row.market_city === market_city)
				? "sourced"
				: "unknown",
		})),
	};
}

export const marketKnowledge = new Hono<DatabaseEnv>().get(
	"/markets/:market/knowledge",
	async (c): Promise<Response> => {
		const params = new URL(c.req.url).searchParams;
		const invalid = checkFields(params, ["market_city", "deal_id"]);
		if (invalid) return refuse(c, invalid);
		const market_id = c.req.param("market");
		const market_city = params.get("market_city");
		const deal_id = params.get("deal_id");
		if (
			!isUuid(market_id) ||
			(market_city !== null && !isStoredText(market_city)) ||
			(deal_id !== null && !isUuid(deal_id))
		)
			return refuse(c, new Refusal(400, "invalid_field_value"));
		return answerNextRead(c, "read-markets", (db) =>
			everythingAboutMarket(db, {
				market_id,
				...(market_city !== null && { market_city }),
				...(deal_id !== null && { deal_id }),
			}),
		);
	},
);
