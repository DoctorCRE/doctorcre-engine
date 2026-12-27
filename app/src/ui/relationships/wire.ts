import { z } from "zod";
import { STEP_REPEAT_CADENCES, type StepRead } from "../../../../shared/deals.ts";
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
  partyRoles,
  plainRefusals,
  precisions,
  type RelationshipRefusal,
  recordEvidenceKinds,
  type Subject,
  services,
  trusts,
  views,
} from "../../../../shared/relationships-core-wire.ts";
import {
  type CoverageBook,
  type CoverageBookQuery,
  coverageStatuses,
  type OriginReviewPage,
} from "../../../../shared/relationships-coverage-wire.ts";
import {
  type ActiveAsk,
  type ActivePermission,
  type AskReceipt,
  type AskResponseReceipt,
  askBases,
  askResponses,
  type Connector,
  type FirmSummary,
  type IntroBody,
  type IntroBook,
  type IntroBookQuery,
  introStates,
  permissionChannels,
  type RouteOption,
} from "../../../../shared/relationships-intro-wire.ts";
import { type Origin, originKinds } from "../../../../shared/relationships-origin-wire.ts";
import {
  type ContactEvidence,
  contactDirections,
  contactKinds,
  type LeadRouteSummary,
  type RecordBody,
} from "../../../../shared/relationships-record-wire.ts";
import {
  briefKinds,
  type LineageNode,
  milestones,
  type RefBody,
  type RefBook,
  type RefBookQuery,
  replyKinds,
  stripLength,
  stripMarks,
} from "../../../../shared/relationships-ref-wire.ts";
import { type Claim, introductionMakers, type ReviewPage } from "../../../../shared/relationships-review-wire.ts";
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

const partyContext = z.enum(contexts).exclude(["deal"]);
export const subject = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("party"), id: recordId, context: partyContext }),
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
  z.object({ error: z.literal("ask_already_open"), ask_id: recordId, hint }),
  z.object({ error: z.literal("open_step_exists"), next_step_id: recordId, hint }),
]) satisfies z.ZodType<RelationshipRefusal>;

const seatRow = z.object({
  deal: named,
  service,
  owner: partner.nullable(),
  client: named.nullable(),
  market: named.nullable(),
  imported_place: z.string().nullable().optional(),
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
const basis = z.enum(askBases);
const leadRoute = z.object({
  sentence: z.string(),
  limit: z.string().nullable(),
  connector: named.nullable(),
  basis: basis.exclude(["roster"]).nullable(),
  partner,
  routes: z.int().positive(),
}) satisfies z.ZodType<LeadRouteSummary>;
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
    z.object({
      context: z.literal("lead"),
      holder: partner.nullable(),
      // An Engine released before Introductions sends no route.
      route: leadRoute.nullable().default(null),
      contact,
    }),
    z.object({ context: z.literal("deal"), origin, ...team }),
  ]),
}) satisfies z.ZodType<Decision<RecordBody>>;

const firmSummary = z.object({
  people: count,
  known_firms: count,
  uncertain: count,
}) satisfies z.ZodType<FirmSummary>;

/** One next step, from its own route beside these. */
export const stepRead = z.object({
  id: recordId,
  what: z.string(),
  party: named.nullable(),
  due: day.nullable(),
  status: z.enum(["open", "done", "cancelled", "expired"]),
  cadence: z.enum(STEP_REPEAT_CADENCES).nullable(),
  change_id: count,
}) satisfies z.ZodType<StepRead>;

export const introBookQuery = z.strictObject({
  view: z.literal("intro"),
  mode: z.literal("targets"),
  q: z.string().trim().min(1).optional(),
  kind: z.enum(partyRoles).optional(),
  owner: partner.optional(),
  cursor: z.string().min(1).optional(),
}) satisfies z.ZodType<IntroBookQuery>;

export const introBook = z.object({
  view: z.literal("intro"),
  mode: z.literal("targets"),
  groups: z.array(
    z.object({
      state: z.enum(introStates),
      count,
      rows: z.array(
        z.object({
          target: named,
          kind: z.enum(partyRoles),
          owner: partner.nullable(),
          state: z.enum(introStates),
          sentence: z.string(),
          firms: firmSummary,
        }),
      ),
    }),
  ),
  total: count,
  next_cursor: z.string().nullable(),
}) satisfies z.ZodType<IntroBook>;

const activeAsk = z.object({
  id: recordId,
  connector: named,
  target: named,
  basis,
  requested_by: partner,
  assigned_to: partner,
  asked_on: day,
  next_step_id: recordId,
  can_answer: z.boolean(),
  version,
}) satisfies z.ZodType<ActiveAsk>;
const activePermission = z.object({
  id: recordId,
  connector: named,
  target: named,
  granted_to: partner,
  channel: z.enum(permissionChannels),
  granted_on: day,
  expires_on: day,
  can_end: z.boolean(),
  version,
}) satisfies z.ZodType<ActivePermission>;
const connector = z.object({
  connector: named,
  firms: z.array(named),
  facts: z.array(fact),
  limit: z.string().nullable(),
  handoff: z.object({
    assigned_to: z.object({ user_id: recordId, partner }),
    basis,
    party_link_id: recordId.nullable(),
    label: z.string(),
    blocked: z.string().nullable(),
    version,
  }),
  open_ask: activeAsk.nullable(),
  last_answer: z.object({ ask_id: recordId, response: z.enum(askResponses), on: day, partner }).nullable(),
}) satisfies z.ZodType<Connector>;
const routeOption = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("direct"),
    partner,
    facts: z.array(fact),
    limit: z.string().nullable(),
    first_sentence: z.string(),
  }),
  z.object({
    ...connector.shape,
    kind: z.literal("connector"),
    offered_to: partner.nullable(),
    permission: activePermission.nullable(),
    first_sentence: z.string(),
  }),
]) satisfies z.ZodType<RouteOption>;
export const introDecision = z.object({
  ...decisionFields,
  body: z.object({
    target: z.object({ ...named.shape, firms: z.array(named), owner: partner.nullable() }),
    firms: firmSummary,
    shown: z.array(routeOption).max(3),
    rest: z.array(routeOption),
    someone_to_ask: z.array(connector),
    open_asks: z.array(activeAsk),
    permissions: z.array(activePermission),
  }),
}) satisfies z.ZodType<Decision<IntroBody>>;

export const askReceipt = z.object({
  ...commandReceipt.shape,
  ask_id: recordId,
  next_step_id: recordId,
}) satisfies z.ZodType<AskReceipt>;
export const askResponseReceipt = z.object({
  ...commandReceipt.shape,
  permission_id: recordId.optional(),
}) satisfies z.ZodType<AskResponseReceipt>;

const claim = z.object({
  id: recordId,
  activity_id: recordId,
  vendor: named,
  introduced_party: named,
  made_by: z.enum(introductionMakers),
  deal: named.nullable(),
  quote: z.string(),
  on: day.nullable(),
  mailbox_partner: partner,
  facts: z.array(fact),
  version,
}) satisfies z.ZodType<Claim>;
export const reviewPage = z.object({
  mode: z.literal("claims"),
  item: claim.nullable(),
  remaining: count,
  next_cursor: z.string().nullable(),
}) satisfies z.ZodType<ReviewPage>;

export const refBookQuery = z.strictObject({
  view: z.literal("ref"),
  mode: z.literal("sources"),
  q: z.string().trim().min(1).optional(),
  kind: partyContext.optional(),
  owner: partner.optional(),
  cursor: z.string().min(1).optional(),
  include_contacts: z.literal("1").optional(),
}) satisfies z.ZodType<RefBookQuery>;

const sourceStanding = {
  owner: partner.nullable(),
  level: z.int().nullable(),
  off_system: z.boolean(),
  counts: z.object({ offered: count, chosen: count, referred: count, to_confirm: count }),
};
export const refBook = z.object({
  view: z.literal("ref"),
  mode: z.literal("sources"),
  groups: z.array(
    z.object({
      kind: partyContext,
      count,
      rows: z.array(
        z.object({
          ...sourceStanding,
          party: named,
          kind: partyContext,
          last_referral_on: day.nullable(),
          last_contact_on: day.nullable(),
          sentence: z.string(),
        }),
      ),
    }),
  ),
  total: count,
  next_cursor: z.string().nullable(),
}) satisfies z.ZodType<RefBook>;

const lineageNode: z.ZodType<LineageNode> = z.object({
  party: named,
  repeated: z.boolean(),
  deals: z.array(z.object({ ...named.shape, client: named.nullable() })),
  get children() {
    return z.array(lineageNode);
  },
});
const thanked = z.literal("thanked");
const milestone = z.enum(milestones);
const reply = z.enum(replyKinds);
const saved = { id: recordId, happened_on: day, partner: partner.nullable() };
export const refDecision = z.object({
  ...decisionFields,
  body: z.object({
    source: z.object({ ...named.shape, ...sourceStanding, firms: z.array(named) }),
    strip: z
      .array(
        z.object({
          month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
          marks: z.array(z.enum(stripMarks)),
          summary: z.string(),
        }),
      )
      .length(stripLength),
    lineage: z.object({ root: lineageNode, credited_deals: count }),
    contact,
    brief: z.object({
      lines: z
        .array(
          z.object({
            kind: z.enum(briefKinds),
            text: z.string(),
            fact,
            chips: z.array(
              z.object({
                label: z.string(),
                outcome: z.discriminatedUnion("kind", [
                  z.object({ kind: thanked, deal_id: recordId, milestone }),
                  z.object({ kind: reply, about_party_id: recordId }),
                ]),
              }),
            ),
          }),
        )
        .max(3),
      off_system: z.boolean(),
    }),
    outcomes: z.array(
      z.discriminatedUnion("kind", [
        z.object({ ...saved, kind: thanked, deal: named, milestone }),
        z.object({ ...saved, kind: reply, about: named }),
      ]),
    ),
    outcome_version: version,
    off_system_version: version.nullable(),
  }),
}) satisfies z.ZodType<Decision<RefBody>>;

export const coverageBookQuery = z.strictObject({
  view: z.literal("team"),
  mode: z.literal("coverage"),
  q: z.string().trim().min(1).optional(),
  kind: service.optional(),
  owner: partner.optional(),
  exclude_people: z.array(recordId).optional(),
  exclude_firms: z.array(recordId).optional(),
  cursor: z.string().min(1).optional(),
}) satisfies z.ZodType<CoverageBookQuery>;

export const coverageBook = z.object({
  view: z.literal("team"),
  mode: z.literal("coverage"),
  firms: z.array(
    z.object({
      firm: named,
      seats_dependent: count,
      seats_lost_if_excluded: count,
      deals_dependent: count.optional(),
      deals_lost_if_excluded: count.optional(),
    }),
  ),
  impact: z.object({
    lost: count,
    already_empty: count,
    deals: z.array(
      z.object({
        deal: named,
        service,
        client: named.nullable(),
        market: named.nullable(),
        imported_place: z.string().nullable().optional(),
        due_on: day.nullable(),
        status: z.enum(coverageStatuses),
      }),
    ),
  }),
  total: count,
  next_cursor: z.string().nullable(),
}) satisfies z.ZodType<CoverageBook>;

export const originReviewPage = z.object({
  mode: z.literal("origins"),
  item: z.object({ deal: named, client: named.nullable(), origin, facts: z.array(fact) }).nullable(),
  remaining: count,
  answered: count,
  resolved: count,
  total: count,
  next_cursor: z.string().nullable(),
}) satisfies z.ZodType<OriginReviewPage>;
