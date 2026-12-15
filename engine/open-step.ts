import { type Expression, sql, type Transaction } from "kysely";
import pg from "pg";
import type { CallSuggestionStep } from "../shared/deals.ts";
import { Refusal } from "./answer.ts";
import type { DB } from "./next-database.d.ts";
import { SaveRefusal } from "./save.ts";

export const openDealStep = (
	dealId: string | Expression<string | null>,
	ownerId: Expression<string>,
	callFollowUp?: Expression<boolean>,
) => sql`from next_step existing
	where existing.deal_id = ${dealId}::uuid and existing.owner_party_id = ${ownerId}
		and existing.status = 'open' and existing.item_title is null and existing.property_id is null
		${callFollowUp ? sql`and (existing.call_activity_id is not null) = (${callFollowUp})` : sql``}`;

export const callSuggestionCurrentStep = (userId: string) => sql<{
	current_step: CallSuggestionStep | null;
} | null>`case when p.status = 'pending' and p.kind = 'next_step'
	and ((p.activity_kind = 'call' and p.deal_id is not null)
		or (p.deal_id is null and p.property_id is null and exists (
			select from party_role r where r.party_id = p.party_id and r.role = 'lead' and r.stage <> 'archived'
		))) then jsonb_build_object('current_step', (
		select jsonb_build_object('next_step_id', existing.id, 'what', existing.what, 'due_on', existing.due_on,
			'change_id', coalesce((select max(id) from change
				where table_name = 'next_step' and record = jsonb_build_object('id', existing.id)), 0))
		from next_step existing
		where existing.owner_party_id = coalesce(p.owner_party_id, ${userId}::uuid)
			and existing.status = 'open' and existing.item_title is null and existing.property_id is null
			and ((p.activity_kind = 'call' and existing.deal_id = p.deal_id)
				or (p.deal_id is null and existing.deal_id is null and existing.party_id = p.party_id
					and existing.call_activity_id is null))
		order by (existing.call_activity_id is not null) desc limit 1
	)) end`;

type StepOwner = {
	deal_id?: string | null | undefined;
	party_id?: string | null | undefined;
	owner_party_id: string | null;
	call_activity_id?: string | null | undefined;
};

export async function saveOpenStep<T>(
	tx: Transaction<DB>,
	step: StepOwner,
	save: () => Promise<T>,
): Promise<T> {
	if (step.deal_id)
		await sql`select from deal where id = ${step.deal_id}::uuid for no key update`.execute(
			tx,
		);
	await sql`savepoint open_step`.execute(tx);
	try {
		const result = await save();
		await sql`release savepoint open_step`.execute(tx);
		return result;
	} catch (error) {
		if (
			!(error instanceof pg.DatabaseError) ||
			error.code !== "23505" ||
			error.constraint !== "next_step_one_open_per_owner"
		)
			throw error;
		// Clear the failed statement so a new snapshot can see a concurrent winner.
		await sql`rollback to savepoint open_step`.execute(tx);
		const {
			rows: [existing],
		} = await sql<{ id: string }>`
			select id from next_step
			where status = 'open' and item_title is null and property_id is null
				and owner_party_id = coalesce(${step.owner_party_id}::uuid, nullif(current_setting('engine.user_id', true), '')::uuid)
				and (call_activity_id is not null) = ${Boolean(step.call_activity_id)}
				and deal_id is not distinct from ${step.deal_id ?? null}::uuid
				and party_id is not distinct from ${step.party_id ?? null}::uuid`.execute(
			tx,
		);
		throw new SaveRefusal(
			new Refusal(409, "open_step_exists", {
				next_step_id: existing?.id ?? null,
			}),
		);
	}
}
