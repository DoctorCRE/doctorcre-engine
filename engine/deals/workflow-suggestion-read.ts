import { sql, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import type { DB } from "../next-database.d.ts";
import { isOpenOrdinaryStep } from "../ordinary-step.ts";
import { nextChecklistStep } from "./checklist.ts";
import { isOpenBoardDeal, selectNextDealsWithFacts } from "./next-board.ts";
import {
	planChecklist,
	stepEvidenceOf,
	typicalLengthsOf,
	workflowForRead,
} from "./plan-read.ts";

const eligibleDeal = sql<boolean>`
	(${isOpenBoardDeal}) and operating_state = 'active'
	and not exists (select from next_step s
		where s.deal_id = board.id and ${isOpenOrdinaryStep("s")})
	and not exists (select from proposal p
		where p.deal_id = board.id and p.status = 'pending' and p.kind = 'next_step')
`;

export function openWorkflowSuggestionDeals(db: Transaction<DB>) {
	return db
		.selectFrom(selectNextDealsWithFacts(db).as("board"))
		.select("id")
		.where(eligibleDeal);
}

export function workflowSuggestionDeals(db: Transaction<DB>, deals: string[]) {
	return db
		.selectFrom(
			selectNextDealsWithFacts(db).where("d.id", "in", deals).as("board"),
		)
		.crossJoinLateral(workflowForRead(sql.ref("board.id")))
		.select((eb) => [
			"board.id",
			"phase",
			"kind",
			"reason",
			"type",
			"owner",
			"renewal_lease_unrecorded",
			"invoiced_on",
			eligibleDeal.as("eligible"),
			sql<string>`knowledge_business_day()::text`.as("today"),
			"selected_workflow.workflow",
			typicalLengthsOf(
				eb.ref("selected_workflow.workflow"),
				eb.ref("board.kind"),
			).as("lengths"),
			stepEvidenceOf(eb.ref("board.id")).as("step_evidence"),
			jsonArrayFrom(
				db
					.selectFrom("workflow_suggestion")
					.select((eb) => [
						eb.ref("id").$notNull().as("id"),
						"todo_key",
						"what",
						"status",
					])
					.whereRef("deal_id", "=", eb.ref("board.id")),
			).as("proposals"),
		])
		.orderBy("id");
}

type SuggestionDeal = Awaited<
	ReturnType<ReturnType<typeof workflowSuggestionDeals>["execute"]>
>[number];

type ReadDeal = Omit<SuggestionDeal, "lengths">;

const dealChecklist = (deal: ReadDeal) =>
	planChecklist({ ...deal, critical_dates: [] });

export function workflowSuggestionStep(deal: ReadDeal) {
	if (!deal.eligible) return null;
	return nextChecklistStep(
		dealChecklist(deal).phases,
		deal.phase,
		(item) =>
			deal.workflow?.state !== "current" &&
			deal.proposals.some(
				(p) =>
					(p.status === "accepted" || p.status === "dismissed") &&
					(p.todo_key === null
						? p.what === item.label
						: p.todo_key === item.id),
			),
	);
}

// Null leaves the database's general reason: the deal itself is no longer eligible.
export function withdrawnSuggestionReason(deal: ReadDeal, todo: string) {
	const { phases } = dealChecklist(deal);
	const phase = phases.find(({ items }) => items.some(({ id }) => id === todo));
	const item = phase?.items.find(({ id }) => id === todo);
	if (!item) return null;
	if (item.status === "complete" || item.status === "received")
		return item.evidence_ref
			? `${item.label} is done: ${item.evidence_ref}`
			: `${item.label} is done`;
	const current = phases.find(({ id }) => id === deal.phase);
	return current && current.id !== phase?.id
		? `Deal moved to ${current.label}`
		: null;
}

export async function readWorkflowSuggestionStep(
	db: Transaction<DB>,
	dealId: string,
) {
	const deal = await workflowSuggestionDeals(db, [dealId]).executeTakeFirst();
	return deal ? workflowSuggestionStep(deal) : null;
}
