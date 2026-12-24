import { z } from "zod";
import { undoRequest } from "../../../../shared/capture.ts";
import { docWorkWeeklyMediaType, type WeeklyWorkRef } from "../../../../shared/doc-work-wire.ts";
import {
  WEEKLY_CLIENT_ROLES,
  WEEKLY_SOURCE_KINDS,
  WEEKLY_VENDOR_ROLES,
  type WeeklyAudience,
  type WeeklyRole,
} from "../../../../shared/weekly-update-wire.ts";

const path = "/api/engine/doc/work";
const uuid = z.uuid();
const day = z.iso.date();

// Its own session fetch, so these parsers load without the Home screen.
async function request(route: string, init: RequestInit): Promise<Response> {
  const { sessionFetch } = await import(new URL("./ui-private-session.generated.js", import.meta.url).href);
  return sessionFetch(route, {
    ...init,
    signal: AbortSignal.any([AbortSignal.timeout(10_000), ...(init.signal ? [init.signal] : [])]),
  });
}

const weeklyUpdateSource = z.object({
  kind: z.enum(WEEKLY_SOURCE_KINDS),
  id: uuid,
  revision: z.string().regex(/^\S{1,128}$/u),
  label: z.string().optional(),
  summary: z.string().optional(),
  happened_on: z.string().nullish(),
  filed_on: z.string().nullish(),
  excerpt: z.string().nullish(),
  href: z
    .string()
    .regex(/^\/(?![\\/])/u)
    .nullish(),
  status: z.enum(["current", "changed", "contradicted", "withdrawn", "unavailable"]).optional(),
});
export type WeeklyUpdateSource = z.infer<typeof weeklyUpdateSource>;
const weeklyCopy = {
  call_id: uuid,
  update_id: uuid,
  deal_id: uuid,
  conversation_id: uuid,
  turn_id: uuid,
  audience: z.enum(["client", "vendor"]),
  role: z.enum([...WEEKLY_CLIENT_ROLES, ...WEEKLY_VENDOR_ROLES]),
  recipient_name: z.string().min(1),
  address: z.string().min(1),
  revision: z.int().positive(),
};
const fitsAudience = ({ audience, role }: { audience: WeeklyAudience; role: WeeklyRole }) =>
  audience === "client"
    ? WEEKLY_CLIENT_ROLES.some((name) => name === role)
    : WEEKLY_VENDOR_ROLES.some((name) => name === role);
const weeklyWorkRef = z
  .object({ ...weeklyCopy, deal_name: z.string().min(1), draft_version: z.int().positive() })
  .refine(fitsAudience) satisfies z.ZodType<WeeklyWorkRef>;
// The call screen opens the same review from its own copy, which knows whether it was skipped.
export const weeklyUpdateRef = z
  .object({
    ...weeklyCopy,
    deal_name: z.string().optional(),
    sources: z.array(weeklyUpdateSource).optional(),
    skipped: z.boolean().optional(),
    stale: z.boolean().optional(),
  })
  .refine(fitsAudience);
export type WeeklyUpdateRef = z.infer<typeof weeklyUpdateRef>;
const proposal = z.object({
  id: uuid,
  kind: z.string(),
  what: z.string().nullable(),
  due_on: day.nullable(),
  evidence: z.string(),
  to_phase: z.string().nullable(),
  to_stage: z.string().nullable(),
});
const draft = z.object({ id: uuid, subject: z.string(), body: z.string() });
const ready = z.object({
  state: z.enum(["ready", "approved"]).optional(),
  id: uuid,
  kind: z.string(),
  record_kind: z.string().optional(),
  record_id: uuid.optional(),
  finished_at: z.iso.datetime({ offset: true }).nullish(),
  title: z.string(),
  why_now: z.string(),
  version: z.string(),
  proposals: z.array(proposal),
  drafts: z.array(draft),
  weekly_update: weeklyWorkRef.optional(),
});
const readyList = z.object({ items: z.array(ready) });
const count = z.int().nonnegative();
const workListItem = z.object({
  id: uuid,
  kind: z.string(),
  state: z.string().optional(),
  title: z.string().nullable(),
  why_now: z.string().nullable().optional(),
  failure: z.string().nullable().optional(),
});
const workStatus = z.object({
  items: z.array(workListItem).default([]),
  strip: z.object({
    working_count: count,
    waiting_count: count,
    failed_count: count,
    failed_items: z.array(
      z.object({
        id: uuid,
        title: z.string().nullable(),
        kind: z.string(),
        failure: z.string().nullable().optional(),
      }),
    ),
  }),
});
const editText = z
  .string()
  .min(1)
  .refine((value) => !value.includes("\0"));
export const docWorkApprovalFields = z.object({
  version: editText,
  step_edits: z
    .array(z.object({ proposal_id: uuid, what: editText.optional(), due_on: day.nullable().optional() }))
    .max(3),
  draft_edits: z
    .array(z.object({ draft_id: uuid, subject: editText.max(998).optional(), body: editText.optional() }))
    .max(2),
});
type DocWorkApproveRequest = z.infer<typeof docWorkApprovalFields> & { idempotency_key: string };
export const docWorkRejectReason = z.enum(["already_handled", "not_needed", "wrong_record", "too_early", "other"]);
export type DocWorkRejectReason = z.infer<typeof docWorkRejectReason>;
type DocWorkRejectRequest = {
  idempotency_key: string;
  version: string;
  reason: DocWorkRejectReason;
  note: string | null;
};
const pauseOffers = z.object({ offers: z.array(z.object({ job_kind: z.string() })) });
const workUndo = z.object({ next_step_id: uuid, change_id: z.int().positive() });
const approved = z.object({
  state: z.literal("approved"),
  work_id: uuid,
  can_undo: z.boolean(),
  undo: z.array(workUndo),
});
const sent = z.object({ state: z.literal("sent"), work_id: uuid, activity_id: uuid });
const rejected = z.object({ state: z.literal("rejected"), work_id: uuid });
const retried = z.object({ state: z.literal("queued"), id: uuid });
const undone = z.object({ status: z.literal("cancelled"), next_step_id: uuid });
const openStep = z.object({ error: z.literal("open_step_exists") });
const conflict = z.object({ error: z.literal("changed") });
export type ReadyDocWork = z.infer<typeof ready>;

export const rankedRow = z.object({
  kind: z.enum(["doc_work", "deal", "follow_up", "email", "critical_date", "meeting_prep"]),
  record: z.object({
    ref: z.object({ id: z.string() }),
    label: z.string(),
    href: z.string().regex(/^\/(?![\\/])/u),
  }),
  rank_reason: z.string(),
  deal_id: uuid.nullish(),
  record_name: z.string().nullish(),
  attention: z.object({ reason: z.string() }).optional(),
  estimated_fee: z.number().nullish(),
  due_on: day.nullish(),
  suggestion_ids: z.array(uuid).optional(),
});
const olderSuggestion = z.object({
  version: z.string().min(1),
  id: uuid,
  title: z.string(),
  activity_id: uuid.nullable(),
  routing_revision: z.string(),
});
export type OlderSuggestion = z.infer<typeof olderSuggestion>;
const rankedHome = z.object({
  items: z.array(rankedRow),
  older_suggestions: z.array(olderSuggestion).default([]),
  unavailable_sources: z.array(z.string()),
});
export type RankedRow = z.infer<typeof rankedRow>;

type RankedDeskSnapshot = {
  supported: boolean;
  ranked: readonly RankedRow[];
  older: readonly OlderSuggestion[];
  ready: readonly ReadyDocWork[];
};

export async function readHomeRanking(signal: AbortSignal) {
  const data = await readDocWork("/ranked", signal, true);
  return data === null ? null : rankedHome.parse(data);
}

export async function readRankedDesk(
  signal: AbortSignal,
  previous?: RankedDeskSnapshot,
  ranking = readHomeRanking(signal),
) {
  const [rank, ready] = await Promise.allSettled([ranking, readReadyDocWork(signal)]);
  const ranked = rank.status === "fulfilled" ? rank.value : null;
  const retained = rank.status === "rejected" ? previous : undefined;
  return {
    supported: ranked !== null || retained?.supported === true,
    older: ranked?.older_suggestions ?? retained?.older ?? [],
    ranked: ranked?.items ?? retained?.ranked ?? [],
    ready: ready.status === "fulfilled" ? ready.value : (previous?.ready ?? []),
    unavailable: [
      ...(rank.status === "rejected" ? ["Home ranking"] : []),
      ...(ranked?.unavailable_sources ?? []).map(
        (source) =>
          ({
            home: "Home moves",
            doc_work: "Doc work",
            critical_dates: "Critical dates",
            meeting_preps: "Meeting prep",
            deals: "Deal attention",
          })[source] ?? "A ranking source",
      ),
      ...(ready.status === "rejected" ? ["Doc work"] : []),
    ],
  };
}

/** Suggestions a ready Doc work card already asks. One whose details did not load hides nothing. */
export function askedByDocWork(desk: Pick<RankedDeskSnapshot, "ranked" | "ready"> | undefined): string[] {
  const shown = new Set(desk?.ready.map(({ id }) => id));
  return (desk?.ranked ?? []).flatMap(({ kind, record, suggestion_ids }) =>
    kind === "doc_work" && shown.has(record.ref.id) ? (suggestion_ids ?? []) : [],
  );
}

async function readDocWork(pathSuffix: string, signal: AbortSignal, weekly = false) {
  const response = await request(`${path}${pathSuffix}`, {
    signal,
    ...(weekly && { headers: { Accept: docWorkWeeklyMediaType } }),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw Error("Doc work unavailable.");
  const data: unknown = await response.json();
  return data;
}

async function readReadyDocWork(signal: AbortSignal) {
  const data = await readDocWork("/ready", signal, true);
  return data === null ? [] : readyList.parse(data).items;
}

export async function readDocStrip(signal: AbortSignal) {
  const [work, offers] = await Promise.allSettled([
    readDocWork("", signal, true).then((data) => (data === null ? null : workStatus.parse(data))),
    readDocWork("/pause-offers", signal).then((data) => (data === null ? [] : pauseOffers.parse(data).offers)),
  ]);
  const parsed = work.status === "fulfilled" ? work.value : null;
  return {
    status: parsed?.strip ?? null,
    extractions:
      parsed?.items.filter(
        ({ kind, state }) => kind === "weekly_call" && (state === "queued" || state === "working"),
      ) ?? [],
    offers: offers.status === "fulfilled" ? offers.value : [],
    unavailable: work.status === "rejected" || offers.status === "rejected",
  };
}

async function post(route: string, body: object) {
  try {
    const response = await request(route, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data: unknown = await response.json();
    return { status: response.status, ok: response.ok, data };
  } catch (cause) {
    throw Error("Doc couldn’t confirm the request. Try again.", { cause });
  }
}

type Decision =
  | { action: "mark-sent"; body: { idempotency_key: string } }
  | { action: "approve"; body: DocWorkApproveRequest }
  | { action: "reject"; body: DocWorkRejectRequest };

export async function decideDocWork(id: string, { action, body }: Decision) {
  const result = await post(`${path}/${id}/${action}`, body);
  if (result.status === 409 && conflict.safeParse(result.data).success) return { state: "changed" } as const;
  if (result.status === 409 && openStep.safeParse(result.data).success)
    throw Error("This lead already has a follow-up. Review it in Leads before approving.");
  const schema = { approve: approved, reject: rejected, "mark-sent": sent }[action];
  const receipt = schema.safeParse(result.data);
  if (result.ok && receipt.success && receipt.data.work_id === id) return receipt.data;
  if (action === "mark-sent") throw Error("Doc couldn’t confirm the mailing. Try again.");
  throw Error("Doc couldn’t confirm the decision. Your edits are still here.");
}

export async function queueFailedDocWork(id: string, idempotency_key: string) {
  const result = await post(`${path}/${id}/retry`, { idempotency_key });
  const receipt = retried.safeParse(result.data).data;
  if (result.ok && receipt?.id === id) return;
  if (result.status === 404) throw Error("This work is no longer available to retry.");
  throw Error("Doc couldn’t confirm the retry. Try again.");
}

export type DocWorkUndo = z.infer<typeof workUndo> & { idempotency_key: string };

export async function undoDocWork(entry: DocWorkUndo) {
  const undo = undoRequest(entry);
  if (!undo) return false;
  const result = await post(`/api/engine/${undo.path}`, { ...undo.body, idempotency_key: entry.idempotency_key });
  return result.ok && undone.safeParse(result.data).data?.next_step_id === entry.next_step_id;
}

export type WorkEdits = {
  steps: ReadonlyMap<string, { what?: string; due_on?: string }>;
  drafts: ReadonlyMap<string, { subject?: string; body?: string }>;
};

export function approvalEdits(work: ReadyDocWork, edits: WorkEdits) {
  return {
    step_edits: work.proposals.flatMap(({ id, what, due_on }) => {
      const edit = edits.steps.get(id);
      const wording = edit?.what?.trim();
      const due = edit?.due_on === "" ? null : edit?.due_on;
      if ((wording === undefined || wording === what) && (due === undefined || due === due_on)) return [];
      return [
        {
          proposal_id: id,
          ...(wording !== undefined && wording !== what && { what: wording }),
          ...(due !== undefined && due !== due_on && { due_on: due }),
        },
      ];
    }),
    draft_edits: work.drafts.flatMap(({ id, subject, body }) => {
      const edit = edits.drafts.get(id);
      const editedSubject = edit?.subject?.trim();
      const editedBody = edit?.body?.trim();
      if (
        (editedSubject === undefined || editedSubject === subject) &&
        (editedBody === undefined || editedBody === body)
      )
        return [];
      return [
        {
          draft_id: id,
          ...(editedSubject !== undefined && editedSubject !== subject && { subject: editedSubject }),
          ...(editedBody !== undefined && editedBody !== body && { body: editedBody }),
        },
      ];
    }),
  } satisfies Pick<DocWorkApproveRequest, "step_edits" | "draft_edits">;
}
