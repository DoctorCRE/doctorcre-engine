import { z } from "zod";
import type { DealDecisions } from "../../../../shared/doc-deal-decisions.ts";
import {
  type HomeCardGroup,
  type HomeContact,
  type HomeDashboardCard,
  type HomeQuietFollowUp,
  type HomeTaskCategory,
  type HomeWarmReply,
  type MeetingPrepBrief,
  readHomeStepDirection,
} from "../../../../shared/home.ts";
import { LEAD_CALL_LIST_VERSION, type LeadCallListItem } from "../../../../shared/leads.ts";
import { decodeRecordInsight } from "../../../../shared/record-insight.ts";
import { reportAppFailure } from "../failure-report.ts";
import type { RankedRow, ReadyDocWork } from "./doc-work-client.ts";
import { parseHomeDocNotes, parseHomeDocNotice } from "./home-doc-note.ts";
import {
  type AutomaticResolution,
  askConflictStep,
  type CoveredCard,
  type CoveredStep,
  type DashboardSnapshot,
  type HomeTileName,
  type InboxItem,
  object,
  type PartnerAsk,
  parseAskReadReceipt,
  parseAskReceipt,
  parseCoveredCard,
  parseEngineDashboardCard,
  validHomeStakeAmounts,
} from "./inbox.tsx";
import { groupDeskRows, type MoveFilter, moveMatches, type QueueMove, rankedMove } from "./move-queue.ts";

const dashboardTiles: readonly HomeTileName[] = ["reminders", "inbox", "waiting"];
type DashboardCard = Record<string, unknown> & HomeDashboardCard;
const unavailable = "Reminders and Inbox unavailable.";

function isDashboardCard(item: unknown): item is DashboardCard {
  return (
    object(item) &&
    typeof item.card_id === "string" &&
    Boolean(item.card_id.trim()) &&
    typeof item.item_id === "string" &&
    Boolean(item.item_id.trim())
  );
}

function cards(group: unknown): DashboardCard[] {
  const itemField: keyof HomeCardGroup<DashboardCard> = "items";
  if (!object(group)) throw Error(unavailable);
  const items = group[itemField];
  if (!Array.isArray(items) || group.count !== items.length || !items.every(isDashboardCard)) throw Error(unavailable);
  return items;
}

export async function request(path: string, init: RequestInit): Promise<Response> {
  const { sessionFetch } = await import(new URL("./ui-private-session.generated.js", import.meta.url).href);
  return sessionFetch(path, {
    ...init,
    signal: AbortSignal.any([AbortSignal.timeout(10_000), ...(init.signal ? [init.signal] : [])]),
  });
}

export type DailyCallTarget = Omit<LeadCallListItem, "reason_kind" | "owner_slug"> & {
  reason_kind?: LeadCallListItem["reason_kind"];
};
const CALL_LIST = "/leads?view=calls";
const CALL_LIST_LIMIT = 10;
const CALL_REASON_KINDS: readonly LeadCallListItem["reason_kind"][] = [
  "new_inquiry",
  "new_from_email",
  "overdue_next_step",
  "upcoming_lease_window",
  "territory_radar_signal",
  "quiet_active_lead",
];
const nullableString = (value: unknown): value is string | null => value === null || typeof value === "string";

function parseRadarSignal(value: unknown): DailyCallTarget["radar_signal"] | "invalid" {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (object(value) && typeof value.title === "string" && typeof value.source_url === "string") {
    return { title: value.title, source_url: value.source_url };
  }
  return "invalid";
}

function parseCallListItem(item: unknown): DailyCallTarget | null {
  if (
    !object(item) ||
    typeof item.lead_id !== "string" ||
    typeof item.party_id !== "string" ||
    typeof item.name !== "string" ||
    typeof item.stage !== "string" ||
    typeof item.reason_summary !== "string" ||
    item.href !== `${CALL_LIST}&lead=${encodeURIComponent(item.lead_id)}` ||
    !nullableString(item.practice_name) ||
    !nullableString(item.market_name) ||
    !nullableString(item.specialty) ||
    !nullableString(item.city) ||
    !nullableString(item.state) ||
    !nullableString(item.phone) ||
    !nullableString(item.email)
  )
    return null;
  const radarSignal = parseRadarSignal(item.radar_signal);
  if (radarSignal === "invalid") return null;
  const insight = decodeRecordInsight(item.insight);
  const hasInsight = "insight" in item;
  const reasonKind = CALL_REASON_KINDS.find((kind) => kind === item.reason_kind);
  return {
    lead_id: item.lead_id,
    party_id: item.party_id,
    name: item.name,
    practice_name: item.practice_name,
    stage: item.stage,
    market_name: item.market_name,
    specialty: item.specialty,
    city: item.city,
    state: item.state,
    phone: item.phone,
    email: item.email,
    reason_summary: item.reason_summary,
    ...(reasonKind && { reason_kind: reasonKind }),
    href: item.href,
    ...(hasInsight ? { radar_signal: null } : radarSignal !== undefined && { radar_signal: radarSignal }),
    ...(insight && { insight }),
  };
}

export async function readDailyCallList(signal: AbortSignal): Promise<DailyCallTarget[]> {
  const response = await request("/api/engine/leads/call-list", { signal });
  if (!response.ok) return [];
  const body: unknown = await response.json();
  return object(body) && body.schema_version === LEAD_CALL_LIST_VERSION && Array.isArray(body.items)
    ? body.items.flatMap((item) => parseCallListItem(item) ?? []).slice(0, CALL_LIST_LIMIT)
    : [];
}

export type DeskRow =
  | { id: string; kind: "move"; move: QueueMove; rank?: RankedRow }
  | { id: string; kind: "doc_work"; work: ReadyDocWork | undefined; rank: RankedRow };

function moveRankIds(move: QueueMove): string[] {
  switch (move.kind) {
    case "item":
      return [move.item.source_id, move.item.item_id, ...(move.item.merged_source_ids ?? [])];
    case "date":
      return [move.date.id];
    case "prep":
      return [move.prep.meeting_id];
    case "decision":
      return move.work.decision.covered.map(({ id }) => id);
    default:
      return [];
  }
}

export function rankedDeskRows(
  moves: readonly QueueMove[],
  ready: readonly ReadyDocWork[],
  ranking: readonly RankedRow[],
): DeskRow[] {
  const details = new Map(ready.map((work) => [work.id, work]));
  const bySource = new Map<string, QueueMove>();
  for (const move of moves)
    for (const source of moveRankIds(move)) if (!bySource.has(source)) bySource.set(source, move);
  const placed = new Set<string>();
  const rows: DeskRow[] = [];
  for (const rank of ranking) {
    const source = rank.record.ref.id;
    if (rank.kind === "doc_work") {
      rows.push({ id: `doc-work:${source}`, kind: "doc_work", work: details.get(source), rank });
      continue;
    }
    const move = bySource.get(source) ?? rankedMove(rank);
    if (placed.has(move.id)) continue;
    placed.add(move.id);
    rows.push({ id: move.id, kind: "move", move, rank });
  }
  return [
    ...rows,
    ...moves.flatMap((move) => (placed.has(move.id) ? [] : [{ id: move.id, kind: "move" as const, move }])),
  ];
}

export function deskRowMatches(row: DeskRow, filter: MoveFilter | "leads") {
  if (filter === "leads") return false;
  return row.kind === "move" ? moveMatches(row.move, filter) : filter !== "email";
}

type CallListLead = Pick<DailyCallTarget, "lead_id" | "party_id">;

function shownCallLeadIds(row: DeskRow): readonly string[] {
  if (row.kind !== "move") return [];
  if (row.move.kind === "quiet" && row.move.quiet.subject_type === "lead") {
    return [row.move.quiet.subject_id, row.move.quiet.party_id];
  }
  if (row.move.kind === "warm_reply") {
    if (row.move.partyId) return [row.move.partyId];
    const match = /^\/leads\/([^/?#]+)$/.exec(row.move.openHref);
    return match?.[1] ? [match[1]] : [];
  }
  return [];
}

/** All lists a lead once: a lead already in Your Moves stays there and leaves the Call list. */
export function callListBeyondMoves<Lead extends CallListLead>(
  rows: readonly DeskRow[],
  callList: readonly Lead[],
): Lead[] {
  const shown = new Set(rows.flatMap(shownCallLeadIds));
  return callList
    .slice(0, CALL_LIST_LIMIT)
    .filter(({ lead_id, party_id }) => !shown.has(lead_id) && !shown.has(party_id));
}

/** One count for a filter, shared by its tab, Doc's read and the Home badge. */
export function queueCount(
  rows: readonly DeskRow[],
  filter: MoveFilter | "leads",
  outreachDrafts: number,
  callList: readonly CallListLead[] = [],
) {
  if (filter === "leads") return outreachDrafts + Math.min(callList.length, CALL_LIST_LIMIT);
  const visible = rows.filter(
    (row) => deskRowMatches(row, filter) && !(row.kind === "move" && row.move.kind === "weekly_review"),
  );
  const leads = filter === "all" ? outreachDrafts + callListBeyondMoves(visible, callList).length : 0;
  return groupDeskRows(visible).length + leads;
}

export async function saveHomeStepItem(
  actor: string,
  stepId: string,
  itemId: string,
  base_version: number,
  completed: boolean,
) {
  const { saveStepItemProgress } = await import("../step-item-progress.ts");
  return saveStepItemProgress(actor, stepId, itemId, { base_version, completed }, request);
}

export async function readDashboardGroups(signal: AbortSignal, cover?: "other") {
  const path = "/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6";
  const response = await request(cover ? `${path}&cover=other` : path, { signal });
  const answer: unknown = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(Error(unavailable), { status: response.status });
  if (!object(answer) || answer.ok !== true || answer.schema_version !== "home-inbox.v6") throw Error(unavailable);
  const reminders = cards(answer.reminders);
  const inbox = cards(answer.inbox);
  const waiting = cards(answer.waiting);
  const all = [...reminders, ...inbox, ...waiting];
  if (
    new Set(all.map((card) => card.card_id)).size !== all.length ||
    new Set(all.map((card) => card.item_id)).size !== all.length
  )
    throw Error(unavailable);
  return {
    ...answer,
    cover: answer.cover,
    doc_notes: cover ? undefined : answer.doc_notes,
    attention_sweep: cover ? undefined : answer.attention_sweep,
    quiet_follow_ups: answer.quiet_follow_ups,
    inquiry_count: cover ? undefined : answer.inquiry_count,
    warm_replies: answer.warm_replies,
    meeting_preps: answer.meeting_preps,
    reminders,
    inbox,
    waiting,
  };
}

const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const contactKinds = ["meeting", "call", "email"] as const;
const text = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim());
const textOrNull = (value: unknown): value is string | null => value === null || text(value);
function homeContact(value: unknown): HomeContact | null {
  if (
    !object(value) ||
    !text(value.name) ||
    (value.kind !== "person" && value.kind !== "company") ||
    !textOrNull(value.company) ||
    !textOrNull(value.vertical) ||
    !textOrNull(value.location) ||
    !textOrNull(value.email) ||
    !(value.title === undefined || textOrNull(value.title))
  )
    return null;
  return {
    name: value.name,
    kind: value.kind,
    company: value.company,
    ...(value.title !== undefined && { title: value.title }),
    vertical: value.vertical,
    location: value.location,
    email: value.email,
  };
}

const categories: readonly HomeTaskCategory[] = [
  "Vendor Hunt",
  "Vendor Nurture",
  "Deals",
  "Leads",
  "Clients",
  "Buildings",
  "Marketing",
  "Knowledge",
];
const day = (value: unknown): value is string => typeof value === "string" && dayPattern.test(value);

export function dashboardWeek(centralDay: string) {
  const monday = new Date(`${centralDay}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}

function surfacedEarly(value: unknown): HomeDashboardCard["surfaced_early"] {
  if (!object(value) || !text(value.label) || !day(value.on) || !text(value.href)) return undefined;
  const href = value.href;
  if (!/^\/[a-z]/.test(href) && !(/^https?:\/\//.test(href) && URL.canParse(href))) return undefined;
  return { label: value.label, on: value.on, href };
}

/** A quiet lead or vendor from the Engine, or null when the row is malformed. An unknown contact kind reads as none. */
function quietFollowUp(row: unknown): HomeQuietFollowUp | null {
  if (
    !object(row) ||
    (row.subject_type !== "lead" && row.subject_type !== "vendor") ||
    !text(row.subject_id) ||
    !text(row.party_id) ||
    !text(row.name) ||
    !textOrNull(row.owner) ||
    !(row.last_contact_on === null || day(row.last_contact_on)) ||
    !textOrNull(row.last_contact_summary) ||
    typeof row.days_overdue !== "number" ||
    !Number.isSafeInteger(row.days_overdue) ||
    !day(row.due_on) ||
    typeof row.open_url !== "string" ||
    !/^\/(?!\/)/.test(row.open_url)
  )
    return null;
  return {
    subject_type: row.subject_type,
    subject_id: row.subject_id,
    party_id: row.party_id,
    name: row.name,
    ...(row.contact !== undefined && { contact: homeContact(row.contact) }),
    owner: row.owner,
    ...(row.established === true && { established: true }),
    last_contact_on: row.last_contact_on,
    last_contact_kind: contactKinds.find((kind) => kind === row.last_contact_kind) ?? null,
    last_contact_summary: row.last_contact_summary,
    days_overdue: row.days_overdue,
    due_on: row.due_on,
    open_url: row.open_url,
  };
}

/** Quiet leads and vendors arrive on the same read; an older Engine omits them, and a malformed row is left out. */
const quietFollowUps = (rows: unknown) => (Array.isArray(rows) ? rows.flatMap((row) => quietFollowUp(row) ?? []) : []);

const instant = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(value) &&
  Number.isFinite(Date.parse(value));

function warmReply(row: unknown): HomeWarmReply | null {
  if (
    !object(row) ||
    !text(row.enrollment_id) ||
    !text(row.party_id) ||
    !uuid.test(row.party_id) ||
    !text(row.name) ||
    !textOrNull(row.practice_name) ||
    !instant(row.replied_at) ||
    !text(row.sequence_name) ||
    !(row.touch === null || (typeof row.touch === "number" && Number.isSafeInteger(row.touch) && row.touch > 0))
  )
    return null;
  const openUrl = `/leads/${row.party_id}`;
  if (row.open_url !== openUrl) return null;
  return {
    enrollment_id: row.enrollment_id,
    party_id: row.party_id,
    name: row.name,
    ...(row.contact !== undefined && { contact: homeContact(row.contact) }),
    practice_name: row.practice_name,
    replied_at: row.replied_at,
    sequence_name: row.sequence_name,
    touch: row.touch,
    open_url: openUrl,
  };
}

const warmReplies = (rows: unknown) => (Array.isArray(rows) ? rows.flatMap((row) => warmReply(row) ?? []) : []);

function calendarDay(value: unknown): value is string {
  if (!day(value)) return false;
  const at = Date.parse(value);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === value;
}

const allRows = (rows: unknown, valid: (row: Record<string, unknown>) => boolean) =>
  Array.isArray(rows) && rows.every((row: unknown) => object(row) && valid(row));

function isMeetingPrep(row: unknown): row is MeetingPrepBrief {
  return (
    object(row) &&
    text(row.meeting_id) &&
    text(row.subject) &&
    instant(row.start_at) &&
    instant(row.end_at) &&
    Date.parse(row.end_at) >= Date.parse(row.start_at) &&
    textOrNull(row.location) &&
    text(row.day_label) &&
    allRows(
      row.attendees,
      ({ name, email, role }) => textOrNull(name) && text(email) && (role === "organizer" || role === "attendee"),
    ) &&
    text(row.deal_id) &&
    text(row.deal_name) &&
    textOrNull(row.phase) &&
    validHomeStakeAmounts(row) &&
    textOrNull(row.client_name) &&
    text(row.summary) &&
    (row.checks === undefined || (Array.isArray(row.checks) && row.checks.every(text))) &&
    (row.deadlines === undefined ||
      allRows(row.deadlines, ({ id, label, due_on }) => text(id) && text(label) && calendarDay(due_on))) &&
    (row.meeting_outcomes === undefined ||
      allRows(
        row.meeting_outcomes,
        ({ activity_id, at, text: note }) => text(activity_id) && instant(at) && text(note),
      )) &&
    allRows(
      row.recent_events,
      ({ kind, title, at }) =>
        text(title) && (kind === "tour" ? calendarDay(at) || instant(at) : kind === "meeting" && instant(at)),
    ) &&
    allRows(
      row.recent_emails,
      ({ activity_id, subject, at, summary }) =>
        text(activity_id) && typeof subject === "string" && instant(at) && textOrNull(summary),
    ) &&
    allRows(
      row.recent_notes,
      ({ activity_id, kind, at, text: note }) =>
        text(activity_id) && (kind === "note" || kind === "call") && instant(at) && text(note),
    ) &&
    allRows(
      row.properties,
      ({ property_id, address, name }) =>
        text(property_id) && typeof address === "string" && textOrNull(name) && (text(address) || text(name)),
    ) &&
    allRows(row.talking_points, ({ step_id, what, due_on }) => text(step_id) && text(what) && calendarDay(due_on))
  );
}

const meetingPreps = (rows: unknown): MeetingPrepBrief[] => (Array.isArray(rows) ? rows.filter(isMeetingPrep) : []);

// Keep the action visible if the proposed replacement is absent, malformed or only covers one copy.
function reconcilePrep(card: InboxItem, preps: readonly MeetingPrepBrief[]): InboxItem {
  const { covered_by_meeting: meeting, ...uncovered } = card;
  if (!meeting || !card.action_id) return card;
  const id = meeting.key ?? `${meeting.start}|${meeting.title}`;
  const prep = preps.find(
    (row) =>
      row.meeting_id === id &&
      row.deal_id === card.deal_id &&
      row.start_at === meeting.start &&
      row.end_at === meeting.end,
  );
  if (!prep) return uncovered;
  const steps = new Set(prep.talking_points.map((point) => point.step_id));
  return steps.has(card.action_id) && card.merged_source_ids.every((step) => steps.has(step)) ? card : uncovered;
}

export async function readDashboard(signal: AbortSignal, readOnly = false): Promise<DashboardSnapshot> {
  const [groups, automatic, deal_decisions] = await Promise.all([
    readDashboardGroups(signal),
    readAutomaticCompletions(signal).catch((error: unknown) => {
      if (!signal.aborted) reportAppFailure("Could not read Home automatic completions.", error);
      return null;
    }),
    readDealDecisions(signal).catch((error: unknown) => {
      if (!signal.aborted) reportAppFailure("Could not read Home deal decisions.", error);
      return null;
    }),
  ]);
  const incomplete: string[] = [];
  if (!automatic || automatic.incomplete) incomplete.push("Automatic completions");
  function optionalRows<T>(raw: unknown, rows: T[], label: string) {
    if (raw !== undefined && (!Array.isArray(raw) || rows.length !== raw.length)) incomplete.push(label);
    return rows;
  }
  const preps = optionalRows(groups.meeting_preps, meetingPreps(groups.meeting_preps), "Meeting prep");
  const doc_notes = readOnly ? undefined : parseHomeDocNotes(groups.doc_notes);
  const items = dashboardTiles.flatMap((tile) =>
    groups[tile].flatMap((item): InboxItem[] => {
      const parsed = parseEngineDashboardCard(item, groups);
      const category = categories.find((known) => known === item.task_category);
      const taskCategory = parsed.action_id && category;
      // A review about a known contact names the contact's domain; it keeps its own wording and actions.
      const reviewCategory = !parsed.action_id && parsed.source_type === "email_proposal" && category;
      const stepDirection = parsed.action_id && readHomeStepDirection(item);
      const early = parsed.action_id && surfacedEarly(item.surfaced_early);
      const doc_note = doc_notes && item.kind === "doc_note" ? parseHomeDocNotice(item.doc_note) : undefined;
      if (item.kind === "doc_note" && !doc_note) return [];
      return [
        {
          ...reconcilePrep(parsed, preps),
          dashboard_tile: tile,
          ...(text(item.vendor_party_id) && { vendor_party_id: item.vendor_party_id }),
          ...(Array.isArray(item.urgent_mail_ids) && { urgent_mail_ids: item.urgent_mail_ids.filter(text) }),
          ...(doc_note && { doc_note }),
          ...(early && { surfaced_early: early }),
          ...(parsed.action_id && item.research_only === true && { research_only: true }),
          ...(stepDirection && { stepDirection }),
          ...(reviewCategory && { taskCategory: reviewCategory }),
          ...(taskCategory && {
            taskCategory,
            contact: homeContact(item.contact),
            ...(text(item.why) && { taskWhy: item.why }),
          }),
        },
      ];
    }),
  );
  return {
    ...(typeof groups.inquiry_count === "number" &&
      Number.isSafeInteger(groups.inquiry_count) &&
      groups.inquiry_count > 0 && { inquiry_count: groups.inquiry_count }),
    grouped: true,
    deal_decisions,
    ...(doc_notes && { doc_notes }),
    engine_marks: true,
    items: [...items, ...(automatic?.items ?? [])],
    quiet_follow_ups: optionalRows(groups.quiet_follow_ups, quietFollowUps(groups.quiet_follow_ups), "Follow-ups"),
    warm_replies: optionalRows(groups.warm_replies, warmReplies(groups.warm_replies), "Warm replies"),
    meeting_preps: preps,
    incomplete,
  };
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

async function readAutomaticCompletions(signal: AbortSignal) {
  const response = await request("/api/engine/home/held-steps", { signal });
  if (!response.ok) throw Object.assign(Error("Home automatic completions unavailable."), { status: response.status });
  const answer: unknown = await response.json();
  if (!object(answer) || !Array.isArray(answer.automatic_resolutions)) return null;
  const items = new Map<string, InboxItem>();
  let incomplete = false;
  for (const row of answer.automatic_resolutions) {
    if (
      !object(row) ||
      typeof row.next_step_id !== "string" ||
      !uuid.test(row.next_step_id) ||
      typeof row.deal_id !== "string" ||
      !uuid.test(row.deal_id) ||
      typeof row.change_id !== "number" ||
      !Number.isSafeInteger(row.change_id) ||
      row.change_id < 1 ||
      typeof row.what !== "string" ||
      !row.what.trim() ||
      typeof row.deal_name !== "string" ||
      typeof row.done_at !== "string" ||
      !Number.isFinite(Date.parse(row.done_at))
    ) {
      incomplete = true;
      continue;
    }
    const item_id = `automatic_completion:${row.next_step_id}:${row.change_id}`;
    items.set(item_id, {
      item_id,
      source_id: row.next_step_id,
      source_type: "notification",
      source_version: String(row.change_id),
      base_version: String(row.change_id),
      source_state: "needs_attention",
      title: row.what,
      activity_at: row.done_at,
      completed_at: row.done_at,
      hold_until: null,
      snoozed_until: null,
      due_on: null,
      unseen: false,
      section: "inbox",
      disposition: "inbox",
      dashboard_tile: "inbox",
      context_label: row.deal_name,
      open_url: `/deals?deal=${row.deal_id}`,
      kind_label: "Update",
      deal_id: row.deal_id,
      merged_source_ids: [],
      action_id: null,
      action_version: null,
      engine_marks: true,
      presentation: { why: "Completed automatically", primaryAction: "Open" },
      automaticResolution: { next_step_id: row.next_step_id, change_id: row.change_id },
    });
  }
  return { items: [...items.values()], incomplete };
}

export async function undoAutomaticCompletion(resolution: AutomaticResolution, idempotencyKey: string) {
  const { next_step_id, change_id } = resolution;
  const response = await request(`/api/engine/next-steps/${next_step_id}/undo-automatic-resolution`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idempotency_key: idempotencyKey, change_id }),
  });
  if (response.status === 409 || response.status === 404) return "changed";
  const answer: unknown = await response.json().catch(() => null);
  if (response.ok && object(answer) && answer.next_step_id === next_step_id && answer.status === "open") return "open";
  throw Error("Could not confirm Undo. Check outcome.");
}

export async function readCoveredDashboard(signal: AbortSignal, itemId: string | null) {
  const groups = await readDashboardGroups(signal, "other");
  const partner = groups.cover;
  if (
    !object(partner) ||
    typeof partner.user_id !== "string" ||
    typeof partner.name !== "string" ||
    !partner.name.trim()
  )
    throw Error("Covered Home is unavailable.");
  function covered(cards: DashboardCard[]): CoveredCard[] {
    return cards.map(parseCoveredCard).filter((card) => card !== null);
  }
  if (itemId === null)
    return {
      partner: partner.name,
      reminders: covered(groups.reminders),
      waiting: covered(groups.waiting),
      missing: false,
    };

  if (!itemId.startsWith("next_action:")) return { partner: partner.name, reminders: [], waiting: [], missing: true };

  const response = await request(`/api/engine/home/cards/${encodeURIComponent(itemId)}?cover=other`, { signal });
  if (!response.ok && response.status !== 404) throw Error("This shared step could not be loaded.");
  const card = response.ok ? parseCoveredCard(await response.json()) : null;
  const exact = card?.item_id === itemId ? card : null;
  return {
    partner: partner.name,
    reminders: exact && exact.section === "inbox" ? [exact] : [],
    waiting: exact && exact.section === "held" ? [exact] : [],
    missing: !exact,
  };
}

export type TakeRequest = Readonly<{ step: CoveredStep; idempotencyKey: string }>;

export async function takeCoveredStep({ step, idempotencyKey }: TakeRequest) {
  const response = await request(`/api/engine/next-steps/${encodeURIComponent(step.action_id)}/take`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idempotency_key: idempotencyKey, base_version: step.action_version }),
  });
  const answer: unknown = await response.json().catch(() => null);
  if (
    response.ok &&
    object(answer) &&
    answer.next_step_id === step.action_id &&
    typeof answer.owner_party_id === "string" &&
    typeof answer.change_id === "number"
  )
    return null;
  if (response.status === 409) {
    if (object(answer) && answer.error === "open_step_exists")
      return "You already have an open step on this record. Both steps stayed as they were.";
    return "This step changed before you could take it. Check the latest work and try again.";
  }
  if (response.status === 404) return "This shared step is no longer available to take.";
  if (response.status >= 400 && response.status < 500) return "This shared step could not be taken.";
  throw Error("The take could not be confirmed. Retry the same request to check it.");
}

export async function readPartnerAskCard(itemId: string, signal: AbortSignal) {
  const response = await request(`/api/engine/home/cards/${encodeURIComponent(itemId)}`, { signal });
  if (!response.ok) throw Error("This ask is no longer available.");
  const item = parseEngineDashboardCard(await response.json(), {});
  if (item.item_id !== itemId || !item.partnerAsk) throw Error("This ask could not be read.");
  const { cover } = await readDashboardGroups(signal, "other").catch(() => ({ cover: null }));
  const name =
    object(cover) && cover.user_id === item.partnerAsk.author_id && typeof cover.name === "string"
      ? cover.name.trim().split(/\s+/, 1)[0]
      : null;
  const author = name === "Joe" || name === "Dell" ? name : "the other partner";
  return { item, ask: item.partnerAsk, author };
}

export type AskAction =
  | { kind: "read" }
  | { kind: "reply"; summary: string }
  | { kind: "make-step"; what: string; due_on: string };

export async function savePartnerAsk(ask: PartnerAsk, action: AskAction, key: string) {
  const { kind, ...fields } = action;
  if (kind !== "read" && "proposalHref" in ask) throw Error("Open the proposal to respond to this ask.");
  const response = await request(`/api/engine/home/partner-asks/${encodeURIComponent(ask.id)}/${kind}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idempotency_key: key, ...(kind !== "read" && { target: ask.target, ...fields }) }),
  });
  const answer: unknown = await response.json().catch(() => null);
  if (response.ok && kind === "read") {
    const firstReadAt = parseAskReadReceipt(answer, ask);
    if (firstReadAt) return { kind: "read" as const, firstReadAt };
  }
  const alreadyDecided = response.status === 409 && object(answer) && answer.error === "already_decided";
  if (kind !== "read" && (response.ok || alreadyDecided)) {
    const receipt = parseAskReceipt(answer, ask);
    const expected = kind === "reply" ? "reply" : "step";
    if (receipt && (alreadyDecided || receipt.resolution.kind === expected))
      return { kind: "resolved" as const, receipt, alreadyDecided };
  }
  if (response.status === 409) {
    const nextStepId = askConflictStep(answer);
    if (kind === "make-step" && nextStepId) return { kind: "open-step" as const, nextStepId };
  }
  if (response.status === 404) throw Error("This ask is no longer available.");
  throw Error("The change couldn’t be confirmed. Retry to check the save.");
}

const decisionPath = "/api/engine/doc/deal-decisions";
const id = z.guid();
const version = z.int().positive();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const changeId = z.string().regex(/^[1-9]\d*$/);
const href = z.string().regex(/^\/[a-z]/i);
const audience = z.enum(["broker", "client"]);
const textValue = z.string();
const nullableText = textValue.nullable();

const replyRef = z.object({ kind: z.literal("reply"), id, revision: version });
const emailRef = z.object({ kind: z.literal("doc_email"), turn_id: id, version });
const draftRef = z.discriminatedUnion("kind", [replyRef, emailRef]);
const noteEffect = z.object({ kind: z.literal("note"), activity_id: id, change_id: changeId });
const effects = z.discriminatedUnion("kind", [
  noteEffect,
  z.object({ kind: z.literal("filing"), change_id: changeId }),
  z.object({ kind: z.literal("mail_change"), id, version: textValue }),
  z.object({ kind: z.literal("offer"), id, round: z.int(), change_id: changeId }),
  z.object({
    kind: z.literal("lease"),
    extraction_id: id,
    base_version_id: id.nullable(),
    base_version: version.nullable(),
  }),
  z.object({ kind: z.literal("call_effect"), source_session_id: id, effect_key: textValue }),
  z.object({ kind: z.literal("watch"), id, version }),
  z.object({
    kind: z.literal("draft"),
    audience,
    draft: draftRef,
    state: z.enum(["review", "changed", "approved", "failed", "uncertain", "sent"]),
  }),
]);
const decision = z.object({
  key: textValue,
  deal_id: id,
  deal_name: textValue.exactOptional(),
  digest,
  reason: textValue,
  evidence: z.array(z.object({ label: textValue, href })),
  questions: z.array(
    z
      .object({ text: textValue, href, audience: audience.optional() })
      .transform(({ audience, ...question }) => ({ ...question, ...(audience && { audience }) })),
  ),
  effects: z.array(effects),
  covered: z.array(
    z.object({
      kind: z.enum(["proposal", "reply", "doc_email", "mail_change", "watch", "date", "quiet", "call_effect"]),
      id: textValue,
      version: z.union([textValue, version]),
    }),
  ),
});
const comparisons = z.object({
  field: textValue,
  property_id: id.nullable(),
  previous: nullableText,
  proposed: nullableText,
  unit: nullableText,
  page: z.int().nullable(),
  quote: nullableText,
  document_id: id.nullable(),
});
const target = z.union([
  z.templateLiteral([z.enum(["thread:", "stalled:"]), id]),
  z.templateLiteral(["deadline:", id, ":", id]),
]);
const dealDecisions = z.object({
  decisions: z.array(
    z.discriminatedUnion("kind", [
      decision.extend({
        kind: z.literal("inbound"),
        basis_hash: digest.nullable(),
        comparisons: z.array(comparisons),
        source: z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("email"), activity_id: id }),
          z.object({ kind: z.literal("call"), activity_id: id, source_session_id: id }),
        ]),
      }),
      decision.extend({
        kind: z.literal("nudge"),
        summary: textValue.exactOptional(),
        due_on: z.string().regex(dayPattern),
        target,
        source: z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("thread"), activity_id: id, request: textValue }),
          z.object({
            kind: z.literal("stalled"),
            last_day: textValue,
            event: textValue,
            seen_change_id: z.int().nonnegative().exactOptional(),
          }),
          z.object({ kind: z.literal("deadline"), date_id: id, status: z.enum(["open", "proposed"]) }),
        ]),
      }),
    ]),
  ),
  handled: z.array(z.object({ deal_id: id, activity_id: id, effect: noteEffect })),
  withdrawn: z.array(draftRef),
}) satisfies z.ZodType<DealDecisions>;

async function readDealDecisions(signal: AbortSignal): Promise<DealDecisions> {
  const response = await request(decisionPath, { signal });
  if (response.status === 404) return { decisions: [], withdrawn: [], handled: [] };
  if (!response.ok) throw Error("Deal decisions unavailable.");
  return dealDecisions.parse(await response.json());
}

const docEmail = z.object({
  id,
  version,
  conversation_id: id,
  target_kind: z.literal("deal"),
  target_id: id,
  subject: textValue,
  body: textValue,
});

export async function readDecisionEmail(turnId: string, signal: AbortSignal) {
  const response = await request(`/api/engine/doc/email-drafts/${encodeURIComponent(turnId.toLowerCase())}`, {
    signal,
  });
  if (!response.ok) throw Error("Email draft unavailable.");
  const email = docEmail.parse(await response.json());
  if (email.id !== turnId) throw Error("Email draft changed.");
  return email;
}

export async function postDealDecision(path: string, body: string, status: "reviewed" | "undone" | "watch") {
  const response = await request(`${decisionPath}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
  if (response.status >= 400 && response.status < 500) return "refused";
  const result: unknown = await response.json().catch(() => null);
  return response.ok && object(result) && (status === "watch" ? result.ok === true : result.status === status)
    ? "saved"
    : "unknown";
}
