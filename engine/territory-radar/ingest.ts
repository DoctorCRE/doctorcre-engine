import { sql, type Transaction } from "kysely";
import {
	RADAR_RECEIPT_VERSION,
	type RadarIngestBatch,
	type RadarReceipt,
	type RadarStage,
} from "../../shared/territory-radar.ts";
import type { DB } from "../next-database.d.ts";

type StoredStage = { stage: RadarStage; previous_stage: RadarStage | null };

export function stageTransition({
	stored,
	incoming,
}: {
	stored: StoredStage | null;
	incoming: RadarStage;
}) {
	const changed = stored !== null && stored.stage !== incoming;
	return {
		stage: incoming,
		previous_stage: changed ? stored.stage : (stored?.previous_stage ?? null),
		changed,
	};
}

export class RadarIngestRefusal extends Error {
	readonly code: "unknown_source" | "unknown_market";

	constructor(code: RadarIngestRefusal["code"]) {
		super(code);
		this.code = code;
	}
}

async function validateRegistry(
	tx: Transaction<DB>,
	{ sources, items }: RadarIngestBatch,
) {
	const sourceIds = [
		...new Set([...sources, ...items].map(({ source_id }) => source_id)),
	];
	const { rows: enabled } = await sql`
		select id from territory_radar_source where enabled and id = any(${sourceIds}::text[])`.execute(
		tx,
	);
	if (enabled.length !== sourceIds.length)
		throw new RadarIngestRefusal("unknown_source");

	const marketIds = [
		...new Set(
			items.flatMap(({ market_id }) =>
				market_id ? [market_id.toLowerCase()] : [],
			),
		),
	];
	const { rows: markets } = await sql`
		select id from market where id = any(${marketIds}::uuid[])`.execute(tx);
	if (markets.length !== marketIds.length)
		throw new RadarIngestRefusal("unknown_market");
}

export async function saveRadarBatch(
	tx: Transaction<DB>,
	batch: RadarIngestBatch,
	requestHash: string,
) {
	// Keep each run's stage comparison and receipt counts consistent with concurrent posts.
	await sql`select pg_advisory_xact_lock(hashtextextended('territory_radar ingest', 0))`.execute(
		tx,
	);
	await validateRegistry(tx, batch);
	const { run_key, collector_version, started_at, finished_at } = batch;
	const { id: run_id } = await tx
		.insertInto("territory_radar_run")
		.values({
			run_key,
			collector_version,
			started_at,
			finished_at,
			received_at: sql`default`,
			request_hash: requestHash,
			items_received: batch.items.length,
		})
		.returning("id")
		.executeTakeFirstOrThrow();
	const items = [
		...new Map(
			batch.items.toReversed().map((item) => [item.fingerprint, item]),
		).values(),
	];
	const counts = await saveItems(tx, items, run_id, finished_at);
	await sql`
		update territory_radar_source s set
			last_run_id = ${run_id}, last_status = report.status,
			last_error_kind = report.error_kind, items_last_run = report.items_seen,
			last_ok_at = case when report.status = 'ok' then ${finished_at}::timestamptz else s.last_ok_at end
		from jsonb_to_recordset(${JSON.stringify([
			...new Map(
				batch.sources.map((source) => [source.source_id, source]),
			).values(),
		])}::jsonb)
			as report(source_id text, status text, error_kind text, items_seen integer)
		where s.id = report.source_id`.execute(tx);
	return {
		schema_version: RADAR_RECEIPT_VERSION,
		run_id,
		...counts,
	} satisfies Omit<RadarReceipt, "replayed">;
}

async function saveItems(
	tx: Transaction<DB>,
	items: RadarIngestBatch["items"],
	runId: string,
	finishedAt: string,
) {
	const counts = { items_new: 0, items_updated: 0, stage_changes: 0 };
	if (!items.length) return counts;
	const { rows } = await sql<
		StoredStage & { fingerprint: string; stage_changed_at: string | null }
	>`
		select fingerprint, stage, previous_stage, stage_changed_at from territory_radar_item
		where fingerprint = any(${items.map(({ fingerprint }) => fingerprint)}::text[])`.execute(
		tx,
	);
	const prior = new Map(rows.map((row) => [row.fingerprint, row]));
	await tx
		.insertInto("territory_radar_item")
		.values(
			items.map(({ fingerprint, source_id, external_id, ...signal }) => {
				const stored = prior.get(fingerprint) ?? null;
				const transition = stageTransition({ stored, incoming: signal.stage });
				counts.items_new += Number(!stored);
				counts.items_updated += Number(Boolean(stored));
				counts.stage_changes += Number(transition.changed);
				return {
					fingerprint,
					source_id,
					external_id,
					...signal,
					first_run_id: runId,
					last_run_id: runId,
					updated_at: finishedAt,
					stage: transition.stage,
					previous_stage: transition.previous_stage,
					stage_changed_at: transition.changed
						? finishedAt
						: (stored?.stage_changed_at ?? null),
				};
			}),
		)
		.onConflict((key) =>
			key.column("fingerprint").doUpdateSet(({ ref }) => ({
				story_key: ref("excluded.story_key"),
				last_run_id: ref("excluded.last_run_id"),
				corridor: ref("excluded.corridor"),
				market_id: ref("excluded.market_id"),
				jurisdiction: ref("excluded.jurisdiction"),
				category: ref("excluded.category"),
				stage: ref("excluded.stage"),
				previous_stage: ref("excluded.previous_stage"),
				stage_changed_at: ref("excluded.stage_changed_at"),
				signal_tier: ref("excluded.signal_tier"),
				confidence: ref("excluded.confidence"),
				relevance: ref("excluded.relevance"),
				title: ref("excluded.title"),
				summary: ref("excluded.summary"),
				location_text: ref("excluded.location_text"),
				source_url: ref("excluded.source_url"),
				source_name: ref("excluded.source_name"),
				published_at: ref("excluded.published_at"),
				updated_at: ref("excluded.updated_at"),
			})),
		)
		.execute();
	return counts;
}
