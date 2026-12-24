import { z } from "zod";
import { PARTNERS } from "../../../../shared/directory.ts";
import {
  type Action,
  type CommandReceipt,
  commands,
  contexts,
  type Decision,
  type Evidence,
  type EvidenceId,
  type Fact,
  type Named,
  plainRefusals,
  precisions,
  type RelationshipRefusal,
  recordEvidenceKinds,
  type Subject,
  services,
  trusts,
  views,
} from "../../../../shared/relationships-core-wire.ts";
import { type Origin, originKinds } from "../../../../shared/relationships-origin-wire.ts";
import {
  type ContactEvidence,
  contactDirections,
  contactKinds,
  type RecordBody,
} from "../../../../shared/relationships-record-wire.ts";
import {
  type Candidate,
  type SeatBookQuery,
  type SeatRow,
  seatStates,
  type TeamBody,
  type TeamBook,
} from "../../../../shared/relationships-team-wire.ts";

// Zod probes dynamic code support when compiling object schemas unless jitless is set.
z.config({ jitless: true });

export const recordId = z.guid();
const day = z.iso.date();
const partner = z.enum(PARTNERS);
const service = z.enum(services);
const version = z.string().regex(/^[0-9a-f]{64}$/);
const count = z.int().nonnegative();
const named = z.object({ id: recordId, name: z.string() }) satisfies z.ZodType<Named>;

export const subject = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("party"), id: recordId, context: z.enum(contexts).exclude(["deal"]) }),
  z.strictObject({ kind: z.literal("deal"), id: recordId, service: service.optional() }),
]) satisfies z.ZodType<Subject>;

const evidenceId = z.union([
  z.templateLiteral([z.enum(recordEvidenceKinds), ":", recordId]),
  z.templateLiteral(["seat:", recordId, ":", service]),
]) satisfies z.ZodType<EvidenceId>;
const dated = {
  id: evidenceId,
  on: day.nullable(),
  precision: z.enum(precisions),
  trust: z.enum(trusts),
  partner: partner.nullable(),
};
const fact = z.object({ ...dated, text: z.string() }) satisfies z.ZodType<Fact>;
const action = z.object({
  command: z.enum(commands),
  label: z.string(),
  blocked: z.string().nullable(),
}) satisfies z.ZodType<Action>;

const decisionFields = {
  view: z.enum(views),
  subject,
  headline: z.string(),
  reason: z.string(),
  limit: z.string().nullable(),
  facts: z.array(fact),
  actions: z.array(action),
  version,
};

export const evidence = z.object({
  ...dated,
  sentence: z.string(),
  provenance: z.string(),
  disagreement: z.string().nullable(),
  corrections: z.array(action),
}) satisfies z.ZodType<Evidence>;

export const commandReceipt = z.object({
  version,
  replayed: z.literal(true).optional(),
}) satisfies z.ZodType<CommandReceipt>;

const hint = z.string().optional();
export const refusal = z.discriminatedUnion("error", [
  z.object({ error: z.enum(plainRefusals), hint }),
  z.object({ error: z.literal("version_conflict"), current_version: version, hint }),
  z.object({ error: z.literal("provider_ineligible"), party_id: recordId, hint }),
]) satisfies z.ZodType<RelationshipRefusal>;

const seatRow = z.object({
  deal: named,
  service,
  owner: partner.nullable(),
  client: named.nullable(),
  market: named.nullable(),
  state: z.enum(seatStates),
  due_on: day.nullable(),
  steps: count,
  provider: named.nullable(),
}) satisfies z.ZodType<SeatRow>;

export const seatBookQuery = z.strictObject({
  view: z.literal("team"),
  mode: z.literal("seats"),
  q: z.string().trim().min(1).optional(),
  kind: service.optional(),
  owner: partner.optional(),
  cursor: z.string().min(1).optional(),
}) satisfies z.ZodType<SeatBookQuery>;

export const teamBook = z.object({
  view: z.literal("team"),
  mode: z.literal("seats"),
  groups: z.array(z.object({ state: z.enum(seatStates), count, rows: z.array(seatRow) })),
  total: count,
  next_cursor: z.string().nullable(),
}) satisfies z.ZodType<TeamBook>;

const candidate = z.object({
  ...named.shape,
  firms: z.array(named),
  facts: z.array(fact),
  missing: z.array(z.string()),
}) satisfies z.ZodType<Candidate>;
const team = {
  seat: seatRow.nullable(),
  seats: z.array(seatRow),
  roster: z.array(z.object({ ...named.shape, role: z.string(), role_label: z.string(), firms: z.array(named) })),
};
export const teamDecision = z.object({
  ...decisionFields,
  body: z.object({
    ...team,
    offers: z.array(
      z.object({
        id: recordId,
        offered_on: day,
        offered_by: partner,
        names: z.array(z.object({ ...named.shape, firm: named.nullable() })),
      }),
    ),
    candidates: z
      .object({
        people: count,
        known_firms: count,
        uncertain: count,
        shown: z.array(candidate).max(3),
        rest: z.array(candidate),
        check_first: z.array(candidate),
      })
      .nullable(),
  }),
}) satisfies z.ZodType<Decision<TeamBody>>;

const origin = z.object({
  deal: named,
  client: named.nullable(),
  kind: z.enum(originKinds),
  source: named.nullable(),
  introduction_id: recordId.nullable(),
  suggestions: z.array(z.object({ source: named, introduction_id: recordId.nullable(), fact })),
  has_earlier_deal: z.boolean(),
  version,
}) satisfies z.ZodType<Origin>;
const contact = (
  z.object({
    id: evidenceId,
    kind: z.enum(contactKinds),
    on: day,
    direction: z.enum(contactDirections),
    partner,
    count: z.int().positive(),
  }) satisfies z.ZodType<ContactEvidence>
).nullable();
export const recordDecision = z.object({
  ...decisionFields,
  body: z.discriminatedUnion("context", [
    z.object({
      context: z.literal("client"),
      how_found: z.string().nullable(),
      referred_by: named.nullable(),
      origin: origin.nullable(),
      seat: seatRow.nullable(),
      earlier_choices: z.array(z.object({ service, provider: named, deal: named })),
      contact,
    }),
    z.object({
      context: z.literal("vendor"),
      level: z.int().nullable(),
      owner: partner.nullable(),
      credit: z.object({ credited: count, to_confirm: count }),
      contact,
    }),
    z.object({ context: z.literal("lead"), holder: partner.nullable(), contact }),
    z.object({ context: z.literal("deal"), origin, ...team }),
  ]),
}) satisfies z.ZodType<Decision<RecordBody>>;
