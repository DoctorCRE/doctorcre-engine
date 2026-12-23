import { z } from "zod";
import {
  DOC_CHILD_JOB_STATES,
  type DocChildJob,
  type DocConversationDetail,
  type DocConversationList,
  type DocTurn,
} from "../../../shared/doc.ts";
import type { DocumentExtraction } from "../../../shared/documents.ts";
import { dealSkill, dealSkillSession, tourAskContext } from "./deal-overview-side.ts";
import { conversation } from "./doc-chat-list.tsx";
import { debriefProposal, debriefReceipt, reviewedBroker } from "./doc-debrief.tsx";
import { docEmailDraft, emailField, emailValues } from "./doc-email-card.tsx";
import { type DocChoice, docChoices, docProvider, waitingMessage } from "./doc-link.ts";
import { approvalScope } from "./doc-link-settings.tsx";
import { docVisuals } from "./doc-visuals.tsx";
import { readDraftProvenance } from "./home/draft-edits.ts";
import { isWellFormedUtf16 } from "./home/email-quote.ts";
import type { vendorOutreachSession } from "./vendor-relationship.ts";

// The app's Content Security Policy blocks dynamic code evaluation.
z.config({ jitless: true });

export const recordRef = z.object({
  kind: z.enum(["deal", "lead", "client", "email"]),
  id: z.guid(),
});
export const dealRef = recordRef.extend({ kind: z.literal("deal") });
export const dealFollowUp = dealRef.extend({ workflow: z.literal("deal_follow_up") });
export const emailReply = recordRef.extend({ kind: z.literal("email"), workflow: z.literal("email_reply") });
export const emailFiling = emailReply.extend({ workflow: z.literal("email_filing"), proposal_id: z.guid() });
const contactRef = recordRef.extend({ kind: z.literal("contact") });
const filingRef = recordRef.extend({ kind: z.literal("filing_review") });
const attentionRef = recordRef.extend({ kind: z.literal("attention_item") });
const vendorRef = recordRef.extend({ kind: z.literal("vendor") });
const corporateVendorRef = recordRef.extend({ kind: z.literal("corporate_vendor") });
const meetingRef = recordRef.extend({ kind: z.literal("meeting") });
const documentRef = recordRef.extend({ kind: z.literal("document") });
const radarItemRef = recordRef.extend({ kind: z.literal("territory_radar_item") });
const knowledgeRef = recordRef.extend({ kind: z.enum(["knowledge", "knowledge_source"]) });
const ontologyRef = z.object({ kind: z.literal("ontology"), id: z.string() });
const ontologyDefinition = z.object({
  release_key: z.string(),
  kind: z.enum(["concept", "relationship", "metric"]),
  key: z.string(),
  version: z.int().positive(),
});
export const ontologyReadback = z.object({
  definition: ontologyDefinition.extend({ label: z.string(), definition: z.string() }),
});
const pickerRecord = z.object({
  ref: recordRef.extend({ kind: z.enum(["deal", "lead", "client"]), id: z.guid().toLowerCase() }),
  label: z.string(),
  city: z.string().nullable(),
  phase: z.string().nullish(),
  owner: z.string().nullish(),
});
export const pickerResponse = z.object({ records: z.array(pickerRecord) });
const comparison = z.object({
  kind: z.literal("comparison"),
  records: z.tuple([pickerRecord.shape.ref, pickerRecord.shape.ref]),
});
export const recordContext = z.union([
  dealFollowUp,
  emailReply,
  emailFiling,
  comparison,
  tourAskContext,
  recordRef.strict(),
]);
const filedDocument = z.object({
  document_id: z.guid(),
  extraction_id: z.guid().nullable(),
  name: z.string(),
});
const skillContext = recordRef.extend({ skill: z.string(), documents: z.array(filedDocument).optional() });
export const vendorOutreach = z.object({
  kind: z.literal("vendor"),
  id: z.guid(),
  skill: z.literal("vendor_outreach"),
});
const leadOutreach = z.object({ kind: z.literal("lead"), id: z.guid(), skill: z.literal("lead_outreach") });
export const leadOutreachSession = z.object({
  skill: leadOutreach.shape.skill,
  title: z.string(),
  record: z.object({ ref: leadOutreach.omit({ skill: true }), label: z.string() }),
  conversation_id: z.guid().nullable(),
});
export const emailSkill = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("deal"), id: z.guid(), skill: z.literal("requirement_email") }),
  leadOutreach,
  vendorOutreach,
]);
const outreachContext = z.union([leadOutreach, vendorOutreach]);
export const docDealSkill = z.enum([...dealSkill.options, "presentation"]);
export const docDealSkillSession = dealSkillSession.extend({ skill: docDealSkill });

export type RecordSkillSession =
  | z.infer<typeof leadOutreachSession>
  | z.infer<typeof vendorOutreachSession>
  | z.infer<typeof docDealSkillSession>;
export type VendorOutreachSession = z.infer<typeof vendorOutreachSession>;

const emailRevisionContext = emailSkill.and(
  z.object({
    email_revision: z.object({
      draft_id: z.guid(),
      version: z.int().positive(),
      fields: z.array(emailField).min(1),
    }),
  }),
);
export const documentSkill = z.discriminatedUnion("kind", [
  skillContext.omit({ documents: true }).extend({
    kind: z.literal("deal"),
    skill: docDealSkill,
  }),
  skillContext.omit({ documents: true }).extend({ kind: z.literal("lead"), skill: z.literal("lead_outreach") }),
]);
export const recordSkillContext = z.union([outreachContext, documentSkill]);
export const linkedRecordRef = z.union([dealRef, recordRef.extend({ kind: z.enum(["lead", "client"]) }), vendorRef]);

export const filedReceipt = filedDocument.omit({ extraction_id: true }).extend({
  deal_id: z.guid().optional(),
  lead_id: z.guid().optional(),
});
const filedText = filedDocument.omit({ name: true }).extend({
  pages: z.array(z.string()),
}) satisfies z.ZodType<Pick<DocumentExtraction, "document_id" | "extraction_id" | "pages">>;
export const displayedFiledText = filedText.transform((text) => ({
  ...text,
  pages: text.pages.map((page, index) => ({ number: index + 1, text: page })),
}));
export type FiledDocument = z.infer<typeof filedDocument>;
export type DocumentSkill = z.infer<typeof documentSkill>;

const draftRef = z.object({ kind: z.literal("reply_draft"), id: z.guid() });
const draftVersion = z.int().positive();
export const draftRequest = draftRef.extend({ version: draftVersion });
const draftContext = draftRequest.extend({ activity_id: z.guid(), mailbox_user_id: z.guid() });
const source = z.object({
  ref: z.union([
    recordRef,
    draftRef,
    knowledgeRef,
    radarItemRef,
    filingRef,
    attentionRef,
    contactRef,
    vendorRef,
    corporateVendorRef,
    documentRef,
    meetingRef,
    ontologyRef,
  ]),
  label: z.string(),
  href: z.string(),
  definition: ontologyDefinition.optional(),
  city: z.string().nullable().optional(),
  deal_count: z.int().nonnegative().optional(),
  phase: z.string().nullish(),
  owner: z.string().nullish(),
  version: draftVersion.optional(),
  happened_at: z.iso.datetime({ offset: true }).optional(),
  filing_state: z.enum(["no_pending_review", "dismissed", "accepted", "superseded"]).optional(),
});
export const emailQuoteAsk = z.strictObject({
  kind: z.literal("email"),
  id: z.guid().transform((value) => value.toLowerCase()),
  quote: z
    .string()
    .refine(
      (value) =>
        value.trim().length > 0 && [...value].length <= 4000 && !value.includes("\0") && isWellFormedUtf16(value),
    ),
  deal_id: z
    .guid()
    .transform((value) => value.toLowerCase())
    .optional(),
});
const emailQuoteSource = source.extend({
  ref: recordRef.extend({ kind: z.literal("email") }),
  sender: z.string(),
  happened_at: z.iso.datetime({ offset: true }),
});
const projectedEmailQuote = emailQuoteAsk.extend({ source: emailQuoteSource });
const unavailableEmailQuote = z.strictObject({ kind: z.literal("email"), unavailable: z.literal(true) });
export type EmailQuoteAsk = z.infer<typeof emailQuoteAsk>;

export const noteFields = z.object({ text: z.string() });
export const stepFields = z.object({ what: z.string(), due_on: z.iso.date().nullable() });
export const replyFields = z.object({ subject: z.string(), body: z.string() });
const revisionFields = replyFields.partial();
export const attribution = { rewrite_id: z.guid().nullish() };
const revisionTarget = source.extend({ ref: draftRef, version: draftVersion });
export const preferenceProposal = z.object({
  kind: z.literal("preference"),
  key: z.string(),
  label: z.string(),
  scope: z.enum(["personal", "team"]),
  value: z.string().nullable(),
  value_label: z.string(),
});
const preferenceEdits = z.strictObject({});
const planLineId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const planLineIdField = z.object({ line_id: planLineId });
export const planTarget = z.union([z.strictObject(planLineIdField.shape), source.extend({ ref: dealRef })]);
export const dateKind = z.enum([
  "loi_expiry",
  "option_notice",
  "lease_commencement",
  "rent_start",
  "lease_end",
  "due_diligence",
  "phase_effective_date",
  "other",
]);
const planDealFields = z.object({
  name: z.string(),
  owner: z.string(),
  phase: z.string(),
  kind: z.string().nullish(),
  reason: z.string().nullish(),
});
const planDateFields = z.object({
  kind: dateKind,
  due_on: z.iso.date(),
  source: z.string(),
  note: z.string().nullish(),
});

const savePlan = z.object({
  kind: z.literal("save_plan"),
  lines: z
    .array(
      z.discriminatedUnion("kind", [
        planLineIdField.extend({
          kind: z.literal("new_deal"),
          client: source.extend({ ref: recordRef.extend({ kind: z.literal("client") }) }),
          fields: planDealFields,
        }),
        planLineIdField.extend({
          kind: z.literal("client_contact"),
          target: planTarget,
          contact: source.extend({ ref: recordRef.extend({ kind: z.enum(["lead", "client", "contact"]) }) }),
        }),
        planLineIdField.extend({
          kind: z.literal("critical_date"),
          target: planTarget,
          fields: planDateFields,
        }),
        planLineIdField.extend({
          kind: z.literal("requirement_email"),
          target: planTarget,
          fields: emailValues,
        }),
      ]),
    )
    .min(1)
    .max(40),
});
export const planDraft = z.object({
  lines: z
    .array(
      planLineIdField.extend({
        selected: z.boolean(),
        edits: z.record(z.string(), z.string().nullable()).optional(),
      }),
    )
    .min(1)
    .max(40),
});
const planResultRecord = z.object({ id: z.guid(), deal_id: z.guid(), href: z.string() });
export const savedPlanResult = z.discriminatedUnion("kind", [
  planResultRecord.extend({ kind: z.literal("new_deal"), fields: planDealFields.optional() }),
  planResultRecord.extend({ kind: z.literal("client_contact"), contact_label: z.string().optional() }),
  planResultRecord.extend({ kind: z.literal("critical_date"), fields: planDateFields.optional() }),
  planResultRecord.extend({ kind: z.literal("requirement_email") }),
]);
const savedPlanLine = z.discriminatedUnion("status", [
  planLineIdField.extend({
    status: z.literal("applied"),
    idempotency_key: z.guid(),
    result: savedPlanResult,
    undo: z.object({ idempotency_key: z.guid() }).optional(),
    undone: z.boolean().optional(),
  }),
  planLineIdField.extend({ status: z.literal("failed"), error: z.string() }),
  planLineIdField.extend({ status: z.enum(["blocked", "skipped"]) }),
]);
export const planUndoResponse = z.object({
  result: planResultRecord.extend({ kind: z.literal("save_plan_undo"), line_id: planLineId }),
});
export type SavePlan = z.infer<typeof savePlan>;
export type PlanLine = SavePlan["lines"][number];
export type PlanDraft = z.infer<typeof planDraft>;
export type SavedPlanLine = z.infer<typeof savedPlanLine>;
// Wire shapes from doctorcre-engine@0ec6fd21e8b409d1a18ed0c53823d1333fad3bc5, src/doc-knowledge-draft.ts.
export const knowledgeGate = z.enum(["advisory", "email_draft", "save_plan", "deal_save", "document_draft"]);
export const knowledgeDecimal = /^\d+(\.\d+)?$/;
export const knowledgeAmountFields = ["amount", "upper_amount", "denominator"] as const;

function knowledgeFieldsFor({ validate }: { validate: boolean }) {
  const string = z.string();
  const text = validate ? string.refine((value) => value.trim() !== "" && !value.includes("\0")) : string;
  const slug = validate ? string.regex(/^[a-z][a-z0-9_]*$/) : string;
  const uuid = validate ? z.guid() : string;
  const date = validate ? z.iso.date().refine((value) => !value.startsWith("0000-")) : string;
  const phase = validate
    ? z.enum(["pending", "research", "site_selection", "negotiation", "legal", "due_diligence", "closing", "closed"])
    : string;
  const amount = z.union([validate ? string.regex(knowledgeDecimal) : string, z.number()]).nullish();
  const source = z
    .strictObject({
      locator: text.nullish(),
      observed_on: date.nullish(),
      document_id: uuid.nullish(),
      activity_id: uuid.nullish(),
      deal_id: uuid.nullish(),
    })
    .refine(
      ({ locator, document_id, activity_id, deal_id }) =>
        !validate || [locator, document_id, activity_id, deal_id].filter(Boolean).length === 1,
    );
  return z.strictObject({
    revision: z.strictObject({
      title: text,
      notes: text.nullish(),
      measure: slug.nullish(),
      unit: slug.nullish(),
      amount,
      upper_amount: amount,
      denominator: amount,
      denominator_unit: slug.nullish(),
      age_band: text.nullish(),
      vendor_party_id: uuid.nullish(),
      loan_program: text.nullish(),
      expires_on: date.nullish(),
    }),
    scopes: z.array(
      z.strictObject({
        deal_kind: slug.nullish(),
        practice_type: slug.nullish(),
        practice_stage: slug.nullish(),
        market_id: uuid.nullish(),
        market_city: text.nullish(),
        client_party_id: uuid.nullish(),
        deal_id: uuid.nullish(),
        workflow_id: uuid.nullish(),
        todo_key: slug.nullish(),
        phase: phase.nullish(),
        concept: slug.nullish(),
      }),
    ),
    topics: z.array(slug),
    sources: z.array(source).min(validate ? 1 : 0),
    gate_on: z
      .array(knowledgeGate)
      .refine((gates) => !validate || new Set(gates).size === gates.length)
      .optional(),
    concept_links: z
      .array(z.strictObject({ concept: slug, enforcement: z.enum(["advisory", "mandatory_read"]) }))
      .optional(),
    supersedes_item_ids: z
      .array(uuid)
      .refine((ids) => !validate || new Set(ids.map((id) => id.toLowerCase())).size === ids.length)
      .optional(),
  });
}

const knowledgeFields = knowledgeFieldsFor({ validate: false });
export const knowledgeRevision = knowledgeFields.shape.revision;
export const knowledgeScope = knowledgeFields.shape.scopes.element;
export const knowledgeSource = knowledgeFields.shape.sources.element;
const knowledgeValidationFields = knowledgeFieldsFor({ validate: true });
export const knowledgeEditsValidation = knowledgeValidationFields
  .extend({ revision: knowledgeValidationFields.shape.revision.partial() })
  .partial();
const knowledgeDraftProposal = knowledgeFields.extend({
  kind: z.literal("knowledge_draft"),
  knowledge_kind: z.enum([
    "playbook",
    "rule_of_thumb",
    "market_observation",
    "lender_term",
    "company_rule",
    "doctrine",
    "procedure",
    "rubric",
    "lesson",
  ]),
});
export const knowledgeDraftEdits = knowledgeFields.extend({ revision: knowledgeRevision.partial() }).partial();
export const knowledgeDraftCommand = z.strictObject({
  action: z.enum(["save_draft", "approve_live"]),
  idempotency_key: z.uuid(),
  edits: knowledgeDraftEdits.optional(),
});
const knowledgeDraftReceipt = z
  .object({
    kind: z.literal("knowledge_draft"),
    action: knowledgeDraftCommand.shape.action,
    status: z.enum(["draft", "approved", "reference"]),
    item_id: z.guid(),
    version: draftVersion,
    href: z.string(),
  })
  .refine(
    ({ action, status, href, item_id, version }) =>
      (action === "save_draft") === (status === "draft") && href === `/knowledge?item=${item_id}&version=${version}`,
  );
export type KnowledgeDraft = z.infer<typeof knowledgeDraftProposal>;
export type KnowledgeEdits = z.infer<typeof knowledgeDraftEdits>;
export type KnowledgeCommand = z.infer<typeof knowledgeDraftCommand>;
export type KnowledgeReceipt = z.infer<typeof knowledgeDraftReceipt>;

const proposal = z.discriminatedUnion("kind", [
  preferenceProposal,
  savePlan,
  knowledgeDraftProposal,
  debriefProposal,
  noteFields.extend({ kind: z.literal("note"), target: source }),
  stepFields.extend({ kind: z.literal("next_step"), target: source }),
  replyFields.extend({ kind: z.literal("reply_draft"), target: source }),
  revisionFields
    .extend({ kind: z.literal("reply_revision"), target: revisionTarget })
    .refine(({ subject, body }) => subject !== undefined || body !== undefined),
]);
export const storedReplyRevision = revisionFields.extend(attribution);
export const preferenceDraftEdits = preferenceEdits.transform(() => ({ kind: "preference" as const }));
export function readProposalReply({ rewrite_id, ...wording }: z.infer<typeof storedReplyRevision>) {
  return { ...wording, provenance: readDraftProvenance(rewrite_id) };
}
export const proposalDraft = z.object({
  edits: z.union([
    planDraft,
    noteFields,
    stepFields,
    storedReplyRevision.transform(readProposalReply),
    preferenceDraftEdits,
  ]),
  idempotency_key: z.guid().optional(),
});
export const artifactFields = {
  deal_id: z.guid(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  preview_href: z.string(),
};
const websitePreview = z.object({ kind: z.literal("website_preview"), ...artifactFields });
const fileArtifact = z.object({
  ...artifactFields,
  name: z.string(),
  document_kind: z.string(),
  supersedes_id: z.guid().optional(),
});
const fileReceipt = z.object({ deal_id: z.guid(), document_id: z.guid(), href: z.string() });
const presentationFactChange = z.object({
  field: z.string(),
  value: z.string(),
  sources: z.array(z.string()),
});

export const presentationEditChange = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("dropCandidate"),
    candidateId: z.string(),
    label: z.string(),
    displayNumber: z.int().positive(),
    removedStopIds: z.array(z.string()),
  }),
  z.object({
    op: z.literal("setWebsiteOrder"),
    candidateIds: z.array(z.string()),
    labels: z.array(z.string()),
    movedCandidateIds: z.array(z.string()),
  }),
  z.object({
    op: z.literal("setTourOrder"),
    stopIds: z.array(z.string()),
    labels: z.array(z.string()),
    infeasibleWarnings: z.array(z.string()),
  }),
  z.object({
    op: z.literal("setSourcedFact"),
    candidateId: z.string(),
    label: z.string(),
    fields: z.array(z.string()),
    details: z.array(presentationFactChange).default([]),
  }),
  z.object({
    op: z.literal("setWebsiteNote"),
    candidateId: z.string(),
    label: z.string(),
    fields: z.tuple([z.literal("websiteNote")]),
    note: z.string().nullable(),
  }),
]);
const skillProposal = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("website_publish"),
    ...artifactFields,
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    shortlist: z.literal(true).optional(),
  }),
  z.object({
    kind: z.literal("presentation_edit"),
    ...artifactFields,
    base_revision: z.int().min(0),
    summary: z.string(),
    changes: z.array(presentationEditChange).min(1),
    guidance_refs: z.array(z.object({ itemId: z.string(), version: z.int().positive() })),
  }),
  fileArtifact.extend({ kind: z.literal("loi_comparison") }),
  fileArtifact.extend({
    kind: z.literal("document_template"),
    deal_name: z.string().min(1).optional(),
    template_key: z.string().regex(/^[a-z][a-z0-9_]*$/),
    format: z.enum(["docx", "xlsx"]),
    unfilled_slots: z.array(z.object({ label: z.string() })),
  }),
]);
export const skillReceipt = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("website_publish"),
    deal_id: z.guid(),
    client_portal_url: z.string(),
  }),
  z.object({
    kind: z.literal("presentation_edit"),
    deal_id: z.guid(),
    sha256: artifactFields.sha256,
    base_revision: z.int().min(0),
    revision: z.int().positive(),
  }),
  fileReceipt.extend({ kind: z.literal("loi_comparison") }),
  fileReceipt.extend({ kind: z.literal("document_template"), operation_id: z.guid().optional() }),
]);
export type SkillArtifact = z.infer<typeof websitePreview> | z.infer<typeof skillProposal>;
export type SkillReceipt = z.infer<typeof skillReceipt>;
export const skillResult = z.object({ result: skillReceipt, replayed: z.literal(true).optional() });
const answer = z.object({
  kind: z.enum(["answer", "clarification", "refusal"]),
  text: z.string().nullable(),
  sources: z.array(source),
  proposal: z.union([
    proposal.nullable(),
    skillProposal,
    z.object({ kind: z.enum(["new_email", "new_email_revision"]) }).transform(() => null),
  ]),
  artifact: websitePreview.optional(),
  visuals: docVisuals,
  follow_ups: z
    .array(
      z
        .string()
        .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u)
        .trim()
        .min(1)
        .max(120),
    )
    .max(3)
    .optional()
    .catch(undefined),
});
const confirmation = z.discriminatedUnion("kind", [
  ...skillReceipt.options,
  knowledgeDraftReceipt,
  debriefReceipt,
  z.object({ kind: z.literal("save_plan"), lines: z.array(savedPlanLine).min(1).max(40) }),
  z.object({ kind: z.literal("preference") }),
  z.object({ kind: z.enum(["note", "next_step"]), id: z.guid(), href: z.string() }),
  z.object({ kind: z.literal("reply_draft"), id: z.guid(), href: z.string(), existing: z.boolean() }),
  z.object({ kind: z.literal("reply_revision"), id: z.guid(), href: z.string(), version: draftVersion }),
]);
export type SavePlanReceipt = Extract<z.infer<typeof confirmation>, { kind: "save_plan" }>;
const draftReview = z.object({
  draft_id: z.guid(),
  version: draftVersion,
  current: z.enum(["pending_same", "changed", "gone"]),
});
const replyOutcome = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("proposed") }),
  z.object({ kind: z.literal("saved"), version: z.literal(1), id: z.guid().optional(), href: z.string().optional() }),
  z.object({ kind: z.literal("existing"), id: z.guid().optional(), href: z.string().optional() }),
]);
export const whyDocActed = z.object({
  target: source.nullable(),
  evidence: z.array(source),
  reason: z.string().nullable(),
  actor_user_id: z.guid().nullable(),
  actor_name: z.string().nullish(),
  confirmed_at: z.iso.datetime({ offset: true }).nullable(),
  outcome: replyOutcome,
});
const chatTurn = z
  .object({
    id: z.guid(),
    position: z.int().positive(),
    created_at: z.iso.datetime({ offset: true }),
    question: z.string(),
    idempotency_key: z.guid(),
    home_note: z.literal(true).optional(),
    context: z
      .union([
        emailRevisionContext,
        projectedEmailQuote,
        unavailableEmailQuote,
        emailQuoteAsk,
        recordContext,
        vendorRef.strict(),
        draftContext,
        skillContext,
        emailSkill,
      ])
      .nullable(),
    playbook_choices: z
      .array(z.object({ item_id: z.guid(), version: z.int().positive(), title: z.string() }))
      .optional(),
    draft_review: draftReview.nullable(),
    state: z.enum(["queued", "working", "waiting", "failed", "answered", "cancelled"]),
    answer: answer.nullable(),
    answered_by: z.string().nullable().optional(),
    answered_model: docChoices.shape.first.nullish(),
    second_opinion_of: z.guid().nullish(),
    confirmation: confirmation.nullable(),
    lines: z.array(reviewedBroker).optional(),
    why_doc_acted: whyDocActed.optional(),
    evidence_unavailable: z.enum(["source", "email_evidence"]).optional(),
    approval: approvalScope.nullish(),
    local_filing_id: z.guid().optional(),
    email_draft: docEmailDraft.nullish(),
    progress: z.object({ text: z.string(), step: z.string().nullable() }).nullish(),
    failure_reason: z.string().nullish(),
    has_question_files: z.boolean().optional(),
    waiting_reason: z.string().nullable(),
    waiting_reason_code: z.string().nullish(),
    backend: z.string().nullish().catch(null),
    waiting_provider: docProvider.nullish(),
    waiting_resets_at: z.string().nullish(),
  })
  .transform(({ home_note, ...turn }) => ({
    ...turn,
    ...(home_note && { home_note }),
    waiting_reason: waitingMessage(
      turn.waiting_reason,
      turn.waiting_reason_code,
      turn.waiting_provider ?? docProvider.safeParse(turn.backend).data ?? null,
      turn.waiting_resets_at,
    ),
  })) satisfies z.ZodType<DocTurn>;
export const conversationList = z.object({
  conversations: z.array(conversation),
  next_before: z.guid().nullable(),
}) satisfies z.ZodType<DocConversationList>;
export const changedChat = z.object({ id: z.guid() });
export const forkOrigin = z.object({ conversation_id: z.guid(), turn_id: z.guid(), revised_turn_id: z.guid() });
export const childJob = z.object({
  id: z.guid(),
  conversation_id: z.guid(),
  parent_turn_id: z.guid(),
  lead_id: z.guid(),
  queue_position: z.int().positive(),
  prompt: z.string(),
  state: z.enum(DOC_CHILD_JOB_STATES),
  // eslint-disable-next-line no-restricted-syntax -- The wire field only identifies the prior failed attempt.
  retry_of: z.guid().nullable(),
  question: z.object({ id: z.guid(), text: z.string() }).nullable(),
  result: z.object({ text: z.string(), href: z.string() }).nullable(),
}) satisfies z.ZodType<DocChildJob>;
export const childBatch = z.object({ child_jobs: z.array(childJob) });
export const conversationDetail = z.object({
  conversation,
  turns: z.array(chatTurn),
  child_jobs: childBatch.shape.child_jobs.default([]),
  forked_from: forkOrigin.nullish(),
}) satisfies z.ZodType<DocConversationDetail>;
const shareSummary = z.object({ share_id: z.guid(), created_at: conversation.shape.created_at });
export const incomingShares = z.object({ shares: z.array(shareSummary) });
export const outgoingShares = incomingShares.extend({
  recipients: z.array(z.object({ id: z.guid(), name: z.string() })),
  shares: z.array(shareSummary.extend({ recipient_user_id: z.guid() })),
});
const sharedSource = source.pick({ ref: true, label: true, href: true, version: true }).extend({
  ref: z.union([recordRef.extend({ kind: z.enum(["deal", "lead", "client", "contact", "email"]) }), knowledgeRef]),
});
export const sharedCopy = z.object({
  read_only: z.literal(true),
  turns: z.array(
    z.object({
      id: z.guid(),
      created_at: conversation.shape.created_at,
      question: z.string(),
      answer: answer.extend({ sources: z.array(sharedSource), proposal: z.null() }),
    }),
  ),
  withheld_turn_count: z.int().nonnegative(),
  review_token: z.string().regex(/^[a-f0-9]{64}$/),
});
export const shareCreated = shareSummary.pick({ share_id: true });
export const shareRevoked = shareCreated.extend({ revoked_at: shareSummary.shape.created_at });
export const savedModelChoice = z.object({ choice: docChoices });
export const storedOpinionKeys = z.union([
  z.record(z.string(), z.guid()),
  z
    .object({ choice: docChoices.shape.first, key: z.guid() })
    .transform(({ choice, key }) => ({ [opinionChoiceKey(choice)]: key })),
]);
export const turnResponse = z.object({ turn: chatTurn });
export const sendResponse = turnResponse.extend({ conversation_id: z.guid() });
export const shareContinued = sendResponse.pick({ conversation_id: true });
export const editReview = z.object({
  error: z.enum(["turn_in_progress", "version_conflict"]),
  review_token: z.string().regex(/^[a-f0-9]{64}$/),
  pending_turns: z.array(
    z.object({
      id: z.guid(),
      question: z.string(),
      state: z.enum(["queued", "working", "waiting"]),
    }),
  ),
});

export type SharedCopy = z.infer<typeof sharedCopy>;
export type ShareSummary = z.infer<typeof shareSummary>;
export type OutgoingShares = z.infer<typeof outgoingShares>;
export type ShareRecipient = OutgoingShares["recipients"][number];
export type PickerRecord = z.infer<typeof pickerRecord>;
export type RecordPicks = [] | [PickerRecord] | [PickerRecord, PickerRecord];
export type ComparisonPicks = z.infer<typeof comparison>["records"];
export type Turn = z.infer<typeof chatTurn>;
export type ChildJob = z.infer<typeof childJob>;
export type Proposal = Exclude<z.infer<typeof proposal>, KnowledgeDraft | { kind: "debrief" }>;
export type Confirmation = z.infer<typeof confirmation>;
export type ProposalDraft = z.infer<typeof proposalDraft>;

export type Ask = Pick<Turn, "question" | "idempotency_key"> & {
  conversation_id?: string;
  context?: (
    | z.infer<typeof recordContext>
    | EmailQuoteAsk
    | z.infer<typeof draftRequest>
    | z.infer<typeof skillContext>
    | z.infer<typeof outreachContext>
    | z.infer<typeof emailRevisionContext>
  ) & { playbook_choice?: { item_id: string; version: number } };
};

export function opinionChoiceKey({ provider, model, effort }: DocChoice): string {
  return JSON.stringify([provider, model, effort]);
}

export type LinkedRecord = z.infer<typeof linkedRecordRef>;

export type AnswerSource = z.infer<typeof source>;

const approvalDecision = z.enum(["approve", "deny"]);
export const approvalReceipt = z.object({ result: z.object({ id: z.guid(), decision: approvalDecision }) });
export type ApprovalDecision = z.infer<typeof approvalDecision>;

export const saveResponse = z.object({ result: confirmation });
export const docRefusal = z.object({ error: z.string() });
export const secondOpinionRefusal = docRefusal.extend({
  fields: z.array(z.string()).optional(),
  hint: z.string().optional(),
});
export const saveRefusal = docRefusal.extend({
  href: z.string().optional(),
  fields: z.array(z.string()).optional(),
  hint: z.string().optional(),
  next_step_id: z.guid().nullish(),
});

export type EmailRevision = z.infer<typeof emailRevisionContext>;

export const destinationDeal = z.object({ deal_id: z.guid(), name: z.string().min(1) });

export const localMode = z.enum(["local_only", "both"]);
export const localStart = z.object({ operation_id: z.guid() });
export const localFiling = localStart.extend({
  mode: localMode,
  file: z.object({ name: z.string(), format: z.string(), sha256: z.string(), byte_count: z.int().nonnegative() }),
  target: z.object({ relative_path: z.string(), canonical_target: z.string() }).nullable(),
  folder: z.string().optional(),
  approval_id: z.guid().nullable(),
  deal: fileReceipt.nullable(),
  download_href: z.string(),
  local: z.discriminatedUnion("state", [
    z.object({ state: z.enum(["pending", "failed"]), reason: z.string() }),
    z.object({ state: z.enum(["review", "denied", "blocked_by_deal"]) }),
    z.object({ state: z.literal("saved"), receipt: z.object({ relative_path: z.string() }) }),
  ]),
});
