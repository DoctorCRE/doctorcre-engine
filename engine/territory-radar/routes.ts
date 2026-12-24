import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	RADAR_CATEGORY_LABELS,
	RADAR_CONFIDENCE_LABELS,
	RADAR_CORRIDORS,
	RADAR_FEED_VERSION,
	type RadarFeed,
	type RadarItem,
	type RadarSourceIssue,
	type RadarWeeks,
} from "../../shared/territory-radar.ts";
import { failureKind } from "../failure.ts";
import { nextPartnerRead, nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { stampNextSave } from "../next-save.ts";
import { SaveRefusal, type WriterEnv } from "../save.ts";
import { radarSearchTerms } from "./doc-tool.ts";
import {
	type MatchInputs,
	radarMatchInputs,
	radarStoryReads,
} from "./match-read.ts";
import { activeRadar } from "./noise.ts";
import { partnerStateSchema, saveRadarState } from "./partner-state.ts";
import {
	personalSnapshot,
	radarTimestamp,
	storedSnapshot,
	storedWeeks,
} from "./snapshot.ts";

export const territoryRadar = new Hono<WriterEnv>();
const uuid = z.uuid().transform((value) => value.toLowerCase());

const cursor = z
	.string()
	.transform((value) => value.split("|"))
	.pipe(z.tuple([z.iso.datetime(), uuid]));
const feedQuery = z.strictObject({
	corridor: z.enum(RADAR_CORRIDORS.map(({ corridor }) => corridor)).optional(),
	category: z.enum(Object.keys(RADAR_CATEGORY_LABELS)).optional(),
	confidence: z.enum(Object.keys(RADAR_CONFIDENCE_LABELS)).optional(),
	state: z.union([partnerStateSchema, z.literal("active")]).default("active"),
	q: z.string().optional(),
	before: cursor.optional(),
	limit: z
		.string()
		.regex(/^\d+$/)
		.transform(Number)
		.pipe(z.int().min(1).max(100))
		.default(50),
});
const snapshotQuery = z.strictObject({
	week_of: z.iso
		.date()
		.refine((value) => new Date(`${value}T00:00:00Z`).getUTCDay() === 1)
		.optional(),
});
const stateBody = z.strictObject({ state: partnerStateSchema.nullable() });

territoryRadar.use("/territory-radar/*", async (c, next) => {
	c.header("Cache-Control", "private, no-store");
	if (!c.get("partner")) return c.json({ error: "unauthenticated" }, 422);
	await next();
});

territoryRadar.onError((error, c) => {
	if (
		error instanceof SaveRefusal &&
		error.refusal.error === "actor_not_provisioned"
	)
		return c.json({ error: "unauthenticated" }, 422);
	console.warn("Territory Radar partner request failed:", failureKind(error));
	return c.json({ error: "database_unavailable" }, 503);
});

function searchFilters(query: string) {
	return radarSearchTerms({ query }).map((forms) => {
		const patterns = forms.map((form) => `%${form}%`);
		return sql`concat_ws(' ', i.title, i.summary, i.location_text, i.jurisdiction, i.source_name)
			ilike any(${patterns}::text[])`;
	});
}

async function feed(
	tx: Transaction<DB>,
	userId: string,
	{
		corridor,
		category,
		confidence,
		state,
		q,
		before,
		limit,
	}: z.infer<typeof feedQuery>,
): Promise<RadarFeed> {
	const filters = [
		...(corridor ? [sql`i.corridor = ${corridor}`] : []),
		...(category ? [sql`i.category = ${category}`] : []),
		...(confidence ? [sql`i.confidence = ${confidence}`] : []),
		...searchFilters(q ?? ""),
	];
	const {
		rows: [result],
	} = await sql<MatchInputs & { items: RadarItem[] }>`
		with eligible as not materialized (
			select * from territory_radar_item i where ${activeRadar}
		), selected_story as (
			select distinct i.story_key from eligible i
			${filters.length ? sql`where ${sql.join(filters, sql` and `)}` : sql``}
		), page as (
			select i.id, i.story_key, i.source_id, i.source_name, i.source_url, i.corridor,
				i.market_id, i.jurisdiction, i.category, i.stage, i.previous_stage, i.stage_changed_at,
				i.confidence, i.signal_tier, i.relevance, i.title, i.summary, i.location_text,
				i.published_at, i.detected_at, s.state as my_state,
				array(select id from eligible where story_key = story.story_key and id <> i.id) as source_item_ids
			from selected_story story
			cross join lateral (
				select * from eligible where story_key = story.story_key
				order by detected_at, id limit 1
			) i
			left join lateral (
				select s.state from territory_radar_partner_state s join territory_radar_item item on item.id = s.item_id
				where s.user_id = ${userId} and item.story_key = story.story_key
				order by s.updated_at desc, s.item_id limit 1
			) s on true
			where ${state === "active" ? sql`s.state is distinct from 'dismissed'` : sql`s.state = ${state}`}
				${before ? sql`and (i.detected_at, i.id) < (${before[0]}::timestamptz, ${before[1]}::uuid)` : sql``}
			order by i.detected_at desc, i.id desc limit ${limit + 1}
		), radar_scope as (
			select i.* from eligible i join page using (story_key)
			where page.my_state is distinct from 'dismissed'
		)
		select (select coalesce(jsonb_agg(page order by detected_at desc, id desc), '[]') from page) as items,
			${radarMatchInputs}`.execute(tx);
	const rows = result?.items ?? [];
	const matches = result ? radarStoryReads(result) : new Map();
	const items = rows.slice(0, limit).map((item) => {
		const story = matches.get(item.id);
		return {
			...item,
			stage: story?.withdrawn ? ("withdrawn" as const) : item.stage,
			live_matches: story?.live_matches,
			detected_at: radarTimestamp(item.detected_at),
			published_at: item.published_at && radarTimestamp(item.published_at),
			stage_changed_at:
				item.stage_changed_at && radarTimestamp(item.stage_changed_at),
		};
	});
	const last = items.at(-1);
	const health = await tx
		.with("latest_radar_run", (db) =>
			db
				.selectFrom("territory_radar_run")
				.select(["id", "finished_at"])
				.orderBy("finished_at", "desc")
				.orderBy("id", "desc")
				.limit(1),
		)
		.selectFrom("territory_radar_source")
		.where("enabled", "=", true)
		.select([
			sql<number>`count(*)::int`.as("enabled"),
			sql<number>`count(*) filter (where last_run_id = (select id from latest_radar_run) and last_status = 'ok')::int`.as(
				"ok_last_run",
			),
			sql<number>`count(*) filter (where last_run_id = (select id from latest_radar_run) and last_status = 'failed')::int`.as(
				"failed_last_run",
			),
			sql<string | null>`(select finished_at from latest_radar_run)`.as(
				"last_run_finished_at",
			),
		])
		.executeTakeFirstOrThrow();
	return {
		schema_version: RADAR_FEED_VERSION,
		items,
		next_before:
			rows.length > limit && last ? `${last.detected_at}|${last.id}` : null,
		sources: {
			...health,
			last_run_finished_at:
				health.last_run_finished_at &&
				radarTimestamp(health.last_run_finished_at),
		},
	};
}

/** Enabled sources the latest run failed or never reached, matching the feed's health counts. */
async function sourceIssues(tx: Transaction<DB>): Promise<RadarSourceIssue[]> {
	const { rows } = await sql<RadarSourceIssue>`
		with latest_run as (
			select id from territory_radar_run order by finished_at desc, id desc limit 1
		)
		select s.name, s.jurisdiction, s.last_ok_at,
			case when f.failed then 'failed' else 'not_run' end as last_status,
			case when f.failed then s.last_error_kind end as last_error_kind
		from territory_radar_source s
		left join latest_run r on r.id = s.last_run_id
		cross join lateral (select r.id is not null and s.last_status = 'failed' as failed) f
		where s.enabled and (r.id is null or s.last_status is distinct from 'ok')
		order by f.failed desc, s.jurisdiction nulls last, s.name`.execute(tx);
	return rows.map((row) => ({
		...row,
		last_ok_at: row.last_ok_at && radarTimestamp(row.last_ok_at),
	}));
}

territoryRadar.get("/territory-radar", async (c) => {
	const query = feedQuery.safeParse(c.req.query());
	if (!query.success) return c.json({ error: "invalid_query" }, 400);
	const connection = c.env.DATABASE?.connectionString;
	if (!connection) return c.json({ error: "database_unavailable" }, 503);
	const result = await nextPartnerRead(
		connection,
		c.get("partner").slug,
		(tx, userId) =>
			userId ? feed(tx, userId, query.data) : Promise.resolve(null),
	);
	return result ? c.json(result) : c.json({ error: "unauthenticated" }, 422);
});

territoryRadar.post("/territory-radar/items/:id/state", async (c) => {
	const id = uuid.safeParse(c.req.param("id"));
	if (!id.success) return c.json({ error: "not_found" }, 404);
	const body = stateBody.safeParse(await c.req.json().catch(() => undefined));
	if (!body.success) return c.json({ error: "invalid_state" }, 400);
	const writer = c.env.DATABASE_WRITER?.connectionString;
	if (!writer) return c.json({ error: "database_unavailable" }, 503);
	const result = await nextTransaction(writer, "save", async (tx) => {
		await stampNextSave(tx, { user: c.get("partner").slug });
		return saveRadarState(tx, id.data, body.data.state);
	});
	return result ? c.json(result) : c.json({ error: "not_found" }, 404);
});

territoryRadar.get("/territory-radar/snapshot", async (c) => {
	const query = snapshotQuery.safeParse(c.req.query());
	if (!query.success) return c.json({ error: "invalid_query" }, 400);
	const connection = c.env.DATABASE?.connectionString;
	if (!connection) return c.json({ error: "database_unavailable" }, 503);
	const result = await nextPartnerRead(
		connection,
		c.get("partner").slug,
		async (tx, userId) => {
			if (!userId) return "unauthenticated";
			const snapshot = await storedSnapshot(tx, query.data.week_of);
			return snapshot
				? {
						...(await personalSnapshot(tx, snapshot.payload, userId)),
						source_issues: await sourceIssues(tx),
					}
				: null;
		},
	);
	if (result === "unauthenticated")
		return c.json({ error: "unauthenticated" }, 422);
	return result ? c.json(result) : c.json({ error: "not_found" }, 404);
});

territoryRadar.get("/territory-radar/weeks", async (c) => {
	const connection = c.env.DATABASE?.connectionString;
	if (!connection) return c.json({ error: "database_unavailable" }, 503);
	const result = await nextPartnerRead(
		connection,
		c.get("partner").slug,
		async (tx, userId): Promise<RadarWeeks | null> =>
			userId ? { weeks: await storedWeeks(tx, userId) } : null,
	);
	return result ? c.json(result) : c.json({ error: "unauthenticated" }, 422);
});
