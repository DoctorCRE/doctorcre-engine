import { type Expression, sql, type Transaction } from "kysely";
import { isOpenBoardDeal, selectNextDeals } from "../deals/next-board.ts";
import type { DB } from "../next-database.d.ts";

export function reviewDealRows(db: Transaction<DB>) {
	return selectNextDeals(db)
		.where("c.party_id", "is not", null)
		.select([
			"d.created_at as arrived_at",
			"p.happened_at as phase_at",
			"p.changed_at as phase_saved_at",
		]);
}

export const weekEnd = (week: Expression<unknown>) =>
	sql`((${week}::date + 7)::timestamp at time zone 'America/Chicago')`;

export function readHomeDealCounts(db: Transaction<DB>, week: string) {
	return db
		.selectFrom(reviewDealRows(db).as("board"))
		.where(isOpenBoardDeal)
		.where("account_client_id", "is", null)
		.where(sql<boolean>`arrived_at < ${weekEnd(sql.val(week))}`)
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
