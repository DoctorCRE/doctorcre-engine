import {
	type Expression,
	type InferResult,
	sql,
	type Transaction,
} from "kysely";
import { jsonArrayFrom, jsonObjectFrom } from "kysely/helpers/postgres";
import {
	type BoardCohortCounts,
	type BoardInclude,
	DEAL_BOARD_VERSION,
	DEAL_ITEMS_VERSION,
	type DealCardAttention,
	type NextDealBoard,
} from "../../shared/deals.ts";
import { autoReply } from "../commitments.ts";
import { checkInWording, stepCopy, stepItemId } from "../home-steps.ts";
import type { DB } from "../next-database.d.ts";
import {
	nameOldRecords,
	type OldRecordNames,
	readOldRecordNames,
} from "../old-record-names.ts";
import { asText } from "../reader.ts";
import { dealAttention } from "./attention.ts";
import type { BoardInputs, Scope } from "./board.ts";
import { CLIENT_WEBSITE_ORIGIN } from "./client-website.ts";
import {
	dateReviewReason,
	dateSourceReference,
	documentProposal,
} from "./date-review.ts";
import {
	automaticPhaseReceipt,
	automaticPhaseReceipts,
	phaseReceiptFields,
} from "./phase-receipt.ts";
import { forecastDateKinds } from "./plan.ts";
import {
	boardTimeline,
	chicagoDay,
	hasForecastDate,
	planFactsOf,
	planForRead,
	workflowPlanOf,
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
const isClosedBoardState = sql<boolean>`state.outcome is distinct from 'lost' and (
	state.phase in (${sql.join(CLOSED_PHASES)})
	or state.outcome = 'won'
	or state.closed_on is not null
	or state.invoiced_on is not null
)`;
const stateCohortFilter = (cohort: BoardInclude) =>
	// Negative predicates avoid PG's 0.5% DEFAULT_EQ_SEL on materialized CTE columns,
	// keeping hash joins instead of collapsing to 1-row nested loops.
	cohort === "open"
		? sql<boolean>`state.cohort <> 'closed_won' and state.cohort <> 'lost'`
		: cohort === "closed"
			? sql<boolean>`state.cohort <> 'open' and state.cohort <> 'lost' and ${isClosedBoardState}`
			: cohort === "lost"
				? sql<boolean>`state.cohort <> 'open' and state.cohort <> 'closed_won'`
				: sql<boolean>`true`;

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

function parsePortalOrigin(value?: string | null): string | null {
	const origin = URL.parse(value ?? "");
	return origin?.protocol === "https:" && origin.href === `${origin.origin}/`
		? origin.origin
		: null;
}

const portalUrlSql = (
	origin: string | null,
	releaseId: Expression<string | null>,
	redirectId: Expression<string | null>,
	legacySlug: Expression<string | null>,
) => sql<string | null>`case
	when ${releaseId} is not null then
		case when ${origin}::text is not null then
			${origin}::text || '/w/' || coalesce(${redirectId}, ${releaseId})
		end
	when ${legacySlug} is not null then
		${CLIENT_WEBSITE_ORIGIN} || '/' || ${legacySlug}
end`;

export const clientWebsiteOf = (
	deal: Expression<string>,
	client: Expression<string | null>,
	portalOrigin?: string | null,
) => {
	const origin = parsePortalOrigin(portalOrigin);
	return sql<string | null>`(
		select ${portalUrlSql(
			origin,
			sql.ref("portal.id"),
			sql.ref("portal.redirect_id"),
			sql.ref("legacy.slug"),
		)}
		from (values (1)) as single_row(n)
		left join lateral (
			select release.id, redirect.id as redirect_id
			from portal_release release
			left join portal_website_redirect redirect
				on redirect.deal_id = release.deal_id
				and redirect.disabled_at is null
			where release.deal_id = ${deal}
				and release.kind = 'website_revision'
				and release.withdrawn_at is null
			order by release.released_at desc, release.id desc
			limit 1
		) portal on true
		left join lateral (
			select website.slug
			from deal_client_website website
			where website.deal_id = ${deal}
				and website.client_party_id = ${client}
				and website.disabled_at is null
			limit 1
		) legacy on portal.id is null
	)`;
};

type CurrentPhase = Pick<
	DB["deal_phase_change"],
	"phase" | "happened_at" | "reason" | "changed_at" | "changed_by_job"
>;

type BoardStateRow = DB["deal_state"] & {
	oldest_pending_day: string | null;
	last_decided_day: string | null;
};

type DealAttention = { reason: string; since: string } | null;

// Keep in step with attention.ts: a pure CASE over pre-aggregated CTE columns avoids per-deal SubPlans.
const batchedAttention = (today: Expression<string>) => sql<DealAttention>`
	case
		when state.cohort = 'open' and not state.parked then
			case
				when step_facts.late_step_due_on is not null then
					jsonb_build_object('reason', 'Late step', 'since', (step_facts.late_step_due_on + 1)::text)
				when cd_facts.urgent_due is not null then
					jsonb_build_object('reason', 'Date due within 7d', 'since', (cd_facts.urgent_due - 7)::text)
				when not coalesce(step_facts.has_open_step, false) and state.oldest_pending_day is null then
					jsonb_build_object('reason', 'No next step', 'since', greatest(
						(d.created_at at time zone 'America/Chicago')::date,
						step_facts.last_ended_step_day,
						state.last_decided_day
					)::text)
				when unanswered.due <= ${today} then
					jsonb_build_object('reason', 'Email unanswered · 2d', 'since', unanswered.due::text)
				when state.oldest_pending_day + 2 <= ${today} then
					jsonb_build_object('reason', 'Suggestion waiting 2d', 'since', (state.oldest_pending_day + 2)::text)
				when greatest(
					(d.created_at at time zone 'America/Chicago')::date,
					(activity_dates.last_activity_at at time zone 'America/Chicago')::date,
					(step_facts.last_step_created_at at time zone 'America/Chicago')::date,
					(step_facts.last_step_done_at at time zone 'America/Chicago')::date,
					(p.happened_at at time zone 'America/Chicago')::date
				) + 14 <= ${today} then
					jsonb_build_object('reason', 'Quiet 14d', 'since', (greatest(
						(d.created_at at time zone 'America/Chicago')::date,
						(activity_dates.last_activity_at at time zone 'America/Chicago')::date,
						(step_facts.last_step_created_at at time zone 'America/Chicago')::date,
						(step_facts.last_step_done_at at time zone 'America/Chicago')::date,
						(p.happened_at at time zone 'America/Chicago')::date
					) + 14)::text)
				when overdue_inv.oldest_overdue_due_on is not null then
					jsonb_build_object('reason', 'Invoice overdue', 'since', (overdue_inv.oldest_overdue_due_on + 1)::text)
			end
		when state.cohort = 'closed_won' and overdue_inv.oldest_overdue_due_on is not null then
			jsonb_build_object('reason', 'Invoice overdue', 'since', (overdue_inv.oldest_overdue_due_on + 1)::text)
	end`;

const batchedCardAttention = (today: Expression<string>) =>
	sql<DealCardAttention | null>`
	case when not board.parked then coalesce(
		case when cd_facts.urgent_due is not null then
			jsonb_build_object(
				'label', case
					when cd_facts.urgent_due = ${today} then 'Date today'
					else concat('Date in ', cd_facts.urgent_due - ${today}, 'd')
				end,
				'reason', concat('Critical date due ', cd_facts.urgent_due, '.')
			)
		end,
		case when unanswered.due <= ${today} then
			jsonb_build_object('label', 'Reply due', 'reason', 'Email unanswered · 2d'::text)
		end,
		cd_facts.proposed_card_attention
	) end`;

export const selectDealState = (db: Transaction<DB>, batched = false) =>
	db
		.selectFrom("deal as d")
		.innerJoin("app_user as owner", "owner.id", "d.owner_user_id")
		.leftJoin("imported_deal_board as imported", "imported.deal_id", "d.id")
		.innerJoin(
			sql<BoardStateRow>`${sql.table(batched ? "board_deal_state" : "deal_state")}`.as(
				"state",
			),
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
				.leftJoin("market as market_ref", "market_ref.id", "d.market_id")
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
					sql<{
						deal_id: string;
						receipt:
							| (InferResult<
									ReturnType<typeof automaticPhaseReceipt>
							  >[number] & { undoable: boolean })
							| null;
					}>`board_invoice_phase`.as("invoice_receipt"),
					"invoice_receipt.deal_id",
					"d.id",
				)
				.leftJoin(
					sql<{ deal_id: string }>`board_step_summary`.as("step_facts"),
					"step_facts.deal_id",
					"d.id",
				)
				.leftJoin(
					sql<{ deal_id: string }>`board_next_date`.as("next_date_fact"),
					"next_date_fact.deal_id",
					"d.id",
				)
				.leftJoin(
					sql<{ deal_id: string }>`board_phase_dates`.as("phase_dates"),
					"phase_dates.deal_id",
					"d.id",
				)
				.leftJoin(
					sql<{ deal_id: string }>`board_market_agent`.as("agent_fact"),
					"agent_fact.deal_id",
					"d.id",
				)
				.leftJoin(
					sql<{ deal_id: string }>`board_vendors`.as("vendor_fact"),
					"vendor_fact.deal_id",
					"d.id",
				)
				.leftJoin(
					sql<{ deal_id: string }>`board_critical_dates`.as("cd_facts"),
					"cd_facts.deal_id",
					"d.id",
				)
				.leftJoin(
					sql<{ deal_id: string }>`board_overdue_invoice`.as("overdue_inv"),
					"overdue_inv.deal_id",
					"d.id",
				),
		);

const isDealNextStep = sql<boolean>`status = 'open' and item_title is null and call_activity_id is null`;
const isShownItem = sql<boolean>`s.item_title is not null and s.status not in ('cancelled', 'expired')`;
const itemObject = sql`jsonb_build_object('id', s.id, 'title', s.item_title,
	'status', s.status, 'due_on', s.due_on, 'bullets', s.item_bullets, 'source_ref', s.source_ref)`;
const itemList = sql`coalesce(jsonb_agg(${itemObject} order by s.created_at, s.id), '[]')`;
const vendorRows = sql`
	select dp.deal_id, dp.role, dp.party_id, p.name,
		case when p.kind = 'company' then jsonb_build_object('name', p.name)
			when vc.company_name is not null then jsonb_build_object('name', vc.company_name) end as company,
		case when p.kind = 'person' then jsonb_build_object('name', p.name,
			'email', vpe.address,
			'phone', case when vpp.party_id is not null then concat(vpp.number, ' x' || vpp.extension) end) end as contact
	from deal_party dp
	join role r on r.slug = dp.role
	join party p on p.id = dp.party_id
	left join lateral (
		select company.name as company_name from party_company pc
		join party company on company.id = pc.company_id
		where p.kind <> 'company' and pc.person_id = p.id and pc.ended_on is null
		order by pc.started_on desc nulls last, pc.id limit 1
	) vc on true
	left join party_email vpe on p.kind = 'person' and vpe.party_id = p.id and vpe.is_primary
	left join party_phone vpp on p.kind = 'person' and vpp.party_id = p.id and vpp.is_primary
	where r.category_of = 'vendor'`;
const vendorList = sql`coalesce(jsonb_agg(jsonb_build_object(
	'role', vendor.role, 'party_id', vendor.party_id, 'company', vendor.company, 'contact', vendor.contact)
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
				(batched ? batchedAttention(centralToday) : dealAttention).as(
					"attention",
				),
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
							batched
								? sql<
										| (InferResult<
												ReturnType<typeof automaticPhaseReceipt>
										  >[number] & { undoable: boolean })
										| null
									>`invoice_receipt.receipt`
								: jsonObjectFrom(
										eb
											.selectFrom("invoice_email as invoice")
											.innerJoin("deal_phase_change as prior", (join) =>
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
											.whereRef(
												"invoice.applied_phase_at",
												"=",
												"p.happened_at",
											)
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
			(batched
				? sql<string | null>`next_date_fact.due_on::text`
				: sql<
						string | null
					>`(select due_on::text from deal_next_date where deal_id = d.id)`
			).as("next_date"),
			(batched
				? sql<
						string | null
					>`case when imported.deal_id is not null and audit.market_edited is not true
				then imported.city else market_ref.name end`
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
			(batched
				? sql<string | null>`step_facts.next_step`
				: sql<string | null>`(select what from next_step
				where deal_id = d.id and ${isDealNextStep}
				order by created_at desc, id desc limit 1)`
			).as("next_step"),
			(batched
				? sql`coalesce(step_facts.items, '[]'::jsonb)`
				: sql`(select ${itemList} from next_step s where s.deal_id = d.id and ${isShownItem})`
			).as("items"),
			(batched
				? sql`coalesce(phase_dates.phase_started_on, '{}'::jsonb)`
				: sql`(select coalesce(jsonb_object_agg(phase, started_on), '{}') from (
				select phase, min((happened_at at time zone 'America/Chicago')::date) as started_on
				from deal_phase_change where deal_id = d.id group by phase
			) dates)`
			).as("phase_started_on"),
			(batched
				? sql<string | null>`agent_fact.name`
				: sql<
						string | null
					>`(select p.name from deal_party dp join party p on p.id = dp.party_id
				where dp.deal_id = d.id and dp.role = 'market_agent'
				order by dp.created_at desc, dp.party_id limit 1)`
			).as("market_agent"),
			(batched
				? sql`coalesce(vendor_fact.vendors, '[]'::jsonb)`
				: sql`(select ${vendorList} from (${vendorRows}) vendor where vendor.deal_id = d.id)`
			).as("vendors"),
		]);

// A passed critical date has simply passed, so the next one is today or later.
const centralToday = sql<string>`(now() at time zone 'America/Chicago')::date`;

export type NextDate = {
	id: string;
	kind: string;
	due_on: string;
	status: "open" | "proposed";
	label: string | null;
};
const nextDate = sql`json_build_object('id', cd.id, 'kind', cd.kind, 'due_on', ${asText(sql`cd.due_on`)},
	'status', cd.status, 'label', case when cd.status = 'proposed' then 'Proposed' end)`;
const nextDateFilter = sql`cd.due_on >= ${centralToday} and (cd.status = 'open' or ${documentProposal})`;
const nextDateOrder = sql`(cd.status = 'open') desc, cd.due_on, cd.id`;

export const selectNextDealsWithFacts = (
	db: Transaction<DB>,
	batched = false,
) =>
	selectNextDeals(db, undefined, batched).select(
		(batched
			? sql<NextDate | null>`cd_facts.next_critical_date`
			: sql<NextDate | null>`(select ${nextDate} from critical_date cd
				where cd.deal_id = d.id and ${nextDateFilter}
				order by ${nextDateOrder} limit 1)`
		).as("next_critical_date"),
	);

// Single-pass CTEs shared by boardReadQuery and nextBoardQuery so multi-deal reads never loop per deal.
export const boardUnansweredSql = sql<{ deal_id: string }>`(
	with partner_addr as (
		select distinct pe.address
		from app_user u join party_email pe on pe.party_id = u.id
		where u.is_account_partner
	),
	counterparty_addr as materialized (
		select distinct dp.deal_id, pe.address
		from deal_party dp
		join board_active_open ao on ao.deal_id = dp.deal_id
		join party_email pe on pe.party_id = dp.party_id
		where dp.role in ('client', 'client_contact', 'listing_agent', 'landlord_rep')
	),
	deal_emails as (
		select ba.deal_id, ba.happened_at, e.conversation_id,
			(pa.address is not null) as is_partner,
			(ca.address is not null and pa.address is null) as is_counterparty
		from board_activities ba
		join board_active_open ao on ao.deal_id = ba.deal_id
		join (
			select activity_id, conversation_id, sender, subject, authored, body
			from email offset 0
		) e on e.activity_id = ba.id
		left join partner_addr pa on pa.address = e.sender
		left join counterparty_addr ca on ca.deal_id = ba.deal_id and ca.address = e.sender
		-- Evaluate autoReply regexes only after hash-joining email for active open deals.
		where ba.kind = 'email'
			and case when pa.address is not null or ca.address is not null
				then not ${autoReply("e")} else false end
	),
	with_replies as (
		select deal_id, happened_at, conversation_id, is_counterparty,
			max(happened_at) filter (where is_partner) over (partition by deal_id) as max_partner_any,
			max(happened_at) filter (where is_partner and conversation_id is not null)
				over (partition by deal_id, conversation_id) as max_partner_conv
		from deal_emails
	),
	oldest as (
		select deal_id, min((happened_at at time zone 'America/Chicago')::date) as day
		from with_replies
		where is_counterparty
			and (
				(conversation_id is null and (max_partner_any is null or max_partner_any <= happened_at))
				or (conversation_id is not null and (max_partner_conv is null or max_partner_conv <= happened_at))
			)
		group by deal_id
	)
	select deal_id,
		(day + case extract(isodow from day)::int
			when 4 then 4
			when 5 then 4
			when 6 then 3
			else 2
		end)::date as due
	from oldest)`;

const boardStepSummarySql = sql<{ deal_id: string }>`(
	select s.deal_id,
		(array_agg(s.what order by s.created_at desc, s.id desc)
			filter (where s.status = 'open' and s.item_title is null and s.call_activity_id is null))[1] as next_step,
		coalesce(jsonb_agg(${itemObject} order by s.created_at, s.id) filter (where ${isShownItem}), '[]'::jsonb) as items,
		min(s.due_on) filter (where s.status = 'open' and s.item_title is null and s.due_on < ${centralToday}) as late_step_due_on,
		bool_or(s.status = 'open' and s.item_title is null) as has_open_step,
		bool_or(s.status = 'open' and s.item_title is null and s.call_activity_id is null and s.due_on < ${centralToday}) as has_overdue_ordinary_step,
		greatest(
			max((s.done_at at time zone 'America/Chicago')::date)
				filter (where s.item_title is null and s.status <> 'open' and s.done_at is not null),
			max((s.resolved_at at time zone 'America/Chicago')::date)
				filter (where s.item_title is null and s.status <> 'open' and s.resolved_at is not null)
		) as last_ended_step_day,
		max(s.created_at) as last_step_created_at,
		max(s.done_at) as last_step_done_at
	from board_steps s
	where s.deal_id is not null
	group by s.deal_id)`;

const boardNextDateSql = sql<{ deal_id: string }>`(
	select distinct on (s.deal_id) s.deal_id, s.due_on
	from board_steps s
	where s.deal_id is not null and s.item_title is null and (
		s.status = 'open' or (
			(s.id, s.done_at) in (select p.next_step_id, p.decided_at from board_proposal_rows p where p.keeps_deal_date)
			and not exists (
				select from board_steps newer where newer.deal_id = s.deal_id
					and newer.item_title is null and newer.created_at > s.done_at
					and (newer.call_activity_id is not null) = (s.call_activity_id is not null)
			)
		)
	)
	order by s.deal_id, (s.call_activity_id is not null), s.created_at desc, s.id desc)`;

const boardVendorsSql = (cohortFilter: BoardInclude) => sql<{
	deal_id: string;
}>`(
	select vendor.deal_id, ${vendorList} as vendors
	from (
		select dp.deal_id, dp.role, dp.party_id, p.name,
			case when p.kind = 'company' then jsonb_build_object('name', p.name)
				when vc.company_name is not null then jsonb_build_object('name', vc.company_name) end as company,
			case when p.kind = 'person' then jsonb_build_object('name', p.name,
				'email', vpe.address,
				'phone', case when vpp.party_id is not null then concat(vpp.number, ' x' || vpp.extension) end) end as contact
		from deal_party dp
		join board_deal_state state on state.deal_id = dp.deal_id and ${stateCohortFilter(cohortFilter)}
		join role r on r.slug = dp.role and r.category_of = 'vendor'
		join party p on p.id = dp.party_id
		left join (
			select distinct on (pc.person_id) pc.person_id, company.name as company_name
			from party_company pc join party company on company.id = pc.company_id
			where pc.ended_on is null
			order by pc.person_id, pc.started_on desc nulls last, pc.id
		) vc on p.kind <> 'company' and vc.person_id = p.id
		left join party_email vpe on p.kind = 'person' and vpe.party_id = p.id and vpe.is_primary
		left join party_phone vpp on p.kind = 'person' and vpp.party_id = p.id and vpp.is_primary
	) vendor
	group by vendor.deal_id)`;

const boardCriticalDatesSql = (cohortFilter: BoardInclude) => sql<{
	deal_id: string;
}>`(
	with superseded as (
		select distinct supersedes_id from document where supersedes_id is not null
	)
	select cd.deal_id,
		(array_agg(${nextDate} order by ${nextDateOrder})
			filter (where cd.due_on >= ${centralToday}
				and (cd.status = 'open' or (cd.status = 'proposed' and cd.document_id is not null and sup.supersedes_id is null))))[1] as next_critical_date,
		min(cd.due_on)
			filter (where (cd.status = 'open' or (cd.status = 'proposed' and cd.document_id is null))
				and cd.due_on between ${centralToday} and ${centralToday} + 7) as urgent_due,
		(array_agg(jsonb_build_object('label', 'Date proposed', 'reason', concat('Review ', cd.due_on, ' from ', doc.name, '.'))
			order by cd.due_on, cd.id)
			filter (where cd.status = 'proposed' and cd.document_id is not null and sup.supersedes_id is null and doc.id is not null))[1] as proposed_card_attention,
		coalesce(bool_or(cd.status in ('open', 'proposed') and cd.kind in (${sql.join(forecastDateKinds)})), false) as has_forecast_date
	from (select * from critical_date offset 0) cd
	join board_deal_state state on state.deal_id = cd.deal_id and ${stateCohortFilter(cohortFilter)}
	left join superseded sup on sup.supersedes_id = cd.document_id
	left join document doc on doc.id = cd.document_id
	group by cd.deal_id)`;

const boardOverdueInvoiceSql = (cohortFilter: BoardInclude) => sql<{
	deal_id: string;
}>`(
	select cp.deal_id, min(cp.due_on) as oldest_overdue_due_on
	from commission_payment cp
	join board_deal_state state on state.deal_id = cp.deal_id and ${stateCohortFilter(cohortFilter)}
	where cp.invoiced_on is not null and cp.received_on is null and cp.due_on is not null
		and cp.due_on < ${centralToday}
	group by cp.deal_id)`;

const boardInvoicePhaseSql = (cohortFilter: BoardInclude) => sql<{
	deal_id: string;
}>`(
	select invoice.deal_id,
		json_build_object(
			'event_id', invoice.id,
			'prior_phase', prior.phase,
			'reason', (state.phase_events[1]).reason,
			'source', 'invoice',
			'call', null,
			'undoable', true,
			'phase', (state.phase_events[1]).phase,
			'evidence_date', ${asText(sql`(((state.phase_events[1]).happened_at) at time zone 'America/Chicago')::date`)},
			'recorded_at', ${asText(sql`(state.phase_events[1]).changed_at`)},
			'automatic', true
		) as receipt
	from board_deal_state state
	join invoice_email invoice
		on invoice.deal_id = state.deal_id
		and invoice.applied_phase_at = (state.phase_events[1]).happened_at
	join board_phase_events prior
		on prior.deal_id = invoice.deal_id
		and prior.happened_at = invoice.prior_phase_at
		and prior.phase <> (state.phase_events[1]).phase
	where ${stateCohortFilter(cohortFilter)}
		and state.outcome is distinct from 'lost'
		and (state.phase_events[1]).changed_by_job = 'lead_stage')`;

function withBoardBaseCtes(
	db: Transaction<DB>,
	options: {
		auditTables: readonly string[];
		needUnanswered: boolean;
		needStepAudit: boolean;
		cohortFilter: BoardInclude;
	},
) {
	const cohort = stateCohortFilter(options.cohortFilter);
	const needPhaseReceipts = options.cohortFilter !== "lost";
	const needOverdueInvoice = options.cohortFilter !== "lost";
	return db
		.with(
			(cte) => cte("board_proposal_rows").materialized(),
			() => sql`(
			select deal_id, status, created_at, decided_at, next_step_id, keeps_deal_date
			from proposal
			where deal_id is not null or keeps_deal_date)`,
		)
		.with(
			(cte) => cte("board_deal_state").materialized(),
			() => sql`(
			select state.*, pending.oldest_pending_day, pending.last_decided_day
			from deal_state state
			left join (
				select deal_id,
					min((created_at at time zone 'America/Chicago')::date) filter (where status = 'pending') as oldest_pending_day,
					max((decided_at at time zone 'America/Chicago')::date) filter (where status <> 'pending' and decided_at is not null) as last_decided_day
				from board_proposal_rows
				where deal_id is not null
				group by deal_id
			) pending on pending.deal_id = state.deal_id)`,
		)
		.with(
			(cte) => cte("board_active_open").materialized(),
			() =>
				options.needUnanswered
					? sql`(select deal_id from board_deal_state where cohort <> 'closed_won' and cohort <> 'lost' and not parked)`
					: sql`(select null::uuid as deal_id where false)`,
		)
		.with(
			(cte) => cte("board_phase_events").materialized(),
			() => sql`(
			select pc.*, lead(pc.phase) over history as prior_phase,
				lag(pc.happened_at) over history as next_at
			from board_deal_state state cross join lateral unnest(state.phase_events) pc
			where ${cohort}
			window history as (partition by pc.deal_id order by pc.happened_at desc))`,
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
		.with(
			(cte) => cte("board_phase").materialized(),
			() =>
				needPhaseReceipts
					? sql`(
					select latest.* from (
						select distinct on (deal_id) *
						from board_phase_events order by deal_id, happened_at desc
					) latest
					where latest.call_move_id is not null
						or exists (
							select from imported_automatic_phase_move m
							where m.deal_id = latest.deal_id and m.happened_at = latest.happened_at
						))`
					: sql`(select * from board_phase_events where false)`,
		)
		.with(
			(cte) => cte("board_invoice_phase").materialized(),
			() =>
				needPhaseReceipts
					? boardInvoicePhaseSql(options.cohortFilter)
					: sql`(select null::uuid as deal_id, null::json as receipt where false)`,
		)
		.with(
			(cte) => cte("board_audit").materialized(),
			() => sql`(
			select table_name, record, max(id)::float8 as seen,
				bool_or(action = 'update' and new_value ? 'market_id') as market_edited
			from change
			where table_name in (${sql.join(options.auditTables)})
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
			from activity_about ab
			join board_deal_state state on state.deal_id = ab.deal_id and ${cohort}
			join (select id, kind, summary, happened_at, reached from activity offset 0) a on a.id = ab.activity_id)`,
		)
		.with(
			(cte) => cte("board_unanswered").materialized(),
			() =>
				options.needUnanswered
					? boardUnansweredSql
					: sql<{
							deal_id: string;
						}>`(select null::uuid as deal_id, null::date as due where false)`,
		)
		.with(
			"board_activity_dates",
			() => sql`(
			select deal_id, max(happened_at) as last_activity_at,
				(max(happened_at) filter (where kind in ('email', 'meeting') or kind = 'call' and reached)
					at time zone 'America/Chicago')::date::text as last_touch
			from board_activities group by deal_id)`,
		)
		.with(
			(cte) => cte("board_steps").materialized(),
			() =>
				options.needStepAudit
					? sql`(
					select s.id, s.deal_id, s.party_id, s.status, s.what, s.item_title, s.item_bullets, s.source_ref,
						s.call_activity_id, s.created_at, s.done_at, s.resolved_at, s.due_on,
						u.slug as owner, u.is_account_partner, coalesce(audit.seen, 0) as seen
					from next_step s left join app_user u on u.id = s.owner_party_id
					left join board_audit audit on audit.table_name = 'next_step'
						and audit.record = jsonb_build_object('id', s.id)
					where s.deal_id in (select state.deal_id from board_deal_state state where ${cohort})
						or (s.deal_id is null and s.party_id is not null and s.status = 'open' and s.item_title is null))`
					: sql`(
					select s.id, s.deal_id, s.party_id, s.status, s.what, s.item_title, s.item_bullets, s.source_ref,
						s.call_activity_id, s.created_at, s.done_at, s.resolved_at, s.due_on
					from next_step s
					where s.deal_id in (select state.deal_id from board_deal_state state where ${cohort}))`,
		)
		.with(
			(cte) => cte("board_step_summary").materialized(),
			() => boardStepSummarySql,
		)
		.with("board_next_date", () => boardNextDateSql)
		.with(
			"board_market_agent",
			() => sql`(
			select distinct on (dp.deal_id) dp.deal_id, p.name
			from deal_party dp
			join board_deal_state state on state.deal_id = dp.deal_id and ${cohort}
			join party p on p.id = dp.party_id
			where dp.role = 'market_agent'
			order by dp.deal_id, dp.created_at desc, dp.party_id)`,
		)
		.with("board_vendors", () => boardVendorsSql(options.cohortFilter))
		.with(
			(cte) => cte("board_critical_dates").materialized(),
			() => boardCriticalDatesSql(options.cohortFilter),
		)
		.with("board_overdue_invoice", () =>
			needOverdueInvoice
				? boardOverdueInvoiceSql(options.cohortFilter)
				: sql<{
						deal_id: string;
					}>`(select null::uuid as deal_id, null::date as oldest_overdue_due_on where false)`,
		);
}

export function nextBoardQuery(
	db: Transaction<DB>,
	{ workspace, account }: Scope,
	list: BoardList = "open",
) {
	const rows = selectNextDealsWithFacts(db, true)
		.where("c.party_id", "is not", null)
		.$if(workspace !== "all", (q) =>
			q.where(
				"a.account_client_id",
				workspace === "team" ? "is" : "is not",
				null,
			),
		)
		.$if(account !== null, (q) => q.where("a.account_client_id", "=", account));

	return withBoardBaseCtes(db, {
		auditTables: ["deal"],
		needUnanswered: list === "open",
		needStepAudit: false,
		cohortFilter: list,
	})
		.with(
			(cte) => cte("board").materialized(),
			() => db.selectFrom(rows.as("scoped")).selectAll(),
		)
		.selectFrom("board")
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

const boardActionsSql = sql<{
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
	where rank <= 3 group by subject_id, client_step)`;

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
	if (shortcut === "flagged") {
		return readFlaggedBoardDeals(db, { workspace: "team", account: null });
	}
	const localDeals = db
		.selectFrom("deal as d")
		.innerJoin("app_user as owner", "owner.id", "d.owner_user_id")
		.innerJoin("deal_state as state", "state.deal_id", "d.id")
		.innerJoin("deal_party as c", (join) =>
			join.onRef("c.deal_id", "=", "d.id").on("c.role", "=", "client"),
		)
		.leftJoinLateral(
			(eb) =>
				eb
					.selectFrom("client_brand as b")
					.innerJoin("national_account as na", "na.party_id", "b.brand_id")
					.select("na.party_id as account_client_id")
					.whereRef("b.location_id", "=", "c.party_id")
					.where((eb) =>
						covers(eb.ref("b.started_on"), eb.ref("b.ended_on"), centralToday),
					)
					.as("a"),
			(join) => join.onTrue(),
		)
		.where("a.account_client_id", "is", null)
		.select((eb) => [
			"d.id",
			"owner.slug as owner",
			"state.phase",
			"state.cohort",
			"c.party_id as client_id",
			"a.account_client_id",
			eb
				.case()
				.when("state.parked", "=", false)
				.then("active")
				.else("parked")
				.end()
				.as("operating_state"),
		]);

	if (shortcut === "all") {
		const { deals } = await db
			.selectNoFrom((eb) => [
				jsonArrayFrom(
					eb
						.selectFrom(localDeals.as("board"))
						.where(eligibleForOpenCount)
						.select([
							"owner",
							"phase",
							"operating_state",
							countsAsOpenDeal.as("open"),
						]),
				).as("deals"),
			])
			.executeTakeFirstOrThrow();
		return deals;
	}

	const { deals } = await db
		.with(
			(cte) => cte("board_steps").materialized(),
			() => sql`(
			select s.id, s.deal_id, s.party_id, s.status, s.what, s.item_title, s.call_activity_id,
				s.due_on, u.slug as owner, u.is_account_partner, coalesce(audit.seen, 0) as seen
			from next_step s
			left join app_user u on u.id = s.owner_party_id
			left join (
				select record, max(id)::float8 as seen from change
				where table_name = 'next_step' group by record
			) audit on audit.record = jsonb_build_object('id', s.id)
			where num_nonnulls(s.deal_id, s.party_id) = 1 and s.status = 'open' and s.item_title is null)`,
		)
		.with("board_actions", () => boardActionsSql)
		.selectNoFrom((eb) => [
			jsonArrayFrom(
				eb
					.selectFrom(localDeals.as("board"))
					.where(eligibleForOpenCount)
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
					.select([
						"owner",
						"phase",
						"operating_state",
						countsAsOpenDeal.as("open"),
						"client_id",
						sql<OpenAction[]>`coalesce(deal_actions.actions, '[]'::json)`.as(
							"open_actions",
						),
						sql<OpenAction[]>`coalesce(client_actions.actions, '[]'::json)`.as(
							"client_actions",
						),
					]),
			).as("deals"),
		])
		.executeTakeFirstOrThrow();

	const byClient = openDealsByClient(deals);
	return deals.filter(
		(deal) =>
			!shownOpenActions(deal, byClient.get(deal.client_id)?.length).some(
				({ description }) => description.trim() !== "",
			),
	);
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
			acct_ref.ref as account_client_ref,
			count(b.id) filter (where ${countsAsOpenDeal})::int as open_deals,
			count(b.id) filter (where b.operating_state = 'parked')::int as parked_deals,
			count(b.id) filter (where b.operating_state = 'active' and b.attention is not null)::int as attention_deals,
			count(b.id) filter (where b.operating_state = 'active' and coalesce(step_facts.has_overdue_ordinary_step, false))::int as overdue_deals,
			count(b.id) filter (where b.operating_state = 'active' and (b.last_touch is null or b.last_touch::date < days.today - 14))::int as stale_deals
		from national_account na join party p on p.id = na.party_id
		cross join (select (now() at time zone 'America/Chicago')::date as today) days
		left join national_account_owner o on o.account_id = na.party_id and daterange(o.started_on, o.ended_on) @> days.today
		left join app_user u on u.id = o.owner_id
		left join (
			select record, seen from board_audit where table_name = 'national_account_owner'
		) owner_audit on owner_audit.record = jsonb_build_object('id', o.id)
		left join (
			select party_id, min(value) as ref from outside_id
			where source = 'old_system_ref' and value like 'C-%'
			group by party_id having count(*) = 1
		) acct_ref on acct_ref.party_id = na.party_id
		left join board b on b.account_client_id = na.party_id and ${eligibleForOpenCount}
		left join board_step_summary step_facts on step_facts.deal_id = b.id
		group by na.party_id, p.name, u.slug, o.id, owner_audit.seen, acct_ref.ref order by p.name)`.as(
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

type PlanFactsRow = InferResult<ReturnType<typeof planFactsOf>>[number];

const boardSignedAgreementsSql = sql<{ deal_id: string }>`(
	select era.deal_id,
		coalesce(jsonb_agg(jsonb_build_object(
			'todo_key', 'representation', 'source_kind', 'signed_agreement', 'source_id', era.id,
			'occurred_on', era.day, 'detail', era.name
		) order by era.day, era.id), '[]'::jsonb) as items
	from (
		select distinct on (era_any.deal_id, era_any.id) era_any.*
		from (
			select era_file.deal_id, era_file.id, era_file.name,
				(era_file.created_at at time zone 'America/Chicago')::date as day
			from document era_file
			where era_file.kind = 'signed_representation_agreement'
				and era_file.deal_id in (select deal_id from board_plan_deals)
			union all
			select ba.deal_id, era_file.id, era_file.name,
				(ba.happened_at at time zone 'America/Chicago')::date
			from board_plan_deals pd
			join board_activities ba on ba.deal_id = pd.deal_id
			join email_document era_attachment on era_attachment.email_activity_id = ba.id
			join document era_file on era_file.id = era_attachment.document_id
			where era_file.kind = 'signed_representation_agreement'
				and exists (select from email_mailbox era_box
					where era_box.activity_id = ba.id and era_box.user_id = knowledge_partner())
		) era_any
		order by era_any.deal_id, era_any.id, era_any.day
	) era
	group by era.deal_id)`;

const boardTodoMailProofSql = sql<{ deal_id: string }>`(
	select p.deal_id,
		coalesce(jsonb_agg(jsonb_build_object(
			'todo_key', p.todo_key, 'source_kind', 'workflow_email', 'source_id', p.activity_id,
			'occurred_on', (a.happened_at at time zone 'America/Chicago')::date,
			'detail', p.evidence, 'workflow_id', p.workflow_id, 'version', p.version, 'completed', p.completed
		) order by a.happened_at desc, p.activity_id), '[]'::jsonb) as items
	from deal_todo_mail_proof p
	join board_activities a on a.deal_id = p.deal_id and a.id = p.activity_id
	where p.deal_id in (select deal_id from board_plan_deals) and knowledge_partner() is not null
	group by p.deal_id)`;

const boardPlanCriticalDatesSql = sql<{ deal_id: string }>`(
	select cd.deal_id,
		json_agg(json_build_object(
			'id', cd.id, 'kind', cd.kind, 'actor', coalesce(by.slug, cd.changed_by_job),
			'updated_at', ${asText(sql`cd.changed_at`)}, 'due_on', ${asText(sql`cd.due_on`)},
			'note', cd.note, 'source', cd.source,
			'review_reason', ${dateReviewReason},
			'source_reference', ${dateSourceReference},
			'status', case when cd.status = 'done' then 'cleared' else cd.status end
		) order by cd.due_on, cd.id) as critical_dates
	from (select * from critical_date offset 0) cd
	join board_plan_deals pd on pd.deal_id = cd.deal_id
	left join (select id, slug from app_user offset 0) by on by.id = cd.changed_by_user_id
	group by cd.deal_id)`;

const boardTypicalLengthsSql = sql<{ profile_kind: string }>`(
	with kinds as (
		select distinct deal_kind as profile_kind from typical_length
		union select 'renewal'
	)
	select k.profile_kind, coalesce((
		select jsonb_object_agg(chosen.todo, chosen.days)
		from (
			select distinct on (t.todo) t.todo, t.days
			from typical_length t
			where t.deal_kind = k.profile_kind or (k.profile_kind = 'renewal' and t.deal_kind = 'lease')
			order by t.todo, (t.deal_kind = k.profile_kind) desc
		) chosen
	), '{}'::jsonb) as lengths
	from kinds k)`;

const boardBatchedPlanFacts = (includeSteps: boolean) => sql`json_build_object(
	'today', ${chicagoDay(sql`now()`)},
	'workflow', wf.workflow,
	'step_evidence', coalesce(signed_agreements.items, '[]'::jsonb) || (
		select coalesce(jsonb_agg(to_jsonb(e) order by e.todo_key, e.occurred_on nulls last, e.source_kind, e.source_id), '[]'::jsonb)
		from deal_step_evidence(board.id) e
	) || coalesce(mail_proof.items, '[]'::jsonb),
	'critical_dates', coalesce(plan_dates.critical_dates, '[]'::json),
	'phase_spans', coalesce(phase_spans.spans, '[]'::jsonb),
	'lengths', coalesce(typical_lengths.lengths, '{}'::jsonb),
	'own_dates', coalesce(own_dates.own_dates, '{}'::jsonb)
	${includeSteps ? sql`, 'steps', coalesce(timeline.steps, '[]'::json)` : sql``}
)`;

export function boardReadQuery(
	db: Transaction<DB>,
	scope: Scope,
	include: "open" | "all" = "open",
	portalOrigin?: string | null,
) {
	const inScope = boardScope(scope);
	const includeArchived = include === "all";
	const origin = parsePortalOrigin(portalOrigin);
	const rows = selectNextDealsWithFacts(db, true).where(
		"c.party_id",
		"is not",
		null,
	);

	return withBoardBaseCtes(db, {
		auditTables: ["deal", "national_account_owner", "next_step"],
		needUnanswered: true,
		needStepAudit: true,
		cohortFilter: include,
	})
		.with(
			(cte) => cte("board").materialized(),
			() =>
				db
					.selectFrom(rows.as("scoped"))
					.selectAll()
					.where(
						include === "open"
							? sql<boolean>`(cohort <> 'closed_won' and cohort <> 'lost') and ((${inScope}) or account_client_id is not null or ${scope.workspace === "team"}::boolean)`
							: sql<boolean>`(${inScope}) or (${isOpenBoardDeal} and (account_client_id is not null or ${scope.workspace === "team"}::boolean))`,
					),
		)
		.with(
			(cte) => cte("board_plan_deals").materialized(),
			() => sql<{ deal_id: string }>`(
			select b.id as deal_id
			from board b
			left join board_critical_dates cd on cd.deal_id = b.id
			where b.operating_state = 'active' and (
				((${inScope}) and ${isOpenBoardDeal})
				or (not (${inScope}) and b.attention is null and ${eligibleForOpenCount}
					and b.account_client_id is not null and coalesce(cd.has_forecast_date, false))
			))`,
		)
		.with(
			(cte) => cte("board_phase_spans").materialized(),
			() => sql<{ deal_id: string }>`(
			select deal_id, jsonb_agg(jsonb_build_object('phase', phase, 'from_on',
				case when not (changed_by_job is not distinct from 'old_system'
					and happened_at = changed_at and source_event_id is null and prior_phase is null)
					then (happened_at at time zone 'America/Chicago')::date end,
				'to_on', (next_at at time zone 'America/Chicago')::date) order by happened_at) as spans
			from board_phase_events
			where deal_id in (select deal_id from board_plan_deals)
			group by deal_id)`,
		)
		.with(
			(cte) => cte("board_last_step").materialized(),
			() => sql<{ deal_id: string }>`(
			select distinct on (deal_id) deal_id, id, kind, summary, occurred_at
			from (
				select ba.deal_id, ba.id, ba.kind, ba.summary, ba.happened_at as occurred_at
				from board_activities ba
				join board_deal_state st on st.deal_id = ba.deal_id and st.cohort = 'open'
				where ba.kind <> 'note'
				union all
				select s.deal_id, s.id, 'completed_action', s.what, s.done_at
				from board_steps s
				join board_deal_state st on st.deal_id = s.deal_id and st.cohort = 'open'
				where s.deal_id is not null and s.status = 'done' and s.done_at is not null
			) events
			order by deal_id, occurred_at desc, id desc)`,
		)
		.with(
			(cte) => cte("board_timeline_steps").materialized(),
			() => sql<{ deal_id: string }>`(
			select deal_id, json_agg(json_build_object(
				'id', id, 'owner', owner, 'status', status, 'description', what, 'title', item_title,
				'set_on', ${chicagoDay(sql`created_at`)}, 'done_on', ${chicagoDay(sql`done_at`)}, 'due_on', due_on::text,
				'change_id', case when status = 'open' then seen end
			) order by created_at, id) as steps
			from board_steps
			where deal_id in (select deal_id from board_plan_deals) and status in ('open', 'done')
			group by deal_id)`,
		)
		.with(
			(cte) => cte("board_actions").materialized(),
			() => boardActionsSql,
		)
		.with(
			(cte) => cte("board_portal_website").materialized(),
			() => sql<{
				deal_id: string;
				release_id: string;
				redirect_id: string | null;
			}>`(
			select distinct on (release.deal_id)
				release.deal_id,
				release.id as release_id,
				redirect.id as redirect_id
			from portal_release release
			left join portal_website_redirect redirect
				on redirect.deal_id = release.deal_id
				and redirect.disabled_at is null
			where release.kind = 'website_revision'
				and release.withdrawn_at is null
			order by release.deal_id, release.released_at desc, release.id desc)`,
		)
		.with(
			(cte) => cte("board_client_website").materialized(),
			() => sql<{ deal_id: string; client_party_id: string; slug: string }>`(
			select deal_id, client_party_id, slug
			from deal_client_website where disabled_at is null)`,
		)
		.with(
			(cte) => cte("board_signed_agreements").materialized(),
			() => boardSignedAgreementsSql,
		)
		.with(
			(cte) => cte("board_todo_mail_proof").materialized(),
			() => boardTodoMailProofSql,
		)
		.with(
			(cte) => cte("board_plan_critical_dates").materialized(),
			() => boardPlanCriticalDatesSql,
		)
		.with(
			(cte) => cte("board_own_dates").materialized(),
			() => sql<{ deal_id: string }>`(
			select deal_id, jsonb_object_agg(todo, target_on) as own_dates
			from deal_plan_date
			where target_on is not null and deal_id in (select deal_id from board_plan_deals)
			group by deal_id)`,
		)
		.with(
			(cte) => cte("board_typical_lengths").materialized(),
			() => boardTypicalLengthsSql,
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
				.leftJoin(
					"board_critical_dates as cd_facts",
					"cd_facts.deal_id",
					"board.id",
				)
				.leftJoin(
					"board_portal_website as portal_website",
					"portal_website.deal_id",
					"board.id",
				)
				.leftJoin("board_client_website as website", (join) =>
					join
						.onRef("website.deal_id", "=", "board.id")
						.onRef("website.client_party_id", "=", "board.client_id"),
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
				.leftJoin(
					"board_signed_agreements as signed_agreements",
					"signed_agreements.deal_id",
					"board.id",
				)
				.leftJoin(
					"board_todo_mail_proof as mail_proof",
					"mail_proof.deal_id",
					"board.id",
				)
				.leftJoin(
					"board_plan_critical_dates as plan_dates",
					"plan_dates.deal_id",
					"board.id",
				)
				.leftJoin(
					"board_own_dates as own_dates",
					"own_dates.deal_id",
					"board.id",
				)
				.leftJoinLateral(
					sql<{ workflow: PlanFactsRow["workflow"] }>`(
						select case when board.operating_state = 'active' then ${workflowPlanOf(sql.ref("board.id"))} end as workflow
					)`.as("wf"),
					(join) => join.onTrue(),
				)
				.leftJoin("board_typical_lengths as typical_lengths", (join) =>
					join.on(
						sql<boolean>`typical_lengths.profile_kind = coalesce(wf.workflow ->> 'forecast_kind', board.kind)`,
					),
				)
				.orderBy(sql`attention is not null`, "desc")
				.orderBy("next_date", (o) => o.asc().nullsLast())
				.orderBy("name")
				.select(() => [
					batchedCardAttention(centralToday).as("card_attention"),
					portalUrlSql(
						origin,
						sql.ref("portal_website.release_id"),
						sql.ref("portal_website.redirect_id"),
						sql.ref("website.slug"),
					).as("client_portal_url"),
					sql<(PlanFactsRow & { steps: TimelineStep[] }) | null>`
						case when board.operating_state = 'active' then ${boardBatchedPlanFacts(true)} end`.as(
						"timeline_facts",
					),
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
			// Deals already in `open` compute their forecast attention from `timeline_facts` in readNextBoardWithHeadline.
			const forecast = eb
				.selectFrom("board")
				.innerJoin(
					"board_critical_dates as cd_facts",
					"cd_facts.deal_id",
					"board.id",
				)
				.leftJoin(
					"board_phase_spans as phase_spans",
					"phase_spans.deal_id",
					"board.id",
				)
				.leftJoin(
					"board_signed_agreements as signed_agreements",
					"signed_agreements.deal_id",
					"board.id",
				)
				.leftJoin(
					"board_todo_mail_proof as mail_proof",
					"mail_proof.deal_id",
					"board.id",
				)
				.leftJoin(
					"board_plan_critical_dates as plan_dates",
					"plan_dates.deal_id",
					"board.id",
				)
				.leftJoin(
					"board_own_dates as own_dates",
					"own_dates.deal_id",
					"board.id",
				)
				.leftJoinLateral(
					sql<{ workflow: PlanFactsRow["workflow"] }>`(
						select ${workflowPlanOf(sql.ref("board.id"))} as workflow
					)`.as("wf"),
					(join) => join.onTrue(),
				)
				.leftJoin("board_typical_lengths as typical_lengths", (join) =>
					join.on(
						sql<boolean>`typical_lengths.profile_kind = coalesce(wf.workflow ->> 'forecast_kind', board.kind)`,
					),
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
				.select(sql<PlanFactsRow>`${boardBatchedPlanFacts(false)}`.as("facts"))
				.where(sql<boolean>`not (${inScope})`)
				.where("operating_state", "=", "active")
				.where("attention", "is", null)
				.where(sql<boolean>`cd_facts.has_forecast_date`)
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
			const closedCounts = sql<BoardCohortCounts>`(
				select jsonb_build_object(
					'all', coalesce(sum(n), 0)::int,
					'by_owner', coalesce(
						jsonb_object_agg(owner, n) filter (where owner is not null),
						'{}'::jsonb
					)
				)
				from (
					select owner.slug as owner, count(*)::int as n
					from board_deal_state state
					join (select id, owner_user_id from deal offset 0) d on d.id = state.deal_id
					join (select id, slug from app_user offset 0) owner on owner.id = d.owner_user_id
					join (select deal_id, party_id from deal_party where role = 'client' offset 0) c on c.deal_id = d.id
					left join (
						select b.location_id, na.party_id as account_client_id
						from client_brand b
						join national_account na on na.party_id = b.brand_id
						where ${covers(sql.ref("b.started_on"), sql.ref("b.ended_on"), centralToday)}
						offset 0
					) a on a.location_id = c.party_id
					where state.cohort <> 'open' and state.cohort <> 'lost' and ${isClosedBoardState}
						and ${
							scope.workspace === "all"
								? sql`true`
								: sql`a.account_client_id is ${scope.workspace === "team" ? sql`null` : sql`not null`}`
						}
						and ${scope.account === null ? sql`true` : sql`a.account_client_id = ${scope.account}`}
					group by owner.slug
				) counts
			)`;
			return [
				jsonArrayFrom(open).as("deals"),
				...(includeArchived
					? [
							jsonArrayFrom(closed).as("closed_deals"),
							jsonArrayFrom(ended.where("outcome", "=", "lost")).as(
								"lost_deals",
							),
						]
					: [closedCounts.as("closed_counts")]),
				jsonArrayFrom(boardAccounts(db)).as("accounts"),
				jsonArrayFrom(forecast).as("forecastDeals"),
				jsonObjectFrom(headline).$notNull().as("headline"),
			];
		});
}

export async function readNextBoardWithHeadline(
	db: Transaction<DB>,
	input: BoardInputs,
	portalOrigin?: string | null,
) {
	const scope = {
		workspace: input.workspace ?? "all",
		account: input.account_client_id || null,
	};
	const include: BoardInclude = input.include ?? "open";
	if (include === "closed" || include === "lost") {
		const rows = await readNextBoardDeals(db, scope, include);
		const names = await readOldRecordNames(
			db,
			rows.map(({ next_step }) => next_step),
		);
		const named = rows.map(checkInNextStep(names));
		const board: NextDealBoard & {
			deals: Awaited<
				ReturnType<typeof readFullNextBoardWithHeadline>
			>["board"]["deals"];
			closed_deals?: typeof named;
			lost_deals?: typeof named;
			closed_counts?: BoardCohortCounts;
			accounts: Awaited<
				ReturnType<typeof readFullNextBoardWithHeadline>
			>["board"]["accounts"];
		} = {
			schema_version: DEAL_BOARD_VERSION,
			actor: input.partner,
			deals: [],
			...(include === "closed"
				? { closed_deals: named }
				: { lost_deals: named }),
			accounts: [],
			open_session: null,
		};
		return { board, headline: { count: 0, parked_count: 0 } };
	}

	return readFullNextBoardWithHeadline(db, input, scope, include, portalOrigin);
}

async function readFullNextBoardWithHeadline(
	db: Transaction<DB>,
	input: BoardInputs,
	scope: Scope,
	include: "open" | "all",
	portalOrigin?: string | null,
) {
	const row = await boardReadQuery(
		db,
		scope,
		include,
		portalOrigin,
	).executeTakeFirstOrThrow();
	const { deals, accounts, forecastDeals, headline } = row;
	const closed_deals = "closed_deals" in row ? row.closed_deals : undefined;
	const lost_deals = "lost_deals" in row ? row.lost_deals : undefined;
	const closed_counts = "closed_counts" in row ? row.closed_counts : undefined;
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
		...[...(closed_deals ?? []), ...(lost_deals ?? [])].map(
			({ next_step }) => next_step,
		),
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
	const mappedClosed = closed_deals?.map(checkInNextStep(names));
	const mappedLost = lost_deals?.map(checkInNextStep(names));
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
			const timelinePart = timeline_facts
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
				: { timeline: null };
			if (
				timeline_facts &&
				deal.operating_state === "active" &&
				deal.attention === null &&
				deal.account_client_id &&
				!ENDED_PHASES.includes(deal.phase?.toLowerCase() ?? "") &&
				"attention" in timelinePart &&
				timelinePart.attention
			) {
				const account = accountsById.get(deal.account_client_id);
				if (account) account.attention_deals += 1;
			}
			return {
				...checkInNextStep(names)(deal),
				...timelinePart,
				open_actions,
				item_schema_version: DEAL_ITEMS_VERSION,
				// The list row shows these steps. A date is not required, and a
				// borrowed client step counts when it is the step on the row.
				next_step_required: !open_actions.some(
					(action) => action.description.trim() !== "",
				),
			};
		}),
		...(mappedClosed !== undefined && { closed_deals: mappedClosed }),
		...(mappedLost !== undefined && { lost_deals: mappedLost }),
		...(closed_counts !== undefined && { closed_counts }),
		accounts,
		open_session: null,
	} satisfies NextDealBoard;
	return { board, headline };
}

export async function readNextBoard(
	db: Transaction<DB>,
	input: BoardInputs,
	portalOrigin?: string | null,
) {
	return (await readNextBoardWithHeadline(db, input, portalOrigin)).board;
}
