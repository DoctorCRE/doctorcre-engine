import { Hono } from "hono";
import { type Insertable, sql, type Transaction } from "kysely";
import pg from "pg";
import { z } from "zod";
import { isCalendarDate, isInstant } from "../calendar-date.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { asText, DATABASE_UNAVAILABLE } from "../reader.ts";
import { isUuid } from "../uuid.ts";

type LinkedInEnv = {
	Bindings: { DATABASE_WRITER?: { connectionString: string } };
};

const source = "linkedin_chrome";
const runDate = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
});
const isRunDate = (value: unknown): value is string =>
	isCalendarDate(value) && !value.startsWith("0000-");
const instant = z
	.string()
	.refine((value) => isInstant(value) && !value.startsWith("0000-"));
const reason = z.string().regex(/\S/);
const stops = new Set([
	"needs_sign_in",
	"page_changed",
	"chrome_js_disabled",
	"chrome_unavailable",
	"chrome_timeout",
]);
const ownerQuery = z.tuple([z.string().regex(/\S/)]).optional();
const submission = z.strictObject({
	owner: z.string().optional(),
	run_on: z.string().refine(isRunDate),
	started_at: instant,
	finished_at: instant,
	outcome: z.enum(["ok", "partial", "failed", "needs_sign_in"]),
	error: z.string().trim().nullish(),
	readings: z.array(
		z.strictObject({
			post_id: z
				.string()
				.refine(isUuid)
				.transform((id) => id.toLowerCase()),
			taken_at: instant,
			metrics: z.record(
				z.string(),
				z.union([
					z.int().nonnegative(),
					z.strictObject({ not_measured_reason: reason }),
				]),
			),
		}),
	),
});

async function partnerOwner(db: Transaction<DB>, slug: string | undefined) {
	if (slug === undefined) return null;
	const owner = await db
		.selectFrom("app_user")
		.select("id")
		.where("slug", "=", slug)
		.where("is_account_partner", "=", true)
		.executeTakeFirst();
	return owner?.id;
}

async function readDue(
	db: Transaction<DB>,
	runOn: string,
	ownerId: string | null,
) {
	const { rows } = await sql<{
		post_id: string;
		platform_post_id: string;
		published_at: string;
		checkpoint: "day_1" | "day_3" | "day_7";
	}>`
		with clock as (
			select (${runOn}::date + time '06:30') at time zone 'America/Chicago' as at
		)
		select p.id as post_id, p.platform_post_id,
			to_jsonb(p.published_at) #>> '{}' as published_at, checkpoint.name as checkpoint
		from post p
		join social_account a on a.id = p.social_account_id
		cross join clock
		cross join lateral (
			select name, p.published_at + age as starts_at
			from (values ('day_1', interval '24 hours'), ('day_3', interval '72 hours'),
				('day_7', interval '144 hours')) as checkpoints (name, age)
			where p.published_at + age <= clock.at
			order by age desc, name
			limit 1
		) checkpoint
		where p.platform = 'linkedin' and p.status = 'published'
			and (${ownerId}::uuid is null or a.owner_party_id = ${ownerId}::uuid)
			and p.published_at >= clock.at - interval '672 hours'
			and not exists (
				select from measurement m
				where m.post_id = p.id and m.source = ${source}
					and m.value is not null and m.taken_at >= checkpoint.starts_at
			)
		order by p.published_at, p.id
	`.execute(db);
	return rows;
}

class ReadingRefusal extends Error {
	readonly status: 400 | 422;

	constructor(message: string, status: 400 | 422 = 422) {
		super(message);
		this.status = status;
	}
}

async function saveRun(db: Transaction<DB>, run: z.infer<typeof submission>) {
	await sql`set local engine.job = 'intake'`.execute(db);
	const { owner, readings, ...entry } = run;
	const ownerId = await partnerOwner(db, owner);
	if (ownerId === undefined) throw new ReadingRefusal("unknown_owner", 400);

	const postIds = [...new Set(readings.map(({ post_id }) => post_id))];
	const posts = postIds.length
		? await db
				.selectFrom("post as p")
				.innerJoin("social_account as a", "a.id", "p.social_account_id")
				.select([
					"p.id",
					"p.platform",
					"p.status",
					"a.owner_party_id",
					asText(sql.ref("p.published_at")).as("published_at"),
				])
				.where("p.id", "in", postIds)
				.execute()
		: [];
	if (
		ownerId !== null &&
		(posts.length !== postIds.length ||
			posts.some((post) => post.owner_party_id !== ownerId))
	)
		throw new ReadingRefusal("wrong_owner");
	const saved = await db
		.insertInto("metric_sync")
		.values({
			...entry,
			source,
			owner_party_id: ownerId,
			error: entry.error || null,
			posts_read: new Set(
				readings
					.filter(({ metrics }) =>
						Object.values(metrics).some((value) => typeof value === "number"),
					)
					.map(({ post_id }) => post_id),
			).size,
		})
		.onConflict((conflict) =>
			conflict.columns(["source", "run_on", "owner_party_id"]).doNothing(),
		)
		.returningAll()
		.executeTakeFirst();
	if (!saved) return;
	if (!readings.length) return saved;

	const required = await db
		.selectFrom("platform_metric")
		.select("metric")
		.where("platform", "=", "linkedin")
		.orderBy("metric")
		.execute();
	const byId = new Map(posts.map((post) => [post.id, post]));
	const measurements: Insertable<DB["measurement"]>[] = [];
	for (const { post_id, taken_at, metrics } of readings) {
		const post = byId.get(post_id);
		if (post?.platform !== "linkedin") throw new ReadingRefusal("not_linkedin");
		if (post.status !== "published" || !post.published_at)
			throw new ReadingRefusal("not_published");
		if (
			Date.parse(taken_at) - Date.parse(post.published_at) >
			28 * 24 * 60 * 60 * 1000
		)
			throw new ReadingRefusal("too_old");
		if (Object.keys(metrics).length !== required.length)
			throw new ReadingRefusal("metrics_incomplete");
		for (const { metric } of required) {
			const reading = metrics[metric];
			if (reading === undefined) throw new ReadingRefusal("metrics_incomplete");
			measurements.push({
				post_id,
				platform: "linkedin",
				metric,
				taken_at,
				source,
				changed_at: taken_at,
				value: typeof reading === "number" ? reading : null,
				not_measured_reason:
					typeof reading === "number" ? null : reading.not_measured_reason,
			});
		}
	}
	await db.insertInto("measurement").values(measurements).execute();
	return saved;
}

export const linkedinSync = new Hono<LinkedInEnv>();
linkedinSync.get("/linkedin-due", async (c) => {
	const runOn = c.req.query("on");
	if (!isRunDate(runOn)) return c.json({ error: "invalid_run" }, 400);
	const owner = ownerQuery.safeParse(c.req.queries("owner"));
	if (!owner.success) return c.json({ error: "unknown_owner" }, 400);
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return c.json(DATABASE_UNAVAILABLE, 503);
	const posts = await nextTransaction(
		writer.connectionString,
		"job",
		async (db) => {
			await sql`set local engine.job = 'intake'`.execute(db);
			const ownerId = await partnerOwner(db, owner.data?.[0]);
			return ownerId === undefined ? undefined : readDue(db, runOn, ownerId);
		},
	);
	return posts
		? c.json({ run_on: runOn, posts })
		: c.json({ error: "unknown_owner" }, 400);
});

linkedinSync.post("/linkedin-readings", async (c) => {
	const parsed = submission.safeParse(
		await c.req.json().catch(() => undefined),
	);
	if (!parsed.success) return c.json({ error: "invalid_run" }, 400);
	const run = parsed.data;
	if (
		runDate.format(new Date(run.started_at)) !== run.run_on ||
		Date.parse(run.finished_at) < Date.parse(run.started_at)
	)
		return c.json({ error: "invalid_run" }, 400);
	if (
		(run.outcome === "failed" && !run.error) ||
		(run.outcome === "ok" &&
			run.readings.some(({ metrics }) =>
				Object.values(metrics).some(
					(value) =>
						typeof value !== "number" && stops.has(value.not_measured_reason),
				),
			))
	)
		return c.json({ error: "outcome_mismatch" }, 422);

	const writer = c.env.DATABASE_WRITER;
	if (!writer) return c.json(DATABASE_UNAVAILABLE, 503);
	try {
		const saved = await nextTransaction(writer.connectionString, "save", (db) =>
			saveRun(db, run),
		);
		return saved
			? c.json(saved, 201)
			: c.json({ error: "already_synced" }, 409);
	} catch (error) {
		if (error instanceof ReadingRefusal)
			return c.json({ error: error.message }, error.status);
		if (error instanceof pg.DatabaseError) {
			if (error.constraint === "measurement_after_publishing")
				return c.json({ error: "measurement_after_publishing" }, 422);
			if (error.constraint === "measurement_pkey")
				return c.json({ error: "invalid_run" }, 400);
		}
		throw error;
	}
});
