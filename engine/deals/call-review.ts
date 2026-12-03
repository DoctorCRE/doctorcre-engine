import { type Expression, sql, type Transaction } from "kysely";
import { stepTextKey } from "../../shared/deals.ts";
import { visibleSuggestion } from "../home-inbox-review.ts";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import { openDealStep } from "../open-step.ts";

export const decidableCallProposal = (userId: string | Expression<string>) =>
	sql<boolean>`(case when p.kind = 'next_step_done' then
			step.owner_party_id = ${userId}::uuid and (p.status <> 'pending' or step.status = 'open')
		else p.decided_by_user_id = ${userId}::uuid or ${visibleSuggestion(userId)} end)`;

export const copiedCallStep = sql<boolean>`p.kind = 'next_step'
	and p.proposed_by_job = 'old_system' and p.activity_kind in ('call', 'meeting')
	and p.deal_id is not null`;

export async function lockOpenDealStep(
	tx: Transaction<DB>,
	{
		dealId,
		owner,
		what,
		callFollowUp,
	}: {
		dealId: string;
		owner: string | null;
		what: string | null;
		callFollowUp: boolean;
	},
) {
	const {
		rows: [existing],
	} = await sql<{ id: string; what: string }>`
		select existing.id, existing.what
		${openDealStep(dealId, sql<string>`coalesce(${owner}::uuid, ${ACTING_USER})`, sql.val(callFollowUp))}
		for no key update`.execute(tx);
	return (
		existing && {
			id: existing.id,
			matches:
				what !== null && stepTextKey(existing.what) === stepTextKey(what),
		}
	);
}

export const openCopiedCallStepText = (userId: string) => sql<string | null>`
	case when p.status = 'pending' and (${copiedCallStep}) then (
		select existing.what
		${openDealStep(sql.ref("p.deal_id"), sql<string>`coalesce(p.owner_party_id, ${userId}::uuid)`, sql<boolean>`p.activity_kind = 'call'`)}
	) end`;
