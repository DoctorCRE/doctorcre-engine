import { z } from "zod";

export const RADAR_CORRIDORS = [
	{ corridor: "pensacola", label: "Pensacola · Escambia", group: "core" },
	{
		corridor: "santa-rosa",
		label: "Pace · Milton · Gulf Breeze · Navarre",
		group: "core",
	},
	{
		corridor: "okaloosa",
		label: "Fort Walton Beach · Destin · Niceville · Crestview",
		group: "core",
	},
	{
		corridor: "south-walton",
		label: "Miramar Beach · 30A · Freeport",
		group: "core",
	},
	{
		corridor: "bay",
		label: "Panama City · Panama City Beach",
		group: "core",
	},
	{
		corridor: "eastern-shore",
		label: "Eastern Shore · Daphne · Fairhope · Spanish Fort",
		group: "core",
	},
	{
		corridor: "south-baldwin",
		label: "Orange Beach · Gulf Shores · Foley",
		group: "core",
	},
	{ corridor: "mobile", label: "Mobile", group: "core" },
	{ corridor: "tallahassee", label: "Tallahassee · Leon", group: "extended" },
	{ corridor: "dothan", label: "Dothan · Houston County", group: "extended" },
] as const;

type RadarCorridorDisplay = (typeof RADAR_CORRIDORS)[number];
export type RadarCorridor = RadarCorridorDisplay["corridor"];

export const RADAR_CATEGORY_LABELS = {
	medical: "Medical",
	mixed_use: "Mixed use",
	restaurant: "Restaurant",
	retail: "Retail",
	hospitality: "Hospitality",
	multifamily: "Housing",
	industrial: "Industrial",
	office: "Office",
	infrastructure: "Roads and utilities",
	land_sale: "Land sale",
	other: "Other",
} as const;

export const RADAR_STAGE_LABELS = {
	rumored: "Rumored",
	announced: "Announced",
	pre_application: "Early look",
	filed: "Filed",
	hearing_scheduled: "Hearing set",
	approved: "Approved",
	permitted: "Permitted",
	under_construction: "Under construction",
	land_sold: "Land sold",
	withdrawn: "Withdrawn or denied",
} as const;

export const RADAR_CONFIDENCE_LABELS = {
	official: "Official",
	reported: "Reported",
	rumor: "Rumor",
} as const;

export const RADAR_SIGNAL_TIER_LABELS = {
	1: "Agendas and review committees",
	2: "Regulatory and health filings",
	3: "Land and entity records",
	4: "Local news and EDCs",
	5: "Firms and health-system news",
} as const;

export const RADAR_PARTNER_STATE_LABELS = {
	watching: "Watching",
	pinned: "Pinned",
	dismissed: "Dismissed",
} as const;

export type RadarCategory = keyof typeof RADAR_CATEGORY_LABELS;
export type RadarStage = keyof typeof RADAR_STAGE_LABELS;
export type RadarConfidence = keyof typeof RADAR_CONFIDENCE_LABELS;
export type RadarSignalTier = keyof typeof RADAR_SIGNAL_TIER_LABELS;
export type RadarPartnerState = keyof typeof RADAR_PARTNER_STATE_LABELS;

export const RADAR_SOURCES_VERSION = "territory-radar-sources.v1";
export const RADAR_RECENT_VERSION = "territory-radar-recent.v1";
export const RADAR_INGEST_VERSION = "territory-radar-ingest.v1";
export const RADAR_RECEIPT_VERSION = "territory-radar-receipt.v1";
export const RADAR_FEED_VERSION = "territory-radar-feed.v1";
export const RADAR_SNAPSHOT_VERSION = "territory-radar-snapshot.v1";

export const RADAR_TOP_PICKS = 5;
export const RADAR_CORRIDOR_LIMIT = 8;
export const RADAR_RUMOR_LIMIT = 5;
export const RADAR_BATCH_LIMIT = 2000;
export const RADAR_SEND_FROM = "06:30";
export const RADAR_SEND_UNTIL = "12:00";
export const RADAR_COLLECTOR_STALE_HOURS = 36;
export const RADAR_APP_PATH = "/territory-radar";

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

export type RadarReceipt = {
	schema_version: typeof RADAR_RECEIPT_VERSION;
	run_id: string;
	items_new: number;
	items_updated: number;
	stage_changes: number;
	replayed: boolean;
};

export type RadarStateRequest = { state: RadarPartnerState | null };

export type RadarStateResponse = RadarStateRequest & {
	item_id: string;
	updated_at: string | null;
};

export type RadarItem = Omit<RadarIngestItem, "fingerprint" | "external_id"> & {
	id: string;
	previous_stage: RadarStage | null;
	stage_changed_at: string | null;
	my_state: RadarPartnerState | null;
};

export type RadarFeed = {
	schema_version: typeof RADAR_FEED_VERSION;
	items: RadarItem[];
	next_before: string | null;
	sources: {
		enabled: number;
		ok_last_run: number;
		failed_last_run: number;
		last_run_finished_at: string | null;
	};
};

export type RadarCard = Pick<
	RadarItem,
	| "title"
	| "summary"
	| "corridor"
	| "category"
	| "stage"
	| "previous_stage"
	| "confidence"
	| "signal_tier"
	| "relevance"
	| "source_name"
	| "source_url"
	| "published_at"
	| "my_state"
> & {
	item_id: string;
	corroborations: number;
};

export type RadarSnapshot = {
	schema_version: typeof RADAR_SNAPSHOT_VERSION;
	week_of: string;
	window: { from: string; to: string };
	collector: { last_run_finished_at: string | null; missing: boolean };
	top: RadarCard[];
	corridors: (RadarCorridorDisplay & { items: RadarCard[]; more: number })[];
	rumor_watch: RadarCard[];
	counts: { stories: number; items: number; stage_changes: number };
};
