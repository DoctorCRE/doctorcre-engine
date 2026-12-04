export type FocusModalKind = "queue" | "moves" | "attention" | "schedule" | "dates" | "waiting";
export type MovesFilter = "all" | "late" | "today" | "no_date";
export type AttentionFilter = "all" | "missing" | "attention";
type QueueTagTone = "reply" | "partner" | "file" | "doc" | "danger";
export type QueueTag = Readonly<{ label: string; tone: QueueTagTone }>;

export interface BentoInboxItem {
  readonly item_id: string;
  readonly title: string;
  readonly source_state: string;
  readonly source_version?: unknown;
  readonly kind_label: string;
  readonly due_on: string | null;
  readonly days_late?: number | null | undefined;
  readonly partnerAsk?: unknown;
  readonly reply_draft_id?: unknown;
  readonly fallback_reply_draft?: unknown;
  readonly send_outcome?: unknown;
  readonly filingEmail?: { sender: { address: string; name: string } };
}

export type FilingQueueRow<Item> =
  | { kind: "item"; item: Item }
  | { kind: "sender"; sender: NonNullable<BentoInboxItem["filingEmail"]>["sender"]; emails: Item[] };

export function groupFilingRows<Item extends BentoInboxItem>(items: readonly Item[]): FilingQueueRow<Item>[] {
  const bySender = new Map<string, Item[]>();
  for (const item of items) {
    const address = item.filingEmail?.sender.address.toLowerCase();
    if (!address) continue;
    const emails = bySender.get(address);
    if (emails) emails.push(item);
    else bySender.set(address, [item]);
  }
  return items.flatMap<FilingQueueRow<Item>>((item) => {
    const sender = item.filingEmail?.sender;
    const emails = sender && bySender.get(sender.address.toLowerCase());
    if (!sender || !emails || emails.length < 2) return [{ kind: "item", item }];
    if (emails[0] !== item) return [];
    return [{ kind: "sender", sender, emails }];
  });
}

export const QUEUE_PREVIEW_LIMIT = 4;
export const MOVES_PREVIEW_LIMIT = 5;
export const ATTENTION_PREVIEW_LIMIT = 5;
export const DATES_PREVIEW_LIMIT = 4;

const fullCentralDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "long",
  month: "short",
  day: "numeric",
});

const shortCentralDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "short",
  month: "short",
  day: "numeric",
});
export function formatFullCentralDate(today: string, format = fullCentralDate): string {
  const parsed = Date.parse(today);
  return Number.isFinite(parsed) ? format.format(new Date(parsed)) : today;
}
export const formatShortCentralDate = (today: string) => formatFullCentralDate(today, shortCentralDate);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fallbackReplyDraft(item: BentoInboxItem): Record<string, unknown> | null {
  const fallback = item.fallback_reply_draft;
  if (
    isRecord(fallback) &&
    typeof fallback.id === "string" &&
    typeof fallback.version === "string" &&
    ["approved", "failed", "sent"].includes(String(fallback.status))
  ) {
    return fallback;
  }
  return null;
}

function hasFailedOutcome(item: BentoInboxItem): boolean {
  if (isRecord(item.send_outcome) && item.send_outcome.outcome === "failed") return true;
  const fallback = fallbackReplyDraft(item);
  if (!fallback) return false;
  if (fallback.status === "failed") return true;
  return isRecord(fallback.send_outcome) && fallback.send_outcome.outcome === "failed";
}

export function isReplyQueueItem(item: BentoInboxItem): boolean {
  if (item.partnerAsk) return false;
  if (item.kind_label === "Reply draft") return true;
  if (typeof item.reply_draft_id === "string" && item.reply_draft_id.trim() !== "" && item.source_version !== "") {
    return true;
  }
  return fallbackReplyDraft(item) !== null;
}

export function queueTagForItem(item: BentoInboxItem, partner: string): QueueTag {
  if (item.partnerAsk) {
    return { label: `From ${partner}`, tone: "partner" };
  }
  if (isReplyQueueItem(item)) {
    if (item.source_state === "failed" || hasFailedOutcome(item)) {
      return { label: "Reply", tone: "danger" };
    }
    return { label: "Draft ready", tone: "reply" };
  }
  if (/file\b|confirm deal|choose the deal|choose vendor/i.test(item.title)) {
    return { label: "File email", tone: "file" };
  }
  return { label: "Doc", tone: "doc" };
}

export type ReminderBucket = "late" | "today" | "no_date" | "folded";

export function reminderBucket(item: BentoInboxItem): ReminderBucket {
  const late = item.days_late ?? 0;
  if (late >= 15) return "folded";
  if (late > 0) return "late";
  return item.due_on ? "today" : "no_date";
}

export function movesSummary(items: readonly BentoInboxItem[]) {
  let late = 0;
  let today = 0;
  let undated = 0;
  let folded = 0;
  for (const item of items) {
    const bucket = reminderBucket(item);
    if (bucket === "folded") folded++;
    else if (bucket === "late") late++;
    else if (bucket === "today") today++;
    else undated++;
  }
  return { total: items.length, late, today, undated, folded };
}

export function filterMoves<T extends BentoInboxItem>(
  items: readonly T[],
  filter: MovesFilter,
  showFolded: boolean,
): T[] {
  return items.filter((item) => {
    const bucket = reminderBucket(item);
    if (bucket === "folded") return showFolded && (filter === "all" || filter === "late");
    if (filter === "all") return true;
    return bucket === filter;
  });
}
