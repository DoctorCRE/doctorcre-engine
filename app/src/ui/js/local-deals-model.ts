import { parseTimestamp } from "./business-date.ts";
import { newestFirst } from "./change-receipts.ts";
import { attentionReason, type DealReviewRow, overdueSince } from "./deal-review-model.ts";
import { noteText } from "./pipeline-model.ts";

export type PhaseChangeReceipt = {
  source?: string | null | undefined;
  phase?: string | null | undefined;
  automatic?: boolean | null | undefined;
  event_id?: string | null | undefined;
  prior_phase?: string | null | undefined;
  evidence_date?: string | null | undefined;
  reason?: string | null | undefined;
};

export type DealActionRow = {
  id: string;
  status?: string | undefined;
  title?: string | null | undefined;
  description?: string | null | undefined;
  display_title?: string | null | undefined;
  display_instruction?: string | null | undefined;
  owner?: string | null | undefined;
  hold_until?: string | null | undefined;
  updated_at?: string | null | undefined;
  change_id?: number | null | undefined;
  due_on?: string | null | undefined;
  repeat_cadence?: string | null | undefined;
  set_from?: string | null | undefined;
  [key: string]: unknown;
};

export type DealThreadRow = {
  id?: string | undefined;
  kind?: string | null | undefined;
  actor?: string | null | undefined;
  at?: string | null | undefined;
  created_at?: string | null | undefined;
  recorded_at?: string | null | undefined;
  text?: unknown;
  [key: string]: unknown;
};

export type DealActivityRow = {
  id?: string | undefined;
  kind?: string | null | undefined;
  actor?: string | null | undefined;
  occurred_at?: string | null | undefined;
  recorded_at?: string | null | undefined;
  summary?: unknown;
  detail?: unknown;
  [key: string]: unknown;
};

export type DealDocumentRow = {
  id: string;
  name: string;
  version?: number | string | null | undefined;
  thumbnail_url?: unknown;
  prepared_at?: string | null | undefined;
  note?: unknown;
};

export type DealItemRow = {
  id: string;
  title?: string | null | undefined;
  instruction?: string | null | undefined;
  [key: string]: unknown;
};

export type DealDetailInput = {
  email_follow_ups?: unknown;
  deal?:
    | (DealReviewRow & { version?: number | null | undefined; items?: readonly DealItemRow[] | undefined })
    | null
    | undefined;
  activities?: readonly DealActivityRow[] | null | undefined;
  thread?: readonly DealThreadRow[] | null | undefined;
  documents?: readonly DealDocumentRow[] | null | undefined;
  next_actions?: readonly DealActionRow[] | null | undefined;
  items?: readonly DealItemRow[] | null | undefined;
  [key: string]: unknown;
};

export type LocalDealEntry = {
  id: string | undefined;
  source?: "document" | "hold" | undefined;
  holdUntil?: string | null | undefined;
  kind?: string | undefined;
  actor?: string | null | undefined;
  when: string | null | undefined;
  summary: string | null | undefined;
  original: string | null | undefined;
};

export type DealStepVersion = {
  next_step_id: string;
  change_id: number;
};

export const isEngineDealDetail = (detail: { email_follow_ups?: unknown } | null | undefined): boolean =>
  Array.isArray(detail?.email_follow_ups);

export const PARKING_REASONS: Map<string, string> = new Map([
  ["client_paused", "Client paused"],
  ["prospect_never_active", "Prospect never active"],
  ["other", "Other"],
]);

export const PHASE_TRIGGERS: Readonly<Record<string, string>> = Object.freeze({
  pending: "Prospective client",
  research: "ETL signed",
  site_selection: "Tour prepared or scheduled",
  negotiation: "LOI submitted",
  legal: "Draft lease prepared",
  due_diligence: "Lease signed",
  closing: "Due-diligence deadline passed",
  closed: "Closed",
});

export function nationalMarketLabel(market: string | null | undefined): string {
  const recorded = market?.trim();
  return !recorded || /^market unspecified(?: in source)?$/i.test(recorded) ? "No market recorded" : (market ?? "");
}

type HistoryDealRow = DealReviewRow & {
  client_name?: string | null | undefined;
  client_ref?: string | null | undefined;
  type?: string | null | undefined;
};

export function lostDeals<TDeal extends HistoryDealRow>(
  rows: readonly TDeal[] | null | undefined,
  owner = "all",
  query = "",
): TDeal[] {
  return historyDeals(rows, owner, query, true);
}

export function closedDeals<TDeal extends HistoryDealRow>(
  rows: readonly TDeal[] | null | undefined,
  owner = "all",
  query = "",
): TDeal[] {
  return historyDeals(rows, owner, query, false);
}

function historyDeals<TDeal extends HistoryDealRow>(
  rows: readonly TDeal[] | null | undefined,
  owner = "all",
  query = "",
  lost = false,
): TDeal[] {
  const search = query.trim().toLowerCase();
  return (rows ?? [])
    .filter(
      (deal) =>
        (lost
          ? deal.outcome === "lost"
          : Boolean(deal.outcome === "won" || (!deal.outcome && (deal.closed_on || deal.invoiced_on)))) &&
        deal.workspace_kind !== "national_account" &&
        !deal.account_client_id &&
        (owner === "all" || deal.owner === owner) &&
        (!search ||
          [deal.name, deal.client_name, deal.client_ref, deal.type, deal.closed_on].some((value) =>
            String(value || "")
              .toLowerCase()
              .includes(search),
          )),
    )
    .sort(
      (a, b) =>
        String(b.closed_on || "").localeCompare(String(a.closed_on || "")) ||
        String(a.name).localeCompare(String(b.name)),
    );
}

export function dealsNeedingAttention<TDeal extends DealReviewRow>(deals: readonly TDeal[]): TDeal[] {
  return deals.filter((deal) => (deal.operating_state || "active") === "active" && attentionReason(deal));
}

export function urgencyOrder<TDeal extends DealReviewRow>(rows: readonly TDeal[], today: string): TDeal[] {
  return [...rows].sort(
    (a, b) =>
      (overdueSince(a, today) || "9999-12-31").localeCompare(overdueSince(b, today) || "9999-12-31") ||
      (parseTimestamp(a.next_date || "") || Infinity) - (parseTimestamp(b.next_date || "") || Infinity) ||
      String(a.name).localeCompare(String(b.name)),
  );
}

export function concise(value: unknown, limit = 100): string {
  const text = noteText(value).replace(/\s+/g, " ").trim();
  return text.length <= limit ? text : `${text.slice(0, limit - 1).trimEnd()}…`;
}

export const isPhaseMoveReceipt = (receipt: PhaseChangeReceipt | null | undefined): boolean =>
  receipt?.source === "copied" || receipt?.source === "call_capture";

export function invoiceClose(
  deal: { seen?: unknown; phase_change?: PhaseChangeReceipt | null | undefined } | null | undefined,
): PhaseChangeReceipt | null {
  const receipt = deal?.phase_change;
  if (
    typeof deal?.seen === "number" &&
    Number.isSafeInteger(deal.seen) &&
    receipt?.phase === "closed" &&
    receipt.automatic === true &&
    !isPhaseMoveReceipt(receipt) &&
    receipt.event_id &&
    receipt.prior_phase &&
    typeof receipt.evidence_date === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(receipt.evidence_date)
  ) {
    return receipt;
  }
  return null;
}

export function automaticMove(deal: {
  seen?: unknown;
  phase?: string | null | undefined;
  phase_change?: PhaseChangeReceipt | null | undefined;
}): { day: string; label: string } | null {
  const event = deal.phase_change;
  if (!event?.automatic || !event.event_id || !event.prior_phase || !event.evidence_date) return null;
  const day = String(event.evidence_date).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(parseTimestamp(event.evidence_date))) return null;
  if (invoiceClose(deal)) return { day, label: "Closed automatically: Invoice received" };
  const reason = concise(event.reason || "phase changed", 50);
  const prefix =
    /invoice/i.test(reason) && (event.phase === "closed" || deal.phase === "Closed")
      ? "Closed automatically"
      : "Moved automatically";
  return { day, label: `${prefix}: ${reason}` };
}

export function noteEntries(detail: {
  activities?: readonly DealActivityRow[] | null | undefined;
  thread?: readonly DealThreadRow[] | null | undefined;
}): LocalDealEntry[] {
  const activities: LocalDealEntry[] = (detail.activities ?? []).map((activity) => ({
    id: activity.id,
    kind: activity.kind || "Entry",
    actor: activity.actor,
    when: activity.occurred_at || activity.recorded_at,
    summary: concise(activity.summary || activity.detail, 150),
    original: typeof activity.detail === "string" ? activity.detail : noteText(activity.detail),
  }));
  const notes: LocalDealEntry[] = (detail.thread ?? []).map((note) => ({
    id: note.id,
    kind: note.kind === "archived_step" ? "Prior next step" : note.kind === "note" ? "Note" : note.kind || "Entry",
    actor: note.actor,
    when: note.at || note.created_at || note.recorded_at,
    summary: concise(note.text, 150),
    original: noteText(note.text),
  }));
  return [...activities, ...notes].filter((entry) => Boolean(entry.summary));
}

const threadInstant = (note: DealThreadRow): string | null | undefined =>
  note.at || note.created_at || note.recorded_at;

/**
 * The only place a deal's dated lists are ordered. Every list a renderer reads
 * comes out newest first, and `entries` is the merged update stream (notes,
 * activities, documents, held next steps) so no renderer sorts or merges again.
 */
export function prepareDealDetail<TDetail extends DealDetailInput>(detail: TDetail) {
  const allActivities = detail.activities ?? [];
  const activities = isEngineDealDetail(detail)
    ? allActivities.filter((activity) => activity.kind !== "email" && activity.kind !== "meeting")
    : allActivities;
  const documents: LocalDealEntry[] = (detail.documents ?? []).map((doc) => ({
    id: `document-${doc.id}`,
    source: "document",
    kind: "Document",
    when: doc.prepared_at,
    summary: concise(doc.note || "Document prepared", 150),
    original: noteText(doc.note),
  }));
  const holds: LocalDealEntry[] = (detail.next_actions ?? [])
    .filter((task) => task.status === "open" && Boolean(task.hold_until))
    .map((task) => ({
      id: `action:${task.id}`,
      source: "hold",
      holdUntil: task.hold_until,
      actor: task.owner,
      when: task.updated_at,
      summary: task.description,
      original: task.description,
    }));
  const entries = newestFirst(
    [...noteEntries({ activities, thread: detail.thread }), ...documents, ...holds],
    (entry) => entry.when,
  );
  const steps = new Map((detail.next_actions ?? []).map((step) => [step.id, step]));
  const items = (detail.items || detail.deal?.items)?.map((item) => {
    const step = steps.get(item.id);
    if (!step) return item;
    const { display_instruction: instruction = step.description } = step;
    return { ...item, title: step.display_title ?? item.title, instruction };
  });
  return {
    ...detail,
    entries,
    items,
    thread: newestFirst(detail.thread ?? [], threadInstant),
    // Overview updates use the filtered copy. Activity still needs email bodies, which correspondence does not carry.
    activities: newestFirst(allActivities, (activity) => activity.occurred_at || activity.recorded_at),
  };
}

export function ordinaryOpenSteps(
  actions: readonly DealActionRow[] | null | undefined = [],
): (DealActionRow & { description: string })[] {
  return (actions ?? []).filter(
    (step): step is DealActionRow & { description: string } =>
      (step.status === undefined || step.status === "open") &&
      !step.title &&
      typeof step.description === "string" &&
      Boolean(step.description.trim()),
  );
}

export function partnerDealStep(
  detail: { next_actions?: readonly DealActionRow[] | null | undefined },
  actor: string | null | undefined,
): DealActionRow | null {
  return ordinaryOpenSteps(detail.next_actions).find((step) => step.owner === actor) ?? null;
}

export function dealStepVersion(step: DealActionRow | null | undefined): DealStepVersion | null | undefined {
  if (step === null) return null;
  if (step?.id && typeof step.change_id === "number" && Number.isSafeInteger(step.change_id)) {
    return { next_step_id: step.id, change_id: step.change_id };
  }
  return undefined;
}

export const nextStepKey = (deal: string | null | undefined): string => `next-step:${deal}`;
export const dealUpdateKey = (actor: string | null, deal: string | null | undefined): string =>
  `deal-update:${actor}:${deal}`;

export function dealNoteArgs<TArgs extends Record<string, unknown>>(
  args: TArgs,
  seen: number | null | undefined,
  pending: { request: { happened_at?: string | undefined } } | null | undefined,
  nowIso: string,
): TArgs & { seen_change_id: number | null | undefined; happened_at: string } {
  return { ...args, seen_change_id: seen, happened_at: pending?.request.happened_at ?? nowIso };
}

type PrepareNextStepInput<TArgs extends { deal: string; seen_change_id?: unknown }> = {
  detail: DealDetailInput | null | undefined;
  actor: string | null | undefined;
  args: TArgs;
  reviewed:
    | {
        currentStep?: DealActionRow | null | undefined;
        next_step?: unknown;
        next_date?: string | null | undefined;
      }
    | null
    | undefined;
};

function nextStepChanged(
  fromEngine: boolean,
  seen: DealStepVersion | null | undefined,
  previous: DealStepVersion | null | undefined,
  reviewed: PrepareNextStepInput<{ deal: string }>["reviewed"],
  current: DealReviewRow,
): boolean {
  if (fromEngine) {
    return previous?.next_step_id !== seen?.next_step_id || previous?.change_id !== seen?.change_id;
  }
  return (
    !reviewed ||
    noteText(reviewed.next_step) !== noteText(current.next_step) ||
    (reviewed.next_date || null) !== (current.next_date || null)
  );
}

export function prepareNextStep<TArgs extends { deal: string; seen_change_id?: unknown }>({
  detail,
  actor,
  args,
  reviewed,
}: PrepareNextStepInput<TArgs>):
  | { status: "failed"; message: string }
  | { status: "conflict"; message: string }
  | {
      status: "ready";
      args: (TArgs & { seen_current_step: DealStepVersion | null }) | (TArgs & { base_version: number });
    } {
  const fromEngine = typeof args.seen_change_id === "number" && Number.isSafeInteger(args.seen_change_id);
  const current = detail?.deal;
  const seen = fromEngine && detail ? dealStepVersion(partnerDealStep(detail, actor)) : undefined;
  const previous = fromEngine ? dealStepVersion(reviewed?.currentStep) : undefined;
  const version = current?.version;
  const invalid = fromEngine
    ? !actor || seen === undefined || previous === undefined
    : typeof version !== "number" || !Number.isSafeInteger(version) || version < 1;
  if (!current || current.id !== args.deal || invalid) {
    return { status: "failed", message: "The current next step could not be read. Try again before saving it." };
  }
  if (nextStepChanged(fromEngine, seen, previous, reviewed, current)) {
    const message = fromEngine
      ? "The next step changed. Review it before saving again."
      : `Current next step: ${noteText(current.next_step) || "None"} (${current.next_date || "no date"}). Review before retrying.`;
    return { status: "conflict", message };
  }
  if (fromEngine && seen !== undefined) {
    return { status: "ready", args: { ...args, seen_current_step: seen } };
  }
  return { status: "ready", args: { ...args, base_version: version ?? 0 } };
}
