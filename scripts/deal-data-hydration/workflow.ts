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
		// The plan reader requires a partner or workflow job identity.
		const result = await sql<{ eligible: boolean }>`
			select exists (
				select from deal d
				cross join lateral (select case
					when d.renews_lease_id is not null then 'lease'
					when d.kind in ('lease', 'purchase') then d.kind
					when d.kind is null and d.reason in ('start_up', 'relocation', 'expansion', 'additional_office') then 'lease'
					else 'other' end as kind) selected
				join workflow w on w.deal_kind = selected.kind and w.selector = case
					when d.renews_lease_id is not null then 'renewal'
					when selected.kind = 'other' then 'fallback'
					else 'standard' end
				left join deal_party client on client.deal_id = d.id and client.role = 'client'
				left join party_role role on role.party_id = client.party_id and role.role = 'client'
				left join client_vertical cv on cv.party_id = client.party_id
				left join practice_type pt on pt.label = cv.vertical
				cross join lateral current_knowledge_revision(w.id) r
				join playbook_step p on (p.workflow_id, p.version) = (w.id, r.version)
				where d.id = ${deal}::uuid and workflow_calendar_active()
					and w.id = ${workflow}::uuid and r.version = ${version} and p.todo_key = ${todo}
					and p.track in ('main', 'alongside') and (p.common or exists (select from knowledge_scope scope
						where (scope.item_id, scope.version, scope.todo_key) = (p.workflow_id, p.version, p.todo_key)
							and (scope.client_party_id is null or scope.client_party_id = client.party_id)
							and (scope.deal_id is null or scope.deal_id = d.id)
							and (scope.practice_type is null or scope.practice_type = pt.slug)
							and (scope.practice_stage is null or scope.practice_stage = role.practice_stage)))
			) as eligible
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
						issue: "missing_prerequisite",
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
							issue: "missing_prerequisite",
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
					issue: "needs_partner_save",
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
					issue: "missing_prerequisite",
					reason: "workflow revision is not current and applicable",
				};
		},
	};
}
