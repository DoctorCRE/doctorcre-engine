import { type Expression, sql, type Transaction } from "kysely";
import type { DB } from "../next-database.d.ts";
import {
	boardClosedOn,
	boardPhase,
	CLOSED_PHASES,
	ENDED_PHASES,
} from "./shared.ts";

type DealPhase = Pick<DB["deal_phase_change"], "phase" | "happened_at">;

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

const latestDealPhase = sql<DealPhase>`(select pc.phase, pc.happened_at
	from deal_phase_change pc where pc.deal_id = d.id
	order by pc.happened_at desc limit 1)`.as<"p">(sql`p`);

// Equivalent to openBoardDeal without the last_close join: a non-ended current phase never closes.
const openDealPhase = sql<boolean>`case
	when imported.phase is not null and imported.phase_at is not distinct from p.happened_at
		then imported.outcome is null and imported.closed_on is null
			and imported.phase not in (${sql.join(ENDED_PHASES)})
	else p.phase is null or p.phase not in (${sql.join(ENDED_PHASES)})
end`;

const notInvoicedDeal = sql<boolean>`not exists (
	select from commission_payment cp where cp.deal_id = d.id and cp.invoiced_on is not null
) and not exists (
	select from imported_deal_invoiced idi where idi.deal_id = d.id
)`;

export const OPEN_DEAL_TABLES = [
	"deal",
	"imported_deal_board",
	"deal_phase_change",
	"commission_payment",
	"imported_deal_invoiced",
] as const;

export function selectOpenDeals(
	db: Transaction<DB>,
	options: { activeOnly?: boolean } = {},
) {
	return db
		.selectFrom("deal as d")
		.leftJoin("imported_deal_board as imported", "imported.deal_id", "d.id")
		.leftJoinLateral(latestDealPhase, (join) => join.onTrue())
		.$if(Boolean(options.activeOnly), (q) =>
			q.where("d.parking_reason", "is", null),
		)
		.where(openDealPhase)
		.where(notInvoicedDeal);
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
			sql<boolean>`(coalesce(${boardPhase} in (${sql.join(LOCAL_BOARD_PHASES)}), false)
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
		.innerJoin("deal as d", "d.id", "c.deal_id")
		.leftJoin("imported_deal_board as imported", "imported.deal_id", "d.id")
		.leftJoinLateral(latestDealPhase, (join) => join.onTrue())
		.leftJoinLateral(
			sql<{ happened_at: string }>`(select pc.happened_at
				from deal_phase_change pc
				where pc.deal_id = d.id and pc.phase = 'closed'
					and p.phase in (${sql.join(CLOSED_PHASES)})
				order by pc.happened_at desc limit 1)`.as<"last_close">(
				sql`last_close`,
			),
			(join) => join.onTrue(),
		)
		.where("c.role", "=", "client")
		.select([
			"c.party_id as client_id",
			sql<string | null>`(${boardClosedOn})::text`.as("closed_on"),
		]);
}
