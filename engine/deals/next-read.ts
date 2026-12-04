import { type Expression, sql, type Transaction } from "kysely";
import type { DB } from "../next-database.d.ts";

// Local Deals counts only deals placed in a column; keep in step with countsAsOpenDeal.
const LOCAL_BOARD_PHASES = [
	"pending",
	"research",
	"site_selection",
	"negotiation",
	"legal",
	"due_diligence",
	"closing",
	"On Deck",
	"Research",
	"Site selection",
	"Negotiation",
	"Legal",
	"Diligence",
	"Closing",
];

export const OPEN_DEAL_TABLES = ["deal", "deal_state"] as const;

export function selectOpenDeals(
	db: Transaction<DB>,
	options: { activeOnly?: boolean } = {},
) {
	return db
		.selectFrom("deal as d")
		.innerJoin("deal_state as state", "state.deal_id", "d.id")
		.$if(Boolean(options.activeOnly), (q) =>
			q.where("state.parked", "=", false),
		)
		.where("state.cohort", "=", "open");
}

export function openDealExists(
	db: Transaction<DB>,
	dealId: Expression<string | null>,
	options?: { activeOnly?: boolean },
) {
	return sql<boolean>`exists (${selectOpenDeals(db, options)
		.select(sql.lit(1).as("open"))
		.where("d.id", "=", dealId)})`;
}

export function selectOpenClientDeals(
	db: Transaction<DB>,
	today:
		| string
		| Expression<string> = sql<string>`(now() at time zone 'America/Chicago')::date`,
) {
	return selectOpenDeals(db, { activeOnly: true })
		.innerJoin("deal_party as c", (join) =>
			join.onRef("c.deal_id", "=", "d.id").on("c.role", "=", "client"),
		)
		.where(
			sql<boolean>`(coalesce(state.phase in (${sql.join(LOCAL_BOARD_PHASES)}), false)
				or exists (
					select from client_brand cb
					join national_account cna on cna.party_id = cb.brand_id
					where cb.location_id = c.party_id
						and daterange(cb.started_on, cb.ended_on) @> ${today}::date
				))`,
		)
		.select(["d.id", "d.name", "c.party_id as client_id"]);
}

export function selectDealClosedOn(db: Transaction<DB>) {
	return db
		.selectFrom("deal_party as c")
		.innerJoin("deal_state as state", "state.deal_id", "c.deal_id")
		.where("c.role", "=", "client")
		.select([
			"c.party_id as client_id",
			sql<string | null>`state.closed_on::text`.as("closed_on"),
		]);
}
