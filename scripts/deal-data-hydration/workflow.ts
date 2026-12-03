import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { DB } from "../../engine/next-database.d.ts";
import {
	type Candidate,
	day,
	reviewedFact,
	sourceKey,
	uuid,
} from "./reconcile.ts";

const workflowIdentity = {
	workflow: uuid,
	version: z.int().positive(),
	todo: sourceKey,
};
const fact = z.discriminatedUnion("kind", [
	z.strictObject({
		...reviewedFact,
		...workflowIdentity,
		kind: z.literal("plan_target"),
		target: day,
	}),
	z.strictObject({
		...reviewedFact,
		...workflowIdentity,
		kind: z.literal("workflow_confirmation"),
	}),
	z.strictObject({
		...reviewedFact,
		...workflowIdentity,
		kind: z.literal("workflow_settlement"),
		proposal: uuid,
	}),
]);

export async function preflight(tx: Transaction<DB>) {
	const result = await sql<{ ready: boolean }>`
		select workflow_calendar_active() and exists (
			select from pg_constraint
			where conrelid = 'next.proposal'::regclass
				and conname = 'workflow_proposal_requires_key' and convalidated and contype = 'c'
				and regexp_replace(lower(pg_get_expr(conbin, conrelid)), '[()[:space:]]', '', 'g')
					= 'kind<>''workflow_step''::textortodo_keyisnotnull'
		) and not exists (
			select from proposal where kind = 'workflow_step' and todo_key is null
		) as ready
	`.execute(tx);
	if (result.rows[0]?.ready !== true)
		throw new Error("Wave 0 workflow key enforcement is missing or incomplete");
}

export function workflowCandidate(value: unknown): Candidate {
	const row = fact.parse(value);
	const { deal, source, vacancy, todo, workflow, version } = row;
	const checkPlan = async (tx: Transaction<DB>) => {
		const result = await sql<{ eligible: boolean }>`
			select exists (select from (select workflow_plan_for_deal(${deal}::uuid) as plan) p,
				lateral jsonb_array_elements(p.plan -> 'steps') step
				where p.plan ->> 'state' = 'current' and p.plan ->> 'id' = ${workflow}
					and (p.plan ->> 'version')::integer = ${version} and step ->> 'todo_key' = ${todo}) as eligible
		`.execute(tx);
		return result.rows[0]?.eligible === true;
	};
	if (row.kind !== "plan_target") {
		const key = { deal_id: deal, todo_key: todo };
		return {
			table: "deal_todo_progress",
			deal,
			source,
			key,
			after:
				row.kind === "workflow_settlement" ? { ...key, settled: true } : key,
			vacancy: null,
			check: async (tx) => {
				if (!(await checkPlan(tx)))
					return {
						state: "unresolved",
						reason: "workflow revision is not current and applicable",
					};
				if (row.kind === "workflow_settlement") {
					const evidence = await tx
						.selectFrom("proposal as p")
						.leftJoin("deal_todo_progress as progress", (join) =>
							join
								.onRef("progress.deal_id", "=", "p.deal_id")
								.onRef("progress.todo_key", "=", "p.todo_key"),
						)
						.select(["p.status", "progress.settled"])
						.where("p.id", "=", row.proposal)
						.where("p.kind", "=", "workflow_step")
						.where("p.deal_id", "=", deal)
						.where("p.todo_key", "=", todo)
						.executeTakeFirst();
					if (
						!evidence ||
						!["accepted", "dismissed"].includes(evidence.status) ||
						!evidence.settled
					) {
						return {
							state: "unresolved",
							reason: "workflow suggestion requires Wave 0 reconciliation",
						};
					}
					return;
				}
				const history = await tx
					.selectFrom("playbook_completion")
					.select("id")
					.where("deal_id", "=", deal)
					.where("todo_key", "=", todo)
					.executeTakeFirst();
				const progress = await tx
					.selectFrom("deal_todo_progress")
					.select(["completed_at", "skip_reason"])
					.where("deal_id", "=", deal)
					.where("todo_key", "=", todo)
					.executeTakeFirst();
				if (history || progress?.completed_at || progress?.skip_reason) {
					return {
						state: "protected",
						reason: "keep the exact completion, skip or reopen decision",
					};
				}
				return {
					state: "unresolved",
					reason: "completion requires the authenticated partner save",
				};
			},
		};
	}
	const key = { deal_id: deal, todo };
	return {
		table: "deal_plan_date",
		deal,
		source,
		key,
		after: { ...key, target_on: row.target },
		vacancy,
		check: async (tx) => {
			const saved = await tx
				.selectFrom("deal_plan_date")
				.select("target_on")
				.where("deal_id", "=", deal)
				.where("todo", "=", todo)
				.executeTakeFirst();
			if (saved?.target_on === null)
				return {
					state: "protected",
					reason: "partner cleared the plan target",
				};
			if (!(await checkPlan(tx)))
				return {
					state: "unresolved",
					reason: "workflow revision is not current and applicable",
				};
		},
	};
}
