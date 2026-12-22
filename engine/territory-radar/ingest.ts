import { sql, type Transaction } from "kysely";
import {
	RADAR_RECEIPT_VERSION,
	type RadarIngestBatch,
	type RadarIngestItem,
	type RadarReceipt,
	type RadarStage,
} from "../../shared/territory-radar.ts";
import type { DB } from "../next-database.d.ts";
import { developmentStage } from "./matches.ts";
import { hasDevelopmentEvidence } from "./noise.ts";
import { linkPracticeRadarSignals } from "./practice-signals.ts";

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
			batch.items
				.filter((item) =>
					hasDevelopmentEvidence({ ...item, detected_at: finished_at }),
				)
				.reverse()
				.map((item) => [item.fingerprint, item]),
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

type StoryIdentity = Pick<
	RadarIngestItem,
	| "fingerprint"
	| "story_key"
	| "corridor"
	| "source_id"
	| "external_id"
	| "title"
	| "summary"
>;

function permitReferences(item: StoryIdentity) {
	const mentions = [
		...`${item.title}
${item.summary}`.matchAll(
			/\b(?:permit|application)(?:\s+(?:no\.?|number))?\s*[:#]?\s*([a-z0-9]+(?:[-/][a-z0-9]+)+|\d{5,})\b/gi,
		),
	].flatMap(([, number]) => (number ? [number] : []));
	if (item.source_id === "nwfwmd-notices-of-receipt")
		mentions.push(item.external_id);
	return mentions
		.filter((value) => /\d/.test(value))
		.map(
			(value) => `${item.corridor}:${value.toLowerCase().replaceAll("/", "-")}`,
		);
}

async function unifyStoryKeys(
	tx: Transaction<DB>,
	items: RadarIngestItem[],
	stored: StoryIdentity[],
) {
	const parents = new Map<string, string>();
	const root = (key: string): string => {
		while (parents.has(key)) {
			const parent = parents.get(key);
			if (!parent) break;
			key = parent;
		}
		return key;
	};
	const fingerprints = new Map<string, string>();
	const permits = new Map<string, string>();
	for (const item of [...stored, ...items]) {
		const prior = fingerprints.get(item.fingerprint);
		const references = permitReferences(item);
		const related = [
			prior,
			...references.map((permit) => permits.get(permit)),
		].filter((key) => key !== undefined);
		const canonical = root(related[0] ?? item.story_key);
		for (const key of [item.story_key, ...related]) {
			const other = root(key);
			if (other !== canonical) parents.set(other, canonical);
		}
		fingerprints.set(item.fingerprint, canonical);
		for (const reference of references) permits.set(reference, canonical);
	}
	const aliases = [...new Set(stored.map(({ story_key }) => story_key))]
		.map((key) => ({ key, canonical: root(key) }))
		.filter(({ key, canonical }) => key !== canonical);
	if (aliases.length)
		await sql`
		update territory_radar_item i set story_key = aliases.canonical
		from jsonb_to_recordset(${JSON.stringify(aliases)}::jsonb) as aliases(key text, canonical text)
		where i.story_key = aliases.key`.execute(tx);
	return items.map((item) => ({ ...item, story_key: root(item.story_key) }));
}

async function saveItems(
	tx: Transaction<DB>,
	items: RadarIngestBatch["items"],
	runId: string,
	finishedAt: string,
) {
	const counts = { items_new: 0, items_updated: 0, stage_changes: 0 };
	if (!items.length) return counts;
	const references = [...new Set(items.flatMap(permitReferences))].map(
		(reference) => {
			const [corridor, number] = reference.split(":");
			return { corridor, number };
		},
	);
	type PriorItem = StoryIdentity &
		StoredStage & { stage_changed_at: string | null };
	const {
		rows: [stored],
	} = await sql<{ items: PriorItem[] | null }>`
		select jsonb_agg(candidate order by detected_at, id) as items from (
			select id, fingerprint, story_key, corridor, source_id, external_id, title, summary,
				stage, previous_stage, stage_changed_at, detected_at
			from territory_radar_item i
			where fingerprint = any(${items.map(({ fingerprint }) => fingerprint)}::text[])
				or exists (
					select from jsonb_to_recordset(${JSON.stringify(references)}::jsonb) as ref(corridor text, number text)
					where i.corridor = ref.corridor
						and strpos(replace(lower(concat_ws(' ', i.title, i.summary, i.external_id)), '/', '-'), ref.number) > 0
				)
		) candidate`.execute(tx);
	const rows = stored?.items ?? [];
	const known = await unifyStoryKeys(tx, items, rows);
	const prior = new Map(rows.map((row) => [row.fingerprint, row]));
	await tx
		.insertInto("territory_radar_item")
		.values(
			known.map(({ fingerprint, source_id, external_id, ...signal }) => {
				const stored = prior.get(fingerprint) ?? null;
				const transition = stageTransition({
					stored,
					incoming: developmentStage(signal),
				});
				counts.items_new += Number(!stored);
				counts.items_updated += Number(Boolean(stored));
				counts.stage_changes += Number(transition.changed);
				return {
					fingerprint,
					source_id,
					external_id,
					...signal,
					county_fips: signal.county_fips ?? null,
					zip: signal.zip ?? null,
					parcel_id: signal.parcel_id ?? null,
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
			key.column("fingerprint").doUpdateSet(({ ref, fn }) => {
				const county_fips = fn.coalesce(
					"excluded.county_fips",
					"territory_radar_item.county_fips",
				);
				const zip = fn.coalesce("excluded.zip", "territory_radar_item.zip");
				const parcel_id = fn.coalesce(
					"excluded.parcel_id",
					"territory_radar_item.parcel_id",
				);
				return {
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
					county_fips,
					zip,
					parcel_id,
					source_url: ref("excluded.source_url"),
					source_name: ref("excluded.source_name"),
					published_at: ref("excluded.published_at"),
					updated_at: sql<string>`case when (
					territory_radar_item.title, territory_radar_item.summary, territory_radar_item.location_text,
					territory_radar_item.stage, territory_radar_item.confidence, territory_radar_item.source_url,
					territory_radar_item.source_name, territory_radar_item.published_at,
					territory_radar_item.county_fips, territory_radar_item.zip, territory_radar_item.parcel_id
				) is distinct from (
					excluded.title, excluded.summary, excluded.location_text, excluded.stage, excluded.confidence,
					excluded.source_url, excluded.source_name, excluded.published_at,
					${county_fips}, ${zip}, ${parcel_id}
				) then excluded.updated_at else territory_radar_item.updated_at end`,
				};
			}),
		)
		.execute();
	await linkPracticeRadarSignals(tx, known);
	return counts;
}
