import { type Expression, sql } from "kysely";

type Entry = {
	id: string;
	kind: string;
	when: string;
	summary: string;
	detail: string | null;
};

type Introduction = {
	id: string;
	kind: string;
	from_name: string;
	to_name: string;
	note: string | null;
	occurred_at: string | null;
	via_party: string | null;
};

// A vendor's deals and contact, as `json_build_object` printed them.
export type TrackRecordFacts = {
	coverage_verified_at: string | null;
	deals_referred: number;
	deals_worked: number;
	won: number;
	lost: number;
	first_worked_at: string | null;
	last_contacted_at: string | null;
	last_contact_note: string | null;
	override: {
		tier: "Trial" | "Established" | "Proven";
		reason: string;
		recorded_by: string;
		recorded_at: string;
	} | null;
	recent_entries: Entry[];
	introductions: Introduction[];
};

// The one party-to-deal rule, shared with the Relationships map: evidence on
// the party's live vendor rows, plus the referrals it is credited with, on
// deals whose client is live. A referral date is UTC midnight in any zone.
export const associations = sql`(select e.party_id, e.deal_id, e.role, e.occurred_at, e.detail,
		d.outcome
	from (select ev.party_id, x.deal_id, x.role, x.occurred_at, x.evidence_ref as detail
			from vendor ev
			cross join lateral jsonb_to_recordset(coalesce(ev.deal_evidence, '[]'))
				as x(deal_id uuid, role text, occurred_at timestamptz, evidence_ref text)
			where ev.merged_into is null
		union all
		select r.referred_by, r.deal_id, 'referred',
			coalesce(r.occurred_on::timestamp at time zone 'UTC', r.created_at), r.note
		from party_link_deal r) e
	join deal d on d.id = e.deal_id
	join client dc on dc.id = d.client_id and dc.merged_into is null
	join party dp on dp.id = dc.party_id and dp.merged_into is null and dp.deleted_at is null)`;

const contacts = sql`a.vendor_id = v.id and a.kind in ('call', 'email_out', 'email_in', 'meeting', 'text')`;

// Join it laterally beside the vendor `v`. Coverage holds only while every
// live vendor row of the party is verified. Ties left unordered by the old
// read fall back to the id, highest first.
export const trackRecordFacts = sql<{
	last_deal_at: string | null;
	facts: TrackRecordFacts;
}>`(select max(e.occurred_at) as last_deal_at, json_build_object(
	'coverage_verified_at', max(c.oldest),
	'deals_referred', count(distinct e.deal_id) filter (where e.role = 'referred'),
	'deals_worked', count(distinct e.deal_id) filter (where e.role = 'worked'),
	'won', count(distinct e.deal_id) filter (where e.role = 'worked' and e.outcome = 'won'),
	'lost', count(distinct e.deal_id) filter (where e.role = 'worked' and e.outcome = 'lost'),
	'first_worked_at', min(e.occurred_at) filter (where e.role = 'worked'),
	'last_contacted_at', (select max(a.occurred_at) from activity a where ${contacts}),
	'last_contact_note', (select a.summary from activity a where ${contacts}
		order by a.occurred_at desc, a.id desc limit 1),
	'override', v.trust_override,
	'recent_entries', (select coalesce(json_agg(t.entry order by t.occurred_at desc, t.id desc), '[]')
		from (select a.occurred_at, a.id, json_build_object('id', a.id, 'kind', a.kind,
				'when', a.occurred_at, 'summary', a.summary, 'detail', a.detail) as entry
			from activity a where a.vendor_id = v.id
			order by a.occurred_at desc, a.id desc limit 20) t),
	'introductions', (select coalesce(json_agg(json_build_object('id', l.id, 'kind', l.kind,
			'from_name', fp.name, 'to_name', tp.name, 'note', l.note,
			'occurred_at', l.occurred_on, 'via_party', l.via_party) order by l.created_at desc, l.id desc), '[]')
		from party_link l
		join party fp on fp.id = l.from_party and fp.merged_into is null and fp.deleted_at is null
		join party tp on tp.id = l.to_party and tp.merged_into is null and tp.deleted_at is null
		left join party bp on bp.id = l.via_party
		where v.party_id in (l.from_party, l.to_party, l.via_party)
			and l.kind in ('intro', 'intro_received', 'introduced', 'can_introduce', 'intro_requested')
			and (l.via_party is null or (bp.merged_into is null and bp.deleted_at is null)))
) as facts
from (select case when bool_and(s.deal_history_verified_at is not null)
		then min(s.deal_history_verified_at) end as oldest
	from vendor s where s.party_id = v.party_id and s.merged_into is null) c
left join ${associations} e on e.party_id = v.party_id)`;

// A deal_party role `r` puts its party on the deal as a vendor, in a category or none.
export const isVendorRole = sql<boolean>`'vendor' in (r.slug, r.category_of)`;

export const nextVendorActivity = sql`(a.from_party_id = p.id or exists (
	select from activity_about aa where aa.activity_id = a.id and aa.party_id = p.id))`;

const contactKinds = sql`('email', 'call', 'meeting')`;

export function nextVendorActivityFacts(
	parties: Expression<{ id: string }>,
	history: boolean,
) {
	return sql<{
		party_id: string;
		happened_at: string | null;
		last_contacted_at: string | null;
		last_touch: string | null;
		note: string | null;
		entries: Entry[];
	}>`(with attribution as (
		select p.id as party_id, a.id, false as filed
		from ${parties} p join activity a on a.from_party_id = p.id
		union all
		select p.id, aa.activity_id, true
		from ${parties} p join activity_about aa on aa.party_id = p.id
	), candidates as (
		select party_id, id, bool_or(filed) as filed
		from attribution group by party_id, id
	), ranked as (
		select c.party_id, a.id, a.kind, a.happened_at, a.summary,
			max(a.happened_at) filter (where c.filed and a.kind in ${contactKinds})
				over (partition by c.party_id) as filed_contact_at,
			case when a.kind in ${contactKinds} then row_number() over (
				partition by c.party_id, (a.kind in ${contactKinds})
				order by a.happened_at desc, a.id desc
			) end as contact_rank,
			${history ? sql`row_number() over (partition by c.party_id order by a.happened_at desc, a.id desc)` : sql`null::bigint`}
				as recent_rank
		from candidates c join activity a on a.id = c.id
		where ${history} or a.kind in ${contactKinds}
	)
	select a.party_id,
		max(a.filed_contact_at) as happened_at,
		max(a.happened_at) filter (where a.contact_rank = 1) as last_contacted_at,
		(max(a.happened_at) filter (where a.contact_rank = 1) at time zone 'America/Chicago')::date as last_touch,
		max(coalesce(nullif(a.summary, ''), e.subject)) filter (where a.contact_rank = 1) as note,
		coalesce(json_agg(json_build_object('id', a.id, 'kind', a.kind, 'when', a.happened_at,
			'summary', coalesce(nullif(a.summary, ''), e.subject, initcap(a.kind)), 'detail', null)
			order by a.recent_rank) filter (where a.recent_rank <= 20), '[]') as entries
	from ranked a
	left join email e on e.activity_id = a.id
	where a.contact_rank = 1 or a.recent_rank <= 20
	group by a.party_id)`;
}

// The audit insert distinguishes native participation from the copy’s vendor update timestamp.
export const nextVendorWork = sql<{
	first_worked_at: string | null;
	last_worked_at: string | null;
}>`(
	select min(dp.created_at) as first_worked_at, max(dp.created_at) as last_worked_at
	from deal_party dp join role r on r.slug = dp.role
	where dp.party_id = p.id and ${isVendorRole}
		and exists (select from change c where c.table_name = 'deal_party' and c.action = 'insert'
			and c.record = jsonb_build_object('deal_id', dp.deal_id, 'party_id', dp.party_id, 'role', dp.role)
			and c.changed_by_job is distinct from 'old_system' and (c.new_value->>'created_at')::timestamptz = dp.created_at)
)`;

export const nextVendorLastDeal = sql<string | null>`greatest(
	work.last_worked_at,
	(select max(i.introduced_on::timestamp at time zone 'UTC')
		from introduction i where i.vendor_id = p.id and i.made_by = 'vendor' and i.deal_id is not null)
)`;

// The grouped vendor_track_record view can read phases before narrowing to a party.
export const nextVendorDealCounts = sql<{
	deals_worked: number;
	deals_closed: number;
	deals_dead: number;
}>`(
	select count(*)::int as deals_worked,
		(count(*) filter (where latest.phase = 'closed'))::int as deals_closed,
		(count(*) filter (where latest.phase = 'dead'))::int as deals_dead
	from (select distinct dp.deal_id from deal_party dp join role r on r.slug = dp.role
		where dp.party_id = p.id and ${isVendorRole}) worked
	left join lateral (
		select c.phase from deal_phase_change c where c.deal_id = worked.deal_id
		order by c.happened_at desc limit 1
	) latest on true
)`;

export const nextTrackRecordFacts = sql<TrackRecordFacts>`json_build_object(
		'coverage_verified_at', null,
		'deals_referred', (select count(distinct i.deal_id)::int from introduction i
			where i.confirmed and i.vendor_id = p.id and i.made_by = 'vendor'),
		'deals_worked', counts.deals_worked,
		'won', counts.deals_closed,
		'lost', counts.deals_dead,
		'first_worked_at', work.first_worked_at,
		'last_contacted_at', contact.last_contacted_at,
		'last_contact_note', contact.note,
		'override', null,
		'recent_entries', coalesce(contact.entries, '[]'),
		'introductions', (select coalesce(jsonb_agg(to_jsonb(x) - 'created_at' order by x.created_at desc, x.id desc), '[]')
			from (select i.id, 'introduced'::text as kind,
					case when i.made_by = 'vendor' then vp.name else ip.name end as from_name,
					case when i.made_by = 'vendor' then ip.name else vp.name end as to_name,
					i.note, i.introduced_on as occurred_at,
					coalesce(i.introduced_by_user_id, i.vendor_id)::text as via_party, i.created_at
				from introduction i
				join party vp on vp.id = i.vendor_id
				join party ip on ip.id = i.introduced_party_id
				where p.id in (i.vendor_id, i.introduced_party_id)
				union all
				select l.id, 'can_introduce'::text as kind, fp.name, tp.name,
					l.note, l.started_on, null::text, l.created_at
				from party_link l
				join party fp on fp.id = l.party_id
				join party tp on tp.id = l.other_party_id
				where l.kind = 'can_introduce' and p.id in (l.party_id, l.other_party_id)
					and (l.ended_on is null or l.ended_on >= (now() at time zone 'America/Chicago')::date)) x)
	)`;

const DAY_MS = 86_400_000;
const YEAR_MS = 365.25 * DAY_MS;
const TIERS = [
	{ tier: "Proven", years: 2, worked: 8, rate: 0.7, days: 180 },
	{ tier: "Established", years: 1, worked: 3, rate: 0.5, days: 365 },
] as const;
const INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(?:Z|[+-]\d{2}:\d{2})$/;

// In microseconds: coverage recorded later in the clock's millisecond is
// still in the future. Infinite and BC times are no coverage.
function microseconds(value: string | null) {
	const match = value && INSTANT.exec(value);
	if (!match) return null;
	const micros = (match[1] ?? "").padEnd(6, "0").slice(3);
	return BigInt(Date.parse(value)) * 1000n + BigInt(micros);
}

// The SQL's counts are whole and won plus lost never exceeds worked, so the
// old checks on them cannot fail.
export function rateTrackRecord(facts: TrackRecordFacts, now: number) {
	const coverage = microseconds(facts.coverage_verified_at);
	if (coverage === null || coverage > BigInt(now) * 1000n)
		return {
			...facts,
			computed_tier: "Unrated",
			deals_worked: null,
			deals_referred: null,
			won: null,
			lost: null,
			win_rate: null,
			formula_version: "vendor-trust.v1",
		} as const;
	return rateNextTrackRecord(facts, now);
}

export function rateNextTrackRecord(facts: TrackRecordFacts, now: number) {
	const years = facts.first_worked_at
		? (now - Date.parse(facts.first_worked_at)) / YEAR_MS
		: 0;
	const days = facts.last_contacted_at
		? (now - Date.parse(facts.last_contacted_at)) / DAY_MS
		: Number.POSITIVE_INFINITY;
	const resolved = facts.won + facts.lost;
	const win_rate = resolved ? facts.won / resolved : null;
	const earned = TIERS.find(
		(t) =>
			years >= t.years &&
			facts.deals_worked >= t.worked &&
			win_rate !== null &&
			win_rate >= t.rate &&
			days >= 0 &&
			days <= t.days,
	);
	return {
		...facts,
		computed_tier: earned?.tier ?? "Trial",
		win_rate,
		formula_version: "vendor-trust.v1",
	} as const;
}
