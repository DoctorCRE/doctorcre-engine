import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { jsonArrayFrom, jsonObjectFrom } from "kysely/helpers/postgres";
import pg from "pg";
import { isInstant } from "./calendar-date.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { storeMedia } from "./post-media.ts";
import { asText, DATABASE_UNAVAILABLE } from "./reader.ts";
import { isUuid } from "./uuid.ts";

export type IntakeEnv = {
	Bindings: {
		NEXT_DATABASE?: { connectionString: string };
		POST_MEDIA: R2Bucket;
	};
};

type NewPost = {
	id: string;
	social_account_id: string;
	format: string;
	scheduled_at: string;
	text: string;
	media: string[];
};

// What each database refusal means to the batch.
const REFUSALS: Record<string, string> = {
	post_pkey: "post_exists",
	post_engine_publishes_from: "before_engine_publishes_from",
	post_platform_format_fkey: "format_not_offered",
	post_text_body_check: "blank_text",
	post_media_fits_format: "media_do_not_fit_format",
	post_media_position_check: "media_do_not_fit_format",
	post_media_type_fits_format: "media_type_does_not_fit_format",
};

function selectPosts(db: Transaction<DB>) {
	return db
		.selectFrom("post")
		.select([
			"id",
			"social_account_id",
			"platform",
			"format",
			"status",
			"reason",
			"platform_post_id",
		])
		.select((eb) => [
			asText(eb.ref("scheduled_at")).$notNull().as("scheduled_at"),
			asText(eb.ref("published_at")).as("published_at"),
			jsonObjectFrom(
				eb
					.selectFrom("post_text")
					.select(["version", "body"])
					.whereRef("post_text.post_id", "=", "post.id")
					.orderBy("version", "desc")
					.limit(1),
			).as("text"),
			jsonArrayFrom(
				eb
					.selectFrom("post_media")
					.select(["position", "document_id", "content_type"])
					.whereRef("post_media.post_id", "=", "post.id")
					.orderBy("position"),
			).as("media"),
		]);
}

// JavaScript rolls 2027-02-30 into March, so a date must read back as written.
function calendarDay(date: string) {
	const day = new Date(`${date}T00:00:00Z`);
	return /^\d{4}-\d{2}-\d{2}$/.test(date) &&
		!Number.isNaN(day.getTime()) &&
		day.toISOString().startsWith(date)
		? day
		: undefined;
}

function parsePost(body: unknown): NewPost | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const { id, social_account_id, format, scheduled_at, text, media, ...rest } =
		body as Record<string, unknown>;
	if (
		Object.keys(rest).length > 0 ||
		!isUuid(id) ||
		!isUuid(social_account_id) ||
		typeof format !== "string" ||
		!isInstant(scheduled_at) ||
		typeof text !== "string" ||
		!Array.isArray(media) ||
		!media.every(isUuid) ||
		// A text post carries no file, and every other post at least one.
		(format === "text") !== (media.length === 0)
	)
		return undefined;
	return { id, social_account_id, format, scheduled_at, text, media };
}

// The batch's weeks start on Monday in Central time.
function isMonday(week: string | undefined): week is string {
	return week !== undefined && calendarDay(week)?.getUTCDay() === 1;
}

// A refusal that undoes the whole save.
class Refused extends Error {}

async function inTransaction<T>(
	c: Context<IntakeEnv>,
	mode: "job" | "save",
	run: (db: Transaction<DB>) => Promise<T>,
): Promise<T | Response> {
	const database = c.env.NEXT_DATABASE;
	if (!database) return c.json(DATABASE_UNAVAILABLE, 503);
	try {
		return await nextTransaction(
			database.connectionString,
			mode,
			async (db) => {
				// Preserve the connection's read-only default when save mode starts read-write.
				await sql`select set_config('engine.job', 'intake', true),
				case when current_setting('default_transaction_read_only') = 'on'
					then set_config('transaction_read_only', 'on', true) end`.execute(db);
				return run(db);
			},
		);
	} catch (error) {
		const refusal =
			error instanceof Refused
				? error.message
				: error instanceof pg.DatabaseError && REFUSALS[error.constraint ?? ""];
		if (!refusal) throw error;
		return c.json({ error: refusal }, refusal === "post_exists" ? 409 : 422);
	}
}

export const intake = new Hono<IntakeEnv>();

intake.post("/media", async (c) => {
	const length = Number(c.req.header("content-length"));
	const body = c.req.raw.body;
	if (!body || !Number.isSafeInteger(length) || length <= 0)
		return c.json({ error: "length_required" }, 411);
	const name = c.req.query("name")?.trim();
	if (!name) return c.json({ error: "name_required" }, 400);
	if (!c.env.NEXT_DATABASE) return c.json(DATABASE_UNAVAILABLE, 503);
	const id = crypto.randomUUID();
	const stored = await storeMedia(
		{
			put: (key, file, options) =>
				c.env.POST_MEDIA.put(
					key,
					file.pipeThrough(new FixedLengthStream(length)),
					options,
				),
			delete: (key) => c.env.POST_MEDIA.delete(key),
		},
		id,
		body,
		length,
	);
	if ("refused" in stored) return c.json({ error: stored.refused }, 422);
	// Stored before its row, so a document never names a missing file.
	try {
		return await inTransaction(c, "save", async (db) => {
			await db
				.insertInto("document")
				.values({
					id,
					name,
					r2_key: stored.key,
					content_type: stored.type,
					changed_at: sql<string>`now()`,
				})
				.execute();
			return c.json({ document_id: id, content_type: stored.type }, 201);
		});
	} catch (error) {
		// Best effort: a file no row names is never read, only kept.
		await c.env.POST_MEDIA.delete(stored.key).catch(() => {});
		throw error;
	}
});

intake.post("/posts", async (c) => {
	const post = parsePost(await c.req.json().catch(() => undefined));
	if (!post) return c.json({ error: "invalid_post" }, 400);
	return inTransaction(c, "save", async (db) => {
		const created = await db
			.insertInto("post")
			.columns([
				"id",
				"social_account_id",
				"platform",
				"format",
				"scheduled_at",
			])
			.expression((eb) =>
				eb
					.selectFrom("social_account")
					.select([
						eb.val(post.id).as("id"),
						"id as social_account_id",
						"platform",
						eb.val(post.format).as("format"),
						eb.val(post.scheduled_at).as("scheduled_at"),
					])
					.where("id", "=", post.social_account_id),
			)
			.executeTakeFirstOrThrow();
		if (created.numInsertedOrUpdatedRows === 0n)
			throw new Refused("unknown_account");
		await db
			.insertInto("post_text")
			.values({
				post_id: post.id,
				version: 1,
				body: post.text,
				changed_at: sql<string>`now()`,
			})
			.execute();
		const requested = sql<{ document_id: string; position: string }>`
			unnest(${post.media}::uuid[]) with ordinality
		`.as<"requested">(sql`requested(document_id, position)`);
		const media = await db
			.insertInto("post_media")
			.columns(["post_id", "format", "position", "document_id", "content_type"])
			.expression((eb) =>
				eb
					.selectFrom(requested)
					.innerJoin("document", "document.id", "requested.document_id")
					.select([
						eb.val(post.id).as("post_id"),
						eb.val(post.format).as("format"),
						"requested.position",
						"document.id as document_id",
						"document.content_type",
					])
					.where("document.content_type", "is not", null),
			)
			.executeTakeFirstOrThrow();
		// Only a file intake stored has a type.
		if (media.numInsertedOrUpdatedRows !== BigInt(post.media.length))
			throw new Refused("unknown_document");
		const saved = await selectPosts(db)
			.where("post.id", "=", post.id)
			.executeTakeFirstOrThrow();
		return c.json(saved, 201);
	});
});

intake.get("/posts", async (c) => {
	const week = c.req.query("week");
	if (!isMonday(week)) return c.json({ error: "invalid_week" }, 400);
	return inTransaction(c, "job", async (db) => {
		const posts = await selectPosts(db)
			.where(
				"post.scheduled_at",
				">=",
				sql<string>`${week}::date::timestamp at time zone 'America/Chicago'`,
			)
			.where(
				"post.scheduled_at",
				"<",
				sql<string>`(${week}::date + 7)::timestamp at time zone 'America/Chicago'`,
			)
			.orderBy("post.scheduled_at")
			.orderBy("post.id")
			.execute();
		return c.json({ posts });
	});
});

intake.get("/posts/:id", async (c) => {
	const id = c.req.param("id");
	if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
	return inTransaction(c, "job", async (db) => {
		const post = await selectPosts(db)
			.where("post.id", "=", id)
			.executeTakeFirst();
		return post ? c.json(post) : c.json({ error: "not_found" }, 404);
	});
});
