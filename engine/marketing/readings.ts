import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { refuse } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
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
const refusalStatus = {
	not_your_account: 403,
	not_linkedin: 422,
	not_published: 422,
	before_day_7: 422,
	metrics_incomplete: 422,
	already_entered: 409,
} as const;
type Day7Error = keyof typeof refusalStatus;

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
					const day7 = sql<string>`p.published_at + interval '168 hours'`;
					const post = await db
						.selectFrom("post as p")
						.innerJoin("social_account as a", "a.id", "p.social_account_id")
						.innerJoin("party as owner", "owner.id", "a.owner_party_id")
						.select(["p.platform", "p.status"])
						.select([
							asText(day7).as("taken_at"),
							sql<boolean>`${day7} <= now()`.as("mature"),
							sql<boolean>`knowledge_partner() is not null and
								(owner.id = knowledge_partner() or owner.kind = 'company')`.as(
								"can_review",
							),
						])
						.where("p.id", "=", id)
						.forNoKeyUpdate("p")
						.executeTakeFirst();
					if (!post) throw new Day7Refusal("not_linkedin");
					if (!post.can_review) throw new Day7Refusal("not_your_account");
					if (post.platform !== "linkedin")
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
				return c.json({ error: error.code }, refusalStatus[error.code]);
			if (error instanceof SaveRefusal) return refuse(c, error.refusal);
			throw error;
		}
	},
);

export async function readPerformanceWeek(
	db: Transaction<DB>,
	week: string,
	now: Date,
) {
	const {
		rows: [cohort],
	} = await sql<{
		start_on: string;
		ready: boolean;
		readings: PerformanceReading[];
	}>`
		with bounds as (
			select ${week}::date - 14 as start_on,
				(${week}::date - 14)::timestamp at time zone 'America/Chicago' as starts_at,
				(${week}::date - 7)::timestamp at time zone 'America/Chicago' as ends_at
		), readings as (
			select d.id, d.idea_id, d.platform, d.published_at,
				array_agg(d.metric order by d.metric) as metrics,
				case when count(*) = count(d.value) filter (
					where d.taken_at >= d.published_at + interval '144 hours'
				) then max(d.value) filter (where d.metric = 'views') end as views,
				sum(d.value) filter (where d.metric <> 'views') as actions
			from bounds b
			cross join lateral post_day_7(b.ends_at + interval '168 hours') d
			where b.ends_at + interval '168 hours' <= ${now.toISOString()}::timestamptz
				and d.published_at >= b.starts_at and d.published_at < b.ends_at
				and d.metric in ('views', 'reactions', 'comments', 'shares', 'saves')
			group by d.id, d.idea_id, d.platform, d.published_at
		), scoped as (
			select r.id as post_id, r.platform, r.published_at, p.format, r.metrics, r.views,
				case when r.views is not null then r.actions end as actions,
				case when s.practice_type is not null then 'practice:' || s.practice_type
					when s.practice_stage is not null then 'stage:' || s.practice_stage
					else 'market:' || s.market_id end as audience_key,
				coalesce(t.label, replace(s.practice_stage, '_', ' '), m.name) as audience
			from readings r join post p on p.id = r.id
			join idea_scope s on s.idea_id = r.idea_id
			left join practice_type t on t.slug = s.practice_type
			left join market m on m.id = s.market_id
		)
		select b.start_on::text,
			b.ends_at + interval '168 hours' <= ${now.toISOString()}::timestamptz as ready,
			coalesce((select jsonb_agg(s order by platform, audience_key, format, post_id) from scoped s), '[]') as readings
		from bounds b
	`.execute(db);
	if (!cohort) throw new Error("Day-seven cohort unavailable");
	return cohort;
}

type PerformanceReading = {
	post_id: string;
	platform: string;
	published_at: string;
	format: string;
	audience_key: string;
	audience: string;
	metrics: string[];
	views: number | null;
	actions: number | null;
};
