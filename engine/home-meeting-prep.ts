import { type RawBuilder, sql, type Transaction } from "kysely";
import type {
	CoveredByMeeting,
	DealStakeAmounts,
	HomeDealStakes,
	MeetingPrepBrief,
} from "../shared/home.ts";
import { matchFiling } from "./activity/link-ladder.ts";
import { type Meeting, meetingsFromSnapshot } from "./calendar/meetings.ts";
import { criticalDateLabel } from "./deals/checklist.ts";
import { selectOpenDeals } from "./deals/next-read.ts";
import { spaceNeedSizeOrder } from "./deals/space-needs.ts";
import {
	datedPartnerSteps,
	homeDisplayText,
	stepOnHeldDeal,
} from "./home-steps.ts";
import type { DB } from "./next-database.d.ts";
import {
	activityWhen,
	DAY_MS,
	activityDay as dayOf,
	emailTopic,
} from "./plain-activity.ts";

const SHOWN = 3;

type DealMatch = Record<"email", string> &
	Record<"deal_id" | "deal_name" | "client_name", string | null> & {
		parked: boolean | null;
	};
type NamedDeal = Parameters<typeof matchFiling>[0]["deals"][number];
type LinkedDeal = Record<"deal_id" | "deal_name", string> & {
	client_name: string | null;
};
type LinkedMeeting = { meeting: Meeting; deal: LinkedDeal };
export type Occurrence = {
	key: string;
	status: string;
	starts_at: string;
	ends_at: string;
	observed_at: string;
};
type Context = DealStakeAmounts & {
	deal_id: string;
	phase: string | null;
	tours: { at: string; stops: string | null }[];
	emails: MeetingPrepBrief["recent_emails"];
	notes: MeetingPrepBrief["recent_notes"];
	outcomes: NonNullable<MeetingPrepBrief["meeting_outcomes"]>;
	deadlines: { id: string; kind: string; due_on: string }[];
	properties: MeetingPrepBrief["properties"];
	steps: (MeetingPrepBrief["talking_points"][number] & { deal_id: string })[];
};
type MeetingPreps = {
	briefs: MeetingPrepBrief[];
	covered: ReadonlyMap<string, CoveredByMeeting>;
};

export const noPreps: MeetingPreps = { briefs: [], covered: new Map() };

const dealStakeFields = sql`
	fee.expected::float8 as estimated_fee,
	need.min_sf::float8 as target_size_min_sf,
	need.max_sf::float8 as target_size_max_sf
`;

function dealStakeJoins(dealId: RawBuilder<unknown>) {
	return sql`
		left join commission fee on fee.deal_id = ${dealId}
		left join lateral (
			select n.min_sf, n.max_sf from space_need n
			where n.deal_id = ${dealId}
			order by ${spaceNeedSizeOrder} limit 1
		) need on true
	`;
}

export function dealStakesById(deals: string) {
	const picked = sql.table(deals);
	return sql<Record<string, HomeDealStakes>>`coalesce((
		select jsonb_object_agg(stakes.deal_id, to_jsonb(stakes) - 'deal_id')
		from (
			select picked.deal_id, ph.label as deal_phase, ${dealStakeFields}
			from ${picked} picked
			left join deal_state state on state.deal_id = picked.deal_id
				and state.deal_id in (select deal_id from ${picked})
			left join phase ph on ph.slug = state.phase
			${dealStakeJoins(sql.ref("picked.deal_id"))}
		) stakes
	), '{}'::jsonb)`;
}

const centralTime = new Intl.DateTimeFormat("en-US", {
	timeZone: "America/Chicago",
	hour: "numeric",
	minute: "2-digit",
});
const weekday = new Intl.DateTimeFormat("en-US", {
	timeZone: "America/Chicago",
	weekday: "long",
});
const nextDay = (day: string) =>
	new Date(Date.parse(day) + DAY_MS).toISOString().slice(0, 10);
export const meetingId = (meeting: Meeting) =>
	meeting.key ?? `${meeting.start}|${meeting.title}`;
const emailsOf = (meeting: Meeting) =>
	[meeting.organizer, ...meeting.attendees].flatMap(
		(person) => person.email ?? [],
	);

// The prep window: meetings from now through a week out, with the last fortnight's for context.
export function prepMeetings(snapshot: unknown, at: string) {
	const now = Date.parse(at);
	const section = meetingsFromSnapshot(snapshot, new Date(now), {
		currentOnly: true,
		fromMs: now - 14 * DAY_MS,
		untilMs: now + 7 * DAY_MS,
		reviews: false,
	});
	// A stale calendar can still inform the rail, but cannot take an action out of the queue.
	if (
		!section ||
		section.state === "unavailable" ||
		section.sources.outlook_calendar.state === "stale" ||
		Date.parse(section.observed_at) > now
	)
		return { upcoming: [], past: [] };
	const items: Meeting[] = [...section.items];
	return {
		upcoming: items.filter((m) => Date.parse(m.end) > now),
		past: items.filter((m) => Date.parse(m.end) <= now),
	};
}

function attendeeDeals(meeting: Meeting, matches: DealMatch[]) {
	const emails = new Set(emailsOf(meeting));
	const deals = new Map<string, LinkedDeal>();
	for (const { email, deal_id, deal_name, client_name, parked } of matches)
		if (emails.has(email) && deal_id && deal_name && !parked)
			deals.set(deal_id, { deal_id, deal_name, client_name });
	return [...deals.values()];
}

// Active deals with the names and sites a meeting title or location can mention.
async function readNamedDeals(db: Transaction<DB>, at: string) {
	const today = sql`(${at}::timestamptz at time zone 'America/Chicago')::date`;
	const open = selectOpenDeals(db, { activeOnly: true }).select([
		"d.id",
		"d.name",
	]);
	const { rows } = await sql<NamedDeal>`
		with named_deal as (${open})
		select d.id as deal_id, d.name, client.name as client_name, client.clients, site.properties
		from named_deal d
		cross join lateral (
			select (array_agg(p.name order by p.id))[1] as name,
				coalesce(jsonb_agg(jsonb_build_object('name', p.name, 'kind', p.kind) order by p.id), '[]') as clients
			from deal_party dp join party p on p.id = dp.party_id
			where dp.deal_id = d.id and dp.role = 'client'
		) client
		cross join lateral (
			select coalesce(jsonb_agg(jsonb_build_object('address', pr.address, 'name', pr.name) order by pr.id), '[]') as properties
			from property pr where pr.id in (
				select property_id from deal_property where deal_id = d.id
				union select ts.property_id from tour_plan t join tour_stop ts on ts.tour_plan_id = t.id
				where t.deal_id = d.id and t.cancelled_at is null and t.planned_on >= ${today}
			)
		) site
	`.execute(db);
	return rows;
}

const unit =
	/^(?:#|(?:suite|ste|unit|apt|floor|fl|bldg|building|room)\b)|(?:\d(?:st|nd|rd|th)? ?fl|\bfloor)$/;
const states =
	"al|ak|az|ar|ca|co|ct|de|dc|fl|ga|hi|id|il|in|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|vt|va|wa|wv|wi|wy|alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|district of columbia|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming";
const stateZip = new RegExp(
	`(?:(?:^|\\s)(?:${states}))?(?:(?:^|\\s)\\d{5}(?:-\\d{4})?)?$`,
);
const cityEnd = new RegExp(`^(?:$|\\s*[;.()|–-]|\\s(?:${states}|\\d{5})\\b)`);

// The parts after the street line other than suite or floor, as ["austin tx 78701"] in "123 Main St, Suite 200, Austin TX 78701".
function localityOf(place: string) {
	const parts = place.toLowerCase().replace(/\s+/g, " ").split(",");
	const street = parts.findIndex((part) => /\d\s\p{L}/u.test(part));
	if (street < 0) return [];
	return parts
		.slice(street + 1)
		.map((part) => part.trim())
		.filter((part) => part && !unit.test(part));
}

// A meeting stating no locality may be anywhere; one that does must open with the property's own city.
function inCity(address: string, stated?: string) {
	const city = localityOf(address)[0]?.replace(stateZip, "");
	return (
		!city ||
		!stated ||
		(stated.startsWith(city) && cityEnd.test(stated.slice(city.length)))
	);
}

// A calendar label such as "Call" can read as a client's surname, and the email matcher shortens "Oakwood Plaza" to "Oakwood", so a meeting must name the whole client or building.
function calendarNames(deal: NamedDeal, stated?: string): NamedDeal[] {
	const sites = deal.properties.filter(
		({ address }) => !address || inCity(address, stated),
	);
	return [
		{
			...deal,
			clients: (deal.clients ?? []).map((client) => ({
				...client,
				surname: "",
			})),
			properties: sites.map(({ address }) => ({ address, name: null })),
		},
		...sites.flatMap(({ name }) =>
			name
				? [{ deal_id: deal.deal_id, name, client_name: null, properties: [] }]
				: [],
		),
	];
}

function namedDeal(meeting: Meeting, deals: NamedDeal[]): LinkedDeal | null {
	const location = meeting.location?.replace(/^\s*location\s*:/i, "") ?? "";
	const [stated] = [location, meeting.title].flatMap(localityOf);
	const { choices } = matchFiling({
		text: location,
		subject: meeting.title,
		deals: deals.flatMap((deal) => calendarNames(deal, stated)),
		vendors: [],
		leads: [],
	});
	const [only, ...others] = new Set(
		choices.flatMap(({ kind, id }) => (kind === "deal" && id ? [id] : [])),
	);
	const deal = !others.length && deals.find((row) => row.deal_id === only);
	return deal
		? {
				deal_id: deal.deal_id,
				deal_name: deal.name,
				client_name: deal.client_name,
			}
		: null;
}

async function readContext(
	db: Transaction<DB>,
	userId: string,
	dealIds: string[],
	keys: string[],
	at: string,
) {
	const ids = sql`${dealIds}::uuid[]`;
	const now = sql`${at}::timestamptz`;
	const { rows } = await sql<
		Context & { viewer_emails: string[]; occurrences: Occurrence[] }
	>`
		with picked as (select unnest(${ids}) as deal_id),
		meeting_links as materialized (
			select activity_id, deal_id from activity_about where deal_id = any(${ids})
		),
		tours as (
			select t.deal_id, t.planned_on,
				string_agg(coalesce(pr.name, pr.address), ', ' order by ts.position) as stops
			from tour_plan t
			left join tour_stop ts on ts.tour_plan_id = t.id
			left join property pr on pr.id = ts.property_id
			where t.deal_id = any(${ids}) and t.cancelled_at is null
				and t.planned_on between (${now} at time zone 'America/Chicago')::date - 14
					and (${now} at time zone 'America/Chicago')::date
			group by t.id
		),
		mail as (
			select * from (
				select ab.deal_id, a.id, a.happened_at, e.subject,
					row_number() over (partition by ab.deal_id order by a.happened_at desc, a.id) as n
				from activity_about ab
				join email_mailbox mine on mine.activity_id = ab.activity_id and mine.user_id = ${userId}::uuid
				join email e on e.activity_id = ab.activity_id
				join activity a on a.id = ab.activity_id
				where ab.deal_id = any(${ids}) and a.happened_at <= ${now}
			) ranked where n <= ${SHOWN}
		),
		summaries as (
			select activity_id, text from email_current_summary
			where activity_id = any(array(select id from mail))
		),
		notes as (
			select * from (
				select *, row_number() over (partition by deal_id order by happened_at desc, id) as n
				from (
					select distinct on (ab.deal_id, a.kind, a.summary) ab.deal_id, a.id, a.kind, a.happened_at, a.summary
					from activity_about ab join activity a on a.id = ab.activity_id
					where ab.deal_id = any(${ids}) and a.summary ~ '\\S'
						and a.happened_at between ${now} - interval '30 days' and ${now}
						and (a.kind = 'call' or (
							a.kind = 'note' and a.changed_by_user_id is not null
							and coalesce(a.changed_by_job, '') not in ('mail_capture', 'agent', 'old_system')
							and jsonb_build_object('id', a.id) not in (
								select c.record from change c
								where c.table_name = 'activity'
									and c.action = 'insert' and c.changed_by_job = 'old_system'
							)
						))
					order by ab.deal_id, a.kind, a.summary, a.happened_at desc, a.id
				) distinct_notes
			) ranked where n <= ${SHOWN}
		),
		steps as (
			select s.id, s.deal_id, s.what, s.due_on
			${datedPartnerSteps(now)}
				and s.owner_party_id = ${userId}::uuid and s.call_activity_id is null and m.waiting_reason is null
				and s.deal_id = any(${ids}) and not ${stepOnHeldDeal}
		)
		select picked.deal_id, ph.label as phase, ${dealStakeFields},
			coalesce(t.items, '[]') as tours, coalesce(m.items, '[]') as emails,
			coalesce(n.items, '[]') as notes, coalesce(p.items, '[]') as properties,
			coalesce(s.items, '[]') as steps,
			coalesce((select jsonb_agg(event order by event.at desc, event.activity_id) from (
				select a.id as activity_id, a.happened_at as at, a.summary as text
				from meeting_links ab join activity a on a.id = ab.activity_id
				where ab.deal_id = picked.deal_id and a.kind = 'meeting' and a.summary ~ '\\S'
					and a.changed_by_user_id = ${userId}::uuid and a.changed_by_job is null
					and (a.calendar_review_user_id is null or a.calendar_review_user_id = ${userId}::uuid)
					and a.happened_at between ${now} - interval '30 days' and ${now}
				order by a.happened_at desc, a.id limit ${SHOWN}
			) event), '[]') as outcomes,
			coalesce((select jsonb_agg(deadline order by deadline.due_on, deadline.id) from (
				select cd.id, cd.kind, cd.due_on
				from critical_date cd
				where cd.deal_id = picked.deal_id and cd.status = 'open' and cd.confirmed_at <= ${now}
					and cd.due_on between (${now} at time zone 'America/Chicago')::date
						and (${now} at time zone 'America/Chicago')::date + 14
				order by cd.due_on, cd.id
			) deadline), '[]') as deadlines,
			coalesce((select jsonb_agg(o) from calendar_occurrence o
				where o.user_id = ${userId}::uuid and o.key = any(${keys}::text[])), '[]') as occurrences,
			array(select pe.address::text from party_email pe where pe.party_id = ${userId}::uuid) as viewer_emails
		from picked
		left join deal_state state on state.deal_id = picked.deal_id and state.deal_id = any(${ids})
		left join phase ph on ph.slug = state.phase
		${dealStakeJoins(sql.ref("picked.deal_id"))}
		left join (
			select deal_id, jsonb_agg(jsonb_build_object('at', planned_on::text, 'stops', stops)
				order by planned_on desc) as items
			from tours group by deal_id
		) t on t.deal_id = picked.deal_id
		left join (
			select mail.deal_id, jsonb_agg(jsonb_build_object('activity_id', mail.id, 'subject', mail.subject,
				'at', to_char(mail.happened_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
				'summary', summaries.text) order by mail.n) as items
			from mail left join summaries on summaries.activity_id = mail.id group by mail.deal_id
		) m on m.deal_id = picked.deal_id
		left join (
			select deal_id, jsonb_agg(jsonb_build_object('activity_id', id, 'kind', kind,
				'at', to_char(happened_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'text', summary)
				order by n) as items
			from notes group by deal_id
		) n on n.deal_id = picked.deal_id
		left join (
			select dp.deal_id, jsonb_agg(jsonb_build_object('property_id', pr.id, 'address', pr.address,
				'name', pr.name) order by dp.created_at, pr.id) as items
			from deal_property dp join property pr on pr.id = dp.property_id
			where dp.deal_id = any(${ids}) group by dp.deal_id
		) p on p.deal_id = picked.deal_id
		left join (
			select deal_id, jsonb_agg(jsonb_build_object('step_id', id, 'deal_id', deal_id, 'what', what,
				'due_on', due_on::text) order by due_on, id) as items
			from steps group by deal_id
		) s on s.deal_id = picked.deal_id
	`.execute(db);
	// Check only the selected outcomes, and only when there are meetings to show.
	const candidates = rows.flatMap((row) =>
		row.outcomes.map((event) => event.activity_id),
	);
	if (candidates.length) {
		const { rows: unique } = await sql<{
			activity_id: string;
			deal_id: string;
		}>`
			select activity_id, min(deal_id::text) as deal_id from activity_about
			where activity_id = any(${candidates}::uuid[]) and deal_id is not null
			group by activity_id having count(*) = 1
		`.execute(db);
		const links = new Map(
			unique.map((link) => [link.activity_id, link.deal_id]),
		);
		for (const row of rows)
			row.outcomes = row.outcomes.filter(
				(event) => links.get(event.activity_id) === row.deal_id,
			);
	}
	return {
		contexts: new Map(rows.map((row) => [row.deal_id, row])),
		viewer: new Set(rows[0]?.viewer_emails.map(lower)),
		occurrences: new Map(rows[0]?.occurrences.map((row) => [row.key, row])),
	};
}

const lower = (email: string) => email.toLowerCase();
const firstSentence = (text: string) =>
	(
		text
			.trim()
			.split(/(?<=[.!?])(?<!\b(?:Dr|Mrs?|Ms|St|Ste|Mt|Ft|Jr|Sr)\.)\s/)[0] ?? ""
	).replace(/[.!?]+$/, "");

function daySaid(start: string, today: string) {
	const day = dayOf(start);
	if (day === today) return { label: "Today", phrase: "today" };
	if (day === nextDay(today)) return { label: "Tomorrow", phrase: "tomorrow" };
	const name = weekday.format(new Date(start));
	return { label: name, phrase: `on ${name}` };
}

function prepSummary(
	brief: Omit<MeetingPrepBrief, "summary">,
	phrase: string,
	today: string,
	tours: Context["tours"],
	viewer: ReadonlySet<string>,
) {
	const guests = brief.attendees
		.filter((person) => person.name && !viewer.has(lower(person.email)))
		.map((person) => person.name);
	const phase = brief.phase ? ` (${brief.phase})` : "";
	const opening = `${emailTopic(brief.subject, brief.properties) || "Meeting"} is ${phrase} at ${centralTime.format(new Date(brief.start_at))} Central${
		guests.length ? ` with ${guests.join(", ")}` : ""
	} on ${brief.deal_name}${phase}.`;
	const [tour] = tours;
	const [email] = brief.recent_emails;
	const call = brief.recent_notes.find((note) => note.kind === "call");
	const topic =
		email &&
		firstSentence(
			emailTopic(email.summary, brief.properties) ||
				emailTopic(email.subject, brief.properties),
		);
	const touches = [
		tour &&
			`Tour planned for ${tour.stops ?? "a building"} ${activityWhen(tour.at, today)}`,
		email &&
			(topic
				? `${topic} (email ${activityWhen(email.at, today)})`
				: `Email ${activityWhen(email.at, today)}`),
		call &&
			`${firstSentence(call.text)} (call ${activityWhen(call.at, today)})`,
	].filter(Boolean);
	const recent = touches.length
		? `Recent: ${touches.join("; ")}.`
		: "No tours, emails or calls on this deal in the last two weeks.";
	const points = brief.talking_points.map((point) =>
		point.what.replace(/\.+$/, ""),
	);
	return [opening, recent, points.length && `Bring up: ${points.join("; ")}.`]
		.filter(Boolean)
		.join(" ");
}

// A meeting preps one active deal: the one its attendees point to, or, when they point to none, the one its title or location names.
export async function linkMeetings(
	db: Transaction<DB>,
	upcoming: Meeting[],
	matches: DealMatch[],
	at: string,
): Promise<LinkedMeeting[]> {
	const byAttendee = upcoming.map((meeting) => ({
		meeting,
		deals: attendeeDeals(meeting, matches),
	}));
	const named = byAttendee.some(({ deals }) => !deals.length)
		? await readNamedDeals(db, at)
		: [];
	return byAttendee.flatMap(({ meeting, deals: [first, ...others] }) => {
		const deal = first
			? !others.length && first
			: named.length && namedDeal(meeting, named);
		return deal ? [{ meeting, deal }] : [];
	});
}

export function currentOccurrence(
	meeting: Meeting,
	occurrence: Occurrence,
	at: string,
) {
	return (
		occurrence.status !== "cancelled" &&
		Date.parse(occurrence.starts_at) === Date.parse(meeting.start) &&
		Date.parse(occurrence.ends_at) === Date.parse(meeting.end) &&
		Date.parse(occurrence.observed_at) <= Date.parse(at)
	);
}

function prepChecks(
	meeting: Meeting,
	occurrence: Occurrence | undefined,
	context: Context,
) {
	const checks = [];
	if (
		meeting.conflict ||
		meeting.time_changed ||
		occurrence?.status === "moved"
	)
		checks.push(
			"The meeting time changed or Outlook copies disagree. Check the current invitation.",
		);
	if (meeting.schedule_conflict)
		checks.push(
			"Your calendar shows an overlap. Confirm the timing in Outlook.",
		);
	if (!meeting.location)
		checks.push("No location or joining link is recorded.");
	if (!context.outcomes.length)
		checks.push("No meeting outcome recorded by you in the last 30 days.");
	if (!context.deadlines.length)
		checks.push("No confirmed deadlines are due within 14 days.");
	checks.push("Other attendees’ availability is unknown.");
	return checks;
}

export async function readMeetingPreps(
	db: Transaction<DB>,
	userId: string,
	linked: LinkedMeeting[],
	past: Meeting[],
	matches: DealMatch[],
	at: string,
): Promise<MeetingPreps> {
	if (!linked.length) return noPreps;
	const dealIds = [...new Set(linked.map(({ deal }) => deal.deal_id))];
	const keys = linked.flatMap(({ meeting }) => meeting.key ?? []);
	const { contexts, viewer, occurrences } = await readContext(
		db,
		userId,
		dealIds,
		keys,
		at,
	);
	const today = dayOf(at);
	const covered = new Map<string, CoveredByMeeting>();
	const briefs: MeetingPrepBrief[] = [];
	for (const { meeting, deal } of linked) {
		const occurrence = meeting.key ? occurrences.get(meeting.key) : undefined;
		if (occurrence && !currentOccurrence(meeting, occurrence, at)) continue;
		const context = contexts.get(deal.deal_id);
		if (!context) continue;
		const meetingDay = dayOf(meeting.start);
		const talking_points = context.steps
			.filter((step) => step.due_on <= meetingDay && !covered.has(step.step_id))
			.map(({ step_id, what, due_on }) => {
				covered.set(step_id, {
					key: meeting.key ?? null,
					title: meeting.title,
					start: meeting.start,
					end: meeting.end,
				});
				return { step_id, what: homeDisplayText(what), due_on };
			});
		const dealEmails = new Set(
			matches.flatMap((row) =>
				row.deal_id === deal.deal_id ? [row.email] : [],
			),
		);
		const tours = context.tours;
		const recent_events = [
			...tours.map((tour) => ({
				kind: "tour" as const,
				title: tour.stops ? `Toured ${tour.stops}` : "Toured",
				at: tour.at,
			})),
			...past
				.filter((past) => emailsOf(past).some((email) => dealEmails.has(email)))
				.map((past) => ({
					kind: "meeting" as const,
					title: past.title,
					at: past.start,
				})),
		].sort((a, b) => b.at.localeCompare(a.at));
		const people = new Map<string, MeetingPrepBrief["attendees"][number]>();
		for (const [{ name, email }, role] of [
			[meeting.organizer, "organizer"] as const,
			...meeting.attendees.map((person) => [person, "attendee"] as const),
		])
			if (email && !people.has(email)) people.set(email, { name, email, role });
		const { label, phrase } = daySaid(meeting.start, today);
		const brief = {
			meeting_id: meetingId(meeting),
			subject: meeting.title,
			start_at: meeting.start,
			end_at: meeting.end,
			location: meeting.location,
			day_label: label,
			attendees: [...people.values()],
			deal_id: deal.deal_id,
			deal_name: deal.deal_name,
			phase: context.phase,
			estimated_fee: context.estimated_fee,
			target_size_min_sf: context.target_size_min_sf,
			target_size_max_sf: context.target_size_max_sf,
			client_name: deal.client_name,
			recent_events,
			recent_emails: context.emails,
			recent_notes: context.notes,
			properties: context.properties,
			talking_points,
			meeting_outcomes: context.outcomes,
			deadlines: context.deadlines.map(({ id, kind, due_on }) => ({
				id,
				label: criticalDateLabel(kind),
				due_on,
			})),
			checks: prepChecks(meeting, occurrence, context),
		};
		briefs.push({
			...brief,
			summary: prepSummary(brief, phrase, today, tours, viewer),
		});
	}
	return { briefs, covered };
}
