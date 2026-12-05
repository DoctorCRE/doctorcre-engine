import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { jsonArrayFrom, jsonObjectFrom } from "kysely/helpers/postgres";
import pg from "pg";
import { z } from "zod";
import { isInstant } from "./calendar-date.ts";
import { brandFirewall, readBrandTerms } from "./marketing/brand-firewall.ts";
import { publisherFor } from "./marketing/cut-over.ts";
import { scanPostIdentifiers } from "./marketing/identifier-scan.ts";
import { mintPostLinks, postLinks } from "./marketing/links.ts";
import { platformRefusals } from "./marketing/platforms/rules.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { storeMedia } from "./post-media.ts";
import { asText, DATABASE_UNAVAILABLE } from "./reader.ts";
import { isUuid } from "./uuid.ts";

export type IntakeEnv = {
	Bindings: {
		NEXT_DATABASE?: { connectionString: string };
		DATABASE_WRITER?: { connectionString: string };
		POST_MEDIA: R2Bucket;
	};
};

const uuid = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());
const nonblank = z.string().refine((value) => /\S/.test(value));
const scope = z.union([
	z.strictObject({ practice_type: nonblank }),
	z.strictObject({ practice_stage: nonblank }),
	z.strictObject({ market_id: uuid }),
]);
const source = z.union([
	z.strictObject({ item_id: uuid }),
	z.strictObject({ spike_key: nonblank }),
]);
const ideaInput = z.strictObject({
	id: uuid,
	angle: nonblank,
	hook: nonblank,
	pillar: nonblank,
	builds_on_idea_id: uuid.nullish(),
	what_changed: z.string().nullish(),
	is_exploration: z.boolean().default(false),
	scope: z.array(scope).default([]),
	sources: z.array(source).default([]),
});
const qualityCheck = z.strictObject({
	check_kind: z.enum([
		"writing_lint",
		"compliance_firewall",
		"ai_writing_detector",
		"visual_layout",
		"ai_image_detector",
		"visual_critic",
	]),
	provider: nonblank,
	attempt: z.int().min(1).max(3),
	result: z.enum(["passed", "flagged", "not_scored_short"]),
	score: z.number().min(0).max(1).nullish(),
	threshold: z.number().min(0).max(1).nullish(),
	word_count: z.int().min(0).max(2147483647).nullish(),
	findings: z.json().optional(),
});
const postInput = z
	.strictObject({
		id: uuid,
		social_account_id: uuid,
		format: z.string(),
		scheduled_at: z.string().refine(isInstant),
		text: z.string(),
		media: z.array(uuid),
		idea: ideaInput.optional(),
		design_template_id: uuid.nullish(),
		approval_reasons: z
			.array(
				z.enum([
					"new_template",
					"video",
					"rotation_override",
					"quality_warning",
					"ai_detector_warning",
				]),
			)
			.default([]),
		rotation_override_note: z.string().nullish(),
		x_reply_to: z.string().nullish(),
		quality_checks: z.array(qualityCheck).default([]),
		links: postLinks,
	})
	.refine(({ format, media }) => (format === "text") === (media.length === 0))
	.refine(
		({ text, links }) =>
			new Set(links.map(({ placeholder }) => placeholder)).size ===
				links.length &&
			links.every(({ placeholder }) => text.includes(placeholder)),
	);

// What each database refusal means to the batch.
const REFUSALS: Record<string, string> = {
	post_pkey: "post_exists",
	post_engine_publishes_from: "before_engine_publishes_from",
	post_blotato_before_engine_publishes_from: "after_engine_publishes_from",
	post_x_reply_to_check: "invalid_post",
	post_reply_only_on_x: "invalid_post",
	post_platform_format_fkey: "format_not_offered",
	post_text_body_check: "blank_text",
	post_media_fits_format: "media_do_not_fit_format",
	post_media_position_check: "media_do_not_fit_format",
	post_media_type_fits_format: "media_type_does_not_fit_format",
	post_media_instagram_jpeg: "media_type_does_not_fit_format",
	post_approval_reasons: "approval_reason_missing",
	post_rotation: "rotation_conflict",
	post_rotation_override_note: "rotation_conflict",
	post_checked_before_auto: "checks_missing",
	post_template_retired: "template_retired",
	idea_lineage: "idea_lineage",
	idea_builds_on_idea_id_fkey: "idea_lineage",
	post_design_template_id_fkey: "invalid_post",
	idea_scope_practice_type_fkey: "invalid_post",
	idea_scope_practice_stage_fkey: "invalid_post",
	idea_scope_market_id_fkey: "invalid_post",
	idea_source_item_id_fkey: "invalid_post",
	idea_source_approved: "invalid_post",
	post_quality_check_pkey: "invalid_post",
	post_quality_check_result: "invalid_post",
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
			"approval_mode",
			"approval_reasons",
			"external_publisher",
			"idea_id",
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

async function saveIdea(db: Transaction<DB>, input: z.infer<typeof ideaInput>) {
	const { scope, sources, builds_on_idea_id, what_changed, ...fields } = input;
	const idea = {
		...fields,
		builds_on_idea_id: builds_on_idea_id ?? null,
		what_changed: what_changed ?? null,
	};
	const saved = await db
		.insertInto("idea")
		.values({ ...idea, changed_at: sql<string>`now()` })
		.onConflict((conflict) => conflict.column("id").doNothing())
		.returning("id")
		.executeTakeFirst();
	if (!saved) {
		const known = await db
			.selectFrom("idea")
			.select([
				"id",
				"angle",
				"hook",
				"pillar",
				"is_exploration",
				"builds_on_idea_id",
				"what_changed",
			])
			.where("id", "=", input.id)
			.executeTakeFirstOrThrow();
		if (
			known.angle !== idea.angle ||
			known.hook !== idea.hook ||
			known.pillar !== idea.pillar ||
			known.is_exploration !== idea.is_exploration ||
			known.builds_on_idea_id !== idea.builds_on_idea_id ||
			known.what_changed !== idea.what_changed
		)
			throw new Refused("invalid_post");
		const {
			rows: [selectors],
		} = await sql<{ same: boolean }>`
			select (select coalesce(jsonb_agg(selector order by selector), '[]') from (
				select jsonb_strip_nulls(to_jsonb(s) - 'idea_id') as selector
				from idea_scope s where idea_id = ${idea.id}
			) stored_scope) = (select coalesce(jsonb_agg(distinct value order by value), '[]')
				from jsonb_array_elements(${JSON.stringify(scope)}::jsonb))
			and (select coalesce(jsonb_agg(selector order by selector), '[]') from (
				select jsonb_strip_nulls(to_jsonb(s) - 'idea_id') as selector
				from idea_source s where idea_id = ${idea.id}
			) stored_sources) = (select coalesce(jsonb_agg(distinct value order by value), '[]')
				from jsonb_array_elements(${JSON.stringify(sources)}::jsonb)) as same
		`.execute(db);
		if (!selectors?.same) throw new Refused("invalid_post");
		return;
	}

	if (scope.length)
		await db
			.insertInto("idea_scope")
			.values(scope.map((selector) => ({ idea_id: idea.id, ...selector })))
			.onConflict((conflict) => conflict.doNothing())
			.execute();
	if (sources.length)
		await db
			.insertInto("idea_source")
			.values(sources.map((selector) => ({ idea_id: idea.id, ...selector })))
			.onConflict((conflict) => conflict.doNothing())
			.execute();
}

// The batch's weeks start on Monday in Central time.
function isMonday(week: string | undefined): week is string {
	return week !== undefined && calendarDay(week)?.getUTCDay() === 1;
}

// A refusal that undoes the whole save.
class Refused extends Error {}

const intakeDatabase = (c: Context<IntakeEnv>) =>
	c.env.NEXT_DATABASE ?? c.env.DATABASE_WRITER;

async function inTransaction<T>(
	c: Context<IntakeEnv>,
	mode: "job" | "save",
	run: (db: Transaction<DB>) => Promise<T>,
): Promise<T | Response> {
	const database = intakeDatabase(c);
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
		if (refusal === "rotation_conflict") {
			const rules =
				error instanceof pg.DatabaseError &&
				error.constraint === "post_rotation" &&
				error.detail
					? z.array(z.int()).parse(JSON.parse(error.detail))
					: [];
			return c.json({ error: refusal, rules }, 422);
		}
		const status =
			refusal === "post_exists" ? 409 : refusal === "invalid_post" ? 400 : 422;
		return c.json({ error: refusal }, status);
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
	if (!intakeDatabase(c)) return c.json(DATABASE_UNAVAILABLE, 503);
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
	const parsed = postInput.safeParse(await c.req.json().catch(() => undefined));
	if (!parsed.success) return c.json({ error: "invalid_post" }, 400);
	const post = parsed.data;
	return inTransaction(c, "save", async (db) => {
		const matches = await scanPostIdentifiers(db, [
			post.text,
			post.idea?.angle ?? "",
			post.idea?.hook ?? "",
			post.idea?.what_changed ?? "",
			post.rotation_override_note ?? "",
		]);
		if (matches.length)
			return c.json({ error: "identifier_found", matches }, 422);

		const account = await db
			.selectFrom("social_account")
			.select("platform")
			.select((eb) => [
				asText(eb.ref("engine_publishes_from")).as("engine_publishes_from"),
				asText(sql`${post.scheduled_at}::timestamptz`)
					.$notNull()
					.as("scheduled_at"),
			])
			.where("id", "=", post.social_account_id)
			.forShare()
			.executeTakeFirst();
		if (!account) return c.json({ error: "unknown_account" }, 422);
		const { platform, scheduled_at } = account;
		const findings = brandFirewall({
			platform,
			text: post.text,
			brand: await readBrandTerms(db),
		});
		if (findings.length)
			return c.json({ error: "brand_firewall", findings }, 422);
		const refusals = platformRefusals({
			platform,
			format: post.format,
			text: post.text,
			media_count: post.media.length,
			long_posts: true,
		});
		if (refusals.length)
			return c.json({ error: "platform_rules", refusals }, 422);

		if (post.idea) await saveIdea(db, post.idea);
		await db
			.insertInto("post")
			.values({
				id: post.id,
				social_account_id: post.social_account_id,
				platform,
				format: post.format,
				scheduled_at,
				changed_at: sql<string>`now()`,
				status: post.approval_reasons.length ? "drafted" : "scheduled",
				idea_id: post.idea?.id ?? null,
				design_template_id: post.design_template_id ?? null,
				approval_reasons: post.approval_reasons,
				rotation_override_note: post.rotation_override_note ?? null,
				external_publisher:
					publisherFor(account) === "blotato" ? "blotato" : null,
				x_reply_to: post.x_reply_to ?? null,
			})
			.execute();
		await db
			.insertInto("post_text")
			.values({
				post_id: post.id,
				version: 1,
				body: await mintPostLinks(
					db,
					post.id,
					post.text,
					new URL(c.req.url).host,
					post.links,
				),
				changed_at: sql<string>`now()`,
			})
			.execute();
		if (post.quality_checks.length) {
			await db
				.insertInto("post_quality_check")
				.values(
					post.quality_checks.map(({ findings, ...receipt }) => ({
						...receipt,
						post_id: post.id,
						text_version: 1,
						findings: sql`${JSON.stringify(findings === undefined ? [] : findings)}::jsonb`,
					})),
				)
				.execute();
		}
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
