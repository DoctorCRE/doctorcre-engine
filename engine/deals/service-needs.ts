import { sql, type Transaction } from "kysely";
import type { Service } from "../../shared/relationships-core.ts";
import type { DB } from "../next-database.d.ts";
import { sortedHash } from "../save.ts";
import { normalizeBoardPhase, selectDealState } from "./next-board.ts";
import { selectOpenClientDeals } from "./next-read.ts";
import {
	ownDatesOf,
	planChecklist,
	stepEvidenceOf,
	workflowForRead,
} from "./plan-read.ts";
import { notEndedPhase } from "./shared.ts";

const requiredService = new Map<string, Service>([
	["introduce_lenders", "lender"],
	["financing_prework", "lender"],
	["financing_commitment", "lender"],
	["contract_draft", "attorney"],
	["attorney_comments", "attorney"],
	["legal_review", "attorney"],
	["ti_scope", "contractor"],
	["title_commitment", "title"],
	["inspections", "inspector"],
]);

type NeedScope = { focusOwner: string } | { dealIds?: readonly string[] };

export async function readServiceNeeds(
	db: Transaction<DB>,
	day: string,
	scope: NeedScope,
) {
	if ("dealIds" in scope && scope.dealIds?.length === 0) return [];
	let query = selectDealState(db);
	if ("focusOwner" in scope) {
		const open = selectOpenClientDeals(db, day)
			.where("d.owner_user_id", "=", scope.focusOwner)
			.clearSelect()
			.select("d.id");
		query = query
			.where("d.id", "in", open)
			.where("d.market_id", "is not", null);
	} else {
		query = query
			.where("state.cohort", "=", "open")
			.where("state.parked", "=", false)
			.where(notEndedPhase(sql.ref("state.phase")));
		if (scope.dealIds) query = query.where("d.id", "in", scope.dealIds);
	}
	const deals = await query
		.crossJoinLateral(workflowForRead(sql.ref("d.id")))
		.select((eb) => [
			"selected_workflow.workflow",
			"d.changed_at",
			"p.changed_at as phase_revision",
			stepEvidenceOf(eb.ref("d.id")).as("step_evidence"),
			ownDatesOf(eb.ref("d.id")).as("dates"),
		])
		.execute();
	return deals.flatMap((deal) => {
		const checklist = planChecklist({
			...deal,
			today: day,
			critical_dates: [],
		});
		if (checklist.template_state !== "current") return [];
		const phaseId = normalizeBoardPhase(deal.phase);
		const phase = checklist.phases.find((p) => p.id === phaseId);
		if (!phase) return [];
		return phase.items.flatMap((item) => {
			const service = requiredService.get(item.id);
			if (!service || item.settlement?.state !== "open") return [];
			return [
				{
					deal_id: deal.id,
					todo: item.id,
					need: item.label,
					phase: phase.label,
					service,
					due: deal.dates[item.id] ?? null,
					evidence: sortedHash({
						workflow: checklist.workflow,
						deal: deal.changed_at,
						phase: deal.phase_revision,
						type: checklist.deal_type,
						settlement: item.settlement,
						proof: item.evidence_items,
					}),
				},
			];
		});
	});
}
