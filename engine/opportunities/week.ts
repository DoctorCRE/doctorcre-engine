import { type RawBuilder, sql, type Transaction } from "kysely";
import type {
	OpportunityCoverage,
	OpportunityPractice,
	OpportunityProfile,
	OpportunityReminder,
	OpportunityWeek,
} from "../../shared/opportunities.ts";
import { heldParties, practiceContactHeld } from "../contact-holds.ts";
import { failureKind } from "../failure.ts";
import { datedPartnerSteps, visibleLeadReminder } from "../home-steps.ts";
import { leaseDates } from "../lead-management/classify.ts";
import { reviewVersion } from "../monday-review/read.ts";
import type { DB } from "../next-database.d.ts";
import { clearedCandidate } from "../prospect-eligibility.ts";
import {
	projectNetwork,
	relationshipContactHeld,
} from "../relationships/network.ts";
import { readSharedNextNetwork } from "../relationships/next-network.ts";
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
		and ((check_email.status = 'verified' and check_email.checked_at <= ${at}::timestamptz)
			or exists (select from activity_about aa join activity a on a.id = aa.activity_id
				where aa.party_id = ${party} and (a.kind = 'meeting' or (a.kind = 'call' and a.reached))
					and a.happened_at between ${at}::timestamptz - interval '90 days' and ${at}::timestamptz)))`;

const registrySignals = (
	subject: RawBuilder<unknown>,
	today: RawBuilder<unknown>,
) => sql`
	select distinct on (g.candidate_id, g.source_id, g.signal_kind, g.summary, g.source_url, g.payload)
		g.id::text, 'registry',
		case g.signal_kind when 'nppes_new_npi' then 'NPI enumerated' else g.summary end, g.signal_date::text,
		g.signal_date::timestamp at time zone 'America/Chicago', source.name, g.source_url, null::jsonb
	from candidate_signal g
	join lead_radar_source source on source.id = g.source_id
	where g.candidate_id = any(array(select source_candidate.id from candidate source_candidate where ${subject}))
		and g.signal_kind in ('medicare_enrollment', 'group_reassignment', 'nppes_new_npi', 'pecos_observation', 'pecos_correction', 'enumeration', 'registry_update', 'entity_formed')
		and g.signal_date <= ${today}::date and g.source_url ~ '^https?://'
	order by g.candidate_id, g.source_id, g.signal_kind, g.summary, g.source_url, g.payload, g.signal_date, g.id`;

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

const PRACTICE_BATCH = 500;

type PracticeScope = {
	viewer: string;
	week: string | null;
	at: string;
	purpose: "week" | "coverage";
	party?: string | undefined;
};

async function readPracticeBatch(
	tx: Transaction<DB>,
	{ viewer, week, at, purpose, party }: PracticeScope,
	after: string | null,
) {
	const today = centralDay(at);
	const { rows } = await sql<PracticeRow>`
		select p.id, coalesce(company.name, p.name) as name, coalesce(p.city, company.city) as city,
			record.href,
			coalesce(company.id, p.id) as identity,
			array(select m.name from market m where exists (
				select from market_city mc where mc.market_id = m.id
					and lower(mc.city) in (lower(p.city), lower(company.city))
			) or exists (
				select from market_county mc where mc.market_id = m.id
					and mc.county_fips in (p.county_fips, company.county_fips)
			)) as markets,
			array(select distinct s.label from party_specialty ps join specialty s on s.slug = ps.specialty
				where ps.person_id in (p.id, company.id)) as specialties,
			county.name as county, coalesce(specialty.label, (select min(c.vertical) from candidate c where c.promoted_party_id = p.id and c.vertical <> 'other')) as specialty,
			case when ${practiceContactHeld(sql.ref("p.id"))} then 'do_not_contact'
				when ${reachablePracticeEmail(sql.ref("p.id"), at)} then 'reachable'
				else 'research' end as contact,
			case when ${week}::date is not null then jsonb_build_object(
				'id', mark.id, 'reviewer', reviewer.slug, 'own', coalesce(reviewer.id = ${viewer}::uuid, false),
				'version', ${reviewVersion(sql.val(week), sql`null`, sql.ref("p.id"))}) end as review,
			evidence.items as evidence
		from party p
		left join party_role lead on lead.party_id = p.id and lead.role = 'lead'
		left join client on client.party_id = p.id
		cross join lateral (select case when lead.party_id is not null and lead.stage <> 'archived'
			then '/leads/' || p.id else '/clients?record=' || p.id end as href) record
		left join lateral (${activePracticeCompany(sql.ref("p.id"), sql.val(today))}) company on true
		left join census_county county on county.county_fips = coalesce(p.county_fips, company.county_fips)
		left join lateral (
			select min(s.label) as label from party_specialty ps join specialty s on s.slug = ps.specialty
			where ps.person_id in (p.id, company.id)
		) specialty on true
		left join weekly_review mark on mark.party_id = p.id and mark.week_of = ${week}::date
		left join app_user reviewer on reviewer.id = mark.changed_by_user_id
		cross join lateral (
			select coalesce(jsonb_agg(to_jsonb(e) order by e.on desc, e.id), '[]') as items
			from ${practiceEvidenceRows(sql.val(at), sql.val(today))}
		) evidence
		where not exists (select from merged_party old where old.id = p.id)
			and (${after}::uuid is null or p.id > ${after}::uuid)
			and (lead.stage is distinct from 'archived' or client.party_id is not null)
			${purpose === "week" ? sql`and lead.party_id is not null and (lead.owner_user_id is null or lead.owner_user_id = ${viewer}::uuid)` : sql`and (lead.party_id is not null or client.party_id is not null)`}
			${party ? sql`and p.id = ${party}::uuid` : sql``}
			${
				purpose === "coverage"
					? sql`
			union all
			select c.id, c.name, c.city, '/leads/' || c.id, c.id,
				array(select m.name from market m where exists (
					select from market_city mc where mc.market_id = m.id and lower(mc.city) = lower(c.city)
				) or exists (
					select from market_county mc join census_county county on county.county_fips = mc.county_fips
					where mc.market_id = m.id and county.state = c.state
						and lower(regexp_replace(county.name, ' County$', '')) = lower(regexp_replace(c.county, ' County$', '', 'i'))
				)),
				array_remove(array[nullif(c.vertical, 'other')], null), c.county,
				coalesce(specialty.label, nullif(c.vertical, 'other')), 'research', null, evidence.items
			from candidate c left join specialty on specialty.slug = c.vertical
			cross join lateral (
				select coalesce(jsonb_agg(to_jsonb(e) order by e.on desc, e.id), '[]') as items from (
					select 'estimate:' || c.id, 'estimate', 'Estimated lease date; verify the exact date',
						${date("c.changed_at")}, c.changed_at, c.lease_estimate_source, '/leads/' || c.id,
						jsonb_build_object('from', c.estimated_lease_on, 'through', c.estimated_lease_on,
							'label', to_char(c.estimated_lease_on, 'FMMonth YYYY') || ' estimate')
					where c.estimated_lease_on is not null and c.changed_at <= ${at}::timestamptz
					union all
					(${registrySignals(sql`source_candidate.id = c.id`, sql.val(today))})
				) e(id, kind, text, "on", observed_at, label, href, "window")
			) evidence
			where c.status = 'unreviewed' and ${clearedCandidate}
				and (${after}::uuid is null or c.id > ${after}::uuid)
				${party ? sql`and c.id = ${party}::uuid` : sql``}
			`
					: sql``
			}
		order by id limit ${PRACTICE_BATCH}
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
) {
	const today = centralDay(at);
	const rows: PracticeRow[] = [];
	let after: string | null = null;
	while (true) {
		const batch = await readPracticeBatch(
			tx,
			{ viewer, week, at, purpose, party },
			after,
		);
		rows.push(...batch);
		after = batch.at(-1)?.id ?? null;
		if (!after || batch.length < PRACTICE_BATCH) break;
	}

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
			...(timing.band === "unknown" ? ["Decision window"] : []),
			...(timing.band === "possible" ? ["Confirm decision timing"] : []),
			...(!row.county && !row.city ? ["Recorded location"] : []),
			...(!row.specialty ? ["Specialty"] : []),
		];
		const expanded = facts.some((fact) => fact.kind === "practice_change");
		const suggestion = expanded
			? ({
					deliverable: "Second-location comparison",
					reason:
						"A recorded new location supports comparing space and occupancy costs.",
				} as const)
			: timing.window
				? ({
						deliverable: "Lease timeline audit",
						reason: "A recorded lease window gives the audit a starting point.",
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
	const ranked = await section("practices", () =>
		practices(tx, viewer, week, at, "week"),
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
	return {
		contract: "opportunity-week.v1",
		week_of: week,
		practices: rankPractices(ranked, centralDay(at)).map(
			({ identity: _identity, ...row }) => row,
		),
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
	canReviewIntroduction: boolean,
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
			state: "confirmed" as const,
			href: `/relationships?node=${maker}`,
		}));
	const offered = network.suggestions
		.filter(({ to }) => practice.has(to))
		.map(({ id: offer, to, via, from }) => {
			const href = `/relationships?node=${to}`;
			return {
				maker: via ?? from,
				state: "offered" as const,
				href: canReviewIntroduction
					? `${href}&review=${encodeURIComponent(offer)}`
					: href,
			};
		});
	const known = network.edges
		.filter(
			({ kind, from, to }) =>
				kind === "knows" && (practice.has(from) || practice.has(to)),
		)
		.map(({ from, to }) => {
			const maker = practice.has(from) ? to : from;
			return {
				maker,
				state: "unconfirmed" as const,
				href: `/relationships?node=${maker}`,
			};
		});
	const paths = new Map<string, WarmPath>();
	for (const { maker, ...path } of [...confirmed, ...offered, ...known]) {
		const node = nodes.get(maker);
		if (
			!node ||
			node.kind === "deal" ||
			relationshipContactHeld(node, today) ||
			practice.has(maker) ||
			paths.has(node.record_id)
		)
			continue;
		paths.set(node.record_id, { id: node.record_id, name: node.name, ...path });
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
	canReviewIntroduction = false,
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
			: await readOpportunityWarmPaths(
					tx,
					id,
					identity,
					at,
					canReviewIntroduction,
				);

	const { rows: nearby } = await sql<TimingEvidence>`
		select r.id, 'nearby' as kind, r.title as text, ${date("r.detected_at")} as "on",
			r.detected_at as observed_at, r.source_name as label, r.source_url as href
		from territory_radar_item r
		join market_county mc on mc.market_id = r.market_id
		join party p on p.county_fips = mc.county_fips and p.id = ${id}::uuid
		where r.detected_at <= ${at}::timestamptz and r.detected_at >= ${shiftDay(week, -7)}::date
			and r.id not in (select m.id from (${practiceRadar(sql.val(id))}) m)
		order by r.detected_at desc, r.id limit 5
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
	const rows = await practices(tx, viewer, null, at, "coverage");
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
