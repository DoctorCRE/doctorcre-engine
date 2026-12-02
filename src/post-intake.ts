import { type Context, Hono } from "hono";
import { type Selectable, sql, type Transaction } from "kysely";
import pg from "pg";
import { isInstant } from "./calendar-date.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { storeMedia } from "./post-media.ts";
import { DATABASE_UNAVAILABLE } from "./reader.ts";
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

type PostResult = {
	post: Pick<
		Selectable<DB["post"]>,
		| "id"
		| "social_account_id"
		| "platform"
		| "format"
		| "scheduled_at"
		| "status"
		| "reason"
		| "platform_post_id"
		| "published_at"
	> & {
		text: Pick<Selectable<DB["post_text"]>, "version" | "body"> | null;
		media: Pick<
			Selectable<DB["post_media"]>,
			"position" | "document_id" | "content_type"
		>[];
	};
};

const POST = sql`select jsonb_build_object(
	'id', p.id, 'social_account_id', p.social_account_id, 'platform', p.platform, 'format', p.format,
	'scheduled_at', p.scheduled_at, 'status', p.status, 'reason', p.reason,
	'platform_post_id', p.platform_post_id, 'published_at', p.published_at,
	'text', (select jsonb_build_object('version', t.version, 'body', t.body)
		from post_text t where t.post_id = p.id order by t.version desc limit 1),
	'media', coalesce((select jsonb_agg(jsonb_build_object('position', m.position,
		'document_id', m.document_id, 'content_type', m.content_type) order by m.position)
		from post_media m where m.post_id = p.id), '[]')
) as post from post p`;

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
			await sql`insert into document (id, name, r2_key, content_type)
				values (${id}, ${name}, ${stored.key}, ${stored.type})`.execute(db);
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
		const created =
			await sql`insert into post (id, social_account_id, platform, format, scheduled_at)
			select ${post.id}, id, platform, ${post.format}, ${post.scheduled_at}
			from social_account where id = ${post.social_account_id}`.execute(db);
		if (created.numAffectedRows === 0n) throw new Refused("unknown_account");
		await sql`insert into post_text (post_id, version, body)
			values (${post.id}, 1, ${post.text})`.execute(db);
		const media =
			await sql`insert into post_media (post_id, format, position, document_id, content_type)
			select ${post.id}, ${post.format}, m.position, d.id, d.content_type
			from unnest(${post.media}::uuid[]) with ordinality m (document_id, position)
			join document d on d.id = m.document_id and d.content_type is not null`.execute(
				db,
			);
		// Only a file intake stored has a type.
		if (media.numAffectedRows !== BigInt(post.media.length))
			throw new Refused("unknown_document");
		const {
			rows: [saved],
		} = await sql<PostResult>`${POST} where p.id = ${post.id}`.execute(db);
		if (!saved) throw new Error("Saved post is missing");
		return c.json(saved.post, 201);
	});
});

intake.get("/posts", async (c) => {
	const week = c.req.query("week");
	if (!isMonday(week)) return c.json({ error: "invalid_week" }, 400);
	return inTransaction(c, "job", async (db) => {
		const { rows } = await sql<PostResult>`
			${POST} where p.scheduled_at >= ${week}::date::timestamp at time zone 'America/Chicago'
				and p.scheduled_at < (${week}::date + 7)::timestamp at time zone 'America/Chicago'
			order by p.scheduled_at, p.id`.execute(db);
		return c.json({ posts: rows.map((row) => row.post) });
	});
});

intake.get("/posts/:id", async (c) => {
	const id = c.req.param("id");
	if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
	return inTransaction(c, "job", async (db) => {
		const { rows } = await sql<PostResult>`${POST} where p.id = ${id}`.execute(
			db,
		);
		return rows[0] ? c.json(rows[0].post) : c.json({ error: "not_found" }, 404);
	});
});
