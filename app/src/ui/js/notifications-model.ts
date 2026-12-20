// Notifications present only facts returned by the existing read operations.
// Names are absent from the feed contract: use human record labels rather than
// guessing a name or fetching a second record. Identifiers stay in Details.
import { BUSINESS_TIME_ZONE, meetingTime } from "./business-date.ts";
import { changeAction } from "./change-receipts.ts";
import { knownAuthor } from "./client.ts";
import { CONVERSATION_ID } from "./conversations-model.ts";
import { docRequestTarget, proposalReviewHref, routeContract } from "./routes.ts";
import { REFUSAL_SENTENCE } from "./status-model.ts";
import { partnerName } from "./visual-system.ts";

export { REFUSAL_SENTENCE };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isDate = (value: unknown): value is string => isText(value) && Number.isFinite(Date.parse(value));

const formatClock = (value: unknown, zone: string): string | null =>
  (typeof value === "string" || typeof value === "number" || value instanceof Date) &&
  value &&
  Number.isFinite(new Date(value).valueOf())
    ? meetingTime(value, zone)
    : null;

/* ----------------------------------------------------------- the vocabulary */

/**
 * The whole severity vocabulary of this page, because it is the whole severity
 * vocabulary a mint can produce. A third chip here would be a chip no row can
 * ever carry.
 */
export const SEVERITY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  action_required: "Action required",
  failure: "Failure",
});
export const SEVERITIES: readonly string[] = Object.freeze(Object.keys(SEVERITY_LABELS));

/** The delivery states migration 0521 declares, in this page's plain English. */
export const DELIVERY_PHRASES: Readonly<Record<string, string>> = Object.freeze({
  pending: "in-app, waiting",
  delivered: "delivered",
  suppressed_quiet_hours: "device push held by your quiet hours",
  failed: "device push failed",
});

/**
 * What a card with no `device` delivery row means. No opt-in, no row — so this
 * is a reading of the absence, not an inference about a person's phone.
 */
export const DEVICE_OFF = "device push is off for you";

/** The banner shown when the record layer says quiet hours cover this moment. */
export const QUIET_NOW_BANNER =
  "Quiet hours cover this moment. Device push is being held; the items below still arrived in-app.";

/** The marker a suppressed row carries. It is marked, never hidden. */
export const QUIET_SUPPRESSED_MARK = "held by your quiet hours";

// Browser and Worker routing come from the same assembled slice fragments.
export const APP_ROUTE_PATHS: readonly string[] = Object.freeze(Object.keys(routeContract.routes));
const LEGACY_ROUTE_HOMES: Readonly<Record<string, string>> = Object.freeze(routeContract.redirects);

/** The sentence an unroutable deep link carries. */
export const NO_PAGE_SENTENCE = "Record unavailable in this app";

export type DeliveryPhrase = { channel: string; state: string; phrase: string };

export type DeepLinkView = {
  path: string | null;
  href: string | null;
  routed?: boolean | undefined;
  sentence?: string | null | undefined;
  label: string | null;
};

export type UpdateReading = { kind: "unread" } | { kind: "read"; at: string | null };

export type ParsedUpdate = {
  id: string;
  kind: "partner_ask" | "attention_review" | "tour_feedback" | "home_update";
  title: string;
  why: string;
  label: string;
  at: string;
  link: DeepLinkView;
  reading: UpdateReading;
};

export type NotificationCard = {
  id: string;
  kind?: ParsedUpdate["kind"] | undefined;
  canMarkRead?: boolean | undefined;
  severity?: string | null | undefined;
  severityLabel: string | null;
  reason: string;
  subject: string;
  details: Record<string, unknown>;
  at: unknown;
  clock: string | null;
  read?: boolean | undefined;
  reading?: UpdateReading | undefined;
  readClock: string | null;
  delivery: DeliveryPhrase[];
  quietSuppressed?: boolean | undefined;
  link: DeepLinkView;
};

export type PreferenceView = {
  exists?: boolean | undefined;
  deviceOptIn: boolean;
  start: string | null;
  end: string | null;
  timezone: string;
  sweepTimes?: string[] | undefined;
  version: number;
  quietNow?: boolean | undefined;
  quietHoursSet: boolean;
};

/* --------------------------------------------------------------- the payload */

/** The old feed lists `notifications`; the engine's `/updates` lists `updates`. */
const feedRows = (payload: Record<string, unknown>): unknown => payload.notifications ?? payload.updates;

/** The count and the list, kept separate. */
export function validFeedPayload(payload: unknown): payload is Record<string, unknown> & { unread_count: number } {
  if (!isRecord(payload)) return false;
  if (typeof payload.unread_count !== "number" || !Number.isInteger(payload.unread_count) || payload.unread_count < 0) {
    return false;
  }
  return Array.isArray(feedRows(payload));
}

/* ---------------------------------------------------------------- the header */

/** The title's unread count, printed from the payload's own number; zero says nothing, because the list says it. */
export function unreadLine(payload: unknown): string {
  return validFeedPayload(payload) && payload.unread_count > 0 ? `${payload.unread_count} unread` : "";
}

/* ----------------------------------------------------------------- the cards */

export function deliveryPhrases(delivery: unknown): DeliveryPhrase[] {
  const rows = Array.isArray(delivery) ? delivery : [];
  const validRow = (row: unknown): row is { channel: string; state: string } =>
    isRecord(row) &&
    (row.channel === "in_app" || row.channel === "device") &&
    isText(row.state) &&
    Object.hasOwn(DELIVERY_PHRASES, row.state);
  const phrases: DeliveryPhrase[] = rows
    .filter((row): row is Record<string, unknown> & { channel: string } => isRecord(row) && isText(row.channel))
    .map((row) => ({
      channel: row.channel,
      state: isText(row.state) ? row.state : "unavailable",
      phrase: validRow(row)
        ? (DELIVERY_PHRASES[row.state] ?? "Delivery status unavailable")
        : "Delivery status unavailable",
    }));
  if (!rows.some((row) => isRecord(row) && row.channel === "device")) {
    const absent = Array.isArray(delivery) && rows.every(validRow);
    phrases.push({
      channel: "device",
      state: absent ? "absent" : "unavailable",
      phrase: absent ? DEVICE_OFF : "Delivery status unavailable",
    });
  }
  return phrases;
}

// Keep routing separate from display labels. A signal id is not an
// investigation run id, so signal links cannot open a record with these reads.
const DOC_CONVERSATION_LINK = /^\/doc-conversations\/([^/]+)$/;
const RECORD_LABELS: Readonly<Record<string, string>> = Object.freeze({
  deal: "Deal",
  client: "Client",
  lead: "Lead",
  vendor: "Vendor",
  party: "Contact",
  doc_conversation: "Doc conversation",
  signal: "Signal",
  work_request: "Work request",
});
const recordLabel = (kind: unknown): string =>
  typeof kind === "string" && Object.hasOwn(RECORD_LABELS, kind) ? (RECORD_LABELS[kind] ?? "Record") : "Record";
const LINK_LABELS: Readonly<Record<string, string>> = {
  "/deals": "Open deal",
  "/clients": "Open client",
  "/leads": "Open lead",
  "/vendors": "Open vendor",
  "/doc-chats": "Open conversation",
};
const linkLabel = (path: string): string => LINK_LABELS[path] || "Open record";

export function deepLinkView(
  deepLink: unknown,
  routes: readonly string[] = APP_ROUTE_PATHS,
): { path: string | null; href: string | null; routed: boolean; sentence: string | null; label: string | null } {
  const path = isText(deepLink) ? deepLink : null;
  if (!path) return { path: null, href: null, routed: false, sentence: null, label: null };
  const routeList = Array.isArray(routes) ? routes : [];
  if (docRequestTarget(path) && routeList.includes("/doc-chats")) {
    return { path, href: path, routed: true, sentence: null, label: "Open conversation" };
  }
  const docMatch = DOC_CONVERSATION_LINK.exec(path);
  const conversationId = docMatch?.[1];
  if (conversationId && CONVERSATION_ID.test(conversationId) && routeList.includes("/doc-chats")) {
    return { path, href: `/doc-chats?id=${conversationId}`, routed: true, sentence: null, label: "Open conversation" };
  }
  const [pathname = "", query] = path.split("?");
  const home = LEGACY_ROUTE_HOMES[pathname] || pathname;
  const homePath = home.split("?")[0] ?? home;
  const routed = routeList.includes(homePath);
  const href = routed ? `${home}${query ? `${home.includes("?") ? "&" : "?"}${query}` : ""}` : null;
  return { path, href, routed, sentence: routed ? null : NO_PAGE_SENTENCE, label: routed ? linkLabel(homePath) : null };
}

type UpdateCardInput = Omit<ParsedUpdate, "kind"> & { kind?: ParsedUpdate["kind"] | undefined };

function isParsedUpdate(value: unknown): value is UpdateCardInput {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    (value.kind === undefined || typeof value.kind === "string") &&
    typeof value.title === "string" &&
    typeof value.why === "string" &&
    typeof value.label === "string" &&
    typeof value.at === "string" &&
    isRecord(value.reading) &&
    isRecord(value.link)
  );
}

/**
 * One card per notification row, in the order the feed returned them. A row
 * without an id is dropped rather than drawn: the id is what an acknowledgement
 * is addressed to, and a card that cannot be acknowledged is a dead control.
 */
export function notificationCards(
  payload: unknown,
  routes: readonly string[] = APP_ROUTE_PATHS,
  zone = BUSINESS_TIME_ZONE,
): NotificationCard[] {
  if (!validFeedPayload(payload)) return [];
  if (Array.isArray(payload.updates)) {
    return payload.updates.filter(isParsedUpdate).map((row) => updateCard(row, zone));
  }
  if (!Array.isArray(payload.notifications)) return [];
  return payload.notifications
    .filter((row): row is Record<string, unknown> & { id: string } => isRecord(row) && isText(row.id))
    .map((row) => {
      const severity = typeof row.severity === "string" && SEVERITIES.includes(row.severity) ? row.severity : null;
      return {
        id: row.id,
        severity,
        severityLabel:
          (typeof row.severity === "string" ? SEVERITY_LABELS[row.severity] : undefined) || "Severity unavailable",
        reason: isText(row.reason) ? row.reason : "no reason recorded",
        subject: recordLabel(row.subject_type),
        details: { subjectType: row.subject_type || null, subjectRef: row.subject_ref || null },
        at: row.created_at,
        clock: formatClock(row.created_at, zone),
        read: isText(row.read_at),
        readClock: formatClock(row.read_at, zone) || null,
        delivery: deliveryPhrases(row.delivery),
        // OUTPUT-ONLY, and printed exactly as the producer decided it. The page
        // does not recompute suppression from the delivery rows: the producer's
        // value is a DISJUNCTION of "quiet hours cover now" and "a push was
        // suppressed at mint time", and a page that recomputed it would lose the
        // first term the moment the window closed.
        quietSuppressed: row.quiet_suppressed === true,
        link: deepLinkView(row.deep_link, routes),
      };
    });
}

/** Cards shown when Unread only is on. Engine rows use reading.kind; the old feed uses read. */
export function unreadCards<T extends { reading?: UpdateReading | undefined; read?: boolean | undefined }>(
  cards: readonly T[],
  unreadOnly = false,
): T[] {
  if (!unreadOnly) return [...cards];
  return cards.filter((card) => (card.reading ? card.reading.kind === "unread" : !card.read));
}

function updateCard(row: UpdateCardInput, zone: string): NotificationCard {
  return {
    id: row.id,
    kind: row.kind,
    canMarkRead: row.kind !== "attention_review",
    // Every row is an update, so only another kind, such as Tour feedback, is labeled.
    severityLabel: row.label === "Update" ? null : row.label,
    reason: row.title,
    subject: row.why,
    at: row.at,
    clock: formatClock(row.at, zone),
    reading: row.reading,
    readClock: row.reading.kind === "read" ? formatClock(row.reading.at, zone) : null,
    link: row.link,
    delivery: [],
    details: {},
  };
}

export function updateFailure(
  error: unknown,
): { kind: "missing" } | { kind: "conflict" } | { kind: "invalid_fields"; fields: string[] } | { kind: "unavailable" } {
  const err = isRecord(error) ? error : null;
  const payload = err && isRecord(err.payload) ? err.payload : null;
  const code = payload?.error;
  if (err?.status === 404 && code === "not_found") return { kind: "missing" };
  if (err?.status === 409 && code === "version_conflict") return { kind: "conflict" };
  if (err?.status === 400 && code === "invalid_field_value") {
    return {
      kind: "invalid_fields",
      fields: Array.isArray(payload?.fields) ? payload.fields.filter(isText) : [],
    };
  }
  return { kind: "unavailable" };
}

export function parseUpdatesCount(payload: unknown): { unread_count: number } {
  if (!isRecord(payload) || !isCount(payload.unread_count)) throw new Error("Invalid update count");
  return { unread_count: payload.unread_count };
}

function isDocUpdateLink(href: unknown, kind: unknown): boolean {
  if (!isText(href) || !href.startsWith("/doc-chats?")) return false;
  const query = href.slice("/doc-chats?".length);
  const params = new URLSearchParams(query);
  const allowed = ["chat", "turn", "child_job", "question"];
  const chat = params.get("chat");
  if (params.toString() !== query || !chat || !UUID.test(chat)) return false;
  if (
    [...params].some(([key, value]) => !allowed.includes(key) || !UUID.test(value) || params.getAll(key).length !== 1)
  ) {
    return false;
  }
  if (params.has("child_job") && !params.has("turn")) return false;
  return !params.has("question") || (kind === "doc_skill_question" && params.has("child_job"));
}

function resolveReviewId(
  row: Record<string, unknown>,
  ask: Record<string, unknown> | null,
  proposal: unknown,
  tier: unknown,
): string | null {
  if (typeof proposal !== "string" || !UUID.test(proposal)) return null;
  const askDestination = ask && isRecord(ask.destination) ? ask.destination : null;
  const matchesEndpoint =
    row.open_url === `/api/engine/proposals/${proposal}` &&
    (ask ? askDestination?.proposal_id === proposal : row.item_id === `suggestion:${proposal}`);
  return matchesEndpoint || (row.item_id === `suggestion:${proposal}` && Boolean(tier))
    ? `suggestion:${proposal}`
    : null;
}

function resolveUpdateLink(
  row: Record<string, unknown>,
  ask: Record<string, unknown> | null,
  proposal: unknown,
  proposalAsk: boolean,
  tier: unknown,
): { exactReview: string | null; link: DeepLinkView; validLink: boolean } {
  const reviewId = resolveReviewId(row, ask, proposal, tier);
  const draftId =
    typeof row.source_id === "string" && UUID.test(row.source_id) && row.item_id === `reply_draft:${row.source_id}`
      ? row.item_id
      : null;
  const exactReview = reviewId || (tier ? draftId : null);
  const link: DeepLinkView = exactReview
    ? {
        path: isText(row.open_url) ? row.open_url : exactReview,
        href:
          reviewId && typeof proposal === "string"
            ? proposalReviewHref(proposal)
            : `/inbox/card/${encodeURIComponent(exactReview)}`,
        label: proposalAsk ? "Open proposal" : "Open review",
      }
    : deepLinkView(row.open_url);
  const doc = row.kind === "doc_skill_question" || row.kind === "doc_skill_result" || row.kind === "doc_child_job";
  const askDestination = ask && isRecord(ask.destination) ? ask.destination : null;
  const validLink = ask
    ? ask.id === row.source_id && askDestination?.open_url === row.open_url
    : Boolean(exactReview) ||
      (doc ? isDocUpdateLink(row.open_url, row.kind) : Boolean(link.href?.startsWith("/deals?deal=")));
  return { exactReview, link, validLink };
}

function resolveUpdateKind(
  row: Record<string, unknown>,
  ask: Record<string, unknown> | null,
  attentionReview: boolean,
): ParsedUpdate["kind"] {
  if (ask) return "partner_ask";
  if (attentionReview) return "attention_review";
  return row.kind_label === "Tour feedback" ? "tour_feedback" : "home_update";
}

function validUpdateReadState(row: Record<string, unknown>, attentionReview: boolean, readAt: unknown): boolean {
  return attentionReview ? typeof row.unseen === "boolean" : readAt === null || isDate(readAt);
}

function buildParsedUpdate(
  row: Record<string, unknown>,
  id: string,
  activityAt: string,
  ask: Record<string, unknown> | null,
  attentionReview: boolean,
  exactReview: string | null,
  link: DeepLinkView,
  unread: boolean,
  readAt: unknown,
): ParsedUpdate {
  const why = isText(row.why) ? row.why : isText(row.context_label) ? row.context_label : "";
  return {
    id,
    kind: resolveUpdateKind(row, ask, attentionReview),
    title: isText(row.title) ? row.title : "Deal update",
    why,
    label: isText(row.kind_label) ? row.kind_label : "Update",
    at: activityAt,
    link: { ...link, label: !exactReview && isText(row.primary_action) ? row.primary_action : link.label },
    reading: unread ? { kind: "unread" } : { kind: "read", at: typeof readAt === "string" ? readAt : null },
  };
}

function parseSingleUpdate(row: unknown, tier: unknown): ParsedUpdate {
  if (!isRecord(row)) throw new Error("Invalid update");
  const ask = row.kind === "partner_ask" && isRecord(row.partner_ask) ? row.partner_ask : null;
  const readAt = ask ? ask.first_read_at : row.read_at;
  const proposal = ask ? row.proposal_id : row.source_id;
  const askSource = ask && isRecord(ask.source) ? ask.source : null;
  const proposalAsk = askSource?.kind === "proposal" && askSource.proposal_id === proposal;
  const { exactReview, link, validLink } = resolveUpdateLink(row, ask, proposal, proposalAsk, tier);
  const attentionReview = Boolean(tier) && !ask && (Boolean(exactReview) || row.kind === "doc_child_job");
  if (
    typeof row.source_id !== "string" ||
    !UUID.test(row.source_id) ||
    !link.href ||
    !isDate(row.activity_at) ||
    !validLink ||
    !validUpdateReadState(row, attentionReview, readAt)
  ) {
    throw new Error("Invalid update");
  }
  const unread = (Boolean(tier) || proposalAsk) && typeof row.unseen === "boolean" ? row.unseen : readAt === null;
  return buildParsedUpdate(
    row,
    row.source_id,
    row.activity_at,
    ask,
    attentionReview,
    exactReview,
    link,
    unread,
    readAt,
  );
}

export function parseUpdates(
  payload: unknown,
  { tier }: { tier?: unknown } = {},
): { unread_count: number; updates: ParsedUpdate[]; next_before?: string } {
  if (!isRecord(payload) || !isCount(payload.unread_count) || !Array.isArray(payload.updates)) {
    throw new Error("Invalid update list");
  }
  const updates = new Map<string, ParsedUpdate>();
  for (const row of payload.updates) {
    const parsed = parseSingleUpdate(row, tier);
    if (!updates.has(parsed.id)) updates.set(parsed.id, parsed);
  }
  const cursor = payload.next_before ?? null;
  if (cursor !== null && !isText(cursor)) throw new Error("Invalid update cursor");
  return {
    unread_count: payload.unread_count,
    updates: [...updates.values()],
    ...(cursor ? { next_before: cursor } : {}),
  };
}

export function parseFilings(
  payload: unknown,
  day: string,
): { filings: Record<string, unknown>[]; checked_count: number; total_count: number } {
  if (
    !isRecord(payload) ||
    payload.day !== day ||
    !Array.isArray(payload.filings) ||
    !isCount(payload.checked_count) ||
    !isCount(payload.total_count) ||
    payload.filings.length !== payload.total_count ||
    payload.filings.filter((row) => isRecord(row) && row.checked_at != null).length !== payload.checked_count
  ) {
    throw new Error("Invalid filing list");
  }
  const filings = payload.filings.map((row) => {
    if (
      !isRecord(row) ||
      typeof row.change_id !== "string" ||
      !/^\d+$/.test(row.change_id) ||
      !isDate(row.filed_at) ||
      (row.checked_at !== null && !isDate(row.checked_at)) ||
      typeof row.deal_id !== "string" ||
      !UUID.test(row.deal_id) ||
      typeof row.activity_id !== "string" ||
      !UUID.test(row.activity_id) ||
      (row.open_url !== null && row.open_url !== `/deals?deal=${row.deal_id}&email=${row.activity_id}`)
    ) {
      throw new Error("Invalid filing");
    }
    return row;
  });
  return { filings, checked_count: payload.checked_count, total_count: payload.total_count };
}

export function parseMarkedUpdates(
  payload: unknown,
  ids: readonly string[],
): { ok: true; replayed: boolean; unread_count: number; readTimes: Map<string, string> } {
  if (!isRecord(payload) || payload.ok !== true || !isCount(payload.unread_count) || !Array.isArray(payload.updates)) {
    throw new Error("Invalid read receipt");
  }
  const entries: [string, string][] = [];
  for (const row of payload.updates) {
    if (!isRecord(row) || typeof row.id !== "string" || !UUID.test(row.id) || !isDate(row.read_at)) {
      throw new Error("Invalid read receipt");
    }
    entries.push([row.id, row.read_at]);
  }
  const readTimes = new Map(entries);
  if (readTimes.size !== ids.length || !ids.every((id) => readTimes.has(id)))
    throw new Error("Incomplete read receipt");
  return { ok: true, replayed: payload.replayed === true, unread_count: payload.unread_count, readTimes };
}

/* -------------------------------------------------------------- the UX20 states */

/**
 * The refusal a failed read is turned into, from the STATUS and the CODE alone.
 * The server's prose never travels: a 500's body is written for whoever
 * maintains the verb, and this page prints at partners.
 *
 *  - 401/403 is a DECISION taken before the verb ran. Nothing was read.
 *  - any other HTTP status means the page could not read the feed.
 *  - `notification_feed_unavailable` is the shaper's own refusal: the answer
 *    could not be shaped, so the page shows nothing rather than a guess.
 */
export function classifyReadFailure(error: unknown): { state: "unknown" | "refused" | "unavailable"; reason: string } {
  const err = isRecord(error) ? error : null;
  const payload = err && isRecord(err.payload) ? err.payload : null;
  const code = payload?.error || null;
  const status = Number(err?.status ?? 0) || null;
  if (code === "notification_feed_unavailable") return { state: "unknown", reason: FEED_STATES.unknown };
  if (status === 401 || status === 403) return { state: "refused", reason: FEED_STATES.refused };
  if (status) return { state: "unavailable", reason: FEED_STATES.unavailable };
  return { state: "unknown", reason: REFUSAL_SENTENCE };
}

/** The eight states UX20 demands, each with the sentence the page renders. */
export const FEED_STATES = Object.freeze({
  loading: "Loading notifications…",
  empty: "No notifications",
  no_match: "No matching notifications",
  stale: "Updating…",
  unavailable: "Couldn't load updates",
  refused: "Unavailable for this account",
  unknown: "Couldn't load updates",
  partial: "More notifications available",
});

/**
 * Which of the eight states this page is in. Order is the whole design: a
 * refusal outranks an empty list, because an empty list drawn over a refusal
 * would read as "you have nothing" when the truth is "we were not told".
 */
export function feedState(
  read: { state?: string | undefined; payload?: unknown; refreshing?: boolean | undefined } = {},
  {
    after = null,
    limit = null,
    unreadOnly = false,
  }: { after?: string | null | undefined; limit?: number | null | undefined; unreadOnly?: boolean | undefined } = {},
): { state: string; sentence: string | null } {
  const payload = read.state === "read" && validFeedPayload(read.payload) ? read.payload : null;
  if (read.state === "refused") return { state: "refused", sentence: FEED_STATES.refused };
  if (read.state === "unavailable") return { state: "unavailable", sentence: FEED_STATES.unavailable };
  if (read.state === "unknown") return { state: "unknown", sentence: FEED_STATES.unknown };
  if (read.state === "pending") {
    if (!payload && !read.payload) return { state: "loading", sentence: FEED_STATES.loading };
  }
  if (read.refreshing === true && payload) return { state: "stale", sentence: FEED_STATES.stale };
  if (!payload) return { state: "loading", sentence: FEED_STATES.loading };
  const list = feedRows(payload);
  const rows = Array.isArray(list) ? list.length : 0;
  if (rows === 0) {
    return isText(after)
      ? { state: "no_match", sentence: FEED_STATES.no_match }
      : { state: "empty", sentence: FEED_STATES.empty };
  }
  if (unreadOnly && unreadCards(notificationCards(payload), true).length === 0) {
    return { state: "empty", sentence: "No unread updates" };
  }
  if (typeof limit === "number" && Number.isInteger(limit) && rows >= limit && payload.unread_count > rows) {
    return {
      state: "partial",
      sentence: `${FEED_STATES.partial} It shows ${rows} of ${payload.unread_count} unread.`,
    };
  }
  return { state: "ready", sentence: null };
}

/* ------------------------------------------------------ accountable activity */

/**
 * The activity stream, as *actor · verb · subject · time*. It is deliberately
 * NOT merged into the feed: a notification is addressed to you, and an event is
 * something that happened.
 */
// A partner reads by name; another simple account slug reads as a word. Any
// other actor reference is an identifier and stays in Details.
const activityActor = (actor: unknown): string =>
  !isText(actor)
    ? "Unattributed"
    : (knownAuthor(actor) ?? (/^[a-z]+$/.test(actor) ? partnerName(actor) : "Recorded actor"));

export function activityRows(events: unknown, zone = BUSINESS_TIME_ZONE) {
  return (Array.isArray(events) ? events : [])
    .filter((row): row is Record<string, unknown> & { verb: string } => isRecord(row) && isText(row.verb))
    .slice(-12)
    .reverse()
    .map((row) => ({
      id: isText(row.id) ? row.id : `${String(row.subject_id)}@${String(row.recorded_at)}`,
      actor: activityActor(row.actor),
      verb: changeAction(row),
      subject: recordLabel(row.subject_type),
      details: {
        actor: row.actor || null,
        verb: row.verb,
        subjectType: row.subject_type || null,
        subjectRef: row.subject_id || null,
      },
      at: row.recorded_at,
      clock: formatClock(row.recorded_at, zone),
    }));
}

// Only a partner's sign-in slug reads as a first name; anyone else keeps the name as recorded.
const changeActor = (who: string): string => (/^(joe|dell)$/i.test(who.trim()) ? partnerName(who) : who);

export type ChangeRow = {
  id: string;
  actor: string;
  verb: string;
  subject: string;
  at: string;
  link: ReturnType<typeof deepLinkView>;
  details: Record<string, never>;
};

export function parseChangesPage(page: unknown): {
  changes: ChangeRow[];
  cursor: { kind: "end" } | { kind: "more"; before: string };
} {
  if (!isRecord(page) || !Array.isArray(page.changes) || (page.next_before !== null && !isText(page.next_before))) {
    throw new Error("Invalid changes page");
  }
  const changes: ChangeRow[] = page.changes.map((row) => {
    if (!isRecord(row)) throw new Error("Invalid change");
    const link = deepLinkView(row.open_url);
    if (
      !isText(row.id) ||
      !isText(row.what) ||
      !isText(row.record) ||
      !(isText(row.who) || isText(row.job)) ||
      !link.href ||
      !isDate(row.changed_at)
    ) {
      throw new Error("Invalid change");
    }
    return {
      id: row.id,
      actor: isText(row.who) ? changeActor(row.who) : (knownAuthor(row.job) ?? "Automatically"),
      verb: row.what,
      subject: row.record,
      at: row.changed_at,
      link,
      details: {},
    };
  });
  const cursor: { kind: "end" } | { kind: "more"; before: string } =
    page.next_before === null ? { kind: "end" } : { kind: "more", before: page.next_before };
  return { changes, cursor };
}

export function changeRows<T extends { at: unknown }>(
  changes: readonly T[],
  zone = BUSINESS_TIME_ZONE,
): (T & { clock: string | null })[] {
  return changes.map((row) => ({ ...row, clock: formatClock(row.at, zone) }));
}

const calendarDay = (value: string | number | Date, zone: string): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(value),
  );

/** The day a row belongs to, as a partner says it: Today, Yesterday, a weekday this week, then the date. */
export function dayHeading(
  value: unknown,
  zone = BUSINESS_TIME_ZONE,
  now: Date | string | number = new Date(),
): string {
  if (!isDate(value)) return "Date not recorded";
  const [day, today] = [calendarDay(value, zone), calendarDay(now, zone)];
  const daysAgo = Math.round((Date.parse(today) - Date.parse(day)) / 86_400_000);
  if (daysAgo === 0) return "Today";
  if (daysAgo === 1) return "Yesterday";
  const date = new Date(value);
  if (daysAgo > 1 && daysAgo < 7)
    return new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "long" }).format(date);
  const year: Intl.DateTimeFormatOptions = day.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" };
  return new Intl.DateTimeFormat("en-US", { timeZone: zone, month: "short", day: "numeric", ...year }).format(date);
}

/** Newest-first rows split into runs that share a day, in the same order. */
export function groupByDay<T extends { at: unknown }>(
  rows: readonly T[],
  zone = BUSINESS_TIME_ZONE,
  now: Date | string | number = new Date(),
): { day: string; rows: T[] }[] {
  const groups: { day: string; rows: T[] }[] = [];
  for (const row of rows) {
    const day = dayHeading(row.at, zone, now);
    const tail = groups.at(-1);
    if (tail && tail.day === day) tail.rows.push(row);
    else groups.push({ day, rows: [row] });
  }
  return groups;
}

const ASSISTANT = knownAuthor("agent");

/** Changes in a row by one actor with one action fold into one group, and so does any run of the assistant's own work. */
export function foldChanges<T extends { actor: string; verb: string }>(rows: readonly T[]): T[][] {
  const groups: T[][] = [];
  for (const row of rows) {
    const tail = groups.at(-1);
    const last = tail?.[0];
    if (tail && last?.actor === row.actor && (row.actor === ASSISTANT || last.verb === row.verb)) tail.push(row);
    else groups.push([row]);
  }
  return groups;
}

// The engine words each change as a phrase; these name its kind, broadest last.
const RUN_KINDS: readonly [RegExp, string, string][] = [
  [/^added a next step\b/, "added", "next step"],
  [/^finished the next step\b/, "finished", "next step"],
  [/\bthe next step\b/, "updated", "next step"],
  [/^opened the deal\b/, "opened", "deal"],
  [/^moved the deal\b/, "moved", "deal"],
  [/\bthe deal\b/, "updated", "deal"],
  [/^added a note\b/, "added", "note"],
];
const listed = (items: readonly string[]): string => new Intl.ListFormat("en", { type: "conjunction" }).format(items);

/** The one line a run of the assistant's work reads as, such as "The assistant added 2 next steps and moved 1 deal"; null for any other group. */
export function assistantRunLine(group: readonly { actor: string; verb: string }[]): string | null {
  if (group.length < 2 || group[0]?.actor !== ASSISTANT) return null;
  const counts = new Map<string, { did: string; noun: string; n: number }>();
  for (const { verb } of group) {
    const [, did, noun] = RUN_KINDS.find(([kind]) => kind.test(verb)) ?? [null, "made", "change"];
    const kind = `${did} ${noun}`;
    counts.set(kind, { did, noun, n: (counts.get(kind)?.n ?? 0) + 1 });
  }
  return `The assistant ${listed([...counts.values()].map(({ did, noun, n }) => `${did} ${n} ${noun}${n === 1 ? "" : "s"}`))}`;
}

/** The records a group touched, named once each: two and a count past three. */
export function groupRecords(group: readonly { subject: string }[]): string {
  const names = [...new Set(group.map((row) => row.subject))];
  return listed(names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names);
}

/* -------------------------------------------------------------- the one write */

/** One operation per notification id, so two cards never share a key. */
export function acknowledgeOperationKey(id: string): string {
  return `notifications:ack:${id}`;
}

/**
 * The arguments for `acknowledge-notification`, or the refusal. The verb
 * declares exactly two fields and refuses any other, and the kernel mints the
 * idempotency key, so nothing here adds, defaults or trims one into shape.
 */
export const ID_REFUSAL = "A notification is identified by the id the feed returned. Nothing was sent.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function acknowledgeArgs(
  id: unknown,
): { ok: false; message: string } | { ok: true; args: { notification_id: string } } {
  const value = String(id || "").trim();
  if (!UUID.test(value)) return { ok: false, message: ID_REFUSAL };
  return { ok: true, args: { notification_id: value } };
}

/* ------------------------------------------ the preference form (WR-000116) */

type RawPreferencePayload = {
  ok: true;
  exists: boolean;
  device_opt_in: boolean;
  version: number;
  timezone: string;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  quiet_now?: unknown;
};

/**
 * `read-notification-preferences`' own shape, and `set-notification-preference`'s
 * too — the set answer is the same object minus `quiet_now` and plus
 * `deduplicated`, so `quiet_now` is read with `=== true` and never required.
 * `exists` is a first-class boolean here because "no row yet" is an answer the
 * page prints, not a hole it fills in.
 */
export function validPreferencePayload(payload: unknown): payload is RawPreferencePayload {
  if (!isRecord(payload)) return false;
  if (payload.ok !== true) return false;
  if (typeof payload.exists !== "boolean") return false;
  if (typeof payload.device_opt_in !== "boolean") return false;
  if (typeof payload.version !== "number" || !Number.isInteger(payload.version) || payload.version < 1) return false;
  if (!isText(payload.timezone)) return false;
  for (const field of ["quiet_hours_start", "quiet_hours_end"] as const) {
    const value = payload[field];
    if (value !== null && typeof value !== "string") return false;
  }
  return true;
}

/**
 * A stored `time` reaches the browser as `HH:MM:SS`, and the verb accepts
 * `HH:MM`. This is the ONE place the two spellings meet; a null stays null,
 * and anything that is not a clock time is null rather than a guess.
 */
const CLOCK = /^([01][0-9]|2[0-3]):([0-5][0-9])(?::[0-5][0-9](?:\.\d+)?)?$/;
export function toInputTime(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  const match = CLOCK.exec(text);
  if (match) return `${match[1]}:${match[2]}`;
  // "10:00 PM", "10:00pm", "10 PM" and "10pm" are the same clock time.
  const twelveHour = /^(0?[1-9]|1[0-2])(?::([0-5][0-9]))?\s*([AP])\.?\s*M\.?$/i.exec(text);
  const meridian = twelveHour?.[3];
  if (!twelveHour || !meridian) return null;
  const hour = (Number(twelveHour[1]) % 12) + (meridian.toUpperCase() === "P" ? 12 : 0);
  return `${String(hour).padStart(2, "0")}:${twelveHour[2] || "00"}`;
}

export function preferenceTimeLabel(value: unknown): string {
  const time = toInputTime(value);
  if (!time) return "";
  const [hour, minute] = time.split(":");
  return `${Number(hour) % 12 || 12}:${minute} ${Number(hour) < 12 ? "AM" : "PM"}`;
}

const ENGINE_CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const isSweepTimes = (times: unknown): times is string[] =>
  Array.isArray(times) &&
  times.length >= 1 &&
  times.length <= 4 &&
  times.every(
    (time, index): time is string =>
      typeof time === "string" &&
      ENGINE_CLOCK.test(time) &&
      (index === 0 || (typeof times[index - 1] === "string" && times[index - 1] < time)),
  );

const SWEEP_TIMES_REFUSAL = "Enter one to four sweep times in order, using HH:MM and commas.";

export function parseEnginePreference(payload: unknown): PreferenceView {
  if (
    !isRecord(payload) ||
    !isText(payload.time_zone) ||
    typeof payload.push_to_device !== "boolean" ||
    !isCount(payload.base_version) ||
    (payload.sweep_times !== undefined && !isSweepTimes(payload.sweep_times)) ||
    !(
      payload.quiet_from === null ||
      (typeof payload.quiet_from === "string" && ENGINE_CLOCK.test(payload.quiet_from))
    ) ||
    !(
      payload.quiet_until === null ||
      (typeof payload.quiet_until === "string" && ENGINE_CLOCK.test(payload.quiet_until))
    )
  ) {
    throw new Error("Invalid preferences");
  }
  return {
    deviceOptIn: payload.push_to_device,
    start: payload.quiet_from,
    end: payload.quiet_until,
    timezone: payload.time_zone,
    ...(payload.sweep_times !== undefined ? { sweepTimes: payload.sweep_times } : {}),
    version: payload.base_version,
    quietHoursSet: payload.quiet_from !== null && payload.quiet_until !== null,
  };
}

export function preferenceView(payload: unknown): PreferenceView | null {
  if (!validPreferencePayload(payload)) return null;
  const start = toInputTime(payload.quiet_hours_start);
  const end = toInputTime(payload.quiet_hours_end);
  return {
    exists: payload.exists,
    deviceOptIn: payload.device_opt_in,
    start,
    end,
    timezone: payload.timezone,
    version: payload.version,
    quietNow: payload.quiet_now === true,
    quietHoursSet: start !== null && end !== null,
  };
}

/**
 * A human-readable summary. The compare-and-swap version belongs in Details.
 */
export function preferenceSummary(
  view: PreferenceView | null | undefined,
  options?: { includeDevicePush?: boolean },
): string {
  if (!view) return "";
  const window = view.quietHoursSet
    ? `Quiet hours ${preferenceTimeLabel(view.start)} to ${preferenceTimeLabel(view.end)}`
    : "No quiet hours set";
  const device = options?.includeDevicePush ? ` · device push ${view.deviceOptIn ? "on" : "off"}` : "";
  const schedule = view.sweepTimes ? ` · Sweeps ${view.sweepTimes.join(", ")} Central` : "";
  return `${window}${device}${schedule}`;
}

/** The five states the panel can be in, each with the sentence it renders. */
export const PREFERENCE_STATES = Object.freeze({
  loading: "Loading preferences…",
  ready: null,
  unavailable: "Preferences temporarily unavailable",
  refused: "Unavailable for this account",
  unknown: "Preferences temporarily unavailable",
});

export function classifyPreferenceReadFailure(error: unknown): { state: "unknown" | "refused" | "unavailable" } {
  const err = isRecord(error) ? error : null;
  const payload = err && isRecord(err.payload) ? err.payload : null;
  const code = payload?.error || null;
  const status = Number(err?.status ?? 0) || null;
  if (code === "notification_preferences_unavailable") return { state: "unknown" };
  if (status === 401 || status === 403) return { state: "refused" };
  if (status) return { state: "unavailable" };
  return { state: "unknown" };
}

export function preferenceState(
  read: { state?: string | undefined; payload?: unknown } = {},
  model: PreferenceView | null = preferenceView(read.payload),
): { state: string; sentence: string | null } {
  if (read.state === "read" && model) return { state: "ready", sentence: null };
  if (read.state === "refused" || read.state === "unavailable" || read.state === "unknown") {
    return { state: read.state, sentence: PREFERENCE_STATES[read.state] };
  }
  return { state: "loading", sentence: PREFERENCE_STATES.loading };
}

/* ------------------------------------------------------- the preference write */

/** One operation key for the whole form: two saves are the same operation. */
export const PREFERENCE_OPERATION_KEY = "notifications:preference";

export const BASE_VERSION_REFUSAL =
  "This form has not read your preferences yet, so it holds no version to save against. Nothing was sent.";
export const TIME_REFUSAL = "Enter a time with AM or PM, such as 10:00 PM. Nothing was sent.";

export type PreferenceFormInput = {
  device_opt_in?: unknown;
  clear_quiet_hours?: unknown;
  quiet_hours_start?: unknown;
  quiet_hours_end?: unknown;
  sweep_times?: unknown;
};

/**
 * The arguments for `set-notification-preference`, or the refusal.
 *
 * A half pair — a start with no end — is DELIBERATELY sent, because
 * `notification_preference_quiet_hours_incomplete` is the record layer's own
 * refusal and rendering it by name is what proves the page is reading the
 * store's answer instead of guessing it. `base_version` comes from the last
 * READ, never from a caller.
 */
export function setPreferenceArgs(
  form: PreferenceFormInput = {},
  view: { version?: unknown } | null = null,
):
  | { ok: false; message: string; field?: string }
  | {
      ok: true;
      args: {
        base_version: number;
        device_opt_in?: boolean;
        clear_quiet_hours?: boolean;
        quiet_hours_start?: string;
        quiet_hours_end?: string;
      };
    } {
  if (!view || typeof view.version !== "number" || !Number.isInteger(view.version)) {
    return { ok: false, message: BASE_VERSION_REFUSAL };
  }
  const args: {
    base_version: number;
    device_opt_in?: boolean;
    clear_quiet_hours?: boolean;
    quiet_hours_start?: string;
    quiet_hours_end?: string;
  } = { base_version: view.version };
  if (typeof form.device_opt_in === "boolean") args.device_opt_in = form.device_opt_in;
  if (form.clear_quiet_hours === true) {
    args.clear_quiet_hours = true;
    return { ok: true, args };
  }
  const fieldMap = { quiet_hours_start: "quiet_from", quiet_hours_end: "quiet_until" } as const;
  for (const field of ["quiet_hours_start", "quiet_hours_end"] as const) {
    const raw = typeof form[field] === "string" ? form[field].trim() : "";
    if (raw === "") continue;
    const time = toInputTime(raw);
    if (!time) return { ok: false, message: TIME_REFUSAL, field: fieldMap[field] };
    args[field] = time;
  }
  return { ok: true, args };
}

export const QUIET_PAIR_REFUSAL = "Quiet hours need a start and an end that differ, or neither. Nothing was sent.";

function parseQuietRange(
  from: string,
  until: string,
):
  | { ok: false; message: string; field: string; fields: string[] }
  | { ok: true; quiet_from: string | null; quiet_until: string | null } {
  const quiet_from = from ? toInputTime(from) : null;
  const quiet_until = until ? toInputTime(until) : null;
  const badTimes = [...(from && !quiet_from ? ["quiet_from"] : []), ...(until && !quiet_until ? ["quiet_until"] : [])];
  if (badTimes[0]) return { ok: false, message: TIME_REFUSAL, field: badTimes[0], fields: badTimes };
  if ((quiet_from === null) !== (quiet_until === null)) {
    const missing = quiet_from === null ? "quiet_from" : "quiet_until";
    return { ok: false, message: QUIET_PAIR_REFUSAL, field: missing, fields: [missing] };
  }
  if (quiet_from && quiet_from === quiet_until) {
    return { ok: false, message: QUIET_PAIR_REFUSAL, field: "quiet_from", fields: ["quiet_from", "quiet_until"] };
  }
  return { ok: true, quiet_from, quiet_until };
}

/** The engine save sends all four fields, so blanks mean no quiet hours. */
export function enginePreferenceArgs(
  form: PreferenceFormInput = {},
  view: PreferenceView | null = null,
):
  | { ok: false; message: string; field?: string; fields?: string[] }
  | {
      ok: true;
      args: {
        sweep_times?: string[];
        base_version: number;
        time_zone: string;
        quiet_from: string | null;
        quiet_until: string | null;
        push_to_device: boolean;
      };
    } {
  if (!view || !Number.isInteger(view.version)) return { ok: false, message: BASE_VERSION_REFUSAL };
  const typed = (value: unknown) => (form.clear_quiet_hours !== true && typeof value === "string" ? value.trim() : "");
  const range = parseQuietRange(typed(form.quiet_hours_start), typed(form.quiet_hours_end));
  if (!range.ok) return range;
  const sweep_times =
    view.sweepTimes &&
    (typeof form.sweep_times === "string" ? form.sweep_times.split(",").map((time) => time.trim()) : view.sweepTimes);
  if (sweep_times && !isSweepTimes(sweep_times)) {
    return { ok: false, message: SWEEP_TIMES_REFUSAL, field: "sweep_times" };
  }
  return {
    ok: true,
    args: {
      ...(sweep_times ? { sweep_times } : {}),
      base_version: view.version,
      time_zone: view.timezone,
      quiet_from: range.quiet_from,
      quiet_until: range.quiet_until,
      push_to_device: typeof form.device_opt_in === "boolean" ? form.device_opt_in : view.deviceOptIn,
    },
  };
}

/**
 * Every refusal `ops.set_notification_preference` can return, in this page's
 * plain English. A reason id this page has not been taught is named as itself:
 * a refusal the record layer issued is still a refusal, and swallowing it would
 * leave a person looking at a form that did nothing and said nothing.
 */
export const PREFERENCE_REFUSALS: Readonly<Record<string, string>> = Object.freeze({
  // F2: the discard is STATED. A conflict repaints the four controls from the
  // record layer's answer, so anything typed and not saved is gone, and a page
  // that dropped it silently would look like it had simply ignored the person.
  // The values are not preserved across the re-read on purpose: the whole point
  // of the re-read is that the person is deciding again against what the record
  // layer actually holds, and a form that kept the old typing over fresh values
  // would invite saving a change that was composed against a picture that is no
  // longer true.
  version_conflict: "Preferences changed elsewhere. Your changes were not saved.",
  notification_preference_quiet_hours_incomplete:
    "Quiet hours are two times. Set a start and an end together, or clear them together. Nothing was saved.",
  notification_preference_quiet_hours_conflicting_request: "Quiet hours could not be saved.",
  notification_preference_timezone_unknown: "Timezone unavailable. Preferences were not saved.",
  notification_preference_idempotency_key_required: "Preferences were not saved.",
  notification_preference_idempotency_key_reused: "Preferences were not saved.",
  notification_preference_not_set: "Preferences were not saved.",
});

export const VERSION_CONFLICT = "version_conflict";

/**
 * The refusal, from EITHER shape it can arrive in: the thrown client error
 * (`payload.error`) or the command kernel's settled outcome (`code`), because
 * the kernel classifies `version_conflict` as a CONFLICT and never lets the
 * raw error out. One function reads both so the sentence cannot depend on
 * which door the page happened to come through.
 */
export function classifyPreferenceFailure(source: unknown): {
  code: string | null;
  conflict: boolean;
  currentVersion: number | null;
  message: string;
} {
  const src = isRecord(source) ? source : null;
  const payload = src && isRecord(src.payload) ? src.payload : {};
  const conflict = src && isRecord(src.conflict) ? src.conflict : null;
  const code = isText(payload.error) ? payload.error : isText(src?.code) ? src.code : null;
  const currentVersion =
    typeof payload.current_version === "number" && Number.isInteger(payload.current_version)
      ? payload.current_version
      : typeof conflict?.current_version === "number" && Number.isInteger(conflict.current_version)
        ? conflict.current_version
        : null;
  return {
    code,
    conflict: code === VERSION_CONFLICT,
    currentVersion,
    message: code ? PREFERENCE_REFUSALS[code] || "Preferences were not saved." : REFUSAL_SENTENCE,
  };
}

/* --------------------------------------------------------- quiet, right now */

/**
 * Whether quiet hours cover this instant. BOTH doors answer it and they are
 * read on one snapshot each, so either saying yes is yes; the page never
 * computes it from a clock of its own.
 */
export function quietNowBanner(feedPayload: unknown, preferencePayload: unknown): string | null {
  const fromFeed = isRecord(feedPayload) && feedPayload.quiet_now === true;
  const fromPreference = isRecord(preferencePayload) && preferencePayload.quiet_now === true;
  return fromFeed || fromPreference ? QUIET_NOW_BANNER : null;
}

/**
 * A resumed read may advance the current version while a person still holds
 * fields typed against an older one. Keep that draft's base for the record
 * layer's compare-and-swap. An untouched form uses the current read.
 */
export function preferenceSaveView<T extends { version: number }>(
  currentView: T | null | undefined,
  draftBaseVersion: unknown,
): T | null {
  if (!currentView) return null;
  return typeof draftBaseVersion === "number" && Number.isInteger(draftBaseVersion) && draftBaseVersion >= 0
    ? { ...currentView, version: draftBaseVersion }
    : currentView;
}
