import { z } from "zod";
import { PARTNERS } from "../../../../shared/directory.ts";
import {
  WEEKLY_COPY_STATES,
  WEEKLY_COVERAGE_STATUSES,
  WEEKLY_EXCERPT_STATUSES,
  WEEKLY_INPUT_KINDS,
  WEEKLY_INPUT_PROGRESS,
  WEEKLY_INPUT_STATUSES,
  type WeeklyCallSnapshot,
  type WeeklyExcerptDecision,
  type WeeklyPrepared,
} from "../../../../shared/weekly-call-wire.ts";
import {
  WEEKLY_CLIENT_ROLES,
  WEEKLY_SOURCE_KINDS,
  WEEKLY_VENDOR_ROLES,
  type WeeklyFact,
} from "../../../../shared/weekly-update-wire.ts";

const uuid = z.uuid();
const revision = z.int().positive();
const offset = z.int().nonnegative();
const day = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const partner = z.enum(PARTNERS);
const slug = z.string().regex(/^[a-z][a-z0-9_]*$/u);
const source = z.strictObject({
  kind: z.enum(WEEKLY_SOURCE_KINDS),
  id: z.guid(),
  revision: z.string().regex(/^\S{1,128}$/u),
});

const weeklyFact = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("tour"), source, status: z.enum(["scheduled", "completed", "cancelled"]), on: day }),
  z.strictObject({
    kind: z.literal("offer"),
    source,
    status: z.enum(["open", "countered", "accepted", "rejected", "withdrawn"]),
  }),
  z.strictObject({ kind: z.literal("phase"), source, phase: slug }),
  z.strictObject({
    kind: z.literal("document"),
    source,
    document_kind: slug,
    status: z.enum(["added", "replaced", "withdrawn"]),
  }),
  z.strictObject({ kind: z.literal("schedule"), source, date_kind: slug, on: day }),
  z.strictObject({
    kind: z.literal("request"),
    source,
    role: z.enum([...WEEKLY_CLIENT_ROLES, ...WEEKLY_VENDOR_ROLES]),
    party_id: z.guid(),
    due_on: day.nullable(),
  }),
]) satisfies z.ZodType<WeeklyFact>;

const decided = { idempotency_key: uuid, revision };
export const weeklyExcerptDecision = z.discriminatedUnion("decision", [
  z.strictObject({ ...decided, decision: z.literal("confirm"), deal_id: uuid }),
  z.strictObject({ ...decided, decision: z.literal("correct"), deal_id: uuid }),
  z.strictObject({ ...decided, decision: z.literal("split"), at: z.int().positive() }),
  z.strictObject({ ...decided, decision: z.literal("exclude") }),
]) satisfies z.ZodType<WeeklyExcerptDecision>;

const copy = z.strictObject({
  update_id: uuid,
  audience: z.enum(["client", "vendor"]),
  role: z.string().min(1),
  recipient_name: z.string().min(1),
  address: z.string().min(1),
  turn_id: uuid.nullable(),
  conversation_id: uuid.nullable(),
  state: z.enum(WEEKLY_COPY_STATES),
  revision,
});

export const weeklyCallSnapshot = z.strictObject({
  viewer: partner,
  call: z.strictObject({
    id: uuid,
    week_of: day,
    opened_by: partner,
    started_at: instant,
    ended_at: instant.nullable(),
    window_start: instant.nullable(),
    revision,
    prepared_revision: revision.nullable(),
  }),
  roster: z.array(
    z.strictObject({
      id: uuid,
      name: z.string().min(1),
      owner: partner.nullable(),
      phase: z.string().min(1),
      scope: z.enum(["local", "national_account"]),
      account_name: z.string().nullable(),
      active: z.boolean(),
      next_step: z.string().nullable(),
      due_on: day.nullable(),
      notes: z.array(z.strictObject({ id: uuid, by: partner.nullable(), at: instant, text: z.string() })),
      evidence_revision: revision,
    }),
  ),
  inputs: z.array(
    z.strictObject({
      id: uuid,
      source_kind: z.enum(WEEKLY_INPUT_KINDS),
      status: z.enum(WEEKLY_INPUT_STATUSES),
      progress: z.enum(WEEKLY_INPUT_PROGRESS),
      consented_by: partner,
      expires_at: instant,
      failure: z.string().nullable(),
    }),
  ),
  excerpts: z.array(
    z.strictObject({
      id: uuid,
      input_id: uuid,
      start_offset: offset,
      end_offset: z.int().positive(),
      start_ms: offset.nullable(),
      end_ms: z.int().positive().nullable(),
      text: z.string().min(1).nullable(),
      status: z.enum(WEEKLY_EXCERPT_STATUSES),
      proposed_deal_id: uuid.nullable(),
      deal_id: uuid.nullable(),
      decided_by: partner.nullable(),
      revision,
    }),
  ),
  coverage: z.array(
    z.strictObject({
      deal_id: uuid,
      status: z.enum(WEEKLY_COVERAGE_STATUSES),
      discussed: z.boolean(),
      preparation: z.strictObject({ candidate_facts: z.array(weeklyFact), copies: z.array(copy) }).nullable(),
    }),
  ),
}) satisfies z.ZodType<WeeklyCallSnapshot>;

const preparedCoverage = z.object({
  deal_id: uuid,
  evidence_revision: revision,
  state: z.enum(["changed", "quiet", "check_sources", "unavailable"]),
  changes: offset,
  needs_owner: z.boolean(),
});

export const weeklyPrepared = z.object({
  call_id: uuid,
  revision,
  coverage: z.array(preparedCoverage).optional(),
  preparation: z.array(
    z.object({
      deal_id: uuid,
      complete: z.boolean().optional(),
      evidence: z
        .array(source.extend({ state: z.enum(["added", "changed", "current", "withdrawn", "contradicted"]) }))
        .optional(),
      copies: z.array(
        z.object({
          update_id: uuid,
          contact_id: z.guid(),
          revision,
          turn_id: uuid.nullable(),
          state: z.enum(["current", "stale"]),
        }),
      ),
    }),
  ),
}) satisfies z.ZodType<WeeklyPrepared>;
