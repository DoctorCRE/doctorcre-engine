import { z } from "zod";
import {
	RADAR_BATCH_LIMIT,
	RADAR_CATEGORY_LABELS,
	RADAR_CONFIDENCE_LABELS,
	RADAR_CORRIDORS,
	RADAR_EDITION_BRIEFS,
	RADAR_EDITION_INPUT_VERSION,
	RADAR_EDITION_VERSION,
	RADAR_INGEST_VERSION,
	type RADAR_RECENT_VERSION,
	RADAR_RUMOR_LIMIT,
	RADAR_SOURCES_VERSION,
	RADAR_STAGE_LABELS,
	type RadarCategory,
	type RadarCorridor,
	type RadarEdition,
	type RadarEditionInput,
	type RadarItem,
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
	county_fips: z
		.string()
		.regex(/^[0-9]{5}$/)
		.nullable()
		.optional(),
	zip: z
		.string()
		.regex(/^[0-9]{5}$/)
		.nullable()
		.optional(),
	parcel_id: z
		.string()
		.min(1)
		.max(80)
		.refine((value) => value === value.trim())
		.nullable()
		.optional(),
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

// DoctorCRE is not presented as a brokerage in anything the edition prints.
const prose = (max: number) =>
	z
		.string()
		.trim()
		.min(1)
		.max(max)
		.refine((text) => !/\bbrokerages?\b/i.test(text));
const cited = { item_ids: z.array(z.string().max(64)).min(1).max(12) };
const editionStory = z.strictObject({
	headline: prose(140),
	kicker: prose(120),
	corridor: corridorSchema,
	category: labeledValue(RADAR_CATEGORY_LABELS),
	writeup: prose(1200),
	why_it_matters: prose(400),
	...cited,
});

export const radarEditionSchema = z.strictObject({
	masthead: prose(80),
	editors_note: prose(600),
	lead_story: editionStory.nullable(),
	briefs: z.array(editionStory).max(RADAR_EDITION_BRIEFS),
	corridor_dispatches: z
		.array(
			z.strictObject({
				corridor: corridorSchema,
				headline: prose(140),
				writeup: prose(1200),
				...cited,
			}),
		)
		.max(RADAR_CORRIDORS.length),
	rumor_mill: z
		.array(
			z.strictObject({
				headline: prose(140),
				corridor: corridorSchema,
				writeup: prose(600),
				...cited,
			}),
		)
		.max(RADAR_RUMOR_LIMIT),
	composed_by: z.enum(["editorial", "fallback"]),
	composed_at: timestamp,
}) satisfies z.ZodType<RadarEdition>;

export const radarEditionPostSchema = z.strictObject({
	schema_version: z.literal(RADAR_EDITION_VERSION),
	week_of: z.iso.date(),
	edition: radarEditionSchema,
});

export const radarEditionInputSchema = z.strictObject({
	schema_version: z.literal(RADAR_EDITION_INPUT_VERSION),
	week_of: z.iso.date(),
	items: z.array(
		radarIngestItemSchema
			.pick({
				story_key: true,
				corridor: true,
				category: true,
				stage: true,
				confidence: true,
				relevance: true,
				title: true,
				summary: true,
				source_name: true,
				published_at: true,
			})
			.extend({ id: z.uuid(), previous_stage: stageSchema.nullable() }),
	),
}) satisfies z.ZodType<RadarEditionInput>;

export type RadarEditionSignal = Pick<
	RadarItem,
	"id" | "corridor" | "category" | "confidence"
>;

/**
 * Keeps a story only when every signal it cites is in the week and shares its corridor and kind; rumors support
 * only the Rumor Mill. A story with one unsupported citation is dropped whole, since its prose may rest on it.
 * Null when a week with signals is left without a story, or when every story the edition wrote was dropped.
 */
export function groundEdition(
	edition: RadarEdition,
	signals: readonly RadarEditionSignal[],
): { edition: RadarEdition; dropped: number } | null {
	const known = new Map(signals.map((signal) => [signal.id, signal]));
	let dropped = 0;
	const ground = <
		Story extends {
			item_ids: string[];
			corridor: RadarCorridor;
			category?: RadarCategory;
		},
	>(
		stories: Story[],
		section: "news" | "rumor",
	) =>
		stories.flatMap((story) => {
			const item_ids = [...new Set(story.item_ids)];
			const supported = item_ids.every((id) => {
				const signal = known.get(id);
				return (
					signal?.corridor === story.corridor &&
					(section === "rumor" || signal.confidence !== "rumor") &&
					(!story.category || signal.category === story.category)
				);
			});
			if (supported) return [{ ...story, item_ids }];
			dropped += item_ids.length;
			return [];
		});
	const grounded = {
		...edition,
		lead_story:
			ground(edition.lead_story ? [edition.lead_story] : [], "news")[0] ?? null,
		briefs: ground(edition.briefs, "news"),
		corridor_dispatches: ground(edition.corridor_dispatches, "news"),
		rumor_mill: ground(edition.rumor_mill, "rumor"),
	};
	const stories = (entry: RadarEdition) =>
		Number(entry.lead_story !== null) +
		entry.briefs.length +
		entry.corridor_dispatches.length +
		entry.rumor_mill.length;
	return stories(grounded) === 0 && (known.size > 0 || stories(edition) > 0)
		? null
		: { edition: grounded, dropped };
}
