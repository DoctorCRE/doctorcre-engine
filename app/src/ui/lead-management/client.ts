import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { RecordActivityRequest } from "../../../../shared/deals.ts";
import {
  ACTION_CHANNELS,
  type ActionChannel,
  DAILY_OUTREACH_STATES,
  EMAIL_CHECK_STATUSES,
  EMAIL_VERIFIER_PROVIDERS,
  type EmailCheckStatus,
  type EmailVerifierSummary,
  LEAD_CAMPAIGN_ROSTERS_V2_VERSION,
  LEAD_CAMPAIGN_ROSTERS_VERSION,
  LEAD_CAMPAIGN_SCORECARD_VERSION,
  LEAD_DAILY_OUTREACH_VERSION,
  LEAD_HUB_CATEGORIES_V2_VERSION,
  LEAD_PLAY_CATEGORIES,
  LEAD_PROFILE_V2_VERSION,
  LEAD_PROFILE_VERSION,
  LEAD_SOPS_VERSION,
  LEAD_VERTICALS,
  type LEASE_RENEWAL_WINDOW,
  type LeadCampaignRosters,
  type LeadCampaignRostersV2,
  type LeadCampaignScorecard,
  type LeadDailyOutreach,
  type LeadEnrolledBy,
  type LeadHubCategoriesV2,
  type LeadPlayCategory,
  type LeadProfileV2,
  type LeadSops,
  type LeadVertical,
  type LeaseBucket,
  OUTREACH_HARD_CAP,
  OUTREACH_SEND_STATUSES,
  ROSTER_STATUSES,
  SOP_IDS,
  WALK_IN_OUTCOMES,
} from "../../../../shared/lead-management-wire.ts";
import { LEAD_STAGE_ORDER, type LeadChangeRequest, type LeadStage } from "../../../../shared/leads.ts";
import {
  type DeliverableName,
  deliverables,
  type OpportunityOutcomes,
  type OpportunityPractice,
  type OpportunityWeek,
  type ReviewActivityInput,
} from "../../../../shared/opportunities.ts";
import { decodeRecordInsight } from "../../../../shared/record-insight.ts";
import { setDocFocus } from "../doc-companion.ts";
import { privateSession } from "../js/private-session.ts";
import { marketingAttributionSchema } from "../marketing-ads-model.ts";

export const leadPlayCategorySchema = z.enum(LEAD_PLAY_CATEGORIES);
const leadVerticalSchema = z.enum(LEAD_VERTICALS);
const actionChannelSchema = z.enum(ACTION_CHANNELS);
export const emailCheckStatusSchema = z.enum(EMAIL_CHECK_STATUSES);
const outreachSendStatusSchema = z.enum(OUTREACH_SEND_STATUSES);

const id = z.guid();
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

const leadHubCategoriesSchema: z.ZodType<LeadHubCategoriesV2> = z.strictObject({
  schema_version: z.literal(LEAD_HUB_CATEGORIES_V2_VERSION),
  categories: z.array(z.strictObject({ play_category: leadPlayCategorySchema, ...tileCounts })),
  associate_verticals: z.array(z.strictObject({ vertical: leadVerticalSchema, ...tileCounts })),
  lease_renewal_24m: z.strictObject(tileCounts),
});

const enrolledBy: z.ZodType<LeadEnrolledBy> = z.strictObject({
  first_name: text,
  status: z.enum(["draft", "active"]),
});

const leadProfileFields = z.strictObject({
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

const leadProfileV2Schema: z.ZodType<LeadProfileV2> = leadProfileFields.extend({
  schema_version: z.literal(LEAD_PROFILE_V2_VERSION),
  can_convert: z.boolean().default(false),
  enrolled_by: enrolledBy.nullable().default(null),
  stage: z.enum(LEAD_STAGE_ORDER).nullable().exactOptional(),
  owner: text.nullable().exactOptional(),
  base_version: count.nullable().exactOptional(),
});
const leadProfileV1Schema = leadProfileFields
  .extend({ schema_version: z.literal(LEAD_PROFILE_VERSION) })
  .transform((profile) => ({ ...profile, enrolled_by: null, stage: null, owner: null, base_version: null }));
const leadProfileSchema = z.union([leadProfileV2Schema, leadProfileV1Schema]);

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
  const { sessionFetch } = await import(new URL("./ui-private-session.generated.js", import.meta.url).href);
  return sessionFetch(path, init);
};

const candidateSchema = z.object({
  id,
  name: z.string(),
  practice_name: z.string().nullable(),
  county: z.string().nullable(),
  state: z.string().nullable(),
  play_category: leadPlayCategorySchema,
  vertical: leadVerticalSchema,
  estimated_lease_on: date.nullable(),
  action_channel: actionChannelSchema,
  email_status: emailCheckStatusSchema,
  do_not_contact: z.boolean().nullable().default(null),
  enrolled_by: enrolledBy.nullable().default(null),
});
const candidatePage = z.object({ candidates: z.array(candidateSchema), next_cursor: z.string().nullable() });
export type Candidate = z.infer<typeof candidateSchema>;
type ProspectQuery = {
  q?: string | undefined;
  county?: string | undefined;
  vertical?: LeadVertical | undefined;
  email_status?: EmailCheckStatus | undefined;
  action_channel?: ActionChannel | undefined;
  lease_window?: LeaseBucket | typeof LEASE_RENEWAL_WINDOW | undefined;
  play?: LeadPlayCategory | undefined;
  cursor?: string | undefined;
};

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
      hold_reason: text.nullish().transform((reason) => reason ?? null),
    }),
  ),
  counts: z.object({ sent: count, replied: count, bounced: count, auto_stopped: count }),
  pending: z
    .object({
      active_enrollments: count,
      past_due: count,
      next: z.object({ on: z.iso.date(), count: z.int().positive() }).nullable(),
      held: z.array(z.object({ reason: text, count: z.int().positive() })),
    })
    .optional(),
});
const enrollmentPreview = z.object({
  batch_id: z.uuid(),
  sender: text.optional(),
  preview_fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  previews: z.array(
    z.object({
      recipient_email: z.string(),
      step_order: z.number(),
      delay_days: count,
      subject: z.string(),
      body: z.string(),
      email_status: emailCheckStatusSchema.default("unverified"),
    }),
  ),
  excluded: z.array(z.object({ candidate_id: id, reason: z.string(), first_name: text.nullish() })),
  missing_contact: z.array(z.object({ candidate_id: id })).default([]),
});
export type EnrollmentPreview = z.infer<typeof enrollmentPreview>;

const scorecardCounts = {
  enrolled: count,
  sent: count,
  replied: count,
  positive: count,
  bounced: count,
  promoted: count,
  deals_opened: count,
};
const campaignScorecard: z.ZodType<LeadCampaignScorecard> = z.strictObject({
  schema_version: z.literal(LEAD_CAMPAIGN_SCORECARD_VERSION),
  sequences: z.array(
    z.strictObject({
      sequence_id: id,
      slug: text,
      name: text,
      totals: z.strictObject(scorecardCounts),
      touches: z.array(z.strictObject({ step_order: z.int().positive(), ...scorecardCounts })),
    }),
  ),
  by_play: z.array(z.strictObject({ play_category: leadPlayCategorySchema, ...scorecardCounts })),
  by_vertical: z.array(z.strictObject({ vertical: leadVerticalSchema, ...scorecardCounts })),
  by_county: z.array(z.strictObject({ county: text, ...scorecardCounts })),
  attribution: marketingAttributionSchema.optional(),
  generated_at: timestamp,
});

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const dailyOutreach: z.ZodType<LeadDailyOutreach> = z.strictObject({
  schema_version: z.literal(LEAD_DAILY_OUTREACH_VERSION),
  date,
  state: z.enum(DAILY_OUTREACH_STATES),
  preview_fingerprint: sha256.nullable(),
  approved: count,
  drafts: z.array(
    z.strictObject({
      enrollment_id: id,
      profile_id: id,
      name: text,
      vertical: leadVerticalSchema,
      city: text.nullable(),
      sequence_name: text,
      reason: text,
      touches: z.array(
        z.strictObject({ step_order: z.int().positive(), delay_days: count, subject: text, body: text }),
      ),
    }),
  ),
});
const rosterTouch = z.strictObject({ step_order: z.int().positive(), at: timestamp }).nullable();
const rosterTouchV2 = z
  .strictObject({ step_order: z.int().positive(), at: timestamp, hold_reason: text.nullable() })
  .nullable();
const rosterSequence = <NextSend extends z.ZodType>(nextSend: NextSend) =>
  z.strictObject({
    sequence_id: id,
    name: text,
    enrolled: count,
    counts: z.strictObject({
      active: count,
      replied: count,
      completed: count,
      stopped: count,
      touches: z.array(z.strictObject({ step_order: z.int().positive(), count })),
    }),
    people: z.array(
      z.strictObject({
        enrollment_id: id,
        profile_id: id,
        name: text,
        partner: text,
        status: z.enum(ROSTER_STATUSES),
        last_sent: rosterTouch,
        next_send: nextSend,
        stopped_at: timestamp.nullable(),
      }),
    ),
  });
const campaignRostersV2: z.ZodType<LeadCampaignRostersV2> = z.strictObject({
  schema_version: z.literal(LEAD_CAMPAIGN_ROSTERS_V2_VERSION),
  sequences: z.array(rosterSequence(rosterTouchV2)),
});
const campaignRostersV1: z.ZodType<LeadCampaignRosters> = z.strictObject({
  schema_version: z.literal(LEAD_CAMPAIGN_ROSTERS_VERSION),
  sequences: z.array(rosterSequence(rosterTouch)),
});
const campaignRosters: z.ZodType<LeadCampaignRostersV2> = z.union([
  campaignRostersV2,
  campaignRostersV1.transform(
    (rosters): LeadCampaignRostersV2 => ({
      schema_version: LEAD_CAMPAIGN_ROSTERS_V2_VERSION,
      sequences: rosters.sequences.map((sequence) => ({
        ...sequence,
        people: sequence.people.map((person) => ({
          ...person,
          next_send: person.next_send ? { ...person.next_send, hold_reason: null } : null,
        })),
      })),
    }),
  ),
]);
const dailyApproval = z.union([
  z.object({ approved: count, sends_queued: count, first_scheduled_at: timestamp.nullable() }),
  z.object({ replayed: z.literal(true) }),
]);

const verifierSummary: z.ZodType<EmailVerifierSummary> = z.object({
  provider: z.enum(EMAIL_VERIFIER_PROVIDERS).nullable().catch(null),
  paid: z.boolean(),
  last_checked_at: timestamp.nullable(),
});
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
  verifier: verifierSummary.nullish(),
});

const importReceipt = z.object({ items_new: z.number(), items_updated: z.number(), signals_added: z.number() });
const floridaImportReceipt = z.object({ read: count, kept: count, skipped: count });
const floridaFileTooLarge = "This file exceeds 8 MB. Choose a smaller file.";

const leadErrorCode = z.object({ error: z.string() });
const leadActor = z.object({ actor: z.object({ slug: text }) });
class LeadStageConflict extends Error {}

type StageUpdate = Pick<LeadChangeRequest, "base_version" | "idempotency_key" | "reason"> & { stage: LeadStage };

const officeVisitSchema = z.object({
  field_notes: text.optional(),
  id,
  name: text,
  address: text,
  corridor: text,
  follow_up: z.boolean(),
});
const officeVisitPlanSchema = z.object({
  offices: z.array(officeVisitSchema),
  research: z.array(z.object({ id, name: text, reason: text })),
  more: z.boolean(),
  routes: z.array(
    z.object({
      corridor: text,
      opens: text,
      closes: text,
      stops: z.array(officeVisitSchema.extend({ opens: text, closes: text })),
    }),
  ),
  checklist: z.array(text),
  questions: z.array(text),
});
export type OfficeVisitPlan = z.infer<typeof officeVisitPlanSchema>;
export type VerifiedOfficeHours = { candidate_id: string; opens: string; closes: string };

type WalkIn = {
  id: string;
  welcomed: boolean;
  visited_at: string;
  staff_contact_name: string | null;
  outcome: string;
  notes: string | null;
  next_visit_on: string | null;
  promote: boolean;
} & ({ candidate_id: string } | { party_id: string });

export type EnrollmentSelection =
  | { candidate_ids: string[] }
  | { party_ids: string[] }
  | { child_job_ids: string[] }
  | { play: LeadPlayCategory; verticals: LeadVertical[]; counties: string[] };

const refusalMessages = new Map([
  ["account_changed", "Your signed-in account changed. Reopen this lead and try again."],
  ["held_by_partner", "Another partner is already working this lead. Refresh the preview."],
  ["not_reviewed", "Only ready lead jobs you reviewed can go to preview. Refresh the jobs."],
  ["batch_superseded", "A newer draft replaced this batch. Preview the batch again."],
  ["batch_preview_changed", "This batch changed. Preview the batch again from selection."],
  ["invalid_csv", "This file could not be read. Choose a Florida licensure CSV or TSV file."],
]);
const dailyBatchChanged = new Map([
  ["/outreach/daily-batch/approve", "Today’s outreach changed. Review the refreshed drafts and approve again."],
  ["/outreach/daily-batch/edit", "Today’s outreach changed. Reopen the draft to edit the latest version."],
]);
const signInAgain = "Sign in again to continue.";
const declined = "The Engine declined this request. Check the selections and try again.";
const statusMessages = new Map([
  [400, declined],
  [401, signInAgain],
  [403, signInAgain],
  [404, "The requested lead information is unavailable."],
  [409, "This record changed. Refresh and try again."],
  [422, declined],
]);

function candidateSearchParams(query: ProspectQuery): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value) params.set(key, value);
  }
  return params;
}

async function refuseLeadRequest(response: Response, path: string, prefix: string): Promise<never> {
  if (response.status === 403) {
    const refusal = leadErrorCode.safeParse(await response.json().catch(() => null));
    if (refusal.data?.error === "read_only_session") {
      throw new Error("Changes are not saved in read-only view.");
    }
  }
  if (path === "/imports/fl-doh" && response.status === 413) throw new Error(floridaFileTooLarge);
  if (response.status === 409 || (path === "/imports/fl-doh" && response.status === 400)) {
    const refusal = leadErrorCode.safeParse(await response.json().catch(() => null));
    const error = refusal.data?.error ?? "";
    if (response.status === 409 && error === "version_conflict" && prefix === "/api/engine") {
      throw new LeadStageConflict();
    }
    const message = (error === "batch_preview_changed" && dailyBatchChanged.get(path)) || refusalMessages.get(error);
    if (message) throw new Error(message);
  }
  throw new Error(statusMessages.get(response.status) ?? "Lead Management is temporarily unavailable.");
}

export function createLeadClient(
  request: SessionRequest = sessionRequest,
  { readOnly = () => Boolean(privateSession()?.readOnly) }: { readOnly?: () => boolean } = {},
) {
  async function send(path: string, init: RequestInit, prefix = api) {
    const response = await request(prefix + path, {
      ...init,
      signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(30_000),
    });
    if (response.ok) return response;
    return refuseLeadRequest(response, path, prefix);
  }
  async function read<Data>(path: string, schema: z.ZodType<Data>, signal: AbortSignal, init?: RequestInit) {
    const response = await send(path, { ...init, signal });
    return schema.parse(await response.json());
  }
  function post(path: string, payload: unknown, prefix = api) {
    return send(
      path,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      },
      prefix,
    );
  }
  async function upload(path: string, file: File, contentType: string) {
    return send(path, {
      method: "POST",
      headers: { "content-type": contentType },
      body: await file.text(),
    });
  }
  return {
    opportunity: createOpportunityClient(request),
    categories: (signal: AbortSignal) =>
      read(`/categories?contract=${LEAD_HUB_CATEGORIES_V2_VERSION}`, leadHubCategoriesSchema, signal),
    candidates: (query: ProspectQuery, signal: AbortSignal) => {
      if (!query.q || readOnly()) {
        const params = candidateSearchParams(query).toString();
        return read(params ? `/candidates?${params}` : "/candidates", candidatePage, signal);
      }
      return read("/candidates/search", candidatePage, signal, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(query),
      });
    },
    profile: (id: string, signal: AbortSignal) =>
      read(
        `/profile/${encodeURIComponent(id)}?contract=${LEAD_PROFILE_V2_VERSION}&conversion=1&stage_fields=1`,
        leadProfileSchema,
        signal,
      ),
    async setStage(partyId: string, update: StageUpdate) {
      const { actor } = leadActor.parse(await (await send("/auth/session", {}, "")).json());
      const body = { ...update, action: "stage", expected_actor: actor.slug } satisfies LeadChangeRequest;
      try {
        await post(`/leads/${encodeURIComponent(partyId)}/changes`, body, "/api/engine");
        return "saved";
      } catch (error) {
        if (error instanceof LeadStageConflict) return "conflict";
        throw error;
      }
    },
    addNote: (partyId: string, summary: string, idempotencyKey: string) =>
      post(
        "/activities",
        {
          kind: "note",
          summary,
          about: [{ party_id: partyId }],
          idempotency_key: idempotencyKey,
        } satisfies RecordActivityRequest,
        "/api/engine",
      ),
    sops: (signal: AbortSignal) => read("/sops", leadSopsSchema, signal),
    sources: (signal: AbortSignal) => read("/sources", sourceHealth, signal),
    scorecard: (signal: AbortSignal) => read("/campaigns/scorecard?include=attribution", campaignScorecard, signal),
    sequences: (signal: AbortSignal) => read("/sequences", sequenceList, signal),
    outreachControl: (signal: AbortSignal) => read("/outreach/control", outreachControl, signal),
    outreachQueue: (signal: AbortSignal) => read("/outreach/queue", outreachQueue, signal),
    rosters: (signal: AbortSignal) =>
      read(`/campaigns/rosters?contract=${LEAD_CAMPAIGN_ROSTERS_V2_VERSION}`, campaignRosters, signal),
    async rosterPage(sequenceId: string, offset: number) {
      const query = new URLSearchParams({
        sequence_id: sequenceId,
        offset: String(offset),
        contract: LEAD_CAMPAIGN_ROSTERS_V2_VERSION,
      });
      return campaignRosters.parse(await (await send(`/campaigns/rosters?${query}`, {})).json());
    },
    dailyOutreach: (signal: AbortSignal) => read("/outreach/daily-batch", dailyOutreach, signal),
    outreachPartnerCc: (signal: AbortSignal) =>
      read("/outreach/partner-cc", z.strictObject({ cc: z.email().nullable() }), signal),
    async prepareDailyOutreach() {
      return dailyOutreach.parse(await (await post("/outreach/daily-batch/prepare", {})).json());
    },
    async skipDailyDraft(enrollmentId: string) {
      const response = await post("/outreach/daily-batch/skip", { enrollment_id: enrollmentId });
      return dailyOutreach.parse(await response.json());
    },
    async editDailyDraft(input: {
      rewrite_id: string | null;
      enrollment_id: string;
      subject: string;
      body: string;
      idempotency_key: string;
      preview_fingerprint: string;
    }) {
      const response = await post("/outreach/daily-batch/edit", input);
      return dailyOutreach.parse(await response.json());
    },
    async approveDailyOutreach(fingerprint: string) {
      const response = await post("/outreach/daily-batch/approve", { preview_fingerprint: fingerprint });
      return dailyApproval.parse(await response.json());
    },
    claim: (id: string) => post(`/candidates/${encodeURIComponent(id)}/promote`, {}),
    decline: (id: string, reason: string) => post(`/candidates/${encodeURIComponent(id)}/decline`, { reason }),
    officeVisitPlan: async (day: string, q: string, hours: VerifiedOfficeHours[]) => {
      const response = await post("/walk-ins/plan", { day, q, hours });
      return officeVisitPlanSchema.parse(await response.json());
    },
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
      const preview = enrollmentPreview.safeParse(await response.json());
      if (!preview.success) throw new Error("Campaign preview is unavailable. Refresh and preview the batch again.");
      return preview.data;
    },
    async approve(preview: EnrollmentPreview, allowMxOnly: boolean) {
      const response = await post("/campaigns/approve-batch", {
        batch_id: preview.batch_id,
        preview_fingerprint: preview.preview_fingerprint,
        allow_mx_only: allowMxOnly,
      });
      return z
        .union([
          z.object({ approved: z.number().int().nonnegative(), sends_queued: z.number().int().nonnegative() }),
          z.object({ replayed: z.literal(true) }),
        ])
        .parse(await response.json());
    },
    async importCoStar(file: File) {
      const response = await upload("/imports/costar", file, "text/csv");
      return importReceipt.parse(await response.json());
    },
    async importFloridaLicensure(file: File) {
      if (file.size > 8 * 1024 * 1024) throw new Error(floridaFileTooLarge);
      const response = await upload("/imports/fl-doh", file, "text/plain");
      return floridaImportReceipt.parse(await response.json());
    },
  };
}

export type LeadClient = ReturnType<typeof createLeadClient>;
type ReadState<Data> = { kind: "loading" } | { kind: "ready"; data: Data } | { kind: "error"; message: string };
const readError = (error: unknown) =>
  error instanceof Error && !(error instanceof z.ZodError) && error.name === "Error"
    ? error.message
    : "Lead Management could not read the latest information.";

export function useLeadDocFocus(profile: Pick<LeadProfileV2, "party_id" | "name" | "do_not_contact">) {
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
  const reload = useCallback(() => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    return read(controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setResult({ read, state: { kind: "ready", data } });
        return data;
      },
      (error) => {
        if (!controller.signal.aborted) setResult({ read, state: { kind: "error", message: readError(error) } });
        return undefined;
      },
    );
  }, [read]);
  const refresh = useCallback(() => void reload(), [reload]);
  useEffect(() => {
    refresh();
    return () => pending.current?.abort();
  }, [refresh]);
  const state: ReadState<Data> = result?.read === read ? result.state : { kind: "loading" };
  return { state, refresh, reload };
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
  return { busy, error, run, clearError: () => setError("") };
}

export const playLabels: Record<LeadPlayCategory, string> = {
  lease_renewal: "Lease Renewals (<24 mo)",
  associate: "Associate Doctors",
  startup: "Startups & Pre-Entity",
  expansion: "Additional Location & Expansion",
  relocating: "Relocating Doctors",
  transition: "Practice Transitions & Exits",
  unclassified: "Solo and general",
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
  mx_ok: "Mail server OK",
  verified: "Verified",
  role_address: "Role address",
  invalid: "Invalid",
};

export function verifierLabel(verifier: EmailVerifierSummary | null | undefined) {
  switch (verifier?.provider) {
    case "local-mx":
      return "Email not confirmed";
    case "millionverifier":
      return "Paid check: MillionVerifier";
    case "neverbounce":
      return "Paid check: NeverBounce";
    case "zerobounce":
      return "Paid check: ZeroBounce";
    default:
      return verifier?.last_checked_at ? "Email check provider unavailable" : "No email checks recorded.";
  }
}

export const sourceDetails = new Map([
  ["nppes-weekly", { name: "Weekly NPPES", cadence: "Weekly" }],
  ["costar-lease-csv", { name: "CoStar Lease CSV", cadence: "Drop-in" }],
  ["pecos-quarterly", { name: "Medicare Enrollment", cadence: "Quarterly" }],
  ["sunbiz-fl-daily", { name: "Sunbiz Formations", cadence: "Daily" }],
  ["fl-doh-licensure", { name: "Florida Licensure", cadence: "Drop-in" }],
  ["practice-website", { name: "Practice Website Check", cadence: "Daily" }],
]);

export const leaseMonth = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric" });
export function leadDay(value: string) {
  return day.format(new Date(value.length === 10 ? `${value}T12:00:00Z` : value));
}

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

const opportunityTimingBand = z.enum(["confirmed", "possible", "unknown"]);
const opportunityDeliverableName = z.enum(deliverables);
const opportunityRecordHref = z
  .string()
  .refine((url) => /^\/[a-z]/.test(url) || (URL.canParse(url) && /^https?:\/\//.test(url)));
const opportunitySourceSchema = z.object({
  label: z.string(),
  href: opportunityRecordHref,
  on: z.string(),
});
const opportunityEvidenceSchema = opportunitySourceSchema.extend({
  id: z.string(),
  text: z.string(),
  kind: z.enum(["conversation", "estimate", "registry", "practice_change", "nearby", "response", "lease"]),
});
const opportunityPracticeSchema: z.ZodType<OpportunityPractice> = z.object({
  id,
  name: z.string(),
  href: opportunityRecordHref,
  city: z.string().nullable(),
  county: z.string().nullable(),
  specialty: z.string().nullable(),
  timing: z.object({
    band: opportunityTimingBand,
    window: z.object({ from: date, through: date, label: z.string() }).nullable(),
    evidence: z.array(opportunityEvidenceSchema),
  }),
  contact: z.enum(["reachable", "research", "do_not_contact"]),
  changes: z.array(opportunityEvidenceSchema),
  review: z
    .object({
      id: id.nullable(),
      reviewer: z.string().nullable(),
      own: z.boolean(),
      version: z.number(),
    })
    .nullable(),
  suggestion: z.object({ deliverable: opportunityDeliverableName, reason: z.string() }).nullable(),
  research: z.array(z.string()),
  insight: z.unknown().optional().transform(decodeRecordInsight),
});
const opportunityWeekSchema: z.ZodType<OpportunityWeek> = z.object({
  contract: z.literal("opportunity-week.v1"),
  week_of: date,
  practices: z.array(opportunityPracticeSchema),
  check_ins: z
    .array(z.object({ id, name: text, href: opportunityRecordHref, reason: text, last_contact_on: date.nullable() }))
    .default([]),
  follow_ups: z.array(
    z.object({
      step_id: id,
      party_id: id,
      name: z.string(),
      due_on: date,
      early: opportunitySourceSchema.nullable(),
      research_only: z.boolean(),
    }),
  ),
  replies: z.array(z.object({ id, name: z.string(), on: date, href: opportunityRecordHref })),
  prepared: z.array(z.object({ id, name: z.string(), href: opportunityRecordHref })),
  unavailable: z.array(z.enum(["practices", "check_ins", "follow_ups", "replies", "prepared"])),
});
const opportunityProfileSchema = z.object({
  practice: opportunityPracticeSchema,
  insight: z.unknown().optional().transform(decodeRecordInsight),
  outreach_restriction: z.string().nullable().default(null),
  warm_paths: z.array(
    z.object({
      id,
      name: z.string(),
      state: z.enum(["unconfirmed", "offered", "confirmed"]),
      href: opportunityRecordHref,
    }),
  ),
  referral_gaps: z.array(z.string()),
  review_sources: z
    .array(
      z.discriminatedUnion("kind", [
        z.object({
          id,
          kind: z.literal("qualification"),
          on: date,
          label: z.string(),
          activity_revision: z.string(),
          detail: z.string().nullable().default(null),
          href: opportunityRecordHref.optional(),
        }),
        z.object({
          id,
          kind: z.literal("trial"),
          on: date,
          label: z.string(),
          timing_sources: z.array(
            opportunityEvidenceSchema
              .pick({ id: true, label: true, on: true, href: true })
              .extend({ band: z.enum(["confirmed", "possible"]) }),
          ),
        }),
      ]),
    )
    .default([]),
  brief: z.object({
    name: z.string(),
    why_now: z.string(),
    support: z.array(opportunitySourceSchema.extend({ text: z.string() })),
    unknowns: z.array(z.string()),
    next_step: z.string(),
  }),
});
const opportunityOutcomesSchema: z.ZodType<OpportunityOutcomes> = z.object({
  from: date,
  through: date,
  counts: z.object({
    response: z.number(),
    qualified: z.number(),
    signed: z.number(),
    won: z.number(),
    lost: z.number(),
    collected: z.number(),
  }),
  received_cents: z.number(),
  items: z.array(
    z.object({
      id,
      kind: z.enum(["response", "qualified", "signed", "won", "lost", "collected"]),
      on: date,
      name: z.string(),
      href: opportunityRecordHref,
      cents: z.number(),
      origins: z.array(
        opportunitySourceSchema.extend({
          id: z.string(),
          channel: z.string().nullable(),
          introducer: z.string().nullable(),
          offer: z.union([z.literal("Consultation"), opportunityDeliverableName]).nullable(),
          timing: opportunityTimingBand.nullable(),
        }),
      ),
      recorded_sources: z.array(z.object({ label: z.string(), detail: z.string().nullable() })).default([]),
    }),
  ),
  trial: z.object({
    deliverable: z.object({ delivered: z.number(), replies: z.number() }),
    consultation: z.object({ delivered: z.number(), replies: z.number() }),
    unknown_replies: z.number(),
  }),
});

const opportunityMessage = z.object({ subject: z.string(), body: z.string() });
const comparisonSchema = z.object({
  revision: z.number().nullable(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  draft: opportunityMessage.nullable(),
  consultation: opportunityMessage,
  offer: opportunityMessage,
  preview: z.object({
    name: z.string(),
    rows: z.array(
      z.object({
        label: z.string(),
        value: z.union([z.string(), z.number()]),
        source: z.object({ href: z.string(), label: z.string(), on: z.string() }).nullable(),
      }),
    ),
    calculation: z.object({ label: z.string(), value: z.number() }).nullable(),
  }),
});

export const timingLabel = {
  confirmed: "Confirmed timing",
  possible: "Possible timing",
  unknown: "Timing unknown",
} as const;
export const contactLabel = {
  reachable: "Reachable",
  research: "Research needed",
  do_not_contact: "Do not contact",
} as const;

export function createOpportunityClient(request: SessionRequest = sessionRequest) {
  async function send(path: string, init: RequestInit) {
    const response = await request(`/api/engine${path}`, init);
    if (response.ok) return response;
    const failure = leadErrorCode.safeParse(await response.json().catch(() => null)).data?.error;
    if (response.status === 409) throw new Error("This record changed. Open the latest version and review it again.");
    if (response.status === 422 && failure === "lead_not_linkable")
      throw new Error("This lead’s current restrictions prevent outreach.");
    throw new Error("This opportunity information is unavailable.");
  }
  async function read<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal) {
    return schema.parse(await (await send(path, { signal })).json());
  }
  async function post(path: string, fields: object) {
    return send(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idempotency_key: crypto.randomUUID(), ...fields }),
    });
  }
  const profilePath = (id: string) => `/opportunities/profile/${encodeURIComponent(id)}`;
  const periodPath = (path: string, from: string, through: string) =>
    `${path}?${new URLSearchParams({ from, through })}`;
  return {
    week: (signal: AbortSignal) => read("/opportunities/week", opportunityWeekSchema, signal),
    profile: (id: string, signal: AbortSignal) => read(profilePath(id), opportunityProfileSchema, signal),
    comparison: (id: string, deliverable: DeliverableName, signal: AbortSignal) =>
      read(`${profilePath(id)}/comparison?${new URLSearchParams({ deliverable })}`, comparisonSchema, signal),
    fileDeliverable: async (id: string, deliverable: DeliverableName, sha256: string) =>
      z
        .object({ href: z.string().regex(/^\/api\/engine\/documents\/[a-f0-9-]+$/) })
        .parse(await (await post(`${profilePath(id)}/deliverable`, { deliverable, sha256 })).json()),
    saveComparison: (
      id: string,
      input: { deliverable: DeliverableName; seen_revision: number | null; subject: string; body: string },
    ) => post(`${profilePath(id)}/comparison`, input),
    reviewActivity: (id: string, input: ReviewActivityInput) => post(`${profilePath(id)}/reviews`, input),
    outcomes: (from: string, through: string, signal: AbortSignal) =>
      read(periodPath("/opportunities/outcomes", from, through), opportunityOutcomesSchema, signal),
    lesson: (id: string, from: string, through: string, signal: AbortSignal) =>
      read(
        periodPath(`/opportunities/outcomes/${encodeURIComponent(id)}/lesson`, from, through),
        z.object({ revision: z.object({ title: z.string(), notes: z.string() }) }),
        signal,
      ),
    saveLesson: async (id: string, from: string, through: string) =>
      z
        .object({ href: z.string() })
        .parse(
          await (await post(`/opportunities/outcomes/${encodeURIComponent(id)}/lesson`, { from, through })).json(),
        ),
    reviewWeek: (row: OpportunityPractice, week_of: string) =>
      row.review?.id && row.review.own
        ? post(`/weekly-reviews/${row.review.id}/remove`, { seen_change_id: row.review.version })
        : post("/weekly-reviews", { party_id: row.id, week_of, seen_change_id: row.review?.version ?? 0 }),
  };
}

export type OpportunityClient = ReturnType<typeof createOpportunityClient>;
