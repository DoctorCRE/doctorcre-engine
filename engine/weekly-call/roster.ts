import { sql, type Transaction } from "kysely";
import { countsAsOpenDeal } from "../deals/next-board.ts";
import type { DB } from "../next-database.d.ts";
import { selectReviewDeals } from "../ontology/open-deals.ts";

export type Workspace = "local" | "national";
export type RosterDeal = {
	deal_id: string;
	name: string;
	owner: string;
	workspace: Workspace;
	phase: string | null;
	account_name: string | null;
};

// The call's authority: every deal that counts on either board, for both owners.
export function readRoster(
	tx: Transaction<DB>,
	dealId?: string,
): Promise<RosterDeal[]> {
	return tx
		.selectFrom(selectReviewDeals(tx).as("board"))
		.where(countsAsOpenDeal)
		.$if(dealId !== undefined, (q) => q.where("id", "=", dealId ?? ""))
		.select([
			"id as deal_id",
			"name",
			"owner",
			"phase",
			"account_name",
			sql<Workspace>`case when account_client_id is null then 'local' else 'national' end`.as(
				"workspace",
			),
		])
		.orderBy("name")
		.orderBy("id")
		.execute();
}

// Joining or wrapping adds the deals that now count. A deal that leaves stays for history.
export async function refreshRoster(tx: Transaction<DB>, callId: string) {
	const roster = await readRoster(tx);
	if (roster.length > 0)
		await tx
			.insertInto("weekly_call_deal")
			.values(roster.map(({ deal_id }) => ({ call_id: callId, deal_id })))
			.onConflict((conflict) => conflict.doNothing())
			.execute();
	return roster;
}
