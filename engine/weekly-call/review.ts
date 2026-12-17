import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { weeklyUpdateSkip } from "../../shared/weekly-update.ts";
import { Refusal } from "../answer.ts";
import {
	type DocEmailDraft,
	draftRow,
	lockDraftAdvisory,
} from "../doc-email-draft.ts";
import { weeklyUpdateEvent } from "../doc-events.ts";
import { docRunCeilings } from "../doc-run-ceilings.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { ACTING_USER, stampNextSave } from "../next-save.ts";
import type { DatabaseEnv } from "../reader.ts";
import { SaveRefusal } from "../save.ts";
import { isArguments } from "../save-door.ts";
import { checkWeeklyCopy, copyUnits } from "./copy.ts";
import { announceCall, type WeeklyLiveEnv } from "./live.ts";
import { checkPreparedCopy } from "./prepare.ts";
import { type Fact, weeklyFact } from "./projection.ts";

type Tx = Transaction<DB>;

export type WeeklyUpdateRow = {
	id: string;
	call_id: string;
	deal_id: string;
	owner_user_id: string;
	audience: string;
	party_id: string;
	role: string;
	contact_id: string;
	address: string;
	basis_digest: string;
	revision: number;
	event_id: string | null;
	turn_id: string | null;
	retired_at: string | null;
};

const factList = z.array(weeklyFact);

function extractWeeklyFacts(context: unknown): Fact[] {
	if (!isArguments(context)) return [];
	const workbench = isArguments(context.email_workbench)
		? context.email_workbench
		: null;
	const raw =
		workbench?.confirmed_facts ??
		workbench?.facts ??
		context.confirmed_facts ??
		context.facts;
	if (!Array.isArray(raw)) return [];
	const parsed = factList.safeParse(raw);
	return parsed.success ? parsed.data : [];
}

async function actingPartner(tx: Tx) {
	const { id } = await tx
		.selectNoFrom(sql<string | null>`knowledge_partner()`.as("id"))
		.executeTakeFirstOrThrow();
	if (!id) throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
	return id;
}

export async function asDocWorkJob<T>(
	tx: Tx,
	run: (tx: Tx) => Promise<T>,
): Promise<T> {
	const {
		rows: [current],
	} = await sql<{ job: string }>`
		select coalesce(current_setting('engine.job', true), '') as job
	`.execute(tx);
	const previous = current?.job ?? "";
	await stampNextSave(tx, { job: "doc_work" });
	try {
		return await run(tx);
	} finally {
		await sql`select set_config('engine.job', ${previous}, true)`
			.execute(tx)
			.catch(() => undefined); // Best-effort reset: an aborted transaction refuses it, and run's own error must surface.
	}
}

export async function findWeeklyUpdateForDraft(
	tx: Tx,
	draftId: string,
	forUpdate = false,
): Promise<WeeklyUpdateRow | undefined> {
	let query = tx
		.selectFrom("weekly_update")
		.select([
			"id",
			"call_id",
			"deal_id",
			"owner_user_id",
			"audience",
			"party_id",
			"role",
			"contact_id",
			sql<string>`address::text`.as("address"),
			"basis_digest",
			"revision",
			"event_id",
			"turn_id",
			"retired_at",
		])
		.where("turn_id", "=", draftId)
		.where("owner_user_id", "=", ACTING_USER);
	if (forUpdate) query = query.forUpdate();
	return query.executeTakeFirst();
}

export async function readTurnWeeklyFacts(
	tx: Tx,
	turnId: string,
	owner: string,
): Promise<Fact[]> {
	const turn = await tx
		.selectFrom("doc_turn")
		.select("context")
		.where("id", "=", turnId)
		.where("owner_user_id", "=", owner)
		.executeTakeFirst();
	return extractWeeklyFacts(turn?.context);
}

export async function readWeeklyCopyContext(
	tx: Tx,
	callId: string,
	owner: string,
) {
	const [call, sender] = await Promise.all([
		tx
			.selectFrom("weekly_call")
			.select(sql<string>`week_of::text`.as("week_of"))
			.where("id", "=", callId)
			.executeTakeFirst(),
		tx
			.selectFrom("party")
			.select("name")
			.where("id", "=", owner)
			.executeTakeFirst(),
	]);
	if (!call?.week_of || !sender?.name) return null;
	return { week_of: call.week_of, sender_name: sender.name };
}

function workSummary(
	dealName: string | undefined,
	contactName: string | undefined,
	update: Pick<WeeklyUpdateRow, "audience" | "role">,
) {
	const title = dealName?.trim()
		? `Weekly update · ${dealName.trim()}`
		: "Weekly update";
	const audience =
		update.audience === "client" ? "Client" : `Vendor (${update.role})`;
	const why_now = contactName?.trim()
		? `${audience} update for ${contactName.trim()}`
		: `${audience} update prepared after the weekly call`;
	return { title, why_now };
}

// Binds ready Doc work in the same transaction after doc_email_draft exists, so
// no generic runner ever sees or claims an intermediate queued row.
export async function bindWeeklyUpdateWork(
	tx: Tx,
	turn: { id: string },
	fields: { document_ids?: string[] | undefined },
) {
	const update = await findWeeklyUpdateForDraft(tx, turn.id, true);
	if (!update) return;
	if (update.retired_at !== null)
		throw new SaveRefusal(
			new Refusal(409, "draft_changed", { reason: "weekly_basis_changed" }),
		);
	if (fields.document_ids?.length)
		throw new SaveRefusal(
			new Refusal(409, "draft_changed", {
				reason: "weekly_attachments_forbidden",
			}),
		);
	const [deal, contact] = await Promise.all([
		tx
			.selectFrom("deal")
			.select("name")
			.where("id", "=", update.deal_id)
			.executeTakeFirst(),
		tx
			.selectFrom("party")
			.select("name")
			.where("id", "=", update.contact_id)
			.executeTakeFirst(),
	]);
	const { title, why_now } = workSummary(deal?.name, contact?.name, update);
	const eventId = await asDocWorkJob(tx, async (tx) => {
		let id = update.event_id;
		if (!id) {
			const event = weeklyUpdateEvent(update);
			const inserted = await tx
				.insertInto("doc_event")
				.values({
					occurrence_key: event.occurrence_key,
					kind: event.kind,
					owner_user_id: event.owner_user_id,
					record_kind: event.record_kind,
					record_id: event.record_id,
					source_version: event.source_version,
					expires_at: event.expires_at,
				})
				.onConflict((conflict) => conflict.column("occurrence_key").doNothing())
				.returning("id")
				.executeTakeFirst();
			id =
				inserted?.id ??
				(
					await tx
						.selectFrom("doc_event")
						.select("id")
						.where("occurrence_key", "=", event.occurrence_key)
						.executeTakeFirstOrThrow()
				).id;
		}
		const { runCeilingSeconds, spendCeilingCents } =
			docRunCeilings.weekly_update;
		const {
			rows: [insertedWork],
		} = await sql<{ id: string }>`
			insert into doc_work (event_id, owner_user_id, lane, expires_at, run_ceiling_seconds, spend_ceiling_cents)
			select id, owner_user_id, 'background', expires_at,
				${Math.max(1200, runCeilingSeconds)}, ${spendCeilingCents}
			from doc_event where id = ${id}
			on conflict (event_id) do nothing returning id
		`.execute(tx);
		const workId =
			insertedWork?.id ??
			(
				await tx
					.selectFrom("doc_work")
					.select("id")
					.where("event_id", "=", id)
					.executeTakeFirstOrThrow()
			).id;
		if (insertedWork) {
			await sql`update doc_event set job_id = ${workId} where id = ${id}`.execute(
				tx,
			);
		}
		await tx
			.updateTable("doc_work")
			.set({
				state: "ready",
				title,
				why_now,
				finished_at: sql<string>`now()`,
			})
			.where("id", "=", workId)
			.where("state", "=", "queued")
			.execute();
		return id;
	});
	if (!update.event_id) {
		await tx
			.updateTable("weekly_update")
			.set({ event_id: eventId })
			.where("id", "=", update.id)
			.where("owner_user_id", "=", ACTING_USER)
			.where("event_id", "is", null)
			.execute();
	}
}

async function lockWeeklyReady(tx: Tx, draft: DocEmailDraft) {
	const update = await findWeeklyUpdateForDraft(tx, draft.id, true);
	if (!update) return null;
	if (
		update.retired_at !== null ||
		!update.event_id ||
		draft.document_ids.length > 0
	)
		throw new SaveRefusal(
			new Refusal(409, "draft_changed", {
				reason: "weekly_basis_changed",
				version: draft.version,
			}),
		);
	const work = await tx
		.selectFrom("doc_work")
		.select(["id", "state"])
		.where("event_id", "=", update.event_id)
		.where("owner_user_id", "=", draft.owner_user_id)
		.forUpdate()
		.executeTakeFirst();
	if (work?.state !== "ready") {
		const current =
			work ??
			(await tx
				.selectFrom("doc_work")
				.select("state")
				.where("event_id", "=", update.event_id)
				.where("owner_user_id", "=", draft.owner_user_id)
				.executeTakeFirst());
		throw new SaveRefusal(
			new Refusal(409, "draft_changed", {
				reason:
					current?.state === "rejected" ? "weekly_skipped" : "draft_changed",
				version: draft.version,
			}),
		);
	}
	return { update, work };
}

async function verifyWeeklyProjectionAndCopy(
	tx: Tx,
	update: WeeklyUpdateRow,
	draft: DocEmailDraft,
	candidate: { subject: string; body: string },
) {
	const facts = await readTurnWeeklyFacts(tx, draft.id, draft.owner_user_id);
	const checked = await checkPreparedCopy(tx, update.id, facts);
	if (checked.state !== "current")
		throw new SaveRefusal(
			new Refusal(409, "draft_changed", {
				reason: "weekly_basis_changed",
				version: draft.version,
			}),
		);
	const context = await readWeeklyCopyContext(
		tx,
		update.call_id,
		draft.owner_user_id,
	);
	if (!context)
		throw new SaveRefusal(
			new Refusal(409, "draft_changed", {
				reason: "weekly_basis_changed",
				version: draft.version,
			}),
		);
	const units = copyUnits(checked.packet, {
		reader_name: checked.reader.name,
		...context,
	});
	const verdict = checkWeeklyCopy(units, candidate);
	if (verdict.state === "blocked")
		throw new SaveRefusal(
			new Refusal(409, "draft_changed", {
				reason: "unsafe_weekly_copy",
				copy_reason: verdict.reason,
				...(verdict.sentence !== undefined && { sentence: verdict.sentence }),
				version: draft.version,
			}),
		);
	return checked;
}

export async function checkWeeklyDraftEdit(
	tx: Tx,
	draft: DocEmailDraft,
	content: {
		recipients?: string[] | undefined;
		subject?: string | undefined;
		body?: string | undefined;
	},
) {
	const locked = await lockWeeklyReady(tx, draft);
	if (!locked) return false;
	const { update } = locked;
	if (
		content.recipients !== undefined &&
		(content.recipients.length !== 1 ||
			content.recipients[0] !== update.address)
	)
		throw new SaveRefusal(
			new Refusal(409, "draft_changed", {
				reason: "recipient_blocked",
				version: draft.version,
			}),
		);
	await verifyWeeklyProjectionAndCopy(tx, update, draft, {
		subject: content.subject ?? draft.subject,
		body: content.body ?? draft.body,
	});
	return true;
}

export async function checkWeeklyDraftApproval(
	tx: Tx,
	draft: DocEmailDraft,
	approval: {
		cc: string | undefined;
		recipients: string[];
		subject: string;
		body: string;
	},
) {
	const locked = await lockWeeklyReady(tx, draft);
	if (!locked) return null;
	const { update, work } = locked;
	if (
		approval.subject !== draft.subject ||
		approval.body !== draft.body ||
		approval.recipients.length !== 1 ||
		approval.recipients[0] !== draft.recipients[0] ||
		approval.recipients[0] !== update.address
	)
		throw new SaveRefusal(
			new Refusal(409, "draft_changed", {
				reason: "exact_copy_required",
				version: draft.version,
			}),
		);
	const checked = await verifyWeeklyProjectionAndCopy(tx, update, draft, {
		subject: draft.subject,
		body: draft.body,
	});
	if (!approval.cc || approval.cc !== checked.reader.cc)
		throw new SaveRefusal(
			new Refusal(409, "draft_changed", {
				reason: "partner_cc_changed",
				version: draft.version,
			}),
		);
	return { update, work_id: work.id };
}

export async function settleWeeklyWorkApproved(tx: Tx, workId: string) {
	await tx
		.updateTable("doc_work")
		.set({
			state: "approved",
			decided_at: sql<string>`now()`,
			decided_by_user_id: ACTING_USER,
		})
		.where("id", "=", workId)
		.where("owner_user_id", "=", ACTING_USER)
		.where("state", "=", "ready")
		.executeTakeFirstOrThrow();
}

export async function checkWeeklyRewrite(tx: Tx, draft: DocEmailDraft) {
	const update = await findWeeklyUpdateForDraft(tx, draft.id);
	if (!update) return null;
	if (
		update.retired_at !== null ||
		!update.event_id ||
		draft.document_ids.length > 0
	)
		return new Refusal(409, "draft_changed", {
			reason: "weekly_basis_changed",
			version: draft.version,
		});
	const work = await tx
		.selectFrom("doc_work")
		.select("state")
		.where("event_id", "=", update.event_id)
		.where("owner_user_id", "=", draft.owner_user_id)
		.executeTakeFirst();
	if (work?.state !== "ready")
		return new Refusal(409, "draft_changed", {
			reason: work?.state === "rejected" ? "weekly_skipped" : "draft_changed",
			version: draft.version,
		});
	const facts = await readTurnWeeklyFacts(tx, draft.id, draft.owner_user_id);
	const checked = await checkPreparedCopy(tx, update.id, facts);
	return checked.state === "current"
		? null
		: new Refusal(409, "draft_changed", {
				reason: "weekly_basis_changed",
				version: draft.version,
			});
}

async function skipWeeklyUpdate(
	tx: Tx,
	request: {
		call_id: string;
		update_id: string;
		version: number;
		idempotency_key: string;
	},
) {
	const owner = await actingPartner(tx);
	// Read immutable turn_id first so we acquire the draft advisory lock before any row locks.
	const initial = await tx
		.selectFrom("weekly_update")
		.select(["turn_id", "event_id", "retired_at"])
		.where("id", "=", request.update_id)
		.where("call_id", "=", request.call_id)
		.where("owner_user_id", "=", owner)
		.executeTakeFirst();
	if (!initial) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (!initial.turn_id || !initial.event_id || initial.retired_at !== null)
		throw new SaveRefusal(new Refusal(409, "draft_changed"));

	await lockDraftAdvisory(tx, initial.turn_id);
	const draft = await draftRow(tx, initial.turn_id);
	if (!draft) throw new SaveRefusal(new Refusal(404, "not_found"));
	const update = await tx
		.selectFrom("weekly_update")
		.select(["id", "call_id", "event_id", "retired_at"])
		.where("id", "=", request.update_id)
		.where("call_id", "=", request.call_id)
		.where("owner_user_id", "=", owner)
		.forUpdate()
		.executeTakeFirst();
	if (!update) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (!update.event_id || update.retired_at !== null)
		throw new SaveRefusal(
			new Refusal(409, "draft_changed", { version: draft.version }),
		);
	const work = await tx
		.selectFrom("doc_work")
		.select(["id", "state"])
		.where("event_id", "=", update.event_id)
		.where("owner_user_id", "=", owner)
		.forUpdate()
		.executeTakeFirst();

	if (draft.version !== request.version)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { version: draft.version }),
		);
	if (draft.approval_id || !work || work.state !== "ready")
		throw new SaveRefusal(
			new Refusal(409, "draft_changed", { version: draft.version }),
		);

	const settled = await tx
		.updateTable("doc_work")
		.set({
			state: "rejected",
			decided_at: sql<string>`now()`,
			decided_by_user_id: ACTING_USER,
			reject_reason: "not_needed",
			reject_note: null,
		})
		.where("id", "=", work.id)
		.where("owner_user_id", "=", owner)
		.where("state", "=", "ready")
		.returning(["id as work_id", "state", "decided_at"])
		.executeTakeFirstOrThrow();

	return {
		call_id: update.call_id,
		update_id: update.id,
		work_id: settled.work_id,
		draft_id: draft.id,
		version: draft.version,
		state: "skipped" as const,
		work_state: settled.state,
		decided_at: settled.decided_at,
	};
}

// Retires a conclusively unsent weekly copy (failed turn, stale draft, skipped
// draft, failed release, or pre-dispatch stopped release) so prepare can issue
// a fresh revision without ever replacing a sent or unresolved release.
export async function retireUnsentWeeklyUpdate(
	tx: Tx,
	target: { call_id: string; update_id: string },
) {
	const owner = await actingPartner(tx);
	const initial = await tx
		.selectFrom("weekly_update")
		.select(["turn_id", "retired_at"])
		.where("id", "=", target.update_id)
		.where("call_id", "=", target.call_id)
		.where("owner_user_id", "=", owner)
		.executeTakeFirst();
	if (!initial) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (initial.turn_id) await lockDraftAdvisory(tx, initial.turn_id);

	const update = await tx
		.selectFrom("weekly_update")
		.select(["id", "call_id", "turn_id", "event_id", "retired_at"])
		.where("id", "=", target.update_id)
		.where("call_id", "=", target.call_id)
		.where("owner_user_id", "=", owner)
		.forUpdate()
		.executeTakeFirst();
	if (!update) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (update.retired_at !== null)
		return {
			call_id: update.call_id,
			update_id: update.id,
			retired_at: update.retired_at,
		};

	if (update.turn_id) {
		const turn = await tx
			.selectFrom("doc_turn")
			.select("state")
			.where("id", "=", update.turn_id)
			.where("owner_user_id", "=", owner)
			.executeTakeFirst();
		if (turn && (turn.state === "queued" || turn.state === "working"))
			throw new SaveRefusal(new Refusal(409, "turn_in_progress"));

		const unresolved = await tx
			.selectFrom("reply_draft_release")
			.select("draft_id")
			.where("doc_email_draft_id", "=", update.turn_id)
			.where("mailbox_user_id", "=", owner)
			.where(
				sql<boolean>`outcome = 'confirmed_sent' or (outcome = 'pending' and (dispatched_at is not null or review_required_at is null))`,
			)
			.limit(1)
			.executeTakeFirst();
		if (unresolved)
			throw new SaveRefusal(
				new Refusal(409, "draft_changed", {
					reason: "weekly_update_released",
				}),
			);
	}

	if (update.event_id) {
		const work = await tx
			.selectFrom("doc_work")
			.select(["id", "state"])
			.where("event_id", "=", update.event_id)
			.where("owner_user_id", "=", owner)
			.forUpdate()
			.executeTakeFirst();
		if (work?.state === "ready") {
			await tx
				.updateTable("doc_work")
				.set({
					state: "rejected",
					decided_at: sql<string>`now()`,
					decided_by_user_id: ACTING_USER,
					reject_reason: "not_needed",
					reject_note: null,
				})
				.where("id", "=", work.id)
				.where("owner_user_id", "=", owner)
				.where("state", "=", "ready")
				.execute();
		}
	}

	const retired = await tx
		.updateTable("weekly_update")
		.set({ retired_at: sql<string>`now()` })
		.where("id", "=", update.id)
		.where("owner_user_id", "=", owner)
		.where("retired_at", "is", null)
		.returning(["id as update_id", "call_id", "retired_at"])
		.executeTakeFirstOrThrow();
	return {
		call_id: retired.call_id,
		update_id: retired.update_id,
		retired_at: retired.retired_at as string,
	};
}

export const weeklyReview = new Hono<
	DatabaseEnv & NextSaveEnv & WeeklyLiveEnv
>().post("/weekly-calls/:id/updates/:update/skip", async (c) =>
	announceCall(
		c.env,
		await answerNextSave(
			c,
			"weekly-update-skip",
			(body) => {
				const call_id = z.uuid().safeParse(c.req.param("id"));
				const update_id = z.uuid().safeParse(c.req.param("update"));
				if (!call_id.success || !update_id.success)
					return new Refusal(404, "not_found");
				const parsed = weeklyUpdateSkip.safeParse(body);
				if (!parsed.success) return new Refusal(400, "invalid_field_value");
				return {
					call_id: call_id.data,
					update_id: update_id.data,
					...parsed.data,
				};
			},
			skipWeeklyUpdate,
			200,
			undefined,
			{ partnerReceipt: true },
		),
		c.req.param("id").toLowerCase(),
	),
);
