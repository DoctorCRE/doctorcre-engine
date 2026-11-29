import { sql, type Transaction } from "kysely";
import { isOpenBoardDeal, selectNextDeals } from "../deals/next-board.ts";
import type { DB } from "../next-database.d.ts";

export function readReviewDealCounts(db: Transaction<DB>, week: string) {
	return db
		.selectFrom(
			selectNextDeals(db)
				.where("c.party_id", "is not", null)
				.select("d.created_at as arrived_at")
				.as("board"),
		)
		.where(isOpenBoardDeal)
		.where("account_client_id", "is", null)
		.where(
			sql<boolean>`arrived_at < ((${week}::date + 7)::timestamp at time zone 'America/Chicago')`,
		)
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
