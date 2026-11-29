import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { PARTNERS } from "../clients/read.ts";
import {
	nextBoardQuery,
	OPEN_BOARD_PHASES,
	readLocalBoardHeadlineRows,
} from "../deals/next-board.ts";
import { ENDED_PHASES } from "../deals/shared.ts";
import { readReviewDealCounts } from "../monday-review/deal-counts.ts";
import type { DB } from "../next-database.d.ts";
import { UUID } from "../uuid.ts";

export const openDealsScope = z.discriminatedUnion("surface", [
	z.strictObject({
		surface: z.literal("local_deals"),
		owner: z.enum(["all", ...PARTNERS]).default("all"),
		shortcut: z.enum(["all", "flagged", "no-next-step"]).default("all"),
	}),
	z.strictObject({ surface: z.literal("home") }),
	z.strictObject({
		surface: z.literal("national_accounts"),
		account_client_id: z
			.string()
			.regex(UUID)
			.toLowerCase()
			.nullable()
			.default(null),
	}),
]);

type Scope = z.infer<typeof openDealsScope>;
// The board also accepts a stored phase that already matches its display value.
const openPhases = new Set<string>([
	...OPEN_BOARD_PHASES,
	"On Deck",
	"Research",
	"Site selection",
	"Negotiation",
	"Legal",
	"Diligence",
	"Closing",
]);

async function countDeals(db: Transaction<DB>, scope: Scope, week: string) {
	if (scope.surface === "home") return readReviewDealCounts(db, week);
	if (scope.surface === "national_accounts") {
		return nextBoardQuery(db, {
			workspace: "national_account",
			account: scope.account_client_id,
		})
			.clearOrderBy()
			.clearSelect()
			.select([
				sql<number>`count(*) filter (where operating_state = 'active')::int`.as(
					"count",
				),
				sql<number>`count(*) filter (where operating_state = 'parked')::int`.as(
					"parked_count",
				),
			])
			.executeTakeFirstOrThrow();
	}
	const deals = await readLocalBoardHeadlineRows(db, scope.shortcut);
	let count = 0;
	let parked_count = 0;
	for (const deal of deals) {
		if (deal.phase && ENDED_PHASES.includes(deal.phase.toLowerCase())) continue;
		if (scope.owner !== "all" && scope.owner !== deal.owner) continue;
		if (deal.operating_state === "parked") parked_count++;
		else if (deal.phase && openPhases.has(deal.phase)) count++;
	}
	return { count, parked_count };
}

export const openDealsRead = "open_deals.v1";

export async function readOpenDeals(
	db: Transaction<DB>,
	scope: Scope,
	definition: { revision: number; unit: "deals" },
) {
	const {
		rows: [day],
	} = await sql<{ today: string; monday: string }>`
		select today::text as today, date_trunc('week', today::timestamp)::date::text as monday
		from (select (now() at time zone 'America/Chicago')::date as today) d
	`.execute(db);
	if (!day) throw new Error("Business day unavailable");
	const { surface, ...normalizedScope } = scope;
	return {
		key: "open_deals",
		revision: definition.revision,
		surface,
		scope: normalizedScope,
		business_day: day.today,
		...(await countDeals(db, scope, day.monday)),
		unit: definition.unit,
	};
}
