import { criticalDateDisplayLabel } from "../../../../shared/calendar.ts";
import type * as AttributionModule from "../activity-attribution.tsx";
import type { PanelState } from "../activity-attribution.tsx";
import { dealActivityContacts, emailActivity, isEmailActivity, recentDay } from "../activity-phrasing.ts";
import { businessDay } from "./business-date.ts";
import { escapeText, fieldLabel, readableValue } from "./change-receipts.ts";
import { ACTOR_LABEL, authorLabel, dealTypeLabel, knownAuthor } from "./client.ts";
import { createCurrentRead } from "./current-read.ts";
import { sourceTime } from "./email-source-line.ts";
import { concise, isEngineDealDetail, PARKING_REASONS } from "./local-deals-model.ts";
import { createMcpRequests, type McpRequestOptions } from "./mcp-requests.ts";
import type { DomChild, domElements } from "./navigation.ts";
import {
  COLUMNS,
  columnBySlug,
  columnByValue,
  noteText,
  PHASE_DATE_KIND,
  type PipelineColumn,
} from "./pipeline-model.ts";
import { sessionFetch } from "./private-session.ts";

type ElementFactory = ReturnType<typeof domElements>["el"];
type DateKind = {
  kind: string;
  label: string;
  aliases?: readonly string[];
  saveKind?: string;
  deadline?: boolean;
};
type RecordedDate = {
  id?: string | undefined;
  kind?: string | null | undefined;
  due_on?: unknown;
  date?: unknown;
  note?: unknown;
  label?: string | undefined;
  source_reference?: string | null | undefined;
  source?: string | null | undefined;
  status?: string | undefined;
  review_reason?: string | null | undefined;
};
export type TimelineEntry = {
  id?: string | undefined;
  source?: string | undefined;
  holdUntil?: unknown;
  kind?: string | undefined;
  actor?: string | null | undefined;
  when?: string | null | undefined;
  summary?: string | null | undefined;
  original?: string | null | undefined;
};
type TimelineRecord = { id?: unknown; kind?: unknown };
export type TimelineDetail = {
  deal: {
    phase?: unknown;
    phase_started_on?: Readonly<Record<string, unknown>> | null | undefined;
    client_name?: string | null;
    client_email?: string | null;
  };
  lease?: Readonly<Record<string, unknown>> | null | undefined;
  critical_dates?: readonly RecordedDate[] | null | undefined;
  entries?: readonly TimelineEntry[] | null | undefined;
  email_follow_ups?: unknown;
  participants?: Parameters<typeof dealActivityContacts>[0];
  properties?: Parameters<typeof emailActivity>[0]["properties"] | null | undefined;
  activities?: readonly TimelineRecord[] | null | undefined;
  thread?: readonly TimelineRecord[] | null | undefined;
};
type CountdownState = "unknown" | "complete" | "past" | "today" | "soon" | "upcoming";
type Countdown = { state: CountdownState; text: string };
export type TimelineDate = {
  dateState: "dated" | "missing" | "invalid";
  id: string;
  kind: string | null | undefined;
  label: string;
  day: string | null;
  original: string;
  evidence: string;
  status: string | undefined;
  review_reason?: string;
  deadline: boolean;
};
type DatedDate = TimelineDate & { day: string };
type TimelinePhase = PipelineColumn & { day: string | null; current: boolean };
type Format = (value: unknown) => string | undefined;
type ChangeEvent = { verb?: unknown; field?: string | null | undefined; new_value?: unknown };
type AttributionValue = Extract<PanelState, { kind: "result" }>["value"];
type AttributionLoader = () => Promise<
  Pick<
    typeof AttributionModule,
    "mountActivityAttributionView" | "decodeEngineActivityDealAttribution" | "parseActivityDealAttribution"
  >
>;

const DAY = 86400000;
const esc = escapeText;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
// Wire kinds, never prose matching or dates inferred from lease duration.
const DATE_KINDS: readonly DateKind[] = [
  { kind: "loi_expiry", label: "LOI expiry", aliases: ["loi", "loi_due"], saveKind: "loi_expiry", deadline: true },
  {
    kind: "due_diligence",
    label: "Due diligence",
    aliases: ["due_diligence_deadline", "dd_deadline"],
    saveKind: "due_diligence",
    deadline: true,
  },
  { kind: "lease_commencement", label: "Lease commencement", aliases: ["commencement"] },
  { kind: "lease_expiration", label: "Lease expiration", saveKind: "lease_end", deadline: true },
  { kind: "rent_start", label: "Rent start", aliases: ["rent_commencement"], saveKind: "rent_start" },
  {
    kind: "option_window",
    label: "Option notice",
    aliases: ["option_exercise"],
    saveKind: "option_notice",
    deadline: true,
  },
  { kind: PHASE_DATE_KIND, label: "Phase effective date", saveKind: PHASE_DATE_KIND },
  { kind: "other", label: criticalDateDisplayLabel("other"), saveKind: "other" },
];

export const CRITICAL_DATE_OPTIONS: [string, string][] = DATE_KINDS.flatMap(
  ({ saveKind, label }): [string, string][] => (saveKind ? [[saveKind, label]] : []),
);
const dateKind = (kind: unknown): DateKind | undefined =>
  typeof kind === "string" && kind
    ? DATE_KINDS.find((d) => d.kind === kind || d.saveKind === kind || d.aliases?.includes(kind))
    : undefined;

function criticalDateLabel(kind: unknown, definition = dateKind(kind)): string {
  const words = typeof kind === "string" ? kind.replace(/[_-]+/g, " ") : "";
  return definition?.label || words.charAt(0).toUpperCase() + words.slice(1);
}

export function calendarDay(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const day = value.slice(0, 10);
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) return null;
  const stamp = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === day ? day : null;
}
const today = (now: number) => businessDay(new Date(now));
export function dateCaption(day: string | null | undefined): string {
  return day
    ? new Date(`${day}T12:00:00Z`).toLocaleDateString([], {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      })
    : "—";
}
export function countdown(
  date: { day?: unknown; deadline?: boolean | undefined; status?: unknown },
  now = Date.now(),
): Countdown {
  if (!calendarDay(date.day) || typeof date.day !== "string") return { state: "unknown", text: "—" };
  if (date.status === "cleared") return { state: "complete", text: "Cleared" };
  if (date.status === "passed") return { state: "past", text: "Passed" };
  const days = Math.round((Date.parse(date.day) - Date.parse(today(now))) / DAY);
  if (!days) return { state: "today", text: date.deadline ? "Due today" : "Today" };
  if (days > 0) return { state: days <= 7 && date.deadline ? "soon" : "upcoming", text: `in ${spanText(days)}` };
  return { state: "past", text: `${spanText(-days)} ago` };
}
const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
const spanText = (days: number) => (days > 60 ? plural(Math.round(days / 30.4), "month") : plural(days, "day"));
function dateReview(date: TimelineDate): string {
  if (date.review_reason === "conflict")
    return "This closes any conflicting confirmed dates and confirms this proposal.";
  if (date.review_reason === "overdue") return "This proposed date has passed. Review it before confirming.";
  if (date.review_reason === "superseded")
    return date.status === "proposed"
      ? "Review the newer terms. This proposal no longer applies."
      : "Review the changed terms. This date stays on the timeline until resolved. New reminders have stopped.";
  return "";
}
function dateConfirmation(date: TimelineDate) {
  if (date.status !== "proposed" || date.review_reason === "superseded") return;
  return date.review_reason === "conflict"
    ? { value: "replace", label: "Replace old date" }
    : { value: "confirm", label: "Confirm" };
}

function timelineDate(row: RecordedDate, index: number, detail: TimelineDetail): TimelineDate {
  const definition = dateKind(row.kind);
  const value = row.due_on ?? row.date;
  const original = noteText(row.note);
  const namedOther = row.kind === "other" && !isEngineDealDetail(detail) && original;
  const kindLabel = criticalDateLabel(row.kind, definition);
  return {
    dateState: calendarDay(value) ? "dated" : value == null || value === "" ? "missing" : "invalid",
    id: row.id || `date-${index}`,
    kind: definition?.kind || row.kind,
    label: namedOther || kindLabel || row.label || "Date",
    day: calendarDay(value),
    original: namedOther ? "" : original,
    evidence: row.source_reference || row.source || "",
    status: row.status,
    ...(row.review_reason ? { review_reason: row.review_reason } : {}),
    deadline: Boolean(definition?.deadline),
  };
}

function timelinePhases(detail: TimelineDetail): TimelinePhase[] {
  const entryByPhase = new Map<string, string>();
  for (const [phase, value] of Object.entries(detail.deal.phase_started_on || {})) {
    const column = columnBySlug(phase) || columnByValue(phase);
    const day = calendarDay(value);
    if (column && day) entryByPhase.set(column.slug, day);
  }
  return COLUMNS.map((c) => ({
    ...c,
    day: entryByPhase.get(c.slug) || null,
    current: detail.deal.phase === c.value,
  }));
}

function recordedDatesOf(detail: TimelineDetail): RecordedDate[] {
  const lease = detail.lease?.status === "current" ? detail.lease : null;
  const recordedDates: RecordedDate[] = [...(detail.critical_dates || [])];
  if (lease) {
    const { source } = lease;
    const leaseSource = source === null || typeof source === "string" ? source : undefined;
    if (calendarDay(lease.commencement_on))
      recordedDates.unshift({
        id: `lease-${lease.id}-commencement`,
        kind: "lease_commencement",
        due_on: lease.commencement_on,
        note: lease.evidence_ref,
        source: leaseSource,
      });
    if (calendarDay(lease.expiration_on))
      recordedDates.push({
        id: `lease-${lease.id}-expiration`,
        kind: "lease_expiration",
        due_on: lease.expiration_on,
        note: lease.evidence_ref,
        source: leaseSource,
      });
  }
  return recordedDates;
}

function groupDates(rows: TimelineDate[], dateDecisions: boolean): DatedDate[] {
  // Co-located dates share a card, preserving every original and status.
  const grouped = new Map<string, DatedDate & { references: string[] }>();
  for (const row of rows.filter((row): row is DatedDate => Boolean(row.day))) {
    const key =
      dateDecisions && isSavedDate(row)
        ? row.id
        : JSON.stringify([
            row.kind,
            row.day,
            row.status || "",
            row.kind === "other" ? row.original || row.label : null,
          ]);
    const existing = grouped.get(key);
    const references = [dateReview(row), row.original, row.evidence].filter(Boolean);
    if (existing) existing.references.push(...references);
    else grouped.set(key, { ...row, references });
  }
  return [...grouped.values()]
    .map(({ references, ...row }) => ({ ...row, original: [...new Set(references)].join("\n\n") }))
    .sort((a, b) => a.day.localeCompare(b.day));
}

export function dealTimeline(detail: TimelineDetail, now = Date.now(), dateDecisions = false) {
  const phases = timelinePhases(detail);
  const rows = recordedDatesOf(detail).map((row, i) => timelineDate(row, i, detail));
  const undated = rows.filter((row) => !row.day);
  const dates = groupDates(rows, dateDecisions);
  const entries = (detail.entries || [])
    .filter((e) => e.source !== "hold")
    .map((e) => ({ ...e, day: calendarDay(e.when), type: e.kind }));
  return { phases, dates, undated, entries, today: today(now) };
}

const isSavedDate = (row: { id: string }) => /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(row.id);
// Settled dates no longer matter for what is coming; Activity keeps their history.
const SETTLED = new Set(["cleared", "done", "dropped", "passed"]);
const unsettled = (d: TimelineDate) => !SETTLED.has(d.status ?? "");
const DATE_STATES = new Map([
  ["proposed", "Proposed"],
  ["open", "Confirmed"],
  ["cleared", "Done"],
  ["done", "Done"],
  ["dropped", "Dropped"],
  ["passed", "Passed"],
]);
// A confirmed date passes on its own; Drop is only for one recorded in error.
const DATE_RESOLUTIONS = new Map([["dropped", "Drop"]]);
const dateStatus = (d: TimelineDate, count: Countdown) =>
  d.status === "open" && count.state === "past" ? "Passed" : DATE_STATES.get(d.status ?? "");
const dateAsk = (resolution: string) =>
  `<button type="button" class="btn" data-date-ask="${resolution}">${DATE_RESOLUTIONS.get(resolution)}</button>`;
const dateFormId = (id: string) => `critical-date-form-${id}`;
function dateDecisionsHtml(date: TimelineDate): string {
  const proposed = date.status === "proposed";
  const confirm = dateConfirmation(date);
  return date.status === "open" || proposed
    ? `
    <form id="${esc(dateFormId(date.id))}" data-date-decision="${esc(date.id)}"${proposed ? ' data-proposal="true"' : ""}>
      <div class="date-reason" hidden>
        <label>Reason <input name="reason" required maxlength="1000" data-detail-focus="date-reason:${esc(date.id)}"></label>
        <button type="submit" class="btn"></button>
        <button type="button" class="btn btn-quiet" data-date-ask="">Cancel</button>
      </div>
      <div class="date-actions">
        ${confirm ? `<button type="submit" class="btn" value="${confirm.value}" formnovalidate>${confirm.label}</button>` : ""}
        ${dateAsk("dropped")}
      </div>
    </form>`
    : "";
}
// A resolution needs a reason, asked in place; an empty choice goes back to the actions.
export function askDateReason(form: ParentNode, resolution: string): void {
  const label = DATE_RESOLUTIONS.get(resolution);
  const panel = form.querySelector<HTMLElement>(".date-reason");
  const actions = form.querySelector<HTMLElement>(".date-actions");
  if (actions) actions.hidden = Boolean(label);
  if (panel) panel.hidden = !label;
  if (!label) return;
  const submit = panel?.querySelector<HTMLButtonElement>('[type="submit"]');
  if (!submit) return;
  submit.value = resolution;
  submit.textContent = label;
}

function tileDay(day: string, now: number): string {
  const sameYear = day.slice(0, 4) === today(now).slice(0, 4);
  return new Date(`${day}T12:00:00Z`).toLocaleDateString(
    [],
    sameYear
      ? { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }
      : { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" },
  );
}
// The name is the tile's one button; its hit area stretches over the whole tile.
function dateTile(
  d: TimelineDate,
  body: { state: CountdownState; html: string },
  { proposed = false, panel }: { proposed?: boolean; panel: string },
): string {
  const panelId = `critical-date-${d.id}`;
  return `<article class="critical-date" data-date-id="${esc(d.id)}" data-state="${body.state}">
    <h3><button type="button" class="date-open" popovertarget="${esc(panelId)}" data-detail-focus="date-open:${esc(d.id)}">${esc(d.label)}</button>${d.review_reason ? '<span class="date-proposed">Review</span>' : proposed ? '<span class="date-proposed">proposed</span>' : ""}</h3>
    ${body.html}
    <div popover id="${esc(panelId)}" class="date-panel" role="dialog" aria-label="${esc(d.label)}">${panel}</div></article>`;
}
// A dated row's original already folds in its source; an undated row keeps them apart.
function datePanel(d: TimelineDate, status: string | false | undefined, decided: boolean): string {
  return `<h3>${esc(d.label)}</h3>
    <p>${d.day ? `<time datetime="${esc(d.day)}">${esc(dateCaption(d.day))}</time>` : "Date not recorded"}${status ? ` · ${esc(status)}` : ""}</p>
    ${d.original ? `<p class="note-original">${esc(d.original)}</p>` : ""}${!d.day && d.evidence ? `<p class="date-source">Source: ${esc(d.evidence)}</p>` : ""}
    ${decided ? dateDecisionsHtml(d) : ""}`;
}
function datedTile(d: DatedDate, now: number, dateDecisions: boolean): string {
  const decided = dateDecisions && isSavedDate(d);
  const proposed = decided && d.status === "proposed";
  const count = countdown(d, now);
  const day = `<time datetime="${esc(d.day)}">${esc(tileDay(d.day, now))}</time>`;
  const until = `<strong data-countdown="${esc(d.day)}" data-deadline="${Boolean(d.deadline)}" data-date-status="${esc(d.status || "")}">${esc(count.text)}</strong>`;
  const confirm =
    decided && dateConfirmation(d)?.value === "confirm"
      ? `<button type="submit" class="btn date-confirm" form="${esc(dateFormId(d.id))}" value="confirm" formnovalidate>Confirm</button>`
      : "";
  return dateTile(
    d,
    { state: count.state, html: `<p>${day}<span>${until}${confirm}</span></p>` },
    { proposed, panel: datePanel(d, decided && dateStatus(d, count), decided) },
  );
}
function undatedTile(d: TimelineDate): string {
  const text = d.dateState === "missing" ? "Date not recorded" : "Date unavailable";
  return dateTile(
    d,
    {
      state: "unknown",
      html: `<p><strong>${text}</strong>${d.status ? `<small>Status: ${esc(d.status)}</small>` : ""}</p>`,
    },
    { panel: datePanel(d, d.status, false) },
  );
}

// One row, soonest first; the add tile closes it, or one line says there are none.
export function renderCriticalDates(
  detail: TimelineDetail,
  now = Date.now(),
  dateDecisions = false,
  canAdd = false,
): string {
  const view = dealTimeline(detail, now, dateDecisions);
  const tiles = [
    ...view.dates.filter(unsettled).map((d) => datedTile(d, now, dateDecisions)),
    ...view.undated.filter(unsettled).map(undatedTile),
  ];
  const addDate = 'type="button" popovertarget="addDatePanel" data-detail-focus="add-date"';
  const body = tiles.length
    ? `${tiles.join("")}${canAdd ? `<button ${addDate} class="critical-date-add" aria-label="Add date">+</button>` : ""}`
    : `<p class="critical-dates-empty">No critical dates${canAdd ? `<button ${addDate} class="btn">+ Add date</button>` : ""}</p>`;
  return `<section class="critical-dates" data-detail-read="dates" aria-label="Critical dates">${body}</section>`;
}

export const timelineActor = (actor: unknown): string => knownAuthor(actor) ?? (actor ? "Automatically" : "");
const activityLabels = { call: "Call", email: "Email", meeting: "Meeting" };
const closedMoneyOptions = {
  style: "currency",
  currency: "USD",
  trailingZeroDisplay: "stripIfInteger",
} as const;
const closedMoney = new Intl.NumberFormat("en-US", closedMoneyOptions);

export function changeText({ verb, field, new_value }: ChangeEvent, planTours?: boolean): string {
  if (planTours && verb === "cancel-tour") return "Tour cancelled";
  if (field === "phase") {
    const phase = new_value === "dead" ? "Lost" : columnBySlug(new_value)?.label || readableValue(field, new_value);
    return `Moved to ${phase}`;
  }
  if (field === "operating_state") return operatingStateText(new_value);
  if (field === "attention" && typeof new_value === "boolean") {
    return new_value ? "Needs attention" : "Needs attention cleared";
  }
  const label = field === "won_value" ? "Closed value" : fieldLabel(field);
  return label ? `${label} · ${changedValue(field, new_value)}` : "Deal changed";
}

function operatingStateText(value: unknown): string {
  if (isRecord(value) && value.state === "parked") {
    const reason = typeof value.reason === "string" ? PARKING_REASONS.get(value.reason) : undefined;
    const note = typeof value.note === "string" ? value.note : "";
    return ["Parked", reason, note].filter(Boolean).join(" · ");
  }
  const state = typeof value === "string" ? value : readableValue("operating_state", value);
  return /^(active|active work)$/i.test(state) ? "Active again" : state;
}

function changedValue(field: ChangeEvent["field"], value: unknown): string {
  if (field === "won_value" && typeof value === "number" && Number.isFinite(value)) return closedMoney.format(value);
  if (typeof value === "string" && value.length === 10 && calendarDay(value)) return dateCaption(value);
  return readableValue(field, value, { actorLabel: timelineActor });
}

const OLD_HISTORY_ACTION = new Map(
  Object.entries({
    "add-critical-date": "Added a critical date",
    "add-premises": "Added space to the deal",
    "backfill-document-attachments:document.attachments": "Added document attachments",
    "complete-action:status": "Finished a next step",
    "complete-one-action:status": "Finished a next step",
    "create-national-market-deal": "Opened a national account deal",
    "dismiss-email-proposal": "Dismissed an email suggestion",
    import: "Imported the deal",
    "log-activity": "Logged an activity",
    "log-decision:decision": "Added a decision",
    "new-deal": "Opened the deal",
    "prepare-document:document": "Prepared a document",
    "reattach-deal:client_id": "Linked the deal to a client",
    "record-counter": "Logged a counteroffer",
    "record-finding:address": "Checked the address",
    "record-finding:code_requirement": "Checked building code requirements",
    "record-finding:discrepancy": "Checked for a discrepancy",
    "record-finding:market_study": "Added market research",
    "record-finding:verified": "Ran a verification check",
    "register-client-portal:client_portal": "Set up the client website",
    "resolve-post-call-candidate:next_action": "Confirmed a next step from a call",
    "set-lead": "Changed the deal owner",
    "set-market-agent:market_agent": "Changed the market agent",
    "set-next-action": "Set a next step",
    "set-next-action:next_date": "Changed the next step date",
    "set-next-step:next_step": "Changed the next step",
    "update-deal:closed_on": "Changed the closing date",
    "update-deal:invoiced_on": "Changed the invoice date",
    "update-deal:lane": "Changed the board lane",
    "update-deal:notes_path": "Updated where the deal notes are kept",
    "update-deal:outcome": "Changed the deal outcome",
    "update-deal:phase": "Changed the phase",
    "update-deal:salesforce_id": "Changed the Salesforce reference",
  }),
);

const historicalActor = (slug: unknown) =>
  knownAuthor(slug) === "" ? "" : timelineActor(slug) || "Author unavailable";
// As a field value, a partner's machine sign-in names that partner; as an author it is the automation.
const HISTORY_PARTNER: Readonly<Record<string, string | undefined>> = {
  ...ACTOR_LABEL,
  "joe-local": ACTOR_LABEL.joe,
  "dell-local": ACTOR_LABEL.dell,
};
const historicalPartner = (slug: unknown) =>
  typeof slug === "string" && Object.hasOwn(HISTORY_PARTNER, slug) ? HISTORY_PARTNER[slug] : undefined;
const words = (value: unknown) =>
  String(value).replace(/(^|[_-]+)([a-z])/g, (_, separator: string, letter: string) =>
    separator ? ` ${letter}` : letter.toUpperCase(),
  );
function historicalDay(value: unknown): string {
  const day = calendarDay(value);
  return day ? dateCaption(day) : "Date unavailable";
}
const COUNTER_BASIS = new Map([
  ["usd_sf_yr", "per square foot per year"],
  ["usd_sf_mo", "per square foot per month"],
  ["usd_mo_gross", "gross per month"],
  ["usd_yr_gross", "gross per year"],
]);
const textKey = (value: unknown) => (typeof value === "string" ? value : "");

const OLD_ACTIVITY_NAMES = new Map([
  ...Object.entries(activityLabels),
  ["email_in", "Email received"],
  ["email_out", "Email sent"],
  ["text", "Text message"],
  ["counter_sent", "Counteroffer sent"],
  ["counter_received", "Counteroffer received"],
  ["loi", "Letter of intent"],
  ["lease_signed", "Lease signed"],
]);
const OLD_SUGGESTION_NAMES = new Map([
  ["file_to_deal", "File email to this deal"],
  ["possible_new_deal", "Possible new deal"],
  ["phase_move", "Move to another phase"],
  ["next_step", "Set a next step"],
  ["reply_draft", "Draft a reply"],
]);
const OLD_HISTORY_KIND = new Map<string, readonly [string, Format]>([
  ["add-critical-date", ["Date type", (kind) => criticalDateLabel(kind)]],
  ["log-activity", ["Activity type", (kind) => OLD_ACTIVITY_NAMES.get(textKey(kind)) || words(kind)]],
  ["dismiss-email-proposal", ["Suggestion type", (kind) => OLD_SUGGESTION_NAMES.get(textKey(kind)) || words(kind)]],
]);

// References to old rows carry no display name. Only show facts the event actually held.
const OLD_HISTORY_FACTS: Readonly<Record<string, readonly [string | null, Format?]>> = {
  name: ["Deal name"],
  client_name: ["Client"],
  phase: ["Phase", (value) => (value === "dead" ? "Lost" : columnBySlug(value)?.label || words(value))],
  deal_type: [fieldLabel("kind"), words],
  market: ["Market"],
  agent_name: ["Market agent"],
  market_agent: ["Market agent"],
  lead: ["Deal owner", historicalPartner],
  owner: ["Assigned to", historicalPartner],
  assignee: ["Assigned to", historicalPartner],
  set_by: ["Set by", (value) => historicalActor(value) || undefined],
  lane: ["Board lane", words],
  next_action: ["Next step"],
  next_step: ["Next step"],
  description: ["Next step"],
  summary: ["Summary"],
  reason: ["Reason"],
  outcome: ["Outcome", words],
  status: ["Status", words],
  closed_on: ["Closing date", historicalDay],
  invoiced_on: ["Invoice date", historicalDay],
  next_date: ["Next step date", historicalDay],
  due: ["Due date", historicalDay],
  due_on: ["Due date", historicalDay],
  found: ["Result", (value) => (value ? "Found" : "Nothing found")],
  expires_on: ["Expires", historicalDay],
  proposes_correction: ["Suggested correction to", words],
  source: ["Where it came from"],
  building_created: ["New building added"],
  spaces: ["Spaces"],
  ownership: ["Owners listed"],
  client_portal_url: ["Client website"],
  salesforce_id: ["Salesforce reference"],
  round: ["Round"],
  side: ["From", words],
  rate: ["Rate", (value) => closedMoney.format(Number(value))],
  basis: ["Rate basis", (value) => COUNTER_BASIS.get(textKey(value)) || "Details unavailable"],
  template: ["Template", words],
  filled: ["Fields filled"],
  owed: ["Fields still needed"],
  attachments: [
    "Attachments",
    (value) => {
      const files = isRecord(value) ? value : {};
      return [files.pdf && "PDF", files.working && "Working copy"].filter(Boolean).join(", ") || "None";
    },
  ],
  dropped_post_call_action_ids: [
    "Earlier call follow-ups cleared",
    (value) => String(Array.isArray(value) || typeof value === "string" ? value.length : undefined),
  ],
};

function historicalValue(value: unknown, format: Format | undefined): string | undefined {
  if (value == null || value === "") return "None";
  if (format) return format(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

function importedFacts({ verb, old_value, new_value }: Record<string, unknown>): string {
  const before = isRecord(old_value) ? old_value : {};
  const after = isRecord(new_value) ? new_value : {};
  const kind = OLD_HISTORY_KIND.get(textKey(verb));
  const facts: Readonly<Record<string, readonly [string | null, Format?]>> = {
    ...OLD_HISTORY_FACTS,
    ...(kind ? { kind } : {}),
    ...(verb === "new-deal"
      ? { reason: [fieldLabel("reason"), (value: unknown) => dealTypeLabel(textKey(value)) || words(value)] }
      : {}),
  };
  return Object.entries(facts)
    .flatMap(([key, [label, format]]) => {
      const had = Object.hasOwn(before, key);
      const has = Object.hasOwn(after, key);
      const oldText = had ? historicalValue(before[key], format) : undefined;
      const newText = has ? historicalValue(after[key], format) : undefined;
      // A new value with no name drops the fact: the old name alone would read as current.
      if (has && newText === undefined) return [];
      if (oldText !== undefined && newText !== undefined && oldText !== newText) {
        return [after[key] === null ? `${label} cleared (was ${oldText})` : `${label}: ${oldText} to ${newText}`];
      }
      const text = newText ?? oldText;
      return text === undefined ? [] : [`${label}: ${text}`];
    })
    .join("\n");
}

export function importedHistoryEntries(history: unknown) {
  if (!Array.isArray(history)) return [];
  const imported: Record<string, unknown>[] = history.filter(
    (entry): entry is Record<string, unknown> => isRecord(entry) && entry.imported === true,
  );
  return imported.reverse().map((event) => {
    const key = event.field == null ? event.verb : `${event.verb}:${event.field}`;
    const known = OLD_HISTORY_ACTION.get(textKey(key));
    return {
      id: typeof event.id === "string" ? event.id : key,
      when: event.recorded_at,
      actor: historicalActor(event.actor),
      action: known || "Earlier deal activity",
      facts: known ? importedFacts(event) : "",
    };
  });
}

export function renderImportedDealHistory(history: unknown): string {
  const rows = importedHistoryEntries(history);
  if (!rows.length) return "";
  return `<section aria-labelledby="old-deal-history"><h2 id="old-deal-history">History from the old system</h2><ol class="workspace-events">${rows
    .map(
      (event) =>
        `<li>${event.actor ? `<b>${esc(event.actor)}</b> ` : ""}<time datetime="${esc(event.when)}">${esc(sourceTime(event.when))}</time>
      <div>${esc(event.action)}</div>${event.facts ? `<p class="note-original">${esc(event.facts)}</p>` : ""}</li>`,
    )
    .join("")}</ol></section>`;
}

export function renderDealTimeline(detail: TimelineDetail, now = Date.now()): string {
  const view = dealTimeline(detail, now);
  return `<section class="deal-timeline" data-detail-read="timeline" aria-label="Deal phases and timeline"><h3>Phase timeline</h3><ol class="phase-rail">${view.phases.map((p) => `<li${p.current ? ' aria-current="step"' : ""}><span>${esc(p.label)}</span>${p.day ? `<time datetime="${esc(p.day)}">${esc(dateCaption(p.day))}</time>` : ""}</li>`).join("")}</ol></section>`;
}

function updatePreview(entries: readonly TimelineEntry[], detail: TimelineDetail, now: number): string {
  const [entry] = entries;
  const count = `${entries.length} update${entries.length === 1 ? "" : "s"}`;
  if (isEmailActivity(entry?.kind ?? "")) {
    const summary = emailActivity({
      summary: entry?.summary ?? null,
      contacts: dealActivityContacts(detail.participants, detail.deal),
      properties: detail.properties ?? [],
    });
    const when = recentDay(entry?.when ?? "", today(now)) || "Date not recorded";
    return `${concise(summary, 72)} ${when} · ${count}`;
  }
  const date = new Date(entry?.when || Number.NaN);
  const day = Number.isFinite(date.getTime())
    ? date.toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric" })
    : "Date not recorded";
  return `${count} · ${day} · ${concise(entry?.summary, 72)}`;
}

function visibleUpdates(detail: TimelineDetail, now: number): TimelineEntry[] {
  return (detail.entries || [])
    .filter((e) => {
      if (e.source === "document") return false;
      const held = calendarDay(e.holdUntil);
      return e.source !== "hold" || (held !== null && held > today(now));
    })
    .map((e) => (e.source === "hold" ? { ...e, kind: `Held until ${dateCaption(calendarDay(e.holdUntil))}` } : e));
}

function attributedActivityIds(detail: TimelineDetail, engineSignIn: boolean): Set<unknown> {
  const notes =
    engineSignIn && isEngineDealDetail(detail) ? (detail.thread || []).filter((note) => note.kind === "note") : [];
  return new Set(
    [...(detail.activities || []), ...notes]
      .map((activity) => activity.id)
      .filter(
        (id) => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
      ),
  );
}

export function renderDealUpdates(
  detail: TimelineDetail,
  now = Date.now(),
  {
    engineSignIn = false,
    noteHtml = esc,
  }: { engineSignIn?: boolean; noteHtml?: (value: string | null | undefined) => string } = {},
): string {
  const entries = visibleUpdates(detail, now);
  if (!entries.length) return "";
  const activityIds = attributedActivityIds(detail, engineSignIn);
  const attribution = (id: string | undefined) =>
    activityIds.has(id)
      ? `<button type="button" class="btn" data-attribution-id="${esc(id)}" aria-expanded="false">Show deal attribution</button>`
      : "";
  return `<section class="deal-updates" data-detail-read="updates" aria-label="Deal updates"><h3>Updates</h3>${entries.length ? `<details class="updates-history"><summary data-detail-focus="update-history"><span>${esc(updatePreview(entries, detail, now))}</span></summary>${(detail.activities || []).length >= 50 ? '<p class="updates-scope">Includes the latest 50 activities; older activities may be omitted.</p>' : ""}${entries.map((e) => `<article class="deal-note" data-id="${esc(e.id)}" data-kind="${esc(e.kind)}"><div class="timeline-entry-top"><b>${esc(authorLabel(e.actor))}</b><time datetime="${esc(e.when || "")}">${esc(sourceTime(e.when, undefined, "Date not recorded"))}</time></div><small>${esc(e.kind)}</small><p>${noteHtml(e.summary)}</p>${attribution(e.id)}${e.original && e.original !== e.summary ? `<details><summary data-detail-focus="entry-original:${esc(e.id)}">Read full update</summary><p class="note-original">${noteHtml(e.original)}</p></details>` : ""}</article>`).join("")}</details>` : "<p>No updates recorded.</p>"}</section>`;
}
export function updateCountdowns(root: ParentNode, now = Date.now()): void {
  for (const node of root.querySelectorAll<HTMLElement>("[data-countdown]")) {
    const value = countdown(
      { day: node.dataset.countdown, deadline: node.dataset.deadline === "true", status: node.dataset.dateStatus },
      now,
    );
    node.textContent = value.text;
    const tile = node.closest<HTMLElement>(".critical-date");
    if (tile) tile.dataset.state = value.state;
  }
}

function createActivityAttributionRead(options: McpRequestOptions = {}) {
  const request = createMcpRequests(options);
  return async (activityId: string, signal: AbortSignal): Promise<unknown> => {
    const result = await request("read-activity-deal-attribution", { activity_id: activityId }, { signal });
    if (result.kind === "authorization")
      throw Object.assign(new Error("Sign in to read attribution"), { status: result.status });
    if (result.kind !== "payload" || result.isError) throw new Error("Activity attribution unavailable");
    return result.payload;
  };
}

export type ActivityAttributionOptions = {
  engineSignIn?: boolean | undefined;
  read?: ((activityId: string, signal: AbortSignal) => Promise<unknown>) | undefined;
  load?: AttributionLoader | undefined;
  onDenied?: ((error: unknown) => void) | undefined;
};

export function mountActivityAttribution(
  root: Element,
  {
    engineSignIn = false,
    read = createActivityAttributionRead(),
    load = () => import("../activity-attribution.tsx"),
    onDenied = () => {},
  }: ActivityAttributionOptions = {},
) {
  const current = createCurrentRead();
  let selected: HTMLElement | null = null;
  let view: ReturnType<typeof AttributionModule.mountActivityAttributionView> | null = null;
  let host: HTMLElement | null = null;
  let busy = false;
  let disposed = false;
  const buttons = () => root.querySelectorAll<HTMLButtonElement>("[data-attribution-id]");
  function clear(returnFocus = true) {
    current.invalidate();
    busy = false;
    view?.dispose();
    view = null;
    host?.remove();
    host = null;
    const trigger = selected;
    selected = null;
    buttons().forEach((button) => {
      button.disabled = false;
      button.setAttribute("aria-expanded", "false");
    });
    if (returnFocus && trigger?.isConnected) trigger.focus();
  }
  async function show(trigger: HTMLElement) {
    if (busy || disposed || !root.isConnected) return;
    clear(false);
    selected = trigger;
    busy = true;
    trigger.setAttribute("aria-expanded", "true");
    buttons().forEach((button) => {
      button.disabled = button !== trigger;
    });
    host = document.createElement("div");
    root.append(host);
    host.setAttribute("role", "status");
    host.textContent = "Loading deal attribution…";
    const container = host;
    await current.run<AttributionValue, void, void>(
      async (operation) => {
        const module = await operation.read(load());
        view = module.mountActivityAttributionView(
          container,
          () => clear(),
          () => void show(trigger),
        );
        view.update({ kind: "loading" });
        const activityId = trigger.dataset.attributionId ?? "";
        if (engineSignIn) {
          const response = await operation.read(
            sessionFetch(`/api/engine/activities/${encodeURIComponent(activityId)}/deal-attribution`, {
              signal: operation.signal,
            }),
          );
          return module.decodeEngineActivityDealAttribution(response);
        }
        const response = await operation.read(read(activityId, operation.signal));
        return module.parseActivityDealAttribution(response, activityId);
      },
      {
        success(value) {
          view?.update({ kind: "result", value });
        },
        failure(error) {
          const status = isRecord(error) ? error.status : undefined;
          if (status === 401 || status === 403) {
            retire();
            onDenied(error);
            return;
          }
          const timedOut = isRecord(error) && (error.code === "read_timeout" || error.name === "TimeoutError");
          if (view) view.update({ kind: engineSignIn && timedOut ? "sign-in" : "failure" });
          else {
            container.textContent = "Deal attribution could not be loaded. ";
            const retry = document.createElement("button");
            retry.type = "button";
            retry.className = "btn";
            retry.textContent = "Retry attribution";
            retry.onclick = () => void show(trigger);
            container.append(retry);
          }
        },
      },
    );
    if (selected === trigger && host === container) {
      busy = false;
      buttons().forEach((button) => {
        button.disabled = false;
      });
    }
  }
  const click = (event: Event) => {
    const target = event.target;
    const elCtor = root.ownerDocument.defaultView?.Element ?? (typeof Element === "function" ? Element : null);
    if (!elCtor || !(target instanceof elCtor)) return;
    const trigger = target.closest<HTMLElement>("[data-attribution-id]");
    if (trigger && root.contains(trigger)) void show(trigger);
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && selected) {
      event.preventDefault();
      event.stopPropagation();
      clear();
    }
  };
  root.addEventListener("click", click);
  window.addEventListener("keydown", keydown, true);
  const retire = () => {
    disposed = true;
    clear(false);
    current.dispose();
    root.removeEventListener("click", click);
    window.removeEventListener("keydown", keydown, true);
    window.removeEventListener("doctorcre-session-invalidated", retire);
  };
  window.addEventListener("doctorcre-session-invalidated", retire);
  return { dispose: retire };
}

const dateAskNode = (el: ElementFactory, resolution: string) =>
  el("button", { type: "button", class: "btn", "data-date-ask": resolution }, DATE_RESOLUTIONS.get(resolution));

function dateDecisionNodes(el: ElementFactory, date: TimelineDate): DomChild {
  const proposed = date.status === "proposed";
  const confirm = dateConfirmation(date);
  return date.status === "open" || proposed
    ? el(
        "form",
        { id: dateFormId(date.id), "data-date-decision": date.id, "data-proposal": proposed ? "true" : null },
        el(
          "div",
          { class: "date-reason", hidden: "" },
          el(
            "label",
            null,
            "Reason ",
            el("input", {
              name: "reason",
              required: "",
              maxlength: "1000",
              "data-detail-focus": `date-reason:${date.id}`,
            }),
          ),
          el("button", { type: "submit", class: "btn" }),
          el("button", { type: "button", class: "btn btn-quiet", "data-date-ask": "" }, "Cancel"),
        ),
        el(
          "div",
          { class: "date-actions" },
          "\n        ",
          confirm
            ? el("button", { type: "submit", class: "btn", value: confirm.value, formnovalidate: "" }, confirm.label)
            : "",
          "\n        ",
          dateAskNode(el, "dropped"),
          "\n      ",
        ),
      )
    : "";
}

function dateTileNode(
  el: ElementFactory,
  d: TimelineDate,
  body: { state: CountdownState; content: DomChild },
  { proposed = false, panel }: { proposed?: boolean; panel: DomChild },
): HTMLElement {
  const panelId = `critical-date-${d.id}`;
  return el(
    "article",
    { class: "critical-date", "data-date-id": d.id, "data-state": body.state },
    el(
      "h3",
      null,
      el(
        "button",
        { type: "button", class: "date-open", popovertarget: panelId, "data-detail-focus": `date-open:${d.id}` },
        d.label,
      ),
      proposed || d.review_reason
        ? el("span", { class: "date-proposed" }, d.review_reason ? "Review" : "proposed")
        : "",
    ),
    "\n    ",
    body.content,
    "\n    ",
    el("div", { popover: "", id: panelId, class: "date-panel", role: "dialog", "aria-label": d.label }, panel),
  );
}

function datePanelNodes(
  el: ElementFactory,
  d: TimelineDate,
  status: string | false | undefined,
  decided: boolean,
): DomChild[] {
  return [
    el("h3", null, d.label),
    el(
      "p",
      null,
      d.day ? el("time", { datetime: d.day }, dateCaption(d.day)) : "Date not recorded",
      status ? ` · ${status}` : "",
    ),
    "\n    ",
    d.original ? el("p", { class: "note-original" }, d.original) : "",
    !d.day && d.evidence ? el("p", { class: "date-source" }, "Source: ", d.evidence) : "",
    "\n    ",
    decided ? dateDecisionNodes(el, d) : "",
  ];
}

function datedTileNode(el: ElementFactory, d: DatedDate, now: number, dateDecisions: boolean): HTMLElement {
  const decided = dateDecisions && isSavedDate(d);
  const proposed = decided && d.status === "proposed";
  const count = countdown(d, now);
  const day = el("time", { datetime: d.day }, tileDay(d.day, now));
  const until = el(
    "strong",
    { "data-countdown": d.day, "data-deadline": Boolean(d.deadline), "data-date-status": d.status || "" },
    count.text,
  );
  const confirm =
    decided && dateConfirmation(d)?.value === "confirm"
      ? el(
          "button",
          { type: "submit", class: "btn date-confirm", form: dateFormId(d.id), value: "confirm", formnovalidate: "" },
          "Confirm",
        )
      : "";
  return dateTileNode(
    el,
    d,
    { state: count.state, content: el("p", null, day, el("span", null, until, confirm)) },
    { proposed, panel: datePanelNodes(el, d, decided && dateStatus(d, count), decided) },
  );
}

function undatedTileNode(el: ElementFactory, d: TimelineDate): HTMLElement {
  const text = d.dateState === "missing" ? "Date not recorded" : "Date unavailable";
  return dateTileNode(
    el,
    d,
    {
      state: "unknown",
      content: el("p", null, el("strong", null, text), d.status ? el("small", null, "Status: ", d.status) : ""),
    },
    { panel: datePanelNodes(el, d, d.status, false) },
  );
}

export function criticalDateNodes(
  el: ElementFactory,
  detail: TimelineDetail,
  now = Date.now(),
  dateDecisions = false,
  canAdd = false,
): HTMLElement {
  const view = dealTimeline(detail, now, dateDecisions);
  const tiles = [
    ...view.dates.filter(unsettled).map((d) => datedTileNode(el, d, now, dateDecisions)),
    ...view.undated.filter(unsettled).map((d) => undatedTileNode(el, d)),
  ];
  const addDate = { type: "button", popovertarget: "addDatePanel", "data-detail-focus": "add-date" };
  const body = tiles.length
    ? [tiles, canAdd ? el("button", { ...addDate, class: "critical-date-add", "aria-label": "Add date" }, "+") : ""]
    : el(
        "p",
        { class: "critical-dates-empty" },
        "No critical dates",
        canAdd ? el("button", { ...addDate, class: "btn" }, "+ Add date") : "",
      );
  return el("section", { class: "critical-dates", "data-detail-read": "dates", "aria-label": "Critical dates" }, body);
}

export function dealTimelineNodes(el: ElementFactory, detail: TimelineDetail, now = Date.now()): HTMLElement {
  const view = dealTimeline(detail, now);
  return el(
    "section",
    { class: "deal-timeline", "data-detail-read": "timeline", "aria-label": "Deal phases and timeline" },
    el("h3", null, "Phase timeline"),
    el(
      "ol",
      { class: "phase-rail" },
      view.phases.map((p) =>
        el(
          "li",
          { ...(p.current ? { "aria-current": "step" } : null) },
          el("span", null, p.label),
          p.day ? el("time", { datetime: p.day }, dateCaption(p.day)) : "",
        ),
      ),
    ),
  );
}

export function dealUpdateNodes(
  el: ElementFactory,
  detail: TimelineDetail,
  now = Date.now(),
  {
    engineSignIn = false,
    noteNodes = (value) => value,
  }: { engineSignIn?: boolean; noteNodes?: (value: string | null | undefined) => DomChild } = {},
): DomChild {
  const entries = visibleUpdates(detail, now);
  if (!entries.length) return "";
  const activityIds = attributedActivityIds(detail, engineSignIn);
  const attribution = (id: string | undefined) =>
    activityIds.has(id)
      ? el(
          "button",
          { type: "button", class: "btn", "data-attribution-id": id, "aria-expanded": "false" },
          "Show deal attribution",
        )
      : "";
  return el(
    "section",
    { class: "deal-updates", "data-detail-read": "updates", "aria-label": "Deal updates" },
    el("h3", null, "Updates"),
    entries.length
      ? el(
          "details",
          { class: "updates-history" },
          el(
            "summary",
            { "data-detail-focus": "update-history" },
            el("span", null, updatePreview(entries, detail, now)),
          ),
          (detail.activities || []).length >= 50
            ? el("p", { class: "updates-scope" }, "Includes the latest 50 activities; older activities may be omitted.")
            : "",
          entries.map((e) =>
            el(
              "article",
              { class: "deal-note", "data-id": e.id, "data-kind": e.kind },
              el(
                "div",
                { class: "timeline-entry-top" },
                el("b", null, authorLabel(e.actor)),
                el("time", { datetime: e.when || "" }, sourceTime(e.when, undefined, "Date not recorded")),
              ),
              el("small", null, e.kind),
              el("p", null, noteNodes(e.summary)),
              attribution(e.id),
              e.original && e.original !== e.summary
                ? el(
                    "details",
                    null,
                    el("summary", { "data-detail-focus": `entry-original:${e.id}` }, "Read full update"),
                    el("p", { class: "note-original" }, noteNodes(e.original)),
                  )
                : "",
            ),
          ),
        )
      : el("p", null, "No updates recorded."),
  );
}
