import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { sql, type Transaction } from "kysely";
import { jsonArrayFrom, jsonObjectFrom } from "kysely/helpers/postgres";
import { z } from "zod";
import { Refusal, refuse } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { fit, isStoredText, isUuid } from "../request-shape.ts";
import { nextChecklistStep } from "./checklist.ts";
import { isOpenBoardDeal, selectNextDealsWithFacts } from "./next-board.ts";
import {
	commissionsOf,
	currentLeaseOf,
	planChecklist,
	workflowPlanOf,
} from "./plan-read.ts";

const JOB = "workflow_suggestions";

function openDeals(db: Transaction<DB>, ids?: string[]) {
	const board = selectNextDealsWithFacts(db);
	return db
		.selectFrom((ids ? board.where("d.id", "in", ids) : board).as("board"))
		.where(isOpenBoardDeal)
		.where("operating_state", "=", "active")
		.where(
			sql<boolean>`not exists (
				select from next_step s
				where s.deal_id = board.id and s.status = 'open' and s.item_title is null
			)`,
		)
		.where(
			sql<boolean>`not exists (
				select from proposal p
				where p.deal_id = board.id and p.status = 'pending' and p.kind = 'next_step'
			)`,
		)
		.orderBy("id");
}

async function dueOn(
	db: Transaction<DB>,
	today: string,
	kind: string | null,
	todo: string,
) {
	if (!kind) return null;
	const { rows } = await sql<{ due_on: string }>`
		select (${today}::date + days)::text as due_on
		from typical_length where deal_kind = ${kind} and todo = ${todo}
	`.execute(db);
	return rows[0]?.due_on ?? null;
}

async function propose(db: Transaction<DB>) {
	const ids = (await openDeals(db).select("id").execute()).map(({ id }) => id);
	if (ids.length === 0) return { proposed: 0, already_proposed: 0 };
	await sql`select id from deal where id = any(${ids}::uuid[]) order by id for update`.execute(
		db,
	);
	const deals = await openDeals(db, ids)
		.select((eb) => [
			"id",
			"phase",
			"kind",
			"reason",
			"type",
			"owner",
			"renewal_lease_unrecorded",
			"invoiced_on",
			workflowPlanOf(eb.ref("board.id")).as("workflow"),
			jsonArrayFrom(commissionsOf(db, eb.ref("board.id"))).as("commissions"),
			jsonObjectFrom(currentLeaseOf(db, eb.ref("board.id"))).as("lease"),
			jsonArrayFrom(
				db
					.selectFrom("proposal")
					.select(["todo_key", "what", "status"])
					.whereRef("deal_id", "=", eb.ref("board.id"))
					.where("kind", "=", "workflow_step"),
			).as("proposals"),
		])
		.execute();
	const {
		rows: [clock],
	} = await sql<{ today: string }>`
		select (now() at time zone 'America/Chicago')::date::text as today
	`.execute(db);
	if (!clock) throw new Error("Chicago today was not read");
	let proposed = 0;
	let already_proposed = 0;
	for (const deal of deals) {
		if (deal.workflow?.state === "approval_pending") continue;
		const checklist = planChecklist({
			...deal,
			critical_dates: [],
			today: clock.today,
		});
		const step = nextChecklistStep(
			checklist.phases,
			deal.phase,
			(item) =>
				deal.workflow?.state !== "current" &&
				deal.proposals.some(
					(p) =>
						p.status !== "pending" &&
						(p.todo_key === null
							? p.what === item.label
							: p.todo_key === item.id),
				),
		);
		if (!step) continue;
		// A decision may hold the proposal row while waiting for this deal lock.
		if (deal.proposals.some(({ status }) => status === "pending")) {
			already_proposed += 1;
			continue;
		}
		const evidence = `From the checklist · ${step.label} is next in ${step.phaseLabel}`;
		const inserted = await sql<{ id: string }>`
			insert into proposal (kind, evidence, proposed_by_job, deal_id, what, todo_key, due_on)
			values ('workflow_step', ${evidence}, ${JOB}, ${deal.id}::uuid, ${step.label},
				${step.todo}, ${await dueOn(db, clock.today, deal.kind, step.todo)}::date)
			on conflict (deal_id) where kind = 'workflow_step' and status = 'pending' do nothing
			returning id
		`.execute(db);
		if (inserted.rows.length > 0) proposed += 1;
		else already_proposed += 1;
	}
	return { proposed, already_proposed };
}

const draftText = z.string().refine(isStoredText);
const draftDate = z
	.string()
	.refine((value) => isCalendarDate(value) && !value.startsWith("0000"));
const draftId = z.string().refine(isUuid);
const draftSource = z
	.strictObject({
		locator: draftText.nullish(),
		observed_on: draftDate.nullish(),
		document_id: draftId.nullish(),
		activity_id: draftId.nullish(),
		deal_id: draftId.nullish(),
	})
	.refine(
		({ locator, document_id, activity_id, deal_id }) =>
			[locator, document_id, activity_id, deal_id].filter(Boolean).length === 1,
	);
const draftScope = z.strictObject({
	deal_kind: draftText.nullish(),
	practice_type: draftText.nullish(),
	practice_stage: draftText.nullish(),
	market_id: draftId.nullish(),
	market_city: draftText.nullish(),
	client_party_id: draftId.nullish(),
	deal_id: draftId.nullish(),
	workflow_id: draftId.nullish(),
	todo_key: draftText.nullish(),
});
const knowledgeDraft = z.strictObject({
	idempotency_key: draftId,
	kind: z.enum([
		"playbook",
		"rule_of_thumb",
		"market_observation",
		"lender_term",
		"company_rule",
		"doctrine",
		"procedure",
		"rubric",
		"lesson",
	]),
	revision: z.strictObject({
		title: draftText,
		notes: draftText.nullish(),
		measure: draftText.nullish(),
		unit: draftText.nullish(),
		amount: z.number().nullish(),
		upper_amount: z.number().nullish(),
		denominator: z.number().nullish(),
		denominator_unit: draftText.nullish(),
		age_band: draftText.nullish(),
		vendor_party_id: draftId.nullish(),
		loan_program: draftText.nullish(),
		expires_on: draftDate.nullish(),
	}),
	sources: z.array(draftSource).min(1),
	scopes: z.array(draftScope),
	topics: z
		.array(z.string().regex(/^[a-z][a-z0-9_]*$/))
		.refine((topics) => new Set(topics).size === topics.length),
});

async function draftKnowledge(
	db: Transaction<DB>,
	{ kind, revision, sources, scopes, topics }: z.infer<typeof knowledgeDraft>,
) {
	const {
		rows: [saved],
	} = await sql<{ item_id: string; version: number }>`
		select item_id, version from draft_workflow_knowledge(
			${kind}, ${JSON.stringify(revision)}::jsonb, ${JSON.stringify(sources)}::jsonb,
			${JSON.stringify(scopes)}::jsonb, ${topics}::text[])
	`.execute(db);
	if (!saved) throw new Error("Knowledge draft was not saved");
	return saved;
}

const workflowJob = createMiddleware<NextSaveEnv>(async (c, next) => {
	if (c.get("stamp")?.job !== JOB)
		return refuse(c, new Refusal(403, "unknown_job"));
	await next();
});

export const workflowSuggestions = new Hono<NextSaveEnv>()
	.post("/deals/workflow-suggestions", workflowJob, (c) =>
		answerNextSave(
			c,
			"propose-workflow-suggestions",
			(body) => fit(body, { idempotency_key: isUuid }, ["idempotency_key"]),
			propose,
		),
	)
	.post("/deals/workflow-suggestions/knowledge-drafts", workflowJob, (c) =>
		answerNextSave(
			c,
			"draft-workflow-knowledge",
			(body) => {
				const parsed = knowledgeDraft.safeParse(body);
				return parsed.success
					? parsed.data
					: new Refusal(400, "invalid_field_value");
			},
			draftKnowledge,
			201,
		),
	);
