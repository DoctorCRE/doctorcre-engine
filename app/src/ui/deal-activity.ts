import { z } from "zod";
import type {
  DealActivity,
  DealCorrespondence,
  DealNote,
  DealNoteDigest,
  DealStep,
  NextDealChangeEvent,
  NextDealTimeline,
} from "../../../shared/deals.ts";
import { type BrokerRequestSource, brokerRequestsPanel } from "./deal-broker-requests.ts";
import { disclosureChevron } from "./deal-path.ts";
import { type Child as DomChild, dom, revealHorizontalChild } from "./dom.ts";
import {
  buildDocQuoteHref,
  type EmailQuoteSelection,
  extractEmailQuote,
  type QuotedEmailMessage,
} from "./home/email-quote.ts";
import { mapConversationParagraphs, sourceExcerptText } from "./home/source-excerpt.ts";
import { READ_ONLY_REASON } from "./js/private-session.ts";
import {
  activitySender,
  activityWhen,
  dealActivityContacts,
  emailActivity,
  emailTopic,
  isEmailActivity,
} from "./plain-activity.ts";
import { filedSendOutcome } from "./send-outcome.ts";

type Child = Node | string | number | null | undefined | Child[];

function childNodes(...children: Child[]): (Node | string)[] {
  const nodes: (Node | string)[] = [];
  for (const child of children) {
    if (Array.isArray(child)) {
      for (const node of childNodes(...child)) append(node);
    } else if (child != null && child !== "") append(child);
  }
  return nodes;

  function append(node: Node | string | number) {
    const last = nodes.at(-1);
    if (typeof node === "object") nodes.push(node);
    else if (typeof last === "string") nodes[nodes.length - 1] = last + node;
    else nodes.push(String(node));
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string | number | null> | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes ?? {})) {
    if (value != null) node.setAttribute(name, String(value));
  }
  node.append(...childNodes(...children));
  return node;
}

export type ActivityPorts = {
  businessDay: (when: Date) => string;
  compareInstants: (left: string, right: string) => number;
  escapeText: (value: unknown) => string;
  emailSubject: (subject: string | null) => string;
  calendarDay: (when: unknown) => string | null;
  changeText: (event: { verb?: string; field?: string; new_value?: unknown }, planTours: boolean) => string;
  dateCaption: (day: string) => string;
  importedHistoryEntries: (history: unknown) => ReadonlyArray<{
    id: string;
    when: string;
    actor: string;
    action: string;
    facts: string;
  }>;
  timelineActor: (actor: unknown) => string;
  sourceTime: (when: string, now?: Date) => string;
  noteText: (value: unknown) => string;
};

type EmailFold = (body: string, sender: string | null) => { text: string };

type ActivityItem = {
  id: string;
  key: string;
  filter: ActivityFilter;
  when: string;
  who: string;
  displayWho?: string;
  title: string;
  /** The whole text the open item shows: its first line heads it, the rest is its body. */
  text: string;
  /** A filed email, opened as its conversation. */
  email?: string;
  sendOutcome?: unknown;
  /** A finished tour's visited properties. */
  properties?: string[];
  /** An activity whose deal attribution the open item can show. */
  activity?: string;
  callId?: string | undefined;
  noteId?: string | undefined;
  callText?: string | undefined;
  /** An imported AI note, a system note or old imported history: listed under its own fold. */
  imported?: boolean;
  day: string;
  caption: string;
};

type ItemFacts = Pick<ActivityItem, "id" | "filter" | "who" | "title"> &
  Partial<
    Pick<
      ActivityItem,
      | "displayWho"
      | "text"
      | "email"
      | "sendOutcome"
      | "properties"
      | "activity"
      | "callId"
      | "noteId"
      | "callText"
      | "imported"
    >
  > & {
    when: unknown;
  };

const CALLS = new Set(["call", "meeting", "tour"]);
const NOTE_KINDS = new Set(["note", "notes", "internal_note", "call_note"]);
const NOTE_VERBS = new Set([
  "note",
  "add_note",
  "add_deal_note",
  "log_note",
  "record_note",
  "edit_note",
  "update_note",
]);
const noteCode = (value: unknown) => (text(value) ?? "").trim().toLowerCase().replaceAll("-", "_");
const isNoteKind = (value: unknown) => NOTE_KINDS.has(noteCode(value));

function isNoteEvent(event: WireFields<NextDealChangeEvent> & { kind?: unknown; type?: unknown }) {
  return (
    isNoteKind(event.field) ||
    NOTE_VERBS.has(noteCode(event.verb)) ||
    isNoteKind(event.kind) ||
    isNoteKind(event.type) ||
    isNoteKind(record(event.new_value)?.kind)
  );
}

const importedNoteAction = /^(?:(?:added|logged|recorded|edited|updated) (?:an? )?)?(?:internal |call )?notes?$/i;
const ENDED_STEPS = new Map([
  ["done", "Done"],
  ["cancelled", "Cancelled"],
  ["expired", "Expired"],
]);
const FILTERS = [
  ["emails", "Emails"],
  ["notes", "Notes"],
  ["calls", "Calls and meetings"],
  ["documents", "Files"],
  ["changes", "Changes"],
] as const;
type ActivityFilter = (typeof FILTERS)[number][0];
const EMPTY_LINE = new Map<ActivityFilter, string>([
  ["emails", "No emails."],
  ["notes", "No notes."],
  ["calls", "No calls or meetings."],
  ["documents", "No files."],
  ["changes", "No changes."],
]);

const plainEmail: EmailFold = (body) => ({ text: body });
const activityOf = (id: unknown) => (typeof id === "string" && id ? { activity: id } : {});

type WireFields<T> = { [K in T extends unknown ? keyof T : never]?: unknown };
type ActivityDetail = WireFields<
  Omit<NextDealTimeline, "events"> & { history: NextDealTimeline["events"]; deal: unknown; client_name: unknown }
>;
type NoteLink = { activity_id?: unknown; call_id?: unknown };
type ActivityNote = WireFields<DealNote> & NoteLink & { at?: unknown; recorded_at?: unknown; origin?: unknown };
const QUIET_ORIGINS = new Set<unknown>(["ai_import", "system"]);
type ActivityEntry = WireFields<DealActivity> &
  NoteLink & { detail?: unknown; notes?: unknown; sender_name?: unknown; sender?: unknown; note_id?: unknown };
type ActivityCorrespondence = WireFields<DealCorrespondence> & { note_id?: unknown };
type ActivityStep = WireFields<DealStep> & { actor?: unknown };

function propertyLine(
  property: WireFields<NonNullable<Extract<DealCorrespondence, { kind: "meeting" }>["properties"]>[number]>,
): string[] {
  const address = text(property.address);
  const name = text(property.name);
  return address ? [name ? `${name}, ${address}` : address] : [];
}
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
/** A note's row leads with its whole opening sentence; the row's width decides where it ends. */
function noteTopic(note: string): string {
  const line = oneLine(note);
  return line.match(/^.{12,}?[.!?](?=\s|$)/)?.[0] ?? line;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function record<T extends object = Record<string, unknown>>(value: unknown): WireFields<T> | null {
  return isRecord(value) ? value : null;
}

function rows<T extends object = Record<string, unknown>>(value: unknown): WireFields<T>[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = record<T>(item);
    return row ? [row] : [];
  });
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function values<T extends object>(list: readonly T[], key: keyof T): Set<string> {
  return new Set(
    list.flatMap((item) => {
      const value = text(item[key]);
      return value ? [value] : [];
    }),
  );
}

const knownFilter = (filter: string | undefined): ActivityFilter =>
  FILTERS.find(([id]) => id === filter)?.[0] ?? "emails";

function weekStart(day: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

function monthName(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
}

export function activityGroupLabel(day: string, now: Date, ports: ActivityPorts): string {
  if (!day) return "Date not recorded";
  const today = ports.businessDay(now);
  if (weekStart(day) === weekStart(today)) return "This week";
  const [year, month] = day.split("-");
  const [nowYear, nowMonth] = today.split("-");
  if (year && month && year === nowYear && month === nowMonth) return `Earlier in ${monthName(day)}`;
  return !year || year === nowYear ? monthName(day) : `${monthName(day)} ${year}`;
}

function stamped(
  when: unknown,
  now: Date,
  ports: ActivityPorts,
): { when: string; day: string; caption: string } | null {
  if (!ports.calendarDay(when)) return null;
  const value = text(when);
  if (!value) return null;
  const dateOnly = value.length === 10;
  const instant = new Date(dateOnly ? `${value}T12:00:00Z` : value);
  if (!Number.isFinite(instant.getTime())) return null;
  return {
    when: value,
    day: dateOnly ? value : ports.businessDay(instant),
    caption: dateOnly ? ports.dateCaption(value) : ports.sourceTime(value, now),
  };
}

function sameDocument(event: WireFields<NextDealChangeEvent>, ids: Set<string>, names: Set<string>): boolean {
  const activityId = text(event.activity_id);
  if (activityId && ids.has(activityId)) return true;
  const field = `${text(event.verb) ?? ""} ${text(event.field) ?? ""}`;
  if (!/document|attachment/i.test(field)) return false;
  const value = record(event.new_value);
  const name = value ? text(value.name) || text(value.filename) : text(event.new_value);
  return name !== null && names.has(name);
}

function push(items: ActivityItem[], row: ItemFacts, now: Date, ports: ActivityPorts, undated = false): void {
  const title = row.filter === "notes" ? noteTopic(row.title) : oneLine(row.title);
  if (!title) return;
  const stamp = stamped(row.when, now, ports) ?? (undated ? { when: "", day: "", caption: "Date not recorded" } : null);
  if (!stamp) return;
  const key = `${row.filter}:${row.id || items.length}`;
  const fullText = row.email ? (row.text ?? row.title) : row.text?.trim() || row.title.trim();
  items.push({ ...row, ...stamp, key, title, text: fullText });
}

function collapseRepeats(items: ActivityItem[], digests: unknown): ActivityItem[] {
  const byId = new Map(items.filter((item) => item.filter === "notes" && item.imported).map((item) => [item.id, item]));
  const dropped = new Set<ActivityItem>();
  for (const digest of rows<DealNoteDigest>(digests)) {
    const ids: unknown[] = Array.isArray(digest.source_note_ids) ? digest.source_note_ids : [];
    const members = ids.flatMap((id) => (typeof id === "string" ? (byId.get(id) ?? []) : []));
    const [newest, ...older] = members;
    const label = text(digest.text);
    if (!newest || !older.length || !label) continue;
    const body = oneLine(newest.text).toLowerCase();
    if (older.some((item) => oneLine(item.text).toLowerCase() !== body)) continue;
    newest.title = label;
    for (const item of older) dropped.add(item);
  }
  return dropped.size ? items.filter((item) => !dropped.has(item)) : items;
}

export function activityItems(
  detail: unknown,
  options: Pick<ActivityOptions, "planTours" | "now" | "fold" | "open" | "ports">,
): ActivityItem[] {
  const source: ActivityDetail = record<NextDealTimeline>(detail) ?? {};
  const now = options.now ?? new Date();
  const fold = options.fold ?? plainEmail;
  const { ports } = options;
  const planTours = options.planTours ?? false;
  const deal = record(source.deal);
  const contacts = dealActivityContacts(
    rows<NextDealTimeline["participants"][number]>(source.participants).map((party) => ({
      name: text(party.name),
      email: text(party.email),
      role: text(party.role),
      actor: text(party.actor),
    })),
    {
      client_name: text(source.client_name) ?? text(deal?.client_name),
      client_email: text(source.client_email) ?? text(deal?.client_email),
    },
  );
  const properties = rows<NextDealTimeline["properties"][number]>(source.properties).flatMap((property) => {
    const address = text(property.address);
    return address === null ? [] : [{ name: text(property.name), address }];
  });
  const notes: ActivityNote[] = rows<DealNote>(source.thread);
  const noteIds = values(notes, "id");
  const correspondence: ActivityCorrespondence[] = rows<DealCorrespondence>(source.correspondence);
  const correspondenceIds = values(correspondence, "activity_id");
  const activities: ActivityEntry[] = rows<DealActivity>(source.activities);
  const activitiesById = new Map(
    activities.flatMap((activity) => {
      const id = text(activity.id);
      return id ? [[id, activity] as const] : [];
    }),
  );
  const documents = rows<NextDealTimeline["documents"][number]>(source.documents);
  const documentIds = values(documents, "id");
  const documentNames = values(documents, "name");
  const items: ActivityItem[] = [];
  for (const note of notes) {
    push(
      items,
      {
        id: text(note.id) ?? "",
        filter: "notes",
        when: note.created_at ?? note.at ?? note.recorded_at,
        who: ports.timelineActor(note.actor),
        title: ports.noteText(note.text),
        ...activityOf(note.id),
        callId: text(note.activity_id) ?? text(note.call_id) ?? undefined,
        ...(QUIET_ORIGINS.has(note.origin) && { imported: true }),
      },
      now,
      ports,
      true,
    );
  }
  const seenCorrespondence = new Set<string>();
  for (const entry of correspondence) {
    const kind = text(entry.kind);
    const meeting = kind === "meeting";
    if (!meeting && kind !== "email") continue;
    const id = text(entry.activity_id) ?? "";
    if (id && seenCorrespondence.has(id)) continue;
    if (id) seenCorrespondence.add(id);
    const subject = text(entry.subject);
    const title = meeting ? text(entry.title)?.trim() || "Untitled meeting" : subject || ports.emailSubject(subject);
    const activity = activitiesById.get(id);
    const summary = (meeting && ports.noteText(activity?.summary)) || ports.noteText(entry.summary);
    const sender = { sender_name: text(entry.sender_name), sender: text(entry.sender) };
    const detail = ports.noteText(activity?.notes) || ports.noteText(activity?.detail);
    const callText = [...new Set([title, summary, detail].filter(Boolean))].join("\n");
    const visited = planTours && meeting ? rows(entry.properties).flatMap(propertyLine) : [];
    push(
      items,
      {
        id,
        filter: meeting ? "calls" : "emails",
        when: entry.happened_at,
        who: meeting
          ? activity?.actor !== undefined
            ? ports.timelineActor(activity.actor)
            : ""
          : sender.sender_name || sender.sender || "Unknown sender",
        title: meeting
          ? title
          : emailTopic(summary, properties) || emailTopic(subject, properties) || "Email without a subject",
        ...activityOf(id),
        ...(meeting
          ? {
              text: callText,
              callText: summary || detail ? callText : undefined,
              noteId: text(entry.note_id) ?? text(activity?.note_id) ?? undefined,
            }
          : { email: id, text: title, displayWho: activitySender(sender, contacts), sendOutcome: entry.send_outcome }),
        ...(visited.length ? { properties: visited } : {}),
      },
      now,
      ports,
    );
  }
  const seenActivities = new Set<string>();
  for (const activity of activities) {
    const id = text(activity.id) ?? "";
    const kind = text(activity.kind) ?? "";
    const call = CALLS.has(kind);
    const note = isNoteKind(kind);
    if (id && (correspondenceIds.has(id) || (!call && noteIds.has(id)) || seenActivities.has(id))) continue;
    if (id) seenActivities.add(id);
    const summary = ports.noteText(activity.summary).trim();
    const detail = (ports.noteText(activity.notes) || ports.noteText(activity.detail)).trim();
    const raw = summary || detail;
    const email = isEmailActivity(kind);
    const mailSender = { sender_name: text(activity.sender_name), sender: text(activity.sender) };
    const sender = mailSender.sender_name?.trim() || mailSender.sender?.trim() || null;
    const cleaned = email && raw ? fold(raw, sender).text : raw;
    const callText = [...new Set([summary, detail].filter(Boolean))].join("\n");
    const linked =
      call &&
      id &&
      (activity.note_id || noteIds.has(id) || notes.some((note) => note.activity_id === id || note.call_id === id));
    const focusedCall = kind === "call" && id && (options.open === `notes:${id}` || options.open === `calls:${id}`);
    push(
      items,
      {
        id,
        filter: email ? "emails" : call ? "calls" : note ? "notes" : "changes",
        when: activity.occurred_at,
        who: email ? sender || ports.timelineActor(activity.actor) : ports.timelineActor(activity.actor),
        title: email
          ? emailActivity({ summary: cleaned, contacts, properties })
          : call
            ? cleaned.split("\n")[0] || (linked || focusedCall ? (kind === "call" ? "Call" : "Meeting") : "")
            : cleaned,
        ...activityOf(id),
        ...(email && { text: cleaned, displayWho: activitySender(mailSender, contacts) }),
        ...(call && { callText, text: callText, noteId: text(activity.note_id) ?? undefined }),
        ...(note && { callId: text(activity.activity_id) ?? text(activity.call_id) ?? undefined }),
      },
      now,
      ports,
      note,
    );
  }
  for (const file of documents) {
    const name = text(file.name);
    if (!name) continue;
    push(
      items,
      {
        id: text(file.id) ?? "",
        filter: "documents",
        when: file.prepared_at,
        who: ports.timelineActor(file.actor),
        title: name,
      },
      now,
      ports,
    );
  }
  const steps: ActivityStep[] = rows<DealStep>(source.next_actions);
  for (const step of steps) {
    const status = ENDED_STEPS.get(text(step.status) ?? "");
    const name = text(step.title) || text(step.description);
    if (!status || !name) continue;
    const due = text(step.due_on);
    const updated = text(step.updated_at);
    const dueLabel = updated && due && ports.calendarDay(due) ? `Due ${ports.dateCaption(due)}` : "";
    push(
      items,
      {
        id: text(step.id) ?? "",
        filter: "changes",
        when: step.updated_at ?? step.due_on,
        who: ports.timelineActor(step.actor),
        title: [name, status, dueLabel].filter(Boolean).join(" · "),
      },
      now,
      ports,
    );
  }
  for (const event of rows<NextDealChangeEvent>(source.history)) {
    const activityId = text(event.activity_id);
    const note = isNoteEvent(event);
    if (
      (activityId &&
        (noteIds.has(activityId) ||
          (note
            ? isNoteKind(activitiesById.get(activityId)?.kind)
            : correspondenceIds.has(activityId) || activitiesById.has(activityId)))) ||
      sameDocument(event, documentIds, documentNames)
    )
      continue;
    const verb = text(event.verb);
    const field = text(event.field);
    push(
      items,
      {
        id: text(event.id) ?? "",
        filter: note ? "notes" : "changes",
        ...(note && activityId && { callId: activityId }),
        when: event.recorded_at,
        who: ports.timelineActor(event.actor),
        title: note
          ? ports.noteText(event.new_value)
          : ports.changeText(
              { ...(verb ? { verb } : {}), ...(field ? { field } : {}), new_value: event.new_value },
              planTours,
            ),
      },
      now,
      ports,
      note,
    );
  }
  const importedNotes = new Map(
    rows<NextDealChangeEvent & { imported?: unknown }>(source.imported_deal_history).flatMap((event) => {
      if (event.imported !== true || !isNoteEvent(event)) return [];
      const verb = text(event.verb);
      const field = text(event.field);
      const key = text(event.id) ?? (field ? `${verb}:${field}` : verb);
      return key ? [[key, ports.noteText(event.new_value)] as const] : [];
    }),
  );
  for (const event of ports.importedHistoryEntries(source.imported_deal_history)) {
    const facts = event.facts ? event.facts.split("\n") : [];
    const note = importedNotes.has(event.id) || importedNoteAction.test(event.action);
    const body = importedNotes.get(event.id);
    push(
      items,
      {
        id: event.id,
        filter: note ? "notes" : "changes",
        when: event.when,
        who: event.actor,
        title: body || [event.action, ...facts].filter(Boolean).join(" · "),
        text: body || [event.action, ...facts].filter(Boolean).join("\n"),
        imported: true,
      },
      now,
      ports,
    );
  }
  return collapseRepeats(items, source.note_digests).sort(
    (left, right) => right.day.localeCompare(left.day) || ports.compareInstants(left.when, right.when),
  );
}

function groups(items: ActivityItem[], now: Date, ports: ActivityPorts): { label: string; items: ActivityItem[] }[] {
  const grouped: { label: string; items: ActivityItem[] }[] = [];
  for (const item of items) {
    const label = activityGroupLabel(item.day, now, ports);
    const last = grouped.at(-1);
    if (last?.label === label) last.items.push(item);
    else grouped.push({ label, items: [item] });
  }
  return grouped;
}

const callNoteOpener = (key: string) => `note-for:${key}`;

function callNotes(items: ActivityItem[]) {
  const byId = new Map<string, ActivityItem>();
  const byCall = new Map<string, ActivityItem>();
  for (const item of items) {
    if (item.filter !== "notes") continue;
    if (item.id && !byId.has(item.id)) byId.set(item.id, item);
    if (item.callId && !byCall.has(item.callId)) byCall.set(item.callId, item);
  }
  const targets = new Map<string, string>();
  const withNotes = items.flatMap((item): ActivityItem[] => {
    if (item.filter !== "calls") return [item];
    const linked = (item.noteId ? byId.get(item.noteId) : undefined) ?? byCall.get(item.id) ?? byId.get(item.id);
    if (linked) {
      targets.set(callNoteOpener(item.key), linked.key);
      return [item];
    }
    const key = `notes:${item.key.slice("calls:".length)}`;
    if (!item.callText) {
      targets.set(key, item.key);
      return [item];
    }
    targets.set(callNoteOpener(item.key), key);
    return [item, { ...item, key, filter: "notes", text: item.callText }];
  });
  return { items: withNotes, targets };
}

export function showActivityFilter(root: ParentNode, filter: string): string {
  const chosen = knownFilter(filter);
  const current = root.querySelector<HTMLElement>("[data-activity-filter][aria-pressed='true']");
  const close =
    current?.dataset.activityFilter !== chosen
      ? root.querySelector<HTMLElement>(".activity-pane [data-activity-close]")
      : null;
  close?.click();
  for (const chip of root.querySelectorAll<HTMLElement>("[data-activity-filter]")) {
    const selected = chip.dataset.activityFilter === chosen;
    chip.setAttribute("aria-pressed", String(selected));
    if (close && selected) chip.focus({ preventScroll: true });
    if (selected && chip.parentElement) revealHorizontalChild(chip.parentElement, chip);
  }
  for (const row of root.querySelectorAll<HTMLElement>("[data-activity-kind]")) {
    row.hidden = row.dataset.activityKind !== chosen;
  }
  for (const group of root.querySelectorAll<HTMLElement>("[data-activity-group]")) {
    group.hidden = ![...group.querySelectorAll<HTMLElement>("[data-activity-kind]")].some((row) => !row.hidden);
  }
  const empty = root.querySelector<HTMLElement>(".activity-empty");
  if (empty) {
    const any = [...root.querySelectorAll<HTMLElement>("[data-activity-kind]")].some((row) => !row.hidden);
    empty.hidden = any;
    if (!any) empty.textContent = (chosen === "emails" && empty.dataset.waiting) || EMPTY_LINE.get(chosen) || "";
  }
  return chosen;
}

type ElementBuilder = ReturnType<typeof dom>["el"];

type ActivityOptions = {
  planTours?: boolean;
  now?: Date;
  fold?: EmailFold;
  filter?: string;
  note?: string;
  canNote?: boolean;
  readOnly?: boolean;
  link?: (text: string) => DomChild;
  open?: string | null;
  emailNodes?: (activityId: string) => DomChild;
  ports: ActivityPorts;
};

function activityMeta(document: Document, el: ElementBuilder, item: ActivityItem, today: string) {
  const who = item.displayWho || item.who;
  const actor = who && el("span", null, who);
  const time = item.when ? el("time", { datetime: item.when }, activityWhen(item.day, today)) : item.caption;
  const [first, second] = item.filter === "calls" ? [time, actor] : [actor, time];
  return el(
    "span",
    { class: "activity-meta" },
    filedSendOutcome(document, item.sendOutcome, item.email),
    first,
    first && second ? (item.filter === "emails" ? " " : " · ") : null,
    second,
  );
}

type RowOptions = {
  now: Date;
  today: string;
  ports: ActivityPorts;
  selected: string;
  open: string | null;
  targets: ReadonlyMap<string, string>;
};

function activityRow(document: Document, item: ActivityItem, { selected, open, targets, today }: RowOptions) {
  const { el } = dom(document);
  return el(
    "li",
    { class: "activity-row", "data-activity-kind": item.filter, hidden: item.filter === selected ? null : "" },
    el(
      "button",
      {
        type: "button",
        class: "activity-open v2-row--list",
        "data-activity-open": targets.has(callNoteOpener(item.key)) ? callNoteOpener(item.key) : item.key,
        "aria-current": item.key === open ? "true" : null,
      },
      el("span", { class: "activity-title" }, item.title),
      activityMeta(document, el, item, today),
      el("span", { class: "v2-row-next", "aria-hidden": "true" }),
    ),
  );
}

/** Imported and automated rows wait under one fold per filter, open only when they are all that filter has. */
function importedFolds(document: Document, items: ActivityItem[], options: RowOptions) {
  const { el } = dom(document);
  return FILTERS.flatMap(([filter]) => {
    const mine = items.filter((item) => item.imported && item.filter === filter);
    if (!mine.length) return [];
    const alone = !items.some((item) => !item.imported && item.filter === filter);
    const label = filter === "notes" ? "Imported and automated" : "Imported history";
    return el(
      "details",
      {
        class: "activity-imported",
        "data-activity-kind": filter,
        hidden: filter === options.selected ? null : "",
        open: alone || mine.some((item) => item.key === options.open) ? "" : null,
      },
      el(
        "summary",
        null,
        disclosureChevron(document),
        `${label} `,
        el("span", { class: "v2-count" }, String(mine.length)),
      ),
      el(
        "ol",
        null,
        mine.map((item) => activityRow(document, item, options)),
      ),
    );
  });
}

function activityRows(document: Document, items: ActivityItem[], options: RowOptions) {
  const { el } = dom(document);
  const visible = (item: ActivityItem) => item.filter === options.selected;
  const native = items.filter((item) => !item.imported);
  return [
    ...groups(native, options.now, options.ports).map((group) =>
      el(
        "section",
        { "data-activity-group": "", hidden: group.items.some(visible) ? null : "" },
        el("h3", null, group.label),
        el(
          "ol",
          null,
          group.items.map((item) => activityRow(document, item, options)),
        ),
      ),
    ),
    ...importedFolds(document, items, options),
  ];
}

function activityEmptyLine(
  el: ElementBuilder,
  {
    source,
    known,
    items,
    selected,
  }: {
    source: WireFields<NextDealTimeline> | null;
    known: boolean;
    items: ActivityItem[];
    selected: ActivityFilter;
  },
) {
  if (!known && !items.length) return null;
  const waiting = known
    ? rows<NextDealTimeline["email_follow_ups"][number]>(source?.email_follow_ups).filter(
        (row) => row.kind === "file_to_deal",
      ).length
    : 0;
  const waitingLine =
    !items.length && waiting
      ? `No emails or meetings filed yet. ${waiting} email${waiting === 1 ? " is" : "s are"} waiting to be filed on Overview.`
      : "";
  return el(
    "p",
    {
      class: "activity-empty",
      hidden: items.some((item) => item.filter === selected) ? "" : null,
      "data-waiting": waitingLine || null,
    },
    (selected === "emails" && waitingLine) || EMPTY_LINE.get(selected) || "",
  );
}

function activityBrokerRequests(document: Document, detail: unknown) {
  const source = record(detail);
  const deal = text(record(source?.deal)?.id);
  if (!deal || source?.next_deal_saves !== true) return null;
  const sources: BrokerRequestSource[] = [];
  for (const item of rows<DealCorrespondence>(source.correspondence)) {
    const id = text(item.activity_id);
    const name = text(item.subject);
    if (item.kind === "email" && id && name) sources.push({ id, name, kind: "reply" });
  }
  for (const item of rows(source.documents)) {
    const id = text(item.id);
    const name = text(item.name);
    if (id && name) sources.push({ id, name, kind: "document" });
  }
  return brokerRequestsPanel(document, deal, sources);
}

function fallbackEmailItem(key: string | null | undefined, known: boolean): ActivityItem | null {
  if (!known || !key?.startsWith("emails:")) return null;
  const emailId = key.slice("emails:".length).trim();
  if (!emailId) return null;
  return {
    id: emailId,
    key: `emails:${emailId}`,
    filter: "emails",
    when: "",
    who: "",
    title: "Email",
    text: "Email",
    email: emailId,
    activity: emailId,
    day: "",
    caption: "",
  };
}

export function renderDealActivity(document: Document, detail: unknown, options: ActivityOptions) {
  const { el } = dom(document);
  const now = options.now ?? new Date();
  const { ports } = options;
  const { items, targets } = callNotes(activityItems(detail, options));
  const source = record<NextDealTimeline>(detail);
  const known = Array.isArray(source?.correspondence);
  const key = options.open && (targets.get(options.open) ?? options.open);
  const opened = items.find((item) => item.key === key) ?? fallbackEmailItem(key, known);
  const selected = opened?.filter ?? knownFilter(options.filter);
  const open = opened?.key ?? null;
  const element = el(
    "div",
    { class: "deal-activity", "data-detail-read": "activity", "data-open": opened ? "" : null },
    el(
      "div",
      { class: "activity-side" },
      activityNoteForm(el, options),
      el(
        "div",
        { class: "chip-bar", role: "group", "aria-label": "Activity filter" },
        FILTERS.map(([id, label]) => {
          const count = items.filter((item) => item.filter === id).length;
          return el(
            "button",
            { type: "button", class: "chip", "data-activity-filter": id, "aria-pressed": selected === id },
            label,
            count ? el("span", { class: "v2-count", "aria-hidden": "true" }, String(count)) : null,
          );
        }),
      ),
      known
        ? null
        : el(
            "div",
            { class: "activity-unavailable" },
            el("p", null, "Emails and meetings unavailable."),
            el("button", { class: "btn", type: "button", "data-refresh-detail": "" }, "Retry emails and meetings"),
          ),
      el(
        "div",
        { class: "activity-list" },
        activityRows(document, items, { now, today: ports.businessDay(now), ports, selected, open, targets }),
        activityEmptyLine(el, { source, known, items, selected }),
        activityBrokerRequests(document, detail),
      ),
    ),
    opened ? openActivityItem(document, opened, options) : null,
  );
  return { element, filter: selected, open };
}

type NoteFormOptions = Pick<ActivityOptions, "note" | "canNote" | "readOnly">;

function activityNoteForm(el: ElementBuilder, { note, canNote = true, readOnly }: NoteFormOptions) {
  const disabled = canNote && !readOnly ? null : "";
  return el(
    "form",
    { id: "activityNoteForm", class: "activity-note" },
    el("label", { class: "sr-only", for: "activityNote" }, "Note"),
    el(
      "textarea",
      { id: "activityNote", name: "text", rows: 1, maxlength: 10000, placeholder: "Add a note", disabled },
      note,
    ),
    el("button", { class: "btn", type: "submit", disabled }, "Add note"),
    el("p", { id: "activityNoteStatus", role: "status" }, readOnly ? READ_ONLY_REASON : null),
  );
}

/** Overview's note box, which Log update and Add note open; Enter saves it. */
export function renderOverviewNoteForm(document: Document, { note, canNote = true, readOnly }: NoteFormOptions) {
  const { el } = dom(document);
  return el(
    "form",
    { id: "overviewNoteForm", class: "activity-note deal-overview-note" },
    el("label", { class: "sr-only", for: "overviewNote" }, "Deal note"),
    el(
      "textarea",
      {
        id: "overviewNote",
        name: "text",
        rows: 1,
        maxlength: 10000,
        placeholder: "Add a note",
        "data-detail-focus": "overview-note",
        disabled: canNote && !readOnly ? null : "",
      },
      note,
    ),
    el("p", { id: "overviewNoteStatus", role: "status" }, readOnly ? READ_ONLY_REASON : null),
  );
}

function openActivityItem(
  document: Document,
  item: ActivityItem,
  { link = (text) => text, emailNodes }: ActivityOptions,
) {
  const { el } = dom(document);
  const time = item.when ? el("time", { datetime: item.when }, item.caption) : item.caption;
  const doc = (question?: string) =>
    `/doc-chats?${new URLSearchParams({ email: item.email ?? "", ...(question && { workflow: "email_reply" }) })}${question ? `#${new URLSearchParams({ question })}` : ""}`;
  const actions = item.email
    ? [
        el("a", { class: "btn", href: doc("Draft a reply to this email.") }, "Reply"),
        el("a", { class: "btn btn-quiet", href: doc() }, "Ask Doc"),
      ]
    : null;
  const [heading = item.title, ...rest] = item.text.split("\n").filter((line) => line.trim());
  const body = item.email ? emailNodes?.(item.email) : rest.map((line) => el("p", null, link(line)));
  const visited = item.properties
    ? el(
        "ul",
        { class: "activity-visited", "aria-label": "Visited properties" },
        item.properties.map((line) => el("li", null, line)),
      )
    : null;
  const attribution = item.activity
    ? el(
        "button",
        { type: "button", class: "btn btn-quiet", "data-attribution-id": item.activity, "aria-expanded": "false" },
        "Show deal attribution",
      )
    : null;
  const meta =
    item.sendOutcome || item.who || time
      ? el(
          "p",
          { class: "activity-meta" },
          filedSendOutcome(document, item.sendOutcome, item.email),
          item.who,
          item.who && " · ",
          time,
        )
      : null;
  return el(
    "section",
    { class: "activity-pane", "aria-labelledby": "activityPaneTitle" },
    el(
      "header",
      { class: "activity-pane-head" },
      el("h3", { id: "activityPaneTitle", tabindex: -1 }, item.email ? item.text : oneLine(heading)),
      el(
        "div",
        { class: "activity-pane-actions" },
        actions,
        el(
          "button",
          { type: "button", class: "btn btn-quiet", "data-activity-close": "" },
          el("span", { class: "activity-close-wide" }, "Close"),
          el("span", { class: "activity-close-narrow" }, "Back"),
        ),
      ),
    ),
    meta,
    el("div", { class: "activity-pane-body" }, body, visited),
    attribution,
  );
}

// Keep Activity schemas from probing dynamic code support under the page CSP.
z.config({ jitless: true });

const findKind = z.enum(["email", "note", "call"]);
const findField = z.enum(["message", "earlier_text", "summary"]);
const findItem = z.object({ activity_id: z.guid(), kind: findKind, happened_at: z.iso.datetime() });
const findMatch = z.object({
  field: findField,
  occurrence: z.int().positive(),
  offset: z.int().nonnegative(),
  length: z.int().positive(),
  revision: z.string(),
});
const findPage = z.object({
  matches: z.array(findItem.extend({ excerpt: z.string(), match: findMatch })).max(20),
  next_cursor: z.string().nullable(),
});
const findSource = findItem.extend({
  fields: z.array(z.object({ field: findField, text: z.string(), revision: z.string() })),
});
const findThread = z.object({
  thread: z.array(
    findItem.pick({ activity_id: true, happened_at: true }).extend({
      sender_name: z.string().nullable(),
      body: z.string(),
      folded: z.string().nullable(),
    }),
  ),
});
const findLabel = { email: "Email", note: "Note", call: "Call" } as const;

type ActivityHit = z.infer<typeof findPage>["matches"][number];
type ExactActivity = z.infer<typeof findSource>;
type FindRead = (path: string, signal: AbortSignal) => Promise<unknown>;
type FindPorts = Pick<ActivityPorts, "escapeText" | "sourceTime">;

function exactActivityNodes(
  source: ExactActivity,
  hit: ActivityHit,
  messages: z.infer<typeof findThread>["thread"],
  { sourceTime }: FindPorts,
) {
  const field = source.fields.find(({ field }) => field === hit.match.field);
  let focused = false;
  const matchText = (text: string, isTarget: boolean) => {
    if (!isTarget || field?.revision !== hit.match.revision || field.text !== text) return String(text ?? "");
    // The engine counts Unicode code points. String.slice counts UTF-16 code units.
    const chars = Array.from(text);
    const { offset, length } = hit.match;
    if (offset + length > chars.length) return String(text ?? "");
    focused = true;
    return [
      [
        String(chars.slice(0, offset).join("") ?? ""),
        el("mark", { tabindex: "-1" }, String(chars.slice(offset, offset + length).join("") ?? "")),
      ],
      String(chars.slice(offset + length).join("") ?? ""),
    ];
  };
  const changed = () =>
    focused ? "" : el("p", { role: "status", tabindex: "-1" }, "This match changed since you searched.");
  const heading = el("h3", null, findLabel[source.kind], " · ", String(sourceTime(source.happened_at) ?? ""));
  if (source.kind !== "email") {
    const summary = matchText(source.fields.find(({ field }) => field === "summary")?.text ?? "", true);
    return [heading, changed(), el("p", null, summary)];
  }
  const thread = messages.map((message) => {
    const target = message.activity_id === source.activity_id;
    const body = matchText(message.body, target && hit.match.field === "message");
    const earlier = message.folded
      ? el(
          "details",
          { open: target && hit.match.field === "earlier_text" ? "" : null },
          el("summary", null, "Show earlier text"),
          el("p", null, matchText(message.folded, target && hit.match.field === "earlier_text")),
        )
      : "";
    return el(
      "article",
      { class: "activity-message" },
      el(
        "h4",
        null,
        "\n          From ",
        (message.sender_name || "an unknown sender") ?? "",
        " · ",
        el("time", { datetime: String(message.happened_at ?? "") }, String(sourceTime(message.happened_at) ?? "")),
        "\n          ",
      ),
      target ? changed() : "",
      el("p", null, body),
      earlier,
    );
  });
  return [heading, ...thread];
}

export function openActivityFind({
  deal,
  read,
  ports,
  onClose,
}: {
  deal: string;
  read: FindRead;
  ports: FindPorts;
  onClose: (restore: boolean) => void;
}) {
  const dialog = document.createElement("dialog");
  dialog.className = "dialog activity-find";
  dialog.setAttribute("aria-labelledby", "activityFindTitle");
  dialog.replaceChildren(
    ...childNodes([
      el(
        "header",
        null,
        "\n    ",
        el(
          "div",
          null,
          el("h2", { id: "activityFindTitle" }, "Find in Activity"),
          el("button", { class: "btn btn-quiet", type: "button", "data-find-back": "", hidden: "" }, "Back to results"),
        ),
        "\n    ",
        el("button", { class: "btn btn-quiet", type: "button", "data-find-close": "" }, "Close Find"),
        "\n    ",
      ),
      "\n    ",
      el(
        "div",
        { class: "dialog-body" },
        "\n      ",
        el(
          "div",
          { "data-find-search": "" },
          "\n        ",
          el(
            "form",
            { class: "activity-find-form" },
            "\n          ",
            el("label", { for: "activityFindQuery" }, "Search emails, notes and calls"),
            "\n          ",
            el("input", {
              id: "activityFindQuery",
              type: "search",
              name: "query",
              maxlength: "120",
              required: "",
              autofocus: "",
            }),
            "\n          ",
            el("button", { class: "btn", type: "submit" }, "Find"),
            "\n        ",
          ),
          "\n        ",
          el("p", { role: "status", "data-find-status": "" }),
          "\n        ",
          el("ol", { class: "activity-find-results" }),
          "\n        ",
          el("button", { class: "btn btn-quiet", type: "button", "data-find-more": "", hidden: "" }, "More matches"),
          "\n      ",
        ),
        "\n      ",
        el("div", { class: "activity-find-source", hidden: "" }),
        "\n    ",
      ),
    ]),
  );
  const search = dialog.querySelector<HTMLElement>("[data-find-search]");
  const form = dialog.querySelector("form");
  const query = dialog.querySelector("input");
  const status = dialog.querySelector("[data-find-status]");
  const results = dialog.querySelector("ol");
  const more = dialog.querySelector<HTMLButtonElement>("[data-find-more]");
  const back = dialog.querySelector<HTMLButtonElement>("[data-find-back]");
  const current = dialog.querySelector<HTMLElement>(".activity-find-source");
  if (!search || !form || !query || !status || !results || !more || !back || !current) return;
  const base = `/api/engine/deals/${encodeURIComponent(deal)}`;
  let pending: AbortController | undefined;
  let submitted = "";
  let cursor: string | null = null;
  let openedFrom: HTMLButtonElement | undefined;
  let resultsTop = 0;

  async function run<T>(operation: (signal: AbortSignal) => Promise<T>, apply: (value: T) => void, fail: () => void) {
    pending?.abort();
    const request = new AbortController();
    pending = request;
    try {
      const value = await operation(request.signal);
      if (!request.signal.aborted) apply(value);
    } catch {
      if (!request.signal.aborted) fail();
    } finally {
      if (pending === request) pending = undefined;
    }
  }

  const openHit = (hit: ActivityHit, button: HTMLButtonElement) => {
    openedFrom = button;
    resultsTop = dialog.scrollTop;
    search.hidden = true;
    current.hidden = false;
    back.hidden = false;
    if (pending) {
      status.textContent = "";
      more.hidden = cursor === null;
    }
    back.focus();
    current.replaceChildren(...childNodes(el("p", { role: "status" }, "Opening the Activity item…")));
    const id = encodeURIComponent(hit.activity_id);
    void run(
      async (signal) => {
        const source = findSource.parse(await read(`${base}/activity/${id}`, signal));
        if (source.activity_id !== hit.activity_id || source.kind !== hit.kind)
          throw new Error("Unexpected Activity item");
        const messages =
          source.kind === "email" ? findThread.parse(await read(`${base}/emails/${id}`, signal)).thread : [];
        if (source.kind === "email" && !messages.some(({ activity_id }) => activity_id === source.activity_id))
          throw new Error("Email unavailable");
        return exactActivityNodes(source, hit, messages, ports);
      },
      (children) => {
        current.replaceChildren(...childNodes(children));
        const target = current.querySelector<HTMLElement>('mark, [role="status"]');
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: "center" });
      },
      () => {
        current.replaceChildren(...childNodes(el("p", { role: "status" }, "Couldn’t open this Activity item.")));
      },
    );
  };

  const loadMatches = (text: string, after: string | null) => {
    status.textContent = "Searching…";
    more.hidden = true;
    const params = new URLSearchParams({ query: text });
    if (after !== null) params.set("cursor", after);
    void run(
      async (signal) => findPage.parse(await read(`${base}/activity/find?${params}`, signal)),
      (page) => {
        cursor = page.next_cursor;
        more.hidden = cursor === null;
        const firstNew = results.childElementCount;
        for (const hit of page.matches) {
          const row = document.createElement("li");
          row.replaceChildren(
            ...childNodes(
              el(
                "button",
                { class: "activity-open", type: "button" },
                el(
                  "span",
                  { class: "activity-meta" },
                  findLabel[hit.kind],
                  " · ",
                  String(ports.sourceTime(hit.happened_at) ?? ""),
                  hit.match.occurrence > 1 ? ` · Match ${hit.match.occurrence}` : "",
                ),
                el("span", null, String(hit.excerpt ?? "")),
              ),
            ),
          );
          const button = row.querySelector("button");
          button?.addEventListener("click", () => openHit(hit, button));
          results.append(row);
        }
        status.textContent = results.childElementCount ? "" : "No matches in this deal’s Activity.";
        if (after !== null) (results.children[firstNew]?.querySelector("button") ?? query).focus();
      },
      () => {
        status.textContent = "Couldn’t search this deal’s Activity.";
        more.hidden = cursor === null;
      },
    );
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = query.value.trim();
    if (!text) {
      status.textContent = "Enter a word or phrase to search.";
      return;
    }
    submitted = text;
    cursor = null;
    results.replaceChildren();
    loadMatches(submitted, null);
  });
  more.addEventListener("click", () => {
    if (cursor !== null) loadMatches(submitted, cursor);
  });
  back.addEventListener("click", () => {
    pending?.abort();
    current.replaceChildren();
    current.hidden = true;
    back.hidden = true;
    search.hidden = false;
    openedFrom?.focus({ preventScroll: true });
    dialog.scrollTop = resultsTop;
  });
  const active = document.activeElement;
  function close(restore = true) {
    pending?.abort();
    dialog.close();
    dialog.remove();
    if (restore && active instanceof HTMLElement) active.focus({ preventScroll: true });
    onClose(restore);
  }
  dialog.querySelector("[data-find-close]")?.addEventListener("click", () => close());
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  document.body.append(dialog);
  dialog.showModal();
  return () => close(false);
}

/** Wires HM11 text selection and Ask Doc quote handoff inside an authorized Deal Activity email pane. */
export function mountActivityEmailQuote(
  pane: HTMLElement,
  {
    dealId,
    emailId,
    subject,
    messages,
  }: {
    dealId: string;
    emailId: string;
    subject: string | null;
    messages: readonly QuotedEmailMessage[];
  },
): { dispose(): void } {
  const threadHost = pane.querySelector<HTMLElement>("[data-activity-thread]");
  const bodyHost = pane.querySelector<HTMLElement>(".activity-pane-body");
  if (!threadHost || !bodyHost || !messages.length) return { dispose() {} };

  const reviewHref = `/deals?${new URLSearchParams({ deal: dealId, tab: "activity", email: emailId })}`;
  let toolbar: HTMLElement | null = null;

  function dismiss() {
    toolbar?.remove();
    toolbar = null;
  }

  function show(quote: EmailQuoteSelection) {
    dismiss();
    const section = document.createElement("section");
    section.className = "activity-quote-toolbar";
    section.setAttribute("aria-label", "Selected email quote");
    section.addEventListener("mousedown", (event) => event.preventDefault());

    const label = document.createElement("p");
    label.className = "activity-quote-toolbar-label";
    label.textContent = `Selected from ${quote.sender || "this email"}`;

    const excerpt = document.createElement("blockquote");
    excerpt.textContent = sourceExcerptText(quote.quote);

    const actions = document.createElement("div");
    actions.className = "activity-quote-actions";

    const askLink = document.createElement("a");
    askLink.className = "btn";
    askLink.href = buildDocQuoteHref(quote);
    askLink.textContent = "Ask Doc about this";

    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "btn";
    clear.textContent = "Clear";
    clear.addEventListener("click", () => {
      dismiss();
      window.getSelection()?.removeAllRanges();
    });

    actions.append(askLink, clear);
    section.append(label, excerpt, actions);
    bodyHost?.append(section);
    toolbar = section;
  }

  function extract() {
    return extractEmailQuote(window.getSelection(), threadHost, messages, {
      subject,
      dealId,
      reviewHref,
      mapSource: mapConversationParagraphs,
    });
  }

  const onSelectionChange = () => {
    const extracted = extract();
    if (extracted) {
      show(extracted);
      return;
    }
    if (toolbar?.contains(document.activeElement)) return;
    const anchor = window.getSelection()?.anchorNode;
    if (anchor && toolbar?.contains(anchor)) return;
    dismiss();
  };

  const onCapture = () => {
    const extracted = extract();
    if (extracted) show(extracted);
  };

  const onPointerDown = (event: PointerEvent) => {
    const target = event.target instanceof Node ? event.target : null;
    if (!target || toolbar?.contains(target) || threadHost.contains(target)) return;
    dismiss();
  };

  document.addEventListener("selectionchange", onSelectionChange);
  document.addEventListener("pointerdown", onPointerDown);
  threadHost.addEventListener("mouseup", onCapture);
  threadHost.addEventListener("keyup", onCapture);
  threadHost.addEventListener("touchend", onCapture);

  return {
    dispose() {
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("pointerdown", onPointerDown);
      threadHost.removeEventListener("mouseup", onCapture);
      threadHost.removeEventListener("keyup", onCapture);
      threadHost.removeEventListener("touchend", onCapture);
      dismiss();
    },
  };
}
