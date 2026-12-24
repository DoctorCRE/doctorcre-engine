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

export type RadarCorridorDisplay = (typeof RADAR_CORRIDORS)[number];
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
export const RADAR_EDITION_VERSION = "territory-radar-edition.v1";
export const RADAR_EDITION_INPUT_VERSION = "territory-radar-edition-input.v1";
export const RADAR_EDITION_MASTHEAD = "Gulf Coast Development Dispatch";
/** The most briefs a stored edition may carry; editions saved before the tighter front page used them all. */
export const RADAR_EDITION_BRIEFS = 6;
/** Briefs under the lead in a newly composed edition. */
export const RADAR_EDITION_FRONT_BRIEFS = 3;

export const RADAR_TOP_PICKS = 5;
export const RADAR_CORRIDOR_LIMIT = 8;
export const RADAR_RUMOR_LIMIT = 5;
export const RADAR_BATCH_LIMIT = 2000;
export const RADAR_SEND_FROM = "06:30";
export const RADAR_SEND_UNTIL = "12:00";
export const RADAR_COLLECTOR_STALE_HOURS = 36;
export const RADAR_APP_PATH = "/territory-radar";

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

export const RADAR_MATCH_CONSTRAINTS = [
	"place",
	"use",
	"timing",
	"stage",
] as const;
export const RADAR_MATCH_CONFLICTS = [
	"area",
	"delivery",
	"use",
	"stage",
] as const;
export const RADAR_MATCH_KINDS = ["space_need", "renewal", "lead"] as const;
export const RADAR_MATCH_MOVES = ["research", "visit"] as const;

export type RadarMatchSource = {
	name: string;
	url: string;
	at: string;
	date_kind: "published" | "detected";
	stage: RadarStage;
	area: string | null;
	delivery: string | null;
	use: string | null;
};

export type RadarLiveMatches = {
	targets: {
		id: string;
		name: string;
		kind: (typeof RADAR_MATCH_KINDS)[number];
		segment: string | null;
		constraints: {
			kind: (typeof RADAR_MATCH_CONSTRAINTS)[number];
			text: string;
		}[];
		next_move: (typeof RADAR_MATCH_MOVES)[number];
	}[];
	sources: RadarMatchSource[];
	conflicts: (typeof RADAR_MATCH_CONFLICTS)[number][];
};

export type RadarItem = {
	live_matches?: RadarLiveMatches | undefined;
	source_item_ids?: string[] | undefined;
	id: string;
	story_key: string;
	source_id: string;
	corridor: RadarCorridor;
	market_id: string | null;
	jurisdiction: string;
	category: RadarCategory;
	stage: RadarStage;
	previous_stage: RadarStage | null;
	stage_changed_at: string | null;
	signal_tier: RadarSignalTier;
	confidence: RadarConfidence;
	relevance: number;
	title: string;
	summary: string;
	location_text: string | null;
	source_url: string;
	source_name: string;
	published_at: string | null;
	detected_at: string;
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
	live_matches?: RadarLiveMatches | undefined;
	source_item_ids?: string[] | undefined;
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

export type RadarEditionStory = {
	headline: string;
	kicker: string;
	corridor: RadarCorridor;
	category: RadarCategory;
	writeup: string;
	why_it_matters: string;
};
export type RadarEditionDispatch = {
	corridor: RadarCorridor;
	headline: string;
	writeup: string;
};
export type RadarEditionRumor = {
	headline: string;
	corridor: RadarCorridor;
	writeup: string;
};

/** Stored stories cite signal ids; a partner's read carries the cited cards they have not dismissed. */
export type RadarEdition<Cited = { item_ids: string[] }> = {
	masthead: string;
	editors_note: string;
	lead_story: (RadarEditionStory & Cited) | null;
	briefs: (RadarEditionStory & Cited)[];
	corridor_dispatches: (RadarEditionDispatch & Cited)[];
	rumor_mill: (RadarEditionRumor & Cited)[];
	composed_by: "editorial" | "fallback";
	composed_at: string;
};
export type RadarEditionRead = RadarEdition<{ sources: RadarCard[] }>;
/** An enabled source the latest collector run did not read successfully. */
export type RadarSourceIssue = {
	name: string;
	jurisdiction: string | null;
	last_status: "failed" | "not_run";
	last_error_kind:
		| "blocked"
		| "timeout"
		| "shape_changed"
		| "truncated"
		| "http_error"
		| null;
	last_ok_at: string | null;
};
/** Apps released before source issues read a snapshot without them. */
export type RadarSnapshotRead = RadarSnapshot & {
	edition: RadarEditionRead;
	source_issues?: RadarSourceIssue[] | undefined;
};
/** Stored weekly editions, newest first, for the archive. */
export type RadarWeeks = { weeks: { week_of: string; stories: number }[] };

export type RadarEditionInput = {
	schema_version: typeof RADAR_EDITION_INPUT_VERSION;
	week_of: string;
	items: Pick<
		RadarItem,
		| "id"
		| "story_key"
		| "corridor"
		| "category"
		| "stage"
		| "previous_stage"
		| "confidence"
		| "relevance"
		| "title"
		| "summary"
		| "source_name"
		| "published_at"
	>[];
};
