import { Hono } from "hono";
import { type Expression, sql, type Transaction } from "kysely";
import {
	jsonArrayFrom,
	jsonBuildObject,
	jsonObjectFrom,
} from "kysely/helpers/postgres";
import pg from "pg";
import { z } from "zod";
import { marketingPlan } from "../../shared/marketing-plan.ts";
import { refuse } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import { failureKind } from "../failure.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { runNextSave } from "../next-save.ts";
import { saveIntakePost } from "../post-intake.ts";
import { asText, DATABASE_UNAVAILABLE, type DatabaseEnv } from "../reader.ts";
import { SaveRefusal, sortedHash } from "../save.ts";
import { isUuid } from "../uuid.ts";
import {
	readBrainEvidence,
	readWeeklyContentPlan,
	resolvePlanSources,
} from "./brain-plan.ts";
import { brandFirewall, readBrandTerms } from "./brand-firewall.ts";
import { accountGuidance, planGuidanceHash } from "./guidance.ts";
import { scanPostIdentifiers } from "./identifier-scan.ts";
import { platformRefusals } from "./platforms/rules.ts";

type ByteRange = { offset: number; length: number };
type QueueEnv = DatabaseEnv &
	NextSaveEnv & {
		Bindings: {
			POST_MEDIA?: {
				head(key: string): Promise<Pick<R2Object, "size"> | null>;
				get(
					key: string,
					options?: { range: ByteRange },
				): Promise<Pick<R2ObjectBody, "body" | "size"> | null>;
			};
		};
	};

/**
 * One RFC 9110 byte range. Null serves the whole file, as the RFC allows for a
 * malformed or multi-part header. R2 ignores a range past the end instead of
 * refusing it, so the route checks it against the stored size.
 */
function byteRange(header: string, size: number) {
	const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
	if (!match) return null;
	const [, first = "", last = ""] = match;
	if (first === "") {
		if (last === "") return null;
		const length = Math.min(Number(last), size);
		return length === 0 ? "unsatisfiable" : { offset: size - length, length };
	}
	const offset = Number(first);
	if (last !== "" && Number(last) < offset) return null;
	if (offset >= size) return "unsatisfiable";
	const end = last === "" ? size - 1 : Math.min(Number(last), size - 1);
	return { offset, length: end - offset + 1 };
}

function isMonday(week: string | undefined): week is string {
	return (
		isCalendarDate(week) &&
		!week.startsWith("0000-") &&
		new Date(`${week}T00:00:00Z`).getUTCDay() === 1
	);
}

function accountsWithOwners(db: Transaction<DB>) {
	return db
		.selectFrom("social_account as a")
		.innerJoin("party as owner", "owner.id", "a.owner_party_id")
		.leftJoin("app_user as owner_user", "owner_user.id", "owner.id")
		.select((eb) =>
			jsonBuildObject({
				id: eb.ref("owner.id"),
				slug: eb.ref("owner_user.slug"),
				name: eb.ref("owner.name"),
			}).as("owner"),
		);
}

function readPartners(db: Transaction<DB>, self: string) {
	return db
		.selectFrom("party as owner")
		.leftJoin("app_user as owner_user", "owner_user.id", "owner.id")
		.select(["owner.id", "owner_user.slug", "owner.name"])
		.select((eb) => eb("owner.id", "=", self).as("is_self"))
		.where((eb) =>
			eb.or([
				eb("owner_user.is_account_partner", "=", true),
				eb.and([
					eb("owner.kind", "=", "company"),
					eb.exists(
						eb
							.selectFrom("social_account")
							.select("id")
							.whereRef("owner_party_id", "=", "owner.id"),
					),
				]),
			]),
		)
		.orderBy("is_self", "desc")
		.orderBy(sql`owner.kind = 'company'`)
		.orderBy("owner.name")
		.orderBy("owner.id")
		.execute();
}

function postsWithLatestText(db: Transaction<DB>) {
	return accountsWithOwners(db)
		.innerJoin("post as p", "p.social_account_id", "a.id")
		.leftJoinLateral(
			(eb) =>
				eb
					.selectFrom("post_text")
					.select(["version", "body"])
					.whereRef("post_id", "=", "p.id")
					.orderBy("version", "desc")
					.limit(1)
					.as("latest_text"),
			(join) => join.onTrue(),
		)
		.select([
			"a.handle as account_handle",
			sql<boolean>`knowledge_partner() is not null and
				(owner.id = knowledge_partner() or owner.kind = 'company')`.as(
				"can_review",
			),
		]);
}

async function readPosts(
	db: Transaction<DB>,
	startsAt: Expression<string>,
	endsAt: Expression<string>,
) {
	const posts = await postsWithLatestText(db)
		.select([
			"p.id",
			"p.social_account_id",
			"p.platform",
			"p.format",
			"p.status",
			"p.reason",
			"p.approval_mode",
			"p.approval_reasons",
			"p.rotation_override_note",
			"p.external_publisher",
			"latest_text.version",
			"latest_text.body",
		])
		.select((eb) => [
			asText(eb.ref("p.scheduled_at")).$notNull().as("scheduled_at"),
			asText(eb.ref("p.published_at")).as("published_at"),
			asText(eb.ref("p.paused_at")).as("paused_at"),
			sql<boolean>`p.status = 'scheduled' and p.paused_at is null
				and exists (select from post_review r where r.post_id = p.id
					and r.outcome = 'approved' and r.text_version = latest_text.version)
				and not exists (select from post_visual_revision r where r.post_id = p.id and r.status = 'open')`.as(
				"approved_latest",
			),
			jsonArrayFrom(
				eb
					.selectFrom("post_visual_revision as v")
					.select([
						"v.id",
						"v.position",
						"v.document_id",
						"v.status",
						"v.note",
						"v.annotations",
						"v.replaced_document_id",
						"v.requested_at",
						"v.resolved_at",
					])
					.whereRef("v.post_id", "=", "p.id")
					// Every open request, and the latest resolved one on each slide.
					.where((eb) =>
						eb.or([
							eb("v.status", "=", "open"),
							eb.not(
								eb.exists(
									eb
										.selectFrom("post_visual_revision as later")
										.whereRef("later.post_id", "=", "v.post_id")
										.whereRef("later.position", "=", "v.position")
										.where("later.status", "=", "resolved")
										.where(
											sql<boolean>`(later.resolved_at, later.id) > (v.resolved_at, v.id)`,
										),
								),
							),
						]),
					)
					.orderBy("v.requested_at", "desc")
					.orderBy("v.id"),
			).as("visual_revisions"),
			jsonArrayFrom(
				eb
					.selectFrom("post_media as m")
					.innerJoin("document as d", "d.id", "m.document_id")
					.select([
						"m.position",
						"m.document_id",
						"m.content_type as media_type",
						"d.name as filename",
					])
					.whereRef("m.post_id", "=", "p.id")
					.orderBy("m.position"),
			).as("media"),
			jsonObjectFrom(
				eb
					.selectFrom("design_template")
					.select(["id", "name", "format", "is_approved"])
					.whereRef("id", "=", "p.design_template_id"),
			).as("template"),
			jsonObjectFrom(
				eb
					.selectFrom("idea as i")
					.select([
						"i.id",
						"i.angle",
						"i.hook",
						"i.pillar",
						"i.is_exploration",
						"i.builds_on_idea_id",
						"i.what_changed",
					])
					.select((eb) =>
						jsonArrayFrom(
							eb
								.selectFrom("idea_source as s")
								.leftJoinLateral(
									(eb) =>
										eb
											.selectFrom("knowledge_revision as r")
											.select("r.title")
											.whereRef("r.item_id", "=", "s.item_id")
											.where("r.status", "in", ["approved", "retired"])
											.orderBy("r.version", "desc")
											.limit(1)
											.as("latest_revision"),
									(join) => join.onTrue(),
								)
								.select(["s.item_id", "s.spike_key", "latest_revision.title"])
								.whereRef("s.idea_id", "=", "i.id")
								.orderBy("s.item_id")
								.orderBy("s.spike_key"),
						).as("sources"),
					)
					.whereRef("i.id", "=", "p.idea_id"),
			).as("idea"),
			jsonArrayFrom(
				eb
					.selectFrom("post_quality_check as q")
					.distinctOn("q.check_kind")
					.select([
						"q.check_kind",
						"q.provider",
						"q.attempt",
						"q.result",
						"q.word_count",
						"q.findings",
					])
					.select((eb) => [
						eb.cast<number | null>("q.score", "double precision").as("score"),
						eb
							.cast<number | null>("q.threshold", "double precision")
							.as("threshold"),
					])
					.whereRef("q.post_id", "=", "p.id")
					.where("q.text_version", "=", (eb) =>
						eb.fn.coalesce(
							eb
								.selectFrom("post_quality_check as latest_check")
								.select("latest_check.text_version")
								.whereRef("latest_check.post_id", "=", "p.id")
								.whereRef(
									"latest_check.text_version",
									"=",
									"latest_text.version",
								)
								.limit(1),
							eb.val(1),
						),
					)
					.orderBy("q.check_kind")
					.orderBy("q.attempt", "desc"),
			).as("quality_checks"),
		])
		.where("p.scheduled_at", ">=", startsAt)
		.where("p.scheduled_at", "<", endsAt)
		.where(sql<boolean>`not (
			p.status = 'cancelled' and latest_text.version is null
			and not exists (select from post_media m where m.post_id = p.id)
			and not exists (select from post_review r where r.post_id = p.id)
			and exists (select from tracked_link l where l.post_id = p.id)
		)`)
		.orderBy("p.scheduled_at")
		.orderBy("p.id")
		.execute();
	return posts.map(({ version, body, ...post }) => ({
		...post,
		text: version === null || body === null ? null : { version, body },
	}));
}

async function readLinkedInDay7(db: Transaction<DB>, asOf: Expression<string>) {
	const posts = await postsWithLatestText(db)
		.select("p.id as post_id")
		.select((eb) => [
			asText(eb.ref("p.published_at")).$notNull().as("published_at"),
			sql<string>`coalesce(left(latest_text.body, 140), '')`.as("text_preview"),
			eb
				.exists(
					eb
						.selectFrom("measurement")
						.select("metric")
						.whereRef("post_id", "=", "p.id")
						.where("source", "=", "entered_by_hand"),
				)
				.as("has_hand_entry"),
			jsonArrayFrom(
				eb
					.selectFrom("platform_metric as r")
					.leftJoinLateral(
						(eb) =>
							eb
								.selectFrom("measurement as m")
								.select([
									"m.value",
									"m.not_measured_reason",
									"m.source",
									"m.taken_at",
								])
								.whereRef("m.post_id", "=", "p.id")
								.whereRef("m.metric", "=", "r.metric")
								.where(
									"m.taken_at",
									"<=",
									sql<string>`p.published_at + interval '168 hours'`,
								)
								.orderBy("m.taken_at", "desc")
								.orderBy(sql`(m.source = 'entered_by_hand')`, "desc")
								.orderBy(sql`m.value is null`)
								.orderBy("m.source")
								.limit(1)
								.as("reading"),
						(join) => join.onTrue(),
					)
					.select([
						"r.metric",
						"reading.not_measured_reason",
						"reading.source",
						"reading.taken_at",
					])
					.select((eb) =>
						eb
							.cast<number | null>("reading.value", "double precision")
							.as("value"),
					)
					.where("r.platform", "=", "linkedin")
					.whereRef("r.reported_since", "<=", "p.published_at")
					.orderBy("r.metric"),
			).as("readings"),
		])
		.where("p.platform", "=", "linkedin")
		.where("p.status", "=", "published")
		.where("p.published_at", ">=", sql<string>`${asOf} - interval '28 days'`)
		.where("p.published_at", "<=", sql<string>`${asOf} - interval '168 hours'`)
		.orderBy("p.published_at", "desc")
		.orderBy("p.id")
		.execute();
	return posts.map((post) => ({
		...post,
		day_7_complete:
			post.readings.length === 6 &&
			post.readings.every(({ value }) => value !== null),
	}));
}

function readDetectorSummary(db: Transaction<DB>, endsAt: Expression<string>) {
	return db
		.selectFrom(
			db
				.selectFrom("post as p")
				.innerJoin("post_quality_check as q", "q.post_id", "p.id")
				.distinctOn("q.post_id")
				.select("q.result")
				.where(
					"p.scheduled_at",
					">=",
					sql<string>`${endsAt} - interval '30 days'`,
				)
				.where("p.scheduled_at", "<", endsAt)
				.where("q.check_kind", "=", "ai_writing_detector")
				.where("q.text_version", "=", 1)
				.orderBy("q.post_id")
				.orderBy("q.attempt", "desc")
				.as("detector"),
		)
		.select([
			sql<number>`count(*)::float8`.as("total_checked"),
			sql<number>`(count(*) filter (where result = 'passed'))::float8`.as(
				"passed",
			),
			sql<number>`(count(*) filter (where result = 'flagged'))::float8`.as(
				"flagged",
			),
			sql<number>`(count(*) filter (where result = 'not_scored_short'))::float8`.as(
				"not_scored_short",
			),
		])
		.executeTakeFirstOrThrow();
}

export const partnerMarketingQueue = new Hono<QueueEnv>().get(
	"/marketing/queue",
	async (c) => {
		const week = c.req.query("week");
		if (!isMonday(week)) return c.json({ error: "invalid_week" }, 400);
		const database = c.env.DATABASE;
		if (!database) return c.json(DATABASE_UNAVAILABLE, 503);
		const queue = await nextPartnerRead(
			database.connectionString,
			c.get("partner").slug,
			async (db, owner) => {
				if (!owner) return;
				const partner = await db
					.selectFrom("app_user")
					.select("id")
					.where("id", "=", owner)
					.where("is_account_partner", "=", true)
					.executeTakeFirst();
				if (!partner) return;
				const startsAt = sql<string>`${week}::date::timestamp at time zone 'America/Chicago'`;
				const endsAt = sql<string>`(${week}::date + 7)::timestamp at time zone 'America/Chicago'`;
				return {
					week_start: week,
					partners: await readPartners(db, owner),
					accounts: await accountsWithOwners(db)
						.select(["a.id", "a.platform", "a.handle"])
						.orderBy("a.platform")
						.orderBy("a.handle")
						.execute(),
					posts: await readPosts(db, startsAt, endsAt),
					linkedin_day_7: await readLinkedInDay7(
						db,
						sql<string>`least(now(), ${endsAt})`,
					),
					detector_summary: await readDetectorSummary(db, endsAt),
				};
			},
		);
		return queue ? c.json(queue) : c.json({ error: "unknown_owner" }, 400);
	},
);

partnerMarketingQueue.get("/marketing/queue/plan", async (c) => {
	c.header("Cache-Control", "private, no-store");
	const week = c.req.query("week");
	if (!isMonday(week)) return c.json({ error: "invalid_week" }, 400);
	const requestedVoice = z
		.literal("company")
		.optional()
		.safeParse(c.req.query("voice"));
	if (!requestedVoice.success)
		return c.json({ error: "voice_not_approved" }, 422);
	const slug = c.get("partner").slug;
	const partnerVoice = slug === "joe" ? "Joe" : slug === "dell" ? "Dell" : null;
	if (!partnerVoice) return c.json({ error: "unknown_owner" }, 400);
	const database = c.env.DATABASE;
	if (!database) return c.json(DATABASE_UNAVAILABLE, 503);
	const result = await nextPartnerRead(
		database.connectionString,
		slug,
		async (db, owner) => {
			const partner =
				owner &&
				(await db
					.selectFrom("app_user")
					.select("id")
					.where("id", "=", owner)
					.where("is_account_partner", "=", true)
					.executeTakeFirst());
			return (
				partner && {
					plan: await readWeeklyContentPlan(
						db,
						partner.id,
						week,
						requestedVoice.data ? "Company" : partnerVoice,
					),
				}
			);
		},
	);
	if (!result) return c.json({ error: "unknown_owner" }, 400);
	return result.plan
		? c.json(result.plan)
		: c.json({ error: "voice_not_approved" }, 422);
});

const planText = z.string().refine((value) => /\S/.test(value));
const queuePlanRequest = z.strictObject({
	idempotency_key: z.uuid(),
	week: z.string().refine(isMonday),
	draft: z.strictObject({
		format: z.literal("post"),
		social_account_id: z.uuid().transform((value) => value.toLowerCase()),
		audience: planText,
		angle: planText,
		body: planText,
		sources: marketingPlan.shape.drafts.element.shape.sources.min(1),
	}),
});

const planRefusalStatus = {
	not_your_account: 403,
	post_exists: 409,
	format_not_offered: 422,
	identifier_found: 422,
	brand_firewall: 422,
	platform_rules: 422,
	no_plan_slot: 422,
	plan_source_changed: 422,
	guidance_changed: 422,
	voice_not_approved: 422,
} as const;

class PlanRefusal extends Error {
	readonly error: keyof typeof planRefusalStatus;
	constructor(error: keyof typeof planRefusalStatus) {
		super(error);
		this.error = error;
	}
}

function planPostId(
	week: string,
	draft: z.infer<typeof queuePlanRequest>["draft"],
) {
	const sources = [
		...new Set(
			draft.sources.map(({ title, url }) => JSON.stringify([title, url])),
		),
	].sort();
	const hash = sortedHash({
		kind: "weekly-content-plan",
		week,
		...draft,
		sources,
	});
	return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

async function queuePlanDraft(
	db: Transaction<DB>,
	{ week, draft }: z.infer<typeof queuePlanRequest>,
	host: string,
) {
	const { social_account_id, body, angle, audience } = draft;
	const account = await db
		.selectFrom("social_account as a")
		.innerJoin("party as owner", "owner.id", "a.owner_party_id")
		.select([
			"a.platform",
			asText(sql<string | null>`a.engine_publishes_from`).as(
				"engine_publishes_from",
			),
			sql<boolean>`exists (select from platform_format f where f.platform = a.platform and f.format = 'text')`.as(
				"text_offered",
			),
		])
		.where("a.id", "=", social_account_id)
		.where(
			sql<boolean>`knowledge_partner() is not null and (owner.id = knowledge_partner() or owner.kind = 'company')`,
		)
		.forShare("a")
		.executeTakeFirst();
	if (!account) throw new PlanRefusal("not_your_account");
	const id = planPostId(week, draft);
	if (
		await db
			.selectFrom("post")
			.select("id")
			.where("id", "=", id)
			.executeTakeFirst()
	)
		throw new PlanRefusal("post_exists");
	if (!account.text_offered) throw new PlanRefusal("format_not_offered");
	const matches = await scanPostIdentifiers(db, [
		body,
		angle,
		audience,
		...draft.sources.flatMap(({ title, url }) => [title, url]),
	]);
	if (matches.length) throw new PlanRefusal("identifier_found");
	const { platform } = account;
	if (
		brandFirewall({ platform, text: body, brand: await readBrandTerms(db) })
			.length
	)
		throw new PlanRefusal("brand_firewall");
	if (
		platformRefusals({
			platform,
			format: "text",
			text: body,
			media_count: 0,
			long_posts: true,
		}).length
	)
		throw new PlanRefusal("platform_rules");

	const weekEnd = sql`(${week}::date + 7)::timestamp at time zone 'America/Chicago'`;
	const latest = sql`(${weekEnd}) - interval '1 microsecond'`;
	const slot = await db
		.selectNoFrom(
			asText(sql<string>`greatest(
				(${week}::date + time '08:30') at time zone 'America/Chicago',
				least(now() + interval '24 hours', ${latest})
			)`)
				.$notNull()
				.as("scheduled_at"),
		)
		.where(sql<boolean>`${latest} > now() + interval '1 hour'`)
		.executeTakeFirst();
	if (!slot) throw new PlanRefusal("no_plan_slot");
	const guidance = await accountGuidance(db, {
		account: social_account_id,
		format: "text",
	});
	if (!guidance) throw new PlanRefusal("guidance_changed");
	const brain = await readBrainEvidence(db, week);
	if (guidance.shared && !brain.companyVoice)
		throw new PlanRefusal("voice_not_approved");
	const sources = resolvePlanSources(brain.evidence, draft.sources);
	if (!sources) throw new PlanRefusal("plan_source_changed");

	return saveIntakePost(
		db,
		{
			id,
			social_account_id,
			guidance_hash: planGuidanceHash(guidance.hash, sources),
			format: "text",
			scheduled_at: slot.scheduled_at,
			text: body,
			media: [],
			// The Worker cannot run the checks, so the Studio recheck replaces or cancels this draft.
			approval_reasons: ["quality_warning"],
			quality_checks: [],
			links: [],
			idea: {
				id,
				angle,
				hook: angle,
				pillar: audience,
				is_exploration: true,
				scope: [],
				sources: sources.map(({ key }) => ({ item_id: key })),
			},
		},
		{ ...account, ...slot },
		host,
		undefined,
	);
}

partnerMarketingQueue.post("/marketing/queue/plan", async (c) => {
	const parsed = queuePlanRequest.safeParse(
		await c.req.json().catch(() => undefined),
	);
	if (!parsed.success) return c.json({ error: "invalid_plan_draft" }, 400);
	const database = c.env.DATABASE_WRITER;
	if (!database) return c.json(DATABASE_UNAVAILABLE, 503);
	try {
		const result = await runNextSave(
			database.connectionString,
			{
				stamp: c.get("stamp"),
				verb: "marketing-queue-plan",
				args: parsed.data,
				partnerReceipt: true,
			},
			(db) => queuePlanDraft(db, parsed.data, new URL(c.req.url).host),
		);
		return c.json(result, result.replayed === true ? 200 : 201);
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		if (error instanceof PlanRefusal)
			return c.json({ error: error.error }, planRefusalStatus[error.error]);
		if (error instanceof pg.DatabaseError) {
			switch (error.constraint) {
				case "post_pkey":
					return c.json({ error: "post_exists" }, 409);
				case "post_rotation":
					return c.json({ error: "rotation_conflict" }, 422);
				case "idea_source_approved":
					return c.json({ error: "plan_source_changed" }, 422);
			}
		}
		console.warn("Marketing plan save failed", failureKind(error));
		return c.json(DATABASE_UNAVAILABLE, 503);
	}
});

partnerMarketingQueue.get("/marketing/media/:documentId", async (c) => {
	const id = c.req.param("documentId");
	if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
	const database = c.env.DATABASE;
	if (!database) return c.json(DATABASE_UNAVAILABLE, 503);
	const document = await nextPartnerRead(
		database.connectionString,
		c.get("partner").slug,
		(db) =>
			db
				.selectFrom("document as d")
				.select("d.r2_key")
				.select((eb) => eb.ref("d.content_type").$notNull().as("content_type"))
				.where("d.id", "=", id)
				.where("d.r2_bucket", "=", "post_media")
				.where("d.content_type", "is not", null)
				// A slide replaced after a redraw request stays viewable beside its replacement.
				.where((eb) =>
					eb.or([
						eb.exists(
							eb
								.selectFrom("post_media as m")
								.whereRef("m.document_id", "=", "d.id"),
						),
						eb.exists(
							eb
								.selectFrom("post_visual_revision as r")
								.whereRef("r.document_id", "=", "d.id"),
						),
					]),
				)
				.where(sql<boolean>`knowledge_partner() is not null`)
				.executeTakeFirst(),
	);
	if (!document) return c.json({ error: "not_found" }, 404);
	const bucket = c.env.POST_MEDIA;
	if (!bucket) return c.json(DATABASE_UNAVAILABLE, 503);
	const headers = {
		"Accept-Ranges": "bytes",
		"Cache-Control": "private, no-store",
		"X-Content-Type-Options": "nosniff",
	};
	// iPhone Safari plays video only from a server that answers byte ranges.
	const requested = c.req.header("Range");
	let range: ByteRange | null = null;
	if (requested) {
		const stored = await bucket.head(document.r2_key);
		if (!stored) return c.json({ error: "not_found" }, 404);
		const wanted = byteRange(requested, stored.size);
		if (wanted === "unsatisfiable")
			return new Response(null, {
				status: 416,
				headers: { ...headers, "Content-Range": `bytes */${stored.size}` },
			});
		range = wanted;
	}
	const file = await bucket.get(document.r2_key, range ? { range } : undefined);
	if (!file) return c.json({ error: "not_found" }, 404);
	const content = { ...headers, "Content-Type": document.content_type };
	if (!range)
		return new Response(file.body, {
			headers: { ...content, "Content-Length": `${file.size}` },
		});
	const end = range.offset + range.length - 1;
	return new Response(file.body, {
		status: 206,
		headers: {
			...content,
			"Content-Length": `${range.length}`,
			"Content-Range": `bytes ${range.offset}-${end}/${file.size}`,
		},
	});
});
