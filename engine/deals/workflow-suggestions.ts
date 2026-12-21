import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { Refusal, refuse } from "../answer.ts";
import { assignProposalRelease } from "../attention-sweeps.ts";
import { isCalendarDate } from "../calendar-date.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { fit, isStoredText, isUuid } from "../request-shape.ts";
import {
	openWorkflowSuggestionDeals,
	withdrawnSuggestionReason,
	workflowSuggestionDeals,
	workflowSuggestionStep,
} from "./workflow-suggestion-read.ts";

const JOB = "workflow_suggestions";

type Suggestion = {
	deal_id: string;
	what: string;
	todo_key: string;
	evidence: string;
	today: string;
	days: number | null;
};

async function propose(db: Transaction<DB>) {
	// A decision locks its proposal before the deal. Skip rows another decision already holds.
	const { rows: pending } = await sql<{ id: string; deal_id: string }>`
		select id, deal_id from proposal where kind = 'workflow_step' and status = 'pending'
			and todo_key is not null order by id for update skip locked
	`.execute(db);
	const locked = new Set(pending.map(({ id }) => id));
	const open = await openWorkflowSuggestionDeals(db).execute();
	const ids = [
		...new Set([
			...pending.map(({ deal_id }) => deal_id),
			...open.map(({ id }) => id),
		]),
	];
	if (ids.length === 0) return { proposed: 0, already_proposed: 0 };
	await sql`select id from deal where id = any(${ids}::uuid[]) order by id for update`.execute(
		db,
	);
	const deals = await workflowSuggestionDeals(db, ids).execute();
	const withdrawals: { id: string; reason: string | null }[] = [];
	const suggestions: Suggestion[] = [];
	let already_proposed = 0;
	for (const deal of deals) {
		const step = workflowSuggestionStep(deal);
		const pending = deal.proposals.find(({ status }) => status === "pending");
		if (pending) {
			if (pending.todo_key === null || pending.todo_key === step?.todo) {
				if (step) already_proposed += 1;
				continue;
			}
			if (!locked.has(pending.id)) continue;
			withdrawals.push({
				id: pending.id,
				reason: withdrawnSuggestionReason(deal, pending.todo_key),
			});
		}
		if (!step) continue;
		suggestions.push({
			deal_id: deal.id,
			what: step.label,
			todo_key: step.todo,
			evidence: `Checklist · next in ${step.phaseLabel}`,
			today: deal.today,
			days: deal.lengths[step.todo] ?? null,
		});
	}
	if (withdrawals.length > 0) {
		await sql`
			update proposal p set status = 'withdrawn', withdrawn_reason = w.reason
			from jsonb_to_recordset(${JSON.stringify(withdrawals)}::jsonb) as w(id uuid, reason text)
			where p.id = w.id
		`.execute(db);
	}
	if (suggestions.length === 0) return { proposed: 0, already_proposed };
	const { rows } = await sql<Parameters<typeof assignProposalRelease>[1]>`
		insert into proposal (kind, evidence, proposed_by_job, deal_id, what, todo_key, due_on)
		select 'workflow_step', evidence, ${JOB}, deal_id, what, todo_key, today + days
		from jsonb_to_recordset(${JSON.stringify(suggestions)}::jsonb)
			as suggestion(deal_id uuid, what text, todo_key text, evidence text, today date, days int)
		order by deal_id
		on conflict (deal_id) where kind = 'workflow_step' and status = 'pending' do nothing
		returning id, ball_user_id, created_at
	`.execute(db);
	for (const proposal of rows) await assignProposalRelease(db, proposal);
	return {
		proposed: rows.length,
		already_proposed: already_proposed + suggestions.length - rows.length,
	};
}

export { propose as proposeWorkflowSuggestions };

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
