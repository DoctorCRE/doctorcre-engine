import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import pg from "pg";
import { z } from "zod";
import { Refusal, refuse } from "../answer.ts";
import { failureKind } from "../failure.ts";
import type { DB } from "../next-database.d.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { runNextSave } from "../next-save.ts";
import { isUuid } from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { scanPostIdentifiers } from "./identifier-scan.ts";
import { proposeEditLesson } from "./lessons.ts";

const requestKey = z.string().refine(isUuid);
const textVersion = z.int();
const requests = {
	text: z.strictObject({
		idempotency_key: requestKey,
		base_version: textVersion,
		body: z.string(),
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
};

type ReviewRequest = {
	[Action in keyof typeof requests]: { action: Action } & z.infer<
		(typeof requests)[Action]
	>;
}[keyof typeof requests];

export const postReview = new Hono<NextSaveEnv>();

for (const action of ["text", "approval", "cancellation"] as const) {
	postReview.post(`/posts/:id/${action}`, async (c) => {
		const id = c.req.param("id");
		if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
		const body: unknown = await c.req.json().catch(() => undefined);
		const request = parseReview(action, body);
		if (!request) return c.json({ error: "invalid_review" }, 400);
		const database = c.env.DATABASE_WRITER;
		if (!database) return refuse(c, new Refusal(503, "database_unavailable"));

		try {
			const result = await runNextSave(
				database.connectionString,
				{
					stamp: c.get("stamp"),
					verb: `marketing-post-${action}`,
					args: { id, ...request },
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
			if (error instanceof pg.DatabaseError) {
				switch (error.constraint) {
					case "post_text_before_review_closes":
					case "post_review_in_window":
						return c.json({ error: "review_closed" }, 409);
					case "post_final":
						return c.json({ error: "already_final" }, 409);
				}
			}
			console.warn("Marketing post review failed", failureKind(error));
		}
		return refuse(c, new Refusal(503, "database_unavailable"));
	});
}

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
		}
	}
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
		])
		.where("p.id", "=", id)
		.forUpdate("p")
		.executeTakeFirst();
	if (!post) return { status: 404, body: { error: "not_found" } };
	if (!post.can_review)
		return { status: 403, body: { error: "not_your_account" } };
	if (["published", "failed", "cancelled"].includes(post.status))
		return { status: 409, body: { error: "already_final" } };
	if (post.closed || post.status === "publishing")
		return { status: 409, body: { error: "review_closed" } };

	if (request.action === "cancellation") {
		if (!request.reason.trim())
			return { status: 400, body: { error: "reason_required" } };
		await tx
			.updateTable("post")
			.set({ status: "cancelled", reason: request.reason })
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
		return {
			status: 200,
			body: { id, status: "cancelled", reason: request.reason },
		};
	}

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

	if (request.action === "approval") {
		await tx
			.insertInto("post_review")
			.values({
				post_id: id,
				outcome: "approved",
				text_version: base,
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
		if (
			post.design_template_id &&
			post.approval_reasons.includes("new_template")
		)
			await tx
				.updateTable("design_template")
				.set({ is_approved: true })
				.where("id", "=", post.design_template_id)
				.execute();

		return {
			status: 200,
			body: { id, status: "scheduled", text_version: base },
		};
	}

	if (!request.body.trim())
		return { status: 422, body: { error: "blank_text" } };
	const matches = await scanPostIdentifiers(tx, [request.body]);
	if (matches.length)
		return { status: 422, body: { error: "identifier_found", matches } };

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
	const status =
		post.approval_mode === "explicit_required" ? "drafted" : post.status;
	if (status !== post.status)
		await tx.updateTable("post").set({ status }).where("id", "=", id).execute();
	await proposeEditLesson(tx, {
		postId: id,
		version,
		before: latest.body,
		after: request.body,
	});
	return {
		status: 201,
		body: { id, status, text_version: version, body: request.body },
	};
}
