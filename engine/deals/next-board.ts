import {
	type Expression,
	type InferResult,
	type RawBuilder,
	sql,
	type Transaction,
} from "kysely";
import { jsonArrayFrom, jsonObjectFrom } from "kysely/helpers/postgres";
import {
	DEAL_BOARD_VERSION,
	DEAL_ITEMS_VERSION,
	type NextDealBoard,
} from "../../shared/deals.ts";
import { checkInWording, stepCopy, stepItemId } from "../home-steps.ts";
import type { DB } from "../next-database.d.ts";
import {
	nameOldRecords,
	type OldRecordNames,
	readOldRecordNames,
} from "../old-record-names.ts";
import { asText } from "../reader.ts";
import {
	attentionFrom,
	boardCardAttention,
	boardPendingSuggestionDays,
	dealAttention,
	unansweredBoardMail,
} from "./attention.ts";
import type { BoardInputs, Scope } from "./board.ts";
import { CLIENT_WEBSITE_ORIGIN } from "./client-website.ts";
import {
	automaticPhaseReceipt,
	automaticPhaseReceipts,
	phaseReceiptFields,
} from "./phase-receipt.ts";
import {
	boardTimeline,
	chicagoDay,
	hasForecastDate,
	planFactsOf,
	planForRead,
} from "./plan-read.ts";
import { CLOSED_PHASES, ENDED_PHASES, notEndedPhase } from "./shared.ts";

export const OPEN_BOARD_PHASES = [
	"pending",
	"research",
	"site_selection",
	"negotiation",
	"legal",
	"due_diligence",
	"closing",
] as const;

type BoardList = "open" | "closed" | "lost";
// Keep this in step with sync_deal_open_name in schema/next.sql.
export const isOpenBoardDeal = sql<boolean>`cohort = 'open'`;
export const eligibleForOpenCount = sql<boolean>`${isOpenBoardDeal} and ${notEndedPhase(sql`phase`)}`;

const legacyOpenBoardPhases = new Map<
	string,
	(typeof OPEN_BOARD_PHASES)[number]
>([
	["On Deck", "pending"],
	["Research", "research"],
	["Site selection", "site_selection"],
	["Negotiation", "negotiation"],
	["Legal", "legal"],
	["Diligence", "due_diligence"],
	["Closing", "closing"],
]);

export function normalizeBoardPhase(phase: string | null) {
	if (phase === "Closed") return "closed";
	return phase === null ? null : (legacyOpenBoardPhases.get(phase) ?? phase);
}

// Local Deals counts only deals placed in a column. National Accounts counts every eligible active deal.
const localBoardPhases = [
	...OPEN_BOARD_PHASES,
	...legacyOpenBoardPhases.keys(),
];
export const countsAsOpenDeal = sql<boolean>`
	client_id is not null and ${eligibleForOpenCount} and operating_state = 'active'
	and (account_client_id is not null or coalesce(phase in (${sql.join(localBoardPhases)}), false))
`;

// Today's board groups by brand and owner as they stand on the partners' calendar day.
const covers = (
	from: Expression<string>,
	to: Expression<string | null>,
	today: string | Expression<string>,
) => sql<boolean>`daterange(${from}, ${to}) @> ${today}::date`;
const dealReason = sql<string | null>`coalesce(d.reason,
	case when imported.renewal_lease_unrecorded then 'renewal' end)`;
// Today's one deal type is the kind, else the reason, under its old slug.
const dealType = sql<string | null>`coalesce(d.kind,
	case d.reason when 'start_up' then 'startup' else ${dealReason} end)`;
const planKindFields = [
	"d.kind",
	dealReason.as("reason"),
	sql<boolean>`d.reason is null and coalesce(imported.renewal_lease_unrecorded, false)`.as(
		"renewal_lease_unrecorded",
	),
] as const;

const planDealFields = [
	"d.id",
	"owner.slug as owner",
	"state.phase",
	sql<"won" | "lost" | null>`state.outcome`.as("outcome"),
	"state.cohort",
	"state.parked",
	"state.phase_entry_basis",
	sql<string | null>`state.phase_entered_on::text`.as("phase_entered_on"),
	sql<string | null>`state.invoiced_on::text`.as("invoiced_on"),
	dealType.as("type"),
	...planKindFields,
] as const;

export function parkingNoteForDisplay(note: Expression<string | null>) {
	const trimmed = sql`nullif(regexp_replace(${note}, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '')`;
	return sql<string | null>`case ${trimmed}
		when 'unverified import — 2026-10-01 records audit; revive if active'
			then 'Imported Oct 1, not yet confirmed. Revive if still active.'
		else ${trimmed}
	end`;
}

export const clientWebsiteOf = (
	db: Transaction<DB>,
	deal: Expression<string>,
	client: Expression<string | null>,
) =>
	db
		.selectFrom("deal_client_website as website")
		.select(
			sql<string>`${CLIENT_WEBSITE_ORIGIN} || '/' || website.slug`.as("url"),
		)
		.where("website.deal_id", "=", deal)
		.where("website.client_party_id", "=", client)
		.where("website.disabled_at", "is", null);

type CurrentPhase = Pick<
	DB["deal_phase_change"],
	"phase" | "happened_at" | "reason" | "changed_at" | "changed_by_job"
>;

export const selectDealState = (db: Transaction<DB>, batched = false) =>
	db
		.selectFrom("deal as d")
		.innerJoin("app_user as owner", "owner.id", "d.owner_user_id")
		.leftJoin("imported_deal_board as imported", "imported.deal_id", "d.id")
		.innerJoin(
			sql<
				DB["deal_state"]
			>`${sql.table(batched ? "board_deal_state" : "deal_state")}`.as("state"),
			"state.deal_id",
			"d.id",
		)
		.leftJoinLateral(
			sql<CurrentPhase>`(select (state.phase_events[1]).*)`.as("p"),
			(join) => join.onTrue(),
		)
		.select(planDealFields)
		.$if(batched, (query) =>
			query
				.leftJoin(
					sql<{ record: unknown }>`board_deal_audit`.as("audit"),
					(join) =>
						join.on(
							sql<boolean>`audit.record = jsonb_build_object('id', d.id)`,
						),
				)
				.leftJoin(
					sql<{ deal_id: string }>`board_activity_dates`.as("activity_dates"),
					"activity_dates.deal_id",
					"d.id",
				)
				.leftJoin(
					sql<{ deal_id: string }>`board_unanswered`.as("unanswered"),
					"unanswered.deal_id",
					"d.id",
				)
				.leftJoin(
					automaticPhaseReceipts(db, true).select("move.deal_id").as("receipt"),
					"receipt.deal_id",
					"d.id",
				)
				.leftJoin(
					sql<{ deal_id: string }>`board_deal_facts`.as("facts"),
					"facts.deal_id",
					"d.id",
				),
		);

const dealFact = <T, Name extends string>(
	batched: boolean,
	name: Name,
	oneDeal: RawBuilder<T>,
) => (batched ? sql<T>`facts.${sql.ref(name)}` : oneDeal).as(name);

const isDealNextStep = sql<boolean>`status = 'open' and item_title is null and call_activity_id is null`;
const isShownItem = sql<boolean>`s.item_title is not null and s.status not in ('cancelled', 'expired')`;
const itemList = sql`coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'title', s.item_title,
	'status', s.status, 'due_on', s.due_on, 'bullets', s.item_bullets, 'source_ref', s.source_ref)
	order by s.created_at, s.id), '[]')`;
const vendorRows = sql`
	select dp.deal_id, dp.role, dp.party_id, p.name,
		case when p.kind = 'company' then jsonb_build_object('name', p.name)
			else (select jsonb_build_object('name', company.name) from party_company pc
				join party company on company.id = pc.company_id where pc.person_id = p.id
				and pc.ended_on is null order by pc.started_on desc nulls last, pc.id limit 1) end as company,
		case when p.kind = 'person' then jsonb_build_object('name', p.name,
			'email', (select address from party_email where party_id = p.id and is_primary),
			'phone', (select concat(number, ' x' || extension) from party_phone where party_id = p.id and is_primary)) end as contact
	from deal_party dp join role r on r.slug = dp.role join party p on p.id = dp.party_id
	where r.category_of = 'vendor'`;
const vendorList = sql`coalesce(jsonb_agg(to_jsonb(vendor) - 'name' - 'deal_id'
	order by vendor.role, vendor.name, vendor.party_id), '[]')`;

// What the board and the deal page both show of a deal. A deal can have no client yet.
export const selectNextDeals = (
	db: Transaction<DB>,
	today:
		| string
		| Expression<string> = sql<string>`(now() at time zone 'America/Chicago')::date`,
	batched = false,
) =>
	selectDealState(db, batched)
		.leftJoin("deal_party as c", (join) =>
			join.onRef("c.deal_id", "=", "d.id").on("c.role", "=", "client"),
		)
		.leftJoin("party as cp", "cp.id", "c.party_id")
		.leftJoin("app_user as parker", "parker.id", "d.parked_by_user_id")
		.leftJoinLateral(
			(eb) =>
				eb
					.selectFrom("client_brand as b")
					.innerJoin("national_account as na", "na.party_id", "b.brand_id")
					.innerJoin("party as ap", "ap.id", "na.party_id")
					.leftJoin("national_account_owner as o", (join) =>
						join
							.onRef("o.account_id", "=", "na.party_id")
							.on((eb) =>
								covers(eb.ref("o.started_on"), eb.ref("o.ended_on"), today),
							),
					)
					.leftJoin("app_user as ao", "ao.id", "o.owner_id")
					.select([
						"na.party_id as account_client_id",
						"ap.name as account_name",
						"ao.slug as account_owner",
					])
					.whereRef("b.location_id", "=", "c.party_id")
					.where((eb) =>
						covers(eb.ref("b.started_on"), eb.ref("b.ended_on"), today),
					)
					.as("a"),
			(join) => join.onTrue(),
		)
		.select((eb) => {
			const phaseAt = eb.ref("p.happened_at");
			return [
				asText(eb.ref("state.closed_on")).as("closed_on"),
				sql<string | null>`case when p.phase = 'dead' then p.reason end`.as(
					"lost_reason",
				),
				"d.name",
				(batched
					? attentionFrom({
							lastActivity: sql`activity_dates.last_activity_at`,
							lastPhase: sql`p.happened_at`,
							unansweredDue: sql`unanswered.due`,
							oldestPendingDay: sql`state.oldest_pending_day`,
						})
					: dealAttention
				).as("attention"),
				"c.party_id as client_id",
				"cp.name as client_name",
				"a.account_client_id",
				"a.account_name",
				"a.account_owner",
				eb
					.case()
					.when("state.outcome", "=", "lost")
					.then(null)
					.else(
						eb.fn.coalesce(
							jsonObjectFrom(
								eb
									.selectFrom("invoice_email as invoice")
									.innerJoin(
										sql<
											Pick<
												DB["deal_phase_change"],
												"deal_id" | "happened_at" | "phase"
											>
										>`${sql.table(batched ? "board_phase_events" : "deal_phase_change")}`.as(
											"prior",
										),
										(join) =>
											join
												.onRef("prior.deal_id", "=", "invoice.deal_id")
												.onRef(
													"prior.happened_at",
													"=",
													"invoice.prior_phase_at",
												),
									)
									.select([
										"invoice.id as event_id",
										"prior.phase as prior_phase",
										"p.reason",
										sql.lit("invoice").as("source"),
										sql.lit(null).as("call"),
										sql.lit(true).as("undoable"),
										...phaseReceiptFields(
											eb.ref("p.phase"),
											phaseAt,
											eb.ref("p.changed_at"),
										),
									])
									.whereRef("invoice.deal_id", "=", "d.id")
									.whereRef("invoice.applied_phase_at", "=", "p.happened_at")
									.whereRef("prior.phase", "<>", "p.phase")
									.where("p.changed_by_job", "=", "lead_stage"),
							),
							batched
								? sql<
										| (InferResult<
												ReturnType<typeof automaticPhaseReceipt>
										  >[number] & { undoable: boolean })
										| null
									>`(select row_to_json(r) from (select receipt.event_id, receipt.prior_phase, receipt.reason, receipt.phase, receipt.evidence_date, receipt.recorded_at, receipt.automatic, receipt.source, receipt.undoable, receipt.call) r where receipt.deal_id is not null)`
								: jsonObjectFrom(
										automaticPhaseReceipt(
											db,
											eb.ref("d.id"),
											phaseAt,
										).$narrowType<{ undoable: boolean }>(),
									),
						),
					)
					.end()
					.as("phase_change"),
				eb
					.case()
					.when("a.account_client_id", "is", null)
					.then("team")
					.else("national_account")
					.end()
					.as("workspace_kind"),
				eb
					.case()
					.when("state.parked", "=", false)
					.then("active")
					.else("parked")
					.end()
					.as("operating_state"),
				"d.parking_reason",
				parkingNoteForDisplay(eb.ref("d.parking_note")).as("parking_note"),
				asText(eb.ref("d.parked_at")).as("parked_at"),
				"parker.slug as parked_by",
				"d.parked_automatically",
			];
		})
		.select([
			dealFact(
				batched,
				"next_date",
				sql<
					string | null
				>`(select due_on::text from deal_next_date where deal_id = d.id)`,
			),
			(batched
				? sql<
						string | null
					>`case when imported.deal_id is not null and audit.market_edited is not true
				then imported.city else facts.market end`
				: sql<
						string | null
					>`case when imported.deal_id is not null and not exists (
				select from change ch where ch.table_name = 'deal' and ch.record = jsonb_build_object('id', d.id)
				and ch.action = 'update' and ch.new_value ? 'market_id'
			) then imported.city else (select name from market where id = d.market_id) end`
			).as("market"),
			"d.market_id",
			(batched
				? sql<number>`coalesce(audit.seen, 0)`
				: sql<number>`(select coalesce(max(ch.id), 0)::float8 from change ch
				where ch.table_name = 'deal' and ch.record = jsonb_build_object('id', d.id))`
			).as("seen"),
			(batched
				? sql<string | null>`activity_dates.last_touch`
				: sql<
						string | null
					>`(select (max(a.happened_at) at time zone 'America/Chicago')::date::text
				from activity_about ab join activity a on a.id = ab.activity_id
				where ab.deal_id = d.id and (a.kind in ('email', 'meeting') or a.kind = 'call' and a.reached))`
			).as("last_touch"),
			dealFact(
				batched,
				"next_step",
				sql<string | null>`(select what from next_step
				where deal_id = d.id and ${isDealNextStep}
				order by created_at desc, id desc limit 1)`,
			),
			dealFact(
				batched,
				"items",
				sql`(select ${itemList} from next_step s where s.deal_id = d.id and ${isShownItem})`,
			),
			dealFact(
				batched,
				"phase_started_on",
				sql`(select coalesce(jsonb_object_agg(phase, started_on), '{}') from (
				select phase, min((happened_at at time zone 'America/Chicago')::date) as started_on
				from deal_phase_change where deal_id = d.id group by phase
			) dates)`,
			),
			dealFact(
				batched,
				"market_agent",
				sql<
					string | null
				>`(select p.name from deal_party dp join party p on p.id = dp.party_id
				where dp.deal_id = d.id and dp.role = 'market_agent'
				order by dp.created_at desc, dp.party_id limit 1)`,
			),
			dealFact(
				batched,
				"vendors",
				sql`(select ${vendorList} from (${vendorRows}) vendor where vendor.deal_id = d.id)`,
			),
		]);

// A passed critical date has simply passed, so the next one is today or later.
const centralToday = sql<string>`(now() at time zone 'America/Chicago')::date`;

export const selectNextDealsWithFacts = (
	db: Transaction<DB>,
	batched = false,
) =>
	selectNextDeals(db, undefined, batched).select((eb) => [
		dealFact(
			batched,
			"next_critical_date",
			jsonObjectFrom(
				eb
					.selectFrom("critical_date as cd")
					.select((eb) => [
						"cd.id",
						"cd.kind",
						asText(eb.ref("cd.due_on")).as("due_on"),
					])
					.whereRef("cd.deal_id", "=", "d.id")
					.where("cd.status", "=", "open")
					.where("cd.due_on", ">=", centralToday)
					.orderBy("cd.due_on")
					.orderBy("cd.id")
					.limit(1),
			),
		),
	]);

// One pass over every deal, so the board runs no per-deal fact lookups.
const boardDealFacts = sql<{ deal_id: string }>`(
	select d.id as deal_id, market.name as market, next_date.due_on::text as next_date,
		next_step.what as next_step, coalesce(items.items, '[]') as items,
		coalesce(dates.phase_started_on, '{}') as phase_started_on, agent.name as market_agent,
		coalesce(vendors.vendors, '[]') as vendors, critical.next_critical_date
	from deal d
	left join market on market.id = d.market_id
	left join deal_next_date next_date on next_date.deal_id = d.id
	left join (
		select distinct on (deal_id) deal_id, what from next_step
		where ${isDealNextStep} order by deal_id, created_at desc, id desc
	) next_step on next_step.deal_id = d.id
	left join (
		select s.deal_id, ${itemList} as items from next_step s where ${isShownItem} group by s.deal_id
	) items on items.deal_id = d.id
	left join board_phase_dates dates on dates.deal_id = d.id
	left join (
		select distinct on (dp.deal_id) dp.deal_id, p.name from deal_party dp join party p on p.id = dp.party_id
		where dp.role = 'market_agent' order by dp.deal_id, dp.created_at desc, dp.party_id
	) agent on agent.deal_id = d.id
	left join (
		select vendor.deal_id, ${vendorList} as vendors from (${vendorRows}) vendor group by vendor.deal_id
	) vendors on vendors.deal_id = d.id
	left join (
		select distinct on (cd.deal_id) cd.deal_id,
			json_build_object('id', cd.id, 'kind', cd.kind, 'due_on', ${asText(sql`cd.due_on`)}) as next_critical_date
		from critical_date cd
		where cd.status = 'open' and cd.due_on >= ${centralToday}
		order by cd.deal_id, cd.due_on, cd.id
	) critical on critical.deal_id = d.id)`;

export function nextBoardQuery(
	db: Transaction<DB>,
	{ workspace, account }: Scope,
	list: BoardList = "open",
) {
	const rows = selectNextDealsWithFacts(db)
		.where("c.party_id", "is not", null)
		.$if(workspace !== "all", (q) =>
			q.where(
				"a.account_client_id",
				workspace === "team" ? "is" : "is not",
				null,
			),
		)
		.$if(account !== null, (q) => q.where("a.account_client_id", "=", account));

	return db
		.selectFrom(rows.as("board"))
		.selectAll()
		.$if(list === "open", (q) =>
			q
				.where(isOpenBoardDeal)
				.orderBy(sql`attention is not null`, "desc")
				.orderBy("next_date", (o) => o.asc().nullsLast()),
		)
		.$if(list === "closed", (q) =>
			q
				.where("outcome", "is distinct from", "lost")
				.where((eb) =>
					eb.or([
						eb("phase", "in", CLOSED_PHASES),
						eb("outcome", "=", "won"),
						eb("closed_on", "is not", null),
						eb("invoiced_on", "is not", null),
					]),
				),
		)
		.$if(list === "lost", (q) => q.where("outcome", "=", "lost"))
		.$if(list !== "open", (q) =>
			q.orderBy("closed_on", (o) => o.desc().nullsLast()),
		)
		.orderBy("name");
}

export const readNextBoardDeals = (
	db: Transaction<DB>,
	scope: Scope,
	list?: BoardList,
) => nextBoardQuery(db, scope, list).execute();

type OpenAction = {
	id: string;
	owner: string | null;
	due_on: string | null;
	seen_change_id: number;
	date_writable: boolean;
	call_follow_up: boolean;
	description: string;
	client_step?: true;
};

// Only the read output changes; the stored wording stays as saved.
export const checkInNextStep =
	(names: OldRecordNames) =>
	<Deal extends { next_step: string | null }>(deal: Deal) => ({
		...deal,
		next_step: deal.next_step && checkInWording(deal.next_step, names),
	});

const boardAction =
	(names: OldRecordNames) =>
	({ call_follow_up, ...action }: OpenAction) => ({
		...action,
		kind: call_follow_up ? ("call_follow_up" as const) : ("ordinary" as const),
		description: checkInWording(action.description, names),
		item_id: stepItemId({ id: action.id, call_follow_up }),
	});

const openActions = (about: RawBuilder<unknown>, clientStep = false) =>
	sql<
		OpenAction[]
	>`(select coalesce(json_agg(action order by due_on nulls last, id), '[]') from (
		select s.id, s.owner, s.due_on, s.call_activity_id is not null as call_follow_up,
			s.what as description, ${!clientStep}::boolean as date_writable,
			(select coalesce(max(ch.id), 0)::float8 from change ch
				where ch.table_name = 'next_step' and ch.record = jsonb_build_object('id', s.id)) as seen_change_id
			${clientStep ? sql`, true as client_step` : sql``}
		from (
			select step.*, u.slug as owner, row_number() over (partition by (step.call_activity_id is not null)
				order by u.is_account_partner desc nulls last, step.due_on nulls last, step.id) as kind_rank
			from next_step step left join app_user u on u.id = step.owner_party_id
			where ${about} and step.status = 'open' and step.item_title is null
		) s
		where s.kind_rank <= 3
	) action)`;

type ClientDeal = {
	client_id: string | null;
	operating_state: string | null;
	phase: string | null;
};

// Each client's deals share a workspace and account, so the scoped rows hold all its open deals.
const openDealsByClient = (deals: ClientDeal[]) =>
	Map.groupBy(
		deals.filter(
			(deal) =>
				deal.operating_state === "active" &&
				!ENDED_PHASES.includes(deal.phase?.toLowerCase() ?? ""),
		),
		(deal) => deal.client_id,
	);

function shownOpenActions(
	deal: {
		operating_state: ClientDeal["operating_state"];
		open_actions: OpenAction[];
		client_actions: OpenAction[];
	},
	clientDealCount: number | undefined,
) {
	return deal.operating_state === "active" &&
		deal.open_actions.length === 0 &&
		clientDealCount === 1
		? deal.client_actions
		: deal.open_actions;
}

export async function readLocalBoardHeadlineRows(
	db: Transaction<DB>,
	shortcut: "all" | "flagged" | "no-next-step",
) {
	const rows = nextBoardQuery(db, { workspace: "team", account: null })
		.where(eligibleForOpenCount)
		.clearOrderBy()
		.clearSelect()
		.select(["owner", "phase", "operating_state", countsAsOpenDeal.as("open")]);
	if (shortcut === "no-next-step") {
		const deals = await rows
			.select([
				"client_id",
				openActions(sql`step.deal_id = board.id`).as("open_actions"),
				openActions(sql`step.party_id = board.client_id`, true).as(
					"client_actions",
				),
			])
			.execute();
		const byClient = openDealsByClient(deals);
		return deals.filter(
			(deal) =>
				!shownOpenActions(deal, byClient.get(deal.client_id)?.length).some(
					({ description }) => description.trim() !== "",
				),
		);
	}
	if (shortcut === "flagged") {
		return readFlaggedBoardDeals(db, { workspace: "team", account: null });
	}
	return rows.execute();
}

export async function readFlaggedBoardDeals(
	db: Transaction<DB>,
	scope: Scope,
	owner?: string,
) {
	const deals = await nextBoardQuery(db, scope)
		.where(eligibleForOpenCount)
		.clearOrderBy()
		.clearSelect()
		.$if(owner !== undefined, (q) => q.where("owner", "=", owner ?? ""))
		.select([
			"id",
			"name",
			"owner",
			"phase",
			"operating_state",
			countsAsOpenDeal.as("open"),
			"attention",
			"outcome",
			"invoiced_on",
			"kind",
			"reason",
			"renewal_lease_unrecorded",
			"type",
		])
		.select((eb) =>
			eb
				.case()
				.when(
					eb.and([
						eb("operating_state", "=", "active"),
						eb("attention", "is", null),
						hasForecastDate(eb.ref("board.id")),
					]),
				)
				.then(
					jsonObjectFrom(
						planFactsOf(db, eb.ref("board.id"), eb.ref("board.kind")),
					),
				)
				.end()
				.as("forecast_facts"),
		)
		.execute();
	return deals.flatMap(({ attention, forecast_facts, ...deal }) => {
		const flag = forecast_facts
			? planForRead({ ...deal, ...forecast_facts, steps: [], attention })
					.attention
			: attention;
		return flag?.reason.trim() ? [{ ...deal, attention: flag }] : [];
	});
}

const boardAccounts = (db: Transaction<DB>) =>
	db
		.selectFrom(
			sql<{
				account_client_id: string;
				account_name: string;
				account_owner: string | null;
				base_version: number;
				account_client_ref: string | null;
				open_deals: number;
				parked_deals: number;
				attention_deals: number;
				overdue_deals: number;
				stale_deals: number;
			}>`(
		select na.party_id as account_client_id, p.name as account_name, u.slug as account_owner,
			coalesce(owner_audit.seen, 0) as base_version,
			(select min(value) from outside_id where party_id = na.party_id
				and source = 'old_system_ref' and value like 'C-%' having count(*) = 1) as account_client_ref,
			count(b.id) filter (where ${countsAsOpenDeal})::int as open_deals,
			count(b.id) filter (where b.operating_state = 'parked')::int as parked_deals,
			count(b.id) filter (where b.operating_state = 'active' and b.attention is not null)::int as attention_deals,
			count(b.id) filter (where b.operating_state = 'active' and exists (
				select from next_step s where s.deal_id = b.id and s.status = 'open'
				and s.item_title is null and s.call_activity_id is null and s.due_on < days.today
			))::int as overdue_deals,
			count(b.id) filter (where b.operating_state = 'active' and (b.last_touch is null or b.last_touch::date < days.today - 14))::int as stale_deals
		from national_account na join party p on p.id = na.party_id
		cross join (select (now() at time zone 'America/Chicago')::date as today) days
		left join national_account_owner o on o.account_id = na.party_id and daterange(o.started_on, o.ended_on) @> days.today
		left join app_user u on u.id = o.owner_id
		left join board_audit owner_audit on owner_audit.table_name = 'national_account_owner'
			and owner_audit.record = jsonb_build_object('id', o.id)
		left join board b on b.account_client_id = na.party_id and ${eligibleForOpenCount}
		group by na.party_id, p.name, u.slug, o.id, owner_audit.seen order by p.name)`.as(
				"accounts",
			),
		)
		.selectAll();

function boardScope({ workspace, account }: Scope) {
	return sql<boolean>`${
		workspace === "all"
			? sql`true`
			: sql`account_client_id is ${workspace === "team" ? sql`null` : sql`not null`}`
	} and ${account === null ? sql`true` : sql`account_client_id = ${account}`}`;
}

type TimelineStep = Omit<
	Parameters<typeof boardTimeline>[0]["steps"][number],
	"label"
> & {
	description: string;
	title: string | null;
};

const boardActivitySource = sql`
	from activity_about ab join activity a on a.id = ab.activity_id
	where ab.deal_id is not null`;
const boardUnanswered = sql<{ deal_id: string }>`(
	select deal_id, min(due) as due from (${unansweredBoardMail}) mail group by deal_id)`;
const openBoardOrder = sql`board.attention is not null desc, board.next_date nulls last, board.name`;

export function readNextDealFilingOptions(db: Transaction<DB>) {
	return db
		.with(
			(cte) => cte("board_activities").materialized(),
			() => sql`(
			select ab.deal_id, a.id, a.kind, a.happened_at ${boardActivitySource})`,
		)
		.with("board_unanswered", () => boardUnanswered)
		.with(
			"activity_dates",
			() => sql`(
			select deal_id, max(happened_at) as last_activity_at
			from board_activities group by deal_id)`,
		)
		.with(
			"board",
			() => sql<{ id: string; name: string }>`(
			select d.id, d.name, dates.due_on::text as next_date,
				${attentionFrom({
					lastActivity: sql`activity_dates.last_activity_at`,
					unansweredDue: sql`unanswered.due`,
					oldestPendingDay: sql`pending.oldest_day`,
				})} as attention
			from deal d
			join deal_party c on c.deal_id = d.id and c.role = 'client'
			join deal_state state on state.deal_id = d.id
			left join activity_dates on activity_dates.deal_id = d.id
			left join board_unanswered unanswered on unanswered.deal_id = d.id
			left join ${boardPendingSuggestionDays} pending on pending.deal_id = d.id
			left join deal_next_date dates on dates.deal_id = d.id
			where ${isOpenBoardDeal})`,
		)
		.selectNoFrom((eb) =>
			jsonArrayFrom(
				eb.selectFrom("board").select(["id", "name"]).orderBy(openBoardOrder),
			).as("deals"),
		)
		.executeTakeFirstOrThrow();
}

export function boardReadQuery(db: Transaction<DB>, scope: Scope) {
	const inScope = boardScope(scope);
	const rows = selectNextDealsWithFacts(db, true).where(
		"c.party_id",
		"is not",
		null,
	);

	return db
		.with(
			(cte) => cte("board_deal_state").materialized(),
			() => sql`(
			select state.*, pending.oldest_day as oldest_pending_day
			from deal_state state
			left join ${boardPendingSuggestionDays} pending on pending.deal_id = state.deal_id)`,
		)
		.with(
			(cte) => cte("board_phase_events").materialized(),
			() => sql`(
			select pc.*, lead(pc.phase) over history as prior_phase,
				lag(pc.happened_at) over history as next_at
			from board_deal_state state cross join lateral unnest(state.phase_events) pc
			window history as (partition by pc.deal_id order by pc.happened_at desc))`,
		)
		.with(
			(cte) => cte("board_phase_spans").materialized(),
			() => sql<{ deal_id: string }>`(
			select deal_id, jsonb_agg(jsonb_build_object('phase', phase, 'from_on',
				case when not (changed_by_job is not distinct from 'old_system'
					and happened_at = changed_at and source_event_id is null and prior_phase is null)
					then (happened_at at time zone 'America/Chicago')::date end,
				'to_on', (next_at at time zone 'America/Chicago')::date) order by happened_at) as spans
			from board_phase_events group by deal_id)`,
		)
		.with(
			"board_phase_dates",
			() => sql`(
			select deal_id, jsonb_object_agg(phase, started_on) as phase_started_on
			from (
				select deal_id, phase, min((happened_at at time zone 'America/Chicago')::date) as started_on
				from board_phase_events
				group by deal_id, phase
			) dates
			group by deal_id)`,
		)
		.with("board_deal_facts", () => boardDealFacts)
		.with(
			(cte) => cte("board_phase").materialized(),
			() => sql`(
			select distinct on (deal_id) *
			from board_phase_events order by deal_id, happened_at desc)`,
		)
		.with(
			(cte) => cte("board_audit").materialized(),
			() => sql`(
			select table_name, record, max(id)::float8 as seen,
				bool_or(action = 'update' and new_value ? 'market_id') as market_edited
			from change
			where table_name in ('deal', 'national_account_owner', 'next_step')
			group by table_name, record)`,
		)
		.with(
			"board_deal_audit",
			() => sql`(
			select record, seen, market_edited
			from board_audit where table_name = 'deal')`,
		)
		.with(
			(cte) => cte("board_activities").materialized(),
			() => sql`(
			select ab.deal_id, a.id, a.kind, a.summary, a.happened_at, a.reached
			${boardActivitySource})`,
		)
		.with("board_unanswered", () => boardUnanswered)
		.with(
			"board_activity_dates",
			() => sql`(
			select deal_id, max(happened_at) as last_activity_at,
				(max(happened_at) filter (where kind in ('email', 'meeting') or kind = 'call' and reached)
					at time zone 'America/Chicago')::date::text as last_touch
			from board_activities group by deal_id)`,
		)
		.with(
			"board_last_step",
			() => sql<{ deal_id: string }>`(
			select distinct on (deal_id) deal_id, id, kind, summary, occurred_at
			from (
				select deal_id, id, kind, summary, happened_at as occurred_at
				from board_activities where kind <> 'note'
				union all
				select deal_id, id, 'completed_action', what, done_at from next_step
				where deal_id is not null and status = 'done' and done_at is not null
			) events
			order by deal_id, occurred_at desc, id desc)`,
		)
		.with(
			(cte) => cte("board_steps").materialized(),
			() => sql`(
			select s.id, s.deal_id, s.party_id, s.status, s.what, s.item_title, s.call_activity_id,
				s.created_at, s.done_at, s.due_on, u.slug as owner, u.is_account_partner, coalesce(audit.seen, 0) as seen
			from next_step s left join app_user u on u.id = s.owner_party_id
			left join board_audit audit on audit.table_name = 'next_step'
				and audit.record = jsonb_build_object('id', s.id))`,
		)
		.with(
			"board_timeline_steps",
			() => sql<{ deal_id: string }>`(
			select deal_id, json_agg(json_build_object(
				'id', id, 'owner', owner, 'status', status, 'description', what, 'title', item_title,
				'set_on', ${chicagoDay(sql`created_at`)}, 'done_on', ${chicagoDay(sql`done_at`)}, 'due_on', due_on::text,
				'change_id', case when status = 'open' then seen end
			) order by created_at, id) as steps
			from board_steps where deal_id is not null and status in ('open', 'done')
			group by deal_id)`,
		)
		.with(
			"board_actions",
			() => sql<{
				subject_id: string;
				client_step: boolean;
				actions: OpenAction[];
			}>`(
			select subject_id, client_step,
				json_agg((
					select case when client_step then (select row_to_json(c) from (select action.*, true as client_step) c)
						else row_to_json(action) end
					from (select id, owner, due_on, call_follow_up, description, date_writable, seen_change_id) action
				) order by due_on nulls last, id) as actions
			from (
				select coalesce(s.deal_id, s.party_id) as subject_id, s.id, s.owner, s.due_on,
					s.call_activity_id is not null as call_follow_up, s.what as description,
					s.deal_id is not null as date_writable, s.deal_id is null as client_step,
					s.seen as seen_change_id,
					row_number() over (partition by (s.deal_id is null), coalesce(s.deal_id, s.party_id),
						(s.call_activity_id is not null)
						order by s.is_account_partner desc nulls last, s.due_on nulls last, s.id) as rank
				from board_steps s
				where num_nonnulls(s.deal_id, s.party_id) = 1 and s.status = 'open' and s.item_title is null
			) ranked
			where rank <= 3 group by subject_id, client_step)`,
		)
		.with(
			(cte) => cte("board").materialized(),
			() =>
				db
					.selectFrom(rows.as("scoped"))
					.selectAll()
					.where(
						sql<boolean>`(${inScope}) or (${isOpenBoardDeal} and (account_client_id is not null or ${scope.workspace === "team"}::boolean))`,
					),
		)
		.selectNoFrom((eb) => {
			const visible = eb.selectFrom("board").selectAll("board").where(inScope);
			const open = visible
				.where(isOpenBoardDeal)
				.leftJoin(
					"board_unanswered as unanswered",
					"unanswered.deal_id",
					"board.id",
				)
				.leftJoin("board_actions as deal_actions", (join) =>
					join
						.onRef("deal_actions.subject_id", "=", "board.id")
						.on("deal_actions.client_step", "=", false),
				)
				.leftJoin("board_actions as client_actions", (join) =>
					join
						.onRef("client_actions.subject_id", "=", "board.client_id")
						.on("client_actions.client_step", "=", true),
				)
				.leftJoin(
					"board_last_step as last_step",
					"last_step.deal_id",
					"board.id",
				)
				.leftJoin(
					"board_phase_spans as phase_spans",
					"phase_spans.deal_id",
					"board.id",
				)
				.leftJoin(
					"board_timeline_steps as timeline",
					"timeline.deal_id",
					"board.id",
				)
				.orderBy(openBoardOrder)
				.select((eb) => [
					boardCardAttention(eb.ref("board.id")).as("card_attention"),
					clientWebsiteOf(db, eb.ref("board.id"), eb.ref("board.client_id")).as(
						"client_portal_url",
					),
					eb
						.case()
						.when("board.operating_state", "=", "active")
						.then(
							jsonObjectFrom(
								planFactsOf(
									db,
									eb.ref("board.id"),
									eb.ref("board.kind"),
									sql`coalesce(phase_spans.spans, '[]'::jsonb)`,
								).select(
									sql<TimelineStep[]>`coalesce(timeline.steps, '[]'::json)`.as(
										"steps",
									),
								),
							),
						)
						.end()
						.as("timeline_facts"),
					sql<OpenAction[]>`coalesce(deal_actions.actions, '[]'::json)`.as(
						"open_actions",
					),
					sql<OpenAction[]>`coalesce(client_actions.actions, '[]'::json)`.as(
						"client_actions",
					),
					sql`to_jsonb(last_step) - 'deal_id' - 'id'`.as("last_step"),
				]);
			const ended = visible
				.orderBy("closed_on", (o) => o.desc().nullsLast())
				.orderBy("name");
			const closed = ended
				.where("outcome", "is distinct from", "lost")
				.where((eb) =>
					eb.or([
						eb("phase", "in", CLOSED_PHASES),
						eb("outcome", "=", "won"),
						eb("closed_on", "is not", null),
						eb("invoiced_on", "is not", null),
					]),
				);
			const forecast = eb
				.selectFrom("board")
				.leftJoin(
					"board_phase_spans as phase_spans",
					"phase_spans.deal_id",
					"board.id",
				)
				.select([
					"account_client_id",
					"id",
					"phase",
					"outcome",
					"owner",
					"kind",
					"reason",
					"renewal_lease_unrecorded",
					"type",
					"invoiced_on",
				])
				.select((eb) =>
					jsonObjectFrom(
						planFactsOf(
							db,
							eb.ref("board.id"),
							eb.ref("board.kind"),
							sql`coalesce(phase_spans.spans, '[]'::jsonb)`,
						),
					)
						.$notNull()
						.as("facts"),
				)
				.where("operating_state", "=", "active")
				.where("attention", "is", null)
				.where((eb) => hasForecastDate(eb.ref("board.id")))
				.where(eligibleForOpenCount)
				.where("account_client_id", "is not", null);
			const headline = eb
				.selectFrom("board")
				.where(sql<boolean>`${scope.workspace === "team"}::boolean`)
				.where(eligibleForOpenCount)
				.where("account_client_id", "is", null)
				.select([
					sql<number>`count(*) filter (where ${countsAsOpenDeal})::int`.as(
						"count",
					),
					sql<number>`count(*) filter (where operating_state = 'parked')::int`.as(
						"parked_count",
					),
				]);
			return [
				jsonArrayFrom(open).as("deals"),
				jsonArrayFrom(closed).as("closed_deals"),
				jsonArrayFrom(ended.where("outcome", "=", "lost")).as("lost_deals"),
				jsonArrayFrom(boardAccounts(db)).as("accounts"),
				jsonArrayFrom(forecast).as("forecastDeals"),
				jsonObjectFrom(headline).$notNull().as("headline"),
			];
		});
}

export async function readNextBoardWithHeadline(
	db: Transaction<DB>,
	input: BoardInputs,
) {
	const scope = {
		workspace: input.workspace ?? "all",
		account: input.account_client_id || null,
	};
	const { deals, closed_deals, lost_deals, accounts, forecastDeals, headline } =
		await boardReadQuery(db, scope).executeTakeFirstOrThrow();
	const openDeals = openDealsByClient(deals);
	const names = await readOldRecordNames(db, [
		...deals.flatMap((deal) => [
			deal.next_step,
			...[...deal.open_actions, ...deal.client_actions].map(
				({ description }) => description,
			),
			...(deal.timeline_facts?.steps.flatMap(({ description, title }) => [
				description,
				title,
			]) ?? []),
		]),
		...[...closed_deals, ...lost_deals].map(({ next_step }) => next_step),
	]);
	const accountsById = new Map(
		accounts.map((account) => [account.account_client_id, account]),
	);
	for (const { facts, ...deal } of forecastDeals) {
		const account =
			deal.account_client_id && accountsById.get(deal.account_client_id);
		if (
			account &&
			planForRead({ ...deal, ...facts, steps: [], attention: null }).attention
		)
			account.attention_deals += 1;
	}
	const board = {
		schema_version: DEAL_BOARD_VERSION,
		actor: input.partner,
		deals: deals.map(({ client_actions, timeline_facts, ...deal }) => {
			const open_actions = shownOpenActions(
				{
					operating_state: deal.operating_state,
					open_actions: deal.open_actions,
					client_actions,
				},
				openDeals.get(deal.client_id)?.length,
			).map(boardAction(names));
			return {
				...checkInNextStep(names)(deal),
				...(timeline_facts
					? boardTimeline({
							...deal,
							...timeline_facts,
							steps: timeline_facts.steps.map((step) => ({
								...step,
								label: stepCopy(
									{
										what: nameOldRecords(step.description, names),
										item_title: step.title && nameOldRecords(step.title, names),
									},
									names,
								).title,
							})),
						})
					: { timeline: null }),
				open_actions,
				item_schema_version: DEAL_ITEMS_VERSION,
				// The list row shows these steps. A date is not required, and a
				// borrowed client step counts when it is the step on the row.
				next_step_required: !open_actions.some(
					(action) => action.description.trim() !== "",
				),
			};
		}),
		closed_deals: closed_deals.map(checkInNextStep(names)),
		lost_deals: lost_deals.map(checkInNextStep(names)),
		accounts,
		open_session: null,
	} satisfies NextDealBoard;
	return { board, headline };
}

export async function readNextBoard(db: Transaction<DB>, input: BoardInputs) {
	return (await readNextBoardWithHeadline(db, input)).board;
}
