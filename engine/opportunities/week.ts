import { sql, type Transaction } from "kysely";
import type {
	OpportunityCoverage,
	OpportunityPractice,
	OpportunityProfile,
	OpportunityReminder,
	OpportunityWeek,
} from "../../shared/opportunities.ts";
import { heldParties } from "../contact-holds.ts";
import { failureKind } from "../failure.ts";
import { datedPartnerSteps } from "../home-steps.ts";
import { leaseDates } from "../lead-management/classify.ts";
import { reviewVersion } from "../monday-review/read.ts";
import type { DB } from "../next-database.d.ts";
import {
	centralDay,
	confirmedLeadStep,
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
	"timing" | "changes" | "research" | "suggestion" | "href"
> & {
	identity: string;
	markets: string[];
	specialties: string[];
	evidence: TimingEvidence[];
};

const date = (expression: string) =>
	sql`(${sql.ref(expression)} at time zone 'America/Chicago')::date::text`;

async function practices(
	tx: Transaction<DB>,
	viewer: string,
	week: string | null,
	at: string,
	purpose: "week" | "coverage",
	party?: string,
) {
	const today = centralDay(at);
	const { rows } = await sql<PracticeRow>`
		select p.id, coalesce(company.name, p.name) as name, coalesce(p.city, company.city) as city,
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
			case when hold.party_id is not null then 'do_not_contact'
				when exists (select from party_email e where e.party_id = p.id
					and not exists (select from party_email other where other.party_id <> p.id and other.address = e.address)
					and (exists (select from candidate_email_check check_email
						where check_email.email = e.address and check_email.status = 'verified'
							and check_email.checked_at <= ${at}::timestamptz)
						or exists (select from activity_about aa join activity a on a.id = aa.activity_id
							where aa.party_id = p.id and a.kind in ('call', 'meeting') and a.reached
								and a.happened_at between ${at}::timestamptz - interval '90 days' and ${at}::timestamptz)))
				then 'reachable' else 'research' end as contact,
			case when ${week}::date is not null then jsonb_build_object(
				'id', mark.id, 'reviewer', reviewer.slug, 'own', coalesce(reviewer.id = ${viewer}::uuid, false),
				'version', ${reviewVersion(sql.val(week), sql`null`, sql.ref("p.id"))}) end as review,
			evidence.items as evidence
		from party p
		left join party_role lead on lead.party_id = p.id and lead.role = 'lead'
		left join client on client.party_id = p.id
		left join lateral (
			select firm.id, firm.name, firm.city, firm.county_fips from party_company pc
			join party firm on firm.id = pc.company_id and not exists (select from merged_party old where old.id = firm.id)
			where pc.person_id = p.id and (pc.started_on is null or pc.started_on <= ${today}::date)
				and (pc.ended_on is null or pc.ended_on > ${today}::date)
			order by pc.started_on desc nulls last, firm.id limit 1
		) company on true
		left join census_county county on county.county_fips = coalesce(p.county_fips, company.county_fips)
		left join lateral (
			select min(s.label) as label from party_specialty ps join specialty s on s.slug = ps.specialty
			where ps.person_id in (p.id, company.id)
		) specialty on true
		left join weekly_review mark on mark.party_id = p.id and mark.week_of = ${week}::date
		left join app_user reviewer on reviewer.id = mark.changed_by_user_id
		left join (${heldParties}) hold on hold.party_id = p.id
		cross join lateral (
			select coalesce(jsonb_agg(to_jsonb(e) order by e.on desc, e.id), '[]') as items from (
				select a.id::text, 'conversation' as kind, left(a.summary, 500) as text,
					${date("a.happened_at")} as "on", a.happened_at as observed_at,
					'Filed conversation' as label, '/leads/' || p.id || '?activity=' || a.id as href, null::jsonb as "window"
				from activity_about aa join activity a on a.id = aa.activity_id
				where aa.party_id in (p.id, company.id) and a.kind in ('call', 'meeting')
					and a.reached and a.summary is not null and a.happened_at <= ${at}::timestamptz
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
				select g.id::text, 'registry',
					case g.signal_kind when 'nppes_new_npi' then 'NPI enumerated' else g.summary end, g.signal_date::text,
					g.signal_date::timestamp at time zone 'America/Chicago', source.name, g.source_url, null
				from candidate c join candidate_signal g on g.candidate_id = c.id
				join lead_radar_source source on source.id = g.source_id
				where c.promoted_party_id = p.id and g.signal_kind in ('medicare_enrollment', 'group_reassignment', 'nppes_new_npi', 'pecos_observation', 'pecos_correction', 'enumeration', 'registry_update', 'entity_formed')
					and g.signal_date <= ${today}::date and g.source_url ~ '^https?://'
				union all
				select r.fingerprint, 'practice_change', r.title,
					(coalesce(r.stage_changed_at, r.detected_at) at time zone 'America/Chicago')::date::text,
					coalesce(r.stage_changed_at, r.detected_at), r.source_name, r.source_url, null
				from (${practiceRadar(sql.ref("p.id"))}) r
				where r.detected_at <= ${at}::timestamptz
				union all
				select en.id::text, 'response', 'Reply recorded', ${date("en.stopped_at")},
					en.stopped_at, 'Outreach record', '/leads/' || p.id, null
				from lead_sequence_enrollment en left join candidate c on c.id = en.candidate_id
				where coalesce(c.promoted_party_id, en.party_id) = p.id and en.status = 'stopped_reply'
					and en.stopped_at <= ${at}::timestamptz
			) e("id", kind, text, "on", observed_at, label, href, "window")
		) evidence
		where not exists (select from merged_party old where old.id = p.id)
			and (lead.stage is distinct from 'archived' or client.party_id is not null)
			${purpose === "week" ? sql`and lead.party_id is not null and (lead.owner_user_id is null or lead.owner_user_id = ${viewer}::uuid)` : sql`and (lead.party_id is not null or client.party_id is not null)`}
			${party ? sql`and p.id = ${party}::uuid` : sql``}
	`.execute(tx);
	return rows.map(({ evidence, ...row }) => {
		const facts = evidence.map((fact) =>
			practiceEvidence({
				...fact,
				window: fact.window ?? undefined,
			}),
		);
		const timing = evidenceTiming(facts, today);
		const changes = facts.filter(
			(fact) =>
				fact.on >= shiftDay(week ?? centralDay(at), -7) &&
				fact.on <= today &&
				["response", "practice_change", "registry", "conversation"].includes(
					fact.kind,
				),
		);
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
			href: `/leads/${row.id}`,
			timing,
			changes,
			suggestion,
			research,
		};
	});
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
				p.id in (select party_id from (${heldParties}) holds) as research_only
			${datedPartnerSteps(now)}
				and ${confirmedLeadStep} and m.waiting_reason is null
		) reminders
		where owner_party_id = ${owner}::uuid and case when early is not null then true else due_on <= ${centralDay(at)} end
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
	const { rows: warm_paths } = await sql<
		OpportunityProfile["warm_paths"][number]
	>`
		select distinct on (vendor.id) vendor.id, vendor.name, relation.state,
			'/relationships?node=party:' || ${id}::uuid as href
		from (
			select case when l.party_id in (${id}::uuid, ${identity}::uuid) then l.other_party_id else l.party_id end as vendor_id,
				case when l.kind = 'can_introduce' then 'offered' else 'unconfirmed' end as state,
				case when l.kind = 'can_introduce' then 1 else 2 end as rank
			from party_link l where (l.started_on is null or l.started_on <= ${centralDay(at)}::date)
				and (l.ended_on is null or l.ended_on > ${centralDay(at)}::date)
				and (l.other_party_id in (${id}::uuid, ${identity}::uuid)
					or (l.kind = 'knows' and l.party_id in (${id}::uuid, ${identity}::uuid)))
			union all
			select i.vendor_id, 'confirmed', 0 from introduction i
			where i.introduced_party_id in (${id}::uuid, ${identity}::uuid) and i.confirmed
				and i.introduced_on <= ${centralDay(at)}::date
		) relation
		join party vendor on vendor.id = relation.vendor_id and not exists (select from merged_party old where old.id = vendor.id)
		join party_role role on role.party_id = vendor.id and role.role = 'vendor' and role.disposition is distinct from 'avoid'
		order by vendor.id, relation.rank
	`.execute(tx);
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
		warm_paths: warm_paths
			.toSorted(
				(a, b) =>
					["confirmed", "offered", "unconfirmed"].indexOf(a.state) -
						["confirmed", "offered", "unconfirmed"].indexOf(b.state) ||
					a.name.localeCompare(b.name),
			)
			.slice(0, 3),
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
