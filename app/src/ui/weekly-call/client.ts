import { z } from "zod";
import {
  WEEKLY_INPUT_FINISHED,
  type WeeklyExcerptDecision,
  type WeeklyPrepared,
  type WeeklyCallSnapshot as WireSnapshot,
} from "../../../../shared/weekly-call-wire.ts";
import { WEEKLY_FIRST_DRAFT, type WeeklyFact as WireFact } from "../../../../shared/weekly-update-wire.ts";
import { weeklyExcerptDecision, weeklyPrepared, weeklyCallSnapshot as wireSnapshot } from "./wire.ts";

const uuid = z.uuid();
const day = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const revision = z.int().positive();
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const nonBlankText = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0 && !value.includes("\0"));

const partnerSlug = z.enum(["joe", "dell"]);
export type PartnerSlug = z.infer<typeof partnerSlug>;

const weeklyCallNote = z.strictObject({
  id: uuid,
  by: partnerSlug,
  at: instant,
  text: z.string(),
});
export type WeeklyCallNote = z.infer<typeof weeklyCallNote>;

const weeklyCallRosterDeal = z.strictObject({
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

const weeklyCallInputProcessing = z.enum([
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

const weeklyCallInput = z.strictObject({
  id: uuid,
  source_kind: z.enum(["recording", "media", "text"]),
  status: z.enum(["open", "incomplete", "sealed", "excluded", "discarded"]),
  processing_state: weeklyCallInputProcessing,
  consented_by: partnerSlug,
  expires_at: instant,
  label: z.string().min(1),
  failure_reason: z.string().nullable(),
});
type WeeklyCallInput = z.infer<typeof weeklyCallInput>;

const weeklyCallExcerpt = z.strictObject({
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
  evidence: z.string().nullable(),
  deal_id: uuid.nullable(),
  decided_by: partnerSlug.nullable(),
  note_activity_id: uuid.nullable(),
  revision,
});
export type WeeklyCallExcerpt = z.infer<typeof weeklyCallExcerpt>;

const weeklySharedSource = z.strictObject({
  kind: z.string().min(1),
  label: z.string().min(1),
  at: instant,
  status: z.enum(["current", "changed", "contradicted", "withdrawn", "inaccessible"]),
});
export type WeeklySharedSource = z.infer<typeof weeklySharedSource>;

const weeklyCandidateFact = z.strictObject({
  id: uuid,
  summary: z.string().min(1),
  audience: z.enum(["client", "vendor"]),
  source_kind: z.string().min(1),
  source_id: uuid,
  source_revision: z.string().min(1),
  confirmed: z.boolean(),
});

const weeklyUpdateState = z.enum([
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

const weeklyUpdateCopy = z.strictObject({
  update_id: uuid,
  deal_id: uuid,
  owner: partnerSlug,
  audience: z.enum(["client", "vendor"]),
  role: z.string().min(1),
  recipient_name: z.string().min(1),
  address: z.string().min(1),
  turn_id: uuid.nullable(),
  conversation_id: uuid.nullable(),
  work_id: uuid.nullable(),
  draft_version: revision.nullable(),
  state: weeklyUpdateState,
  reason: z.string().nullable(),
  basis_digest: digest,
  revision,
});
export type WeeklyUpdateCopy = z.infer<typeof weeklyUpdateCopy>;

const weeklyOwnerPreparation = z.strictObject({
  owner: partnerSlug,
  candidate_facts: z.array(weeklyCandidateFact),
  copies: z.array(weeklyUpdateCopy),
});

const weeklyCoverageRow = z.strictObject({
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

const weeklyCallMeta = z.strictObject({
  id: uuid,
  week_of: day,
  opened_by: partnerSlug,
  started_at: instant,
  ended_at: instant.nullable(),
  window_start: instant.nullable(),
  revision,
  prepared_revision: revision.nullable(),
});

const weeklyCallSnapshot = z.strictObject({
  viewer: partnerSlug,
  call: weeklyCallMeta,
  roster: z.array(weeklyCallRosterDeal),
  inputs: z.array(weeklyCallInput),
  excerpts: z.array(weeklyCallExcerpt),
  coverage: z.array(weeklyCoverageRow),
});
export type WeeklyCallSnapshot = z.infer<typeof weeklyCallSnapshot>;

export type WeeklyCallPhase = "available" | "together" | "review" | "prepared";

export type WeeklyExcerptCommand = WeeklyExcerptDecision;

type StartWeeklyCallRequest =
  | { week_of: string; mode: "live"; idempotency_key: string }
  | { week_of: string; mode: "retrospective"; ended_at: string; idempotency_key: string };

type SaveWeeklyNoteRequest = {
  deal_id: string;
  text: string;
  revision: number;
  idempotency_key: string;
};

type EndWeeklyCallRequest = {
  revision: number;
  idempotency_key: string;
};

export type ConfirmedFactSelection = {
  deal_id: string;
  fact_id: string;
};

type PrepareWeeklyUpdatesRequest = {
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
  excludeInput(
    callId: string,
    inputId: string,
    idempotencyKey?: string,
  ): Promise<
    { status: "excluded"; snapshot: WeeklyCallSnapshot } | { status: "conflict"; current: WeeklyCallSnapshot | null }
  >;
  prepareUpdates(
    callId: string,
    input: PrepareWeeklyUpdatesRequest,
  ): Promise<
    | ({
        status: "prepared";
        snapshot: WeeklyCallSnapshot;
        unstarted: number;
      } & Pick<z.infer<typeof weeklyPrepared>, "coverage" | "preparation">)
    | { status: "conflict"; current: WeeklyCallSnapshot | null }
  >;
};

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

const sourceLabels: Record<WeeklyCallInput["source_kind"], string> = {
  recording: "Call recording",
  media: "Imported recording",
  text: "Pasted transcript",
};

const factKey = (dealId: string, fact: WireFact) => `${dealId}:${fact.kind}:${fact.source.kind}:${fact.source.id}`;

// The Engine sends one shared read; the workspace keeps its own view of it.
function toView(wire: WireSnapshot): WeeklyCallSnapshot {
  const owners = new Map(wire.roster.map((deal) => [deal.id, deal.owner]));
  return {
    viewer: wire.viewer,
    call: wire.call,
    roster: wire.roster.map((deal) => {
      const notes = deal.notes.map((note) => ({ ...note, by: note.by ?? owners.get(deal.id) ?? wire.viewer }));
      return {
        ...deal,
        unavailable_reason: deal.active ? null : "No longer on the board",
        latest_note: notes.at(-1) ?? null,
        notes,
      };
    }),
    inputs: wire.inputs.map(({ progress, failure, ...input }) => ({
      ...input,
      processing_state: progress,
      label: `${sourceLabels[input.source_kind]} · ${partnerLabel(input.consented_by)}`,
      failure_reason: failure,
    })),
    excerpts: wire.excerpts.map(({ text, ...excerpt }) => ({
      ...excerpt,
      text: text ?? "The source expired before anyone confirmed this excerpt.",
      paragraph: null,
      speaker: null,
      evidence: null,
      note_activity_id: null,
    })),
    coverage: wire.coverage.map(({ deal_id, status, discussed, preparation }) => {
      const owner = owners.get(deal_id) ?? null;
      const notes = wire.roster.find((deal) => deal.id === deal_id)?.notes.length ?? 0;
      return {
        deal_id,
        owner,
        shared_evidence_count: notes,
        shared_sources: [],
        discussed,
        gap: status === "unavailable" ? "No longer on the board" : null,
        status: status === "unavailable" ? "held" : status,
        owner_preparation:
          preparation && owner
            ? {
                owner,
                candidate_facts: preparation.candidate_facts.map((fact) => ({
                  id: factKey(deal_id, fact),
                  summary: fact.kind,
                  audience: fact.kind === "request" ? "vendor" : "client",
                  source_kind: fact.source.kind,
                  source_id: fact.source.id,
                  source_revision: fact.source.revision,
                  confirmed: false,
                })),
                copies: preparation.copies.map((copy) => ({
                  ...copy,
                  deal_id,
                  owner,
                  work_id: null,
                  draft_version: null,
                  reason: null,
                  basis_digest: "0".repeat(64),
                })),
              }
            : null,
      };
    }),
  };
}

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

const finishedInputStates = new Set<WeeklyCallInputProcessing>(WEEKLY_INPUT_FINISHED);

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
    new URL("./ui-private-session.generated.js", import.meta.url).href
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

// Doc writes a few copies at once, and one refused copy never stops the rest.
const COMPOSE_AT_ONCE = 3;

export function createWeeklyCallClient(transport: WeeklyCallTransport = defaultTransport): WeeklyCallClient {
  const base = "/api/engine/weekly-calls";
  let week: string | null = null;
  const facts = new Map<string, { deal_id: string; fact: WireFact }>();

  async function read(weekOf: string, signal?: AbortSignal) {
    const response = await transport(
      `${base}?week_of=${encodeURIComponent(weekOf)}&allow_empty=1`,
      signal ? { signal } : {},
    );
    if (response.status === 404) return null;
    if (!response.ok) throw new Error("Weekly call could not be loaded.");
    const wire = wireSnapshot.nullable().parse(await response.json());
    if (!wire) return null;
    week = weekOf;
    facts.clear();
    for (const { deal_id, preparation } of wire.coverage)
      for (const fact of preparation?.candidate_facts ?? []) facts.set(factKey(deal_id, fact), { deal_id, fact });
    const view = toView(wire);
    return sanitizeSnapshotForViewer(view, view.viewer);
  }

  // Saves answer with their own receipts; the screen always shows the Engine's fresh read.
  async function reread() {
    if (!week) throw new Error("Read the weekly call first.");
    const snapshot = await read(week);
    if (!snapshot) throw new Error("Weekly call could not be loaded.");
    return snapshot;
  }

  async function post(path: string, body: unknown) {
    return transport(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async function startDraft({
    update_id,
    revision,
    facts,
  }: {
    update_id: string;
    revision: number;
    facts: WireFact[];
  }) {
    const response = await post("/api/engine/doc/email-compositions", {
      idempotency_key: crypto.randomUUID(),
      target: { kind: "weekly_update", id: update_id, revision, facts },
      instruction: WEEKLY_FIRST_DRAFT,
    });
    return response.ok;
  }

  // Each current copy without a turn asks Doc for its first draft with the facts its preparation confirmed.
  // Returns how many Doc could not start; those stay gathering until the owner prepares again.
  async function compose({ preparation }: WeeklyPrepared, confirmed: ReadonlyMap<string, WireFact[]>) {
    const copies = preparation.flatMap(({ deal_id, copies }) =>
      copies.flatMap(({ update_id, revision, turn_id, state }) =>
        state === "current" && turn_id === null ? [{ update_id, revision, facts: confirmed.get(deal_id) ?? [] }] : [],
      ),
    );
    const batches = Array.from({ length: Math.ceil(copies.length / COMPOSE_AT_ONCE) }, (_, index) =>
      copies.slice(index * COMPOSE_AT_ONCE, (index + 1) * COMPOSE_AT_ONCE),
    );
    let unstarted = 0;
    // eslint-disable-next-line no-restricted-syntax -- Each prepared copy is posted once, with a max of three requests in flight.
    for (const batch of batches) {
      const started = await Promise.allSettled(batch.map(startDraft));
      unstarted += started.filter((outcome) => outcome.status === "rejected" || !outcome.value).length;
    }
    return unstarted;
  }

  async function save<T extends string>(path: string, body: unknown, ok: T, failure: string) {
    const response = await post(path, body);
    if (response.status === 409) return { status: "conflict" as const, current: await read(week ?? "") };
    if (!response.ok) throw new Error(failure);
    return { status: ok, snapshot: await reread() };
  }

  return {
    async readCall(weekOf, signal) {
      if (!day.safeParse(weekOf).success) throw new Error("Invalid week date.");
      return read(weekOf, signal);
    },

    async startCall(input) {
      const { mode: _, ...payload } = startBody.parse(input);
      const response = await post(base, payload);
      if (!response.ok) throw new Error("Could not open the weekly call.");
      week = payload.week_of;
      return reread();
    },

    async saveNote(callId, input) {
      uuid.parse(callId);
      if (!input.text.trim()) throw new Error("Note text is required.");
      const payload = noteBody.parse({ ...input, text: input.text.trim() });
      return save(
        `${base}/${encodeURIComponent(callId)}/notes`,
        payload,
        "saved",
        "Could not confirm the shared note save.",
      );
    },

    async endCall(callId, input) {
      uuid.parse(callId);
      return save(
        `${base}/${encodeURIComponent(callId)}/end`,
        endBody.parse(input),
        "ended",
        "Could not end the weekly call.",
      );
    },

    async decideExcerpt(callId, excerptId, command) {
      uuid.parse(callId);
      uuid.parse(excerptId);
      return save(
        `${base}/${encodeURIComponent(callId)}/excerpts/${encodeURIComponent(excerptId)}/decision`,
        weeklyExcerptDecision.parse(command),
        "saved",
        "Could not save the excerpt decision.",
      );
    },

    async excludeInput(callId, inputId, idempotencyKey = crypto.randomUUID()) {
      uuid.parse(callId);
      uuid.parse(inputId);
      return save(
        `${base}/${encodeURIComponent(callId)}/inputs/${encodeURIComponent(inputId)}/exclude`,
        { idempotency_key: uuid.parse(idempotencyKey) },
        "excluded",
        "Could not exclude the call source.",
      );
    },

    async prepareUpdates(callId, input) {
      uuid.parse(callId);
      const confirmed = new Map<string, WireFact[]>();
      for (const { fact_id } of input.confirmed_facts) {
        const found = facts.get(fact_id);
        if (found) confirmed.set(found.deal_id, [...(confirmed.get(found.deal_id) ?? []), found.fact]);
      }
      const response = await post(`${base}/${encodeURIComponent(callId)}/prepare`, {
        revision: revision.parse(input.revision),
        idempotency_key: uuid.parse(input.idempotency_key),
        facts: [...confirmed].map(([deal_id, list]) => ({ deal_id, facts: list })),
      });
      if (response.status === 409) return { status: "conflict" as const, current: await read(week ?? "") };
      if (!response.ok) throw new Error("Could not prepare weekly updates.");
      const prepared = weeklyPrepared.parse(await readJson(response));
      const unstarted = await compose(prepared, confirmed);
      return {
        status: "prepared" as const,
        snapshot: await reread(),
        unstarted,
        coverage: prepared.coverage,
        preparation: prepared.preparation,
      };
    },
  };
}
