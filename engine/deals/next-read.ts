import { type Expression, sql, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import type { DB } from "../next-database.d.ts";
import { attentionFrom } from "./attention.ts";
import type { invoiceStatusOf } from "./invoice-occurrence.ts";
import { notEndedPhase } from "./shared.ts";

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

export function readFilingDeals(db: Transaction<DB>) {
	// The open-name index already accounts for invoicing, so sorting can skip the invoice joins in deal_state.
	const attention = attentionFrom({
		active: sql<boolean>`d.parking_reason is null`,
		lastPhase: sql`(select max(happened_at) from deal_phase_change where deal_id = d.id)`,
	});
	const deals = db
		.selectFrom("deal as d")
		.innerJoin("deal_open_name as open", "open.deal_id", "d.id")
		.innerJoin("deal_party as c", (join) =>
			join.onRef("c.deal_id", "=", "d.id").on("c.role", "=", "client"),
		)
		.leftJoin("deal_next_date as next", "next.deal_id", "d.id")
		.where("open.name_key", "is not", null)
		.select(["d.id", "d.name"])
		.orderBy(sql`${attention} is not null`, "desc")
		.orderBy(sql`next.due_on::text`, (order) => order.asc().nullsLast())
		.orderBy("d.name");
	return db
		.selectNoFrom(jsonArrayFrom(deals).as("deals"))
		.executeTakeFirstOrThrow();
}

// Callers correlate on their own `d`, so these aliases must not shadow it.
export function openDealExists(
	db: Transaction<DB>,
	dealId: Expression<string | null>,
	options: { activeOnly?: boolean } = {},
) {
	return sql<boolean>`exists (${db
		.selectFrom("deal as open_deal_row")
		.innerJoin(
			"deal_state as open_deal_state",
			"open_deal_state.deal_id",
			"open_deal_row.id",
		)
		.$if(Boolean(options.activeOnly), (q) =>
			q.where("open_deal_state.parked", "=", false),
		)
		.where("open_deal_state.cohort", "=", "open")
		.where("open_deal_row.id", "=", dealId)
		.select(sql.lit(1).as("open"))})`;
}

export function selectOpenClientDeals(
	db: Transaction<DB>,
	today:
		| string
		| Expression<string> = sql<string>`(now() at time zone 'America/Chicago')::date`,
) {
	return selectOpenDeals(db, { activeOnly: true })
		.where(notEndedPhase(sql`state.phase`))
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

export const invoiceFactsOf = (
	deal: Expression<string>,
	allocated: Expression<boolean | null>,
) =>
	sql<Parameters<typeof invoiceStatusOf>[0]>`jsonb_build_object(
		'gross', (select gross::text from commission where deal_id = ${deal}),
		'split_ready', coalesce(${allocated}, false) and exists (
			select from commission where deal_id = ${deal} and gross is not null),
		'occurrences', coalesce((select jsonb_agg(jsonb_build_object('invoiced_on', i.invoiced_on::text))
			from deal_invoice i where i.deal_id = ${deal}), '[]'::jsonb),
		'installments', coalesce((select jsonb_agg(jsonb_build_object('amount', p.amount::text,
			'received_on', case when isfinite(p.received_on) then p.received_on::text end))
			from commission_payment p where p.deal_id = ${deal}), '[]'::jsonb)
	)`;
