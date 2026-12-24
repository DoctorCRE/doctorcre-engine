import { z } from "zod";
import {
  RADAR_CATEGORY_LABELS,
  RADAR_CONFIDENCE_LABELS,
  RADAR_CORRIDORS,
  RADAR_FEED_VERSION,
  RADAR_MATCH_CONFLICTS,
  RADAR_MATCH_CONSTRAINTS,
  RADAR_MATCH_KINDS,
  RADAR_MATCH_MOVES,
  RADAR_PARTNER_STATE_LABELS,
  RADAR_SNAPSHOT_VERSION,
  RADAR_STAGE_LABELS,
  type RadarCard,
  type RadarCategory,
  type RadarConfidence,
  type RadarCorridor,
  type RadarEditionRead,
  type RadarFeed,
  type RadarItem,
  type RadarLiveMatches,
  type RadarSignalTier,
  type RadarSnapshot,
  type RadarSourceIssue,
  type RadarStateResponse,
  type RadarWeeks,
} from "../../../../shared/territory-radar-wire.ts";

// The App's Content Security Policy forbids the eval Zod uses to speed up object parsing.
z.config({ jitless: true });

type RadarCorridorDisplay = (typeof RADAR_CORRIDORS)[number];

function labeled<Labels extends Record<string, string>>(labels: Labels) {
  return z.custom<keyof Labels & string>((value) => typeof value === "string" && Object.hasOwn(labels, value));
}

const corridorSchema = z.enum(RADAR_CORRIDORS.map(({ corridor }) => corridor));
const categorySchema = labeled(RADAR_CATEGORY_LABELS);
const stageSchema = labeled(RADAR_STAGE_LABELS);
const confidenceSchema = labeled(RADAR_CONFIDENCE_LABELS);
const partnerStateSchema = labeled(RADAR_PARTNER_STATE_LABELS);
const signalTierSchema = z.literal([1, 2, 3, 4, 5] satisfies RadarSignalTier[]);
const count = z.int().nonnegative();
// Engine timestamps are display-only here; an unreadable one shows no date instead of hiding the signal.
const timestamp = z.string();

const liveMatchesSchema = z.object({
  targets: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        kind: z.enum(RADAR_MATCH_KINDS),
        segment: z.string().nullable(),
        constraints: z.array(z.object({ kind: z.enum(RADAR_MATCH_CONSTRAINTS), text: z.string().min(1) })).min(1),
        next_move: z.enum(RADAR_MATCH_MOVES),
      }),
    )
    .min(1),
  sources: z
    .array(
      z.object({
        name: z.string(),
        url: z.string(),
        at: timestamp,
        date_kind: z.enum(["published", "detected"]),
        stage: stageSchema,
        area: z.string().nullable(),
        delivery: z.string().nullable(),
        use: z.string().nullable(),
      }),
    )
    .min(1),
  conflicts: z.array(z.enum(RADAR_MATCH_CONFLICTS)),
}) satisfies z.ZodType<RadarLiveMatches>;

const radarItemSchema = z.object({
  id: z.string().min(1),
  live_matches: liveMatchesSchema.optional(),
  source_item_ids: z.array(z.string()).optional(),
  story_key: z.string(),
  source_id: z.string(),
  corridor: corridorSchema,
  market_id: z.string().nullable(),
  jurisdiction: z.string(),
  category: categorySchema,
  stage: stageSchema,
  previous_stage: stageSchema.nullable(),
  stage_changed_at: timestamp.nullable(),
  signal_tier: signalTierSchema,
  confidence: confidenceSchema,
  relevance: z.int().min(0).max(100),
  title: z.string().min(1),
  summary: z.string(),
  location_text: z.string().nullable(),
  source_url: z.string(),
  source_name: z.string(),
  published_at: timestamp.nullable(),
  detected_at: timestamp,
  my_state: partnerStateSchema.nullable(),
}) satisfies z.ZodType<RadarItem>;

const radarCardSchema = z.object({
  item_id: z.string().min(1),
  live_matches: liveMatchesSchema.optional(),
  source_item_ids: z.array(z.string()).optional(),
  title: z.string().min(1),
  summary: z.string(),
  corridor: corridorSchema,
  category: categorySchema,
  stage: stageSchema,
  previous_stage: stageSchema.nullable(),
  confidence: confidenceSchema,
  signal_tier: signalTierSchema,
  relevance: z.int().min(0).max(100),
  source_name: z.string(),
  source_url: z.string(),
  published_at: timestamp.nullable(),
  my_state: partnerStateSchema.nullable(),
  corroborations: count,
}) satisfies z.ZodType<RadarCard>;

const corridorDisplay = (corridor: RadarCorridor): RadarCorridorDisplay => {
  const display = RADAR_CORRIDORS.find((entry) => entry.corridor === corridor);
  if (!display) throw Error("Unknown corridor");
  return display;
};

const sourced = { sources: z.array(radarCardSchema).min(1) };
const editionStorySchema = z.object({
  headline: z.string().min(1),
  kicker: z.string(),
  corridor: corridorSchema,
  category: categorySchema,
  writeup: z.string(),
  why_it_matters: z.string(),
  ...sourced,
});
const radarEditionSchema = z.object({
  masthead: z.string().min(1),
  editors_note: z.string(),
  lead_story: editionStorySchema.nullable(),
  briefs: z.array(editionStorySchema),
  corridor_dispatches: z.array(
    z.object({ corridor: corridorSchema, headline: z.string().min(1), writeup: z.string(), ...sourced }),
  ),
  rumor_mill: z.array(
    z.object({ headline: z.string().min(1), corridor: corridorSchema, writeup: z.string(), ...sourced }),
  ),
  composed_by: z.enum(["editorial", "fallback"]),
  composed_at: timestamp,
}) satisfies z.ZodType<RadarEditionRead>;

/** The Engine always attaches the edition; Home and an Engine mid-release may read a snapshot without one. */
export type RadarSnapshotView = RadarSnapshot & {
  edition?: RadarEditionRead | undefined;
  source_issues?: RadarSourceIssue[] | undefined;
};

const sourceIssueSchema = z.object({
  name: z.string().min(1),
  jurisdiction: z.string().nullable(),
  last_status: z.enum(["failed", "not_run"]),
  last_error_kind: z.enum(["blocked", "timeout", "shape_changed", "truncated", "http_error"]).nullable(),
  last_ok_at: timestamp.nullable(),
}) satisfies z.ZodType<RadarSourceIssue>;

const radarSnapshotSchema = z.object({
  schema_version: z.literal(RADAR_SNAPSHOT_VERSION),
  week_of: z.iso.date(),
  window: z.object({ from: timestamp, to: timestamp }),
  collector: z.object({ last_run_finished_at: timestamp.nullable(), missing: z.boolean() }),
  top: z.array(radarCardSchema),
  corridors: z.array(
    z
      .object({ corridor: corridorSchema, items: z.array(radarCardSchema), more: count })
      .transform(({ corridor, items, more }) => ({ ...corridorDisplay(corridor), items, more })),
  ),
  rumor_watch: z.array(radarCardSchema),
  counts: z.object({ stories: count, items: count, stage_changes: count }),
  edition: radarEditionSchema.optional(),
  source_issues: z.array(sourceIssueSchema).optional(),
}) satisfies z.ZodType<RadarSnapshotView>;

const radarFeedSchema = z.object({
  schema_version: z.literal(RADAR_FEED_VERSION),
  items: z.array(radarItemSchema),
  next_before: z.string().min(1).nullable(),
  sources: z.object({
    enabled: count,
    ok_last_run: count,
    failed_last_run: count,
    last_run_finished_at: timestamp.nullable(),
  }),
}) satisfies z.ZodType<RadarFeed>;

const radarStateResponseSchema = z.object({
  item_id: z.string().min(1),
  state: partnerStateSchema.nullable(),
  updated_at: timestamp.nullable(),
}) satisfies z.ZodType<RadarStateResponse>;

const radarWeeksSchema = z.object({
  weeks: z.array(z.object({ week_of: z.iso.date(), stories: count })),
}) satisfies z.ZodType<RadarWeeks>;

export const parseRadarWeeks = (value: unknown): RadarWeeks | null => radarWeeksSchema.safeParse(value).data ?? null;
export const parseRadarSnapshot = (value: unknown): RadarSnapshotView | null =>
  radarSnapshotSchema.safeParse(value).data ?? null;
export const parseRadarFeed = (value: unknown): RadarFeed | null => radarFeedSchema.safeParse(value).data ?? null;
export const parseRadarStateResponse = (value: unknown): RadarStateResponse | null =>
  radarStateResponseSchema.safeParse(value).data ?? null;

/** One signal as the screen shows it, whichever read supplied it; a card carries no detection date or place. */
export type RadarSignal = Pick<
  RadarItem,
  | "id"
  | "title"
  | "summary"
  | "corridor"
  | "category"
  | "stage"
  | "previous_stage"
  | "stage_changed_at"
  | "confidence"
  | "signal_tier"
  | "source_name"
  | "source_url"
  | "published_at"
  | "location_text"
  | "live_matches"
  | "my_state"
> & {
  detected_at: RadarItem["detected_at"] | null;
  jurisdiction: RadarItem["jurisdiction"] | null;
  corroborations: RadarCard["corroborations"] | null;
};

export const signalFromItem = (item: RadarItem): RadarSignal => ({
  id: item.id,
  title: item.title,
  summary: item.summary,
  corridor: item.corridor,
  category: item.category,
  stage: item.stage,
  previous_stage: item.previous_stage,
  stage_changed_at: item.stage_changed_at,
  confidence: item.confidence,
  signal_tier: item.signal_tier,
  source_name: item.source_name,
  source_url: item.source_url,
  published_at: item.published_at,
  detected_at: item.detected_at,
  location_text: item.location_text,
  jurisdiction: item.jurisdiction || null,
  my_state: item.my_state,
  ...(item.live_matches && { live_matches: item.live_matches }),
  corroborations: null,
});

export const signalFromCard = (card: RadarCard): RadarSignal => ({
  id: card.item_id,
  title: card.title,
  summary: card.summary,
  corridor: card.corridor,
  category: card.category,
  stage: card.stage,
  previous_stage: card.previous_stage,
  stage_changed_at: null,
  confidence: card.confidence,
  signal_tier: card.signal_tier,
  source_name: card.source_name,
  source_url: card.source_url,
  published_at: card.published_at,
  detected_at: null,
  location_text: null,
  jurisdiction: null,
  my_state: card.my_state,
  ...(card.live_matches && { live_matches: card.live_matches }),
  corroborations: card.corroborations,
});

/** Every story of an edition, front page first, then the dispatches and the rumor mill. */
function editionStories(edition: RadarEditionRead) {
  return [
    ...(edition.lead_story ? [edition.lead_story] : []),
    ...edition.briefs,
    ...edition.corridor_dispatches,
    ...edition.rumor_mill,
  ];
}

/** Every card in a snapshot, in reading order, once each. */
export function snapshotCards(snapshot: RadarSnapshotView): RadarCard[] {
  const seen = new Set<string>();
  return [
    ...(snapshot.edition ? editionStories(snapshot.edition).flatMap(({ sources }) => sources) : []),
    ...snapshot.top,
    ...snapshot.corridors.flatMap(({ items }) => items),
    ...snapshot.rumor_watch,
  ].filter((card) => !seen.has(card.item_id) && Boolean(seen.add(card.item_id)));
}

const entryId = (entry: RadarItem | RadarCard) => ("id" in entry ? entry.id : entry.item_id);

export function hasRadarItem(entry: RadarItem | RadarCard, id: string) {
  return entryId(entry) === id || entry.source_item_ids?.includes(id) === true;
}

/** A signal's own entry, else the story entry that groups it. */
function findEntry<Entry extends RadarItem | RadarCard>(entries: readonly Entry[], id: string) {
  return entries.find((entry) => entryId(entry) === id) ?? entries.find((entry) => hasRadarItem(entry, id));
}

/** The fullest record of one signal across the loaded reads; a feed row carries location and dates a card omits. */
export function findSignal(
  id: string,
  snapshot: RadarSnapshotView | null,
  feed: RadarFeed | null,
  view: "snapshot" | "all" = "all",
): RadarSignal | null {
  const card = snapshot ? findEntry(snapshotCards(snapshot), id) : undefined;
  const items = feed?.items ?? [];
  // A story row in the feed describes another report; a card of the cited report itself is closer.
  const item = card?.item_id === id ? items.find((entry) => entry.id === id) : findEntry(items, id);
  if (item) {
    const { live_matches, ...signal } = signalFromItem(item);
    const matches = view === "snapshot" && card ? card.live_matches : live_matches;
    return { ...signal, id, corroborations: card?.corroborations ?? null, ...(matches && { live_matches: matches }) };
  }
  return card ? { ...signalFromCard(card), id } : null;
}

export const corridorLabel = (corridor: RadarCorridor): string => corridorDisplay(corridor).label;

const httpUrl = z.url({ protocol: /^https?$/ });
/** A public source link renders only for an absolute http: or https: address. */
export function safeSourceUrl(value: string): string | null {
  return /^https?:\/\//i.test(value) ? (httpUrl.safeParse(value).data ?? null) : null;
}

const centralDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  month: "short",
  day: "numeric",
  year: "numeric",
});
const centralDateTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

const instant = (value: string | null): Date | null => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** A timestamp as a Central calendar date, such as "Dec 4, 2026". */
export function formatCentralDate(value: string | null): string | null {
  const date = instant(value);
  return date ? centralDate.format(date) : null;
}

/** A timestamp as a Central weekday and clock time, such as "Sun, Dec 6, 8:14 PM CST". */
export function formatCentralDateTime(value: string | null): string | null {
  const date = instant(value);
  return date ? centralDateTime.format(date) : null;
}

const SOURCE_ERRORS: Record<NonNullable<RadarSourceIssue["last_error_kind"]>, string> = {
  blocked: "the site blocked the reader",
  timeout: "the site timed out",
  shape_changed: "the page layout changed",
  truncated: "the page came back cut off",
  http_error: "the site returned an error",
};

/** One source that lost coverage, such as "Example County: the site timed out; last good read Dec 20, 2026". */
export function sourceIssueText(issue: RadarSourceIssue): string {
  const place = issue.jurisdiction && issue.jurisdiction !== issue.name ? ` (${issue.jurisdiction})` : "";
  const why =
    issue.last_status === "failed"
      ? issue.last_error_kind
        ? SOURCE_ERRORS[issue.last_error_kind]
        : "failed"
      : "not run in the last harvest";
  const lastOk = formatCentralDate(issue.last_ok_at);
  return `${issue.name}${place}: ${why}; ${lastOk ? `last good read ${lastOk}` : "no good read yet"}`;
}

/** The prefilled Ask Doc question that names the signal so Doc's radar search finds that record. */
export function askDocQuestion(signal: RadarSignal): string {
  const place = [signal.location_text, signal.jurisdiction].filter(Boolean).join(", ");
  const date = formatCentralDate(signal.published_at ?? signal.detected_at ?? signal.stage_changed_at);
  return [
    `Tell me about the Territory Radar signal "${signal.title}" in ${corridorLabel(signal.corridor)}${place ? ` (${place})` : ""}.`,
    `It is at the ${RADAR_STAGE_LABELS[signal.stage]} stage${date ? ` as of ${date}` : ""}.`,
    "How does it relate to my deals, leads and corridor history?",
  ].join(" ");
}

/** The question rides in the fragment so it stays out of request logs and Referer headers. */
export const askDocHref = (signal: RadarSignal): string =>
  `/doc-chats#${new URLSearchParams({ question: askDocQuestion(signal) })}`;

export const RADAR_FEED_STATES = ["active", "watching", "pinned", "dismissed"] as const;
export type RadarFeedState = (typeof RADAR_FEED_STATES)[number];
const RADAR_FEED_PAGE = 50;

export type RadarFilters = {
  corridor: RadarCorridor | null;
  category: RadarCategory | null;
  confidence: RadarConfidence | null;
  state: RadarFeedState;
  q: string;
};

export const DEFAULT_RADAR_FILTERS: RadarFilters = {
  corridor: null,
  category: null,
  confidence: null,
  state: "active",
  q: "",
};
const FILTER_KEYS = ["corridor", "category", "confidence", "state", "q"] as const;
const isCategory = (value: string): value is RadarCategory => Object.hasOwn(RADAR_CATEGORY_LABELS, value);
const isConfidence = (value: string): value is RadarConfidence => Object.hasOwn(RADAR_CONFIDENCE_LABELS, value);

const pick = <Value extends string>(values: readonly Value[], value: string | null): Value | null | undefined => {
  if (value === null || value === "") return null;
  return values.find((entry) => entry === value);
};

/** Filters named in the address; any value the Engine would refuse falls back to its default and is reported. */
export function filtersFromParams(params: URLSearchParams): { filters: RadarFilters; rejected: boolean } {
  const corridor = pick(
    RADAR_CORRIDORS.map(({ corridor }) => corridor),
    params.get("corridor"),
  );
  const category = pick(Object.keys(RADAR_CATEGORY_LABELS).filter(isCategory), params.get("category"));
  const confidence = pick(Object.keys(RADAR_CONFIDENCE_LABELS).filter(isConfidence), params.get("confidence"));
  const state = pick(RADAR_FEED_STATES, params.get("state"));
  const filters: RadarFilters = {
    corridor: corridor ?? null,
    category: category ?? null,
    confidence: confidence ?? null,
    state: state ?? "active",
    q: (params.get("q") ?? "").trim(),
  };
  return {
    filters,
    rejected: corridor === undefined || category === undefined || confidence === undefined || state === undefined,
  };
}

/** Writes the non-default filters into the address, keeping every other parameter. */
export function withFilters(params: URLSearchParams, filters: RadarFilters): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const key of FILTER_KEYS) {
    const value = filters[key];
    if (value === null || value === "" || value === DEFAULT_RADAR_FILTERS[key]) next.delete(key);
    else next.set(key, value);
  }
  return next;
}

export const filtersActive = (filters: RadarFilters): boolean =>
  FILTER_KEYS.some((key) => filters[key] !== DEFAULT_RADAR_FILTERS[key]);

/** The Engine feed query for one page; `before` is the previous page's opaque cursor. */
export function feedQuery(filters: RadarFilters, before: string | null = null): URLSearchParams {
  const query = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = filters[key];
    if (value) query.set(key, value);
  }
  if (before) query.set("before", before);
  query.set("limit", String(RADAR_FEED_PAGE));
  return query;
}
