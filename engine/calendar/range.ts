import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type {
	CalendarMeetings,
	HomeTodayMeetings,
} from "../../shared/calendar.ts";
import { answerNextRead, checkFields, Refusal, refuse } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import { OPEN_DEAL_TABLES, selectOpenDeals } from "../deals/next-read.ts";
import { homeDayAt } from "../home-steps.ts";
import {
	attachMatches,
	emailsOf,
	isolate,
	noMeetings,
	readMeetingMatches,
	readMeetings,
} from "../home-today.ts";
import type { DB } from "../next-database.d.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isArguments } from "../save-door.ts";
import { meetingsFromSnapshot } from "./meetings.ts";

// Six weeks covers a whole month grid.
const MAX_DAYS = 42;
const DAY_MS = 86_400_000;

const AGENDA_TABLES = ["calendar_agenda"] as const;
const MATCH_TABLES = [
	"party_email",
	"party",
	"app_user",
	"party_company",
	"deal_party",
	...OPEN_DEAL_TABLES,
] as const;
const TOUR_TABLES = [
	"tour_plan",
	"tour_stop",
	"app_user",
	...OPEN_DEAL_TABLES,
] as const;

type Range = { from: string; to: string };
type Partner = { id: string; slug: string; name: string };
type Clock = Record<"today" | "from_at" | "until_at", string> & {
	is_partner: boolean | null;
	partners: Partner[];
	can_read_agendas: boolean;
	can_read_matches: boolean;
	can_read_tours: boolean;
};

const readable = (tables: readonly string[]) =>
	sql<boolean>`(select bool_and(coalesce(has_table_privilege(to_regclass(t), 'select'), false)) from unnest(${tables}::text[]) t)`;

function stripReviews({
	follow_up_reviews: _,
	...section
}: HomeTodayMeetings["meetings"]) {
	return section;
}

async function readPartnerMeetings(
	db: Transaction<DB>,
	clock: Clock,
	window: Record<"today" | "now_at" | "from_at" | "until_at", string>,
) {
	if (!clock.can_read_agendas) {
		const sections = [];
		for (const partner of clock.partners) {
			const section = stripReviews(
				await isolate(
					db,
					() => readMeetings(db, partner.id, window, false),
					noMeetings(`${partner.name}'s meetings could not be loaded.`),
				),
			);
			sections.push({ partner: partner.slug, name: partner.name, ...section });
		}
		return sections;
	}

	const snapshots = clock.partners.length
		? new Map(
				(
					await sql<{ user_id: string; snapshot: unknown }>`
						select a.user_id, a.snapshot
						from calendar_agenda a
						where a.user_id = any(${clock.partners.map((partner) => partner.id)}::uuid[])
					`.execute(db)
				).rows.map((row) => [row.user_id, row.snapshot]),
			)
		: new Map<string, unknown>();

	const fromMs = Date.parse(window.from_at);
	const untilMs = Date.parse(window.until_at);
	const now = new Date(window.now_at);

	const parsed = clock.partners.map((partner) => {
		const stored = snapshots.get(partner.id) ?? null;
		if (stored === null) {
			return {
				partner,
				fallback: stripReviews(
					noMeetings("No calendar snapshot has been synced from Outlook yet."),
				),
			};
		}
		try {
			const section = meetingsFromSnapshot(stored, now, {
				fromMs,
				untilMs,
				reviews: false,
			});
			if (!section || section.state === "unavailable") {
				return {
					partner,
					fallback: stripReviews(
						noMeetings("Outlook calendar data could not be read."),
					),
				};
			}
			const addresses = [...new Set(section.items.flatMap(emailsOf))];
			return { partner, stored, section, addresses };
		} catch {
			return {
				partner,
				fallback: stripReviews(
					noMeetings(`${partner.name}'s meetings could not be loaded.`),
				),
			};
		}
	});

	const allAddresses = clock.can_read_matches
		? [
				...new Set(
					parsed.flatMap((entry) =>
						"addresses" in entry ? entry.addresses : [],
					),
				),
			]
		: [];
	const matches = await readMeetingMatches(db, allAddresses);

	const meetings = [];
	for (const entry of parsed) {
		const { partner } = entry;
		if ("fallback" in entry) {
			meetings.push({
				partner: partner.slug,
				name: partner.name,
				...entry.fallback,
			});
			continue;
		}
		if (entry.addresses.length > 0 && !clock.can_read_matches) {
			const section = stripReviews(
				await isolate(
					db,
					() => readMeetings(db, partner.id, window, false),
					noMeetings(`${partner.name}'s meetings could not be loaded.`),
				),
			);
			meetings.push({ partner: partner.slug, name: partner.name, ...section });
			continue;
		}
		const warnings = isArguments(entry.stored)
			? entry.stored.warnings
			: undefined;
		meetings.push({
			partner: partner.slug,
			name: partner.name,
			state: entry.section.state,
			reason: null,
			observed_at: entry.section.observed_at,
			meetings_may_be_missing:
				Array.isArray(warnings) &&
				warnings.some(
					(warning) => isArguments(warning) && warning.code === "undecoded",
				),
			notes: entry.section.notes,
			items: attachMatches(entry.section.items, matches),
		});
	}
	return meetings;
}

export async function readCalendarMeetings(
	db: Transaction<DB>,
	userId: string,
	{ from, to }: Range,
	now_at: string,
): Promise<CalendarMeetings | Refusal> {
	// Pre-check relation grants so the healthy hot path avoids per-section SAVEPOINT round-trips.
	const [clock] = (
		await sql<Clock>`
			select ${homeDayAt(sql`${now_at}::timestamptz`)}::text as today,
				(${from}::date::timestamp at time zone 'America/Chicago') as from_at,
				((${to}::date + 1)::timestamp at time zone 'America/Chicago') as until_at,
				u.is_account_partner as is_partner,
				coalesce((select jsonb_agg(jsonb_build_object('id', au.id, 'slug', au.slug, 'name', p.name) order by au.slug)
					from app_user au join party p on p.id = au.id where au.is_account_partner), '[]') as partners,
				${readable(AGENDA_TABLES)} as can_read_agendas,
				${readable(MATCH_TABLES)} as can_read_matches,
				${readable(TOUR_TABLES)} as can_read_tours
			from app_user u where u.id = ${userId}::uuid
		`.execute(db)
	).rows;
	if (!clock?.is_partner) return new Refusal(403, "AUTHORIZATION_REFUSED");
	const window = {
		today: clock.today,
		now_at,
		from_at: new Date(clock.from_at).toISOString(),
		until_at: new Date(clock.until_at).toISOString(),
	};
	// Both partners see every meeting (decision 210).
	const meetings = await readPartnerMeetings(db, clock, window);
	const toursFallback = {
		state: "unavailable" as const,
		reason: "Planned tours could not be loaded.",
		items: [],
	};
	const tours = clock.can_read_tours
		? await readPlannedTours(db, { from, to })
		: await isolate(
				db,
				() => readPlannedTours(db, { from, to }),
				toursFallback,
			);
	return {
		ok: true,
		schema_version: "calendar-meetings.v1",
		from,
		to,
		meetings,
		tours,
	};
}

async function readPlannedTours(db: Transaction<DB>, { from, to }: Range) {
	// The open-deal view estimates one row, so joining it per tour loops once per deal.
	const items = await db
		.selectFrom("tour_plan as t")
		.innerJoin("deal as d", "d.id", "t.deal_id")
		.innerJoin("app_user as owner", "owner.id", "d.owner_user_id")
		.innerJoin(
			(eb) =>
				eb
					.selectFrom("tour_stop")
					.select(["tour_plan_id", sql<number>`count(*)::int`.as("stop_count")])
					.groupBy("tour_plan_id")
					.as("stops"),
			(join) => join.onRef("stops.tour_plan_id", "=", "t.id"),
		)
		.select([
			"t.id",
			"t.deal_id",
			"d.name as deal_name",
			"owner.slug as owner",
			sql<string>`t.planned_on::text`.as("planned_on"),
			"stops.stop_count",
			sql<string>`'/deals?deal=' || t.deal_id`.as("open_url"),
		])
		.where(
			"t.deal_id",
			"=",
			sql<string>`any(array(${selectOpenDeals(db).select("d.id")}))`,
		)
		.where("t.completed_activity_id", "is", null)
		.where("t.cancelled_at", "is", null)
		.where(sql<boolean>`t.planned_on between ${from}::date and ${to}::date`)
		.orderBy("t.planned_on")
		.orderBy("d.name")
		.orderBy("t.id")
		.execute();
	return {
		state: items.length ? ("ready" as const) : ("empty" as const),
		reason: null,
		items,
	};
}

function checkRange(params: URLSearchParams): Range | Refusal {
	const refused = checkFields(params, ["from", "to"]);
	if (refused) return refused;
	const [from, ...moreFrom] = params.getAll("from");
	const [to, ...moreTo] = params.getAll("to");
	const bad = [
		...(isCalendarDate(from) && !moreFrom.length ? [] : ["from"]),
		...(isCalendarDate(to) && !moreTo.length ? [] : ["to"]),
	];
	if (bad.length || !from || !to)
		return new Refusal(400, "invalid_field_value", { fields: bad });
	const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
	if (days < 1 || days > MAX_DAYS)
		return new Refusal(400, "invalid_range", { max_days: MAX_DAYS });
	return { from, to };
}

export const calendarMeetings = new Hono<
	DatabaseEnv & { Bindings: { HOME_INBOX_READ_SCHEMA?: string } }
>().get("/calendar/meetings", (c) => {
	if (c.env.HOME_INBOX_READ_SCHEMA !== "next") return c.notFound();
	const range = checkRange(new URL(c.req.url).searchParams);
	if (range instanceof Refusal) return refuse(c, range);
	const now = new Date().toISOString();
	return answerNextRead(c, "read-calendar-meetings-v1", (db, userId) =>
		readCalendarMeetings(db, userId, range, now),
	);
});
