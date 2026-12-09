import { z } from "zod";
import {
	RADAR_BATCH_LIMIT,
	RADAR_CATEGORY_LABELS,
	RADAR_CONFIDENCE_LABELS,
	RADAR_CORRIDORS,
	RADAR_INGEST_VERSION,
	type RADAR_RECENT_VERSION,
	RADAR_SOURCES_VERSION,
	RADAR_STAGE_LABELS,
	type RadarSignalTier,
} from "./territory-radar-wire.ts";

export * from "./territory-radar-wire.ts";

function labeledValue<Labels extends Record<string, string>>(labels: Labels) {
	return z.custom<keyof Labels>(
		(value) => typeof value === "string" && Object.hasOwn(labels, value),
	);
}

const corridorSchema = z.enum(RADAR_CORRIDORS.map(({ corridor }) => corridor));
const stageSchema = labeledValue(RADAR_STAGE_LABELS);
const httpUrl = z.url({ protocol: /^https?$/ });
const signalTierSchema = z.literal([1, 2, 3, 4, 5] satisfies RadarSignalTier[]);
const marketIdSchema = z.uuid();
const sourceFields = {
	id: z.string(),
	name: z.string(),
	jurisdiction: z.string(),
	url: httpUrl,
	corridors: z.array(corridorSchema),
	signal_tier: signalTierSchema,
	default_confidence: labeledValue(RADAR_CONFIDENCE_LABELS),
};

const radarSourceSchema = z.discriminatedUnion("adapter", [
	z.strictObject({
		...sourceFields,
		adapter: z.literal("civicclerk"),
		params: z.strictObject({
			tenant: z.string().min(1),
			category_ids: z.array(z.int()),
		}),
	}),
	z.strictObject({
		...sourceFields,
		adapter: z.literal("nwfwmd-json"),
		params: z.strictObject({}),
	}),
	z.strictObject({
		...sourceFields,
		adapter: z.literal("arcgis-rest"),
		params: z.strictObject({
			layer_url: httpUrl,
			where: z.string(),
			out_fields: z.array(z.string()),
			page_size: z.int().positive(),
			cap_records: z.int().positive(),
		}),
	}),
	z.strictObject({
		...sourceFields,
		adapter: z.literal("rss"),
		params: z.strictObject({ strip_publisher: z.boolean() }),
	}),
	z.strictObject({
		...sourceFields,
		adapter: z.literal("html-index"),
		params: z.strictObject({ link_pattern: z.string() }),
	}),
	z.strictObject({
		...sourceFields,
		adapter: z.literal("shpda-http"),
		params: z.strictObject({}),
	}),
]);

export type RadarSource = z.infer<typeof radarSourceSchema>;
export type RadarAdapter = RadarSource["adapter"];

export const RADAR_ADAPTER_LABELS = {
	civicclerk: "CivicClerk",
	"nwfwmd-json": "Northwest Florida Water Management District notices",
	"arcgis-rest": "ArcGIS REST",
	rss: "RSS",
	"html-index": "Web page links",
	"shpda-http":
		"Alabama State Health Planning and Development Agency announcements",
} as const satisfies Record<RadarAdapter, string>;

export const radarSourcesSchema = z.strictObject({
	schema_version: z.literal(RADAR_SOURCES_VERSION),
	sources: z.array(radarSourceSchema),
	markets: z.array(
		z.strictObject({
			id: marketIdSchema,
			name: z.string(),
			cities: z.array(z.string()),
			county_fips: z.array(z.string()),
		}),
	),
});

export type RadarSources = z.infer<typeof radarSourcesSchema>;

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const timestamp = z.iso.datetime();
const radarIngestItemSchema = z.strictObject({
	fingerprint: sha256,
	story_key: sha256,
	source_id: z.string(),
	external_id: z.string(),
	corridor: corridorSchema,
	market_id: marketIdSchema.nullable(),
	jurisdiction: z.string(),
	category: labeledValue(RADAR_CATEGORY_LABELS),
	stage: stageSchema,
	signal_tier: signalTierSchema,
	confidence: labeledValue(RADAR_CONFIDENCE_LABELS),
	relevance: z.int().min(0).max(100),
	title: z.string().min(1).max(200),
	summary: z.string().max(1000),
	location_text: z.string().max(200).nullable(),
	source_url: httpUrl,
	source_name: z.string(),
	published_at: timestamp.nullable(),
	detected_at: timestamp,
});

export const radarIngestBatchSchema = z.strictObject({
	schema_version: z.literal(RADAR_INGEST_VERSION),
	run_key: z.uuidv4(),
	collector_version: z.string(),
	started_at: timestamp,
	finished_at: timestamp,
	sources: z.array(
		z.strictObject({
			source_id: z.string(),
			status: z.enum(["ok", "failed", "skipped"]),
			items_seen: z.int().nonnegative(),
			error_kind: z
				.enum([
					"blocked",
					"timeout",
					"shape_changed",
					"truncated",
					"http_error",
				])
				.nullable(),
		}),
	),
	items: z.array(radarIngestItemSchema).max(RADAR_BATCH_LIMIT),
});

export type RadarIngestItem = z.infer<typeof radarIngestItemSchema>;
export type RadarIngestBatch = z.infer<typeof radarIngestBatchSchema>;

export type RadarRecent = {
	schema_version: typeof RADAR_RECENT_VERSION;
	items: Pick<
		RadarIngestItem,
		"fingerprint" | "story_key" | "corridor" | "title" | "stage"
	>[];
};
