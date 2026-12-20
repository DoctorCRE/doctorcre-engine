import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { weeklyExcerptDecision } from "../../shared/weekly-call.ts";
import {
	queueDealNoteTriage,
	recordActivity,
} from "../activity/next-record.ts";
import { Refusal, refuse } from "../answer.ts";
import type { JsonObject } from "../database.d.ts";
import { DocNotices } from "../live/doc-notices.ts";
import type { LivePublishEnv } from "../live/publish.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import type { Stamp } from "../next-save.ts";
import { SaveRefusal } from "../save.ts";
import { announceCall } from "./live.ts";
import { type WeeklyMediaBucket, weeklyObjectExpired } from "./media.ts";
import { saveCallNote } from "./notes.ts";
import { readRoster } from "./roster.ts";
import { readExcerptText } from "./segments.ts";

export type WeeklyCallExcerptsEnv = NextSaveEnv & {
	Variables: NextSaveEnv["Variables"] & {
		partnerSession?: { readOnly?: boolean };
	};
	Bindings: LivePublishEnv & {
		DEAL_DOCUMENTS?: WeeklyMediaBucket;
		WEEKLY_EXTRACT_NOW?: () => Date;
	};
};

type ExcerptDecisionInput = z.infer<typeof weeklyExcerptDecision> & {
	call_id: string;
	excerpt_id: string;
};

type ExcerptRow = {
	id: string;
	input_id: string;
	call_id: string;
	start_offset: number;
	end_offset: number;
	start_ms: number | null;
	end_ms: number | null;
	status: string;
	proposed_deal_id: string | null;
	deal_id: string | null;
	note_activity_id: string | null;
	revision: number;
};

const conflict = (rule: string, extra: Record<string, unknown> = {}) =>
	new SaveRefusal(new Refusal(409, "version_conflict", { rule, ...extra }));

function opaqueExcerpt(row: ExcerptRow): JsonObject {
	return {
		id: row.id,
		input_id: row.input_id,
		start_offset: row.start_offset,
		end_offset: row.end_offset,
		start_ms: row.start_ms,
		end_ms: row.end_ms,
		status: row.status,
		proposed_deal_id: row.proposed_deal_id,
		deal_id: row.deal_id,
		note_activity_id: row.note_activity_id,
		revision: row.revision,
	};
}

async function actingPartner(tx: Transaction<DB>): Promise<string> {
	const {
		rows: [actor],
	} = await sql<{ id: string | null }>`
		select knowledge_partner() as id
	`.execute(tx);
	if (!actor?.id) {
		throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
	}
	return actor.id;
}

async function invalidatePreparedCall(tx: Transaction<DB>, callId: string) {
	const call = await tx
		.selectFrom("weekly_call")
		.select(["revision", "prepared_revision"])
		.where("id", "=", callId)
		.forUpdate()
		.executeTakeFirstOrThrow();
	if (
		call.prepared_revision !== null &&
		call.prepared_revision === call.revision
	) {
		await tx
			.updateTable("weekly_call")
			.set({ revision: call.revision + 1 })
			.where("id", "=", callId)
			.execute();
	}
}

async function appendDealNoteSource(
	tx: Transaction<DB>,
	callId: string,
	dealId: string,
	activityId: string,
	currentRevision: number,
) {
	await tx
		.updateTable("weekly_call_deal")
		.set({
			evidence_revision: currentRevision + 1,
			sources: sql`coalesce((
				select jsonb_agg(item) from jsonb_array_elements(sources) item
				where not (item ->> 'kind' = 'activity' and item ->> 'id' = ${activityId}::text)
			), '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
				'kind', 'activity', 'id', ${activityId}::text, 'revision', '1'))`,
		})
		.where("call_id", "=", callId)
		.where("deal_id", "=", dealId)
		.execute();
}

async function removeDealNoteSource(
	tx: Transaction<DB>,
	callId: string,
	dealId: string,
	activityId: string,
	currentRevision: number,
) {
	await tx
		.updateTable("weekly_call_deal")
		.set({
			evidence_revision: currentRevision + 1,
			sources: sql`coalesce((
				select jsonb_agg(item) from jsonb_array_elements(sources) item
				where not (item ->> 'kind' = 'activity' and item ->> 'id' = ${activityId}::text)
			), '[]'::jsonb)`,
		})
		.where("call_id", "=", callId)
		.where("deal_id", "=", dealId)
		.execute();
}

function splitTimeRange(
	startOffset: number,
	endOffset: number,
	at: number,
	startMs: number | null,
	endMs: number | null,
): {
	leftStartMs: number | null;
	leftEndMs: number | null;
	rightStartMs: number | null;
	rightEndMs: number | null;
} {
	if (startMs === null || endMs === null) {
		return {
			leftStartMs: null,
			leftEndMs: null,
			rightStartMs: null,
			rightEndMs: null,
		};
	}
	const ratio = (at - startOffset) / (endOffset - startOffset);
	const midMs = Math.round(startMs + (endMs - startMs) * ratio);
	if (midMs > startMs && midMs < endMs) {
		return {
			leftStartMs: startMs,
			leftEndMs: midMs,
			rightStartMs: midMs,
			rightEndMs: endMs,
		};
	}
	return {
		leftStartMs: startMs,
		leftEndMs: endMs,
		rightStartMs: startMs,
		rightEndMs: endMs,
	};
}

// Each excerpt state carries only its own decision columns; moving clears the rest.
type ExcerptState =
	| { status: "excluded"; decided_by_user_id: string }
	| { status: "unassigned"; proposed_deal_id: string | null }
	| {
			status: "filed";
			deal_id: string;
			decided_by_user_id: string;
			note_activity_id: string;
			proposed_deal_id?: string;
	  };

function moveExcerpt(
	tx: Transaction<DB>,
	id: string,
	revision: number,
	state: ExcerptState,
) {
	const cleared = {
		deal_id: null,
		decided_by_user_id: null,
		note_activity_id: null,
	};
	return tx
		.updateTable("weekly_call_excerpt")
		.set({ ...cleared, ...state, revision })
		.where("id", "=", id)
		.execute();
}

const excerptColumns = [
	"id",
	"input_id",
	"call_id",
	"start_offset",
	"end_offset",
	"start_ms",
	"end_ms",
	"status",
	"proposed_deal_id",
	"deal_id",
	"note_activity_id",
	"revision",
] as const;

type Decision<Kind extends ExcerptDecisionInput["decision"]> = Extract<
	ExcerptDecisionInput,
	{ decision: Kind }
>;

// The locked excerpt and its source, shared by every decision.
type Deciding = {
	tx: Transaction<DB>;
	excerpt: ExcerptRow;
	input: { object_key: string; expires_at: string };
	partnerId: string;
	stamp: Stamp;
	bucket: Pick<WeeklyMediaBucket, "get"> | undefined;
	now: Date;
};

const excerptText = (
	{ excerpt, input, now }: Deciding,
	bucket: Pick<WeeklyMediaBucket, "get">,
) =>
	readExcerptText(
		bucket,
		input.object_key,
		excerpt.start_offset,
		excerpt.end_offset,
		input.expires_at,
		now,
	);

async function lockExcerpt(
	tx: Transaction<DB>,
	request: ExcerptDecisionInput,
): Promise<ExcerptRow> {
	const excerpt = await tx
		.selectFrom("weekly_call_excerpt")
		.select(excerptColumns)
		.where("id", "=", request.excerpt_id)
		.where("call_id", "=", request.call_id)
		.forUpdate()
		.executeTakeFirst();
	if (!excerpt) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (excerpt.revision !== request.revision) {
		throw conflict("weekly_call_excerpt_revision", {
			excerpt: opaqueExcerpt(excerpt),
		});
	}
	if (excerpt.status === "excluded") {
		throw conflict("weekly_call_excerpt_excluded");
	}
	return excerpt;
}

async function excludeExcerpt(
	{ tx, excerpt, partnerId }: Deciding,
	request: Decision<"exclude">,
): Promise<JsonObject> {
	if (excerpt.status === "filed") {
		throw conflict("weekly_call_excerpt_filed");
	}
	const nextRevision = excerpt.revision + 1;
	await moveExcerpt(tx, excerpt.id, nextRevision, {
		status: "excluded",
		decided_by_user_id: partnerId,
	});
	return {
		call_id: request.call_id,
		excerpt_id: excerpt.id,
		decision: "exclude",
		status: "excluded",
		revision: nextRevision,
	};
}

// A split leaves words on both sides; a source that is gone cannot be checked.
async function assertSplitPoint(deciding: Deciding, at: number): Promise<void> {
	const { excerpt, bucket } = deciding;
	const invalid = () =>
		new SaveRefusal(
			new Refusal(400, "invalid_field_value", { fields: ["at"] }),
		);
	if (at <= excerpt.start_offset || at >= excerpt.end_offset) throw invalid();
	const text = bucket ? await excerptText(deciding, bucket) : null;
	if (text === null) return;
	const splitIndex = at - excerpt.start_offset;
	if (!text.slice(0, splitIndex).trim() || !text.slice(splitIndex).trim()) {
		throw invalid();
	}
}

async function splitExcerpt(
	deciding: Deciding,
	request: Decision<"split">,
): Promise<JsonObject> {
	const { tx, excerpt } = deciding;
	if (excerpt.status === "filed") {
		throw conflict("weekly_call_excerpt_filed");
	}
	await assertSplitPoint(deciding, request.at);
	const times = splitTimeRange(
		excerpt.start_offset,
		excerpt.end_offset,
		request.at,
		excerpt.start_ms,
		excerpt.end_ms,
	);
	const leftRevision = excerpt.revision + 1;
	const left = await tx
		.updateTable("weekly_call_excerpt")
		.set({
			end_offset: request.at,
			start_ms: times.leftStartMs,
			end_ms: times.leftEndMs,
			status: "unassigned",
			proposed_deal_id: null,
			revision: leftRevision,
		})
		.where("id", "=", excerpt.id)
		.returning(excerptColumns)
		.executeTakeFirstOrThrow();
	const right = await tx
		.insertInto("weekly_call_excerpt")
		.values({
			input_id: excerpt.input_id,
			call_id: excerpt.call_id,
			start_offset: request.at,
			end_offset: excerpt.end_offset,
			start_ms: times.rightStartMs,
			end_ms: times.rightEndMs,
			status: "unassigned",
			proposed_deal_id: null,
		})
		.returning(excerptColumns)
		.executeTakeFirstOrThrow();
	return {
		call_id: request.call_id,
		excerpt_id: excerpt.id,
		decision: "split",
		revision: leftRevision,
		excerpts: [opaqueExcerpt(left), opaqueExcerpt(right)],
	};
}

// A live call takes the excerpt as one of its notes; after the wrap it files as a plain deal note.
async function fileExcerptNote(
	tx: Transaction<DB>,
	request: Decision<"confirm">,
	dealId: string,
	text: string,
	stamp: Stamp,
): Promise<string> {
	const call = await tx
		.selectFrom("weekly_call")
		.select(["ended_at", "revision", "prepared_revision"])
		.where("id", "=", request.call_id)
		.forShare()
		.executeTakeFirst();
	if (!call) throw new SaveRefusal(new Refusal(404, "not_found"));

	await tx
		.insertInto("weekly_call_deal")
		.values({ call_id: request.call_id, deal_id: dealId })
		.onConflict((c) => c.doNothing())
		.execute();
	const dealRow = await tx
		.selectFrom("weekly_call_deal")
		.select("evidence_revision")
		.where("call_id", "=", request.call_id)
		.where("deal_id", "=", dealId)
		.forUpdate()
		.executeTakeFirstOrThrow();

	if (call.ended_at === null) {
		const saved = await saveCallNote(
			tx,
			{
				idempotency_key: request.idempotency_key,
				call_id: request.call_id,
				deal_id: dealId,
				revision: dealRow.evidence_revision,
				text,
			},
			stamp,
		);
		return saved.activity_id;
	}
	const recorded = await recordActivity(tx, {
		idempotency_key: request.idempotency_key,
		kind: "note",
		about: [{ deal_id: dealId }],
		summary: text,
		from_party_id: null,
		reached: null,
		email: null,
	});
	await queueDealNoteTriage(tx, recorded.activity_id, stamp);
	await appendDealNoteSource(
		tx,
		request.call_id,
		dealId,
		recorded.activity_id,
		dealRow.evidence_revision,
	);
	await invalidatePreparedCall(tx, request.call_id);
	return recorded.activity_id;
}

async function confirmExcerpt(
	deciding: Deciding,
	request: Decision<"confirm">,
	dealId: string,
): Promise<JsonObject> {
	const { tx, excerpt, partnerId, stamp, bucket } = deciding;
	if (excerpt.status === "filed") {
		throw conflict("weekly_call_excerpt_already_filed");
	}
	if (!bucket) {
		throw new SaveRefusal(new Refusal(503, "database_unavailable"));
	}
	const noteText = (await excerptText(deciding, bucket))?.trim() ?? "";
	if (!noteText || noteText.includes("\0")) {
		throw conflict("weekly_call_excerpt_unavailable");
	}
	const activityId = await fileExcerptNote(
		tx,
		request,
		dealId,
		noteText,
		stamp,
	);
	const nextRevision = excerpt.revision + 1;
	await moveExcerpt(tx, excerpt.id, nextRevision, {
		status: "filed",
		deal_id: dealId,
		decided_by_user_id: partnerId,
		note_activity_id: activityId,
	});
	return {
		call_id: request.call_id,
		excerpt_id: excerpt.id,
		decision: "confirm",
		status: "filed",
		deal_id: dealId,
		note_activity_id: activityId,
		revision: nextRevision,
	};
}

async function proposeDeal(
	{ tx, excerpt }: Deciding,
	request: Decision<"correct">,
	dealId: string,
): Promise<JsonObject> {
	const nextRevision = excerpt.revision + 1;
	await moveExcerpt(tx, excerpt.id, nextRevision, {
		status: "unassigned",
		proposed_deal_id: dealId,
	});
	return {
		call_id: request.call_id,
		excerpt_id: excerpt.id,
		decision: "correct",
		status: "unassigned",
		proposed_deal_id: dealId,
		deal_id: null,
		note_activity_id: null,
		revision: nextRevision,
	};
}

// Lock the filed note and confirm it has not been edited since filing.
async function assertNoteUnchanged(
	deciding: Deciding,
	noteId: string,
): Promise<void> {
	const { tx, bucket } = deciding;
	const changed = () =>
		conflict("weekly_call_note_changed", { activity_id: noteId });
	const note = await tx
		.selectFrom("activity")
		.select(["id", "summary"])
		.where("id", "=", noteId)
		.forUpdate()
		.executeTakeFirst();
	if (!note) throw changed();
	const {
		rows: [edited],
	} = await sql<{ modified: boolean }>`
		select exists (
			select from change
			where table_name = 'activity'
				and record = jsonb_build_object('id', ${noteId}::uuid)
				and action = 'update'
		) as modified
	`.execute(tx);
	if (edited?.modified) throw changed();
	const original = bucket ? await excerptText(deciding, bucket) : null;
	if (original !== null && note.summary?.trim() !== original.trim()) {
		throw changed();
	}
}

async function refileExcerpt(
	deciding: Deciding,
	request: Decision<"correct">,
	dealId: string,
): Promise<JsonObject> {
	const { tx, excerpt, partnerId } = deciding;
	const oldDealId = excerpt.deal_id;
	const noteId = excerpt.note_activity_id;
	if (!oldDealId || !noteId) {
		throw conflict("weekly_call_excerpt_transition");
	}
	if (oldDealId === dealId) {
		throw conflict("weekly_call_excerpt_same_deal");
	}
	await assertNoteUnchanged(deciding, noteId);

	// Lock both affected deals in deterministic UUID order to prevent deadlocks.
	const orderedDeals = [oldDealId, dealId].sort();
	await tx
		.insertInto("weekly_call_deal")
		.values(
			orderedDeals.map((deal_id) => ({ call_id: request.call_id, deal_id })),
		)
		.onConflict((c) => c.doNothing())
		.execute();
	const lockedDeals = await tx
		.selectFrom("weekly_call_deal")
		.select(["deal_id", "evidence_revision"])
		.where("call_id", "=", request.call_id)
		.where("deal_id", "in", orderedDeals)
		.orderBy("deal_id")
		.forUpdate()
		.execute();
	const dealRevisions = new Map(
		lockedDeals.map((row) => [row.deal_id, row.evidence_revision]),
	);

	// Preserve unfiling then refiling in history while satisfying keep_weekly_call_excerpt.
	const unfiledRevision = excerpt.revision + 1;
	await moveExcerpt(tx, excerpt.id, unfiledRevision, {
		status: "unassigned",
		proposed_deal_id: dealId,
	});

	await tx
		.deleteFrom("activity_about")
		.where("activity_id", "=", noteId)
		.where("deal_id", "=", oldDealId)
		.execute();
	await tx
		.insertInto("activity_about")
		.values({
			activity_id: noteId,
			deal_id: dealId,
			changed_at: sql<string>`now()`,
		})
		.onConflict((c) => c.doNothing())
		.execute();

	const refiledRevision = unfiledRevision + 1;
	await moveExcerpt(tx, excerpt.id, refiledRevision, {
		status: "filed",
		deal_id: dealId,
		decided_by_user_id: partnerId,
		note_activity_id: noteId,
		proposed_deal_id: dealId,
	});

	await removeDealNoteSource(
		tx,
		request.call_id,
		oldDealId,
		noteId,
		dealRevisions.get(oldDealId) ?? 1,
	);
	await appendDealNoteSource(
		tx,
		request.call_id,
		dealId,
		noteId,
		dealRevisions.get(dealId) ?? 1,
	);
	await invalidatePreparedCall(tx, request.call_id);

	return {
		call_id: request.call_id,
		excerpt_id: excerpt.id,
		decision: "correct",
		status: "filed",
		deal_id: dealId,
		previous_deal_id: oldDealId,
		note_activity_id: noteId,
		revision: refiledRevision,
	};
}

async function decideWeeklyExcerpt(
	tx: Transaction<DB>,
	request: ExcerptDecisionInput,
	stamp: Stamp,
	options: {
		bucket?: Pick<WeeklyMediaBucket, "get"> | undefined;
		now?: Date;
	} = {},
): Promise<JsonObject> {
	const partnerId = await actingPartner(tx);
	const now = options.now ?? new Date();
	const excerpt = await lockExcerpt(tx, request);
	const input = await tx
		.selectFrom("weekly_call_input")
		.select(["object_key", "expires_at"])
		.where("id", "=", excerpt.input_id)
		.where("call_id", "=", request.call_id)
		.executeTakeFirstOrThrow();
	const deciding = {
		tx,
		excerpt,
		input,
		partnerId,
		stamp,
		bucket: options.bucket,
		now,
	};

	if (request.decision === "exclude") return excludeExcerpt(deciding, request);
	if (weeklyObjectExpired(input.expires_at, now)) {
		throw conflict("weekly_call_input_expired");
	}
	if (request.decision === "split") return splitExcerpt(deciding, request);

	const dealId = request.deal_id.toLowerCase();
	if ((await readRoster(tx, dealId)).length === 0) {
		throw conflict("weekly_call_deal_unavailable");
	}
	if (request.decision === "confirm") {
		return confirmExcerpt(deciding, request, dealId);
	}
	return excerpt.status === "filed"
		? refileExcerpt(deciding, request, dealId)
		: proposeDeal(deciding, request, dealId);
}

function rejectReadOnly(c: Context<WeeklyCallExcerptsEnv>): Response | null {
	if (c.get("partnerSession")?.readOnly === true) {
		return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
	}
	return null;
}

export const weeklyCallExcerpts = new Hono<WeeklyCallExcerptsEnv>()
	.use("/weekly-calls/*", async (c, next) => {
		c.header("Cache-Control", "private, no-store");
		await next();
	})
	.post("/weekly-calls/:id/excerpts/:excerpt/decision", async (c) => {
		const denied = rejectReadOnly(c);
		if (denied) return denied;
		const callId = z.uuid().toLowerCase().safeParse(c.req.param("id"));
		const excerptId = z.uuid().toLowerCase().safeParse(c.req.param("excerpt"));
		if (!callId.success || !excerptId.success) {
			return refuse(c, new Refusal(404, "not_found"));
		}
		const now = c.env.WEEKLY_EXTRACT_NOW
			? c.env.WEEKLY_EXTRACT_NOW()
			: new Date();
		const live = new DocNotices(c.env.LIVE_CHANNEL);
		const response = await answerNextSave(
			c,
			"decide-weekly-call-excerpt",
			(body) => {
				const parsed = weeklyExcerptDecision.safeParse(body);
				return parsed.success
					? {
							...parsed.data,
							call_id: callId.data,
							excerpt_id: excerptId.data,
						}
					: new Refusal(400, "invalid_field_value");
			},
			live.watch((tx, request) =>
				decideWeeklyExcerpt(tx, request, c.get("stamp"), {
					bucket: c.env.DEAL_DOCUMENTS,
					now,
				}),
			),
			200,
		);
		if (response.ok) await live.publish();
		return announceCall(c.env, response, callId.data);
	});
