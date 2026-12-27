import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { type CareHold, careOf } from "../../shared/client-care.ts";
import { answerNextRead, checkFields, refuse } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import { heldParties } from "../contact-holds.ts";
import type { DB as NextDB } from "../next-database.d.ts";
import type { DatabaseEnv } from "../reader.ts";
import { nextBoardQuery } from "./next-board.ts";
import { CLOSED_PHASES } from "./shared.ts";

const chicagoDate = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
});
const millisecondsPerDay = 86_400_000;
const windowDays = 30;

function anniversaryInYear(closedOn: string, year: number) {
	const date = new Date(`${closedOn}T00:00:00Z`);
	const month = date.getUTCMonth();
	date.setUTCFullYear(year);
	// A February 29 closing falls on February 28 in a common year.
	if (date.getUTCMonth() !== month) date.setUTCDate(0);
	return date;
}

// The first anniversary on or after `from`, never before the first year.
function anniversaryFrom(closedOn: string, from: Date) {
	const closedYear = Number(closedOn.slice(0, 4));
	let year = Math.max(from.getUTCFullYear(), closedYear + 1);
	let on = anniversaryInYear(closedOn, year);
	if (on < from) on = anniversaryInYear(closedOn, ++year);
	return { on, years: year - closedYear };
}

function chicagoToday() {
	return new Date(`${chicagoDate.format(new Date())}T00:00:00Z`);
}

// Loan-referral fee (LRF) deals are bank referral fees rather than client space transactions.
const LOAN_REFERRAL_NAME =
	/\b(?:lrf|loan[- ]referral(?:\s+fee)?|bank[- ]referral(?:\s+fee)?)\b/i;

function isLoanReferralDeal(dealName: string): boolean {
	return LOAN_REFERRAL_NAME.test(dealName);
}

async function closedWonDeals(db: Transaction<NextDB>) {
	const deals = await nextBoardQuery(
		db,
		{ workspace: "all", account: null },
		"closed",
	)
		.clearSelect()
		.clearOrderBy()
		.select([
			"id as deal_id",
			"name as deal_name",
			"client_id",
			"client_name",
			"closed_on",
		])
		.where("phase", "in", CLOSED_PHASES)
		.where("outcome", "=", "won")
		.where("closed_on", "is not", null)
		.execute();
	return deals.flatMap(({ client_id, client_name, closed_on, ...deal }) =>
		client_id &&
		client_name !== null &&
		isCalendarDate(closed_on) &&
		!isLoanReferralDeal(deal.deal_name)
			? [{ ...deal, client_id, client_name, closed_on }]
			: [],
	);
}

const isoDate = (date: Date) => date.toISOString().slice(0, 10);

const LEASE_REASONS = [
	"start_up",
	"relocation",
	"expansion",
	"additional_office",
];

const completedOn = (todo: string) =>
	sql<
		string | null
	>`(select (p.completed_at at time zone 'America/Chicago')::date::text
		from deal_todo_progress p where (p.deal_id, p.todo_key) = (board.id, ${todo}) and p.skip_reason is null)`;
const skipped = (todo: string) =>
	sql<boolean>`exists (select from deal_todo_progress p
		where (p.deal_id, p.todo_key) = (board.id, ${todo}) and p.skip_reason is not null)`;
const targetOn = (todo: string) =>
	sql<string | null>`(select d.target_on::text from deal_plan_date d
		where (d.deal_id, d.todo) = (board.id, ${todo}))`;

async function closedWonCare(db: Transaction<NextDB>) {
	return nextBoardQuery(db, { workspace: "all", account: null }, "closed")
		.clearSelect()
		.clearOrderBy()
		.select([
			"id as deal_id",
			"name as deal_name",
			"client_id",
			"client_name",
			"closed_on",
			"kind",
			"reason",
			"owner",
			completedOn("move_in").as("moved_in_on"),
			skipped("move_in").as("move_in_skipped"),
			targetOn("move_in").as("move_in_target_on"),
			sql<boolean>`${completedOn("check_in_90_day")} is not null`.as(
				"checked_in",
			),
			skipped("check_in_90_day").as("check_in_skipped"),
			targetOn("check_in_90_day").as("check_in_target_on"),
			sql<boolean>`coalesce(board.client_id in (select party_id from (${heldParties}) h), false)`.as(
				"held",
			),
			sql<string | null>`(select h.until_date::text from active_do_not_contact h
				where h.party_id = board.client_id)`.as("quiet_until"),
		])
		.where("phase", "in", CLOSED_PHASES)
		.where("outcome", "=", "won")
		.where("closed_on", "is not", null)
		.execute();
}

type CareDeal = Awaited<ReturnType<typeof closedWonCare>>[number];

const holdOf = (deal: CareDeal): CareHold | null =>
	!deal.held
		? null
		: deal.quiet_until
			? { reason: "quiet_period", until_on: deal.quiet_until }
			: { reason: "do_not_contact" };

// The next dated step leads: a forecast move-in, the check-in or the anniversary.
const careDay = (row: {
	closed_on: string;
	move_in: { basis: string; on: string | null } | null;
	check_in: { on: string } | null;
	anniversary: { on: string } | null;
}) =>
	[
		row.check_in?.on,
		row.move_in?.basis === "forecast" ? row.move_in.on : null,
		row.anniversary?.on,
	]
		.filter((day) => day != null)
		.sort()[0] ?? `~${row.closed_on}`;

// Partner slugs are first names; anything else leaves the draft unsigned.
const partnerName = (slug: string | null) =>
	slug && /^[a-z]+$/.test(slug)
		? slug.charAt(0).toUpperCase() + slug.slice(1)
		: null;

export const closingAnniversaries = new Hono<DatabaseEnv>()
	.get("/closing-anniversaries", async (c): Promise<Response> => {
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);

		return answerNextRead(c, "read-closing-anniversaries", async (db) => {
			const today = chicagoToday();
			return (await closedWonDeals(db))
				.flatMap((deal) => {
					const { on, years } = anniversaryFrom(deal.closed_on, today);
					const days_until =
						(on.getTime() - today.getTime()) / millisecondsPerDay;
					if (days_until > windowDays) return [];
					return [{ ...deal, anniversary_on: isoDate(on), years, days_until }];
				})
				.sort(
					(a, b) =>
						a.days_until - b.days_until || a.deal_id.localeCompare(b.deal_id),
				);
		});
	})
	.get("/closing-anniversaries/care", async (c): Promise<Response> => {
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);

		return answerNextRead(c, "read-closing-anniversaries", async (db) => {
			const today = chicagoToday();
			const todayOn = isoDate(today);
			return (await closedWonCare(db))
				.flatMap((deal) => {
					const { client_id, client_name, closed_on } = deal;
					if (
						!client_id ||
						client_name === null ||
						!isCalendarDate(closed_on) ||
						isLoanReferralDeal(deal.deal_name)
					)
						return [];
					const next = anniversaryFrom(closed_on, today);
					const days =
						(next.on.getTime() - today.getTime()) / millisecondsPerDay;
					const care = careOf({
						today: todayOn,
						closed_on,
						lease:
							deal.reason !== "renewal" &&
							(deal.kind === "lease" ||
								(deal.kind === null &&
									LEASE_REASONS.includes(deal.reason ?? ""))),
						move_in: {
							recorded_on: deal.moved_in_on,
							target_on: deal.move_in_target_on,
							skipped: deal.move_in_skipped,
						},
						check_in: {
							done: deal.checked_in,
							skipped: deal.check_in_skipped,
							target_on: deal.check_in_target_on,
						},
						anniversary:
							days <= windowDays
								? { on: isoDate(next.on), years: next.years }
								: null,
						hold: holdOf(deal),
					});
					if (!care) return [];
					return [
						{
							deal_id: deal.deal_id,
							deal_name: deal.deal_name,
							client_id,
							client_name,
							closed_on,
							partner: partnerName(deal.owner),
							...care,
						},
					];
				})
				.sort(
					(a, b) =>
						careDay(a).localeCompare(careDay(b)) ||
						a.deal_id.localeCompare(b.deal_id),
				);
		});
	})
	.get("/closing-anniversaries/next", async (c): Promise<Response> => {
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		if (refused) return refuse(c, refused);

		return answerNextRead(c, "read-closing-anniversaries", async (db) => {
			const afterWindow = chicagoToday();
			afterWindow.setUTCDate(afterWindow.getUTCDate() + windowDays + 1);
			let next: string | null = null;
			for (const deal of await closedWonDeals(db)) {
				const on = isoDate(anniversaryFrom(deal.closed_on, afterWindow).on);
				if (next === null || on < next) next = on;
			}
			return { next_anniversary_on: next };
		});
	});
