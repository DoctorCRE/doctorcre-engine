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
} from "../../shared/territory-radar.ts";
import { failureKind } from "../failure.ts";
import { nextPartnerRead, nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { stampNextSave } from "../next-save.ts";
import { SaveRefusal, type WriterEnv } from "../save.ts";
import { partnerStateSchema, saveRadarState } from "./partner-state.ts";
import {
	personalSnapshot,
	radarTimestamp,
	storedSnapshot,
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

const stopWords = new Set(
	"what whats is are the a an any new coming to in on at of for near around about there anything developments development projects project going up county city me show tell happening planned plans".split(
		" ",
	),
);
const streetForms = [
	["rd", "road"],
	["st", "street"],
	["ave", "avenue"],
	["hwy", "highway"],
	["blvd", "boulevard"],
	["dr", "drive"],
	["pkwy", "parkway"],
	["ln", "lane"],
];

function searchFilters(query: string) {
	const words = new Set(
		query
			.toLowerCase()
			.replace(/['’]/g, "")
			.match(/[\p{L}\p{N}]{2,}/gu),
	);
	return [...words]
		.filter((word) => !stopWords.has(word))
		.map((word) => {
			const forms = streetForms.find((pair) => pair.includes(word)) ?? [word];
			return sql`concat_ws(' ', i.title, i.summary, i.location_text, i.jurisdiction, i.source_name)
			ilike any(${forms.map((form) => `%${form}%`)}::text[])`;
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
		state === "active"
			? sql`s.state is distinct from 'dismissed'`
			: sql`s.state = ${state}`,
		...(corridor ? [sql`i.corridor = ${corridor}`] : []),
		...(category ? [sql`i.category = ${category}`] : []),
		...(confidence ? [sql`i.confidence = ${confidence}`] : []),
		...(before
			? [
					sql`(i.detected_at, i.id) < (${before[0]}::timestamptz, ${before[1]}::uuid)`,
				]
			: []),
		...searchFilters(q ?? ""),
	];
	const { rows } = await sql<RadarItem>`
		select i.id, i.story_key, i.source_id, i.source_name, i.source_url, i.corridor,
			i.market_id, i.jurisdiction, i.category, i.stage, i.previous_stage, i.stage_changed_at,
			i.confidence, i.signal_tier, i.relevance, i.title, i.summary, i.location_text,
			i.published_at, i.detected_at, s.state as my_state
		from territory_radar_item i
		left join territory_radar_partner_state s on s.item_id = i.id and s.user_id = ${userId}
		where ${sql.join(filters, sql` and `)}
		order by i.detected_at desc, i.id desc limit ${limit + 1}`.execute(tx);
	const items = rows.slice(0, limit).map((item) => ({
		...item,
		detected_at: radarTimestamp(item.detected_at),
		published_at: item.published_at && radarTimestamp(item.published_at),
		stage_changed_at:
			item.stage_changed_at && radarTimestamp(item.stage_changed_at),
	}));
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
			return snapshot ? personalSnapshot(tx, snapshot.payload, userId) : null;
		},
	);
	if (result === "unauthenticated")
		return c.json({ error: "unauthenticated" }, 422);
	return result ? c.json(result) : c.json({ error: "not_found" }, 404);
});
