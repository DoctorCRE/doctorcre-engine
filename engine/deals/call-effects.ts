import { sql, type Transaction } from "kysely";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import { createStep } from "../next-steps.ts";
import { SaveRefusal } from "../save.ts";
import { latestChange } from "../seen-change.ts";
import { lockDeal } from "./next-change.ts";

export async function applyCapturedStep(
	tx: Transaction<DB>,
	{
		deal_id,
		what,
		due_on,
		evidence,
		activity_id,
		started_at,
	}: {
		deal_id: string;
		what: string;
		due_on: string | undefined;
		evidence: string;
		activity_id: string;
		started_at: string;
	},
) {
	if (
		what
			.trim()
			.split(/\s+/u)
			.filter((word) => /[a-z\d]/i.test(word)).length < 2
	)
		return;
	await lockDeal(tx, deal_id);
	const prior = await tx
		.selectFrom("next_step")
		.select("id")
		.select(
			sql<boolean>`changed_at < ${started_at}::timestamptz`.as("predates_call"),
		)
		.where("deal_id", "=", deal_id)
		.where("owner_party_id", "=", ACTING_USER)
		.where("call_activity_id", "is not", null)
		.where("property_id", "is", null)
		.where("item_title", "is", null)
		.where("status", "=", "open")
		.forNoKeyUpdate()
		.executeTakeFirst();
	if (prior && !prior.predates_call) return;
	const step = await createStep(tx, {
		deal_id,
		what,
		...(due_on && { due_on }),
		replaces: "current",
		call: { activity_id, evidence_quote: evidence },
	});
	return {
		next_step_id: step.next_step_id,
		base_version: step.change_id ?? 0,
		prior: prior
			? { id: prior.id, version: await latestChange(tx, "next_step", prior.id) }
			: null,
	};
}

export async function undoCapturedStep(
	tx: Transaction<DB>,
	dealId: string,
	applied: NonNullable<Awaited<ReturnType<typeof applyCapturedStep>>>,
) {
	await lockDeal(tx, dealId);
	const step = await tx
		.selectFrom("next_step")
		.select("status")
		.where("id", "=", applied.next_step_id)
		.forNoKeyUpdate()
		.executeTakeFirst();
	const prior =
		applied.prior &&
		(await tx
			.selectFrom("next_step")
			.select("status")
			.where("id", "=", applied.prior.id)
			.forNoKeyUpdate()
			.executeTakeFirst());
	if (
		step?.status !== "open" ||
		(await latestChange(tx, "next_step", applied.next_step_id)) !==
			applied.base_version ||
		(applied.prior &&
			(prior?.status !== "cancelled" ||
				(await latestChange(tx, "next_step", applied.prior.id)) !==
					applied.prior.version))
	)
		throw new SaveRefusal(new Refusal(409, "version_conflict"));
	await tx
		.updateTable("next_step")
		.set({
			resolution: "cancelled",
			resolved_at: sql`clock_timestamp()`,
			resolution_reason: "Undid automatic call change",
		})
		.where("id", "=", applied.next_step_id)
		.execute();
	if (applied.prior)
		await tx
			.updateTable("next_step")
			.set({ resolution: null, resolved_at: null, resolution_reason: null })
			.where("id", "=", applied.prior.id)
			.execute();
}
