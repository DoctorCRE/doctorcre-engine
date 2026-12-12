import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  ACTION_CHANNELS,
  type ActionChannel,
  EMAIL_CHECK_STATUSES,
  type EmailCheckStatus,
  LEAD_HUB_CATEGORIES_VERSION,
  LEAD_PLAY_CATEGORIES,
  LEAD_PROFILE_VERSION,
  LEAD_SOPS_VERSION,
  LEAD_VERTICALS,
  type LeadHubCategories,
  type LeadPlayCategory,
  type LeadProfile,
  type LeadSops,
  type LeadVertical,
  OUTREACH_HARD_CAP,
  OUTREACH_SEND_STATUSES,
  SOP_IDS,
  WALK_IN_OUTCOMES,
} from "../../../../shared/lead-management-wire.ts";
import { setDocFocus } from "../doc-companion.ts";

export const leadPlayCategorySchema = z.enum(LEAD_PLAY_CATEGORIES);
export const leadVerticalSchema = z.enum(LEAD_VERTICALS);
const actionChannelSchema = z.enum(ACTION_CHANNELS);
export const emailCheckStatusSchema = z.enum(EMAIL_CHECK_STATUSES);
const outreachSendStatusSchema = z.enum(OUTREACH_SEND_STATUSES);

const id = z.uuid();
const timestamp = z.iso.datetime({ offset: true });
const date = z.iso.date();
const text = z.string().regex(/\S/);
const count = z.int().nonnegative();
const httpUrl = z.url({ protocol: /^https?$/ });
const jsonObject = z.record(z.string(), z.unknown());

const tileCounts = {
  total: count,
  email_ready: count,
  verified_email: count,
  walk_in: count,
  in_sequence: count,
  lease_24m: count,
};

const leadHubCategoriesSchema: z.ZodType<LeadHubCategories> = z.strictObject({
  schema_version: z.literal(LEAD_HUB_CATEGORIES_VERSION),
  categories: z.array(z.strictObject({ play_category: leadPlayCategorySchema, ...tileCounts })),
  associate_verticals: z.array(z.strictObject({ vertical: leadVerticalSchema, ...tileCounts })),
});

const leadProfileSchema: z.ZodType<LeadProfile> = z.strictObject({
  schema_version: z.literal(LEAD_PROFILE_VERSION),
  id,
  candidate_id: id.nullable(),
  party_id: id.nullable(),
  name: text,
  practice_name: text.nullable(),
  play_category: leadPlayCategorySchema,
  vertical: leadVerticalSchema,
  county: text.nullable(),
  city: text.nullable(),
  state: text.nullable(),
  license: text.nullable(),
  npi: z
    .string()
    .regex(/^\d{10}$/)
    .nullable(),
  specialty: text.nullable(),
  estimated_lease_on: date.nullable(),
  lease_estimate_source: text.nullable(),
  action_channel: actionChannelSchema,
  emails: z.array(z.strictObject({ email: text, status: emailCheckStatusSchema })),
  phones: z.array(text),
  address: text.nullable(),
  do_not_contact: z.boolean(),
  provenance: z.strictObject({
    source: text.nullable(),
    first_seen_at: timestamp.nullable(),
    signals: z.array(
      z.strictObject({
        id,
        source_id: text,
        signal_kind: text,
        signal_date: date.nullable(),
        summary: text,
        source_url: httpUrl.nullable(),
        payload: jsonObject,
      }),
    ),
    promotion: z
      .strictObject({
        promoted_at: timestamp,
        changed_by_user_id: id.nullable(),
        changed_by_job: text.nullable(),
        changed_for_user_id: id.nullable(),
      })
      .nullable(),
  }),
  territory_radar: z
    .array(
      z.strictObject({
        id,
        title: text,
        summary: z.string(),
        corridor: text,
        source_url: httpUrl,
        detected_at: timestamp,
      }),
    )
    .max(3),
  timeline: z.array(
    z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("activity"),
        id,
        happened_at: timestamp,
        activity_kind: text,
        summary: text.nullable(),
      }),
      z.strictObject({
        kind: z.literal("outreach_send"),
        id,
        happened_at: timestamp,
        status: outreachSendStatusSchema,
        subject: text,
      }),
      z.strictObject({
        kind: z.literal("walk_in"),
        id,
        happened_at: timestamp,
        owner_user_id: id,
        visited_at: timestamp,
        staff_contact_name: text.nullable(),
        outcome: z.enum(WALK_IN_OUTCOMES),
        notes: text.nullable(),
        next_visit_on: date.nullable(),
      }),
      z.strictObject({ kind: z.literal("marketing_inquiry"), id, happened_at: timestamp, summary: text }),
    ]),
  ),
});

const leadSopsSchema: z.ZodType<LeadSops> = z.strictObject({
  schema_version: z.literal(LEAD_SOPS_VERSION),
  sops: z.array(
    z.strictObject({
      id: z.enum(SOP_IDS),
      title: text,
      entry_step_id: text,
      steps: z.array(
        z.discriminatedUnion("kind", [
          z.strictObject({
            kind: z.literal("decision"),
            id: text,
            question: text,
            choices: z.array(z.strictObject({ label: text, next_step_id: text })).min(2),
          }),
          z.strictObject({
            kind: z.literal("instruction"),
            id: text,
            title: text,
            instructions: z.array(text),
            script: text.nullable(),
            next_step_id: text.nullable(),
          }),
        ]),
      ),
    }),
  ),
});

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

const sequenceList = z.object({
  sequences: z.array(
    z.object({
      id,
      slug: text,
      name: text,
      play_category: leadPlayCategorySchema,
      vertical: leadVerticalSchema.nullable(),
      description: z.string(),
      active: z.boolean(),
      updated_at: timestamp,
      steps: z.array(
        z.object({
          id,
          step_order: z.int().positive(),
          delay_days: count,
          subject_template: text,
          body_template: text,
          offer_label: text,
        }),
      ),
    }),
  ),
});
const outreachControl = z.object({
  control: z
    .object({
      owner_user_id: id,
      daily_cap: count.max(OUTREACH_HARD_CAP),
      paused: z.boolean(),
      allow_mx_only: z.boolean(),
      pause_reason: text.nullable(),
      updated_at: timestamp,
    })
    .nullable(),
});
const outreachQueue = z.object({
  queue: z.array(
    z.object({
      id,
      enrollment_id: id,
      step_order: z.int().positive(),
      owner_user_id: id,
      recipient_email: z.email(),
      subject: text,
      scheduled_for: timestamp,
      status: outreachSendStatusSchema,
    }),
  ),
  counts: z.object({ sent: count, replied: count, bounced: count, auto_stopped: count }),
});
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

export function useLeadDocFocus(profile: Pick<LeadProfile, "party_id" | "name" | "do_not_contact">) {
  useEffect(() => {
    if (!profile.party_id) return;
    return setDocFocus({
      key: `lead:${profile.party_id}`,
      label: profile.name,
      href: `/doc-chats?lead=${encodeURIComponent(profile.party_id)}`,
      suggestions: [
        profile.do_not_contact
          ? {
              label: "Review contact restrictions",
              question: "Review the do-not-contact restriction on this lead. List internal steps only.",
            }
          : {
              label: "Prepare a lead brief",
              question:
                "Summarize the lease window, recent contact and outstanding questions for this lead. Flag contact restrictions.",
            },
      ],
    });
  }, [profile.party_id, profile.name, profile.do_not_contact]);
}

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
