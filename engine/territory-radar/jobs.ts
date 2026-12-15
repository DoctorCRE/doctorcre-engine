import { createHash } from "node:crypto";
import { Hono } from "hono";
import { sql } from "kysely";
import {
	RADAR_RECENT_VERSION,
	RADAR_SOURCES_VERSION,
	type RadarRecent,
	radarEditionPostSchema,
	radarIngestBatchSchema,
	radarSourcesSchema,
} from "../../shared/territory-radar.ts";
import { failureKind } from "../failure.ts";
import { nextTransaction } from "../next-connection.ts";
import { runNextSave, stampNextSave } from "../next-save.ts";
import { SaveRefusal, type WriterEnv } from "../save.ts";
import { RadarIngestRefusal, saveRadarBatch } from "./ingest.ts";
import { activeRadar } from "./noise.ts";
import { editionInput, saveEdition } from "./snapshot.ts";

export const territoryRadarJobs = new Hono<WriterEnv>();
const job = "territory_radar";

territoryRadarJobs.use("/territory-radar/*", async (c, next) => {
	if (c.req.header("Engine-Job")?.trim() !== job)
		return c.json({ error: "unknown_job" }, 403);
	await next();
});

territoryRadarJobs.onError((error, c) => {
	console.warn("Territory Radar collector job failed:", failureKind(error));
	return c.json({ error: "database_unavailable" }, 503);
});

territoryRadarJobs.get("/territory-radar/sources", async (c) => {
	const connection = c.env.DATABASE_WRITER?.connectionString;
	if (!connection) return c.json({ error: "database_unavailable" }, 503);
	const registry = await nextTransaction(connection, "job", async (tx) => {
		const {
			rows: [registry],
		} = await sql<{ sources: unknown; markets: unknown }>`
			select
				(select jsonb_agg(source order by source.id) from (
					select id, name, jurisdiction, adapter, url, params, corridors, signal_tier, default_confidence
					from territory_radar_source where enabled
				) source) as sources,
				(select jsonb_agg(market order by market.name, market.id) from (
					select m.id, m.name,
						array(select city from market_city where market_id = m.id order by city) as cities,
						array(select county_fips::text from market_county where market_id = m.id order by county_fips) as county_fips
					from market m
				) market) as markets`.execute(tx);
		return radarSourcesSchema.parse({
			schema_version: RADAR_SOURCES_VERSION,
			sources: registry?.sources ?? [],
			markets: registry?.markets ?? [],
		});
	});
	return c.json(registry);
});

territoryRadarJobs.get("/territory-radar/recent", async (c) => {
	const connection = c.env.DATABASE_WRITER?.connectionString;
	if (!connection) return c.json({ error: "database_unavailable" }, 503);
	const { rows: items } = await nextTransaction(connection, "job", (tx) =>
		sql<RadarRecent["items"][number]>`
			select fingerprint, story_key, corridor, title, stage from territory_radar_item i
			where ${activeRadar} and detected_at between now() - interval '45 days' and now()
			order by detected_at desc, id desc limit 5000`.execute(tx),
	);
	return c.json({
		schema_version: RADAR_RECENT_VERSION,
		items,
	} satisfies RadarRecent);
});

territoryRadarJobs.post("/territory-radar/ingest", async (c) => {
	const body = await c.req.text();
	let value: unknown;
	try {
		value = JSON.parse(body);
	} catch {
		return c.json({ error: "invalid_batch" }, 400);
	}
	const batch = radarIngestBatchSchema.safeParse(value);
	if (!batch.success) return c.json({ error: "invalid_batch" }, 400);
	const writer = c.env.DATABASE_WRITER?.connectionString;
	if (!writer) return c.json({ error: "database_unavailable" }, 503);
	const requestHash = createHash("sha256").update(body).digest("hex");
	try {
		const receipt = await runNextSave(
			writer,
			{
				stamp: { job },
				verb: "territory-radar-ingest",
				args: {
					idempotency_key: batch.data.run_key,
					request_hash: requestHash,
				},
			},
			(tx) => saveRadarBatch(tx, batch.data, requestHash),
		);
		return c.json({ replayed: false, ...receipt });
	} catch (error) {
		if (error instanceof RadarIngestRefusal)
			return c.json({ error: error.code }, 422);
		if (error instanceof SaveRefusal && error.refusal.error === "key_reuse")
			return c.json({ error: "run_conflict" }, 409);
		throw error;
	}
});

territoryRadarJobs.get("/territory-radar/edition", async (c) => {
	const connection = c.env.DATABASE_WRITER?.connectionString;
	if (!connection) return c.json({ error: "database_unavailable" }, 503);
	const input = await nextTransaction(connection, "job", (tx) =>
		editionInput(tx, new Date()),
	);
	return input ? c.json(input) : c.json({ error: "not_found" }, 404);
});

territoryRadarJobs.post("/territory-radar/edition", async (c) => {
	const body = radarEditionPostSchema.safeParse(
		await c.req.json().catch(() => undefined),
	);
	if (!body.success) return c.json({ error: "invalid_edition" }, 400);
	const writer = c.env.DATABASE_WRITER?.connectionString;
	if (!writer) return c.json({ error: "database_unavailable" }, 503);
	const result = await nextTransaction(writer, "save", async (tx) => {
		await stampNextSave(tx, { job });
		return saveEdition(tx, body.data, new Date());
	});
	if ("error" in result)
		return c.json(result, result.error === "edition_closed" ? 409 : 422);
	return c.json(result);
});
