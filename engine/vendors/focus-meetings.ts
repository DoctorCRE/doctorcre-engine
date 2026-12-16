import { type RawBuilder, sql, type Transaction } from "kysely";
import type {
	FocusDraft,
	FocusMeeting,
	FocusPage,
	Meeting,
	MeetingCollision,
	MeetingSlot,
	MeetingTouch,
} from "../../shared/vendor-focus.ts";
import {
	focusAgenda,
	focusDay,
	focusMeetingSlot,
} from "../calendar/scheduling.ts";
import { attempt } from "../calendar/snapshot.ts";
import { isCalendarDate } from "../calendar-date.ts";
import { contactHolds } from "../contact-holds.ts";
import { selectOpenDeals } from "../deals/next-read.ts";
import { chicagoDay } from "../leads/follow-up-reads.ts";
import { DEFAULT_CADENCE } from "../leads/quiet-follow-ups.ts";
import type { DB, JsonObject } from "../next-database.d.ts";
import { sortedHash } from "../save.ts";
import { UUID } from "../uuid.ts";
import { meetingCandidateSource, reachableMeetingContact } from "./meetings.ts";
import {
	affiliationOn,
	agendaReader,
	focusVendorVisits,
	readFocusAgendas,
	uniqueAddressOwner,
} from "./meetings-calendar.ts";
import { meetingPlan } from "./meetings-planning.ts";

const automated =
	"^(no-reply|noreply|do-not-reply|donotreply|postmaster|mailer-daemon|bounce|notifications)([+._-]|@)";

const focusContacts = sql`(
	select person.id, person.name, coalesce(affiliation.company_id, firm.id) as firm_id
	from (
		select p.id as person_id where p.kind = 'person'
		union all
		select distinct person_id from affiliations where p.kind = 'company' and company_id = p.id
	) member
	join party person on person.id = member.person_id
	left join unambiguous_firm affiliation on affiliation.person_id = person.id
	left join party firm on p.kind = 'company' and firm.id = p.id
	where (affiliation.company_id is null or firm.id is null or affiliation.company_id = firm.id)
		and not exists (
			select from affiliations a where a.person_id = person.id and affiliation.company_id is null
		)
)`;

function focusContactSets(day: string) {
	return sql`
		affiliations as materialized (
			select pc.person_id, pc.company_id from party_company pc where ${affiliationOn(sql`${day}::date`)}
		),
		unambiguous_firm as (
			select person_id, min(company_id::text)::uuid as company_id from affiliations
			group by person_id having count(distinct company_id) = 1
		),
		firm_members as (
			select company_id, array_agg(person_id) as person_ids from unambiguous_firm group by company_id
		),
		holds as materialized (
			${contactHolds}
			union all select h.party_id, e.address::text
			from do_not_contact h left join party_email e using (party_id)
			where h.until_date is null or h.until_date >= ${day}::date
		)`;
}

const preferredAddress = sql`(
	select e.id, e.address, e.changed_at, e.label, e.is_primary,
		case when e.label = 'work' then 1 - e.is_primary::int else 2 end as preference
	from party_email e
	where e.party_id = c.id and e.address !~* ${automated}
		and ${uniqueAddressOwner(sql.ref("e.address"), sql.ref("e.party_id"))}
		and not exists (select from holds h where h.address = e.address)
	order by preference, e.address collate "C" limit 1
)`;

const vendorPartyIds = sql`(array[p.id, c.id, c.firm_id] || members.person_ids)`;

function contactTouch(owner: RawBuilder<unknown>, now: Date) {
	const on = chicagoDay(sql.ref("a.happened_at"));
	return sql`
		select a.id, a.kind, ${on}::text as "on", a.happened_at, a.changed_at,
			case a.kind
				when 'meeting' then coalesce(a.calendar_review_user_id, a.changed_by_user_id) = ${owner}::uuid
				when 'call' then coalesce(a.call_owner_user_id, a.changed_by_user_id) = ${owner}::uuid
				when 'email' then a.changed_by_user_id = ${owner}::uuid or (
					e.sender in (select address from participant_addresses)
					or exists (select from email_recipient r join participant_addresses p using (address)
						where r.activity_id = a.id)
				)
			end as owned
		from activity a left join email e on e.activity_id = a.id
		where a.happened_at <= ${now}::timestamptz
			and a.changed_by_job is distinct from 'lead_outreach'
			and a.kind in ('email', 'call', 'meeting')
			and a.id = any(array(select link.activity_id from activity_about link
				where link.party_id = any(${vendorPartyIds})))
			and case when a.kind = 'email' then exists (
				select from email_mailbox m where m.activity_id = a.id and m.user_id = ${owner}
			) else true end`;
}

function vendorCoverage(day: string) {
	return sql`
		with covered as (
			select pt.id, t.id as territory_id, t.name, pt.changed_at
			from party_territory pt join territory t on t.id = pt.territory_id
			where pt.party_id = v.vendor_id and (pt.started_on is null or pt.started_on <= ${day}::date)
				and (pt.ended_on is null or pt.ended_on >= ${day}::date)
		), pieces as (
			select piece.market_id, piece.state_fips from covered c
			join territory_piece piece on piece.territory_id = c.territory_id
		)
		select coalesce((select jsonb_agg(c order by c.territory_id, c.id) from covered c), '[]') as territories,
			array(select distinct name from covered order by name) as names,
			array(
				select distinct m.id from market m join pieces piece
				on piece.market_id = m.id or exists (
					select from market_county mc where mc.market_id = m.id
						and left(mc.county_fips, 2) = piece.state_fips
				) order by m.id
			) as market_ids`;
}

type Touch = MeetingTouch & {
	id: string;
	happened_at: string;
	changed_at: string;
};
type VendorContact = {
	vendor_id: string;
	vendor_name: string;
	firm_id: string | null;
	contact_id: string;
	contact_name: string;
	address: string;
	address_id: string;
	preference: number;
	created_on: string;
	role_revision: string;
	contact_facts: JsonObject;
	want_to_meet: boolean;
	relationship_level: number | null;
	latest: Touch | null;
	owner_touch: Touch | null;
	owner_met: boolean;
};

function vendorContacts(day: string, now: Date) {
	return sql`
		select p.id as vendor_id, p.name as vendor_name, p.kind as vendor_kind,
			c.firm_id, c.id as contact_id, c.name as contact_name,
			${vendorPartyIds} as party_ids,
			address.id as address_id, address.address, address.preference,
			${chicagoDay(sql.ref("pr.created_at"))}::text as created_on,
			pr.owner_user_id, pr.is_target as want_to_meet, pr.relationship_level, pr.changed_at::text as role_revision,
			jsonb_build_object('email_revision', address.changed_at, 'label', address.label,
				'primary', address.is_primary,
				'firm_links', (select jsonb_agg(jsonb_build_array(pc.id, pc.changed_at) order by pc.id)
					from party_company pc where pc.person_id = c.id and pc.company_id = c.firm_id
						and ${affiliationOn(sql`${day}::date`)})) as contact_facts,
			touch.latest, touch.owner_touch, touch.owner_met
		${meetingCandidateSource(focusContacts)}
		join lateral ${preferredAddress} address on true
		left join firm_members members on members.company_id = c.firm_id
		cross join lateral (
			with participant_addresses as (
				select e.address from party_email e where ${uniqueAddressOwner(sql.ref("e.address"), sql.ref("e.party_id"))}
					and (e.party_id = c.id or e.party_id = any(members.person_ids))
			), touches as materialized (${contactTouch(sql.ref("pr.owner_user_id"), now)})
			select (select to_jsonb(t) - 'owned' from touches t order by happened_at desc, id desc limit 1) as latest,
				(select to_jsonb(t) - 'owned' from touches t where owned order by happened_at desc, id desc limit 1) as owner_touch,
				exists (select from touches where owned and kind = 'meeting') as owner_met
		) touch
		where pr.role = 'vendor' and pr.disposition is null
			and ${reachableMeetingContact(sql.ref("address.address"))}
			and not exists (select from app_user u where u.is_account_partner and u.id in (p.id, c.id))
			and not exists (select from holds h where h.party_id in (p.id, c.id, c.firm_id))
			and not exists (select from party_role r where r.role = 'vendor'
				and r.party_id in (c.id, c.firm_id) and r.disposition in ('parked', 'avoid'))`;
}

const vendorDetails = (day: string) => sql`
	select v.*, coverage.territories, coverage.market_ids, coverage.names as coverage_names,
		array(select r.slug from party_role pr join role r on r.slug = pr.role
			where pr.party_id = v.vendor_id and r.category_of = 'vendor' order by r.slug) as services
	from vendor_contacts v cross join lateral (${vendorCoverage(day)}) coverage`;

type VendorDetails = VendorContact & {
	territories: JsonObject[];
	market_ids: string[];
	coverage_names: string[];
	services: string[];
};

// Introductions can use the same verified endpoints and dated service coverage.
export function focusVendorContacts(
	owner: string,
	now: Date,
	{ minLevel }: { minLevel?: number } = {},
) {
	const day = focusDay(now);
	return sql<VendorDetails>`with ${focusContactSets(day)},
		vendor_contacts as (
			select distinct on (coalesce(firm_id, vendor_id)) * from (${vendorContacts(day, now)}) contacts
			where contacts.owner_user_id = ${owner}::uuid and contacts.owner_user_id = ${agendaReader}
				${minLevel === undefined ? sql`` : sql`and contacts.relationship_level >= ${minLevel}`}
			order by coalesce(firm_id, vendor_id), (vendor_kind = 'company') desc, preference, vendor_id, contact_id
		)
		${vendorDetails(day)}`;
}

type Rank = [number, number, number, number, string, string, string];
const rank = sql`collision, want_rank, opportunity_rank, level_rank, anchor, vendor_id, contact_id`;
const FIRST: Rank = [
	-1,
	0,
	0,
	0,
	"0001-01-01",
	"00000000-0000-0000-0000-000000000000",
	"00000000-0000-0000-0000-000000000000",
];
const PAGE_SIZE = 3;

export function parseMeetingCursor(
	cursor: string | undefined,
	day: string,
): Rank | null {
	if (cursor === undefined) return FIRST;
	if (cursor.length > 512) return null;
	try {
		const value: unknown = JSON.parse(atob(cursor));
		if (!Array.isArray(value) || value.length !== 9) return null;
		const [
			kind,
			date,
			collision,
			want,
			opportunity,
			level,
			anchor,
			vendor,
			contact,
		] = value;
		if (
			kind !== "vendor_meeting" ||
			date !== day ||
			![0, 1, 2].includes(collision) ||
			![0, 1].includes(want) ||
			![0, 1].includes(opportunity) ||
			![0, 1, 2, 3, 4].includes(level) ||
			!isCalendarDate(anchor) ||
			typeof vendor !== "string" ||
			!UUID.test(vendor) ||
			typeof contact !== "string" ||
			!UUID.test(contact)
		)
			return null;
		return [collision, want, opportunity, level, anchor, vendor, contact];
	} catch (error) {
		if (
			error instanceof SyntaxError ||
			(error instanceof DOMException && error.name === "InvalidCharacterError")
		)
			return null;
		throw error;
	}
}

type RankedVendor = VendorDetails & {
	collision: 0 | 1 | 2;
	collision_evidence: JsonObject | null;
	other: MeetingCollision;
	opportunity_id: string | null;
	rank: Rank;
};
type FocusOptions = {
	after?: string;
	excludedVendorIds?: readonly string[];
	cleared?: readonly Meeting[];
};
type MeetingQuery = {
	owner: string;
	peer: string | null;
	day: string;
	now: Date;
	excludedVendorIds: readonly string[];
};

function meetingCandidates(
	db: Transaction<DB>,
	{ owner, peer, now, day, excludedVendorIds }: MeetingQuery,
	after: Rank,
	targets?: readonly Meeting[],
	extraRows = 0,
) {
	const users = peer === null ? [owner] : [owner, peer];
	const openDeals = selectOpenDeals(db, { activeOnly: true })
		.where("d.owner_user_id", "=", owner)
		.select("d.id");
	const metOn = chicagoDay(sql.ref("a.happened_at"));
	const selection = targets
		? sql`where exists (
			select from unnest(${targets.map((t) => t.vendor_id)}::uuid[],
				${targets.map((t) => t.contact_id)}::uuid[]) as target(vendor_id, contact_id)
			left join merged_party v on v.id = target.vendor_id
			left join merged_party c on c.id = target.contact_id
			where ranked.vendor_id = coalesce(v.survivor_id, target.vendor_id)
				and ranked.contact_id = coalesce(c.survivor_id, target.contact_id)
		)`
		: sql`where (${rank}) > (${after[0]}::int, ${after[1]}::int, ${after[2]}::int,
			${after[3]}::int, ${after[4]}::date, ${after[5]}::uuid, ${after[6]}::uuid)
			order by ${rank} limit ${PAGE_SIZE + 1 + extraRows}`;
	return sql<RankedVendor>`
		with ${focusContactSets(day)}, contacts as (
			select * from (${vendorContacts(day, now)}) contacts where contacts.owner_user_id = ${owner}::uuid
		),
		visits as materialized (${focusVendorVisits(users, now, day, owner)}),
		excluded as (
			select coalesce(m.survivor_id, x.id) as id from unnest(${excludedVendorIds}::uuid[]) x(id)
			left join merged_party m on m.id = x.id
		),
		opportunities as materialized (
			select distinct on (dp.party_id) dp.party_id, dp.deal_id from deal_party dp
			join role r on r.slug = dp.role
			where (r.slug = 'vendor' or r.category_of = 'vendor') and dp.deal_id in (${openDeals})
			order by dp.party_id, dp.deal_id
		),
		due as (
			select v.*, coalesce(v.owner_touch ->> 'on', v.created_on)::date as anchor
			from contacts v
			where not exists (select from excluded x where x.id in (v.vendor_id, v.firm_id))
				and not exists (select from visits b where (b.user_id = ${owner}::uuid or b.joint)
					and b.vendor_id in (v.vendor_id, v.contact_id, v.firm_id))
				and not exists (select from next_step s where s.status = 'open'
					and s.party_id in (v.vendor_id, v.contact_id, v.firm_id))
				and (coalesce((v.owner_touch ->> 'on')::date, v.created_on::date) <= ${day}::date - ${DEFAULT_CADENCE.vendor_days}::int
					or (v.want_to_meet and not v.owner_met
						and (v.owner_touch is null or (v.owner_touch ->> 'on')::date <= ${day}::date - 30)))
		), firms as (
			select distinct on (coalesce(firm_id, vendor_id)) * from due
			order by coalesce(firm_id, vendor_id), (vendor_kind = 'company') desc,
				preference, contact_id, address collate "C"
		), ranked as (
			select v.*, opportunity.deal_id as opportunity_id,
				case when upcoming.fact is not null then 2 when recent.fact is not null then 1 else 0 end as collision,
				coalesce(upcoming.fact, recent.fact) as collision_evidence,
				case when ${peer}::uuid is null then jsonb_build_object('kind','unavailable')
					when upcoming.fact is not null then jsonb_build_object('kind','upcoming','day',upcoming.day)
					when recent.fact is not null then jsonb_build_object('kind','met','day',recent.day) end as other,
				1 - v.want_to_meet::int as want_rank, (opportunity.deal_id is null)::int as opportunity_rank,
				coalesce(3 - v.relationship_level, 4) as level_rank
			from firms v
			left join lateral (
				select deal_id from opportunities o where o.party_id = any(v.party_ids)
				order by deal_id limit 1
			) opportunity on true
			left join lateral (
				select jsonb_build_object('occurrence', b.occurrence, 'start', b.starts_at,
					'end', b.ends_at, 'revision', b.revision) as fact,
					${chicagoDay(sql.ref("b.starts_at"))} as day
				from visits b where b.user_id = ${peer}::uuid and b.vendor_id in (v.vendor_id, v.contact_id, v.firm_id)
				order by b.starts_at, b.ends_at, b.occurrence, b.vendor_id limit 1
			) upcoming on true
			left join lateral (
				select jsonb_build_object('activity', a.id, 'happened_at', a.happened_at, 'revision', a.changed_at) as fact,
					${metOn} as day
				from activity a join activity_about link on link.activity_id = a.id
				where upcoming.fact is null and a.kind = 'meeting'
					and link.party_id = any(v.party_ids)
					and a.happened_at <= ${now}::timestamptz and ${metOn} >= ${day}::date - 29
					and coalesce(a.calendar_review_user_id, a.changed_by_user_id) = ${peer}::uuid
				order by a.happened_at desc, a.id desc limit 1
			) recent on true
		), vendor_contacts as (
			select * from ranked ${selection}
		)
		select details.*, jsonb_build_array(${rank}) as rank from (${vendorDetails(day)}) details
		order by ${rank}`.execute(db);
}

async function meetingContext(
	db: Transaction<DB>,
	owner: string,
	now: Date,
	excludedVendorIds: readonly string[],
) {
	const batch = await attempt(db, () => readFocusAgendas(db, owner, now));
	const current = batch?.rows.filter(
		(a) => a.observed_at && Date.parse(a.observed_at) <= now.getTime(),
	);
	const own = current?.find((a) => a.user_id === owner);
	if (!own || !focusAgenda(own.snapshot, now)) return null;
	const others = batch?.rows.filter((a) => a.user_id !== owner) ?? [];
	const [other] = others;
	const peer =
		others.length === 1 &&
		other &&
		current?.includes(other) &&
		focusAgenda(other.snapshot, now)
			? other.user_id
			: null;
	const day = focusDay(now);
	const last = new Date(Date.parse(day) + 6 * 86_400_000)
		.toISOString()
		.slice(0, 10);
	const tours = await attempt(db, () =>
		db
			.selectFrom("tour_plan as t")
			.select(sql<string>`distinct t.planned_on::text`.as("day"))
			.where(
				"t.deal_id",
				"in",
				selectOpenDeals(db).where("d.owner_user_id", "=", owner).select("d.id"),
			)
			.where("t.completed_activity_id", "is", null)
			.where("t.cancelled_at", "is", null)
			.where("t.planned_on", ">=", day)
			.where("t.planned_on", "<=", last)
			.where((eb) =>
				eb.exists(
					eb
						.selectFrom("tour_stop as s")
						.select("s.tour_plan_id")
						.whereRef("s.tour_plan_id", "=", "t.id"),
				),
			)
			.execute(),
	);
	const slot =
		tours && !own.moved
			? focusMeetingSlot(
					own.snapshot,
					now,
					tours.map((t) => t.day),
				)
			: null;
	return { query: { owner, peer, day, now, excludedVendorIds }, slot };
}

function meetingItem(
	row: RankedVendor,
	owner: string,
	slot: MeetingSlot | null,
): FocusMeeting {
	const why: FocusMeeting["why"] = {
		want_to_meet: row.want_to_meet,
		opportunity: row.opportunity_id !== null,
		relationship_level: row.relationship_level,
		last_contact: row.latest && { kind: row.latest.kind, on: row.latest.on },
		reason: row.want_to_meet
			? "want_to_meet"
			: row.opportunity_id
				? "opportunity"
				: "due",
	};
	const people: FocusMeeting["people"] = [
		{
			id: row.vendor_id,
			name: row.vendor_name,
			contact_id: row.contact_id,
			contact_name: row.contact_name,
		},
	];
	const version = sortedHash({
		owner,
		people,
		firm: row.firm_id,
		address: { id: row.address_id, value: row.address, ...row.contact_facts },
		created_on: row.created_on,
		role_revision: row.role_revision,
		services: row.services,
		territories: row.territories,
		markets: row.market_ids,
		why,
		opportunity: row.opportunity_id,
		latest: row.latest,
		owner_touch: row.owner_touch,
		owner_met: row.owner_met,
		slot,
		other: row.other,
		collision: row.collision_evidence,
	});
	return {
		target: {
			kind: "vendor_meeting",
			vendor_id: row.vendor_id,
			contact_id: row.contact_id,
			version,
		},
		people,
		why,
		slot,
		other: row.other,
		source_links: [
			{ href: `/vendors?record=${row.vendor_id}`, label: row.vendor_name },
		],
	};
}

export async function readFocusMeetings(
	db: Transaction<DB>,
	owner: string,
	now: Date,
	options: FocusOptions = {},
): Promise<FocusPage<FocusMeeting>> {
	const after = parseMeetingCursor(options.after, focusDay(now));
	if (!after) return { unavailable: true };
	const context = await meetingContext(
		db,
		owner,
		now,
		options.excludedVendorIds ?? [],
	);
	if (!context) return { unavailable: true };
	const result = await attempt(db, () =>
		meetingCandidates(
			db,
			context.query,
			after,
			undefined,
			options.cleared?.length,
		),
	);
	if (!result) return { unavailable: true };
	const eligible = result.rows.flatMap((row) => {
		const item = meetingItem(row, owner, context.slot);
		return options.cleared?.some(
			(target) =>
				target.vendor_id === item.target.vendor_id &&
				target.contact_id === item.target.contact_id &&
				target.version === item.target.version,
		)
			? []
			: [{ item, rank: row.rank }];
	});
	const chosen = eligible.slice(0, PAGE_SIZE);
	const last = chosen.at(-1);
	return {
		items: chosen.map(({ item }) => item),
		next:
			last && eligible.length > PAGE_SIZE
				? btoa(
						JSON.stringify(["vendor_meeting", context.query.day, ...last.rank]),
					)
				: null,
	};
}

type MeetingResolution =
	| { state: "changed" | "unavailable" }
	| { state: "ready"; item: FocusMeeting; draft: FocusDraft };

async function targetedMeetings(
	db: Transaction<DB>,
	owner: string,
	now: Date,
	targets: readonly Meeting[],
	excludedVendorIds: readonly string[],
) {
	const context = await meetingContext(db, owner, now, excludedVendorIds);
	if (!context) return null;
	const result = await attempt(db, () =>
		meetingCandidates(db, context.query, FIRST, targets),
	);
	return result && { rows: result.rows, slot: context.slot };
}

export async function readFocusMeetingTargets(
	db: Transaction<DB>,
	owner: string,
	now: Date,
	targets: readonly Meeting[],
	excludedVendorIds: readonly string[],
) {
	if (!targets.length) return [];
	const result = await targetedMeetings(
		db,
		owner,
		now,
		targets,
		excludedVendorIds,
	);
	return result?.rows.map((row) => meetingItem(row, owner, result.slot)) ?? [];
}

export async function resolveFocusMeeting(
	db: Transaction<DB>,
	owner: string,
	now: Date,
	target: Meeting,
	excludedVendorIds: readonly string[] = [],
): Promise<MeetingResolution> {
	const result = await targetedMeetings(
		db,
		owner,
		now,
		[target],
		excludedVendorIds,
	);
	if (!result) return { state: "unavailable" };
	const [row] = result.rows;
	if (!row) return { state: "changed" };
	const item = meetingItem(row, owner, result.slot);
	if (item.target.version !== target.version) return { state: "changed" };
	const contact = {
		contact_id: row.contact_id,
		name: row.contact_name,
		email: row.address,
	};
	return {
		state: "ready",
		item,
		draft: {
			to: [contact],
			...meetingPlan(
				{ contact, service_coverage: row.coverage_names.join(", ") || null },
				item.slot,
			),
		},
	};
}
