import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import pg from "pg";
import type { HomeMarkReceipt } from "../shared/home.ts";
import { recordActivity } from "./activity/next-record.ts";
import { checkFields, Refusal, refuse } from "./answer.ts";
import { isCalendarDate } from "./calendar-date.ts";
import type { JsonObject } from "./database.d.ts";
import { recordSignal } from "./doc-preference-learning.ts";
import { homeCardDrop } from "./home-card-drop.ts";
import { homeFilingOptions } from "./home-filing-options.ts";
import { lockHomeReview } from "./home-inbox-review.ts";
import {
	type AskResolution,
	askRecord,
	isAskTarget,
	lockPartnerAsk,
	readPartnerAsks,
	writeAskReadTime,
} from "./home-inbox-reviews-updates.ts";
import {
	isKnowledgeReviewKind,
	type KnowledgeReviewKind,
	knowledgeReviewSource,
} from "./home-knowledge.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { ACTING_USER } from "./next-save.ts";
import { createStep } from "./next-steps.ts";
import {
	fit,
	fitting,
	isInstant,
	isStoredText,
	isText,
	isUuid,
	optional,
} from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";

type ItemKind =
	| "next_step"
	| "call_follow_up"
	| "home_update"
	| "proposal"
	| "reply_draft"
	| KnowledgeReviewKind;
export const itemKinds = new Map<string, ItemKind>([
	["next_action", "next_step"],
	["capture_post_call_action", "call_follow_up"],
	["notification", "home_update"],
	["suggestion", "proposal"],
	["reply_draft", "reply_draft"],
	["knowledge_revision", "knowledge_revision"],
	["town_confirmation", "town_confirmation"],
]);

const isVersion = (value: unknown): value is string =>
	typeof value === "string" && /^\d+:\d+:(inbox|snoozed|done)$/.test(value);
const actions = [
	"snooze",
	"unsnooze",
	"drop",
	"done",
	"undo_done",
	"set-waiting",
	"clear-waiting",
] as const;
const isAction = (value: unknown): value is (typeof actions)[number] =>
	actions.some((action) => value === action);
const droppableKinds = new Set<ItemKind>([
	"call_follow_up",
	"home_update",
	"reply_draft",
	"knowledge_revision",
	"town_confirmation",
]);
const isParty = (value: unknown): value is "party" => value === "party";
const shape = {
	idempotency_key: isUuid,
	item_id: isText,
	base_version: isVersion,
	action: isAction,
	until: optional(isInstant),
	target: optional(fitting({ kind: isParty, id: isUuid })),
	reason: optional(isText),
};

function parse(body: JsonObject) {
	const request = fit(body, shape, [
		"idempotency_key",
		"item_id",
		"base_version",
		"action",
	]);
	if (request instanceof Refusal) return request;
	const { item_id, action, until, target, reason, ...rest } = request;
	const [prefix, id, extra] = item_id.split(":");
	const item_kind = itemKinds.get(prefix ?? "");
	if (!item_kind || !isUuid(id) || extra !== undefined)
		return new Refusal(400, "invalid_field_value", { fields: ["item_id"] });

	const needsReason = action === "set-waiting" || action === "drop";
	const invalidAction =
		(action === "drop" && !droppableKinds.has(item_kind)) ||
		(isKnowledgeReviewKind(item_kind) &&
			(action === "set-waiting" || action === "clear-waiting")) ||
		((action === "done" || action === "undo_done") &&
			item_kind !== "home_update");
	const fields = [
		...(invalidAction ? ["action"] : []),
		...((action === "snooze") === (until !== undefined) ? [] : ["until"]),
		...((action === "set-waiting") === (target !== undefined)
			? []
			: ["target"]),
		...(needsReason === (reason !== undefined) ? [] : ["reason"]),
	];
	if (fields.length) return new Refusal(400, "invalid_field_value", { fields });
	const item = { ...rest, item_id, id: id.toLowerCase(), item_kind };
	if (action === "drop" && reason !== undefined)
		return {
			...item,
			change: { kind: "drop", reason: reason.trim() } as const,
		};
	if (action === "done" || action === "undo_done")
		return {
			...item,
			change: { kind: "completion", done: action === "done" } as const,
		};
	const mark =
		until !== undefined
			? { disposition: "snoozed", snoozed_until: until }
			: target && reason
				? { waiting_on_party_id: target.id, waiting_reason: reason }
				: action === "clear-waiting"
					? { waiting_on_party_id: null, waiting_reason: null }
					: { disposition: null, snoozed_until: null };
	return { ...item, change: { kind: "mark", mark } as const };
}

type MarkRequest = Exclude<ReturnType<typeof parse>, Refusal>;
type Mark = Pick<
	DB["home_mark"],
	"disposition" | "snoozed_until" | "waiting_on_party_id" | "waiting_reason"
>;
type MarkState = Mark & {
	created_at: string | null;
	snoozed: boolean;
	valid_snooze: boolean;
	mark_version: string | null;
};

async function lockItem(tx: Transaction<DB>, id: string, kind: ItemKind) {
	type LockedItem = {
		user_id: string;
		done: boolean;
		update_kind: string | null;
	};
	if (isKnowledgeReviewKind(kind)) {
		// The review is derived, so there is no Home source row to lock.
		await sql`select pg_advisory_xact_lock(hashtextextended(${id}, 0))`.execute(
			tx,
		);
		const {
			rows: [actor],
		} = await sql<{
			user_id: string | null;
		}>`select knowledge_partner() as user_id`.execute(tx);
		if (!actor?.user_id) return;
		const source = await knowledgeReviewSource(tx, { kind, id });
		return (
			source && {
				...source,
				user_id: actor.user_id,
				done: false,
				update_kind: null,
				mark_item_id: id,
			}
		);
	}
	if (kind === "proposal" || kind === "reply_draft") {
		const {
			rows: [actor],
		} = await sql<{ user_id: string | null }>`
			select ${ACTING_USER} as user_id
		`.execute(tx);
		if (!actor?.user_id) return;
		const review = await lockHomeReview(tx, kind, id, actor.user_id);
		return (
			review && {
				user_id: actor.user_id,
				done: false,
				update_kind: null,
				...review,
			}
		);
	}
	const update = kind === "home_update";
	const source = update
		? sql<LockedItem>`select user_id, read_at is not null as done, kind as update_kind
			from home_update where id = ${id} and user_id = ${ACTING_USER} for no key update`
		: sql<LockedItem>`select owner_party_id as user_id, status = 'done' as done, null::text as update_kind
			from next_step
			where ${sql.ref(kind === "next_step" ? "home_step_id" : "home_call_follow_up_id")} = ${id}
				and owner_party_id = ${ACTING_USER} for no key update`;
	const {
		rows: [item],
	} = await source.execute(tx);
	if (!item) return;
	const {
		rows: [version],
	} = await sql<{ source_version: string }>`
		select coalesce(max(id), 0) as source_version from change
		where table_name = ${update ? "home_update" : "next_step"} and record = ${{ id }}
	`.execute(tx);
	if (!version) throw new Error("Home source history was unavailable");
	return { ...item, ...version, mark_item_id: id };
}

async function readMarkState(
	tx: Transaction<DB>,
	record: { user_id: string; item_kind: ItemKind; item_id: string },
	snoozedUntil: string | null,
) {
	const { item_kind, item_id: id } = record;
	const {
		rows: [state],
	} = await sql<MarkState>`
		select m.created_at, m.disposition, m.waiting_on_party_id, m.waiting_reason,
			to_jsonb(m.snoozed_until)#>>'{}' as snoozed_until,
			coalesce(m.snoozed_until > now(), false) as snoozed,
			coalesce(${snoozedUntil}::timestamptz > now(), true) as valid_snooze,
			h.version as mark_version
		from (
			select max(id) as version
			from change where table_name = 'home_mark' and record = ${record}
		) h
		left join home_mark m on m.user_id = ${record.user_id}
			and m.item_kind = ${item_kind} and m.item_id = ${id}
	`.execute(tx);
	if (!state) throw new Error("Home mark state was unavailable");
	return state;
}

export async function saveMark(tx: Transaction<DB>, request: MarkRequest) {
	const { item_kind, item_id, change } = request;
	const item = await lockItem(tx, request.id, item_kind);
	if (!item?.user_id)
		throw new SaveRefusal(new Refusal(404, "home_item_not_found"));
	if (change.kind === "completion" && item.update_kind !== "tour_feedback")
		throw new SaveRefusal(new Refusal(422, "invalid_field_value"));
	const { mark_item_id: id, source_version } = item;
	const record = { user_id: item.user_id, item_kind, item_id: id };
	const snoozedUntil =
		change.kind === "mark" ? (change.mark.snoozed_until ?? null) : null;
	const state = await readMarkState(tx, record, snoozedUntil);
	if (state.disposition === "dropped")
		throw new SaveRefusal(new Refusal(404, "home_item_not_found"));
	const history = tx
		.selectFrom("change")
		.where("table_name", "=", "home_mark")
		.where("record", "=", record);
	const { created_at, snoozed, valid_snooze, mark_version, ...before } = state;
	const visible = (activeSnooze: boolean, done = item.done) =>
		item_kind === "home_update" && done
			? "done"
			: !done && activeSnooze
				? "snoozed"
				: "inbox";
	const version = (
		srcVersion: string,
		markVersion: string | null,
		disposition: string,
	) => `${srcVersion}:${markVersion ?? 0}:${disposition}`;
	const currentVersion = version(
		source_version,
		mark_version,
		visible(snoozed),
	);
	if (request.base_version !== currentVersion)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { current_version: currentVersion }),
		);

	if (change.kind === "drop") {
		await sql`
			insert into home_mark as m
				(user_id, ${sql.ref(`${item_kind}_id`)}, created_at, disposition,
				 snoozed_until, drop_reason, waiting_on_party_id, waiting_reason)
			values (${record.user_id}, ${id}, coalesce(${created_at}::timestamptz, now()), 'dropped',
				null, ${change.reason}, null, null)
			on conflict (user_id, item_kind, item_id) do update set
				(disposition, snoozed_until, drop_reason, waiting_on_party_id, waiting_reason) =
				('dropped', null, excluded.drop_reason, null, null)
		`
			.execute(tx)
			.catch((error: unknown) => {
				if (
					error instanceof pg.DatabaseError &&
					error.constraint === "home_mark_drops_failed_reply"
				)
					throw new SaveRefusal(
						new Refusal(422, "invalid_field_value", { fields: ["action"] }),
					);
				throw error;
			});
		const saved = await history
			.select("id")
			.orderBy("id", "desc")
			.limit(1)
			.executeTakeFirstOrThrow();
		await recordSignal(tx, "drop_mark", `drop_mark/${saved.id}`);
		return { ok: true, item_id } satisfies HomeMarkReceipt;
	}

	if (change.kind === "completion") {
		await (change.done
			? sql`update home_update set read_at = now()
				where id = ${id} and user_id = ${record.user_id} and read_at is null`
			: sql`update home_update set read_at = null
				where id = ${id} and user_id = ${record.user_id} and read_at is not null`
		).execute(tx);
		const {
			rows: [updated],
		} = await sql<{ source_version: string }>`
			select coalesce(max(id), 0) as source_version from change
			where table_name = 'home_update' and record = ${{ id }}
		`.execute(tx);
		if (!updated) throw new Error("Home source history was unavailable");
		return {
			ok: true,
			item_id,
			base_version: version(
				updated.source_version,
				mark_version,
				visible(snoozed, change.done),
			),
			previous: before,
		};
	}

	if (!valid_snooze)
		throw new SaveRefusal(new Refusal(422, "invalid_snooze_time"));
	const mark: Mark = { ...before, ...change.mark };
	const empty = mark.disposition === null && mark.waiting_on_party_id === null;
	if (created_at && empty)
		await tx
			.deleteFrom("home_mark")
			.where((eb) => eb.and(record))
			.execute();
	if (!empty)
		await sql`
			insert into home_mark as m
				(user_id, ${sql.ref(`${item_kind}_id`)}, created_at, disposition,
				 snoozed_until, waiting_on_party_id, waiting_reason)
			values (${record.user_id}, ${id}, coalesce(${created_at}::timestamptz, now()), ${mark.disposition},
				${mark.snoozed_until}, ${mark.waiting_on_party_id}, ${mark.waiting_reason})
			on conflict (user_id, item_kind, item_id) do update set
				(disposition, snoozed_until, waiting_on_party_id, waiting_reason) =
				(excluded.disposition, excluded.snoozed_until, excluded.waiting_on_party_id, excluded.waiting_reason)
			where (m.disposition, m.snoozed_until, m.waiting_on_party_id, m.waiting_reason)
				is distinct from (excluded.disposition, excluded.snoozed_until, excluded.waiting_on_party_id, excluded.waiting_reason)
		`.execute(tx);
	const saved = await history
		.select((eb) => eb.fn.max("id").as("id"))
		.executeTakeFirstOrThrow();
	return {
		ok: true,
		item_id,
		base_version: version(
			source_version,
			saved.id,
			visible(
				change.mark.snoozed_until != null ||
					(mark.disposition === "snoozed" && snoozed),
			),
		),
		previous: before,
	};
}

const askReadShape = { idempotency_key: isUuid };
const askReplyShape = {
	...askReadShape,
	target: isAskTarget,
	summary: isStoredText,
};
const askStepShape = {
	...askReadShape,
	target: isAskTarget,
	what: isStoredText,
	due_on: isCalendarDate,
};

function parseAskAction(
	body: JsonObject,
	action: "read" | "reply" | "make-step",
	notice_id: string,
) {
	if (action === "read") {
		const request = fit(body, askReadShape, ["idempotency_key"]);
		return request instanceof Refusal
			? request
			: { ...request, action, notice_id };
	}
	if (action === "reply") {
		const request = fit(body, askReplyShape, [
			"idempotency_key",
			"target",
			"summary",
		]);
		return request instanceof Refusal
			? request
			: { ...request, action, notice_id };
	}
	const request = fit(body, askStepShape, [
		"idempotency_key",
		"target",
		"what",
		"due_on",
	]);
	return request instanceof Refusal
		? request
		: { ...request, action, notice_id };
}

type AskRequest = Exclude<ReturnType<typeof parseAskAction>, Refusal>;

async function saveAskAction(tx: Transaction<DB>, request: AskRequest) {
	const id = request.notice_id.toLowerCase();
	const ask = await lockPartnerAsk(tx, id);
	if (request.action === "read") return writeAskReadTime(tx, id);
	if (
		!ask.note_id ||
		ask.target_kind !== request.target.kind ||
		ask.target_id !== request.target.id.toLowerCase()
	)
		throw new SaveRefusal(new Refusal(404, "not_found"));
	if (ask.resolved_at) {
		const { user_id } = await tx
			.selectNoFrom(ACTING_USER.as("user_id"))
			.executeTakeFirstOrThrow();
		const [card] = await readPartnerAsks(tx, user_id, { id });
		if (!card) throw new Error("Locked partner ask could not be read");
		const { first_read_at, resolution, destination } = card.partner_ask;
		throw new SaveRefusal(
			new Refusal(409, "already_decided", {
				hint: "This ask has already been resolved.",
				notice_id: id,
				first_read_at,
				resolution,
				destination,
			}),
		);
	}
	const target = { kind: ask.target_kind, id: ask.target_id };
	const record = askRecord(target);
	let resolution: AskResolution;
	if (request.action === "reply") {
		const { activity_id } = await recordActivity(tx, {
			kind: "note",
			summary: request.summary,
			idempotency_key: request.idempotency_key,
			about: [record],
			from_party_id: null,
			reached: null,
			email: null,
		});
		resolution = { kind: "reply", activity_id };
	} else {
		const { next_step_id, change_id } = await createStep(tx, {
			...record,
			what: request.what,
			due_on: request.due_on,
		});
		if (change_id === null)
			throw new Error("Step resolution has no recorded change");
		resolution = { kind: "step", next_step_id, change_id };
	}
	return writeAskReadTime(tx, id, { resolution, target });
}

export const homeMarks = new Hono<NextSaveEnv>()
	.post("/home/cards/drop", homeCardDrop)
	.get("/home/filing-options", homeFilingOptions)
	.post("/home/marks", async (c) => {
		const params = new URL(c.req.url).searchParams;
		if (params.has("cover"))
			return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		const invalid = checkFields(params, []);
		if (invalid) return refuse(c, invalid);
		return answerNextSave(c, "save-home-mark", parse, saveMark);
	})
	.post("/home/partner-asks/:notice_id/:action", async (c) => {
		const params = new URL(c.req.url).searchParams;
		if (params.has("cover"))
			return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		const invalid = checkFields(params, []);
		if (invalid) return refuse(c, invalid);
		const { notice_id, action } = c.req.param();
		if (
			!isUuid(notice_id) ||
			(action !== "read" && action !== "reply" && action !== "make-step")
		)
			return refuse(c, new Refusal(404, "not_found"));
		return answerNextSave(
			c,
			`partner-ask-${action}`,
			(body) => parseAskAction(body, action, notice_id),
			saveAskAction,
			200,
			undefined,
			{ partnerReceipt: true },
		);
	});
