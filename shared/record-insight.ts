import { leadCallRadarSource } from "./leads.ts";

export type InsightSubject = { kind: "lead" | "deal"; id: string };
export type InsightSubjectKey = `${InsightSubject["kind"]}:${string}`;

export function insightSubjectKey({
	kind,
	id,
}: InsightSubject): InsightSubjectKey {
	return `${kind}:${id}`;
}

export const recordInsightPriority = {
	inquiry: 1,
	warm_reply: 2,
	public_research: 3,
	post_origin: 4,
	local_context: 5,
} as const;

export type RecordInsightKind = keyof typeof recordInsightPriority;
export type InsightPriority = (typeof recordInsightPriority)[RecordInsightKind];

export const recordInsightOpeners = {
	lease_timeline_audit: "Which renewal date would you like to check first?",
	local_context: "Would this area fit your search?",
} as const;

const platforms = ["facebook", "instagram", "linkedin", "x"] as const;
const radarStages = [
	"announced",
	"pre_application",
	"filed",
	"hearing_scheduled",
	"approved",
	"permitted",
	"under_construction",
	"land_sold",
] as const;

type WholePostMetrics = {
	measured_on: string;
	window_days: 7;
	reactions?: number;
	reactions_measured_on?: string;
	comments?: number;
	comments_measured_on?: string;
};

type PublishedPost = {
	post_id: string;
	platform: (typeof platforms)[number];
	published_on: string;
	distribution?: "paid" | "organic";
	source_url?: string;
	whole_post_metrics?: WholePostMetrics;
};

type PublicSource = { source_label: string; source_url: string };
type RegistryEvidence = PublicSource & { registry_source_id: string };
export type RadarEvidence = PublicSource & {
	radar_item_id: string;
	radar_item_title?: string;
	radar_stage: (typeof radarStages)[number];
};

type Insight<
	Kind extends RecordInsightKind,
	Basis extends string,
	Headline extends string,
	Evidence,
> = {
	kind: Kind;
	source_id: string;
	priority: (typeof recordInsightPriority)[Kind];
	headline: Headline;
	event_date: string;
	date_basis: Basis;
	link_reason: string;
	unseen?: Kind extends "inquiry" ? boolean : never;
	opener_prompt?: Kind extends "inquiry"
		? typeof recordInsightOpeners.lease_timeline_audit
		: Kind extends "local_context"
			? typeof recordInsightOpeners.local_context
			: never;
	evidence: Evidence;
};

type InquiryInsight = Insight<
	"inquiry",
	"event",
	string,
	{
		offer: { slug: string; label: string };
		post?: PublishedPost & { distribution: "paid" | "organic" };
	}
>;

type WarmReplyInsight = Insight<
	"warm_reply",
	"stopped",
	"Reply recorded",
	{
		sequence_name: string;
		last_sent_step?: number;
	}
>;

type PublicResearchInsight =
	| Insight<"public_research", "event", "Registry updated", RegistryEvidence>
	| Insight<
			"public_research",
			"published" | "detected",
			"Possible practice match",
			RadarEvidence
	  >;

type PostOriginInsight = Insight<
	"post_origin",
	"published",
	"Self-reported source" | "Tracked source",
	PublishedPost & {
		attribution: "lead_said" | "tracked_link";
	}
>;

type LocalContextInsight = Insight<
	"local_context",
	"published" | "detected",
	`Local context · ${string}`,
	RadarEvidence
>;

export type RecordInsight =
	| InquiryInsight
	| WarmReplyInsight
	| PublicResearchInsight
	| PostOriginInsight
	| LocalContextInsight;

export type RecordInsightOpenerFact = Pick<
	RecordInsight,
	"headline" | "event_date" | "source_id" | "link_reason"
> & {
	opener_prompt: NonNullable<RecordInsight["opener_prompt"]>;
	source_url?: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	value !== null &&
	typeof value === "object" &&
	Object.getPrototypeOf(value) === Object.prototype;

const isInsightKind = (value: unknown): value is RecordInsightKind =>
	typeof value === "string" && Object.hasOwn(recordInsightPriority, value);

const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
	Object.keys(value).every((key) => keys.includes(key));

const isLine = (value: unknown): value is string =>
	typeof value === "string" &&
	value.length > 0 &&
	value === value.trim() &&
	!/[\r\n]/.test(value);

function isDate(value: unknown): value is string {
	if (
		typeof value !== "string" ||
		!/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(
			value,
		)
	)
		return false;
	const day = value.slice(0, 10);
	const midnight = new Date(`${day}T00:00:00Z`);
	return (
		Number.isFinite(midnight.getTime()) &&
		midnight.toISOString().startsWith(day) &&
		Number.isFinite(Date.parse(value))
	);
}

const isCount = (value: unknown): value is number =>
	typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const TRACKING_PATH = /\/go(?:\/|$)/i;
const UNSAFE_SOURCE_LABEL = /(?:https?:\/\/|\/go(?:[/?#\s]|$))/i;

export function publicInsightUrl(value: unknown): string | null {
	if (!isLine(value)) return null;
	const href = leadCallRadarSource(value);
	if (!href) return null;
	const url = URL.parse(href);
	return url && !TRACKING_PATH.test(url.pathname) ? href : null;
}

export const isSafeSourceLabel = (value: unknown): value is string =>
	isLine(value) && !UNSAFE_SOURCE_LABEL.test(value);

const isPublicUrl = (value: unknown) => publicInsightUrl(value) !== null;

function isWholePostMetrics(value: unknown): value is WholePostMetrics {
	return (
		isRecord(value) &&
		onlyKeys(value, [
			"measured_on",
			"window_days",
			"reactions",
			"reactions_measured_on",
			"comments",
			"comments_measured_on",
		]) &&
		isDate(value.measured_on) &&
		value.window_days === 7 &&
		(value.reactions === undefined || isCount(value.reactions)) &&
		(value.comments === undefined || isCount(value.comments)) &&
		(value.reactions_measured_on === undefined ||
			(value.reactions !== undefined && isDate(value.reactions_measured_on))) &&
		(value.comments_measured_on === undefined ||
			(value.comments !== undefined && isDate(value.comments_measured_on))) &&
		(value.reactions !== undefined || value.comments !== undefined)
	);
}

const isDistribution = (value: unknown) =>
	value === "paid" || value === "organic";

function isPublishedPost(value: unknown): value is PublishedPost {
	return (
		isRecord(value) &&
		onlyKeys(value, [
			"post_id",
			"platform",
			"published_on",
			"distribution",
			"source_url",
			"whole_post_metrics",
		]) &&
		isLine(value.post_id) &&
		platforms.some((platform) => platform === value.platform) &&
		isDate(value.published_on) &&
		(value.distribution === undefined || isDistribution(value.distribution)) &&
		(value.source_url === undefined || isPublicUrl(value.source_url)) &&
		(value.whole_post_metrics === undefined ||
			isWholePostMetrics(value.whole_post_metrics))
	);
}

function isOffer(value: unknown): value is InquiryInsight["evidence"]["offer"] {
	return (
		isRecord(value) &&
		onlyKeys(value, ["slug", "label"]) &&
		typeof value.slug === "string" &&
		/^[a-z][a-z_]{2,39}$/.test(value.slug) &&
		isLine(value.label)
	);
}

function isInquiry(
	value: Record<string, unknown>,
	evidence: Record<string, unknown>,
): boolean {
	const { offer, post } = evidence;
	return (
		value.date_basis === "event" &&
		onlyKeys(evidence, ["offer", "post"]) &&
		isOffer(offer) &&
		(value.unseen === undefined || typeof value.unseen === "boolean") &&
		(value.opener_prompt === undefined ||
			(offer.slug === "lease_timeline_audit" &&
				value.opener_prompt === recordInsightOpeners.lease_timeline_audit)) &&
		(post === undefined ||
			(isPublishedPost(post) && isDistribution(post.distribution)))
	);
}

function isWarmReply(
	value: Record<string, unknown>,
	evidence: Record<string, unknown>,
): boolean {
	return (
		value.date_basis === "stopped" &&
		value.headline === "Reply recorded" &&
		onlyKeys(evidence, ["sequence_name", "last_sent_step"]) &&
		isLine(evidence.sequence_name) &&
		(evidence.last_sent_step === undefined ||
			(isCount(evidence.last_sent_step) && evidence.last_sent_step > 0))
	);
}

function isRadarEvidence(
	value: Record<string, unknown>,
	evidence: Record<string, unknown>,
): boolean {
	return (
		(value.date_basis === "published" || value.date_basis === "detected") &&
		onlyKeys(evidence, [
			"source_label",
			"source_url",
			"radar_item_id",
			"radar_item_title",
			"radar_stage",
		]) &&
		isSafeSourceLabel(evidence.source_label) &&
		isPublicUrl(evidence.source_url) &&
		isLine(evidence.radar_item_id) &&
		(evidence.radar_item_title === undefined ||
			isLine(evidence.radar_item_title)) &&
		radarStages.some((stage) => stage === evidence.radar_stage)
	);
}

function isPublicResearch(
	value: Record<string, unknown>,
	evidence: Record<string, unknown>,
): boolean {
	if (value.headline === "Possible practice match")
		return isRadarEvidence(value, evidence);
	return (
		value.date_basis === "event" &&
		value.headline === "Registry updated" &&
		onlyKeys(evidence, ["source_label", "source_url", "registry_source_id"]) &&
		isSafeSourceLabel(evidence.source_label) &&
		isPublicUrl(evidence.source_url) &&
		isLine(evidence.registry_source_id)
	);
}

function isPostOrigin(
	value: Record<string, unknown>,
	evidence: Record<string, unknown>,
): boolean {
	const { attribution, ...post } = evidence;
	return (
		value.date_basis === "published" &&
		isPublishedPost(post) &&
		((attribution === "lead_said" &&
			value.headline === "Self-reported source") ||
			(attribution === "tracked_link" && value.headline === "Tracked source"))
	);
}

function isInsightHeader(value: Record<string, unknown>) {
	return (
		onlyKeys(value, [
			"kind",
			"source_id",
			"priority",
			"headline",
			"event_date",
			"date_basis",
			"link_reason",
			"opener_prompt",
			"unseen",
			"evidence",
		]) &&
		isLine(value.source_id) &&
		isDate(value.event_date) &&
		isLine(value.link_reason)
	);
}

export function isRecordInsight(value: unknown): value is RecordInsight {
	if (
		!isRecord(value) ||
		!isInsightHeader(value) ||
		!isLine(value.headline) ||
		!isRecord(value.evidence) ||
		!isInsightKind(value.kind) ||
		value.priority !== recordInsightPriority[value.kind]
	)
		return false;
	const { kind, evidence, headline, opener_prompt, unseen } = value;
	if (unseen !== undefined && kind !== "inquiry") return false;
	if (
		opener_prompt !== undefined &&
		kind !== "inquiry" &&
		kind !== "local_context"
	)
		return false;
	switch (kind) {
		case "inquiry":
			return isInquiry(value, evidence);
		case "warm_reply":
			return isWarmReply(value, evidence);
		case "public_research":
			return isPublicResearch(value, evidence);
		case "post_origin":
			return isPostOrigin(value, evidence);
		case "local_context":
			return (
				headline.startsWith("Local context · ") &&
				(opener_prompt === undefined ||
					opener_prompt === recordInsightOpeners.local_context) &&
				isRadarEvidence(value, evidence)
			);
	}
}

export function decodeRecordInsight(value: unknown): RecordInsight | undefined {
	return isRecordInsight(value) ? value : undefined;
}

export function recordInsightRadarHref({
	radar_item_id,
	radar_item_title,
}: Pick<RadarEvidence, "radar_item_id" | "radar_item_title">): string {
	const query = new URLSearchParams({ view: "all", item: radar_item_id });
	if (radar_item_title) query.set("q", radar_item_title);
	return `/territory-radar?${query}`;
}

export function recordInsightOpenerFact(
	value: unknown,
): RecordInsightOpenerFact | undefined {
	const insight = decodeRecordInsight(value);
	if (!insight?.opener_prompt) return undefined;
	const { headline, event_date, source_id, link_reason, opener_prompt } =
		insight;
	const fact: RecordInsightOpenerFact = {
		headline,
		event_date,
		source_id,
		link_reason,
		opener_prompt,
	};
	if (insight.kind !== "local_context") return fact;
	const href = publicInsightUrl(insight.evidence.source_url);
	if (!href) return fact;
	const url = URL.parse(href);
	// Query strings and fragments can carry tracking codes.
	return !url || url.search || url.hash ? fact : { ...fact, source_url: href };
}

const unseenRequest = (insight: RecordInsight) =>
	Number(insight.kind === "inquiry" && insight.unseen === true);

// Date.parse has millisecond precision, while PostgreSQL timestamps can carry microseconds.
const fractionalRemainder = (date: string) =>
	Number(`0.${date.match(/\.\d{3}(\d+)/)?.[1] ?? "0"}`);

export function compareRecordInsights(
	a: RecordInsight,
	b: RecordInsight,
): number {
	return (
		a.priority - b.priority ||
		unseenRequest(b) - unseenRequest(a) ||
		Date.parse(b.event_date) - Date.parse(a.event_date) ||
		fractionalRemainder(b.event_date) - fractionalRemainder(a.event_date) ||
		(a.source_id === b.source_id ? 0 : a.source_id < b.source_id ? -1 : 1)
	);
}

const exampleRadarEvidence = {
	radar_item_id: "00000000-0000-4000-8000-000000000005",
	radar_item_title: "Example dental permit filed",
	radar_stage: "filed",
	source_label: "Example permit registry",
	source_url: "https://permits.example.test/filings/1",
} satisfies RadarEvidence;

export const recordInsightExamples = {
	inquiry: {
		kind: "inquiry",
		source_id: "00000000-0000-4000-8000-000000000001",
		priority: 1,
		headline: "Lease timeline audit requested",
		event_date: "2026-12-23T15:00:00Z",
		date_basis: "event",
		link_reason: "Same saved contact",
		unseen: true,
		opener_prompt: recordInsightOpeners.lease_timeline_audit,
		evidence: {
			offer: { slug: "lease_timeline_audit", label: "Lease timeline audit" },
			post: {
				post_id: "00000000-0000-4000-8000-000000000006",
				platform: "facebook",
				published_on: "2026-12-15",
				distribution: "paid",
				whole_post_metrics: {
					measured_on: "2026-12-22",
					window_days: 7,
					reactions: 12,
				},
			},
		},
	},
	warm_reply: {
		kind: "warm_reply",
		source_id: "00000000-0000-4000-8000-000000000002",
		priority: 2,
		headline: "Reply recorded",
		event_date: "2026-12-24T15:00:00Z",
		date_basis: "stopped",
		link_reason: "Same saved contact",
		evidence: { sequence_name: "Example follow-up", last_sent_step: 2 },
	},
	public_research: {
		kind: "public_research",
		source_id: "00000000-0000-4000-8000-000000000003",
		priority: 3,
		headline: "Registry updated",
		event_date: "2026-12-25",
		date_basis: "event",
		link_reason: "Saved practice promotion",
		evidence: {
			registry_source_id: "example-registry",
			source_label: "Example registry",
			source_url: "https://registry.example.test/entries/1",
		},
	},
	practice_match: {
		kind: "public_research",
		source_id: exampleRadarEvidence.radar_item_id,
		priority: 3,
		headline: "Possible practice match",
		event_date: "2026-12-27",
		date_basis: "published",
		link_reason: "Saved practice promotion",
		evidence: exampleRadarEvidence,
	},
	post_origin: {
		kind: "post_origin",
		source_id: "00000000-0000-4000-8000-000000000004",
		priority: 4,
		headline: "Self-reported source",
		event_date: "2026-12-26",
		date_basis: "published",
		link_reason: "Same saved contact",
		evidence: {
			post_id: "00000000-0000-4000-8000-000000000004",
			platform: "linkedin",
			published_on: "2026-12-26",
			attribution: "lead_said",
		},
	},
	local_context: {
		kind: "local_context",
		source_id: exampleRadarEvidence.radar_item_id,
		priority: 5,
		headline: "Local context · Dental permit filed",
		event_date: "2026-12-27",
		date_basis: "published",
		link_reason: "Market and dental use match",
		opener_prompt: recordInsightOpeners.local_context,
		evidence: exampleRadarEvidence,
	},
} satisfies {
	[Kind in RecordInsightKind]: Extract<RecordInsight, { kind: Kind }>;
} & {
	practice_match: Extract<
		PublicResearchInsight,
		{ headline: "Possible practice match" }
	>;
};
