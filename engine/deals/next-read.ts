import { type Expression, sql, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import type { HomeDeal, HomeDeals } from "../../shared/deals.ts";
import { checkInWording } from "../home-steps.ts";
import type { DB } from "../next-database.d.ts";
import { readOldRecordNames } from "../old-record-names.ts";
import { isOpenOrdinaryStep } from "../ordinary-step.ts";
import { filingAttention } from "./attention.ts";
import type { invoiceStatusOf } from "./invoice-occurrence.ts";
import { normalizeBoardPhase, OPEN_BOARD_PHASES } from "./next-board.ts";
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
	const deals = db
		.selectFrom("deal as d")
		.innerJoin("deal_open_name as open", "open.deal_id", "d.id")
		.innerJoin("deal_party as c", (join) =>
			join.onRef("c.deal_id", "=", "d.id").on("c.role", "=", "client"),
		)
		.leftJoin("deal_next_date as next", "next.deal_id", "d.id")
		.where("open.name_key", "is not", null)
		.select(["d.id", "d.name"])
		.orderBy(sql`${filingAttention} is not null`, "desc")
		.orderBy(sql`next.due_on::text`, (order) => order.asc().nullsLast())
		.orderBy("d.name");
	return db
		.selectNoFrom(jsonArrayFrom(deals).as("deals"))
		.executeTakeFirstOrThrow();
}

type HomeStep = { what: string; due_on: string | null };

type HomeDealRow = Pick<HomeDeal, "id" | "name" | "owner" | "phase"> & {
	local: boolean;
	steps: HomeStep[] | null;
	last_summary: string | null;
	last_day: string | null;
	last_touch: string | null;
};

const chicagoDay = (at: Expression<string | null>) =>
	sql<string | null>`(${at} at time zone 'America/Chicago')::date::text`;

// One pass each over the open deals' steps and activity, in the board's order and wording.
const homeDealRows = (db: Transaction<DB>) => sql<{
	deals: HomeDealRow[] | null;
}>`
	with home_deal as materialized (${selectOpenDeals(db, { activeOnly: true })
		.where(notEndedPhase(sql`state.phase`))
		.innerJoin("deal_party as c", (join) =>
			join.onRef("c.deal_id", "=", "d.id").on("c.role", "=", "client"),
		)
		.innerJoin("app_user as owner", "owner.id", "d.owner_user_id")
		.select([
			"d.id",
			"d.name",
			"owner.slug as owner",
			"state.phase",
			"c.party_id as client_id",
			sql<boolean>`not exists (
				select from client_brand cb join national_account cna on cna.party_id = cb.brand_id
				where cb.location_id = c.party_id
					and daterange(cb.started_on, cb.ended_on) @> (now() at time zone 'America/Chicago')::date)`.as(
				"local",
			),
			sql<number>`count(*) over (partition by c.party_id)`.as("client_deals"),
		])}),
	-- Up to three steps and three call follow-ups per deal or client, partners' first.
	home_step as (
		select subject, json_agg(json_build_object('what', what, 'due_on', due_on::text)
			order by due_on nulls last, id) as steps
		from (
			select coalesce(s.deal_id, s.party_id) as subject, s.what, s.due_on, s.id,
				row_number() over (partition by coalesce(s.deal_id, s.party_id), s.call_activity_id is not null
					order by u.is_account_partner desc nulls last, s.due_on nulls last, s.id) as rank
			from next_step s left join app_user u on u.id = s.owner_party_id
			where ${isOpenOrdinaryStep("s")} and (s.deal_id in (select id from home_deal)
				or s.party_id in (select client_id from home_deal))
		) ranked
		where rank <= 3
		group by subject
	),
	home_event as (
		select ab.deal_id, a.id, a.summary, a.happened_at as at,
			a.kind in ('email', 'meeting') or a.kind = 'call' and a.reached as touch
		from activity_about ab join activity a on a.id = ab.activity_id
		where ab.deal_id in (select id from home_deal) and a.kind <> 'note'
		union all
		select deal_id, id, what, done_at, false from next_step
		where deal_id in (select id from home_deal) and status = 'done' and done_at is not null
	),
	home_last as (
		select distinct on (deal_id) deal_id, summary, at,
			max(at) filter (where touch) over (partition by deal_id) as touched_at
		from home_event
		order by deal_id, at desc, id desc
	)
	select json_agg(home_row order by home_row.name, home_row.id) as deals
	from (
		select d.id, d.name, d.owner, d.phase, d.local,
			-- A client's only open deal shows the client's own steps when it has none.
			coalesce(deal_steps.steps, case when d.client_deals = 1 then client_steps.steps end) as steps,
			last.summary as last_summary, ${chicagoDay(sql`last.at`)} as last_day,
			${chicagoDay(sql`last.touched_at`)} as last_touch
		from home_deal d
		left join home_step deal_steps on deal_steps.subject = d.id
		left join home_step client_steps on client_steps.subject = d.client_id
		left join home_last last on last.deal_id = d.id
	) home_row`;

export async function readHomeDeals(db: Transaction<DB>): Promise<HomeDeals> {
	const {
		rows: [answer],
	} = await homeDealRows(db).execute(db);
	const rows = answer?.deals ?? [];
	const names = await readOldRecordNames(
		db,
		rows.flatMap(({ steps }) => steps?.map(({ what }) => what) ?? []),
	);
	return {
		deals: rows.map(
			({
				local,
				phase,
				steps,
				last_summary,
				last_day,
				last_touch,
				...deal
			}): HomeDeal => {
				const column = normalizeBoardPhase(phase);
				const next = steps
					?.map(({ what, due_on }) => ({
						text: checkInWording(what, names).trim(),
						due: due_on,
					}))
					.find(({ text }) => text);
				const summary = last_summary?.trim();
				return {
					...deal,
					phase:
						local && OPEN_BOARD_PHASES.some((open) => open === column)
							? column
							: null,
					next: next ?? null,
					last:
						summary && last_day
							? { text: summary, day: last_day }
							: last_touch
								? { text: null, day: last_touch }
								: null,
				};
			},
		),
	};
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
