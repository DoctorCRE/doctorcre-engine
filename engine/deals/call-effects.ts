import { sql, type Transaction } from "kysely";
import {
	deleteGeneratedNotes,
	generatedNoteState,
	lockGeneratedNotes,
	noteLinkInsert,
} from "../activity/handled-notes.ts";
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

type CapturedStep = NonNullable<Awaited<ReturnType<typeof applyCapturedStep>>>;

export async function capturedStepIsCurrent(
	tx: Transaction<DB>,
	applied: CapturedStep,
	lock = false,
) {
	const step = (id: string) => {
		const query = tx
			.selectFrom("next_step")
			.select("status")
			.where("id", "=", id);
		return (lock ? query.forNoKeyUpdate() : query).executeTakeFirst();
	};
	if (
		(await step(applied.next_step_id))?.status !== "open" ||
		(await latestChange(tx, "next_step", applied.next_step_id)) !==
			applied.base_version
	)
		return false;
	const { prior } = applied;
	return (
		!prior ||
		((await step(prior.id))?.status === "cancelled" &&
			(await latestChange(tx, "next_step", prior.id)) === prior.version)
	);
}

export async function undoCapturedStep(
	tx: Transaction<DB>,
	dealId: string,
	applied: CapturedStep,
) {
	await lockDeal(tx, dealId);
	if (!(await capturedStepIsCurrent(tx, applied, true)))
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

export const callReportInsert = sql`
	r.table_name = 'activity' and r.action = 'insert'
	and r.record = jsonb_build_object('id', s.activity_id)
	and r.new_value->>'kind' = 'call' and r.changed_by_job = 'call_capture'
	and r.changed_for_user_id = s.owner_user_id`;

export const capturedNote = sql`
	left join change n on n.table_name = 'activity' and n.action = 'insert'
		and n.record = jsonb_build_object('id', e.applied->'activity_id')
		and n.saved_in = r.saved_in and n.changed_at = r.changed_at
		and n.changed_by_job = r.changed_by_job and n.changed_for_user_id = r.changed_for_user_id
		and n.new_value->>'kind' = 'note' and n.new_value->>'summary' = e.payload->>'what'
		and n.new_value->>'happened_at' = r.new_value->>'happened_at'
	left join activity live on live.id = (n.record->>'id')::uuid
	left join change l on ${noteLinkInsert} and l.record->>'deal_id' = e.deal_id::text
	cross join lateral (${generatedNoteState}) note`;

export async function undoCapturedNote(
	tx: Transaction<DB>,
	source: string,
	effectKey: string,
	noteId: string,
) {
	await lockGeneratedNotes(tx, [noteId]);
	const {
		rows: [note],
	} = await sql<{ state: string }>`
		select note.state from call_capture_effect e
		join call_capture_session s using (source_session_id)
		join change r on ${callReportInsert}
		${capturedNote}
		where e.source_session_id = ${source} and e.effect_key = ${effectKey}
	`.execute(tx);
	if (note?.state !== "applied")
		throw new SaveRefusal(new Refusal(409, "version_conflict"));
	await deleteGeneratedNotes(tx, [noteId]);
}
