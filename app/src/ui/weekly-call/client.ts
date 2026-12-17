import { z } from "zod";
import { weeklyExcerptDecision } from "../../../../shared/weekly-call.ts";

const uuid = z.uuid();
const day = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const revision = z.int().positive();
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const nonBlankText = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0 && !value.includes("\0"));

export const partnerSlug = z.enum(["joe", "dell"]);
export type PartnerSlug = z.infer<typeof partnerSlug>;

export const weeklyCallNote = z.strictObject({
  id: uuid,
  by: partnerSlug,
  at: instant,
  text: z.string(),
});
export type WeeklyCallNote = z.infer<typeof weeklyCallNote>;

export const weeklyCallRosterDeal = z.strictObject({
  id: uuid,
  name: z.string().min(1),
  owner: partnerSlug.nullable(),
  phase: z.string().min(1),
  scope: z.enum(["local", "national_account"]),
  account_name: z.string().nullable(),
  active: z.boolean(),
  unavailable_reason: z.string().nullable(),
  next_step: z.string().nullable(),
  due_on: day.nullable(),
  latest_note: weeklyCallNote.nullable(),
  notes: z.array(weeklyCallNote),
  evidence_revision: revision,
});
export type WeeklyCallRosterDeal = z.infer<typeof weeklyCallRosterDeal>;

export const weeklyCallInputProcessing = z.enum([
  "idle",
  "checking",
  "recording",
  "mic_missing",
  "call_audio_missing",
  "uploading",
  "incomplete",
  "waiting_for_mac",
  "transcribing",
  "attributing",
  "ready",
  "needs_help",
  "excluded",
  "discarded",
]);
export type WeeklyCallInputProcessing = z.infer<typeof weeklyCallInputProcessing>;

export const weeklyCallInput = z.strictObject({
  id: uuid,
  source_kind: z.enum(["recording", "media", "text"]),
  status: z.enum(["open", "incomplete", "sealed", "excluded", "discarded"]),
  processing_state: weeklyCallInputProcessing,
  consented_by: partnerSlug,
  expires_at: instant,
  label: z.string().min(1),
  failure_reason: z.string().nullable(),
});
export type WeeklyCallInput = z.infer<typeof weeklyCallInput>;

export const weeklyCallExcerpt = z.strictObject({
  id: uuid,
  input_id: uuid,
  start_offset: z.int().nonnegative(),
  end_offset: z.int().positive(),
  start_ms: z.int().nonnegative().nullable(),
  end_ms: z.int().positive().nullable(),
  paragraph: z.int().positive().nullable(),
  speaker: z.string().nullable(),
  text: z.string().min(1),
  status: z.enum(["proposed", "unassigned", "filed", "excluded"]),
  proposed_deal_id: uuid.nullable(),
  candidate_deal_ids: z.array(uuid),
  evidence: z.string().nullable(),
  deal_id: uuid.nullable(),
  decided_by: partnerSlug.nullable(),
  note_activity_id: uuid.nullable(),
  revision,
});
export type WeeklyCallExcerpt = z.infer<typeof weeklyCallExcerpt>;

export const weeklySharedSource = z.strictObject({
  kind: z.string().min(1),
  label: z.string().min(1),
  at: instant,
  status: z.enum(["current", "changed", "contradicted", "withdrawn", "inaccessible"]),
});
export type WeeklySharedSource = z.infer<typeof weeklySharedSource>;

export const weeklyCandidateFact = z.strictObject({
  id: uuid,
  summary: z.string().min(1),
  audience: z.enum(["client", "vendor"]),
  source_kind: z.string().min(1),
  source_id: uuid,
  source_revision: z.string().min(1),
  confirmed: z.boolean(),
});
export type WeeklyCandidateFact = z.infer<typeof weeklyCandidateFact>;

export const weeklyUpdateState = z.enum([
  "gathering",
  "held",
  "writing",
  "review",
  "editing",
  "skipped",
  "check_facts",
  "queued",
  "stopped",
  "pending",
  "sent",
  "failed",
]);
export type WeeklyUpdateState = z.infer<typeof weeklyUpdateState>;

export const weeklyUpdateCopy = z.strictObject({
  update_id: uuid,
  deal_id: uuid,
  owner: partnerSlug,
  audience: z.enum(["client", "vendor"]),
  role: z.string().min(1),
  recipient_name: z.string().min(1),
  address: z.string().min(1),
  turn_id: uuid.nullable(),
  work_id: uuid.nullable(),
  draft_version: revision.nullable(),
  state: weeklyUpdateState,
  reason: z.string().nullable(),
  basis_digest: digest,
  revision,
});
export type WeeklyUpdateCopy = z.infer<typeof weeklyUpdateCopy>;

export const weeklyOwnerPreparation = z.strictObject({
  owner: partnerSlug,
  candidate_facts: z.array(weeklyCandidateFact),
  copies: z.array(weeklyUpdateCopy),
});
export type WeeklyOwnerPreparation = z.infer<typeof weeklyOwnerPreparation>;

export const weeklyCoverageRow = z.strictObject({
  deal_id: uuid,
  owner: partnerSlug.nullable(),
  shared_evidence_count: z.int().nonnegative(),
  shared_sources: z.array(weeklySharedSource),
  discussed: z.boolean(),
  gap: z.string().nullable(),
  status: z.enum(["pending", "ready", "held", "quiet", "assign_owner"]),
  owner_preparation: weeklyOwnerPreparation.nullable(),
});
export type WeeklyCoverageRow = z.infer<typeof weeklyCoverageRow>;

export const weeklyCallMeta = z.strictObject({
  id: uuid,
  week_of: day,
  opened_by: partnerSlug,
  started_at: instant,
  ended_at: instant.nullable(),
  window_start: instant.nullable(),
  revision,
  prepared_revision: revision.nullable(),
});
export type WeeklyCallMeta = z.infer<typeof weeklyCallMeta>;

export const weeklyCallSnapshot = z.strictObject({
  viewer: partnerSlug,
  call: weeklyCallMeta,
  roster: z.array(weeklyCallRosterDeal),
  inputs: z.array(weeklyCallInput),
  excerpts: z.array(weeklyCallExcerpt),
  coverage: z.array(weeklyCoverageRow),
});
export type WeeklyCallSnapshot = z.infer<typeof weeklyCallSnapshot>;

export type WeeklyCallPhase = "available" | "together" | "review" | "prepared";

export type WeeklyExcerptCommand = z.infer<typeof weeklyExcerptDecision>;

export type StartWeeklyCallRequest =
  | { week_of: string; mode: "live"; idempotency_key: string }
  | { week_of: string; mode: "retrospective"; ended_at: string; idempotency_key: string };

export type SaveWeeklyNoteRequest = {
  deal_id: string;
  text: string;
  revision: number;
  idempotency_key: string;
};

export type EndWeeklyCallRequest = {
  revision: number;
  idempotency_key: string;
};

export type ConfirmedFactSelection = {
  deal_id: string;
  fact_id: string;
};

export type PrepareWeeklyUpdatesRequest = {
  revision: number;
  idempotency_key: string;
  confirmed_facts: readonly ConfirmedFactSelection[];
};

export type WeeklyCallTransport = (path: string, init?: RequestInit) => Promise<Response>;

export type WeeklyCallClient = {
  readCall(weekOf: string, signal?: AbortSignal): Promise<WeeklyCallSnapshot | null>;
  startCall(input: StartWeeklyCallRequest): Promise<WeeklyCallSnapshot>;
  saveNote(
    callId: string,
    input: SaveWeeklyNoteRequest,
  ): Promise<
    { status: "saved"; snapshot: WeeklyCallSnapshot } | { status: "conflict"; current: WeeklyCallSnapshot | null }
  >;
  endCall(
    callId: string,
    input: EndWeeklyCallRequest,
  ): Promise<
    { status: "ended"; snapshot: WeeklyCallSnapshot } | { status: "conflict"; current: WeeklyCallSnapshot | null }
  >;
  decideExcerpt(
    callId: string,
    excerptId: string,
    command: WeeklyExcerptCommand,
  ): Promise<
    { status: "saved"; snapshot: WeeklyCallSnapshot } | { status: "conflict"; current: WeeklyCallSnapshot | null }
  >;
  prepareUpdates(
    callId: string,
    input: PrepareWeeklyUpdatesRequest,
  ): Promise<
    { status: "prepared"; snapshot: WeeklyCallSnapshot } | { status: "conflict"; current: WeeklyCallSnapshot | null }
  >;
};

const conflictBody = z.object({
  current: weeklyCallSnapshot.optional(),
});

const startBody = z.discriminatedUnion("mode", [
  z.strictObject({
    week_of: day,
    mode: z.literal("live"),
    idempotency_key: uuid,
  }),
  z.strictObject({
    week_of: day,
    mode: z.literal("retrospective"),
    ended_at: instant,
    idempotency_key: uuid,
  }),
]);

const noteBody = z.strictObject({
  deal_id: uuid,
  text: nonBlankText,
  revision,
  idempotency_key: uuid,
});

const endBody = z.strictObject({
  revision,
  idempotency_key: uuid,
});

const prepareBody = z.strictObject({
  revision,
  idempotency_key: uuid,
  confirmed_facts: z.array(z.strictObject({ deal_id: uuid, fact_id: uuid })),
});

export function partnerLabel(slug: PartnerSlug | null): string {
  if (slug === "joe") return "Joe";
  if (slug === "dell") return "Dell";
  return "Assign owner";
}

export function otherPartner(viewer: PartnerSlug): PartnerSlug {
  return viewer === "joe" ? "dell" : "joe";
}

export function callPhase(snapshot: WeeklyCallSnapshot | null): WeeklyCallPhase {
  if (!snapshot) return "available";
  if (snapshot.call.ended_at === null) return "together";
  if (snapshot.call.prepared_revision !== null && snapshot.call.prepared_revision === snapshot.call.revision) {
    return "prepared";
  }
  return "review";
}

// Never expose another partner's private facts, recipients, or turn references even if a response includes them.
export function sanitizeSnapshotForViewer(
  snapshot: WeeklyCallSnapshot,
  viewer: PartnerSlug = snapshot.viewer,
): WeeklyCallSnapshot {
  return {
    ...snapshot,
    viewer,
    coverage: snapshot.coverage.map((row) => ({
      ...row,
      owner_preparation:
        row.owner_preparation && row.owner_preparation.owner === viewer && row.owner === viewer
          ? {
              owner: viewer,
              candidate_facts: row.owner_preparation.candidate_facts,
              copies: row.owner_preparation.copies.filter((copy) => copy.owner === viewer),
            }
          : null,
    })),
  };
}

export function parseWeeklyCallSnapshot(raw: unknown): WeeklyCallSnapshot {
  const parsed = weeklyCallSnapshot.parse(raw);
  return sanitizeSnapshotForViewer(parsed, parsed.viewer);
}

const finishedInputStates = new Set<WeeklyCallInputProcessing>(["ready", "excluded", "discarded"]);

export function canPrepareUpdates(snapshot: WeeklyCallSnapshot | null): { allowed: boolean; reason: string | null } {
  if (!snapshot) return { allowed: false, reason: "Start or import a call first." };
  if (snapshot.call.ended_at === null) return { allowed: false, reason: "End the call before preparing updates." };
  const pendingInput = snapshot.inputs.find(
    (input) =>
      input.status !== "excluded" && input.status !== "discarded" && !finishedInputStates.has(input.processing_state),
  );
  if (pendingInput) {
    return {
      allowed: false,
      reason: `Finish or exclude "${pendingInput.label}" before preparing updates.`,
    };
  }
  const unresolvedCount = snapshot.excerpts.filter(
    (excerpt) => excerpt.status === "proposed" || excerpt.status === "unassigned",
  ).length;
  if (unresolvedCount > 0) {
    return {
      allowed: false,
      reason:
        unresolvedCount === 1
          ? "Resolve 1 excerpt before preparing updates."
          : `Resolve ${unresolvedCount} excerpts before preparing updates.`,
    };
  }
  return { allowed: true, reason: null };
}

async function defaultTransport(path: string, init?: RequestInit): Promise<Response> {
  const { sessionFetch }: { sessionFetch: WeeklyCallTransport } = await import(
    new URL("../private-session.js", import.meta.url).href
  );
  return sessionFetch(path, init);
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function parseConflictSnapshot(data: unknown): WeeklyCallSnapshot | null {
  const parsed = conflictBody.safeParse(data);
  if (!parsed.success || !parsed.data.current) return null;
  return sanitizeSnapshotForViewer(parsed.data.current, parsed.data.current.viewer);
}

export function createWeeklyCallClient(transport: WeeklyCallTransport = defaultTransport): WeeklyCallClient {
  const base = "/api/engine/weekly-calls";

  async function postJson(path: string, body: unknown): Promise<{ response: Response; data: unknown }> {
    const response = await transport(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await readJson(response);
    return { response, data };
  }

  return {
    async readCall(weekOf, signal) {
      if (!day.safeParse(weekOf).success) throw new Error("Invalid week date.");
      const response = await transport(`${base}?week_of=${encodeURIComponent(weekOf)}`, signal ? { signal } : {});
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("Weekly call could not be loaded.");
      return parseWeeklyCallSnapshot(await readJson(response));
    },

    async startCall(input) {
      const payload = startBody.parse(input);
      const { response, data } = await postJson(base, payload);
      if (!response.ok) throw new Error("Could not open the weekly call.");
      return parseWeeklyCallSnapshot(data);
    },

    async saveNote(callId, input) {
      uuid.parse(callId);
      if (!input.text.trim()) throw new Error("Note text is required.");
      const payload = noteBody.parse({ ...input, text: input.text.trim() });
      const { response, data } = await postJson(`${base}/${encodeURIComponent(callId)}/notes`, payload);
      if (response.status === 409) return { status: "conflict", current: parseConflictSnapshot(data) };
      if (!response.ok) throw new Error("Could not confirm the shared note save.");
      return { status: "saved", snapshot: parseWeeklyCallSnapshot(data) };
    },

    async endCall(callId, input) {
      uuid.parse(callId);
      const payload = endBody.parse(input);
      const { response, data } = await postJson(`${base}/${encodeURIComponent(callId)}/end`, payload);
      if (response.status === 409) return { status: "conflict", current: parseConflictSnapshot(data) };
      if (!response.ok) throw new Error("Could not end the weekly call.");
      return { status: "ended", snapshot: parseWeeklyCallSnapshot(data) };
    },

    async decideExcerpt(callId, excerptId, command) {
      uuid.parse(callId);
      uuid.parse(excerptId);
      const payload = weeklyExcerptDecision.parse(command);
      const { response, data } = await postJson(
        `${base}/${encodeURIComponent(callId)}/excerpts/${encodeURIComponent(excerptId)}/decision`,
        payload,
      );
      if (response.status === 409) return { status: "conflict", current: parseConflictSnapshot(data) };
      if (!response.ok) throw new Error("Could not save the excerpt decision.");
      return { status: "saved", snapshot: parseWeeklyCallSnapshot(data) };
    },

    async prepareUpdates(callId, input) {
      uuid.parse(callId);
      const payload = prepareBody.parse(input);
      const { response, data } = await postJson(`${base}/${encodeURIComponent(callId)}/prepare`, payload);
      if (response.status === 409) return { status: "conflict", current: parseConflictSnapshot(data) };
      if (!response.ok) throw new Error("Could not prepare weekly updates.");
      return { status: "prepared", snapshot: parseWeeklyCallSnapshot(data) };
    },
  };
}
