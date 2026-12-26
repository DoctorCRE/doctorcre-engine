import { type Expression, type RawBuilder, sql } from "kysely";
import {
	compareRecordInsights,
	decodeRecordInsight,
	isSafeSourceLabel,
	type RadarEvidence,
	type RecordInsight,
	recordInsightPriority,
} from "../../shared/record-insight.ts";
import { contactHolds, refusedPhone } from "../contact-holds.ts";
import { centralDay, shiftDay } from "../opportunities/timing.ts";
import { asText, type Reader } from "../reader.ts";
import type { MatchInputs } from "../territory-radar/match-read.ts";
import {
	closedDevelopment,
	corridorPlaces,
	type LiveMatchSignalDetail,
	type LiveMatchTargetDetail,
	projectLiveMatchDetails,
} from "../territory-radar/matches.ts";
import { activeRadar } from "../territory-radar/noise.ts";
import { isUuid } from "../uuid.ts";
import {
	buildMarketingInsights,
	type InquiryRow,
	marketingInsightCtes,
	type PostOriginRow,
} from "./marketing.ts";
import { cleanRadarLine, publicHttpsUrl, radarEventDate } from "./radar.ts";
import {
	buildResearchInsights,
	type ResearchBundleRow,
	researchBaseCtes,
	researchPracticeCtes,
} from "./research.ts";

export type DealInsightScope = {
	eligible: true;
	has_personal_candidates: boolean;
};

type DealPartyRow = {
	party_id: string;
	deal_id: string;
};

type DealInsightBundleRow = ResearchBundleRow & {
	eligible_deals: string[];
	party_deals: DealPartyRow[];
	inquiries: InquiryRow[];
	origins: PostOriginRow[];
	radar_signals: MatchInputs["signals"];
	radar_needs: MatchInputs["needs"];
};

type DealInsightCandidate = {
	dealId: string;
	insight: RecordInsight;
};

type CredibleLocalStage = Exclude<RadarEvidence["radar_stage"], "land_sold">;

const LOCAL_STAGE_PHRASES: Record<CredibleLocalStage, string> = {
	announced: "project announced",
	pre_application: "early look",
	filed: "permit filed",
	hearing_scheduled: "hearing scheduled",
	approved: "project approved",
	permitted: "permit issued",
	under_construction: "project under construction",
};

const isCredibleLocalStage = (stage: string): stage is CredibleLocalStage =>
	Object.hasOwn(LOCAL_STAGE_PHRASES, stage);

function localContextHeadline(use: string, stage: CredibleLocalStage): string {
	const cleanUse = cleanRadarLine(use);
	const useLabel = cleanUse
		? `${cleanUse.charAt(0).toUpperCase()}${cleanUse.slice(1).toLowerCase()}`
		: "Local";
	return `Local context · ${useLabel} ${LOCAL_STAGE_PHRASES[stage]}`;
}

function localContextLinkReason(
	placeKind: "market" | "corridor",
	use: string,
	hasTiming: boolean,
): string {
	const scope = placeKind === "market" ? "Market" : "Corridor";
	const useLabel = cleanRadarLine(use).toLowerCase();
	if (!useLabel) {
		return hasTiming
			? `${scope} and timing match`
			: `${scope} local context match`;
	}
	return hasTiming
		? `${scope}, ${useLabel} use, and timing match`
		: `${scope} and ${useLabel} use match`;
}

function buildDealLocalCandidate(
	detail: LiveMatchTargetDetail,
	entry: LiveMatchSignalDetail,
	asOf: string,
	windowStart: string,
	today: string,
): DealInsightCandidate | null {
	const { signal, source, placeKind, timing } = entry;
	if (!detail.need.use || !isCredibleLocalStage(source.stage)) return null;

	const sourceUrl = publicHttpsUrl(signal.source_url);
	const dated = radarEventDate(signal, asOf, windowStart, today);
	const sourceLabel = cleanRadarLine(signal.source_name);
	if (!sourceUrl || !dated || !isSafeSourceLabel(sourceLabel)) return null;

	const title = cleanRadarLine(signal.title);
	const decoded = decodeRecordInsight({
		kind: "local_context",
		source_id: signal.id,
		priority: recordInsightPriority.local_context,
		headline: localContextHeadline(detail.need.use, source.stage),
		event_date: dated.eventDate,
		date_basis: dated.dateBasis,
		link_reason: localContextLinkReason(
			placeKind,
			detail.need.use,
			timing !== null,
		),
		evidence: {
			radar_item_id: signal.id,
			...(title ? { radar_item_title: title } : {}),
			radar_stage: source.stage,
			source_label: sourceLabel,
			source_url: sourceUrl,
		},
	});
	if (decoded?.kind !== "local_context") return null;
	return { dealId: detail.target.id, insight: decoded };
}

function bestLocalCandidateForTarget(
	detail: LiveMatchTargetDetail,
	asOf: string,
	windowStart: string,
	today: string,
): DealInsightCandidate | null {
	if (
		(detail.target.kind !== "space_need" && detail.target.kind !== "renewal") ||
		!detail.need.use
	)
		return null;
	let best: DealInsightCandidate | null = null;
	for (const entry of detail.qualifyingSignals) {
		const candidate = buildDealLocalCandidate(
			detail,
			entry,
			asOf,
			windowStart,
			today,
		);
		if (
			candidate &&
			(!best || compareRecordInsights(candidate.insight, best.insight) < 0)
		) {
			best = candidate;
		}
	}
	return best;
}

function buildDealLocalContextInsights(
	inputs: MatchInputs | null | undefined,
	asOf: string,
	windowStart: string,
	today: string,
): DealInsightCandidate[] {
	if (!inputs?.needs.length || !inputs.signals.length) return [];

	const stories = Map.groupBy(inputs.signals, (signal) => signal.story_key);
	const byDealStory = new Map<string, DealInsightCandidate>();
	for (const [storyKey, group] of stories) {
		if (closedDevelopment(group)) continue;
		const details = projectLiveMatchDetails(group, inputs.needs);
		if (!details || details.conflicts.length > 0) continue;

		for (const detail of details.targets) {
			const candidate = bestLocalCandidateForTarget(
				detail,
				asOf,
				windowStart,
				today,
			);
			if (!candidate) continue;
			const collapseKey = `${candidate.dealId.toLowerCase()}:${storyKey}`;
			const existing = byDealStory.get(collapseKey);
			if (
				!existing ||
				compareRecordInsights(candidate.insight, existing.insight) < 0
			) {
				byDealStory.set(collapseKey, candidate);
			}
		}
	}
	return [...byDealStory.values()];
}

const soleOpenDealPartiesCtes = sql`
	deal_source_links as materialized (
		select distinct links.deal_id, links.party_id
		from (
			select ed.id as deal_id, dp.party_id
			from eligible_deals ed
			join deal_party dp on dp.deal_id = ed.id
			where dp.role in ('client', 'client_contact', 'lead')
			union all
			select ed.id as deal_id, pr.party_id
			from eligible_deals ed
			join deal_party dp on dp.deal_id = ed.id and dp.role = 'client'
			join party_role pr on pr.lead_client_id = dp.party_id and pr.role = 'lead'
		) links
		left join merged_party old on old.id = links.party_id
		where old.id is null
	),
	candidate_parties as materialized (
		select distinct party_id from deal_source_links
	),
	-- Count distinct open deals across the entire book, including parked deals, before any screen filter.
	party_open_deals as (
		select dp.party_id, dp.deal_id
		from candidate_parties cp
		join deal_party dp on dp.party_id = cp.party_id
		join deal_state ds on ds.deal_id = dp.deal_id
		where dp.role in ('client', 'client_contact', 'lead')
			and ds.cohort = 'open'
		union
		select pr.party_id, dp.deal_id
		from candidate_parties cp
		join party_role pr on pr.party_id = cp.party_id and pr.role = 'lead' and pr.lead_client_id is not null
		join deal_party dp on dp.party_id = pr.lead_client_id and dp.role = 'client'
		join deal_state ds on ds.deal_id = dp.deal_id
		where ds.cohort = 'open'
	),
	sole_open_parties as materialized (
		select party_id, min(deal_id::text)::uuid as deal_id
		from party_open_deals
		group by party_id
		having count(*) = 1
	)
`;

export const dealInsightScopeOf = (
	deal: Expression<string>,
	viewer: string,
) => sql<DealInsightScope | null>`(
	with eligible_deals as materialized (
		select d.id
		from deal d
		join deal_state ds on ds.deal_id = d.id
		where d.id = ${deal}::uuid
			and ds.cohort = 'open'
			and not ds.parked
			and exists (
				select from app_user u where u.id = ${viewer}::uuid and u.is_account_partner
			)
	),
	${soleOpenDealPartiesCtes},
	eligible_sole_parties as materialized (
		select sp.party_id
		from sole_open_parties sp
		join deal_source_links dsl on dsl.party_id = sp.party_id and dsl.deal_id = sp.deal_id
	)
	select jsonb_build_object(
		'eligible', true,
		'has_personal_candidates', (
			exists (select from marketing_inquiry i join eligible_sole_parties sp on sp.party_id = i.party_id)
			or exists (select from marketing_attribution a join eligible_sole_parties sp on sp.party_id = a.party_id)
			or exists (
				select from lead_sequence_enrollment e join eligible_sole_parties sp on sp.party_id = e.party_id
				where e.status = 'stopped_reply'
			)
			or exists (
				select from candidate c join eligible_sole_parties sp on sp.party_id = c.promoted_party_id
				where c.status = 'promoted'
			)
		)
	)
	from eligible_deals
)`;

function dealRadarMatchCtes(partner: RawBuilder<unknown>, today: string) {
	return sql`
		corridor_place(corridor, place) as (
			values ${sql.join(corridorPlaces.map(({ corridor, place }) => sql`(${corridor}::text, ${place}::text)`))}
		),
		corridor_place_keys as (
			select distinct place from corridor_place
		),
		deals_with_space_need as materialized (
			select distinct n.deal_id
			from space_need n
			join eligible_deals ed on ed.id = n.deal_id
			where n.space_type is not null
		),
		deal_client_links as materialized (
			select ed.id as deal_id, ed.name as deal_name, ed.market_id, p.id as client_id, p.city
			from eligible_deals ed
			join deal_party dp on dp.deal_id = ed.id and dp.role = 'client'
			join party p on p.id = dp.party_id
			where ed.id not in (select deal_id from deals_with_space_need)
		),
		deal_client_vertical as (
			select v.party_id, nullif(v.vertical, 'Other') as use
			from client_vertical v
			where v.party_id in (select client_id from deal_client_links)
		),
		deal_client_specialty as (
			select distinct on (ps.person_id) ps.person_id as party_id, btrim(sp.label) as use
			from party_specialty ps
			join specialty sp on sp.slug = ps.specialty
			where ps.person_id in (select client_id from deal_client_links)
				and lower(btrim(sp.label)) not in ('', 'other')
			order by ps.person_id, ps.specialty
		),
		deal_client_base as materialized (
			select
				dc.deal_id,
				dc.deal_name,
				dc.market_id,
				dc.client_id,
				case when dc.market_id is null then dc.city end as fallback_city,
				case when dc.market_id is null then lower(btrim(dc.city)) end as city_key,
				coalesce(cv.use, cs.use) as use
			from deal_client_links dc
			left join deal_client_vertical cv on cv.party_id = dc.client_id
			left join deal_client_specialty cs on cs.party_id = dc.client_id
			where coalesce(cv.use, cs.use) is not null
		),
		deal_city_market as (
			select distinct on (city_key) city_key, market_id
			from (
				select lower(btrim(m.name)) as city_key, m.id as market_id, true as exact_name
				from market m
				where exists (select from deal_client_base where city_key is not null)
				union all
				select lower(btrim(mc.city)) as city_key, mc.market_id, false as exact_name
				from market_city mc
				where exists (select from deal_client_base where city_key is not null)
			) places
			order by city_key, exact_name desc, market_id
		),
		deal_renewal_leases as materialized (
			select
				l.id as lease_version_id,
				l.lease_id,
				l.deal_id as original_deal_id,
				l.expiration_on,
				p.building_type,
				p.county_fips
			from lease_ending l
			join party_role client on client.party_id = l.party_id and client.role = 'client'
			join property p on p.id = l.property_id
			where (
					l.lease_id in (select renews_lease_id from eligible_deals where renews_lease_id is not null)
					or l.deal_id in (select id from eligible_deals)
				)
				and l.expiration_on >= ${today}::date
				and (
					l.expiration_on <= ${today}::date + interval '24 months'
					or exists (
						select from lease_option o
						where o.lease_version_id = l.id
							and o.kind = 'renewal'
							and o.notice_on between ${today}::date and ${today}::date + interval '24 months'
					)
				)
		),
		deal_renewal_targets as (
			select
				ed.id as deal_id,
				ed.name as deal_name,
				coalesce(req.market_id, renewal.market_id, original.market_id) as direct_market_id,
				rl.county_fips,
				coalesce(req.space_type, rl.building_type) as use,
				rl.expiration_on as due
			from deal_renewal_leases rl
			left join deal original on original.id = rl.original_deal_id
			left join lateral (
				select d.id, d.market_id
				from deal d
				join deal_state ds on ds.deal_id = d.id
				where ds.cohort = 'open' and not ds.parked and d.renews_lease_id = rl.lease_id
				order by d.created_at desc, d.id desc
				limit 1
			) renewal on true
			join eligible_deals ed on ed.id = coalesce(renewal.id, original.id)
			left join space_need req on req.deal_id = renewal.id and req.space_type is not null
			where coalesce(req.space_type, rl.building_type) is not null
		),
		deal_need_base as materialized (
			select
				'space_need'::text as kind,
				ed.id,
				ed.name,
				coalesce(n.market_id, ed.market_id) as resolved_market_id,
				null::text as fallback_city,
				n.space_type as use,
				p.target_on as due
			from space_need n
			join eligible_deals ed on ed.id = n.deal_id
			left join deal_plan_date p on p.deal_id = ed.id and p.todo = 'move_in'
			where n.space_type is not null
				and coalesce(n.market_id, ed.market_id) is not null
			union all
			(
				select distinct on (dcb.deal_id, dcb.use)
					'space_need'::text as kind,
					dcb.deal_id as id,
					dcb.deal_name as name,
					coalesce(dcb.market_id, dcm.market_id) as resolved_market_id,
					dcb.fallback_city,
					dcb.use,
					p.target_on as due
				from deal_client_base dcb
				left join deal_city_market dcm on dcb.market_id is null and dcm.city_key = dcb.city_key
				left join corridor_place_keys cpk on dcb.market_id is null and cpk.place = dcb.city_key
				left join deal_plan_date p on p.deal_id = dcb.deal_id and p.todo = 'move_in'
				where coalesce(dcb.market_id, dcm.market_id) is not null or cpk.place is not null
				order by dcb.deal_id, dcb.use, coalesce(dcb.market_id, dcm.market_id) nulls last, dcb.fallback_city nulls last, dcb.client_id
			)
			union all
			select
				'renewal'::text as kind,
				rt.deal_id as id,
				rt.deal_name as name,
				coalesce(rt.direct_market_id, mc.market_id) as resolved_market_id,
				null::text as fallback_city,
				rt.use,
				rt.due
			from deal_renewal_targets rt
			left join market_county mc on rt.direct_market_id is null and mc.county_fips = rt.county_fips
			where coalesce(rt.direct_market_id, mc.market_id) is not null
		),
		deal_market_places as (
			select
				m.id,
				m.name,
				array_prepend(
					m.name,
					coalesce(array_agg(c.city) filter (where c.city is not null), '{}'::text[])
				) as places
			from market m
			left join market_city c on c.market_id = m.id
			where m.id in (select resolved_market_id from deal_need_base where resolved_market_id is not null)
			group by m.id, m.name
		),
		deal_needs as materialized (
			select
				nb.kind,
				nb.id,
				nb.name,
				m.id as market_id,
				m.name as market_name,
				array_remove(array_prepend(nullif(btrim(nb.fallback_city), ''), m.places), null) as places,
				nb.use,
				nb.due,
				null::text as segment
			from deal_need_base nb
			left join deal_market_places m on m.id = nb.resolved_market_id
		),
		radar_partner_state as materialized (
			select distinct on (i.story_key) i.story_key, s.state
			from territory_radar_partner_state s
			join territory_radar_item i on i.id = s.item_id
			where s.user_id = ${partner}
				and (exists (select from verified_practice) or exists (select from deal_needs))
			order by i.story_key, s.updated_at desc, s.item_id
		),
		radar_scope as materialized (
			select i.*
			from territory_radar_item i
			left join radar_partner_state ps on ps.story_key = i.story_key
			where exists (select from deal_needs)
				and ${activeRadar}
				and ps.state is distinct from 'dismissed'
		),
		needed_markets as (
			select distinct market_id from deal_needs where market_id is not null
		),
		needed_corridors as (
			select distinct cp.corridor
			from deal_needs n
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
		deal_radar_signals as (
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

function practiceOnlyRadarStateCte(partner: RawBuilder<unknown>) {
	return sql`
		radar_partner_state as materialized (
			select distinct on (i.story_key) i.story_key, s.state
			from territory_radar_partner_state s
			join territory_radar_item i on i.id = s.item_id
			where s.user_id = ${partner}
				and exists (select from verified_practice)
			order by i.story_key, s.updated_at desc, s.item_id
		)
	`;
}

async function readDealInsightBundle(
	tx: Pick<Reader, "getExecutor">,
	viewer: string,
	dealIds: readonly string[],
	asOf: string,
	windowStart: string,
	today: string,
	includeRadar: boolean,
): Promise<DealInsightBundleRow | undefined> {
	const at = sql`${asOf}::timestamptz`;
	const partner = sql`${viewer}::uuid`;
	const deals = sql`${dealIds}::uuid[]`;
	const {
		rows: [bundle],
	} = await sql<DealInsightBundleRow>`
		with requested_deals as materialized (
			select distinct id
			from unnest(${deals}) as id
		),
		eligible_deals as materialized (
			select d.id, d.name, d.market_id, d.renews_lease_id
			from requested_deals q
			join deal d on d.id = q.id
			join deal_state ds on ds.deal_id = d.id
			where ds.cohort = 'open'
				and not ds.parked
				and exists (
					select from app_user u where u.id = ${partner} and u.is_account_partner
				)
		),
		${soleOpenDealPartiesCtes},
		holds as materialized (
			select h.* from (${contactHolds}) h
			where exists (select from sole_open_parties)
		),
		restricted as (
			select sp.party_id from sole_open_parties sp join holds h on h.party_id = sp.party_id
			union all
			select sp.party_id from sole_open_parties sp join party_email e on e.party_id = sp.party_id
			join holds h on h.address = e.address
			union all
			select sp.party_id from sole_open_parties sp join party_phone ph on ph.party_id = sp.party_id
			where ${refusedPhone(sql.ref("ph.number"))}
		),
		eligible as materialized (
			select sp.party_id, sp.deal_id
			from sole_open_parties sp
			join deal_source_links dsl on dsl.party_id = sp.party_id and dsl.deal_id = sp.deal_id
			where sp.party_id not in (select party_id from restricted)
		),
		${marketingInsightCtes(viewer, at)},
		${researchBaseCtes(viewer, asOf, windowStart, today)},
		${includeRadar ? dealRadarMatchCtes(partner, today) : practiceOnlyRadarStateCte(partner)},
		${researchPracticeCtes()}
		select
			(select coalesce(jsonb_agg(ed.id), '[]'::jsonb) from eligible_deals ed) as eligible_deals,
			(select coalesce(jsonb_agg(el), '[]'::jsonb) from eligible el) as party_deals,
			(select coalesce(jsonb_agg(i), '[]'::jsonb) from inquiries i) as inquiries,
			(select coalesce(jsonb_agg(o), '[]'::jsonb) from origins o) as origins,
			(select coalesce(jsonb_agg(w), '[]'::jsonb) from warm_replies w) as warm_replies,
			(select coalesce(jsonb_agg(r), '[]'::jsonb) from registry_events r) as registry_events,
			(select coalesce(jsonb_agg(vp), '[]'::jsonb) from visible_practice vp) as practice_matches,
			(select coalesce(jsonb_agg(ps), '[]'::jsonb) from practice_signals ps) as practice_signals,
			${includeRadar ? sql`(select coalesce(jsonb_agg(rs), '[]'::jsonb) from deal_radar_signals rs)` : sql`'[]'::jsonb`} as radar_signals,
			${includeRadar ? sql`(select coalesce(jsonb_agg(dn order by dn.kind, dn.id, dn.market_id, dn.use), '[]'::jsonb) from deal_needs dn)` : sql`'[]'::jsonb`} as radar_needs
	`.execute(tx);
	return bundle;
}

function bestInsightsByDeal(
	candidates: readonly DealInsightCandidate[],
	eligibleDeals: ReadonlySet<string>,
) {
	const best = new Map<string, RecordInsight>();
	for (const candidate of candidates) {
		const dealId = candidate.dealId.toLowerCase();
		if (!eligibleDeals.has(dealId)) continue;
		const insight = decodeRecordInsight(candidate.insight);
		if (!insight) continue;
		const current = best.get(dealId);
		if (!current || compareRecordInsights(insight, current) < 0) {
			best.set(dealId, insight);
		}
	}
	return best;
}

function resolveDealBundle(
	bundle: DealInsightBundleRow,
	asOf: string,
	windowStart: string,
	today: string,
	preloadedRadar?: MatchInputs | null,
) {
	const eligibleDeals = new Set(
		bundle.eligible_deals.map((id) => id.toLowerCase()),
	);
	if (eligibleDeals.size === 0) return new Map<string, RecordInsight>();

	const dealByParty = new Map<string, string>();
	for (const row of bundle.party_deals) {
		dealByParty.set(row.party_id.toLowerCase(), row.deal_id.toLowerCase());
	}

	// Deals never receive opener prompts.
	const personal = [
		...buildMarketingInsights(bundle.inquiries, bundle.origins),
		...buildResearchInsights(bundle, asOf, windowStart, today),
	].flatMap<DealInsightCandidate>(({ partyId, insight }) => {
		const dealId = dealByParty.get(partyId.toLowerCase());
		return dealId ? [{ dealId, insight }] : [];
	});

	const radarInputs =
		preloadedRadar !== undefined
			? preloadedRadar
			: { signals: bundle.radar_signals, needs: bundle.radar_needs };
	const local = buildDealLocalContextInsights(
		radarInputs,
		asOf,
		windowStart,
		today,
	);
	return bestInsightsByDeal([...personal, ...local], eligibleDeals);
}

export async function readDealInsights(
	tx: Pick<Reader, "getExecutor">,
	viewer: string,
	dealIds: readonly string[],
	asOf: string,
	windowStart: string,
	today: string,
): Promise<Map<string, RecordInsight>> {
	if (dealIds.length === 0) return new Map();
	const bundle = await readDealInsightBundle(
		tx,
		viewer,
		dealIds,
		asOf,
		windowStart,
		today,
		true,
	);
	return bundle
		? resolveDealBundle(bundle, asOf, windowStart, today)
		: new Map();
}

export async function readDealRecordInsight(
	tx: Pick<Reader, "getExecutor">,
	viewer: string,
	dealId: string,
	asOf: string,
	scope: DealInsightScope | null | undefined,
	preloadedRadar: MatchInputs | null | undefined,
): Promise<RecordInsight | undefined> {
	if (
		!scope?.eligible ||
		!isUuid(viewer) ||
		!isUuid(dealId) ||
		!Number.isFinite(Date.parse(asOf))
	)
		return undefined;

	const today = centralDay(asOf);
	const windowStart = shiftDay(today, -29);
	const normalizedId = dealId.toLowerCase();

	if (!scope.has_personal_candidates) {
		const local = buildDealLocalContextInsights(
			preloadedRadar,
			asOf,
			windowStart,
			today,
		);
		return bestInsightsByDeal(local, new Set([normalizedId])).get(normalizedId);
	}

	// Commit releases the savepoint without another round trip on the successful path.
	await sql`savepoint record_insights`.execute(tx);
	try {
		const bundle = await readDealInsightBundle(
			tx,
			viewer,
			[dealId],
			asOf,
			windowStart,
			today,
			false,
		);
		if (!bundle?.eligible_deals.length) return undefined;
		return resolveDealBundle(
			bundle,
			asOf,
			windowStart,
			today,
			preloadedRadar ?? null,
		).get(normalizedId);
	} catch {
		await sql`rollback to savepoint record_insights`.execute(tx);
		return undefined;
	}
}
