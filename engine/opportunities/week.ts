import { type RawBuilder, sql, type Transaction } from "kysely";
import type {
	OpportunityCoverage,
	OpportunityPractice,
	OpportunityProfile,
	OpportunityReminder,
	OpportunityWeek,
} from "../../shared/opportunities.ts";
import { partyMapHref } from "../../shared/relationships-core-wire.ts";
import {
	contactHolds,
	heldParties,
	practiceContactHeld,
} from "../contact-holds.ts";
import { failureKind } from "../failure.ts";
import { datedPartnerSteps, visibleLeadReminder } from "../home-steps.ts";
import { leaseDates } from "../lead-management/classify.ts";
import { weeklyCheckIns } from "../leads/quiet-follow-ups.ts";
import type { DB } from "../next-database.d.ts";
import { clearedCandidate } from "../prospect-eligibility.ts";
import {
	projectNetwork,
	relationshipContactHeld,
} from "../relationships/network.ts";
import { readSharedNextNetwork } from "../relationships/next-network.ts";
import { activeRadar } from "../territory-radar/noise.ts";
import {
	centralDay,
	earlyLeadChange,
	earlyOpportunity,
	evidenceTiming,
	practiceEvidence,
	practiceRadar,
	rankPractices,
	shiftDay,
	type TimingEvidence,
} from "./timing.ts";

const monthYear = new Intl.DateTimeFormat("en-US", {
	month: "short",
	year: "numeric",
	timeZone: "UTC",
});
// A season is all its source said; an exact date narrows to its month.
const windowWords = ({
	from,
	label,
}: NonNullable<OpportunityPractice["timing"]["window"]>) =>
	/^(spring|summer|fall|winter) /.test(label)
		? label
		: monthYear.format(new Date(from));

// Timing reads a decision date like a lease date; only the statement behind the window says which it was.
const statesDecision = ({
	window,
	evidence,
}: {
	window: OpportunityPractice["timing"]["window"];
	evidence: TimingEvidence[];
}) =>
	evidence.some(
		(item) =>
			item.window === window &&
			new RegExp(
				`decision\\s+(?:is\\s+)?(?:due|on)\\s+(?:on\\s+)?${window?.from}`,
				"i",
			).test(item.text),
	);

type PracticeRow = Omit<
	OpportunityPractice,
	"timing" | "changes" | "research" | "suggestion"
> & {
	identity: string;
	markets: string[];
	specialties: string[];
	evidence: TimingEvidence[];
};

const date = (expression: string) =>
	sql`(${sql.ref(expression)} at time zone 'America/Chicago')::date::text`;

export const reachablePracticeEmail = (
	party: RawBuilder<unknown>,
	at: string,
) => sql<boolean>`exists (select from party_email e
	left join candidate_email_check check_email on check_email.email = e.address
	where e.party_id = ${party} and e.is_primary
		and check_email.status is distinct from 'invalid'
		and check_email.status is distinct from 'role_address'
		and not exists (select from party_email other where other.party_id <> ${party} and other.address = e.address)
		and ((check_email.status in ('verified', 'mx_ok') and check_email.checked_at <= ${at}::timestamptz)
			or exists (select from activity_about aa join activity a on a.id = aa.activity_id
				where aa.party_id = ${party} and (a.kind = 'meeting' or (a.kind = 'call' and a.reached))
					and a.happened_at between ${at}::timestamptz - interval '90 days' and ${at}::timestamptz)))`;

export const registrySignalKinds = sql`(${sql.join(
	[
		"medicare_enrollment",
		"group_reassignment",
		"nppes_new_npi",
		"pecos_observation",
		"pecos_correction",
		"enumeration",
		"registry_update",
		"entity_formed",
	].map((kind) => sql.lit(kind)),
)})`;

export const registrySignalKey = (alias: string) => {
	const column = (name: string) => sql.ref(`${alias}.${name}`);
	return sql`${column("candidate_id")}, ${column("source_id")}, ${column("signal_kind")}, ${column("summary")}, ${column("source_url")}, ${column("payload")}`;
};

const registrySignals = (
	subject: RawBuilder<unknown>,
	today: RawBuilder<unknown>,
) => sql`
	select distinct on (${registrySignalKey("g")})
		g.id::text, 'registry',
		case g.signal_kind when 'nppes_new_npi' then 'NPI enumerated' else g.summary end, g.signal_date::text,
		g.signal_date::timestamp at time zone 'America/Chicago', source.name, g.source_url, null::jsonb
	from candidate_signal g
	join lead_radar_source source on source.id = g.source_id
	where g.candidate_id = any(array(select source_candidate.id from candidate source_candidate where ${subject}))
		and g.signal_kind in ${registrySignalKinds}
		and g.signal_date <= ${today}::date and g.source_url ~ '^https?://'
	order by ${registrySignalKey("g")}, g.signal_date, g.id`;

const activePracticeCompany = (
	party: RawBuilder<unknown>,
	today: RawBuilder<unknown>,
) => sql`
	select firm.id, firm.name, firm.city, firm.county_fips from party_company pc
	join party firm on firm.id = pc.company_id and not exists (select from merged_party old where old.id = firm.id)
	where pc.person_id = ${party} and (pc.started_on is null or pc.started_on <= ${today}::date)
		and (pc.ended_on is null or pc.ended_on > ${today}::date)
	order by pc.started_on desc nulls last, firm.id limit 1`;

const updatedConversationAt = sql`greatest(a.happened_at, (
	select max(h.changed_at) from change h
	where h.table_name = 'activity' and h.record = jsonb_build_object('id', a.id)
		and h.action = 'update' and h.new_value ?| array['summary', 'happened_at', 'reached']
))`;

const practiceEvidenceRows = (
	at: RawBuilder<unknown>,
	today: RawBuilder<unknown>,
) => sql`
	(
		select a.id::text, 'conversation' as kind, left(a.summary, 500) as text,
			${date("a.happened_at")} as "on", ${updatedConversationAt} as observed_at,
			'Filed conversation' as label, record.href || case when record.href like '/leads/%' then '?activity=' || a.id else '' end as href, null::jsonb as "window"
		from activity_about aa join activity a on a.id = aa.activity_id
		where aa.party_id in (p.id, company.id) and (a.kind = 'meeting' or (a.kind = 'call' and a.reached))
			and a.summary is not null and a.happened_at <= ${at}::timestamptz
		union all
		select 'estimate:' || p.id, 'estimate', 'Estimated lease date; verify the exact date',
			${date("lead.changed_at")}, lead.changed_at, 'Lead lease estimate',
			'/leads/' || p.id, jsonb_build_object('from', lead.estimated_lease_on,
				'through', lead.estimated_lease_on, 'label', to_char(lead.estimated_lease_on, 'FMMonth YYYY') || ' estimate')
		where lead.estimated_lease_on is not null and lead.changed_at <= ${at}::timestamptz
		union all
		select 'lease:' || l.id, 'lease', 'Executed lease expiration', l.executed_on::text,
			l.created_at, 'Executed lease', '/deals?deal=' || l.deal_id || '&tab=documents',
			jsonb_build_object('from', l.expiration_on, 'through', l.expiration_on, 'label', l.expiration_on)
		from current_lease l where l.party_id in (p.id, company.id)
			and l.executed_on <= ${today}::date and l.deal_id is not null and l.created_at <= ${at}::timestamptz
		union all
		(${registrySignals(sql`source_candidate.promoted_party_id = p.id`, today)})
		union all
		select r.fingerprint, 'practice_change', r.title,
			${date("r.observed_at")}, r.observed_at, r.source_name, r.source_url, null
		from (${practiceRadar(sql.ref("p.id"))}) r
		where r.detected_at <= ${at}::timestamptz and r.observed_at <= ${at}::timestamptz
		union all
		select en.id::text, 'response', 'Reply recorded', ${date("en.stopped_at")},
			en.stopped_at, 'Outreach record', '/leads/' || p.id, null
		from lead_sequence_enrollment en left join candidate c on c.id = en.candidate_id
		where coalesce(c.promoted_party_id, en.party_id) = p.id and en.status = 'stopped_reply'
			and en.stopped_at <= ${at}::timestamptz
	) e("id", kind, text, "on", observed_at, label, href, "window")`;

const datedEvidence = (fact: TimingEvidence) =>
	practiceEvidence({ ...fact, window: fact.window ?? undefined });

type PracticeScope = {
	viewer: string;
	week: string | null;
	at: string;
	purpose: "week" | "coverage";
	party?: string | undefined;
	market?: string | undefined;
	specialty?: string | undefined;
};

const normalizedFilter = (value?: string) => {
	const cleaned = value
		?.trim()
		.toLowerCase()
		.replace(/ county$/, "");
	return cleaned ? cleaned : null;
};

async function readPartyPractices(
	tx: Transaction<DB>,
	{ viewer, week, at, purpose, party }: PracticeScope,
) {
	const today = centralDay(at);
	const { rows } = await sql<PracticeRow>`
		with eligible_parties as materialized (
			select p.id, p.name, p.city, p.county_fips, lead.estimated_lease_on, lead.changed_at as lead_changed_at,
				case when lead.party_id is not null and lead.stage <> 'archived'
					then '/leads/' || p.id else '/clients?record=' || p.id end as href
			from party p
			left join party_role lead on lead.party_id = p.id and lead.role = 'lead'
			left join client on client.party_id = p.id
			where not exists (select from merged_party old where old.id = p.id)
				and (lead.stage is distinct from 'archived' or client.party_id is not null)
				${purpose === "week" ? sql`and lead.party_id is not null and (lead.owner_user_id is null or lead.owner_user_id = ${viewer}::uuid)` : sql`and (lead.party_id is not null or client.party_id is not null)`}
				${party ? sql`and p.id = ${party}::uuid` : sql``}
		), practice_companies as materialized (
			select distinct on (pc.person_id) pc.person_id, firm.id, firm.name, firm.city, firm.county_fips
			from eligible_parties p
			join party_company pc on pc.person_id = p.id
			join party firm on firm.id = pc.company_id
			where not exists (select from merged_party old where old.id = firm.id)
				and (pc.started_on is null or pc.started_on <= ${today}::date)
				and (pc.ended_on is null or pc.ended_on > ${today}::date)
			order by pc.person_id, pc.started_on desc nulls last, firm.id
		), practice_subjects as (
			select id as party_id, id as subject_id from eligible_parties
			union all
			select person_id, id from practice_companies
		), city_markets as (
			select lower(mc.city) as city_key, array_agg(distinct m.name order by m.name) as markets
			from market_city mc join market m on m.id = mc.market_id
			group by lower(mc.city)
		), county_markets as (
			select mc.county_fips, array_agg(distinct m.name order by m.name) as markets
			from market_county mc join market m on m.id = mc.market_id
			group by mc.county_fips
		), practice_specialties as (
			select subjects.party_id, array_agg(distinct s.label) as labels, min(s.label) as label
			from practice_subjects subjects
			join party_specialty ps on ps.person_id = subjects.subject_id
			join specialty s on s.slug = ps.specialty
			group by subjects.party_id
		), held_contacts as materialized (
			${contactHolds}
		), held_practices as (
			select p.id from eligible_parties p join held_contacts h on h.party_id = p.id
			union
			select p.id from eligible_parties p
			join party_email e on e.party_id = p.id
			where e.address in (select h.address from held_contacts h)
		), conversations as materialized (
			select aa.party_id, a.id, a.happened_at, a.summary
			from (select distinct subject_id from practice_subjects) subjects
			join activity_about aa on aa.party_id = subjects.subject_id
			join activity a on a.id = aa.activity_id
			where (a.kind = 'meeting' or (a.kind = 'call' and a.reached))
				and a.happened_at <= ${at}::timestamptz
		), recent_contacts as (
			select distinct party_id from conversations
			where happened_at >= ${at}::timestamptz - interval '90 days'
		), reachable_practices as (
			select p.id from eligible_parties p
			join party_email e on e.party_id = p.id and e.is_primary
			left join candidate_email_check check_email on check_email.email = e.address
			left join recent_contacts recent on recent.party_id = p.id
			left join party_email other on other.party_id <> p.id and other.address = e.address
			where other.party_id is null
				and check_email.status is distinct from 'invalid'
				and check_email.status is distinct from 'role_address'
				and ((check_email.status in ('verified', 'mx_ok') and check_email.checked_at <= ${at}::timestamptz)
					or recent.party_id is not null)
		), conversation_updates as (
			select h.record, max(h.changed_at) as observed_at
			from (select distinct id from conversations where summary is not null) a
			join change h on h.record = jsonb_build_object('id', a.id)
			where h.table_name = 'activity' and h.action = 'update'
				and h.new_value ?| array['summary', 'happened_at', 'reached']
			group by h.record
		), review_versions as (
			select p.id, max(h.id)::float8 as version
			from change h
			cross join lateral (values (h.new_value), (h.old_value)) audit(fields)
			join eligible_parties p on audit.fields->'party_id' = to_jsonb(p.id)
			where h.table_name = 'weekly_review' and audit.fields->'week_of' = to_jsonb(${week}::date)
			group by p.id
		), promoted_candidates as materialized (
			select c.id, c.promoted_party_id, c.vertical
			from candidate c join eligible_parties p on p.id = c.promoted_party_id
		), promoted_vertical as (
			select promoted_party_id, min(vertical) as vertical
			from promoted_candidates
			where vertical <> 'other'
			group by promoted_party_id
		), promoted_registry as (
			select distinct on (pc.promoted_party_id, ${registrySignalKey("g")})
				pc.promoted_party_id as party_id,
				jsonb_build_object(
					'id', g.id::text, 'kind', 'registry',
					'text', case g.signal_kind when 'nppes_new_npi' then 'NPI enumerated' else g.summary end,
					'on', g.signal_date::text,
					'observed_at', g.signal_date::timestamp at time zone 'America/Chicago',
					'label', source.name, 'href', g.source_url, 'window', null::jsonb
				) as item
			from promoted_candidates pc
			join candidate_signal g on g.candidate_id = pc.id
			join lead_radar_source source on source.id = g.source_id
			where g.signal_kind in ${registrySignalKinds}
				and g.signal_date <= ${today}::date and g.source_url ~ '^https?://'
			order by pc.promoted_party_id, ${registrySignalKey("g")}, g.signal_date, g.id
		), evidence as (
			select party_id, jsonb_agg(item order by item->>'on' desc, item->>'id') as items
			from (
				select p.id as party_id, jsonb_build_object(
					'id', a.id::text, 'kind', 'conversation', 'text', left(a.summary, 500),
					'on', ${date("a.happened_at")}, 'observed_at', greatest(a.happened_at, edits.observed_at),
					'label', 'Filed conversation',
					'href', p.href || case when p.href like '/leads/%' then '?activity=' || a.id else '' end,
					'window', null::jsonb
				) as item
				from eligible_parties p
				join practice_subjects subjects on subjects.party_id = p.id
				join conversations a on a.party_id = subjects.subject_id
				left join conversation_updates edits on edits.record = jsonb_build_object('id', a.id)
				where a.summary is not null
				union all
				select p.id, jsonb_build_object(
					'id', 'estimate:' || p.id, 'kind', 'estimate',
					'text', 'Estimated lease date; verify the exact date',
					'on', ${date("p.lead_changed_at")}, 'observed_at', p.lead_changed_at,
					'label', 'Lead lease estimate', 'href', '/leads/' || p.id,
					'window', jsonb_build_object('from', p.estimated_lease_on,
						'through', p.estimated_lease_on, 'label', to_char(p.estimated_lease_on, 'FMMonth YYYY') || ' estimate')
				)
				from eligible_parties p
				where p.estimated_lease_on is not null and p.lead_changed_at <= ${at}::timestamptz
				union all
				select subjects.party_id, jsonb_build_object(
					'id', 'lease:' || l.id, 'kind', 'lease',
					'text', 'Executed lease expiration', 'on', l.executed_on::text,
					'observed_at', l.created_at, 'label', 'Executed lease',
					'href', '/deals?deal=' || l.deal_id || '&tab=documents',
					'window', jsonb_build_object('from', l.expiration_on, 'through', l.expiration_on, 'label', l.expiration_on)
				)
				from practice_subjects subjects join current_lease l on l.party_id = subjects.subject_id
				where l.executed_on <= ${today}::date and l.deal_id is not null and l.created_at <= ${at}::timestamptz
				union all
				select party_id, item from promoted_registry
				union all
				select r.promoted_party_id, jsonb_build_object(
					'id', r.fingerprint, 'kind', 'practice_change', 'text', r.title,
					'on', ${date("r.observed_at")}, 'observed_at', r.observed_at,
					'label', r.source_name, 'href', r.source_url, 'window', null::jsonb
				)
				from (${practiceRadar(sql`any(select promoted_party_id from promoted_candidates)`)}) r
				where r.detected_at <= ${at}::timestamptz and r.observed_at <= ${at}::timestamptz
				union all
				select p.id, jsonb_build_object(
					'id', en.id::text, 'kind', 'response',
					'text', 'Reply recorded', 'on', ${date("en.stopped_at")},
					'observed_at', en.stopped_at, 'label', 'Outreach record',
					'href', '/leads/' || p.id, 'window', null::jsonb
				)
				from lead_sequence_enrollment en
				left join candidate c on c.id = en.candidate_id
				join eligible_parties p on p.id = coalesce(c.promoted_party_id, en.party_id)
				where en.status = 'stopped_reply' and en.stopped_at <= ${at}::timestamptz
			) combined
			group by party_id
		)
		select p.id, coalesce(company.name, p.name) as name, coalesce(p.city, company.city) as city,
			p.href, coalesce(company.id, p.id) as identity,
			array(select distinct m from unnest(
				coalesce(cm_p.markets, '{}') || coalesce(cm_c.markets, '{}')
				|| coalesce(ctm_p.markets, '{}') || coalesce(ctm_c.markets, '{}')
			) m) as markets,
			coalesce(specialty.labels, '{}') as specialties,
			county.name as county, coalesce(specialty.label, pv.vertical) as specialty,
			case when held.id is not null then 'do_not_contact'
				when reachable.id is not null then 'reachable'
				else 'research' end as contact,
			case when ${week}::date is not null then jsonb_build_object(
				'id', mark.id, 'reviewer', reviewer.slug, 'own', coalesce(reviewer.id = ${viewer}::uuid, false),
				'version', coalesce(versions.version, 0)) end as review,
			coalesce(evidence.items, '[]'::jsonb) as evidence
		from eligible_parties p
		left join practice_companies company on company.person_id = p.id
		left join city_markets cm_p on cm_p.city_key = lower(p.city)
		left join city_markets cm_c on cm_c.city_key = lower(company.city)
		left join county_markets ctm_p on ctm_p.county_fips = p.county_fips
		left join county_markets ctm_c on ctm_c.county_fips = company.county_fips
		left join census_county county on county.county_fips = coalesce(p.county_fips, company.county_fips)
		left join practice_specialties specialty on specialty.party_id = p.id
		left join held_practices held on held.id = p.id
		left join reachable_practices reachable on reachable.id = p.id
		left join promoted_vertical pv on pv.promoted_party_id = p.id
		left join weekly_review mark on mark.party_id = p.id and mark.week_of = ${week}::date
		left join app_user reviewer on reviewer.id = mark.changed_by_user_id
		left join review_versions versions on versions.id = p.id
		left join evidence on evidence.party_id = p.id
		order by p.id
	`.execute(tx);
	return rows;
}

async function readCandidatePractices(
	tx: Transaction<DB>,
	{
		at,
		purpose,
		party,
		market,
		specialty,
	}: Pick<PracticeScope, "at" | "purpose" | "party" | "market" | "specialty">,
) {
	const today = centralDay(at);
	const { endYearTwo } = leaseDates(new Date(today));
	const marketKey = normalizedFilter(market);
	const specialtyKey = normalizedFilter(specialty);
	const hasFilters = !party && (marketKey !== null || specialtyKey !== null);
	const { rows } = await sql<PracticeRow>`
		with city_markets as (
			select lower(mc.city) as city_key, array_agg(distinct m.name order by m.name) as markets
			from market_city mc join market m on m.id = mc.market_id
			group by lower(mc.city)
		), county_markets as (
			select county.state, lower(regexp_replace(county.name, ' County$', '')) as county_key,
				array_agg(distinct m.name order by m.name) as markets
			from market_county mc
			join market m on m.id = mc.market_id
			join census_county county on county.county_fips = mc.county_fips
			group by county.state, lower(regexp_replace(county.name, ' County$', ''))
		), candidate_pool as (
			select c.id, c.name, c.city, c.county, c.vertical, c.changed_at,
				c.estimated_lease_on, c.lease_estimate_source, c.promoted_party_id, c.source_row,
				array(select distinct m from unnest(coalesce(cm.markets, '{}') || coalesce(ctm.markets, '{}')) m) as markets,
				coalesce(specialty.label, nullif(c.vertical, 'other')) as specialty_label,
				array_remove(array[nullif(c.vertical, 'other')], null) as specialties
			from candidate c
			left join specialty on specialty.slug = c.vertical
			left join city_markets cm on cm.city_key = lower(c.city)
			left join county_markets ctm on ctm.state = c.state
				and ctm.county_key = lower(regexp_replace(c.county, ' County$', '', 'i'))
			where c.status = 'unreviewed'
				${party ? sql`and c.id = ${party}::uuid` : sql``}
		), scoped as (
			select c.* from candidate_pool c
			${
				hasFilters
					? sql`cross join lateral (
				select
					(${marketKey}::text is null
						or lower(regexp_replace(coalesce(c.county, ''), ' County$', '', 'i')) = ${marketKey}
						or lower(regexp_replace(coalesce(c.city, ''), ' County$', '', 'i')) = ${marketKey}
						or exists (select from unnest(c.markets) m where lower(regexp_replace(m, ' County$', '', 'i')) = ${marketKey})) as in_market,
					(${specialtyKey}::text is null
						or lower(regexp_replace(coalesce(c.specialty_label, ''), ' County$', '', 'i')) = ${specialtyKey}
						or exists (select from unnest(c.specialties) s where lower(regexp_replace(s, ' County$', '', 'i')) = ${specialtyKey})) as in_specialty
			) matched
			where ((matched.in_market and matched.in_specialty)
				or (nullif(c.county, '') is null and nullif(c.city, '') is null and matched.in_specialty)
				or (nullif(c.specialty_label, '') is null and matched.in_market))
				and ${clearedCandidate}`
					: sql`where ${clearedCandidate}`
			}
		), registry as (
			select candidate_id, max(signal_date) as latest_on,
				jsonb_agg(item order by item->>'on' desc, item->>'id') as items
			from (
				select distinct on (${registrySignalKey("g")})
					g.candidate_id,
					g.signal_date,
					jsonb_build_object(
						'id', g.id::text,
						'kind', 'registry',
						'text', case g.signal_kind when 'nppes_new_npi' then 'NPI enumerated' else g.summary end,
						'on', g.signal_date::text,
						'observed_at', g.signal_date::timestamp at time zone 'America/Chicago',
						'label', source.name,
						'href', g.source_url,
						'window', null::jsonb
					) as item
				from candidate_signal g
				join lead_radar_source source on source.id = g.source_id
				where g.candidate_id in (select id from scoped)
					and g.signal_kind in ${registrySignalKinds}
					and g.signal_date <= ${today}::date and g.source_url ~ '^https?://'
				order by ${registrySignalKey("g")}, g.signal_date, g.id
			) distinct_signals
			group by candidate_id
		)
		select c.id, c.name, c.city, '/leads/' || c.id as href, c.id as identity,
			c.markets, c.specialties, c.county, c.specialty_label as specialty,
			'research' as contact, null::jsonb as review,
			case when c.estimated_lease_on is not null and c.changed_at <= ${at}::timestamptz then
				coalesce((
					select jsonb_agg(item order by item->>'on' desc, item->>'id') from (
						select jsonb_build_object(
							'id', 'estimate:' || c.id, 'kind', 'estimate',
							'text', 'Estimated lease date; verify the exact date',
							'on', ${date("c.changed_at")}, 'observed_at', c.changed_at,
							'label', c.lease_estimate_source, 'href', '/leads/' || c.id,
							'window', jsonb_build_object(
								'from', c.estimated_lease_on, 'through', c.estimated_lease_on,
								'label', to_char(c.estimated_lease_on, 'FMMonth YYYY') || ' estimate'
							)
						) as item
						union all
						select elem from jsonb_array_elements(coalesce(r.items, '[]'::jsonb)) elem
					) combined
				), '[]'::jsonb)
			else coalesce(r.items, '[]'::jsonb) end as evidence
		from scoped c
		left join registry r on r.candidate_id = c.id
		${
			purpose === "week"
				? sql`where r.latest_on >= ${shiftDay(today, -14)}::date
			or (c.estimated_lease_on >= ${today}::date and c.estimated_lease_on < ${endYearTwo}::date
				and c.changed_at <= ${at}::timestamptz)`
				: sql``
		}
		order by c.id
	`.execute(tx);
	return rows;
}

async function practices(
	tx: Transaction<DB>,
	viewer: string,
	week: string | null,
	at: string,
	purpose: "week" | "coverage",
	party?: string,
	market?: string,
	specialty?: string,
) {
	const today = centralDay(at);
	const partyRows = await readPartyPractices(tx, {
		viewer,
		week,
		at,
		purpose,
		party,
	});
	const candidateRows =
		!party || !partyRows.length
			? await readCandidatePractices(tx, {
					at,
					purpose,
					party,
					market,
					specialty,
				})
			: [];
	const rows = [...partyRows, ...candidateRows];

	return rows.map(({ evidence, ...row }) => {
		const facts = evidence.map(datedEvidence);
		const timing = evidenceTiming(facts, today);
		const since = shiftDay(week ?? today, -7);
		const changes = facts
			.filter(({ kind }) =>
				["response", "practice_change", "registry", "conversation"].includes(
					kind,
				),
			)
			.map((fact) =>
				fact.kind === "conversation"
					? { ...fact, on: centralDay(fact.observed_at) }
					: fact,
			)
			.filter(({ on }) => on >= since && on <= today)
			.sort((a, b) => b.on.localeCompare(a.on) || a.id.localeCompare(b.id));
		const research = [
			...(timing.band === "unknown" ? ["lease timing"] : []),
			...(timing.band === "possible" ? ["decision timing"] : []),
			...(!row.county && !row.city ? ["location"] : []),
			...(!row.specialty ? ["specialty"] : []),
		];
		const expanded = facts.some((fact) => fact.kind === "practice_change");
		const suggestion = expanded
			? ({
					deliverable: "Second-location comparison",
					reason: "They opened a new location.",
				} as const)
			: timing.window
				? ({
						deliverable: "Lease timeline audit",
						reason: `${statesDecision(timing) ? "Decision due" : "Lease may end"} ${windowWords(timing.window)}.`,
					} as const)
				: null;
		return {
			...row,
			timing,
			changes,
			suggestion,
			research,
		};
	});
}

const touchEvidence = (at: RawBuilder<unknown>, on: RawBuilder<unknown>) => sql`
	cross join lateral ${practiceEvidenceRows(at, on)}
	left join activity a on a.id = (case when e.kind = 'conversation' then e.id end)::uuid
	left join lateral (
		-- Audit updates are deltas. Each field's first old value after the send restores that field.
		select jsonb_object_agg(field, value) as fields from (
			select distinct on (field) field, value
			from change c cross join lateral jsonb_each(c.old_value) as delta(field, value)
			where c.table_name = 'activity' and c.record = jsonb_build_object('id', a.id)
				and c.changed_at > ${at} and c.action = 'update'
				and field in ('summary', 'reached', 'happened_at')
			order by field, c.changed_at, c.id
		) previous
	) edit on a.id is not null
	left join lateral jsonb_to_record(
		jsonb_build_object('summary', a.summary, 'reached', a.reached, 'happened_at', a.happened_at)
		|| coalesce(edit.fields, '{}'::jsonb)
	) as original(summary text, reached boolean, happened_at timestamptz) on a.id is not null
`;

const touchEvidenceRecorded = (at: RawBuilder<unknown>) => sql`
	case when e.kind = 'conversation' then
		original.happened_at <= ${at} and original.summary is not null
		and (a.kind = 'meeting' or original.reached)
		and not exists (select from change c where c.table_name = 'activity'
			and c.record = jsonb_build_object('id', a.id) and c.action = 'insert' and c.changed_at > ${at})
		else e.observed_at <= ${at} end
`;

const touchEvidenceBand = (fact: TimingEvidence, on: string) =>
	evidenceTiming([datedEvidence(fact)], on).band;

export async function timingSourcesAtTouch(
	tx: Transaction<DB>,
	_viewer: string,
	party: string,
	at: string,
) {
	const on = centralDay(at);
	const touchAt = sql`${at}::timestamptz`;
	const touchOn = sql`${on}::date`;
	const { rows } = await sql<{
		current: TimingEvidence;
		at_delivery: TimingEvidence;
	}>`
		select to_jsonb(e) as current,
			case when e.kind = 'conversation' then to_jsonb(e) || jsonb_build_object(
				'text', left(original.summary, 500), 'on', ${date("original.happened_at")})
				else to_jsonb(e) end as at_delivery
		from party p
		left join party_role lead on lead.party_id = p.id and lead.role = 'lead'
		left join lateral (${activePracticeCompany(sql.ref("p.id"), touchOn)}) company on true
		cross join lateral (select '/leads/' || p.id as href) record
		${touchEvidence(touchAt, touchOn)}
		where p.id = ${party}::uuid
			and not exists (select from merged_party old where old.id = p.id)
			and ${touchEvidenceRecorded(touchAt)}
		order by e.on desc, e.id
	`.execute(tx);
	return rows.flatMap(({ current, at_delivery }) => {
		const band = touchEvidenceBand(current, on);
		if (band === "unknown" || touchEvidenceBand(at_delivery, on) !== band)
			return [];
		const { id, label, on: factOn, href } = current;
		return [{ id, label, on: factOn, href, band }];
	});
}

export async function supportedTrialTiming(
	tx: Transaction<DB>,
	sendIds: string[],
) {
	const { rows } = await sql<{
		id: string;
		on: string;
		timing: OpportunityPractice["timing"]["band"];
		current: TimingEvidence;
		at_delivery: TimingEvidence;
	}>`
		select s.id, r.evidence_on::text as "on", r.timing, to_jsonb(e) as current,
			case when e.kind = 'conversation' then to_jsonb(e) || jsonb_build_object(
				'text', left(original.summary, 500), 'on', ${date("original.happened_at")})
				else to_jsonb(e) end as at_delivery
		from lead_opportunity_review r
		join lead_outreach_send s on s.id = r.delivered_send_id
		join party p on p.id = r.party_id
		left join party_role lead on lead.party_id = p.id and lead.role = 'lead'
		left join lateral (${activePracticeCompany(sql.ref("p.id"), sql.ref("r.evidence_on"))}) company on true
		cross join lateral (select '/leads/' || p.id as href) record
		${touchEvidence(sql.ref("s.sent_at"), sql.ref("r.evidence_on"))}
		where s.id = any(${sendIds}::uuid[])
			and ${touchEvidenceRecorded(sql.ref("s.sent_at"))}
	`.execute(tx);
	return new Set(
		rows
			.filter(
				({ on, timing, current, at_delivery }) =>
					touchEvidenceBand(current, on) === timing &&
					touchEvidenceBand(at_delivery, on) === timing,
			)
			.map(({ id }) => id),
	);
}

export async function readOpportunityReminders(
	tx: Transaction<DB>,
	owner: string,
	at: string,
) {
	const now = sql`${at}::timestamptz`;
	const { rows } = await sql<{
		step_id: string;
		party_id: string;
		name: string;
		due_on: string;
		early: { label: string; href: string; observed_at: string } | null;
		research_only: boolean;
	}>`
		select step_id, party_id, name, due_on, early, research_only from (
			select s.id as step_id, s.party_id, p.name, s.due_on::text, s.owner_party_id,
				case when s.due_on > ${centralDay(at)}::date then ${earlyLeadChange(now)} end as early,
				${practiceContactHeld(sql.ref("p.id"))} as research_only
			${datedPartnerSteps(now)}
				and ${visibleLeadReminder(now)}
		) reminders
		where owner_party_id = ${owner}::uuid
		order by due_on, step_id
	`.execute(tx);
	return rows.map(
		({ early, ...row }): OpportunityReminder => ({
			...row,
			early: early ? earlyOpportunity(early) : null,
		}),
	);
}

export async function readOpportunityWeek(
	tx: Transaction<DB>,
	viewer: string,
	week: string,
	at: string,
): Promise<OpportunityWeek> {
	const unavailable: OpportunityWeek["unavailable"] = [];
	async function section<T>(
		name: OpportunityWeek["unavailable"][number],
		load: () => Promise<T[]>,
	): Promise<T[]> {
		await sql`savepoint opportunity_week_section`.execute(tx);
		let rows: T[];
		try {
			rows = await load();
		} catch (error) {
			console.warn("Weekly opportunity section unavailable", {
				section: name,
				reason: failureKind(error),
			});
			await sql`rollback to savepoint opportunity_week_section`.execute(tx);
			unavailable.push(name);
			rows = [];
		}
		await sql`release savepoint opportunity_week_section`.execute(tx);
		return rows;
	}
	const practiceRows = await section("practices", () =>
		practices(tx, viewer, week, at, "week"),
	);
	const check_ins = await section(
		"check_ins",
		async () => (await weeklyCheckIns(viewer, at).execute(tx)).rows,
	);
	const follow_ups = await section("follow_ups", () =>
		readOpportunityReminders(tx, viewer, at),
	);
	const replies = await section(
		"replies",
		async () =>
			(
				await sql<OpportunityWeek["replies"][number]>`
		select e.id, p.name, ${date("e.stopped_at")} as "on", '/leads/' || p.id as href
		from lead_sequence_enrollment e left join candidate c on c.id = e.candidate_id
		join party p on p.id = coalesce(c.promoted_party_id, e.party_id)
		where e.owner_user_id = ${viewer}::uuid and e.status = 'stopped_reply'
			and e.stopped_at <= ${at}::timestamptz and ${date("e.stopped_at")} >= ${shiftDay(week, -7)}
		order by e.stopped_at desc, e.id
	`.execute(tx)
			).rows,
	);
	const prepared = await section(
		"prepared",
		async () =>
			(
				await sql<OpportunityWeek["prepared"][number]>`
		select d.id, p.name, '/leads/' || p.id as href from lead_contact_draft d
		join party p on p.id = d.party_id join party_role r on r.party_id = p.id and r.role = 'lead'
		where d.owner_user_id = ${viewer}::uuid and r.owner_user_id = ${viewer}::uuid
			and not d.approved and p.id not in (select party_id from (${heldParties}) holds)
		order by d.created_at desc, d.id
	`.execute(tx)
			).rows,
	);
	const identities = new Set<string>();
	const ranked: OpportunityPractice[] = [];
	let reservoirCount = 0;
	for (const { identity, ...row } of rankPractices(
		practiceRows,
		centralDay(at),
	)) {
		if (identities.has(identity)) continue;
		if (row.review === null) {
			if (reservoirCount === 50) continue;
			reservoirCount++;
		}
		identities.add(identity);
		ranked.push(row);
	}
	return {
		contract: "opportunity-week.v1",
		week_of: week,
		practices: ranked,
		check_ins,
		follow_ups,
		replies,
		prepared,
		unavailable,
	};
}

type WarmPath = OpportunityProfile["warm_paths"][number];

async function readOpportunityWarmPaths(
	tx: Transaction<DB>,
	id: string,
	identity: string,
	at: string,
): Promise<WarmPath[]> {
	const today = centralDay(at);
	const network = projectNetwork(await readSharedNextNetwork(tx), new Date(at));
	const nodes = new Map(network.nodes.map((node) => [node.id, node]));
	const practice = new Set([`party:${id}`, `party:${identity}`]);
	const confirmed = network.edges
		.filter(
			({ kind, to, when }) =>
				kind === "introduced" &&
				practice.has(to) &&
				(!when || centralDay(when) <= today),
		)
		.map(({ from: maker }) => ({
			maker,
			opens: maker,
			state: "confirmed" as const,
		}));
	const offered = network.suggestions
		.filter(({ to }) => practice.has(to))
		.map(({ to, via, from }) => ({
			maker: via ?? from,
			opens: to,
			state: "offered" as const,
		}));
	const known = network.edges
		.filter(
			({ kind, from, to }) =>
				kind === "knows" && (practice.has(from) || practice.has(to)),
		)
		.map(({ from, to }) => {
			const maker = practice.has(from) ? to : from;
			return { maker, opens: maker, state: "unconfirmed" as const };
		});
	const paths = new Map<string, WarmPath>();
	for (const { maker, opens, state } of [...confirmed, ...offered, ...known]) {
		const node = nodes.get(maker);
		const opened = nodes.get(opens);
		if (
			!node ||
			node.kind === "deal" ||
			!opened ||
			opened.kind === "deal" ||
			relationshipContactHeld(node, today) ||
			practice.has(maker) ||
			paths.has(node.record_id)
		)
			continue;
		paths.set(node.record_id, {
			id: node.record_id,
			name: node.name,
			state,
			href: partyMapHref(opened.record_id, opened.kind),
		});
		if (paths.size === 3) break;
	}
	return [...paths.values()];
}

export async function readOpportunityProfile(
	tx: Transaction<DB>,
	viewer: string,
	id: string,
	week: string,
	at: string,
): Promise<OpportunityProfile | null> {
	const [match] = await practices(tx, viewer, week, at, "coverage", id);
	if (!match) return null;
	const {
		identity,
		markets: _markets,
		specialties: _specialties,
		...practice
	} = match;
	const warm_paths =
		practice.contact === "do_not_contact"
			? []
			: await readOpportunityWarmPaths(tx, id, identity, at);

	const { rows: nearby } = await sql<TimingEvidence>`
		select i.id, 'nearby' as kind, i.title as text, ${date("i.detected_at")} as "on",
			i.detected_at as observed_at, i.source_name as label, i.source_url as href
		from territory_radar_item i
		join market_county mc on mc.market_id = i.market_id
		join party p on p.county_fips = mc.county_fips and p.id = ${id}::uuid
		where ${activeRadar} and i.detected_at <= ${at}::timestamptz and i.detected_at >= ${shiftDay(week, -7)}::date
			and i.id not in (select m.id from (${practiceRadar(sql.val(id))}) m)
		order by i.detected_at desc, i.id limit 5
	`.execute(tx);
	const {
		rows: [currentNeed],
	} = await sql<{ recorded: boolean }>`
		select exists (
			select from activity_about aa join activity a on a.id = aa.activity_id
			where aa.party_id = ${id}::uuid and a.kind in ('note', 'call', 'meeting')
				and a.happened_at between ${at}::timestamptz - interval '14 days' and ${at}::timestamptz
				and a.summary ~* '\\m(lender|financing)\\M'
				and a.summary ~* '\\m(expansion|relocation|opening|space)\\M'
		) as recorded
	`.execute(tx);
	const needsLender = currentNeed?.recorded === true;
	const lenderPath =
		warm_paths.length &&
		(
			await sql`select from party_role where role in ('lender', 'bank')
		and party_id = any(${warm_paths.map(({ id }) => id)}::uuid[]) limit 1`.execute(
				tx,
			)
		).rows.length;
	return {
		...practice,
		timing: {
			...practice.timing,
			evidence: [...practice.timing.evidence, ...nearby],
		},
		warm_paths,
		referral_gaps:
			needsLender && !lenderPath
				? ["No recorded lender path for this space decision"]
				: [],
	};
}

export async function readOpportunityCoverage(
	tx: Transaction<DB>,
	viewer: string,
	at: string,
	market?: string,
	specialty?: string,
): Promise<OpportunityCoverage> {
	const rows = await practices(
		tx,
		viewer,
		null,
		at,
		"coverage",
		undefined,
		market,
		specialty,
	);
	const pick = (value: string | null, filter?: string) =>
		!filter ||
		value?.toLowerCase().replace(/ county$/, "") ===
			filter
				.trim()
				.toLowerCase()
				.replace(/ county$/, "");
	const inMarket = (row: (typeof rows)[number]) =>
		[row.county, row.city, ...row.markets].some((place) => pick(place, market));
	const inSpecialty = (row: (typeof rows)[number]) =>
		[row.specialty, ...row.specialties].some((type) => pick(type, specialty));
	const selected = rows.filter((row) => inMarket(row) && inSpecialty(row));
	const today = centralDay(at);
	const { endYearTwo } = leaseDates(new Date(today));
	const upcoming = selected.filter(
		({ timing }) =>
			timing.window &&
			timing.window.through >= today &&
			timing.window.from < endYearTwo,
	);
	const unknown = rows.filter(
		(row) =>
			(!row.county && !row.city && inSpecialty(row)) ||
			(!row.specialty && inMarket(row)),
	);
	const distinct = (items: typeof rows) =>
		[
			...new Map(
				rankPractices(items, today)
					.reverse()
					.map((row) => [row.identity, row]),
			).values(),
		]
			.reverse()
			.map(
				({
					identity: _identity,
					markets: _markets,
					specialties: _specialties,
					...row
				}) => row,
			);
	return {
		known: distinct(selected),
		upcoming: distinct(upcoming),
		gaps: distinct(
			[...selected, ...unknown].filter(({ research }) => research.length),
		).map((practice) => ({ practice, missing: practice.research })),
	};
}
