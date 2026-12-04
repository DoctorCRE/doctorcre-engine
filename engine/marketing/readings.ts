import { Hono } from "hono";
import { sql } from "kysely";
import { z } from "zod";
import { refuse } from "../answer.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { runNextSave } from "../next-save.ts";
import { asText, DATABASE_UNAVAILABLE } from "../reader.ts";
import { SaveRefusal } from "../save.ts";
import { isUuid } from "../uuid.ts";

const reading = z.union([
	z.int().nonnegative(),
	z.strictObject({ not_measured_reason: z.string().regex(/\S/) }),
]);
const submission = z.strictObject({
	idempotency_key: z.string().refine(isUuid),
	readings: z.record(z.string(), reading),
});
const handEntry = "entered_by_hand";
type Day7Error =
	| "not_linkedin"
	| "not_published"
	| "before_day_7"
	| "metrics_incomplete"
	| "already_entered";

class Day7Refusal extends Error {
	readonly code: Day7Error;

	constructor(code: Day7Error) {
		super(code);
		this.code = code;
	}
}

export const marketingReadings = new Hono<NextSaveEnv>().post(
	"/marketing/posts/:id/day-7-readings",
	async (c) => {
		const stamp = c.get("stamp");
		if (!stamp?.user) return c.json({ error: "AUTHORIZATION_REFUSED" }, 403);
		const id = c.req.param("id").toLowerCase();
		if (!isUuid(id)) return c.json({ error: "not_linkedin" }, 422);
		const body: unknown = await c.req.json().catch(() => undefined);
		if (
			!body ||
			typeof body !== "object" ||
			!("idempotency_key" in body) ||
			!isUuid(body.idempotency_key)
		)
			return c.json({ error: "invalid_field_value" }, 400);
		const parsed = submission.safeParse(body);
		if (!parsed.success) return c.json({ error: "metrics_incomplete" }, 422);

		const writer = c.env.DATABASE_WRITER;
		if (!writer) return c.json(DATABASE_UNAVAILABLE, 503);
		const { readings } = parsed.data;
		try {
			const { replayed: _replayed, ...saved } = await runNextSave(
				writer.connectionString,
				{
					stamp,
					verb: "enter-marketing-day-7-readings",
					args: { id, ...parsed.data },
					partnerReceipt: true,
				},
				async (db) => {
					const day7 = sql<string>`published_at + interval '168 hours'`;
					const post = await db
						.selectFrom("post")
						.select(["platform", "status"])
						.select([
							asText(day7).as("taken_at"),
							sql<boolean>`${day7} <= now()`.as("mature"),
						])
						.where("id", "=", id)
						.forNoKeyUpdate()
						.executeTakeFirst();
					if (post?.platform !== "linkedin")
						throw new Day7Refusal("not_linkedin");
					if (post.status !== "published" || post.taken_at === null)
						throw new Day7Refusal("not_published");
					if (!post.mature) throw new Day7Refusal("before_day_7");

					const entered = await db
						.selectFrom("measurement")
						.select("post_id")
						.where("post_id", "=", id)
						.where("source", "=", handEntry)
						.limit(1)
						.executeTakeFirst();
					if (entered) throw new Day7Refusal("already_entered");

					const metrics = await db
						.selectFrom("platform_metric")
						.select("metric")
						.where("platform", "=", "linkedin")
						.orderBy("metric")
						.execute();
					if (Object.keys(readings).length !== metrics.length)
						throw new Day7Refusal("metrics_incomplete");
					const takenAt = post.taken_at;
					const rows = metrics.map(({ metric }) => {
						const value = readings[metric];
						if (value === undefined)
							throw new Day7Refusal("metrics_incomplete");
						return {
							post_id: id,
							platform: "linkedin",
							metric,
							taken_at: takenAt,
							source: handEntry,
							changed_at: sql<string>`now()`,
							value: typeof value === "number" ? value : null,
							not_measured_reason:
								typeof value === "number" ? null : value.not_measured_reason,
						};
					});
					await db.insertInto("measurement").values(rows).execute();
					return {
						post_id: id,
						source: handEntry,
						taken_at: takenAt,
						readings,
					};
				},
			);
			return c.json(saved, 201);
		} catch (error) {
			if (error instanceof Day7Refusal)
				return c.json(
					{ error: error.code },
					error.code === "already_entered" ? 409 : 422,
				);
			if (error instanceof SaveRefusal) return refuse(c, error.refusal);
			throw error;
		}
	},
);
