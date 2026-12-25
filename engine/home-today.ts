import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type {
	CoveredByMeeting,
	HomeDealStakes,
	HomeToday,
} from "../shared/home.ts";
import type { PartySubject } from "../shared/relationships-core-wire.ts";
import { answerNextRead, checkFields, Refusal, refuse } from "./answer.ts";
import {
	type Meeting,
	meetingsFromSnapshot,
	outlookReach,
} from "./calendar/meetings.ts";
import { readStoredAgenda } from "./calendar/next-agenda.ts";
import { PARTNERS } from "./clients/read.ts";
import { openDealExists, selectOpenDeals } from "./deals/next-read.ts";
import { failureKind } from "./failure.ts";
import { readCompletionReviews } from "./home-inbox-reviews-updates.ts";
import {
	dealStakesById,
	linkMeetings,
	meetingId,
	noPreps,
	prepMeetings,
	readMeetingPreps,
} from "./home-meeting-prep.ts";
import {
	datedPartnerSteps,
	type HomeStepTarget,
	homeDayAt,
	homeStepShown,
	lateLabel,
	leadReminderCopy,
	opportunityStepDate,
	opportunityStepFields,
	stepCopy,
	stepItemId,
	stepOnHeldDeal,
	stepOpenUrl,
} from "./home-steps.ts";
import type { DB } from "./next-database.d.ts";
import { readOldRecordNames } from "./old-record-names.ts";
import type { DatabaseEnv } from "./reader.ts";
import { isArguments } from "./save-door.ts";

type Clock = Record<
	| "today"
	| "tomorrow"
	| "today_start"
	| "tomorrow_start"
	| "day_after_start"
	| "evening_at"
	| "now_at"
	| "viewer",
	string
> & { is_partner: boolean | null; partners: { slug: string; name: string }[] };
export type MeetingMatch = Record<"email" | "party_name", string> &
	Record<"deal_id" | "deal_name" | "client_name", string | null> & {
		parked: boolean | null;
	};
type StepRow = Parameters<typeof stepCopy>[0] &
	HomeStepTarget &
	Record<"id" | "due_on" | "owner", string> &
	Record<"party_id" | "call_id" | "context_label", string | null> & {
		call_follow_up: boolean;
		days_late: number | null;
		is_viewer: boolean;
		prospect: boolean;
		party_context: PartySubject["context"];
		deal_ended: boolean;
	};

export const emailsOf = (meeting: Meeting) =>
	[meeting.organizer, ...meeting.attendees].flatMap(
		(person) => person.email ?? [],
	);
export const noMeetings = (reason: string) => ({
	state: "unavailable" as const,
	reason,
	observed_at: null,
	window_end: null,
	stale: false,
	meetings_may_be_missing: false,
	notes: [] as string[],
	items: [] as never[],
	follow_up_reviews: [] as never[],
});

export async function isolate<T, F>(
	db: Transaction<DB>,
	read: () => Promise<T>,
	fallback: F,
	section = "calendar",
): Promise<T | F> {
	await sql`savepoint today_section`.execute(db);
	let result: T | F;
	try {
		result = await read();
	} catch (error) {
		console.warn("Home section unavailable", {
			section,
			failure: failureKind(error),
		});
		await sql`rollback to savepoint today_section`.execute(db);
		result = fallback;
	}
	await sql`release savepoint today_section`.execute(db);
	return result;
}

function handledReviewKeys(stored: unknown) {
	const keys = isArguments(stored) ? [stored.dismissed, stored.confirmed] : [];
	return new Set(
		keys.flatMap((value) =>
			Array.isArray(value)
				? value.filter((key): key is string => typeof key === "string")
				: [],
		),
	);
}

export function meetingMatchesSql(db: Transaction<DB>, addresses: string[]) {
	// Filtering the view's deal_id limits deal_state to linked deals; filtering d.id let the planner rescan deal per open deal.
	const openDeals = selectOpenDeals(db)
		.where(
			sql<boolean>`state.deal_id = any(array(select linked.deal_id from links linked))`,
		)
		.leftJoin("deal_party as c", (join) =>
			join.onRef("c.deal_id", "=", "d.id").on("c.role", "=", "client"),
		)
		.leftJoin("party as cp", "cp.id", "c.party_id")
		.select(["d.id", "d.name", "cp.name as client_name", "state.parked"]);
	return sql<MeetingMatch>`
		with matched as (
			select distinct pe.address::text as email, p.id as party_id, p.name as party_name, true as direct
			from party_email pe join party p on p.id = pe.party_id
			where pe.address::text = any(${addresses}::text[]) and not exists (select from app_user u where u.id = p.id)
		), scope as (
			select email, party_id, party_name, direct from matched
			union select m.email, c.id, c.name, false from matched m
			join party_company pc on pc.person_id = m.party_id and pc.ended_on is null
			join party c on c.id = pc.company_id
		), links as (
			select s.email, s.party_name, s.direct, dp.deal_id
			from scope s left join deal_party dp on dp.party_id = s.party_id
		), open_deals as (${openDeals})
		select distinct l.email, l.party_name, o.id as deal_id, o.name as deal_name, o.client_name, o.parked, l.direct
		from links l left join open_deals o on o.id = l.deal_id
		order by o.name nulls last, o.id nulls last, l.direct desc, l.party_name
	`;
}

export async function readMeetingMatches(
	db: Transaction<DB>,
	addresses: string[],
) {
	if (!addresses.length) return [];
	return (await meetingMatchesSql(db, addresses).execute(db)).rows;
}

export function attachMatches(items: Meeting[], matches: MeetingMatch[]) {
	return items.map((meeting) => {
		const emails = new Set(emailsOf(meeting));
		const rows = matches.filter((row) => emails.has(row.email));
		const seen = new Set<string>();
		const possible_deals = rows.flatMap((row) => {
			if (!row.deal_id || !row.deal_name || seen.has(row.deal_id)) return [];
			seen.add(row.deal_id);
			return [
				{
					id: row.deal_id,
					name: row.deal_name,
					client_name: row.client_name,
					open_url: `/deals?deal=${row.deal_id}`,
				},
			];
		});
		return {
			...meeting,
			context_label: possible_deals.length
				? possible_deals.map((deal) => deal.name).join(", ")
				: (rows[0]?.party_name ?? null),
			open_url:
				possible_deals.length === 1
					? (possible_deals[0]?.open_url ?? null)
					: null,
			possible_deals,
		};
	});
}

type Window = Record<"today" | "now_at" | "from_at" | "until_at", string>;

function agendaSection(stored: unknown, clock: Window, reviews: boolean) {
	const section = meetingsFromSnapshot(stored, new Date(clock.now_at), {
		fromMs: Date.parse(clock.from_at),
		untilMs: Date.parse(clock.until_at),
		handledReviewKeys: handledReviewKeys(stored),
		reviews,
	});
	return section?.state === "unavailable" ? null : section;
}

function meetingsShown<Item>(
	stored: unknown,
	section: NonNullable<ReturnType<typeof agendaSection>>,
	items: Item[],
) {
	const warnings = isArguments(stored) ? stored.warnings : undefined;
	return {
		state: section.state,
		reason: null,
		...outlookReach(section),
		meetings_may_be_missing:
			Array.isArray(warnings) &&
			warnings.some(
				(warning) => isArguments(warning) && warning.code === "undecoded",
			),
		notes: section.notes,
		items,
		follow_up_reviews: section.follow_up_reviews ?? [],
	};
}

const noSnapshot = "No calendar snapshot has been synced from Outlook yet.";
const unreadable = "Outlook calendar data could not be read.";

// One partner's stored Outlook occurrences that overlap [from_at, until_at).
export async function readMeetings(
	db: Transaction<DB>,
	userId: string,
	clock: Window,
	reviews: boolean,
) {
	const stored = await readStoredAgenda(db, userId);
	if (stored === null) return noMeetings(noSnapshot);
	const section = agendaSection(stored, clock, reviews);
	if (!section) return noMeetings(unreadable);
	const addresses = [...new Set(section.items.flatMap(emailsOf))];
	const matches = await readMeetingMatches(db, addresses);
	return meetingsShown(stored, section, attachMatches(section.items, matches));
}

// The rail turns to tomorrow once it is past 5 PM Central and today's last meeting has ended.
// Items keep today's meetings too, so a reader filtering by today still sees them.
function agendaDay(meetings: Meeting[], clock: Clock) {
	const ends = meetings
		.filter((meeting) => !meeting.all_day)
		.map((meeting) => Date.parse(meeting.end));
	const rolloverAt = Math.max(Date.parse(clock.evening_at), ...ends);
	return Date.parse(clock.now_at) >= rolloverAt
		? ({ agenda_day: "tomorrow", agenda_date: clock.tomorrow } as const)
		: ({ agenda_day: "today", agenda_date: clock.today } as const);
}

// Today's rail and the viewer's meeting preps share one agenda read and one match.
async function readHomeMeetings(
	db: Transaction<DB>,
	userId: string,
	clock: Clock,
) {
	const stored = await readStoredAgenda(db, userId);
	const today = {
		...clock,
		from_at: clock.today_start,
		until_at: clock.tomorrow_start,
	};
	const todaySection =
		stored === null ? null : agendaSection(stored, today, true);
	const day = agendaDay(todaySection?.items ?? [], clock);
	const unavailable = (reason: string) => ({
		meetings: { ...noMeetings(reason), ...day },
		preps: noPreps,
	});
	if (stored === null) return unavailable(noSnapshot);
	const section =
		day.agenda_day === "today"
			? todaySection
			: agendaSection(
					stored,
					{ ...today, until_at: clock.day_after_start },
					true,
				);
	if (!section) return unavailable(unreadable);
	const window = prepMeetings(stored, clock.now_at);
	const addresses = [
		...new Set([...section.items, ...window.upcoming].flatMap(emailsOf)),
	];
	const matches = await readMeetingMatches(db, addresses);
	const linked = await linkMeetings(db, window.upcoming, matches, clock.now_at);
	// Prep reads steps and mail too, so its failure leaves the rail standing.
	const preps = linked.length
		? await isolate(
				db,
				() =>
					readMeetingPreps(
						db,
						userId,
						linked,
						window.past,
						matches,
						clock.now_at,
					),
				noPreps,
				"meetings",
			)
		: noPreps;
	const briefs = new Map(
		preps.briefs.map((brief) => [brief.meeting_id, brief]),
	);
	const items = attachMatches(section.items, matches).map((item) => ({
		...item,
		prep: briefs.get(meetingId(item)) ?? null,
	}));
	return {
		meetings: { ...meetingsShown(stored, section, items), ...day },
		preps,
	};
}

// Inbox reads the agenda in its own snapshot query, so it only matches and preps here.
export async function readAgendaPreps(
	db: Transaction<DB>,
	userId: string,
	stored: unknown,
	at: string,
	watched?: ReadonlySet<string>,
) {
	const window = prepMeetings(stored, at);
	const selected = watched
		? [...window.upcoming, ...window.past].filter(
				(m) =>
					m.key &&
					watched.has(m.key) &&
					Date.parse(m.end) > Date.parse(at) - 86400000,
			)
		: window.upcoming;
	const addresses = [...new Set(selected.flatMap(emailsOf))];
	const matches = await readMeetingMatches(db, addresses);
	const linked = await linkMeetings(db, selected, matches, at);
	return readMeetingPreps(db, userId, linked, window.past, matches, at);
}

async function readTodayReminders(
	db: Transaction<DB>,
	userId: string,
	{ today, now_at }: Clock,
	owner: string,
	covered: ReadonlyMap<string, CoveredByMeeting>,
) {
	const requestDay = sql<string>`${today}::date`;
	const now = sql`${now_at}::timestamptz`;
	const reminders = sql`
		select s.id, s.what, s.item_title, s.property_id, ${opportunityStepFields(db, now)}, s.due_on::text as due_on,
			case when s.due_on < ${requestDay} then (${requestDay} - s.due_on)::int end as days_late,
			u.slug as owner, s.owner_party_id = ${userId}::uuid as is_viewer, s.deal_id, s.party_id,
			s.call_activity_id is not null as call_follow_up,
			(select a.id from activity a where a.id = s.call_activity_id) as call_id,
			s.deal_id is not null and not ${openDealExists(db, sql.ref("s.deal_id"))} as deal_ended
		${datedPartnerSteps(now)} and ${opportunityStepDate(now)}
			and (s.owner_party_id = ${userId}::uuid or s.due_on <= ${requestDay})
			and m.waiting_reason is null and not ${stepOnHeldDeal}
			${owner === "all" ? sql`` : sql`and u.slug = ${owner}`}
		`;
	const {
		rows: [batch],
	} = await sql<{
		steps: StepRow[];
		deal_stakes: Record<string, HomeDealStakes>;
	}>`
		with steps as materialized (
			select * from (${reminders}) as reminders
			where not call_follow_up or is_viewer or call_id is not null
		), reminder_deals as materialized (
			select distinct deal_id from steps where deal_id is not null
		)
		select coalesce((
			select jsonb_agg(steps order by due_on::date, not call_follow_up, id) from steps
		), '[]'::jsonb) as steps, ${dealStakesById("reminder_deals")} as deal_stakes
	`.execute(db);
	const { steps = [], deal_stakes = {} } = batch ?? {};
	const shown = steps.filter(
		(step) => homeStepShown(step) && (!step.lead_reminder || step.is_viewer),
	);
	const viewerSteps = shown.filter((r) => r.is_viewer).map((r) => r.id);
	const reviews = viewerSteps.length
		? await readCompletionReviews(db, viewerSteps, today)
		: null;
	const names = await readOldRecordNames(
		db,
		shown.map(({ what }) => what),
	);
	const list = shown.map((r) => {
		const review = reviews?.get(r.id);
		const { title, instruction } = stepCopy(r, names);
		const coveredBy = covered.get(r.id);
		return {
			id: r.id,
			kind: r.call_follow_up ? ("call_follow_up" as const) : ("step" as const),
			title: review?.title ?? title,
			why: review?.why ?? instruction,
			...(r.lead_reminder && leadReminderCopy(r.lead_reminder)),
			context_label: r.context_label,
			due_on: r.due_on,
			days_late: r.days_late,
			late_label: r.days_late ? lateLabel(r.days_late) : null,
			owner: r.owner,
			deal_id: r.deal_id,
			...(r.deal_id && deal_stakes[r.deal_id]),
			...(r.deal_ended && { deal_ended: true as const }),
			...(coveredBy && { covered_by_meeting: coveredBy }),
			home_item_id: r.is_viewer ? stepItemId(r) : null,
			open_url: stepOpenUrl(r),
		};
	});
	return {
		state: list.length ? ("ready" as const) : ("empty" as const),
		reason: null,
		late: list.filter((r) => r.days_late !== null),
		upcoming: list.filter((r) => r.days_late === null),
	};
}

export async function readHomeToday(
	db: Transaction<DB>,
	userId: string,
	owner: string,
	now: string,
) {
	const [clock] = (
		await sql<Clock>`
			select central.day::text as today, (central.day + 1)::text as tomorrow,
				(central.day::timestamp at time zone 'America/Chicago') as today_start,
				((central.day + 1)::timestamp at time zone 'America/Chicago') as tomorrow_start,
				((central.day + 2)::timestamp at time zone 'America/Chicago') as day_after_start,
				((central.day + time '17:00') at time zone 'America/Chicago') as evening_at,
				request_time.now_at, u.slug as viewer, u.is_account_partner as is_partner,
				coalesce((select jsonb_agg(jsonb_build_object('slug', au.slug, 'name', p.name) order by au.slug)
					from app_user au join party p on p.id = au.id where au.is_account_partner), '[]') as partners
			from app_user u
			cross join (select ${now}::timestamptz as now_at) request_time
			cross join lateral (select ${homeDayAt(sql`request_time.now_at`)} as day) central
			where u.id = ${userId}::uuid
		`.execute(db)
	).rows;
	if (!clock?.is_partner) return new Refusal(403, "AUTHORIZATION_REFUSED");
	const { meetings, preps } = await isolate(
		db,
		() => readHomeMeetings(db, userId, clock),
		{
			meetings: {
				...noMeetings("Today's meetings could not be loaded."),
				agenda_day: "today" as const,
				agenda_date: clock.today,
			},
			preps: noPreps,
		},
		"meetings",
	);
	const reminders = await isolate(
		db,
		() => readTodayReminders(db, userId, clock, owner, preps.covered),
		{
			state: "unavailable" as const,
			reason: "Today's reminders could not be loaded.",
			late: [],
			upcoming: [],
		},
		"reminders",
	);
	return {
		ok: true,
		schema_version: "home-today.v1",
		today: clock.today,
		viewer: clock.viewer,
		owner,
		partners: clock.partners,
		meetings,
		reminders,
	} satisfies HomeToday<typeof meetings, typeof reminders>;
}

export const homeToday = new Hono<DatabaseEnv>().get(
	"/home/today",
	async (c) => {
		const params = new URL(c.req.url).searchParams;
		const refused = checkFields(params, ["owner"]);
		if (refused) return refuse(c, refused);
		const owners = params.getAll("owner");
		const owner = owners[0] ?? "all";
		if (owners.length > 1 || !owner)
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["owner"] }),
			);
		if (owner !== "all" && !PARTNERS.some((p) => p === owner))
			return refuse(c, new Refusal(400, "unknown_owner"));
		const now = new Date().toISOString();
		return answerNextRead(c, "read-home-today-v1", (db, userId) =>
			readHomeToday(db, userId, owner, now),
		);
	},
);
