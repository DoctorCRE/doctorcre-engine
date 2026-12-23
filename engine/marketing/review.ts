import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import pg from "pg";
import { z } from "zod";
import { humanVoiceFindings } from "../../shared/human-voice.ts";
import { Refusal, refuse } from "../answer.ts";
import { isInstant } from "../calendar-date.ts";
import { failureKind } from "../failure.ts";
import type { DB, Json } from "../next-database.d.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { ACTING_USER, runNextSave } from "../next-save.ts";
import { isUuid } from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { postGuidance } from "./guidance.ts";
import { scanPostIdentifiers } from "./identifier-scan.ts";
import { proposeEditLesson } from "./lessons.ts";

const point = { x: z.number().min(0).max(1), y: z.number().min(0).max(1) };
const markup = {
	id: z.string().min(1).max(64),
	comment: z.string().trim().min(1).max(1000),
};
const visualAnnotation = z.discriminatedUnion("kind", [
	z.strictObject({ ...markup, kind: z.literal("pin"), ...point }),
	z.strictObject({
		...markup,
		kind: z.literal("box"),
		...point,
		width: z.number().positive().max(1),
		height: z.number().positive().max(1),
	}),
	z.strictObject({
		...markup,
		kind: z.literal("path"),
		points: z.array(z.strictObject(point)).min(2).max(200),
	}),
]);

const requestKey = z.string().refine(isUuid);
const textVersion = z.int();
const slide = z.int().min(1).max(20);
const requests = {
	text: z.strictObject({
		idempotency_key: requestKey,
		base_version: textVersion,
		body: z.string(),
		approve: z.boolean().optional(),
	}),
	approval: z.strictObject({
		idempotency_key: requestKey,
		text_version: textVersion,
	}),
	cancellation: z.strictObject({
		idempotency_key: requestKey,
		reason: z
			.string()
			.nullish()
			.transform((reason) => reason ?? ""),
	}),
	pause: z.strictObject({ idempotency_key: requestKey, paused: z.boolean() }),
	schedule: z.strictObject({
		idempotency_key: requestKey,
		scheduled_at: z.string().refine(isInstant),
	}),
	"visual-revision": z.strictObject({
		idempotency_key: requestKey,
		position: slide,
		note: z.string().nullish(),
		annotations: z.array(visualAnnotation).max(30).default([]),
	}),
	dismissal: z.strictObject({ idempotency_key: requestKey, position: slide }),
};

type ReviewRequest = {
	[Action in keyof typeof requests]: { action: Action } & z.infer<
		(typeof requests)[Action]
	>;
}[keyof typeof requests];

// What each database refusal means to the partner.
const REFUSALS: Record<string, [409 | 422, string]> = {
	post_text_before_review_closes: [409, "review_closed"],
	post_review_in_window: [409, "review_closed"],
	post_final: [409, "already_final"],
	post_flagged_never_scheduled: [409, "quality_flagged"],
	post_paused_is_drafted: [409, "post_paused"],
	post_visual_revision_holds_post: [409, "visual_revision_open"],
	post_engine_publishes_from: [422, "before_engine_publishes_from"],
	post_blotato_before_engine_publishes_from: [
		422,
		"after_engine_publishes_from",
	],
};

export const postReview = new Hono<NextSaveEnv>();

async function saveReview(
	c: Context<NextSaveEnv>,
	id: string,
	request: ReviewRequest,
) {
	const database = c.env.DATABASE_WRITER;
	if (!database) return refuse(c, new Refusal(503, "database_unavailable"));
	const { action, ...args } = request;
	try {
		const result = await runNextSave(
			database.connectionString,
			{
				stamp: c.get("stamp"),
				verb: `marketing-post-${action}`,
				args: { id, ...args },
				partnerReceipt: true,
			},
			async (tx) => {
				const { status, body } = await reviewPost(tx, id, request);
				return { status, body: JSON.stringify(body) };
			},
		);
		if (typeof result.body !== "string")
			throw new Error("Invalid post review receipt");
		switch (result.status) {
			case 200:
			case 201:
			case 400:
			case 403:
			case 404:
			case 409:
			case 422:
				return c.body(result.body, result.status, {
					"Content-Type": "application/json",
				});
		}
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		const refusal =
			error instanceof pg.DatabaseError && REFUSALS[error.constraint ?? ""];
		if (refusal) return c.json({ error: refusal[1] }, refusal[0]);
		console.warn("Marketing post review failed", failureKind(error));
	}
	return refuse(c, new Refusal(503, "database_unavailable"));
}

for (const action of [
	"text",
	"approval",
	"cancellation",
	"pause",
	"schedule",
	"visual-revision",
] as const) {
	postReview.post(`/posts/:id/${action}`, async (c) => {
		const id = c.req.param("id");
		if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
		const body: unknown = await c.req.json().catch(() => undefined);
		const request = parseReview(action, body);
		if (!request) return c.json({ error: "invalid_review" }, 400);
		return saveReview(c, id, request);
	});
}

postReview.delete("/posts/:id/visual-revision/:position", async (c) => {
	const id = c.req.param("id");
	if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
	const body: unknown = await c.req.json().catch(() => undefined);
	const request = parseReview("dismissal", {
		...(typeof body === "object" && body),
		position: Number(c.req.param("position")),
	});
	if (!request) return c.json({ error: "invalid_review" }, 400);
	return saveReview(c, id, request);
});

function parseReview(
	action: keyof typeof requests,
	data: unknown,
): ReviewRequest | undefined {
	switch (action) {
		case "text": {
			const parsed = requests.text.safeParse(data);
			if (parsed.success) return { action, ...parsed.data };
			break;
		}
		case "approval": {
			const parsed = requests.approval.safeParse(data);
			if (parsed.success) return { action, ...parsed.data };
			break;
		}
		case "cancellation": {
			const parsed = requests.cancellation.safeParse(data);
			if (parsed.success) return { action, ...parsed.data };
			break;
		}
		case "pause": {
			const parsed = requests.pause.safeParse(data);
			if (parsed.success) return { action, ...parsed.data };
			break;
		}
		case "schedule": {
			const parsed = requests.schedule.safeParse(data);
			if (parsed.success) return { action, ...parsed.data };
			break;
		}
		case "visual-revision": {
			const parsed = requests["visual-revision"].safeParse(data);
			if (parsed.success) return { action, ...parsed.data };
			break;
		}
		case "dismissal": {
			const parsed = requests.dismissal.safeParse(data);
			if (parsed.success) return { action, ...parsed.data };
		}
	}
}

type ReviewedPost = {
	status: string;
	paused_at: string | null;
	approval_reasons: string[];
	design_template_id: string | null;
	revision_open: boolean;
};

// A pause, a redraw request and its withdrawal stay open until the post is publishing.
function heldUntilPublishing(request: ReviewRequest, post: ReviewedPost) {
	switch (request.action) {
		case "pause":
		case "visual-revision":
		case "dismissal":
			return true;
		case "schedule":
			return post.status === "drafted";
		default:
			return false;
	}
}

const qualityFlags = new Set(["quality_warning", "ai_detector_warning"]);

function approvalBlocked(post: ReviewedPost) {
	if (post.revision_open)
		return { status: 409, body: { error: "visual_revision_open" } };
	if (post.paused_at !== null)
		return { status: 409, body: { error: "post_paused" } };
}

async function reviewPost(
	tx: Transaction<DB>,
	id: string,
	request: ReviewRequest,
) {
	const post = await tx
		.selectFrom("post as p")
		.innerJoin("social_account as a", "a.id", "p.social_account_id")
		.innerJoin("party as owner", "owner.id", "a.owner_party_id")
		.select([
			"p.status",
			"p.paused_at",
			"p.approval_mode",
			"p.approval_reasons",
			"p.design_template_id",
		])
		.select([
			sql<boolean>`knowledge_partner() is not null and
				(owner.id = knowledge_partner() or owner.kind = 'company')`.as(
				"can_review",
			),
			sql<boolean>`now() >= p.scheduled_at - interval '1 hour'`.as("closed"),
			sql<boolean>`exists (select from post_visual_revision r
				where r.post_id = p.id and r.status = 'open')`.as("revision_open"),
		])
		.where("p.id", "=", id)
		.forUpdate("p")
		.executeTakeFirst();
	if (!post) return { status: 404, body: { error: "not_found" } };
	if (!post.can_review)
		return { status: 403, body: { error: "not_your_account" } };
	if (["published", "failed", "cancelled"].includes(post.status))
		return { status: 409, body: { error: "already_final" } };
	if (
		post.status === "publishing" ||
		(post.closed && !heldUntilPublishing(request, post))
	)
		return { status: 409, body: { error: "review_closed" } };

	switch (request.action) {
		case "cancellation":
			return cancelPost(tx, id, request.reason);
		case "pause":
			return pausePost(tx, id, request.paused);
		case "schedule":
			return schedulePost(tx, id, request.scheduled_at);
		case "visual-revision":
			return requestVisualRevision(tx, id, request);
		case "dismissal":
			return dismissVisualRevision(tx, id, request.position);
	}

	const approve = request.action === "approval" || request.approve === true;
	const blocked = approve && approvalBlocked(post);
	if (blocked) return blocked;

	const latest = await tx
		.selectFrom("post_text")
		.select(["version", "body"])
		.where("post_id", "=", id)
		.orderBy("version", "desc")
		.executeTakeFirst();
	const base =
		request.action === "text" ? request.base_version : request.text_version;
	if (!latest || latest.version !== base)
		return { status: 409, body: { error: "version_conflict" } };

	if (approve && !(await postGuidance(tx, id)))
		return { status: 409, body: { error: "guidance_changed" } };
	if (
		approve &&
		post.approval_reasons.some((reason) => qualityFlags.has(reason))
	)
		return { status: 409, body: { error: "quality_flagged" } };
	if (request.action === "text") {
		if (!request.body.trim())
			return { status: 422, body: { error: "blank_text" } };
		const matches = await scanPostIdentifiers(tx, [request.body]);
		if (matches.length)
			return { status: 422, body: { error: "identifier_found", matches } };
	}
	if (approve || post.status === "scheduled") {
		const caption = request.action === "text" ? request.body : latest.body;
		const findings = humanVoiceFindings(caption, "Caption");
		if (findings.length)
			return { status: 422, body: { error: "writing_flagged", findings } };
	}
	if (request.action === "approval") {
		await approvePost(tx, id, post, base);
		return {
			status: 200,
			body: { id, status: "scheduled", text_version: base },
		};
	}

	const version = base + 1;
	await tx
		.insertInto("post_text")
		.values({
			post_id: id,
			version,
			body: request.body,
			changed_at: sql<string>`now()`,
		})
		.execute();
	await tx
		.insertInto("post_review")
		.values({
			post_id: id,
			outcome: "edited",
			text_version: version,
			changed_at: sql<string>`now()`,
		})
		.execute();
	let status =
		post.approval_mode === "explicit_required" ? "drafted" : post.status;
	if (status !== post.status)
		await tx.updateTable("post").set({ status }).where("id", "=", id).execute();
	await proposeEditLesson(tx, {
		postId: id,
		version,
		before: latest.body,
		after: request.body,
	});
	if (approve) {
		await approvePost(tx, id, { ...post, status }, version);
		status = "scheduled";
	}
	return {
		status: 201,
		body: {
			id,
			status,
			text_version: version,
			body: request.body,
			...(approve && { approved: true }),
		},
	};
}

async function approvePost(
	tx: Transaction<DB>,
	id: string,
	post: Pick<
		ReviewedPost,
		"status" | "approval_reasons" | "design_template_id"
	>,
	version: number,
) {
	await tx
		.insertInto("post_review")
		.values({
			post_id: id,
			outcome: "approved",
			text_version: version,
			changed_at: sql<string>`now()`,
		})
		.onConflict((conflict) =>
			conflict.columns(["post_id", "outcome", "text_version"]).doNothing(),
		)
		.execute();
	if (post.status === "drafted")
		await tx
			.updateTable("post")
			.set({ status: "scheduled" })
			.where("id", "=", id)
			.execute();
	if (post.design_template_id && post.approval_reasons.includes("new_template"))
		await tx
			.updateTable("design_template")
			.set({ is_approved: true })
			.where("id", "=", post.design_template_id)
			.execute();
}

async function cancelPost(tx: Transaction<DB>, id: string, reason: string) {
	if (!reason.trim())
		return { status: 400, body: { error: "reason_required" } };
	await tx
		.updateTable("post")
		.set({ status: "cancelled", reason, paused_at: null })
		.where("id", "=", id)
		.execute();
	await tx
		.insertInto("post_review")
		.values({
			post_id: id,
			outcome: "cancelled",
			changed_at: sql<string>`now()`,
		})
		.execute();
	return { status: 200, body: { id, status: "cancelled", reason } };
}

async function pausePost(tx: Transaction<DB>, id: string, paused: boolean) {
	const saved = await tx
		.updateTable("post")
		.set(
			paused
				? {
						paused_at: sql<string>`coalesce(paused_at, now())`,
						status: "drafted",
					}
				: { paused_at: null },
		)
		.where("id", "=", id)
		.returning("status")
		.returning(sql<string | null>`to_jsonb(paused_at)#>>'{}'`.as("paused_at"))
		.executeTakeFirstOrThrow();
	return { status: 200, body: { id, ...saved } };
}

async function schedulePost(
	tx: Transaction<DB>,
	id: string,
	scheduledAt: string,
) {
	if (Date.parse(scheduledAt) <= Date.now())
		return { status: 422, body: { error: "past_schedule" } };
	const saved = await tx
		.updateTable("post")
		.set({ scheduled_at: scheduledAt })
		.where("id", "=", id)
		.returning("status")
		.returning(sql<string>`to_jsonb(scheduled_at)#>>'{}'`.as("scheduled_at"))
		.executeTakeFirstOrThrow();
	return { status: 200, body: { id, ...saved } };
}

const revisionColumns = [
	"id",
	"position",
	"document_id",
	"status",
	"note",
	"annotations",
	"replaced_document_id",
] as const;

async function requestVisualRevision(
	tx: Transaction<DB>,
	id: string,
	request: Extract<ReviewRequest, { action: "visual-revision" }>,
) {
	const note = request.note?.trim() || null;
	if (note === null && request.annotations.length === 0)
		return { status: 422, body: { error: "empty_revision" } };
	const media = await tx
		.selectFrom("post_media")
		.select("document_id")
		.where("post_id", "=", id)
		.where("position", "=", request.position)
		.executeTakeFirst();
	if (!media) return { status: 422, body: { error: "media_not_found" } };
	const matches = await scanPostIdentifiers(tx, [
		note ?? "",
		...request.annotations.map(({ comment }) => comment),
	]);
	if (matches.length)
		return { status: 422, body: { error: "identifier_found", matches } };

	const asked = {
		document_id: media.document_id,
		note,
		annotations: sql<Json>`${JSON.stringify(request.annotations)}::jsonb`,
		requested_by_user_id: ACTING_USER,
		requested_at: sql<string>`now()`,
	};
	const revision = await tx
		.insertInto("post_visual_revision")
		.values({
			...asked,
			post_id: id,
			position: request.position,
			changed_at: sql<string>`now()`,
		})
		.onConflict((conflict) =>
			conflict
				.columns(["post_id", "position"])
				.where("status", "=", "open")
				.doUpdateSet(asked),
		)
		.returning(revisionColumns)
		.returning((eb) => [
			sql<string>`to_jsonb(${eb.ref("requested_at")})#>>'{}'`.as(
				"requested_at",
			),
			sql<string | null>`to_jsonb(${eb.ref("resolved_at")})#>>'{}'`.as(
				"resolved_at",
			),
		])
		.executeTakeFirstOrThrow();
	await tx
		.updateTable("post")
		.set({ status: "drafted" })
		.where("id", "=", id)
		.where("status", "=", "scheduled")
		.execute();
	return {
		status: 200,
		body: { id, post_id: id, status: "drafted", revision },
	};
}

async function dismissVisualRevision(
	tx: Transaction<DB>,
	id: string,
	position: number,
) {
	const removed = await tx
		.deleteFrom("post_visual_revision")
		.where("post_id", "=", id)
		.where("position", "=", position)
		.where("status", "=", "open")
		.executeTakeFirst();
	if (!removed.numDeletedRows)
		return { status: 404, body: { error: "not_found" } };
	return { status: 200, body: { id, position, dismissed: true } };
}
