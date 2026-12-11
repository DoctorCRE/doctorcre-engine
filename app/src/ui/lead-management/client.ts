import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  type ActionChannel,
  actionChannelSchema,
  type EmailCheckStatus,
  emailCheckStatusSchema,
  type LeadPlayCategory,
  type LeadVertical,
  leadCampaignsSchema,
  leadHubCategoriesSchema,
  leadProfileSchema,
  leadSopsSchema,
  leadVerticalSchema,
} from "../../../../shared/lead-management.ts";

const api = "/api/engine/lead-management";
type SessionRequest = (path: string, init: RequestInit) => Promise<Response>;
const sessionRequest: SessionRequest = async (path, init) => {
  const { sessionFetch } = await import(new URL("./private-session.js", import.meta.url).href);
  return sessionFetch(path, init);
};

const candidateSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  practice_name: z.string().nullable(),
  county: z.string().nullable(),
  state: z.string().nullable(),
  vertical: leadVerticalSchema,
  action_channel: actionChannelSchema,
  email_status: emailCheckStatusSchema,
});
const candidatePage = z.object({ candidates: z.array(candidateSchema), next_cursor: z.string().nullable() });
export type Candidate = z.infer<typeof candidateSchema>;

const sequenceList = leadCampaignsSchema.pick({ sequences: true }).strip();
const outreachControl = leadCampaignsSchema.pick({ control: true }).strip();
const outreachQueue = leadCampaignsSchema.pick({ queue: true, counts: true }).strip();
const enrollmentPreview = z.object({
  batch_id: z.uuid(),
  previews: z.array(
    z.object({
      recipient_email: z.string(),
      step_order: z.number(),
      subject: z.string(),
      body: z.string(),
    }),
  ),
  excluded: z.array(z.object({ candidate_id: z.uuid(), reason: z.string() })),
});
export type EnrollmentPreview = z.infer<typeof enrollmentPreview>;

const sourceHealth = z.object({
  sources: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      enabled: z.boolean(),
      last_status: z.string().nullable(),
      last_ok_at: z.string().nullable(),
      items_last_run: z.number().nullable(),
    }),
  ),
  runs: z.array(
    z.object({
      id: z.string(),
      source_id: z.string(),
      finished_at: z.string(),
      items_new: z.number(),
      items_updated: z.number(),
      signals_added: z.number(),
    }),
  ),
  email_checks: z.partialRecord(emailCheckStatusSchema, z.number()),
});

const importReceipt = z.object({ items_new: z.number(), items_updated: z.number(), signals_added: z.number() });

type WalkIn = {
  visited_at: string;
  staff_contact_name: string | null;
  outcome: string;
  notes: string | null;
  next_visit_on: string | null;
  promote: boolean;
} & ({ candidate_id: string } | { party_id: string });

type EnrollmentSelection =
  | { candidate_ids: string[] }
  | { party_ids: string[] }
  | { play: LeadPlayCategory; verticals: LeadVertical[]; counties: string[] };

export function createLeadClient(request: SessionRequest = sessionRequest) {
  async function send(path: string, init: RequestInit) {
    const response = await request(api + path, {
      ...init,
      signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(30_000),
    });
    if (response.ok) return response;
    if (response.status === 401 || response.status === 403) throw new Error("Sign in again to continue.");
    if (response.status === 404) throw new Error("The requested lead information is unavailable.");
    if (response.status === 409) throw new Error("This record changed. Refresh and try again.");
    if (response.status === 400 || response.status === 422)
      throw new Error("The Engine declined this request. Check the selections and try again.");
    throw new Error("Lead Management is temporarily unavailable.");
  }
  async function read<Data>(path: string, schema: z.ZodType<Data>, signal: AbortSignal) {
    const response = await send(path, { signal });
    return schema.parse(await response.json());
  }
  function post(path: string, payload: unknown) {
    return send(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  }
  return {
    categories: (signal: AbortSignal) => read("/categories", leadHubCategoriesSchema, signal),
    candidates: (params: URLSearchParams, signal: AbortSignal) => read(`/candidates?${params}`, candidatePage, signal),
    profile: (id: string, signal: AbortSignal) => read(`/profile/${encodeURIComponent(id)}`, leadProfileSchema, signal),
    sops: (signal: AbortSignal) => read("/sops", leadSopsSchema, signal),
    sources: (signal: AbortSignal) => read("/sources", sourceHealth, signal),
    sequences: (signal: AbortSignal) => read("/sequences", sequenceList, signal),
    outreachControl: (signal: AbortSignal) => read("/outreach/control", outreachControl, signal),
    outreachQueue: (signal: AbortSignal) => read("/outreach/queue", outreachQueue, signal),
    claim: (id: string) => post(`/candidates/${encodeURIComponent(id)}/promote`, {}),
    decline: (id: string, reason: string) => post(`/candidates/${encodeURIComponent(id)}/decline`, { reason }),
    walkIn: (visit: WalkIn) => post("/walk-ins", visit),
    markDnc: (id: string, reason: string) => post(`/profile/${encodeURIComponent(id)}/dnc`, { reason }),
    saveSequence: (data: {
      sequence_id: string;
      steps: Pick<
        z.infer<typeof sequenceList>["sequences"][number]["steps"][number],
        "id" | "delay_days" | "subject_template" | "body_template" | "offer_label"
      >[];
    }) => post("/sequences", data),
    control: (settings: { daily_cap?: number; paused?: boolean; allow_mx_only?: boolean }) =>
      post("/outreach/control", settings),
    async enroll(sequenceId: string, selection: EnrollmentSelection, allowMxOnly: boolean) {
      const response = await post("/campaigns/enroll", {
        sequence_id: sequenceId,
        ...selection,
        allow_mx_only: allowMxOnly,
      });
      return enrollmentPreview.parse(await response.json());
    },
    async approve(batchId: string, allowMxOnly: boolean) {
      const response = await post("/campaigns/approve-batch", { batch_id: batchId, allow_mx_only: allowMxOnly });
      return z
        .union([
          z.object({ approved: z.number().int().nonnegative(), sends_queued: z.number().int().nonnegative() }),
          z.object({ replayed: z.literal(true) }),
        ])
        .parse(await response.json());
    },
    async importCoStar(file: File) {
      const response = await send("/imports/costar", {
        method: "POST",
        headers: { "content-type": "text/csv" },
        body: await file.text(),
      });
      return importReceipt.parse(await response.json());
    },
  };
}

export type LeadClient = ReturnType<typeof createLeadClient>;
type ReadState<Data> = { kind: "loading" } | { kind: "ready"; data: Data } | { kind: "error"; message: string };
const readError = (error: unknown) =>
  error instanceof Error && !(error instanceof z.ZodError) && error.name === "Error"
    ? error.message
    : "Lead Management could not read the latest information.";

export function useLeadRead<Data>(read: (signal: AbortSignal) => Promise<Data>) {
  const [result, setResult] = useState<{ read: typeof read; state: ReadState<Data> }>();
  const pending = useRef<AbortController>(null);
  const refresh = useCallback(() => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    void read(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ read, state: { kind: "ready", data } });
      },
      (error) => {
        if (!controller.signal.aborted) setResult({ read, state: { kind: "error", message: readError(error) } });
      },
    );
  }, [read]);
  useEffect(() => {
    refresh();
    return () => pending.current?.abort();
  }, [refresh]);
  const state: ReadState<Data> = result?.read === read ? result.state : { kind: "loading" };
  return { state, refresh };
}

export function useLeadMutation() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(write: () => Promise<unknown>, saved: () => void = () => {}) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await write();
      saved();
    } catch (cause) {
      setError(readError(cause));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run };
}

export const playLabels: Record<LeadPlayCategory, string> = {
  lease_renewal: "Lease Renewals (<24 mo)",
  associate: "Associate Doctors",
  startup: "Startups & Pre-Entity",
  expansion: "Additional Location & Expansion",
  relocating: "Relocating Doctors",
  transition: "Practice Transitions & Exits",
  unclassified: "Solo & General Reservoir",
};
export const verticalLabels: Record<LeadVertical, string> = {
  dental: "Dental",
  medical: "Medical",
  aprn: "APRN",
  optometry: "Optometry",
  chiropractic: "Chiropractic",
  therapy: "PT / OT",
  behavioral: "Behavioral",
  podiatry: "Podiatry",
  veterinary: "Veterinary",
  other: "Other",
};
export const channelLabels: Record<ActionChannel, string> = {
  email: "Email",
  walk_in: "Walk-In Cold Call",
  research: "Research",
};
export const emailLabels: Record<EmailCheckStatus, string> = {
  unverified: "Unverified",
  mx_ok: "MX only",
  verified: "Verified",
  role_address: "Role address",
  invalid: "Invalid",
};

const centralDateTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  dateStyle: "medium",
  timeStyle: "short",
});
export function leadTime(value: string) {
  const instant = new Date(value);
  return Number.isNaN(instant.getTime()) ? value : centralDateTime.format(instant);
}
export function leadProfileHref(id: string) {
  return `/leads/${encodeURIComponent(id)}`;
}
