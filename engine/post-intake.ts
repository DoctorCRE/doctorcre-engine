import { createHash } from "node:crypto";
import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { jsonArrayFrom, jsonObjectFrom } from "kysely/helpers/postgres";
import pg from "pg";
import { z } from "zod";
import { humanVoiceFindings } from "../shared/human-voice.ts";
import { isInstant } from "./calendar-date.ts";
import type { JsonObject } from "./database.d.ts";
import { failureKind } from "./failure.ts";
import { brandFirewall, readBrandTerms } from "./marketing/brand-firewall.ts";
import { publisherFor } from "./marketing/cut-over.ts";
import {
	accountGuidance,
	guidanceQuery,
	matchesGuidance,
	postGuidance,
} from "./marketing/guidance.ts";
import { scanPostIdentifiers } from "./marketing/identifier-scan.ts";
import { qualityFindings } from "./marketing/lessons.ts";
import {
	InquiryLinkRefusal,
	mintPostLinks,
	postLinks,
	preparePostLinks,
} from "./marketing/links.ts";
import { platformRefusals } from "./marketing/platforms/rules.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { saveNextChange } from "./next-save.ts";
import { storeMedia } from "./post-media.ts";
import { asText, DATABASE_UNAVAILABLE } from "./reader.ts";
import { SaveRefusal } from "./save.ts";
import { isUuid } from "./uuid.ts";

export type IntakeEnv = {
	Bindings: {
		NEXT_DATABASE?: { connectionString: string };
		DATABASE_WRITER?: { connectionString: string };
		POST_MEDIA: R2Bucket;
		MARKETING_INQUIRY_ORIGIN?: string;
	};
};

const uuid = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());
const nonblank = z.string().refine((value) => /\S/.test(value));
const mediaName = z
	.string()
	.trim()
	.min(1)
	.refine((name) => !name.includes("\0"));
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
	findings: qualityFindings.default([]),
});
const slideReplacement = z.strictObject({
	guidance_hash: z.hash("sha256").optional(),
	position: z.int().min(1).max(20),
	document_id: uuid,
});
const postInput = z
	.strictObject({
		id: uuid,
		social_account_id: uuid,
		guidance_hash: z.hash("sha256").optional(),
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
			asText(eb.ref("paused_at")).as("paused_at"),
			jsonArrayFrom(
				eb
					.selectFrom("post_visual_revision as r")
					.select([
						"r.id",
						"r.position",
						"r.document_id",
						"r.note",
						"r.annotations",
						"r.requested_at",
					])
					.whereRef("r.post_id", "=", "post.id")
					.where("r.status", "=", "open")
					.orderBy("r.position"),
			).as("visual_revisions"),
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
		return intakeRefusal(c, error);
	}
}

function intakeRefusal(c: Context<IntakeEnv>, error: unknown) {
	if (error instanceof PostRefusal) return c.json(error.body, error.status);
	if (error instanceof InquiryLinkRefusal)
		return c.json({ error: error.error }, error.status);
	if (error instanceof SaveRefusal && error.refusal.error === "key_reuse")
		return c.json({ error: "key_reuse" }, 409);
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

export const intake = new Hono<IntakeEnv>();

intake.get("/marketing-guidance", async (c) => {
	c.header("Cache-Control", "private, no-store");
	const query = guidanceQuery.safeParse(c.req.query());
	if (
		!query.success ||
		Object.values(c.req.queries()).some((values) => values.length !== 1)
	)
		return c.json({ error: "invalid_guidance_query" }, 400);
	const target = query.data;
	return inTransaction(c, "job", async (db) => {
		if ("post_id" in target) {
			const guidance = await postGuidance(db, target.post_id);
			return guidance
				? c.json(guidance)
				: c.json({ error: "guidance_changed" }, 409);
		}
		const guidance = await accountGuidance(db, target);
		return guidance
			? c.json(guidance)
			: c.json({ error: "not_your_account" }, 403);
	});
});

intake.post("/media", async (c) => {
	const length = Number(c.req.header("content-length"));
	const body = c.req.raw.body;
	if (!body || !Number.isSafeInteger(length) || length <= 0)
		return c.json({ error: "length_required" }, 411);
	const names = new URL(c.req.url).searchParams.getAll("name");
	const nameInput = mediaName.safeParse(names[0]);
	if (names.length !== 1 || !nameInput.success)
		return c.json({ error: "name_required" }, 400);
	const name = nameInput.data;
	const replay = uuid
		.optional()
		.safeParse(c.req.raw.headers.get("idempotency-key") ?? undefined);
	if (!replay.success) return c.json({ error: "invalid_idempotency_key" }, 400);
	if (!intakeDatabase(c)) return c.json(DATABASE_UNAVAILABLE, 503);

	const id = replay.data ?? crypto.randomUUID();
	const bucket = c.env.POST_MEDIA;
	const nameHash =
		replay.data && createHash("sha256").update(name).digest("hex");
	const stored = await storeMedia(
		{
			put: (key, file, options) =>
				bucket.put(key, file.pipeThrough(new FixedLengthStream(length)), {
					...options,
					...(nameHash && { customMetadata: { intake_name_hash: nameHash } }),
				}),
			delete: (key) => bucket.delete(key),
		},
		id,
		body,
		length,
	);
	let contentType: string;
	if ("refused" in stored) {
		if (stored.refused !== "already_stored" || !nameHash)
			return c.json({ error: stored.refused }, 422);
		const original = await bucket.head(id);
		const type = original?.httpMetadata?.contentType;
		if (
			!type ||
			original.size !== length ||
			original.customMetadata?.intake_name_hash !== nameHash
		)
			return c.json({ error: "media_key_conflict" }, 409);
		contentType = type;
	} else {
		contentType = stored.type;
	}

	// A keyed upload can finish its database save after losing the first response.
	try {
		return await inTransaction(c, "save", async (db) => {
			const created = await db
				.insertInto("document")
				.values({
					id,
					name,
					r2_key: id,
					content_type: contentType,
					changed_at: sql<string>`now()`,
				})
				.onConflict((conflict) => conflict.column("id").doNothing())
				.returning("id")
				.executeTakeFirst();
			if (!created) {
				const existing = await db
					.selectFrom("document")
					.select("id")
					.where("id", "=", id)
					.where("name", "=", name)
					.where("r2_key", "=", id)
					.where("r2_bucket", "=", "post_media")
					.where("content_type", "=", contentType)
					.executeTakeFirst();
				if (!existing) return c.json({ error: "media_key_conflict" }, 409);
			}
			return c.json({ document_id: id, content_type: contentType }, 201);
		});
	} catch (error) {
		if (!replay.data) {
			await bucket.delete(id).catch((cleanupError: unknown) => {
				console.warn("Post media cleanup failed", {
					document_id: id,
					failure: failureKind(cleanupError),
				});
			});
		}
		throw error;
	}
});

// Only a file a post uses comes back, so this route never reads deal documents or unattached uploads.
intake.get("/media/:document_id", async (c) => {
	const id = c.req.param("document_id");
	if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
	const found = await inTransaction(c, "job", (db) =>
		db
			.selectFrom("document")
			.select("r2_key")
			.where("id", "=", id)
			.where("r2_bucket", "=", "post_media")
			.where(({ exists, selectFrom }) =>
				exists(
					selectFrom("post_media")
						.select("post_media.document_id")
						.whereRef("post_media.document_id", "=", "document.id"),
				),
			)
			.executeTakeFirst(),
	);
	if (found instanceof Response) return found;
	const file = found && (await c.env.POST_MEDIA.get(found.r2_key));
	const type = file?.httpMetadata?.contentType;
	if (!file || !type) return c.json({ error: "not_found" }, 404);
	return new Response(file.body, {
		headers: {
			"Content-Type": type,
			"Content-Length": String(file.size),
			"Cache-Control": "private, no-store",
			"X-Content-Type-Options": "nosniff",
		},
	});
});

async function savePostMedia(
	tx: Transaction<DB>,
	postId: string,
	format: string,
	documents: string[],
) {
	const requested = sql<{ document_id: string; position: string }>`
		unnest(${documents}::uuid[]) with ordinality
	`.as<"requested">(sql`requested(document_id, position)`);
	const media = await tx
		.insertInto("post_media")
		.columns(["post_id", "format", "position", "document_id", "content_type"])
		.expression((eb) =>
			eb
				.selectFrom(requested)
				.innerJoin("document", "document.id", "requested.document_id")
				.select([
					eb.val(postId).as("post_id"),
					eb.val(format).as("format"),
					"requested.position",
					"document.id as document_id",
					"document.content_type",
				])
				.where("document.content_type", "is not", null),
		)
		.executeTakeFirstOrThrow();
	// Only a file intake stored has a type.
	if (media.numInsertedOrUpdatedRows !== BigInt(documents.length))
		throw new Refused("unknown_document");
}

export async function saveIntakePost(
	tx: Transaction<DB>,
	post: z.infer<typeof postInput> & {
		guidance_hash: string;
		idea_id?: string | null;
	},
	account: Parameters<typeof publisherFor>[0] & {
		platform: string;
		scheduled_at: string;
	},
	host: string,
	inquiryOrigin: string | undefined,
) {
	const { platform, scheduled_at } = account;
	const links = await preparePostLinks(tx, post.links, inquiryOrigin);
	if (post.idea) await saveIdea(tx, post.idea);
	await tx
		.insertInto("post")
		.values({
			id: post.id,
			guidance_hash: post.guidance_hash,
			social_account_id: post.social_account_id,
			platform,
			format: post.format,
			scheduled_at,
			changed_at: sql<string>`now()`,
			status: post.approval_reasons.length ? "drafted" : "scheduled",
			idea_id: post.idea?.id ?? post.idea_id ?? null,
			design_template_id: post.design_template_id ?? null,
			approval_reasons: post.approval_reasons,
			rotation_override_note: post.rotation_override_note ?? null,
			external_publisher:
				publisherFor(account) === "blotato" ? "blotato" : null,
			x_reply_to: post.x_reply_to ?? null,
		})
		.execute();
	await tx
		.insertInto("post_text")
		.values({
			post_id: post.id,
			version: 1,
			body: await mintPostLinks(tx, post.id, post.text, host, links),
			changed_at: sql<string>`now()`,
		})
		.execute();
	if (post.quality_checks.length) {
		await tx
			.insertInto("post_quality_check")
			.values(
				post.quality_checks.map(({ findings, ...receipt }) => ({
					...receipt,
					post_id: post.id,
					text_version: 1,
					findings: sql`${JSON.stringify(findings)}::jsonb`,
				})),
			)
			.execute();
	}
	await savePostMedia(tx, post.id, post.format, post.media);
	return { post_id: post.id };
}

// A vetting refusal answers with its own body, before anything is written.
class PostRefusal extends Error {
	readonly status: 400 | 404 | 409 | 422;
	readonly body: { error: string } & Record<string, unknown>;
	constructor(
		status: PostRefusal["status"],
		body: { error: string } & Record<string, unknown>,
	) {
		super(body.error);
		this.status = status;
		this.body = body;
	}
}

type IntakePost = z.infer<typeof postInput>;

async function vetPost(db: Transaction<DB>, post: IntakePost) {
	const samePost = db.selectFrom("post").select("id").where("id", "=", post.id);
	if (await samePost.executeTakeFirst()) throw new Refused("post_exists");
	const matches = await scanPostIdentifiers(db, [
		post.text,
		post.idea?.angle ?? "",
		post.idea?.hook ?? "",
		post.idea?.what_changed ?? "",
		post.rotation_override_note ?? "",
	]);
	if (matches.length)
		throw new PostRefusal(422, { error: "identifier_found", matches });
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
	if (!account) throw new PostRefusal(422, { error: "unknown_account" });
	const { platform } = account;
	const guidance = await accountGuidance(db, {
		account: post.social_account_id,
		format: post.format,
	});
	if (!guidance || !matchesGuidance(guidance, post.guidance_hash))
		throw new PostRefusal(409, { error: "guidance_changed" });
	const approved = new Set(guidance.entries.map(({ item_id }) => item_id));
	if (
		post.idea?.sources.some(
			(source) => "item_id" in source && !approved.has(source.item_id),
		)
	)
		throw new PostRefusal(400, { error: "invalid_post" });
	const findings = brandFirewall({
		platform,
		text: post.text,
		brand: await readBrandTerms(db),
	});
	if (findings.length)
		throw new PostRefusal(422, { error: "brand_firewall", findings });
	const refusals = platformRefusals({
		platform,
		format: post.format,
		text: post.text,
		media_count: post.media.length,
		long_posts: true,
	});
	if (refusals.length)
		throw new PostRefusal(422, { error: "platform_rules", refusals });
	const voice = humanVoiceFindings(post.text, "Caption");
	if (
		voice.length &&
		checksPass(post) &&
		!post.approval_reasons.some((reason) => qualityFlags.includes(reason))
	)
		throw new PostRefusal(422, { error: "writing_flagged", findings: voice });
	return { account, post: { ...post, guidance_hash: guidance.hash } };
}

intake.post("/posts", async (c) => {
	const body: unknown = await c.req.json().catch(() => undefined);
	const parsed = postInput.safeParse(body);
	if (!parsed.success) return c.json({ error: "invalid_post" }, 400);
	const post = parsed.data;
	return inTransaction(c, "save", async (db) => {
		const vetted = await vetPost(db, post);
		const result = await saveNextChange(
			db,
			{
				stamp: { job: "intake" },
				verb: "intake-post",
				args: { idempotency_key: post.id },
			},
			(tx) =>
				saveIntakePost(
					tx,
					vetted.post,
					vetted.account,
					new URL(c.req.url).host,
					c.env.MARKETING_INQUIRY_ORIGIN,
				),
		);
		if (result.replayed === true) throw new Refused("post_exists");
		const saved = await selectPosts(db)
			.where("post.id", "=", post.id)
			.executeTakeFirstOrThrow();
		return c.json(saved, 201);
	});
});

const qualityFlags: readonly string[] = [
	"quality_warning",
	"ai_detector_warning",
];
// The latest receipt of each check a replacement needs, as post_checked_before_auto counts them.
function checksPass({ quality_checks, media }: IntakePost) {
	const latest = new Map<string, IntakePost["quality_checks"][number]>();
	for (const check of quality_checks) {
		const seen = latest.get(check.check_kind);
		if (!seen || check.attempt > seen.attempt)
			latest.set(check.check_kind, check);
	}
	return [
		"writing_lint",
		"compliance_firewall",
		"ai_writing_detector",
		...(media.length ? ["visual_layout", "visual_critic"] : []),
	].every((kind) => {
		const result = latest.get(kind)?.result;
		return result === "passed" || result === "not_scored_short";
	});
}
const replacement = z.union([
	z.strictObject({ idempotency_key: uuid, post: postInput }),
	z.strictObject({
		idempotency_key: uuid,
		findings: z.array(nonblank).min(1),
	}),
]);

// The Studio settles a draft that failed its quality checks: a checked post takes
// its slot, or the cancelled draft keeps the findings for the partner to read.
intake.post("/posts/:id/replace", async (c) => {
	const id = c.req.param("id");
	if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
	const body: unknown = await c.req.json().catch(() => undefined);
	const parsed = replacement.safeParse(body);
	if (!parsed.success) return c.json({ error: "invalid_replacement" }, 400);
	const request = parsed.data;
	return inTransaction(c, "save", async (db) => {
		const answer = await saveNextChange(
			db,
			{
				stamp: { job: "intake" },
				verb: "intake-post-replace",
				args: {
					idempotency_key: request.idempotency_key,
					post_id: id,
					request: createHash("sha256")
						.update(JSON.stringify(request))
						.digest("hex"),
				},
			},
			async (tx) => {
				const flagged = await tx
					.selectFrom("post")
					.select([
						"status",
						"approval_reasons",
						"social_account_id",
						"format",
						"idea_id",
					])
					.select((eb) =>
						asText(eb.ref("scheduled_at")).$notNull().as("scheduled_at"),
					)
					.where("id", "=", id)
					.forUpdate()
					.executeTakeFirst();
				if (!flagged) throw new PostRefusal(404, { error: "not_found" });
				if (
					flagged.status !== "drafted" ||
					!flagged.approval_reasons.some((reason) =>
						qualityFlags.includes(reason),
					)
				)
					throw new PostRefusal(409, { error: "not_flagged_draft" });
				const cancel = (reason: string) =>
					tx
						.updateTable("post")
						.set({ status: "cancelled", reason, paused_at: null })
						.where("id", "=", id)
						.execute();
				if ("findings" in request) {
					const reason = `Quality checks failed: ${request.findings.join("; ")}`;
					await cancel(reason);
					return { post_id: id, status: "cancelled", reason };
				}
				const { post } = request;
				if (
					post.social_account_id !== flagged.social_account_id ||
					post.format !== flagged.format ||
					Date.parse(post.scheduled_at) !== Date.parse(flagged.scheduled_at)
				)
					throw new PostRefusal(422, { error: "different_slot" });
				if (
					post.approval_reasons.some((reason) => qualityFlags.includes(reason))
				)
					throw new PostRefusal(422, { error: "replacement_flagged" });
				if (!checksPass(post))
					throw new PostRefusal(422, { error: "checks_missing" });
				const vetted = await vetPost(tx, post);
				const reason = "Replaced after quality checks";
				await cancel(reason);
				await saveIntakePost(
					tx,
					{ ...vetted.post, idea_id: flagged.idea_id },
					vetted.account,
					new URL(c.req.url).host,
					c.env.MARKETING_INQUIRY_ORIGIN,
				);
				return {
					post_id: id,
					status: "cancelled",
					reason,
					replacement_id: post.id,
				};
			},
		);
		return c.json(answer, answer.replayed === true ? 200 : 201);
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
		if (!post) return c.json({ error: "not_found" }, 404);
		// The Studio rewrites a flagged draft under the idea it was drafted for.
		const { rows } = await sql<{ idea: JsonObject | null }>`
			select jsonb_strip_nulls(jsonb_build_object(
				'id', i.id, 'angle', i.angle, 'hook', i.hook, 'pillar', i.pillar,
				'is_exploration', i.is_exploration, 'builds_on_idea_id', i.builds_on_idea_id,
				'what_changed', i.what_changed,
				'scope', coalesce((select jsonb_agg(jsonb_strip_nulls(to_jsonb(s) - 'idea_id'))
					from idea_scope s where s.idea_id = i.id), '[]'),
				'sources', coalesce((select jsonb_agg(jsonb_strip_nulls(to_jsonb(s) - 'idea_id'))
					from idea_source s where s.idea_id = i.id), '[]')
			)) as idea
			from idea i where i.id = ${post.idea_id}
		`.execute(db);
		return c.json({ ...post, idea: rows[0]?.idea ?? null });
	});
});

// A new file for one slide answers the partner's redraw request; the post still waits for their approval.
intake.post("/posts/:id/media", async (c) => {
	const id = c.req.param("id");
	if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
	const body: unknown = await c.req.json().catch(() => undefined);
	const parsed = slideReplacement.safeParse(body);
	if (!parsed.success) return c.json({ error: "invalid_media" }, 400);
	const { position, document_id } = parsed.data;
	return inTransaction(c, "save", async (db) => {
		const post = await db
			.selectFrom("post")
			.select("status")
			.where("id", "=", id)
			.forUpdate()
			.executeTakeFirst();
		if (!post) return c.json({ error: "not_found" }, 404);
		if (post.status !== "drafted") return c.json({ error: "not_drafted" }, 409);
		const guidance = await postGuidance(db, id);
		if (!guidance || !matchesGuidance(guidance, parsed.data.guidance_hash))
			return c.json({ error: "guidance_changed" }, 409);
		const existing = await db
			.selectFrom("post_media")
			.select("document_id")
			.where("post_id", "=", id)
			.where("position", "=", position)
			.executeTakeFirst();
		if (!existing) return c.json({ error: "media_not_found" }, 404);
		if (existing.document_id === document_id)
			return c.json({ error: "same_media" }, 422);
		const document = await db
			.selectFrom("document")
			.select("content_type")
			.where("id", "=", document_id)
			.where("r2_bucket", "=", "post_media")
			.where("content_type", "is not", null)
			.executeTakeFirst();
		if (!document?.content_type) throw new Refused("unknown_document");
		await db
			.updateTable("post_media")
			.set({ document_id, content_type: document.content_type })
			.where("post_id", "=", id)
			.where("position", "=", position)
			.execute();
		await db
			.deleteFrom("post_handoff")
			.where("post_id", "=", id)
			.where("action", "=", "prepare")
			.execute();
		await db
			.updateTable("post_visual_revision")
			.set({
				status: "resolved",
				resolved_at: sql<string>`now()`,
				replaced_document_id: document_id,
			})
			.where("post_id", "=", id)
			.where("position", "=", position)
			.where("status", "=", "open")
			.execute();
		const saved = await selectPosts(db)
			.where("post.id", "=", id)
			.executeTakeFirstOrThrow();
		return c.json(saved);
	});
});
