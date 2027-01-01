import {
	type Expression,
	type RawBuilder,
	sql,
	type Transaction,
} from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import {
	accessibleRevisionSources,
	dealKnowledgeTraits,
	matchingKnowledgeTraits,
	type SourcedRevision,
	sourcedRevisionFields,
} from "../knowledge/market.ts";
import type { DB } from "../next-database.d.ts";
import { asText } from "../reader.ts";
import {
	checklistOf,
	checklistType,
	criticalDateLabel,
	type WorkflowPlan,
} from "./checklist.ts";
import { dateReviewReason, dateSourceReference } from "./date-review.ts";
import { forecastAttention, forecastDateKinds, planOf } from "./plan.ts";
import type { EvidenceRow } from "./step-evidence.ts";

export const chicagoDay = (instant: Expression<unknown>) =>
	asText(sql`(${instant} at time zone 'America/Chicago')::date`);

// An import can seed the phase at the last observed time without move evidence.
export const seededWithoutMove = sql`(p.changed_by_job is not distinct from 'old_system' and p.happened_at = p.changed_at
	and p.source_event_id is null
	and not exists (select from deal_phase_change prior
		where prior.deal_id = p.deal_id and prior.happened_at < p.happened_at))`;

type PhaseSpan = {
	phase: string;
	from_on: string | null;
	to_on: string | null;
};

export const commissionsOf = (db: Transaction<DB>, deal: Expression<string>) =>
	db
		.selectFrom("commission_payment as payment")
		.select((eb) => [
			eb
				.case()
				.when("payment.received_on", "is not", null)
				.then("received")
				.else("unpaid")
				.end()
				.as("status"),
			"payment.id",
			asText(eb.ref("payment.invoiced_on")).as("invoiced_on"),
			asText(eb.ref("payment.received_on")).as("received_on"),
		])
		.where("payment.deal_id", "=", deal)
		.orderBy("payment.invoiced_on")
		.orderBy("payment.created_at")
		.orderBy("payment.id");

export const criticalDatesOf = (
	db: Transaction<DB>,
	deal: Expression<string>,
) =>
	db
		.selectFrom("critical_date as cd")
		.leftJoin("app_user as by", "by.id", "cd.changed_by_user_id")
		.select((eb) => [
			"cd.id",
			"cd.kind",
			eb.fn.coalesce("by.slug", "cd.changed_by_job").as("actor"),
			asText(eb.ref("cd.changed_at")).as("updated_at"),
			asText(eb.ref("cd.due_on")).as("due_on"),
			"cd.note",
			"cd.source",
			dateReviewReason.as("review_reason"),
			dateSourceReference.as("source_reference"),
			eb
				.case()
				.when("cd.status", "=", "done")
				.then("cleared")
				.else(eb.ref("cd.status"))
				.end()
				.as("status"),
		])
		.where("cd.deal_id", "=", deal)
		.orderBy("cd.due_on")
		.orderBy("cd.id");

export const phaseSpansOf = (deal: Expression<string>) => sql<
	PhaseSpan[]
>`(select coalesce(jsonb_agg(jsonb_build_object(
					'phase', phase, 'from_on', from_on, 'to_on', to_on) order by happened_at), '[]')
				from (select p.phase, p.happened_at,
					case when not ${seededWithoutMove} then (p.happened_at at time zone 'America/Chicago')::date end as from_on,
					(lead(p.happened_at) over (order by p.happened_at) at time zone 'America/Chicago')::date as to_on
					from deal_phase_change p where p.deal_id = ${deal}) spans)`;
export const typicalLengthsOf = (
	workflow: Expression<WorkflowPlan | null>,
	kind: Expression<string | null>,
) => sql<Record<string, number>>`(
	select coalesce(jsonb_object_agg(todo, days), '{}')
	from (
		select distinct on (t.todo) t.todo, t.days
		from typical_length t
		cross join lateral (select coalesce(${workflow} ->> 'forecast_kind', ${kind}) as kind) profile
		where t.deal_kind = profile.kind or (profile.kind = 'renewal' and t.deal_kind = 'lease')
		order by t.todo, (t.deal_kind = profile.kind) desc
	) chosen
)`;

export const ownDatesOf = (deal: Expression<string>) => sql<
	Record<string, string>
>`
	(select coalesce(jsonb_object_agg(todo, target_on), '{}') from deal_plan_date
	where deal_id = ${deal} and target_on is not null)`;

// Skip change when a deal has no plan dates, and compare exact record keys without @>.
export const planVersionOf = (deal: Expression<string>) => sql<number>`
	case when exists (select from deal_plan_date dpd where dpd.deal_id = ${deal}::uuid) then (
		select coalesce(max(c.id), 0)::float8
		from change c
		where c.table_name = 'deal_plan_date'
			and c.record = any(array(
				select jsonb_build_object('deal_id', dpd.deal_id, 'todo', dpd.todo)
				from deal_plan_date dpd
				where dpd.deal_id = ${deal}::uuid
			))
	) else 0::float8 end`;

export const currentLeaseOf = (db: Transaction<DB>, deal: Expression<string>) =>
	db
		.selectFrom("current_lease as lease")
		.innerJoin("document as file", "file.id", "lease.document_id")
		.select((eb) => [
			"lease.id",
			"lease.version",
			asText(eb.ref("lease.executed_on")).as("executed_on"),
			asText(eb.ref("lease.commencement_on")).as("commencement_on"),
			asText(eb.ref("lease.expiration_on")).as("expiration_on"),
			chicagoDay(
				eb
					.selectFrom("lease_version as first")
					.select((eb) => eb.fn.min("first.created_at").as("at"))
					.whereRef("first.lease_id", "=", "lease.lease_id"),
			).as("recorded_on"),
			"file.name as evidence_ref",
			sql.lit("current").as("status"),
		])
		.where("lease.deal_id", "=", deal);

const stepKind = (activity: Expression<string | null>) =>
	sql<
		"ordinary" | "call_follow_up"
	>`case when ${activity} is null then 'ordinary' else 'call_follow_up' end`;

// Batch origin and latest change_id lookups once per deal instead of scanning change per step.
export const stepsOf = (db: Transaction<DB>, deal: Expression<string>) =>
	db
		.selectFrom(
			sql<{
				audit: Record<string, unknown>;
			}>`lateral (
				select coalesce(jsonb_object_agg(step_id, jsonb_build_object(
					'change_id', change_id,
					'changed_by_user_id', changed_by_user_id,
					'changed_by_job', changed_by_job
				)), '{}'::jsonb) as audit
				from (
					select c.record ->> 'id' as step_id,
						max(c.id) as change_id,
						(array_agg(c.changed_by_user_id order by c.id) filter (where c.action = 'insert'))[1] as changed_by_user_id,
						(array_agg(c.changed_by_job order by c.id) filter (where c.action = 'insert'))[1] as changed_by_job
					from change c
					where c.table_name = 'next_step'
						and exists (select from next_step ds where ds.deal_id = ${deal})
						and c.record = any(array(
							select jsonb_build_object('id', ds.id)
							from next_step ds
							where ds.deal_id = ${deal}
						))
					group by c.record ->> 'id'
				) sc
			)`.as("step_audit"),
		)
		.innerJoin("next_step as s", (join) => join.on("s.deal_id", "=", deal))
		.leftJoin("party as setter", (join) =>
			join.on(
				sql<boolean>`setter.id = (step_audit.audit -> s.id::text ->> 'changed_by_user_id')::uuid`,
			),
		)
		.leftJoin("proposal as accepted", (join) =>
			join
				.onRef("accepted.id", "=", "s.id")
				.on("accepted.kind", "=", "next_step")
				.on("accepted.status", "=", "accepted"),
		)
		.leftJoin("app_user as o", "o.id", "s.owner_party_id")
		.leftJoin("app_user as by", "by.id", "s.changed_by_user_id")
		.select((eb) => [
			"setter.name as set_by",
			asText(eb.ref("s.created_at")).as("set_at"),
			sql<string | null>`case
				when s.call_activity_id is not null then 'call'
				when accepted.activity_kind is not null then accepted.activity_kind
				when step_audit.audit -> s.id::text ->> 'changed_by_job' = 'cadence' then 'cadence'
			end`.as("set_from"),
			"s.id",
			stepKind(eb.ref("s.call_activity_id")).as("kind"),
			"o.slug as owner",
			eb.fn.coalesce("by.slug", "s.changed_by_job").as("actor"),
			"s.what as description",
			"s.item_title as title",
			"s.item_bullets as bullets",
			"s.source_ref",
			asText(eb.ref("s.due_on")).as("due_on"),
			chicagoDay(eb.ref("s.created_at")).$notNull().as("set_on"),
			chicagoDay(eb.ref("s.done_at")).as("done_on"),
			"s.status",
			sql<
				number | null
			>`case when s.status = 'open' then coalesce((step_audit.audit -> s.id::text ->> 'change_id')::bigint, 0) end`.as(
				"change_id",
			),
			asText(eb.ref("s.hold_until")).as("hold_until"),
			asText(eb.ref("s.changed_at")).as("updated_at"),
		])
		.orderBy("s.created_at")
		.orderBy("s.id");

export const healthcareDealsSql = sql<{ deal_id: string }>`(
	select client.deal_id from deal_party client
	join client_vertical cv on cv.party_id = client.party_id
	join practice_type pt on pt.label = cv.vertical
	where client.role = 'client' and pt.healthcare)`;

export const savedWorkflowPlanOf = (deal: Expression<string>) =>
	sql<Omit<WorkflowPlan, "healthcare"> | null>`workflow_plan_for_deal(${deal})`;

export const withHealthcare = (
	workflow: Expression<Omit<WorkflowPlan, "healthcare"> | null>,
	deal: Expression<string>,
	healthcareDeals: Expression<{ deal_id: string }> = healthcareDealsSql,
) =>
	sql<WorkflowPlan | null>`(${workflow} || jsonb_build_object('healthcare',
		exists (select from ${healthcareDeals} healthcare where healthcare.deal_id = ${deal})))`;

export const workflowPlanOf = (deal: Expression<string>) =>
	withHealthcare(savedWorkflowPlanOf(deal), deal);

export const workflowForRead = (deal: Expression<string>) =>
	sql<{
		workflow: WorkflowPlan | null;
	}>`(select ${workflowPlanOf(deal)} as workflow offset 0)`.as(
		"selected_workflow",
	);

export const SIGNED_REPRESENTATION_AGREEMENT_KIND =
	"signed_representation_agreement";

const signedAgreementKind = sql.lit(SIGNED_REPRESENTATION_AGREEMENT_KIND);

const signedAgreementDay = (instant: RawBuilder<unknown>) =>
	sql`(${instant} at time zone 'America/Chicago')::date`;

const signedAgreementEvidenceJson = sql`coalesce(jsonb_agg(jsonb_build_object(
	'todo_key', 'representation', 'source_kind', 'signed_agreement', 'source_id', era.id,
	'occurred_on', era.day, 'detail', era.name
) order by era.day, era.id), '[]'::jsonb)`;

type SignedAgreementSource = {
	directDealFilter: RawBuilder<unknown>;
	mailFrom: RawBuilder<unknown>;
	mailDealId: RawBuilder<unknown>;
	mailActivityId: RawBuilder<unknown>;
	mailHappenedAt: RawBuilder<unknown>;
	mailDealFilter?: RawBuilder<unknown>;
};

const dedupedSignedAgreements = ({
	directDealFilter,
	mailFrom,
	mailDealId,
	mailActivityId,
	mailHappenedAt,
	mailDealFilter,
}: SignedAgreementSource) => sql`(
	select distinct on (era_any.deal_id, era_any.id) era_any.*
	from (
		select era_file.deal_id, era_file.id, era_file.name,
			${signedAgreementDay(sql`era_file.created_at`)} as day
		from document era_file
		where era_file.kind = ${signedAgreementKind}
			and ${directDealFilter}
		union all
		select ${mailDealId} as deal_id, era_file.id, era_file.name,
			${signedAgreementDay(mailHappenedAt)}
		from ${mailFrom}
		join email_document era_attachment on era_attachment.email_activity_id = ${mailActivityId}
		join document era_file on era_file.id = era_attachment.document_id
		where era_file.kind = ${signedAgreementKind}
			${mailDealFilter ? sql`and ${mailDealFilter}` : sql``}
			and exists (select from email_mailbox era_box
				where era_box.activity_id = ${mailActivityId} and era_box.user_id = knowledge_partner())
	) era_any
	order by era_any.deal_id, era_any.id, era_any.day
)`;

// A signed agreement filed to the deal, or one a partner received on the deal's mail, secures representation.
// Only the explicit kind counts: a file name cannot tell a signed agreement from a draft or a termination.
// Aliases stay distinct from the caller's, which supplies the deal as a column reference.
const signedAgreementsOf = (deal: Expression<string>) => sql`(
	select ${signedAgreementEvidenceJson}
	from ${dedupedSignedAgreements({
		directDealFilter: sql`era_file.deal_id = ${deal}`,
		mailFrom: sql`activity_about era_about
			join activity era_mail on era_mail.id = era_about.activity_id`,
		mailDealId: sql`era_about.deal_id`,
		mailActivityId: sql`era_mail.id`,
		mailHappenedAt: sql`era_mail.happened_at`,
		mailDealFilter: sql`era_about.deal_id = ${deal}`,
	})} era
)`;

export const signedAgreementsByDealSql = (
	dealsCte: string,
	activitiesCte: string,
) => {
	const deals = sql.table(dealsCte);
	const activities = sql.table(activitiesCte);
	return sql<{ deal_id: string }>`(
		select era.deal_id, ${signedAgreementEvidenceJson} as items
		from ${dedupedSignedAgreements({
			directDealFilter: sql`era_file.deal_id in (select deal_id from ${deals})`,
			mailFrom: sql`${deals} pd join ${activities} ba on ba.deal_id = pd.deal_id`,
			mailDealId: sql`ba.deal_id`,
			mailActivityId: sql`ba.id`,
			mailHappenedAt: sql`ba.happened_at`,
		})} era
		group by era.deal_id)`;
};

export const stepEvidenceOf = (deal: Expression<string>) => sql<
	EvidenceRow[]
>`${signedAgreementsOf(deal)} || (
	select coalesce(jsonb_agg(to_jsonb(e) order by e.todo_key, e.occurred_on nulls last, e.source_kind, e.source_id), '[]')
	from deal_step_evidence(${deal}) e
) || (
	select coalesce(jsonb_agg(jsonb_build_object(
		'todo_key', p.todo_key, 'source_kind', 'workflow_email', 'source_id', p.activity_id,
		'occurred_on', (a.happened_at at time zone 'America/Chicago')::date,
		'detail', p.evidence, 'workflow_id', p.workflow_id, 'version', p.version, 'completed', p.completed
	) order by a.happened_at desc, p.activity_id), '[]')
	from deal_todo_mail_proof p join activity a on a.id = p.activity_id
	where p.deal_id = ${deal} and knowledge_partner() is not null
)`;

export const planFactsOf = (
	db: Transaction<DB>,
	deal: Expression<string>,
	kind: Expression<string | null>,
	spans: Expression<PhaseSpan[]> = phaseSpansOf(deal),
) =>
	db
		.selectFrom(workflowForRead(deal))
		.select((eb) => [
			chicagoDay(sql`now()`).$notNull().as("today"),
			"selected_workflow.workflow",
			stepEvidenceOf(deal).as("step_evidence"),
			jsonArrayFrom(criticalDatesOf(db, deal)).as("critical_dates"),
			sql<PhaseSpan[]>`${spans}`.as("phase_spans"),
			typicalLengthsOf(eb.ref("selected_workflow.workflow"), kind).as(
				"lengths",
			),
			ownDatesOf(deal).as("own_dates"),
		]);

export const hasForecastDate = (deal: Expression<string>) =>
	sql<boolean>`exists (select from critical_date cd where cd.deal_id = ${deal}
		and cd.status in ('open', 'proposed') and cd.kind in (${sql.join(forecastDateKinds)}))`;

type ChecklistFacts = Parameters<typeof checklistType>[0] & {
	id: string;
	owner: Parameters<typeof checklistOf>[0]["deal"]["owner"];
	invoiced_on: string | null;
	step_evidence: EvidenceRow[];
	critical_dates: (Parameters<typeof checklistOf>[0]["criticalDates"][number] &
		Omit<Parameters<typeof planOf>[0]["critical_dates"][number], "label">)[];
	today: string;
	workflow?: WorkflowPlan | null;
};

export const planChecklist = (facts: ChecklistFacts) =>
	checklistOf({
		deal: {
			id: facts.id,
			owner: facts.owner,
			type: checklistType(facts),
			invoiced_on: facts.invoiced_on,
		},
		criticalDates: facts.critical_dates,
		templateCurrent: true,
		workflow: facts.workflow ?? null,
		stepEvidence: facts.step_evidence,
		requests: [],
		today: facts.today,
	});

export const workflowSettlementsOf = (
	checklist: ReturnType<typeof planChecklist>,
) =>
	checklist.phases.flatMap(({ items }) =>
		items.flatMap(({ settlement }) => (settlement ? [settlement] : [])),
	);

type PlanReadFacts = ChecklistFacts &
	Pick<
		Parameters<typeof planOf>[0],
		"phase" | "outcome" | "phase_spans" | "lengths" | "own_dates" | "steps"
	> & {
		attention: Parameters<typeof forecastAttention>[0];
	};

export function planForRead(facts: PlanReadFacts, active = true) {
	const checklist = planChecklist(facts);
	const critical_dates = facts.critical_dates.map((date) => ({
		...date,
		label: criticalDateLabel(date.kind),
	}));
	const input = { ...facts, checklist, critical_dates };
	const forecast = planOf(input);
	const steps = new Map(
		workflowSettlementsOf(checklist).map((step) => [step.todo_key, step]),
	);
	const plan = {
		...forecast,
		rows: forecast.rows.map((row) => {
			const settlement = row.kind === "todo" && steps.get(row.id);
			return settlement ? { ...row, settlement } : row;
		}),
	};
	return {
		checklist,
		critical_dates,
		plan: active ? plan : { ...plan, forecast_gap: null },
		attention: active
			? forecastAttention(facts.attention, input, plan)
			: facts.attention,
	};
}

export function boardTimeline(
	facts: Omit<PlanReadFacts, "steps"> & {
		steps: (Parameters<typeof planOf>[0]["steps"][number] & {
			label: string;
			change_id: number | null;
		})[];
	},
) {
	const { phase, steps } = facts;
	const { plan, attention } = planForRead(facts);
	const sourceSteps = new Map(steps.map((step) => [`step:${step.id}`, step]));
	const dates = plan.rows
		.filter((row) => row.kind === "critical_date")
		.filter((row) => row.status !== "cleared");
	const rows = plan.rows
		.filter((row) => row.phase === phase || row.phase === null)
		.map((row) => {
			const step = sourceSteps.get(row.id);
			return row.kind === "step" && step
				? {
						...row,
						label: step.label,
						change_id: step.change_id,
					}
				: row;
		});
	const ids = new Set(rows.map((row) => row.id));
	return {
		attention,
		timeline: {
			...(facts.workflow && {
				workflow: {
					id: facts.workflow.id,
					version: facts.workflow.version,
					state: facts.workflow.state,
				},
			}),
			phase_spans: plan.phases,
			expected_signing_on: plan.expected_signing_on,
			signing_recorded: plan.rows.some(
				(row) =>
					row.kind === "todo" &&
					row.id === "executed_lease" &&
					row.state === "finished",
			),
			stale: plan.stale,
			at_risk_count: dates.filter((date) => date.at_risk).length,
			dates,
			rows,
			arrows: plan.arrows.filter(
				(arrow) => ids.has(arrow.from) && ids.has(arrow.to),
			),
		},
	};
}

export type WorkflowOverride = {
	amount: string;
	upper_amount: string | null;
	reason: string;
	target: "deal" | "client";
};

export const resolvedWorkflowOverride = (todo: Expression<string>) => sql`
	select o.amount::text, o.upper_amount::text, o.reason,
		case when o.deal_id is null then 'client' else 'deal' end as target
	from playbook_override o where (o.item_id, o.version, o.todo_key) =
		(r.item_id, r.version, ${todo})
		and o.ended_at is null and (o.deal_id = traits.deal_id or o.client_party_id = traits.client_party_id)
	order by (o.deal_id is not null) desc limit 1`;

type Guidance = SourcedRevision & {
	todo_key: string | null;
	conditions: {
		deal_kind: string | null;
		practice_type: string | null;
		practice_stage: string | null;
		market_id: string | null;
		market_city: string | null;
		client_party_id: string | null;
		deal_id: string | null;
		workflow_id: string | null;
	}[];
	override: WorkflowOverride | null;
	lender: {
		party_id: string;
		program: string;
		chosen_deals: number;
		completed_deals: number;
	} | null;
};

type GuidanceScope = "all" | "steps" | "references";

const knowledgeItemsForDeal = (deal: Expression<string>) =>
	sql`from knowledge_item i cross join lateral current_knowledge_revision(i.id) r cross join lateral (${accessibleRevisionSources}) source cross join lateral (${dealKnowledgeTraits(deal)}) traits`;

const knowledgeScopeMatch = (workflowId: Expression<string>) =>
	sql`(s.item_id, s.version) = (r.item_id, r.version) and i.kind <> 'workflow' and ${matchingKnowledgeTraits()} and (s.workflow_id is null or s.workflow_id = (${workflowId})::uuid) and (s.market_city is null or market_town_current(s.market_id, s.market_city)) and knowledge_deal_geography_matches(traits.deal_id, s.market_id, s.market_city)`;

const unscopedRevision = sql`not exists (select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version))`;

export const workflowGuidanceOf = (
	deal: Expression<string>,
	workflowId: Expression<string>,
	workflowSteps: Expression<string[]> | null,
	scope: GuidanceScope = "all",
) => {
	const todoFilter =
		scope === "steps"
			? sql`and s.todo_key is not null and s.todo_key = any((${workflowSteps})::text[])`
			: scope === "references"
				? sql`and s.todo_key is null`
				: sql`and (s.todo_key is null or s.todo_key = any((${workflowSteps})::text[]))`;
	const fallback =
		scope === "steps"
			? sql`i.kind = 'workflow'`
			: scope === "references"
				? unscopedRevision
				: sql`i.kind = 'workflow' or ${unscopedRevision}`;
	const kindFilter =
		scope === "references"
			? sql`i.kind not in ('lesson', 'playbook', 'workflow')`
			: sql`i.kind not in ('lesson', 'playbook') and (i.kind <> 'workflow' or i.id = (${workflowId})::uuid)`;
	return sql<
		Guidance[]
	>`coalesce((select jsonb_agg(to_jsonb(guidance) order by guidance.title, guidance.item_id, guidance.todo_key nulls first) from (select ${sourcedRevisionFields}, placement.todo_key, placement.conditions, to_jsonb(exception) as override, case when r.vendor_party_id is not null then jsonb_build_object('party_id', r.vendor_party_id, 'program', r.loan_program, 'chosen_deals', track.chosen, 'completed_deals', track.completed) end as lender ${knowledgeItemsForDeal(deal)} cross join lateral (select s.todo_key, jsonb_agg(to_jsonb(s) - array['id', 'item_id', 'version', 'todo_key', 'client_role', 'changed_by_user_id', 'changed_by_job', 'changed_for_user_id', 'created_at', 'changed_at'] order by s.id) as conditions from knowledge_scope s where ${knowledgeScopeMatch(workflowId)} ${todoFilter} group by s.todo_key union all select null, '[]' where ${fallback}) placement left join lateral (${resolvedWorkflowOverride(sql.ref("placement.todo_key"))}) exception on true left join lateral (select count(*) as chosen, count(*) filter (where state.outcome = 'won' or state.outcome is null and (state.phase_events[1]).phase in ('closed', 'invoiced')) as completed from (select dp.deal_id from deal_party dp where dp.role = 'lender' and dp.party_id = r.vendor_party_id union select dp.deal_id from imported_deal_party dp where dp.role = 'lender' and dp.party_id = r.vendor_party_id) chosen join deal_state state on state.deal_id = chosen.deal_id) track on r.vendor_party_id is not null where ${kindFilter}) guidance), '[]'::jsonb)`;
};

export const hasWorkflowReferencesOf = (
	deal: Expression<string>,
	workflowId: Expression<string>,
) =>
	sql<boolean>`exists (select ${knowledgeItemsForDeal(deal)} where i.kind not in ('lesson', 'playbook', 'workflow') and (exists (select from knowledge_scope s where ${knowledgeScopeMatch(workflowId)} and s.todo_key is null) or ${unscopedRevision}))`;

export async function readDealWorkflowReferences(
	db: Transaction<DB>,
	deal: string,
) {
	const row = await db
		.selectFrom("deal as target")
		.crossJoinLateral(workflowForRead(sql.ref("target.id")))
		.select([
			sql<
				Guidance[]
			>`case when selected_workflow.workflow ->> 'state' = 'current' then ${workflowGuidanceOf(
				sql.ref("target.id"),
				sql<string>`selected_workflow.workflow ->> 'id'`,
				null,
				"references",
			)} else '[]'::jsonb end`.as("reference_guidance"),
		])
		.where("target.id", "=", deal)
		.executeTakeFirst();
	return row ?? null;
}

export async function readWorkflowGuidance(
	db: Transaction<DB>,
	deal: string,
	workflow: Extract<WorkflowPlan, { state: "current" }>,
) {
	const {
		rows: [row],
	} = await sql<{ guidance: Guidance[] }>`
		select ${workflowGuidanceOf(
			sql.val(deal),
			sql.val(workflow.id),
			sql.val(workflow.steps.map((step) => step.todo_key)),
		)} as guidance
	`.execute(db);
	return row?.guidance ?? [];
}
