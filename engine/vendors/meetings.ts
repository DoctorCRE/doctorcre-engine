import { type RawBuilder, sql, type Transaction } from "kysely";
import {
	type MeetingQuery,
	type MeetingView,
	PARTNERS,
	type Partner,
	VENDOR_MEETINGS_SCHEMA,
	type VendorMeetingCandidate,
	type VendorMeetingPage,
} from "../../shared/directory.ts";
import type { MeetingStatus } from "../../shared/vendor-meetings.ts";
import { meetingsFromSnapshot, UNAVAILABLE } from "../calendar/meetings.ts";
import { readStoredAgenda } from "../calendar/next-agenda.ts";
import { scheduling } from "../calendar/scheduling.ts";
import { attempt } from "../calendar/snapshot.ts";
import { contactHolds } from "../contact-holds.ts";
import { chicagoDay } from "../leads/follow-up-reads.ts";
import { DEFAULT_CADENCE } from "../leads/quiet-follow-ups.ts";
import type { DB } from "../next-database.d.ts";
import { UUID } from "../uuid.ts";
import { activeTerritory } from "./markets.ts";
import { bookedVendorVisits } from "./meetings-calendar.ts";
import {
	meetingOpening,
	meetingPlan,
	type PlanningContext,
} from "./meetings-planning.ts";
import { nextVendorContacts } from "./people.ts";
import {
	nextRef,
	nextTerritory,
	nextVendorCategory,
	nextVendorContact,
} from "./read.ts";

export type MeetingsQuery = Omit<MeetingQuery, "cursor"> & {
	view: MeetingView;
	after: [number, string, string];
};

const CURSOR_VERSION = 3;
const ZERO = "00000000-0000-0000-0000-000000000000";

const company = sql`coalesce(c.company, case when p.kind = 'company'
	then jsonb_build_object('id', p.id, 'name', p.name) end)`;

const companyId = sql`(${company} ->> 'id')::uuid`;
const avoid = sql`pr.disposition is not distinct from 'avoid'
	or exists(select from party_role r where r.party_id in (c.id, ${companyId})
		and r.role = 'vendor' and r.disposition = 'avoid')`;
const held = sql`coalesce(p.id in (select party_id from held_parties)
	or c.id in (select party_id from held_parties)
	or ${companyId} in (select party_id from held_parties)
	or contact.info ->> 'email' in (select address from holds), false)`;
export const reachableMeetingContact = (channel: RawBuilder<unknown>) =>
	sql`nullif(btrim(c.name), '') is not null and ${channel} is not null`;

export const meetingCandidateSource = (contacts: RawBuilder<unknown>) => sql`
	from party_role pr join party p on p.id = pr.party_id
	left join lateral ${contacts} c on true`;

const cadence = DEFAULT_CADENCE.vendor_days;
const today = chicagoDay(sql`now()`);

const missing = sql`array_remove(array[
	case when nullif(btrim(c.name), '') is null then 'named_contact' end,
	case when nullif(btrim(${company} ->> 'name'), '') is null then 'company' end,
	case when cat.slug is null then 'category' end,
	case when pr.disposition is not null then 'workable_vendor' end,
	case when pr.offers is null then 'meeting_reason' end,
	'verified_office',
	case when eligibility.held or eligibility.avoid then 'contact_permission' end], null)`;

type Candidate = VendorMeetingCandidate & {
	priority: number;
	status: MeetingStatus;
	context: PlanningContext;
	possible_meetings: VendorMeetingPage["items"][number]["possible_meetings"];
};

function candidates(
	db: Transaction<DB>,
	userId: string,
	{ q, limit, after }: MeetingsQuery,
) {
	const searched = q
		? sql`where strpos(lower(searched), lower(${q})) > 0`
		: sql``;
	return sql<{
		total: number;
		items: Candidate[];
	}>`with holds as materialized (${contactHolds}),
	held_parties as (select party_id from holds where party_id is not null),
	booked as materialized (
		select vendor_id, jsonb_agg(jsonb_build_object('title', title, 'start', starts_at,
			'end', ends_at, 'location', location) order by starts_at, title, ends_at, location) as visits
		from (${bookedVendorVisits(sql`${userId}::uuid`)}) visits group by vendor_id
	), candidate as (
		select p.id as vendor_id, coalesce(c.id, ${ZERO}::uuid) as contact_key,
			pr.is_target, visits.visits,
			pr.created_at, c.id as contact_id,
			case when eligibility.avoid then 'avoid' when eligibility.held then 'hold'
				when pr.disposition = 'parked' then 'parked'
				when visits.visits is not null then 'booked'
				when ${reachableMeetingContact(sql`coalesce(contact.info ->> 'email', contact.info ->> 'phone', contact.info ->> 'cell')`)} then 'ready' else 'research' end as status,
			jsonb_build_object('vendor_id', p.id, 'ref', vendor.ref, 'party_id', p.id,
				'company', ${company},
				'contact', contact.info,
				'office', null, 'research', jsonb_build_object('status', 'not_researched',
					'finding_id', null, 'observed_at', null, 'expires_on', null),
				'category', cat.slug, 'category_label', cat.label,
				'service_coverage', vendor.territory,
				'reason', case when not eligibility.held and not eligibility.avoid
					and pr.disposition is distinct from 'parked' then pr.offers end,
				'missing', ${missing}) as item,
			concat_ws(' ', vendor.ref, c.name, ${company} ->> 'name', cat.slug, cat.label,
				vendor.territory, c.city) as searched
		${meetingCandidateSource(nextVendorContacts)}
		cross join lateral (select ${nextRef} as ref, ${nextTerritory} as territory) vendor
		left join lateral ${nextVendorCategory} cat on true
		cross join lateral (select case when c.id is not null then ${nextVendorContact} end as info) contact
		cross join lateral (select ${held} as held, ${avoid} as avoid) eligibility
		left join booked visits on visits.vendor_id = p.id
		where pr.role = 'vendor'
	), matching as (
		select * from candidate ${searched}
	), evidence as (
		select m.*, touch.last_contact, steps.open_steps, steps.repeat,
			(m.status in ('ready', 'research') and m.visits is null and steps.open_steps = '[]'::jsonb
				and coalesce(touch.last_on, ${chicagoDay(sql.ref("m.created_at"))}) + ${cadence}::int <= ${today}) as quiet
		from matching m
		left join lateral (
			select ${chicagoDay(sql.ref("a.happened_at"))} as last_on,
				jsonb_build_object('kind', a.kind, 'on', ${chicagoDay(sql.ref("a.happened_at"))},
					'summary', left(coalesce(nullif(btrim(a.summary), ''), e.subject), 320)) as last_contact
			from activity_about link join activity a on a.id = link.activity_id
			left join email e on e.activity_id = a.id
			where link.party_id in (m.vendor_id, m.contact_id) and a.kind in ('email', 'call', 'meeting')
				and a.happened_at <= now() and a.changed_by_job is distinct from 'lead_outreach'
			order by a.happened_at desc, a.id desc limit 1
		) touch on true
		cross join lateral (
			select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'what', s.what, 'due_on', s.due_on)
					order by s.due_on, s.id), '[]') as open_steps,
				(array_agg(s.repeat_cadence order by (s.owner_party_id = ${userId}::uuid) desc nulls last,
					s.due_on, s.id) filter (where s.repeat_cadence is not null))[1] as repeat
			from next_step s where s.party_id in (m.vendor_id, m.contact_id) and s.status = 'open'
		) steps
	), ranked as (
		select *, case status when 'ready' then
				8 - 4 * is_target::int - 2 * (open_steps <> '[]'::jsonb)::int - quiet::int
			when 'booked' then 9 when 'research' then 10 else 11 end as priority
		from evidence
	), reminders as (
		select *, row_number() over (partition by vendor_id order by priority, contact_key) as vendor_row
		from ranked
	), page as (
		select * from reminders where (priority, vendor_id, contact_key) > (${after[0]}::int, ${after[1]}::uuid, ${after[2]}::uuid)
		order by priority, vendor_id, contact_key limit ${limit + 1}
	)
	select (select count(*)::int from matching) as total,
		coalesce(jsonb_agg(item || jsonb_build_object(
			'priority', priority, 'status', status,
			'possible_meetings', coalesce(case when vendor_row = 1 then visits end, '[]'),
			'context', jsonb_build_object('territories', coverage.territories,
				'last_contact', last_contact, 'open_steps', open_steps, 'quiet_follow_up', quiet and vendor_row = 1,
				'cadence', case when repeat is null then jsonb_build_object('default_days', ${cadence}::int)
					else jsonb_build_object('repeat', repeat) end))
			order by priority, vendor_id, contact_key), '[]') as items
	from page cross join lateral (
		select coalesce(jsonb_agg(jsonb_build_object('name', t.name, 'has_office', r.has_office)
			order by t.name, t.id), '[]') as territories
		from party_territory pt join territory t on t.id = pt.territory_id
		left join party_territory_review r on r.party_territory_id = pt.id
		where pt.party_id = page.vendor_id and (${activeTerritory})
	) coverage`.execute(db);
}

const isId = (id: unknown): id is string =>
	typeof id === "string" && UUID.test(id);

// Where a page starts: the first, or after the row a cursor for the same
// view and search names.
export function pageAfter(
	cursor: string | undefined,
	view: MeetingView,
	q: string,
): MeetingsQuery["after"] | null {
	if (cursor === undefined) return [0, ZERO, ZERO];
	if (!cursor || cursor.length > 2000) return null;
	try {
		const token: Partial<Record<"v" | "view" | "q" | "after", unknown>> | null =
			JSON.parse(decodeURIComponent(atob(cursor)));
		const after = token?.after;
		const valid =
			token?.v === CURSOR_VERSION && token.view === view && token.q === q;
		return valid &&
			Array.isArray(after) &&
			after.length === 3 &&
			typeof after[0] === "number" &&
			Number.isInteger(after[0]) &&
			after[0] >= 1 &&
			after[0] <= 11 &&
			isId(after[1]) &&
			isId(after[2])
			? [after[0], after[1], after[2]]
			: null;
	} catch (error) {
		if (
			!(
				error instanceof SyntaxError ||
				error instanceof URIError ||
				(error instanceof DOMException &&
					error.name === "InvalidCharacterError")
			)
		)
			throw error;
		return null;
	}
}

async function calendarFor(db: Transaction<DB>, userId: string, now: Date) {
	const snapshot = await attempt(db, () => readStoredAgenda(db, userId));
	const section = meetingsFromSnapshot(snapshot, now) ?? UNAVAILABLE;
	const { items: _items, ...calendar } = section;
	const planning = scheduling(snapshot, section, now);
	const missing = await attempt(db, () =>
		db
			.selectFrom("app_user as u")
			.leftJoin("calendar_agenda as a", "a.user_id", "u.id")
			.where("u.is_account_partner", "=", true)
			.where("u.slug", "in", PARTNERS)
			.where("a.user_id", "is", null)
			.select(sql<Partner>`u.slug`.as("partner"))
			.orderBy("u.slug")
			.limit(PARTNERS.length)
			.execute(),
	);
	return {
		...calendar,
		scheduling: planning,
		disconnected_partners: missing?.map(({ partner }) => partner) ?? [],
	};
}

export async function readVendorMeetings(
	db: Transaction<DB>,
	userId: string,
	query: MeetingsQuery,
) {
	const { view, q, limit } = query;
	const now = new Date();
	const page = (await attempt(db, () => candidates(db, userId, query)))
		?.rows[0];
	if (!page) return null;
	const calendar = await calendarFor(db, userId, now);
	const opening = meetingOpening(calendar.scheduling.items);
	const selected = page.items.slice(0, limit);
	const items = selected.map(
		({ priority: _priority, context, status, ...item }) => ({
			...item,
			plan: meetingPlan(item, context, status, opening),
		}),
	);
	const last = selected.at(-1);
	const has_more = page.items.length > limit;
	const next = last && [
		last.priority,
		last.vendor_id,
		last.contact?.id ?? ZERO,
	];
	return {
		schema: VENDOR_MEETINGS_SCHEMA,
		view,
		total: page.total,
		items,
		has_more,
		calendar,
		next_cursor:
			has_more && next
				? btoa(
						encodeURIComponent(
							JSON.stringify({ v: CURSOR_VERSION, view, q, after: next }),
						),
					)
				: null,
		consistency: "live_keyset; restart after record changes",
	} satisfies VendorMeetingPage;
}
