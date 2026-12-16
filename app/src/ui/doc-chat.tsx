import {
  type ChangeEvent,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import {
  DOC_CHILD_JOB_STATES,
  type DocChildJob,
  type DocConversationDetail,
  type DocConversationList,
  type DocTurn,
  type DraftText,
  docMeetingHref,
} from "../../../shared/doc.ts";
import type { DocumentExtraction } from "../../../shared/documents.ts";
import { centralToday } from "./central-time";
import { documentRefusalMessages, fileExtensions, fileRefusal, sendDocument } from "./deal-document-upload";
import { dealSkill, dealSkillNames, dealSkillSession, tourAskContext, tourStopLabels } from "./deal-overview-side";
import { deviceTextDraft, docQuestionDraft } from "./device-text";
import { QuestionPicture } from "./doc-chat-attachments";
import {
  askedQuestions,
  prefillQuestionFromHash,
  type QuestionRecall,
  recallQuestion,
  withQuote,
} from "./doc-chat-composer";
import { answerClip, answerTableClip, CopyButton } from "./doc-chat-copy";
import { FindBar } from "./doc-chat-find";
import { JumpToLatest, useFollowLatest } from "./doc-chat-follow";
import { Icon, icons } from "./doc-chat-icons";
import { shortcutKeys, shortcutLabel, useDocPageKeys } from "./doc-chat-keys";
import {
  ArchivedNotice,
  ArchivedToggle,
  applyChange,
  type ChatChange,
  ChatRow,
  ChatSearch,
  type Conversation,
  changeRequest,
  chatListPath,
  chatReadPath,
  conversation,
  isDefaultView,
  TitleEditor,
  titleParts,
  useChatView,
  viewedChats,
} from "./doc-chat-list";
import { SelectionQuote } from "./doc-chat-quote";
import { askToNotifyAnswers, useAnswerReadySignal, watchHiddenAnswer } from "./doc-chat-signals";
import {
  collapseDoc,
  type DocPanel,
  docReturnDestination,
  fullDocHref,
  openDoc,
  rememberDocScreen,
} from "./doc-companion";
import { DocDebrief, debriefProposal, debriefReceipt, reviewedBroker } from "./doc-debrief";
import {
  type DocChoice,
  type DocLink,
  docChoices,
  docLinkMessage,
  docProvider,
  providerNames,
  readDocLinkStatus,
  waitingMessage,
} from "./doc-link";
import { ApprovalDetails, type ApprovalScope, approvalScope } from "./doc-link-settings";
import { type AnswerTable, answerBlocks, DocMarkdown, sourceLinks } from "./doc-markdown";
import { MistakeButton } from "./doc-mistake-button.tsx";
import { DocModelPicker, SecondOpinionPicker, secondOpinionProviders } from "./doc-model-picker";
import {
  docWorkflowList,
  GuidanceReview,
  launchRecord,
  type QuickChoice,
  TemplatePrerequisites,
  templateDeal,
  templateReview,
  useDocQuickActions,
} from "./doc-quick-actions";
import { DocVisuals, docVisuals } from "./doc-visuals";
import { DocWatches } from "./doc-watches.tsx";
import { DraftSteering } from "./draft-steering.tsx";
import {
  type DraftProvenance,
  editDraftBody,
  manualDraft,
  readDraftProvenance,
  rebaseDraftProvenance,
  serializeDraftProvenance,
} from "./home/draft-edits.ts";
import { isWellFormedUtf16 } from "./home/email-quote.ts";
import { homeNoteBody, submitHomeNote } from "./home/home-doc-note.ts";
import { DocReplySchedulePreview } from "./home/reply-schedule-panel.tsx";
import { sourceExcerptText } from "./home/source-excerpt.ts";
import { isTextEntry, submitOnEnter } from "./keyboard-input";
import { words } from "./knowledge-values";
import { createLeadClient, type EnrollmentPreview, useLeadMutation, useLeadRead } from "./lead-management/client";
import { mountLiveRefresh } from "./live-channel";
import { vendorOutreachSession } from "./vendor-relationship.ts";
import { refreshWhileVisible } from "./visible-refresh";

// The app's Content Security Policy blocks dynamic code evaluation.
z.config({ jitless: true });

const recordRef = z.object({
  kind: z.enum(["deal", "lead", "client", "email"]),
  id: z.guid(),
});
const dealRef = recordRef.extend({ kind: z.literal("deal") });
const dealFollowUp = dealRef.extend({ workflow: z.literal("deal_follow_up") });
const emailReply = recordRef.extend({ kind: z.literal("email"), workflow: z.literal("email_reply") });
const emailFiling = emailReply.extend({ workflow: z.literal("email_filing"), proposal_id: z.guid() });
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
const ontologyReadback = z.object({
  definition: ontologyDefinition.extend({ label: z.string(), definition: z.string() }),
});
const pickerRecord = z.object({
  ref: recordRef.extend({ kind: z.enum(["deal", "lead", "client"]), id: z.guid().toLowerCase() }),
  label: z.string(),
  city: z.string().nullable(),
  phase: z.string().nullish(),
  owner: z.string().nullish(),
});
const pickerResponse = z.object({ records: z.array(pickerRecord) });
const comparison = z.object({
  kind: z.literal("comparison"),
  records: z.tuple([pickerRecord.shape.ref, pickerRecord.shape.ref]),
});
const recordContext = z.union([dealFollowUp, emailReply, emailFiling, comparison, tourAskContext, recordRef.strict()]);
const filedDocument = z.object({
  document_id: z.guid(),
  extraction_id: z.guid().nullable(),
  name: z.string(),
});
const skillContext = recordRef.extend({ skill: z.string(), documents: z.array(filedDocument).optional() });
const vendorOutreach = z.object({ kind: z.literal("vendor"), id: z.guid(), skill: z.literal("vendor_outreach") });
const leadOutreach = z.object({ kind: z.literal("lead"), id: z.guid(), skill: z.literal("lead_outreach") });
const leadOutreachSession = z.object({
  skill: leadOutreach.shape.skill,
  title: z.string(),
  record: z.object({ ref: leadOutreach.omit({ skill: true }), label: z.string() }),
  conversation_id: z.guid().nullable(),
});
const emailSkill = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("deal"), id: z.guid(), skill: z.literal("requirement_email") }),
  leadOutreach,
  vendorOutreach,
]);
const outreachContext = z.union([leadOutreach, vendorOutreach]);
type RecordSkillSession =
  | z.infer<typeof leadOutreachSession>
  | z.infer<typeof vendorOutreachSession>
  | z.infer<typeof dealSkillSession>;
type VendorOutreachSession = z.infer<typeof vendorOutreachSession>;
const emailField = z.enum(["recipients", "subject", "body"]);
const emailRevisionContext = emailSkill.and(
  z.object({
    email_revision: z.object({
      draft_id: z.guid(),
      version: z.int().positive(),
      fields: z.array(emailField).min(1),
    }),
  }),
);
const documentSkill = z.discriminatedUnion("kind", [
  skillContext.omit({ documents: true }).extend({
    kind: z.literal("deal"),
    skill: dealSkill,
  }),
  skillContext.omit({ documents: true }).extend({ kind: z.literal("lead"), skill: z.literal("lead_outreach") }),
]);
const recordSkillContext = z.union([outreachContext, documentSkill]);
const linkedRecordRef = z.union([dealRef, recordRef.extend({ kind: z.enum(["lead", "client"]) }), vendorRef]);
const documentPrompts = {
  client_website: "Drop MLS reports or paste property links",
  compare_lois: "Ask Doc or drop LOIs",
  requirement_email: "Ask Doc or drop a document",
  lead_outreach: "Ask Doc or drop a document",
};
const filedReceipt = filedDocument.omit({ extraction_id: true }).extend({
  deal_id: z.guid().optional(),
  lead_id: z.guid().optional(),
});
const filedText = filedDocument.omit({ name: true }).extend({
  pages: z.array(z.string()),
}) satisfies z.ZodType<Pick<DocumentExtraction, "document_id" | "extraction_id" | "pages">>;
const displayedFiledText = filedText.transform((text) => ({
  ...text,
  pages: text.pages.map((page, index) => ({ number: index + 1, text: page })),
}));
type FiledDocument = z.infer<typeof filedDocument>;
type DocumentSkill = z.infer<typeof documentSkill>;
type DocumentUpload = { file: File; key: string };
type FilingState =
  | { kind: "idle" | "filing" }
  | { kind: "notice"; message: string }
  | { kind: "retry"; attempt: DocumentUpload };
const draftRef = z.object({ kind: z.literal("reply_draft"), id: z.guid() });
const draftVersion = z.int().positive();
const draftRequest = draftRef.extend({ version: draftVersion });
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
const emailQuoteAsk = z.strictObject({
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
type EmailQuoteAsk = z.infer<typeof emailQuoteAsk>;
const noteFields = z.object({ text: z.string() });
const stepFields = z.object({ what: z.string(), due_on: z.iso.date().nullable() });
const replyFields = z.object({ subject: z.string(), body: z.string() });
const revisionFields = replyFields.partial();
const attribution = { rewrite_id: z.guid().nullish() };
const revisionTarget = source.extend({ ref: draftRef, version: draftVersion });
const preferenceProposal = z.object({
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
const planTarget = z.union([z.strictObject(planLineIdField.shape), source.extend({ ref: dealRef })]);
const dateKind = z.enum([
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
const emailValues = replyFields.extend({ recipients: z.array(z.string()) });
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
const planDraft = z.object({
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
const savedPlanResult = z.discriminatedUnion("kind", [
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
const planUndoResponse = z.object({
  result: planResultRecord.extend({ kind: z.literal("save_plan_undo"), line_id: planLineId }),
});
type SavePlan = z.infer<typeof savePlan>;
type PlanLine = SavePlan["lines"][number];
type PlanDraft = z.infer<typeof planDraft>;
type SavedPlanLine = z.infer<typeof savedPlanLine>;
// Wire shapes from doctorcre-engine@0ec6fd21e8b409d1a18ed0c53823d1333fad3bc5, src/doc-knowledge-draft.ts.
const knowledgeGate = z.enum(["advisory", "email_draft", "save_plan", "deal_save", "document_draft"]);
const knowledgeDecimal = /^\d+(\.\d+)?$/;
const knowledgeAmountFields = ["amount", "upper_amount", "denominator"] as const;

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
const knowledgeRevision = knowledgeFields.shape.revision;
const knowledgeScope = knowledgeFields.shape.scopes.element;
const knowledgeSource = knowledgeFields.shape.sources.element;
const knowledgeValidationFields = knowledgeFieldsFor({ validate: true });
const knowledgeEditsValidation = knowledgeValidationFields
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
const knowledgeDraftEdits = knowledgeFields.extend({ revision: knowledgeRevision.partial() }).partial();
const knowledgeDraftCommand = z.strictObject({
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
type KnowledgeDraft = z.infer<typeof knowledgeDraftProposal>;
type KnowledgeEdits = z.infer<typeof knowledgeDraftEdits>;
type KnowledgeCommand = z.infer<typeof knowledgeDraftCommand>;
type KnowledgeReceipt = z.infer<typeof knowledgeDraftReceipt>;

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
const storedReplyRevision = revisionFields.extend(attribution);
const preferenceDraftEdits = preferenceEdits.transform(() => ({ kind: "preference" as const }));
function readProposalReply({ rewrite_id, ...wording }: z.infer<typeof storedReplyRevision>) {
  return { ...wording, provenance: readDraftProvenance(rewrite_id) };
}
const proposalDraft = z.object({
  edits: z.union([
    planDraft,
    noteFields,
    stepFields,
    storedReplyRevision.transform(readProposalReply),
    preferenceDraftEdits,
  ]),
  idempotency_key: z.guid().optional(),
});
const emailCopy = z.object({
  recipient: z.string(),
  draft_id: z.guid(),
  version: draftVersion,
  attempt_id: z.guid().nullable(),
  outcome: z.enum(["confirmed_sent", "pending", "failed"]),
  email_activity_id: z.guid().nullish(),
  // eslint-disable-next-line no-restricted-syntax -- The Engine flag only permits a manual retry of a proven-unsent copy.
  retry_eligible: z.boolean(),
  refusal_reason: z.string().nullish(),
  review_required_at: z.string().nullish(),
  failure_reason: z.string().nullish(),
});
const docEmailDraft = emailValues.extend({
  unavailable: z.literal(true).optional(),
  id: z.guid(),
  conversation_id: z.guid(),
  target_kind: z.enum(["deal", "lead", "vendor"]),
  target_id: z.guid(),
  version: draftVersion,
  approved: z.boolean(),
  cc: z.string().nullish(),
  copies: z.array(emailCopy),
});
const emailRetryReceipt = emailCopy.pick({ draft_id: true, version: true }).extend({ attempt_id: z.guid() });
const artifactFields = {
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
const skillProposal = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("website_publish"),
    ...artifactFields,
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    shortlist: z.literal(true).optional(),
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
const skillReceipt = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("website_publish"),
    deal_id: z.guid(),
    client_portal_url: z.string(),
  }),
  fileReceipt.extend({ kind: z.literal("loi_comparison") }),
  fileReceipt.extend({ kind: z.literal("document_template"), operation_id: z.guid().optional() }),
]);
type SkillArtifact = z.infer<typeof websitePreview> | z.infer<typeof skillProposal>;
type SkillReceipt = z.infer<typeof skillReceipt>;
const skillResult = z.object({ result: skillReceipt, replayed: z.literal(true).optional() });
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
type SavePlanReceipt = Extract<z.infer<typeof confirmation>, { kind: "save_plan" }>;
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
const whyDocActed = z.object({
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
const conversationList = z.object({
  conversations: z.array(conversation),
  next_before: z.guid().nullable(),
}) satisfies z.ZodType<DocConversationList>;
const changedChat = z.object({ id: z.guid() });
const forkOrigin = z.object({ conversation_id: z.guid(), turn_id: z.guid(), revised_turn_id: z.guid() });
const childJob = z.object({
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
const childBatch = z.object({ child_jobs: z.array(childJob) });
const conversationDetail = z.object({
  conversation,
  turns: z.array(chatTurn),
  child_jobs: childBatch.shape.child_jobs.default([]),
  forked_from: forkOrigin.nullish(),
}) satisfies z.ZodType<DocConversationDetail>;
const shareSummary = z.object({ share_id: z.guid(), created_at: conversation.shape.created_at });
const incomingShares = z.object({ shares: z.array(shareSummary) });
const outgoingShares = incomingShares.extend({
  recipients: z.array(z.object({ id: z.guid(), name: z.string() })),
  shares: z.array(shareSummary.extend({ recipient_user_id: z.guid() })),
});
const sharedSource = source.pick({ ref: true, label: true, href: true, version: true }).extend({
  ref: z.union([recordRef.extend({ kind: z.enum(["deal", "lead", "client", "contact", "email"]) }), knowledgeRef]),
});
const sharedCopy = z.object({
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
const shareCreated = shareSummary.pick({ share_id: true });
const shareRevoked = shareCreated.extend({ revoked_at: shareSummary.shape.created_at });
const savedModelChoice = z.object({ choice: docChoices });
const storedOpinionKeys = z.union([
  z.record(z.string(), z.guid()),
  z
    .object({ choice: docChoices.shape.first, key: z.guid() })
    .transform(({ choice, key }) => ({ [opinionChoiceKey(choice)]: key })),
]);
const turnResponse = z.object({ turn: chatTurn });
const sendResponse = turnResponse.extend({ conversation_id: z.guid() });
const shareContinued = sendResponse.pick({ conversation_id: true });
const editReview = z.object({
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

type SharedCopy = z.infer<typeof sharedCopy>;
type ShareSummary = z.infer<typeof shareSummary>;
type OutgoingShares = z.infer<typeof outgoingShares>;
type ShareRecipient = OutgoingShares["recipients"][number];
type PickerRecord = z.infer<typeof pickerRecord>;
type RecordPicks = [] | [PickerRecord] | [PickerRecord, PickerRecord];
type ComparisonPicks = z.infer<typeof comparison>["records"];
type Turn = z.infer<typeof chatTurn>;
type ChildJob = z.infer<typeof childJob>;
type Proposal = Exclude<z.infer<typeof proposal>, KnowledgeDraft | { kind: "debrief" }>;
type Confirmation = z.infer<typeof confirmation>;
type ProposalDraft = z.infer<typeof proposalDraft>;
type DraftField = "doc-question" | "doc-proposal" | "doc-second-opinion" | "doc-email-action" | "doc-child-retry";
type Ask = Pick<Turn, "question" | "idempotency_key"> & {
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
type QuestionFile = { id: string; file: File };
type AskAttempt = { ask: Ask; files?: readonly File[] };

type Session = {
  verify(options: { fresh: boolean; waitForBudget?: boolean }): Promise<{ actor: { slug: string } }>;
  fetch(
    path: string,
    init: RequestInit & { signal: AbortSignal },
    options: { boundRead: boolean; waitForBudget: boolean },
  ): Promise<Response>;
};

type TextDraft = { read(): string; write(text: string): void };

function opinionChoiceKey({ provider, model, effort }: DocChoice): string {
  return JSON.stringify([provider, model, effort]);
}

function readOpinionKeys(storage: TextDraft | undefined): Record<string, string> {
  const text = storage?.read();
  if (!text) return {};
  try {
    return storedOpinionKeys.safeParse(JSON.parse(text)).data ?? {};
  } catch {
    return {};
  }
}

function sessionModule(): Promise<{
  privateSession(): Session | null;
  privateTextDraft(window: Window, actor: string, field: DraftField, id: string | null): TextDraft;
  sessionFetch(path: string, init: RequestInit, options?: { recheckForbidden?: boolean }): Promise<Response>;
}> {
  return import(new URL("./private-session.js", import.meta.url).href);
}

const api = "/api/engine/doc";
const questionLimit = 4000;
const questionFileTypes = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
const questionFileSizeMessage = "Choose files that total 5 MB or less.";
const validQuestion = (question: string, length = [...question].length) =>
  question.trim().length > 0 && length <= questionLimit && !question.includes("\0");
const questionCountFrom = 3500;
const allowedEmailQuoteRoutes = new Map<string, string>([
  ["/", "/"],
  ["/deals", "/deals"],
  ["/leads", "/leads"],
  ["/clients", "/clients"],
  ["/vendors", "/vendors"],
  ["/updates", "/updates"],
  ["/calendar", "/calendar"],
  ["/doc-chats", "/doc-chats"],
]);

function safeEmailQuoteHref(raw: string | null | undefined): string | null {
  if (!raw?.startsWith("/") || raw.startsWith("//") || /[\\\s]/.test(raw)) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw, location.origin);
  } catch {
    return null;
  }
  if (parsed.origin !== location.origin) return null;
  const query = new URLSearchParams(parsed.search).toString();
  const suffix = query ? `?${query}` : "";
  const canonical = allowedEmailQuoteRoutes.get(parsed.pathname);
  if (canonical) return `${canonical}${suffix}`;
  const cardMatch = /^\/inbox\/card\/([A-Za-z0-9:._%-]+)$/.exec(parsed.pathname);
  if (cardMatch?.[1]) return `/inbox/card/${cardMatch[1]}${suffix}`;
  return null;
}

function readDocLaunch(location: URL) {
  const params = location.searchParams;
  const legacyPath = /^\/doc\/conversations\/([^/]+)\/turns\/([^/]+)$/.exec(location.pathname);
  const legacyLink = params.has("id") || Boolean(legacyPath);
  const initialShare = params.get("share");
  const initialId = initialShare === null ? (legacyPath?.[1] ?? params.get("id") ?? params.get("chat")) : null;
  const initialJob =
    initialShare === null ? z.guid().safeParse(params.get("child_job") ?? params.get("job")).data : undefined;
  const initialTurn = initialId ? z.guid().safeParse(params.get("turn")).data : undefined;
  const initialQuestion = initialId ? z.guid().safeParse(params.get("question")).data : undefined;
  const hashParams = new URLSearchParams(location.hash.slice(1));
  const start = readStartingRecord(params, initialId);
  const available = !initialId && !start.initialDraft && !start.initialInvoice;
  const email = readStartingEmail(params, hashParams, available);
  const workflow = readDealWorkflow(params, available && !email.initialEmail && !email.initialEmailQuote);
  return {
    params,
    legacyLink,
    initialShare,
    initialId,
    initialJob,
    initialTurn,
    initialQuestion,
    ...start,
    ...email,
    ...workflow,
    initialContext:
      start.initialDraft ??
      start.initialInvoice?.deal ??
      email.initialEmail ??
      workflow.initialDealFollowUp ??
      workflow.initialTourAsk ??
      start.recordContext,
    recentRecord:
      !start.initialInvoice &&
      !start.initialDraft &&
      !email.initialEmail &&
      !email.initialEmailQuote &&
      !workflow.initialDealFollowUp &&
      !workflow.initialTourAsk &&
      start.recordContext === start.initialLinkedRecord
        ? start.initialLinkedRecord
        : undefined,
  };
}

function readStartingEmail(params: URLSearchParams, hashParams: URLSearchParams, available: boolean) {
  const initialEmailQuoteData = available
    ? emailQuoteAsk.safeParse({
        kind: "email",
        id: params.get("email"),
        quote: hashParams.get("quote"),
        ...(params.get("deal") ? { deal_id: params.get("deal") } : {}),
      }).data
    : undefined;
  const initialEmailQuote = initialEmailQuoteData
    ? {
        context: initialEmailQuoteData,
        sender: hashParams.get("sender") || null,
        subject: hashParams.get("subject") || null,
        href: safeEmailQuoteHref(hashParams.get("source_href")),
      }
    : undefined;
  const emailContext = {
    kind: "email",
    id: params.get("email"),
    workflow: params.get("workflow"),
    proposal_id: params.get("proposal"),
  };
  const initialEmail =
    available && !initialEmailQuote
      ? (emailFiling.safeParse(emailContext).data ??
        emailReply.safeParse(emailContext).data ??
        recordRef.safeParse(emailContext).data)
      : undefined;
  return { initialEmail, initialEmailQuote };
}

function readDealWorkflow(params: URLSearchParams, available: boolean) {
  const initialDealFollowUp = available
    ? dealFollowUp.safeParse({ kind: "deal", id: params.get("deal"), workflow: params.get("workflow") }).data
    : undefined;
  const initialTourAsk =
    available && !initialDealFollowUp
      ? tourAskContext.safeParse({
          kind: "deal",
          id: params.get("deal"),
          tour_turn_id: params.get("tour_turn"),
          tour_stop: params.get("tour_stop"),
        }).data
      : undefined;
  const tourQuestion = initialTourAsk
    ? `Tell me more about the “${tourStopLabels[initialTourAsk.tour_stop]}” stop on this deal.`
    : "";
  return { initialDealFollowUp, initialTourAsk, tourQuestion };
}

function readStartingRecord(params: URLSearchParams, initialId: string | null) {
  const initialDraft = initialId
    ? undefined
    : draftRequest.safeParse({
        kind: "reply_draft",
        id: params.get("draft"),
        version: Number(params.get("version")),
      }).data;
  const invoiceDeal = dealRef.safeParse({ kind: "deal", id: params.get("deal") }).data;
  const invoiceKey = params.get("invoice");
  const initialInvoice =
    !initialId &&
    !initialDraft &&
    invoiceDeal &&
    invoiceKey &&
    (z.guid().safeParse(invoiceKey).success || invoiceKey === `awaiting:${invoiceDeal.id}`)
      ? { key: invoiceKey, deal: invoiceDeal }
      : undefined;
  const initialLinkedRecord = !initialId
    ? (invoiceDeal ??
      linkedRecordRef.safeParse({ kind: "lead", id: params.get("lead") }).data ??
      linkedRecordRef.safeParse({ kind: "client", id: params.get("client") }).data ??
      linkedRecordRef.safeParse({ kind: "vendor", id: params.get("vendor") }).data)
    : undefined;
  const initialDealSkill = dealSkill.safeParse(params.get("skill")).data;
  const recordContext =
    initialLinkedRecord?.kind === "vendor"
      ? ({ ...initialLinkedRecord, skill: "vendor_outreach" } satisfies z.infer<typeof vendorOutreach>)
      : initialLinkedRecord?.kind === "deal" && initialDealSkill
        ? { ...initialLinkedRecord, skill: initialDealSkill }
        : initialLinkedRecord;
  return { initialDraft, initialInvoice, initialLinkedRecord, recordContext };
}

function questionKey(start: ReturnType<typeof readDocLaunch>, workspace: string | null) {
  const {
    initialEmailQuote,
    initialContext,
    initialTourAsk,
    initialDraft,
    initialInvoice,
    initialEmail,
    initialLinkedRecord,
  } = start;
  if (initialEmailQuote) return `email-quote:${initialEmailQuote.context.id}`;
  if (initialContext?.kind === "client") return `client:${initialContext.id}`;
  if (initialContext && "skill" in initialContext) return `${initialContext.skill}:${initialContext.id}`;
  if (initialContext && "workflow" in initialContext)
    return `${initialContext.workflow}:${"proposal_id" in initialContext ? initialContext.proposal_id : initialContext.id}`;
  if (initialTourAsk) return `tour:${initialTourAsk.id}:${initialTourAsk.tour_turn_id}:${initialTourAsk.tour_stop}`;
  return (
    initialDraft?.id ??
    initialInvoice?.key ??
    initialEmail?.id ??
    initialLinkedRecord?.id ??
    (workspace ? `workspace:${workspace}` : null)
  );
}

function startingQuestion(
  start: ReturnType<typeof readDocLaunch>,
  hash: string,
  chatId: string | null,
  saved: string,
  launch?: DocPanel["launch"],
) {
  const { initialInvoice, initialEmail, initialLinkedRecord, initialContext, initialDealFollowUp, tourQuestion } =
    start;
  const prefill =
    launch?.question ??
    prefillQuestionFromHash(hash, {
      chatId,
      hasInvoiceOrEmail: Boolean(initialInvoice || initialEmail || initialLinkedRecord),
      hasInitialContext: Boolean(initialContext),
    });
  const homeEntry = !chatId && !initialContext ? new URLSearchParams(hash.slice(1)).get("home") : null;
  const home = homeEntry === "catch-up" ? "Catch me up." : homeEntry === "next-step" ? "Help me add a next step." : "";
  const offered = launch && saved && prefill && saved !== prefill && !launch.send ? prefill : "";
  const fallback = initialDealFollowUp ? "What needs attention on this deal?" : tourQuestion || home;
  const question = (initialEmail && saved) || offered ? saved : (prefill ?? (saved || (chatId ? "" : fallback)));
  return { question, offered, consume: !launch && Boolean(prefill || home) };
}

function homeReplyDraft(chatId: string | null, saved: string, launch?: DocPanel["launch"]) {
  if (!chatId || launch?.send !== false || !launch.question) return;
  return { question: launch.question, offered: saved === launch.question ? "" : saved, consume: false };
}

const draftChangeText = {
  changed: "This draft has a newer revision.",
  gone: "This draft is no longer pending.",
};
const statusText = {
  signIn: "Sign in again to open your chats.",
  loadFailed: "Chats couldn’t be loaded.",
  sendFailed: "The question couldn’t be sent. Try again.",
  stopFailed: "The question couldn’t be stopped. Try again.",
  editFailed: "The waiting question couldn’t be updated. Try again.",
  removeFailed: "The waiting question couldn’t be removed. Try again.",
  unavailable: "Conversation unavailable",
  older: "This older conversation wasn't kept",
};

// Seconds since the question was asked, as "12s", "3m 05s" or "1h 04m".
function elapsed(from: string, now: number) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(from)) / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${pad(seconds % 60)}s`;
  return `${Math.floor(seconds / 3600)}h ${pad(Math.floor(seconds / 60) % 60)}m`;
}

function useNow(ticking: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    // eslint-disable-next-line no-restricted-syntax -- One 1 s clock tick while a question works, cleared when it ends or on unmount; no network reads.
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

function chatHref(id: string | null, shareId?: string) {
  const query = new URLSearchParams();
  const current = new URL(location.href);
  if (current.searchParams.get("mode") === "live") query.set("mode", "live");
  if (id) query.set("chat", id);
  if (shareId) query.set("share", shareId);
  if (current.pathname === "/doc-chats") {
    if (current.searchParams.has("return_to")) query.set("return_to", docReturnDestination(current));
    if (current.searchParams.get("popout") === "1") query.set("popout", "1");
  }
  return "/doc-chats" + (query.size ? `?${query}` : "");
}

const chatDay = (date: Date) => Date.parse(centralToday(date)) / 86_400_000;
const centralFormat = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", ...options });
const chatTimes = {
  today: centralFormat({ hour: "numeric", minute: "2-digit" }),
  week: centralFormat({ weekday: "short" }),
  year: centralFormat({ month: "short", day: "numeric" }),
  older: centralFormat({ month: "short", day: "numeric", year: "numeric" }),
  olderPhone: centralFormat({ month: "numeric", day: "numeric", year: "2-digit" }),
};

const shareTime = centralFormat({ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function chatTime(at: string, now: Date) {
  const date = new Date(at);
  const days = chatDay(now) - chatDay(date);
  const format =
    days === 0
      ? chatTimes.today
      : days > 0 && days < 7
        ? chatTimes.week
        : centralToday(date).slice(0, 4) === centralToday(now).slice(0, 4)
          ? chatTimes.year
          : chatTimes.older;
  const full = format.format(date);
  const short =
    format === chatTimes.today
      ? full.replace(/\s*([AP])M$/u, (_, period: string) => period.toLowerCase())
      : format === chatTimes.older
        ? chatTimes.olderPhone.format(date)
        : full;
  return { full, short };
}

const sourceIcon = {
  deal: icons.deal,
  lead: icons.person,
  client: icons.person,
  contact: icons.person,
  vendor: icons.person,
  corporate_vendor: icons.person,
  document: icons.paperclip,
  meeting: icons.clock,
  email: icons.mail,
  reply_draft: icons.mail,
  knowledge: icons.deal,
  knowledge_source: icons.deal,
  territory_radar_item: icons.deal,
  ontology: icons.deal,
  filing_review: icons.mail,
  attention_item: icons.deal,
};
const topbar = document.getElementById("docTopbar");
const topbarStart = document.getElementById("docTopbarStart");
const topbarTitle = document.getElementById("docTitle");
const band = document.getElementById("docBand");
const windowActions = document.getElementById("docWindowActions");

function draftReviewHref(id: string) {
  return `/inbox/card/${encodeURIComponent(`reply_draft:${id}`)}`;
}

function conversationPath(id: string) {
  return `/conversations/${encodeURIComponent(id)}`;
}

const knowledgeDraftOptIn = "?knowledge_draft=1";
const dealOptIn = `${knowledgeDraftOptIn}&debrief=1`;

function conversationDetailPath(id: string) {
  return conversationPath(id) + dealOptIn;
}

function childPath(id: string) {
  return `/child-jobs/${encodeURIComponent(id)}`;
}

function sharePath(id: string) {
  return `/shares/${encodeURIComponent(id)}`;
}

function editPath(chatId: string, turnId: string, context: Ask["context"]) {
  return `${conversationPath(chatId)}/turns/${encodeURIComponent(turnId)}/edit${context?.kind === "deal" ? dealOptIn : knowledgeDraftOptIn}`;
}

function confirmationPath(turnId: string) {
  return `/turns/${encodeURIComponent(turnId)}/confirmation`;
}

function recordHref(href: string) {
  return href.startsWith("/") && !href.startsWith("//") && !/[\\\s]/.test(href) ? href : undefined;
}

class ConversationUnavailable extends Error {}
class InvalidDocResponse extends Error {}

class DocRequestFailed extends Error {
  readonly status: number;
  readonly payload: unknown;
  readonly retryAfterMs: number;

  constructor(status: number, payload: unknown, retryAfter = "") {
    super(`Doc request failed with status ${status}`);
    this.status = status;
    this.payload = payload;
    this.retryAfterMs = /^\d+$/.test(retryAfter)
      ? Number(retryAfter) * 1_000
      : Math.max(0, Date.parse(retryAfter) - Date.now()) || 0;
  }
}

function reportDocReadFailure(operation: string, error: unknown, signal?: AbortSignal) {
  if (
    signal?.aborted ||
    (error instanceof Error && error.name === "AbortError") ||
    (error instanceof Error && "status" in error && (error.status === 401 || error.status === 403))
  )
    return;
  console.warn("Doc read failed", { operation, name: error instanceof Error ? error.name : undefined });
}

function liveReadDelay(error: unknown): number | undefined {
  if (error instanceof DocRequestFailed) {
    if (error.status === 408 || error.status === 429 || error.status >= 500) return error.retryAfterMs;
    return;
  }
  if (
    error instanceof InvalidDocResponse ||
    error instanceof SyntaxError ||
    error instanceof TypeError ||
    (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) ||
    (error instanceof Error && "code" in error && error.code === "request_budget_exhausted")
  )
    return 0;
}

function questionFileRefusal(files: readonly File[]) {
  if (files.some(({ type }) => !questionFileTypes.includes(type))) return "Choose a PDF, JPEG, PNG or WebP file.";
  if (files.length > 4) return "Attach up to four files.";
  if (files.reduce((bytes, file) => bytes + file.size, 0) > 5_000_000) return questionFileSizeMessage;
}

function askBody({ ask, files }: AskAttempt) {
  if (!files?.length) return ask;
  const body = new FormData();
  body.set("ask", JSON.stringify(ask));
  for (const file of files) body.append("files", file);
  return body;
}

function questionUploadRefusal(error: unknown) {
  if (!(error instanceof DocRequestFailed)) return;
  const code = docRefusal.safeParse(error.payload).data?.error;
  if (error.status === 422 && code === "unsupported_file")
    return "Doc couldn’t read one of these files. Remove it and choose a valid PDF, JPEG, PNG or WebP.";
  if ((error.status === 413 || error.status === 422) && code === "too_large") return questionFileSizeMessage;
  if (error.status === 409 && code === "key_reuse")
    return "This upload was already used for a different question. Send again to start a new attempt.";
}

/** The open chat's row when the first page leaves it out (archived, older, or found by search), for its read state. */
async function openedChat(chatId: string, listed: readonly Conversation[]) {
  if (listed.some((chat) => chat.id === chatId)) return [];
  try {
    return (await docFetch(chatReadPath(chatId), conversationList)).conversations;
  } catch (error) {
    reportDocReadFailure("read open chat", error);
    return [];
  }
}

async function docFetch<T>(
  path: string,
  schema: z.ZodType<T>,
  { body, signal, boundRead = false }: { body?: object; signal?: AbortSignal; boundRead?: boolean } = {},
): Promise<T> {
  const { privateSession } = await sessionModule();
  const session = privateSession();
  if (!session) throw Error(statusText.signIn);
  signal?.throwIfAborted();
  const waitForBudget = Boolean(body);
  if (!boundRead) await session.verify({ fresh: true, waitForBudget });
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(12000);
  const response = await session.fetch(
    path.startsWith("/api/engine/") ? path : api + path,
    {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      ...(body && {
        method: "POST",
        ...(body instanceof FormData
          ? { headers: { "x-requested-with": "XMLHttpRequest" }, body }
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      }),
    },
    { boundRead, waitForBudget },
  );
  signal?.throwIfAborted();
  const unavailable = response.status === 404 && path.startsWith("/conversations/");
  if (!boundRead || unavailable) await session.verify({ fresh: true, waitForBudget });
  signal?.throwIfAborted();
  if (unavailable) throw new ConversationUnavailable();
  if (!response.ok) {
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    throw new DocRequestFailed(response.status, payload, response.headers.get("retry-after") ?? "");
  }
  const result = schema.safeParse(await response.json());
  if (!result.success) throw new InvalidDocResponse("Invalid Doc response");
  return result.data;
}

async function loadTemplateReview(dealId: string, signal: AbortSignal) {
  try {
    return await docFetch(`/workflows/prerequisites?deal_id=${dealId}`, templateReview, { signal, boundRead: true });
  } catch (error) {
    reportDocReadFailure("read template requirements", error, signal);
    return null;
  }
}

async function documentRequest(path: string, init: RequestInit) {
  const { privateSession } = await sessionModule();
  const session = privateSession();
  if (!session) throw Error(statusText.signIn);
  const signal = AbortSignal.any([AbortSignal.timeout(60_000), ...(init.signal ? [init.signal] : [])]);
  return session.fetch(path, { ...init, signal }, { boundRead: false, waitForBudget: true });
}

async function readFiledText(
  record: Pick<DocumentSkill, "kind" | "id">,
  documentId: string,
  signal: AbortSignal,
  extractionId?: string,
) {
  const query = extractionId ? { extraction_id: extractionId } : { include_extraction: "true" };
  const path = `/api/engine/${record.kind}s/${record.id}/documents/${documentId}/text`;
  const response = await documentRequest(`${path}?${new URLSearchParams(query)}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  });
  if (!response.ok) throw Error("Document text could not be read");
  const text = displayedFiledText.parse(await response.json());
  if (text.document_id !== documentId || (extractionId && text.extraction_id !== extractionId))
    throw Error("Document text does not match the filed version");
  return text;
}

function FiledDocumentText({ record, file, onClose }: { record: DocumentSkill; file: FiledDocument; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const [text, setText] = useState<z.infer<typeof displayedFiledText> | null>();
  const { kind, id } = record;
  const { document_id, extraction_id } = file;
  useEffect(() => {
    dialog.current?.showModal();
    const controller = new AbortController();
    if (extraction_id) {
      void readFiledText({ kind, id }, document_id, controller.signal, extraction_id)
        .then((value) => {
          if (!controller.signal.aborted) setText(value);
        })
        .catch(() => {
          if (!controller.signal.aborted) setText(null);
        });
    }
    return () => controller.abort();
  }, [kind, id, document_id, extraction_id]);
  return (
    <dialog ref={dialog} className="dialog doc-chat__document-text" aria-labelledby={headingId} onClose={onClose}>
      <h2 id={headingId}>{file.name}</h2>
      <button type="button" className="v2-btn v2-btn--secondary" onClick={() => dialog.current?.close()}>
        Close document text
      </button>
      {!extraction_id ? (
        <p>No extracted text is available.</p>
      ) : text === undefined ? (
        <p role="status">Loading document text…</p>
      ) : text === null ? (
        <p role="status">Document text could not be read.</p>
      ) : (
        text.pages.map(({ number, text }) => (
          <section key={number}>
            <h3>Page {number}</h3>
            <p>{text}</p>
          </section>
        ))
      )}
    </dialog>
  );
}

const pickerKind = { deal: "Deal", lead: "Lead", client: "Client" };
const linkedRecordName = { ...pickerKind, vendor: "Vendor", email: "Email" };
type LinkedRecord = z.infer<typeof linkedRecordRef>;

// Only the latest open decision in a thread is orange; older ones keep a neutral button.
const DecisionLead = createContext(true);
function usePrimaryClass() {
  return useContext(DecisionLead) ? "v2-btn v2-btn--primary" : "v2-btn v2-btn--secondary";
}

function WorkflowRecordBadge({ record, label }: { record: LinkedRecord; label?: string | undefined }) {
  return (
    <div className="doc-chat__record-chips">
      <a
        className="v2-tag doc-chat__linked-record"
        href={emailDestination[record.kind] + record.id}
        aria-label={`Linked ${record.kind}: ${label ?? linkedRecordName[record.kind]}`}
      >
        <Icon path={sourceIcon[record.kind]} />
        <span>{label ?? linkedRecordName[record.kind]}</span>
      </a>
    </div>
  );
}

const linkedRecordReads = {
  deal: {
    folder: "deals",
    schema: z.object({ name: z.string() }).transform(({ name }) => name),
  },
  lead: {
    folder: "leads",
    schema: z.object({ detail: z.object({ name: z.string() }) }).transform(({ detail }) => detail.name),
  },
  client: {
    folder: "clients",
    schema: z.object({ record: z.object({ name: z.string() }) }).transform(({ record }) => record.name),
  },
  vendor: {
    folder: "vendors",
    schema: z.object({ record: z.object({ name: z.string() }) }).transform(({ record }) => record.name),
  },
};

function useLinkedRecordLabel(record: LinkedRecord | undefined, knownLabel: string | undefined) {
  const [read, setRead] = useState<{ key: string; label: string }>();
  const kind = record?.kind;
  const id = record?.id;
  const key = kind && id ? `${kind}:${id}` : undefined;
  useEffect(() => {
    if (!kind || !id || !key || knownLabel) return;
    const { folder, schema } = linkedRecordReads[kind];
    const controller = new AbortController();
    const { signal } = controller;
    void docFetch(`/api/engine/${folder}/${id}`, schema, { signal, boundRead: true })
      .then((label) => {
        if (!signal.aborted) setRead({ key, label });
      })
      .catch((error: unknown) => reportDocReadFailure("read linked record", error, signal));
    return () => controller.abort();
  }, [kind, id, key, knownLabel]);
  return knownLabel ?? (read?.key === key ? read?.label : undefined);
}
type PickerResult = { term: string; records: PickerRecord[] | null };

function DocRecordPicker({
  firstPick,
  leadOnly = false,
  recordKind,
  picked = [],
  onClose,
  onPick,
}: {
  firstPick?: PickerRecord | undefined;
  leadOnly?: boolean;
  recordKind?: keyof typeof pickerKind | undefined;
  picked?: string[];
  onClose: () => void;
  onPick: (record: PickerRecord) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<PickerResult | null>(null);
  const [notice, setNotice] = useState("");
  const term = query.trim();
  const records = result?.term === term ? result.records : undefined;
  const choices = records
    ?.filter(
      ({ ref }) =>
        (!recordKind || ref.kind === recordKind) && (!leadOnly || (ref.kind === "lead" && !picked.includes(ref.id))),
    )
    .map((record) => ({
      record,
      details: [
        pickerKind[record.ref.kind],
        record.city?.trim(),
        ...(record.ref.kind === "deal" ? [record.phase?.trim(), record.owner?.trim()] : []),
      ]
        .filter(Boolean)
        .join(" · "),
    }))
    .map((choice, _, choices) => {
      const { record, details } = choice;
      if (record.ref.kind !== "deal" && !leadOnly) return choice;
      const alike = choices.filter((other) => other.record.label === record.label && other.details === details);
      return alike.length > 1 ? { record, details: `${details} · Option ${alike.indexOf(choice) + 1}` } : choice;
    });

  useEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector("input")?.focus();
  }, []);

  useEffect(() => {
    if (!term) return;
    const controller = new AbortController();
    // eslint-disable-next-line no-restricted-syntax -- One search debounce, cleared on query change or close.
    const timeout = window.setTimeout(() => {
      void docFetch(`/records?${new URLSearchParams({ query: term })}`, pickerResponse, {
        signal: controller.signal,
        boundRead: true,
      })
        .then(({ records }) => {
          if (!controller.signal.aborted) setResult({ term, records });
        })
        .catch(() => {
          if (!controller.signal.aborted) setResult({ term, records: null });
        });
    }, 200);
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [term]);

  return (
    <dialog ref={dialog} className="doc-chat__picker" aria-labelledby="docPickerTitle" onClose={onClose}>
      <header>
        <label id="docPickerTitle" htmlFor="docPickerQuery">
          {leadOnly ? "Find a lead" : recordKind ? `Find a ${recordKind}` : "Find a deal, lead or client"}
        </label>
        <button
          type="button"
          className="doc-chat__icon"
          aria-label="Close record picker"
          onClick={() => dialog.current?.close()}
        >
          <Icon path={icons.remove} />
        </button>
      </header>
      <input
        type="search"
        id="docPickerQuery"
        autoComplete="off"
        maxLength={200}
        value={query}
        onChange={(event) => {
          setQuery(event.currentTarget.value);
          setNotice("");
        }}
      />
      {notice && <p role="status">{notice}</p>}
      {choices && choices.length > 0 ? (
        <ul aria-label="Matching records">
          {choices.map(({ record, details }) => (
            <li key={`${record.ref.kind}:${record.ref.id}`}>
              <button
                type="button"
                onClick={() => {
                  if (firstPick && record.ref.kind !== firstPick.ref.kind) {
                    setNotice("Pick a record of the same kind.");
                    return;
                  }
                  if (record.ref.id === firstPick?.ref.id) {
                    setNotice("You already picked this record.");
                    return;
                  }
                  dialog.current?.close();
                  onPick(record);
                }}
              >
                <Icon path={sourceIcon[record.ref.kind]} />
                <span>{record.label}</span>
                <small>{details}</small>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status">
          {term && (records === undefined ? "Searching…" : records === null ? "Couldn’t load matches." : "No matches.")}
        </p>
      )}
    </dialog>
  );
}

const proposalCopy = {
  preference: { saved: "Saved preference" },
  note: { what: "Note on", saved: "Saved note on" },
  next_step: { what: "Next step on", saved: "Saved next step on" },
  reply_draft: { what: "Reply to", saved: "Saved reply to" },
  reply_revision: { what: "Revision of", saved: "Saved revision of" },
};

function keptSavedDraft(result: Confirmation) {
  return result.kind === "reply_draft" && result.existing;
}

type AnswerSource = z.infer<typeof source>;
const dealMatchLabel = ({ label, phase, owner }: AnswerSource) => [label, phase, owner].filter(Boolean).join(" · ");

function sourceLabel(item: AnswerSource, matches: AnswerSource[] | null) {
  const { ref, label, city, deal_count, version } = item;
  if (item.filing_state) {
    const date = item.happened_at ? chatTimes.older.format(new Date(item.happened_at)) : null;
    const status = {
      no_pending_review: "No pending filing review",
      dismissed: "Filing dismissed",
      accepted: "Filed",
      superseded: "Filing review replaced",
    }[item.filing_state];
    return [label, date, status].filter(Boolean).join(" · ");
  }
  if (!matches) return ref.kind === "knowledge" && version ? `${label} · Version ${version}` : label;
  if (ref.kind === "deal" || ref.kind === "filing_review") {
    const details = dealMatchLabel(item);
    const alike = matches.filter((other) => other.ref.kind === ref.kind && dealMatchLabel(other) === details);
    return alike.length > 1 ? `${details} · Option ${alike.indexOf(item) + 1}` : details;
  }
  const count = deal_count === undefined ? null : `${deal_count} ${deal_count === 1 ? "deal" : "deals"}`;
  return [label, city, count].filter(Boolean).join(" · ");
}

const radarSourceUrl = z.url({ protocol: /^https?$/ });

const meetingDay = z.iso.date();

function sourceHref({ ref, href }: AnswerSource) {
  if (ref.kind === "meeting") {
    const day = meetingDay.safeParse(new URLSearchParams(href.split("?")[1]).get("day")).data;
    return day && href === docMeetingHref(day) ? href : undefined;
  }
  if (ref.kind === "territory_radar_item")
    return /^https?:\/\//i.test(href) ? radarSourceUrl.safeParse(href).data : undefined;
  if (ref.kind === "corporate_vendor") return href === `/vendors?corporate=${ref.id}` ? href : undefined;
  if (ref.kind === "document") {
    if (!recordHref(href)) return;
    const target = /^\/deals\?deal=([^&]+)&document=([^&]+)&extraction=([^&]+)&page=[1-9]\d*$/.exec(href);
    if (target?.[2] === ref.id && z.guid().safeParse(target[1]).success && z.guid().safeParse(target[3]).success)
      return href;
    return;
  }
  if (ref.kind !== "knowledge" && ref.kind !== "knowledge_source") return recordHref(href);
  const revision = /^\/api\/engine\/knowledge\/([a-f0-9-]+)\/([1-9]\d*)$/i.exec(href);
  if (revision && z.guid().safeParse(revision[1]).success)
    return `/knowledge?item=${revision[1]}&version=${revision[2]}`;
}

function recordChoiceLabel<T extends { label: string; city?: string | null | undefined }>(
  record: T,
  choices: readonly T[],
) {
  const sameName = choices.filter((choice) => choice.label === record.label);
  if (sameName.length < 2) return record.label;
  if (record.city && sameName.filter((choice) => choice.city === record.city).length === 1) {
    return `${record.label} · ${record.city}`;
  }
  return `${record.label} · Option ${sameName.indexOf(record) + 1}`;
}

function OntologyChip({ item, href }: { item: AnswerSource; href: string }) {
  const [opened, setOpened] = useState<z.infer<typeof ontologyReadback>["definition"] | "unavailable" | null>(null);
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pending.current?.abort(), []);
  if (!item.definition || !/^\/api\/engine\/doc\/turns\/[^/]+\/ontology\/[^/]+\/[^/]+\/[^/]+\/[1-9]\d*$/.test(href))
    return <span>{item.label}</span>;
  return (
    <>
      <a
        href={href}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          pending.current?.abort();
          const controller = new AbortController();
          pending.current = controller;
          setOpened(null);
          void docFetch(href, ontologyReadback, { signal: controller.signal }).then(
            ({ definition }) => {
              if (!controller.signal.aborted) setOpened(definition);
            },
            () => {
              if (!controller.signal.aborted) setOpened("unavailable");
            },
          );
        }}
      >
        <Icon path={icons.deal} /> {item.label} · Version {item.definition.version}
      </a>
      {opened && <p role="status">{opened === "unavailable" ? "Source unavailable" : opened.definition}</p>}
    </>
  );
}

function ReplyExplanation({ explanation }: { explanation: z.infer<typeof whyDocActed> }) {
  const { target, evidence, reason, actor_name, confirmed_at, outcome } = explanation;
  const outcomeText =
    outcome.kind === "proposed"
      ? "Awaiting your confirmation"
      : outcome.kind === "existing"
        ? "Opened existing draft"
        : `Draft saved · Version ${outcome.version}`;
  const href = outcome.kind !== "proposed" && outcome.href ? recordHref(outcome.href) : undefined;
  return (
    <details className="doc-chat__why">
      <summary>Why Doc acted</summary>
      <dl>
        <dt>Action</dt>
        <dd>
          {target ? (
            <>
              Prepare a reply to <a href={sourceHref(target)}>{target.label}</a>
            </>
          ) : (
            "Source unavailable"
          )}
        </dd>
        <dt>Records used</dt>
        <dd>
          {evidence.length ? (
            <Sources sources={evidence} matches={false} comparisonPicks={undefined} />
          ) : (
            "Source unavailable"
          )}
        </dd>
        {reason && (
          <>
            <dt>Doc’s reason</dt>
            <dd>{reason}</dd>
          </>
        )}
        {confirmed_at && (
          <>
            <dt>Confirmed by</dt>
            <dd>
              {actor_name ?? "You"} ·{" "}
              <time dateTime={confirmed_at}>
                {chatTimes.older.format(new Date(confirmed_at))} at {chatTimes.today.format(new Date(confirmed_at))}
              </time>
            </dd>
          </>
        )}
        <dt>Outcome</dt>
        <dd>
          {outcome.kind === "proposed" && "Draft proposed · "}
          {outcomeText}
          {href ? (
            <>
              {" "}
              · <a href={href}>Open reply review</a>
            </>
          ) : (
            outcome.kind !== "proposed" && " · Draft unavailable"
          )}
        </dd>
      </dl>
    </details>
  );
}

function Sources({
  sources,
  matches,
  comparisonPicks,
}: {
  sources: AnswerSource[];
  matches: boolean;
  comparisonPicks: ComparisonPicks | undefined;
}) {
  if (sources.length === 0) return null;
  const compared = sources.filter(({ ref }) =>
    comparisonPicks?.some((pick) => pick.kind === ref.kind && pick.id === ref.id),
  );
  return (
    <ul
      className={matches ? "doc-chat__sources doc-chat__sources--matches" : "doc-chat__sources"}
      aria-label={matches ? "Matches" : "Sources"}
    >
      {sources.map((item) => {
        const { ref, href } = item;
        const path = sourceHref(item);
        const chip = (
          <>
            <Icon path={sourceIcon[ref.kind]} />
            {!matches && compared.includes(item)
              ? recordChoiceLabel(item, compared)
              : sourceLabel(item, matches ? sources : null)}
          </>
        );
        return (
          <li key={`${ref.kind}:${ref.id}${href}`}>
            {path && ref.kind === "ontology" ? (
              <OntologyChip item={item} href={path} />
            ) : path ? (
              <a
                href={path}
                style={ref.kind === "meeting" ? { minBlockSize: 44, minInlineSize: 44 } : undefined}
                {...(ref.kind === "territory_radar_item" && { target: "_blank", rel: "noopener noreferrer" })}
              >
                {chip}
              </a>
            ) : (
              <span>{chip}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function WaitingQuestion({
  turn,
  editable,
  busy,
  onEdit,
  onRemove,
}: {
  turn: Turn;
  editable: boolean;
  busy: boolean;
  onEdit: (question: string) => Promise<boolean | undefined>;
  onRemove: () => void;
}) {
  const [question, setQuestion] = useState<string | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const restoreFocus = useRef(false);
  const editing = question !== null;

  useLayoutEffect(() => {
    if (editing) editor.current?.focus();
    else if (restoreFocus.current) editButton.current?.focus();
  }, [editing]);

  return (
    <>
      {question === null ? (
        <p className="doc-chat__question">{turn.question}</p>
      ) : (
        <form
          className="doc-chat__waiting-edit"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!busy && validQuestion(question) && (await onEdit(question))) setQuestion(null);
          }}
        >
          <label>
            Waiting question
            <textarea
              ref={editor}
              rows={3}
              value={question}
              readOnly={busy}
              onChange={(event) => setQuestion(event.target.value)}
            />
          </label>
          <div className="doc-chat__waiting-actions">
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              disabled={busy}
              onClick={() => setQuestion(null)}
            >
              Cancel
            </button>
            <button type="submit" className="v2-btn v2-btn--secondary" disabled={busy || !validQuestion(question)}>
              Save
            </button>
          </div>
        </form>
      )}
      <div className="doc-chat__waiting-actions">
        <p className="doc-chat__status">Sends when Doc finishes</p>
        {!editing && (
          <>
            {editable && (
              <button
                type="button"
                className="v2-btn v2-btn--secondary"
                ref={editButton}
                disabled={busy}
                onClick={() => {
                  restoreFocus.current = true;
                  setQuestion(turn.question);
                }}
              >
                Edit
              </button>
            )}
            <button type="button" className="v2-btn v2-btn--secondary" disabled={busy} onClick={onRemove}>
              Remove
            </button>
          </>
        )}
      </div>
    </>
  );
}

function isActiveTurn(turn: Turn) {
  return turn.state === "queued" || turn.state === "working";
}

function isPendingTurn(turn: Turn) {
  return isActiveTurn(turn) || turn.state === "waiting";
}

function creditedModel(turn: Turn, compared: boolean) {
  const model = turn.answered_model;
  if (model) return [providerNames[model.provider], model.model].filter(Boolean).join(" · ");
  if (turn.answered_by === "backup") return "backup";
  const provider = docProvider.safeParse(turn.answered_by).data;
  return provider && (provider !== "claude" || compared) ? providerNames[provider] : null;
}

function currentTurn(turns: Turn[]) {
  const latest = turns.at(-1);
  const current = latest?.state === "waiting" ? turns.at(-2) : latest;
  return current && isActiveTurn(current) ? current : undefined;
}

function TurnStatus({
  turn,
  now,
  withQuestionFiles,
  onResend,
  busy,
  resendLabel = "Retry",
}: {
  turn: Turn;
  now: number;
  withQuestionFiles: boolean;
  onResend?: (() => void) | undefined;
  busy: boolean;
  resendLabel?: string;
}) {
  if (turn.state === "cancelled") return <p className="doc-chat__status">Stopped</p>;
  if (turn.state === "failed")
    return (
      <p className="doc-chat__status" data-tone="failed">
        {withQuestionFiles
          ? "Doc couldn’t finish this question. Attach the files again and send a new question."
          : turn.failure_reason?.trim() || "Doc couldn’t answer."}
        {onResend && (
          <button className="v2-btn v2-btn--secondary" type="button" disabled={busy} onClick={onResend}>
            {resendLabel}
          </button>
        )}
      </p>
    );
  const progress = turn.state === "working" ? turn.progress : null;
  if (progress?.text)
    return (
      <p className="doc-chat__reply" aria-live="off">
        {progress.text}
      </p>
    );
  if (turn.waiting_reason) return <p className="doc-chat__status">{turn.waiting_reason}</p>;
  return (
    <p className="doc-chat__status" data-tone="working" aria-live="off">
      <Icon path={icons.spinner} />
      {progress?.step ||
        (turn.context?.kind === "deal" && "workflow" in turn.context
          ? "Checking your deal records…"
          : "Doc is working")}{" "}
      · {elapsed(turn.created_at, now)}
    </p>
  );
}

function MacStatus({ status: link }: { status: DocLink }) {
  const { status, backend, resetsAt } = link;
  return (
    <p
      className={status === "ready" && !link.reason ? "doc-chat__mac sr-only" : "doc-chat__mac"}
      data-ready={status === "ready" || undefined}
    >
      <span>
        {link.reason ?? docLinkMessage(status, backend, resetsAt)}
        {status === "not_set_up" && (
          <>
            {" "}
            <a href="/settings">Set up in Settings</a>
          </>
        )}
      </span>
    </p>
  );
}

const approvalDecision = z.enum(["approve", "deny"]);
const approvalReceipt = z.object({ result: z.object({ id: z.guid(), decision: approvalDecision }) });
type ApprovalDecision = z.infer<typeof approvalDecision>;

function AnswerTableBlock({ table }: { table: AnswerTable }) {
  return (
    <div className="doc-chat__table-block">
      <CopyButton label="Copy table" clip={() => answerTableClip(table)} />
      <div
        className="doc-chat__table-scroll"
        ref={(node) => {
          if (node) node.tabIndex = 0;
        }}
      >
        <table className="doc-chat__table">
          <thead>
            <tr>
              {table.head.map((cell) => (
                <th scope="col" key={cell.key}>
                  {cell.text}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.body.map(({ key, cells }) => (
              <tr key={key}>
                {cells.map((cell) => (
                  <td key={cell.key}>{cell.text}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DocReply({
  text,
  sources = [],
  turnId,
}: {
  text: string | null;
  sources?: readonly { href?: string | null }[];
  turnId?: string;
}) {
  const rendered = useRef<HTMLDivElement>(null);
  const links = sourceLinks(sources);
  const answer =
    text === null ? null : (
      <div className="doc-chat__answer" ref={rendered}>
        {answerBlocks(text).map(({ key, block, table }) =>
          table ? (
            <AnswerTableBlock key={key} table={table} />
          ) : (
            <DocMarkdown key={key} text={block} allowedExternalUrls={links} />
          ),
        )}
      </div>
    );
  return turnId ? (
    <div className="doc-chat__speech">
      <div className="doc-chat__speaker-row">
        <p className="doc-chat__speaker" data-speaker="doc">
          Doc
        </p>
        {text && <CopyButton label="Copy answer" clip={() => answerClip(text, rendered.current, links)} />}
        {text && <MistakeButton turn={turnId} />}
      </div>
      {answer}
    </div>
  ) : (
    answer
  );
}

function SharedTurns({ copy, preview = false }: { copy: SharedCopy; preview?: boolean }) {
  const withheld = copy.withheld_turn_count;
  return (
    <>
      {(preview || withheld > 0) && (
        <p className="doc-chat__note">
          {withheld} {withheld === 1 ? "turn" : "turns"} withheld.
        </p>
      )}
      {copy.turns.length === 0 ? (
        <p>No turns are available in this copy.</p>
      ) : (
        <ol className="doc-chat__turns">
          {copy.turns.map((turn) => (
            <li key={turn.id}>
              <p className="doc-chat__question">{turn.question}</p>
              <DocReply text={turn.answer.text} sources={turn.answer.sources} />
              <Sources
                sources={turn.answer.sources}
                matches={turn.answer.kind === "clarification"}
                comparisonPicks={undefined}
              />
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

function ShareChatDialog({ chatId, onClose }: { chatId: string; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const lifetime = useRef<AbortController>(null);
  const [list, setList] = useState<OutgoingShares>();
  const [preview, setPreview] = useState<{ recipient: ShareRecipient; copy: SharedCopy }>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(true);
  const path = `${conversationPath(chatId)}/shares`;

  async function loadShares(signal: AbortSignal) {
    const next = await docFetch(path, outgoingShares, { signal });
    if (!signal.aborted) setList(next);
  }

  const loadFirst = useEffectEvent(loadShares);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    dialog.current?.showModal();
    void loadFirst(controller.signal)
      .catch(() => {
        if (!controller.signal.aborted) setNotice("Shares couldn’t be loaded.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (preview) previewHeading.current?.focus();
  }, [preview]);

  async function run(failure: string, work: (signal: AbortSignal) => Promise<void>) {
    const signal = lifetime.current?.signal;
    if (busy || !signal || signal.aborted) return;
    setNotice("");
    setBusy(true);
    try {
      await work(signal);
    } catch {
      if (!signal.aborted) setNotice(failure);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function review(recipient: ShareRecipient, signal: AbortSignal) {
    setPreview(undefined);
    const copy = await docFetch(`${path}/preview`, sharedCopy, { body: { recipient_user_id: recipient.id }, signal });
    if (!signal.aborted) setPreview({ recipient, copy });
  }

  function confirm() {
    if (!preview?.copy.turns.length) return;
    const { recipient, copy } = preview;
    void run("The copy couldn’t be shared. Preview it again.", async (signal) => {
      setPreview(undefined);
      try {
        await docFetch(path, shareCreated, {
          body: { recipient_user_id: recipient.id, review_token: copy.review_token },
          signal,
        });
      } catch (error) {
        if (!(error instanceof DocRequestFailed) || error.status !== 409) throw error;
        await review(recipient, signal);
        if (!signal.aborted) setNotice("The preview changed. Review it again before sharing.");
        return;
      }
      if (signal.aborted) return;
      setNotice("Copy shared.");
      setList(undefined);
      try {
        await loadShares(signal);
      } catch {
        if (!signal.aborted) setNotice("Copy shared. Active shares couldn’t be loaded.");
      }
    });
  }

  function revoke(id: string) {
    void run("The copy couldn’t be revoked. Try again.", async (signal) => {
      await docFetch(`${sharePath(id)}/revoke`, shareRevoked, { body: {}, signal });
      if (signal.aborted) return;
      setList((current) => current && { ...current, shares: current.shares.filter(({ share_id }) => share_id !== id) });
      setNotice("Copy revoked.");
    });
  }

  return (
    <dialog
      ref={dialog}
      className="dialog doc-chat__share-dialog"
      aria-labelledby={heading}
      onClose={onClose}
      onCancel={(event) => {
        if (busy && list) event.preventDefault();
      }}
    >
      <header>
        <h2 id={heading}>Share read-only copy</h2>
        <button
          type="button"
          className="v2-btn v2-btn--secondary"
          disabled={busy && !!list}
          onClick={() => dialog.current?.close()}
        >
          Close
        </button>
      </header>
      <div className="dialog-body">
        <p role="status">{notice || (busy && !list ? "Loading shares…" : "")}</p>
        {list ? (
          <>
            {list.recipients.length === 0 && <p>No partner is available for sharing.</p>}
            {list.recipients.map((recipient) => (
              <button
                className="v2-btn v2-btn--secondary"
                disabled={busy}
                type="button"
                key={recipient.id}
                onClick={() =>
                  void run("The preview couldn’t be loaded. Try again.", (signal) => review(recipient, signal))
                }
              >
                Preview for {recipient.name}
              </button>
            ))}
            {preview && (
              <div className="doc-chat__share-preview">
                <h3 tabIndex={-1} ref={previewHeading}>
                  Preview for {preview.recipient.name}
                </h3>
                <p>Check each question and answer, including pasted text.</p>
                <SharedTurns copy={preview.copy} preview />
                <button
                  className="v2-btn v2-btn--secondary"
                  type="button"
                  disabled={busy || !preview.copy.turns.length}
                  onClick={confirm}
                >
                  Confirm share
                </button>
              </div>
            )}
            {list.shares.length > 0 && (
              <ul aria-label="Active shares">
                {list.shares.map(({ share_id, recipient_user_id, created_at }) => {
                  const recipient = list.recipients.find(({ id }) => id === recipient_user_id)?.name ?? "your partner";
                  return (
                    <li className="doc-chat__share-entry" key={share_id}>
                      <div>
                        <strong>Shared with {recipient}</strong>
                        <div className="doc-chat__note">
                          <time dateTime={created_at}>{shareTime.format(new Date(created_at))}</time>
                        </div>
                      </div>
                      <button
                        className="v2-btn v2-btn--secondary"
                        type="button"
                        disabled={busy}
                        onClick={() => revoke(share_id)}
                      >
                        Revoke
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        ) : (
          !busy && (
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              onClick={() => void run("Shares couldn’t be loaded.", loadShares)}
            >
              Retry loading shares
            </button>
          )
        )}
      </div>
    </dialog>
  );
}

type SharedView = { kind: "loading" | "unavailable" | "failed" } | { kind: "ready"; copy: SharedCopy };

function SharedChat({ id, onUnavailable, windowNotice }: { id: string; onUnavailable(): void; windowNotice: string }) {
  const [view, setView] = useState<SharedView>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const lifetime = useRef<AbortController>(null);
  const path = sharePath(id);

  function unavailable() {
    setView({ kind: "unavailable" });
    setNotice("");
    onUnavailable();
  }

  async function read(signal: AbortSignal, changed = false) {
    if (!z.guid().safeParse(id).success) return unavailable();
    setView({ kind: "loading" });
    setNotice("");
    try {
      const copy = await docFetch(path, sharedCopy, { signal });
      if (signal.aborted) return;
      setView({ kind: "ready", copy });
      if (changed) setNotice("The copy changed. Review it again before continuing.");
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof DocRequestFailed && error.status === 404) unavailable();
      else setView({ kind: "failed" });
    }
  }

  const readFirst = useEffectEvent(read);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void readFirst(controller.signal);
    return () => controller.abort();
  }, []);

  async function continueChat(copy: SharedCopy) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || busy || !copy.turns.length) return;
    setBusy(true);
    setNotice("");
    try {
      const { conversation_id } = await docFetch(`${path}/continue`, shareContinued, {
        body: { review_token: copy.review_token },
        signal,
      });
      if (!signal.aborted) openDoc(chatHref(conversation_id));
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof DocRequestFailed && error.status === 409) await read(signal, true);
      else if (error instanceof DocRequestFailed && error.status === 404) unavailable();
      else setNotice("Couldn’t continue this chat. Try again.");
      if (!signal.aborted) setBusy(false);
    }
  }

  const message = {
    loading: "Loading shared conversation…",
    failed: "The shared conversation couldn’t be loaded.",
    unavailable: "Shared conversation unavailable.",
    ready: notice,
  }[view.kind];

  return (
    <section aria-label="Shared conversation" className="doc-chat__shared">
      <h2>Read-only copy</h2>
      {windowNotice && <p role="status">{windowNotice}</p>}
      <p role="status">{message}</p>
      {view.kind === "ready" && (
        <>
          <div className="doc-chat__scroll">
            <div>
              <SharedTurns copy={view.copy} />
            </div>
          </div>
          <div className="doc-chat__actions">
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              disabled={busy || !view.copy.turns.length}
              onClick={() => void continueChat(view.copy)}
            >
              Continue in my own chat
            </button>
          </div>
        </>
      )}
      {view.kind === "failed" && (
        <button
          className="v2-btn v2-btn--secondary"
          type="button"
          onClick={() => lifetime.current && void read(lifetime.current.signal)}
        >
          Retry loading
        </button>
      )}
    </section>
  );
}

function DocApprovalCard({ scope, onDecided }: { scope: ApprovalScope; onDecided: () => void }) {
  const primary = usePrimaryClass();
  const request = useRef<AbortController | null>(null);
  const [pending, setPending] = useState<{ decision: ApprovalDecision; idempotency_key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState("");
  useEffect(() => () => request.current?.abort(), []);

  async function submit(decision: ApprovalDecision) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const body = pending ?? { decision, idempotency_key: crypto.randomUUID() };
    setPending(body);
    setBusy(true);
    try {
      const { result } = await docFetch(`/approvals/${encodeURIComponent(scope.id)}/decision`, approvalReceipt, {
        body,
        signal: controller.signal,
      });
      if (result.id !== scope.id || result.decision !== body.decision) throw Error("Invalid Doc approval receipt");
      if (!controller.signal.aborted) onDecided();
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof DocRequestFailed && error.status >= 400 && error.status < 500 && error.status !== 429) {
        const code = z.object({ error: z.string() }).safeParse(error.payload).data?.error;
        setRefusal(
          code === "doc_approval_expired" ? "Doc lost this turn; ask again" : "Doc couldn’t apply this decision.",
        );
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (refusal) return <p role="status">{refusal}</p>;
  const previewUnavailable = scope.capability === "file_write" && !scope.file_write && !scope.file;
  return (
    <section
      className="v2-decision-card doc-chat__proposal doc-chat__approval"
      aria-labelledby={`approval-${scope.id}`}
    >
      <h2 id={`approval-${scope.id}`}>Approve Doc action</h2>
      <ApprovalDetails scope={scope} />
      {previewUnavailable && <p role="status">The exact file preview is unavailable.</p>}
      <div className="doc-chat__approval-actions">
        {pending ? (
          <button className={primary} type="button" disabled={busy} onClick={() => void submit(pending.decision)}>
            {busy ? "Saving decision…" : "Retry approval"}
          </button>
        ) : (
          <>
            <button className="v2-btn v2-btn--secondary" type="button" onClick={() => void submit("deny")}>
              Deny
            </button>
            <button
              className={primary}
              type="button"
              disabled={previewUnavailable}
              onClick={() => void submit("approve")}
            >
              Approve
            </button>
          </>
        )}
      </div>
    </section>
  );
}

function preferenceSummary(suggestion: z.infer<typeof preferenceProposal>) {
  return `${suggestion.label} · ${suggestion.value_label} · ${suggestion.scope === "team" ? "Team" : "Personal"}`;
}

function SavedProposal({
  result,
  suggestion,
  turnId,
}: {
  result: Exclude<Confirmation, KnowledgeReceipt | { kind: "debrief" }>;
  suggestion: Proposal;
  turnId: string;
}) {
  if (suggestion.kind === "save_plan")
    return result.kind === suggestion.kind ? <SavedPlan turnId={turnId} plan={suggestion} receipt={result} /> : null;
  if (result.kind !== suggestion.kind) return null;
  if (suggestion.kind === "preference")
    return (
      <p className="doc-chat__saved" data-tone="ok">
        <Icon path={icons.check} />
        <span>
          {suggestion.value === null ? "Restored default" : proposalCopy.preference.saved} ·{" "}
          {preferenceSummary(suggestion)}
        </span>
      </p>
    );
  if (result.kind === "preference") return null;
  const { target } = suggestion;
  const href = recordHref(result.href);
  if (keptSavedDraft(result))
    return (
      <p className="doc-chat__saved">
        Opened your saved draft. Doc’s new wording wasn’t used.
        {href && (
          <a className="doc-chat__action" href={href}>
            Open reply review
          </a>
        )}
      </p>
    );
  return (
    <p className="doc-chat__saved" data-tone="ok">
      <Icon path={icons.check} />
      <span>
        {proposalCopy[result.kind].saved} {href ? <a href={href}>{target.label}</a> : target.label}
      </span>
    </p>
  );
}

function readProposalDraft(storage: TextDraft, suggestion: Proposal): ProposalDraft {
  const { kind, target, ...initial } =
    suggestion.kind === "preference" || suggestion.kind === "save_plan"
      ? { kind: suggestion.kind, target: null }
      : suggestion;
  const schema = {
    save_plan: planDraft,
    preference: preferenceDraftEdits,
    note: noteFields,
    next_step: stepFields,
    reply_draft: replyFields.extend(attribution).transform(readProposalReply),
    reply_revision: storedReplyRevision.transform(readProposalReply),
  }[kind];
  const fallback = {
    edits: schema.parse(
      suggestion.kind === "save_plan"
        ? { lines: suggestion.lines.map(({ line_id }) => ({ line_id, selected: true })) }
        : initial,
    ),
  };
  const stored = storage.read();
  if (!stored) return fallback;
  try {
    return proposalDraft.extend({ edits: schema }).safeParse(JSON.parse(stored)).data ?? fallback;
  } catch {
    return fallback;
  }
}

const saveResponse = z.object({ result: confirmation });
const docRefusal = z.object({ error: z.string() });
const secondOpinionRefusal = docRefusal.extend({ fields: z.array(z.string()).optional(), hint: z.string().optional() });
const saveRefusal = docRefusal.extend({
  href: z.string().optional(),
  fields: z.array(z.string()).optional(),
  hint: z.string().optional(),
  next_step_id: z.guid().nullish(),
});
const saveUncertain = "Doc couldn’t tell if this saved. Try again.";

function conflictCode(error: unknown) {
  if (error instanceof DocRequestFailed && error.status === 409) {
    return docRefusal.safeParse(error.payload).data?.error;
  }
}

type EmailDraft = z.infer<typeof docEmailDraft>;
type EmailValues = z.infer<typeof emailValues>;
type EmailField = z.infer<typeof emailField>;
type EmailRevision = z.infer<typeof emailRevisionContext>;
type EmailRevisionSelection = { context: EmailRevision; stale: boolean };
type EmailInputs = Record<EmailField, string>;
type DraftTextWithProvenance = DraftText & { provenance: DraftProvenance };
type EmailEdits = { provenance: DraftProvenance; version: number; values: Partial<EmailInputs> };
const emailCommand = z.object({ idempotency_key: z.guid(), version: draftVersion });
const pendingEmailAction = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("approval"),
    body: emailCommand.extend({ ...attribution, ...emailValues.shape, cc: z.string().min(1) }),
  }),
  z.object({
    kind: z.literal("retry"),
    copyId: z.guid(),
    body: emailCommand.extend({ attempt_id: z.guid(), previous_attempt_id: z.guid() }),
  }),
]);
type PendingEmailAction = z.infer<typeof pendingEmailAction>;
type EmailAction =
  | {
      kind: "edit";
      body: z.infer<typeof emailCommand> & Partial<EmailValues> & ReturnType<typeof serializeDraftProvenance>;
      revise: boolean;
    }
  | PendingEmailAction;
type EmailNotice =
  | { kind: "message" | "stale"; text: string }
  | { kind: "recipient_blocked"; holdReason: string | null }
  | { kind: "uncertain"; text: string; action: EmailAction };

const emailFieldLabels = { recipients: "To", subject: "Subject", body: "Body" };
const emailOutcomes = {
  confirmed_sent: { label: "Confirmed sent", icon: icons.check },
  pending: { label: "Pending", icon: icons.clock },
  failed: { label: "Failed", icon: icons.remove },
};
const emailRefusal = docRefusal.extend({ reason: z.string().optional(), hold_reason: z.string().nullish() });
const emailCheckLabel = { edit: "Check edits", approval: "Check approval" };
const emailDestination = {
  client: "/clients?record=",
  deal: "/deals?deal=",
  lead: "/leads?lead=",
  vendor: "/vendors?record=",
};
const recipientBlocked = "This recipient is blocked from receiving email.";
const emailFailureReasons = new Map([
  ["recipient_blocked", recipientBlocked],
  ["destination_unavailable", "The record this email belongs to is no longer available."],
]);

function unconfirmedEmailAction(action: EmailAction): EmailNotice {
  return { kind: "uncertain", text: "Doc couldn’t confirm what happened. Check the same request again.", action };
}

function readPendingEmailAction(storage: TextDraft) {
  return pendingEmailAction.safeParse(readDraftJson(storage.read())).data;
}

function recoverEmailAction(draft: EmailDraft, storage: (id: string) => TextDraft) {
  if (!draft.approved) {
    const action = readPendingEmailAction(storage(draft.id));
    return action?.kind === "approval" ? action : undefined;
  }
  for (const copy of draft.copies) {
    if (copy.outcome !== "failed" || copy.review_required_at) continue;
    const action = readPendingEmailAction(storage(copy.draft_id));
    if (
      action?.kind === "retry" &&
      action.copyId === copy.draft_id &&
      action.body.previous_attempt_id === copy.attempt_id
    ) {
      return action;
    }
  }
}

function emailWriteNotice(error: unknown, action: EmailAction): EmailNotice {
  if (error instanceof DocRequestFailed) {
    const refusal = emailRefusal.safeParse(error.payload).data;
    if (refusal?.error === "guidance_changed") {
      return { kind: "message", text: "The guidance for this email changed. Ask Doc for a fresh draft." };
    }
    if (refusal?.reason === "recipient_blocked" || refusal?.error === "recipient_blocked") {
      return { kind: "recipient_blocked", holdReason: refusal.hold_reason ?? null };
    }
    if (refusal?.reason === "destination_unavailable" || error.status === 404) {
      return { kind: "message", text: "This email draft or its destination is no longer available." };
    }
    if (error.status === 409) {
      return { kind: "stale", text: "This email draft changed. Load the latest draft and review your edits." };
    }
    if (error.status === 400 || error.status === 422) {
      return {
        kind: "message",
        text:
          action.kind === "retry"
            ? "This copy couldn’t be retried. Open the chat again to check its status."
            : "Check the To addresses, the subject length and the body, then try again.",
      };
    }
  }
  return unconfirmedEmailAction(action);
}

function emailRecipients(value: string) {
  return value
    .split(/[\s,;]+/u)
    .filter(Boolean)
    .map((address) => address.toLowerCase());
}

function EmailDraftCard({
  draft,
  vendorOutreach,
  targetLabel,
  disabled,
  storage,
  onRevise,
  onOutreachRefused,
}: {
  draft: EmailDraft;
  vendorOutreach: VendorOutreachSession | undefined;
  targetLabel: string | undefined;
  storage: (field: "doc-email-action", id: string) => TextDraft;
  disabled: boolean;
  onRevise: ((draft: EmailDraft) => void) | undefined;
  onOutreachRefused: () => void;
}) {
  const primary = usePrimaryClass();
  const actionStorage = useCallback((id: string) => storage("doc-email-action", id), [storage]);
  const [updated, setUpdated] = useState<EmailDraft>();
  const [notice, setNotice] = useState<EmailNotice | undefined>(() => {
    const recovered = recoverEmailAction(draft, actionStorage);
    return recovered && unconfirmedEmailAction(recovered);
  });
  const [edits, setEdits] = useState<EmailEdits | undefined>(() => {
    const approval = notice?.kind === "uncertain" && notice.action.kind === "approval" ? notice.action.body : undefined;
    return (
      approval && {
        version: approval.version,
        provenance: readDraftProvenance(approval.rewrite_id),
        values: { recipients: approval.recipients.join(", "), subject: approval.subject, body: approval.body },
      }
    );
  });
  const [busy, setBusy] = useState(false);
  const [previous, setPrevious] = useState<{ text: DraftTextWithProvenance; applied: DraftTextWithProvenance }>();
  const request = useRef<AbortController>(null);
  const fieldId = useId();
  const card = updated && updated.version >= draft.version ? updated : draft;
  const path = `/email-drafts/${card.id}`;
  const destination = emailDestination[card.target_kind] + card.target_id;
  const pending = card.copies.some(({ outcome, review_required_at }) => outcome === "pending" && !review_required_at);
  const inputs = { recipients: card.recipients.join(", "), subject: card.subject, body: card.body, ...edits?.values };
  const provenance = edits?.provenance ?? manualDraft;
  const text = useMemo(
    () => ({ subject: inputs.subject, body: inputs.body, provenance }),
    [inputs.subject, inputs.body, provenance],
  );
  const undo =
    previous?.applied.subject === text.subject && previous.applied.body === text.body ? previous.text : undefined;
  const locked = disabled || busy || notice?.kind === "uncertain" || notice?.kind === "stale";
  const chooseVendorRecipients = card.target_kind === "vendor" && !card.approved;
  const eligibleContacts = vendorOutreach?.eligible_contacts ?? [];
  const draftRecipients = emailRecipients(inputs.recipients);
  const selectedRecipients = chooseVendorRecipients
    ? draftRecipients.filter((recipient) => eligibleContacts.some(({ email }) => email === recipient))
    : draftRecipients;
  const recipientsEligible = selectedRecipients.length > 0;
  const version = edits?.version ?? card.version;

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (card.approved) actionStorage(card.id).write("");
    for (const copy of card.copies) {
      const slot = actionStorage(copy.draft_id);
      const action = readPendingEmailAction(slot);
      if (
        action?.kind === "retry" &&
        (copy.outcome !== "failed" || copy.review_required_at || copy.attempt_id !== action.body.previous_attempt_id)
      ) {
        slot.write("");
      }
    }
  }, [card, actionStorage]);
  useEffect(() => {
    if (!pending || busy || notice?.kind === "uncertain") return;
    return refreshWhileVisible(
      async (signal) => {
        try {
          const current = await docFetch(path, docEmailDraft, { signal, boundRead: true });
          if (!signal.aborted && !request.current) setUpdated(current);
        } catch (error) {
          reportDocReadFailure("refresh pending email", error, signal);
        }
      },
      { immediate: false, delay: (visibleMs) => (visibleMs < 60_000 ? 5_000 : 30_000) },
    );
  }, [path, pending, busy, notice?.kind]);

  function change(field: EmailField, value: string) {
    setPrevious(undefined);
    setEdits((previous) => {
      const provenance = previous?.provenance ?? manualDraft;
      return {
        version: previous?.version ?? card.version,
        provenance: field === "body" ? editDraftBody(provenance) : provenance,
        values: { ...previous?.values, [field]: value },
      };
    });
    setNotice(undefined);
  }

  async function work(task: (signal: AbortSignal) => Promise<void>) {
    if (disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      await task(controller.signal);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function applyRewrite(next: DraftTextWithProvenance, restore?: DraftTextWithProvenance) {
    setPrevious(restore && { text: restore, applied: next });
    setEdits({
      version,
      provenance: next.provenance,
      values: { ...edits?.values, subject: next.subject, body: next.body },
    });
    setNotice(undefined);
  }

  function submit(action: EmailAction) {
    void work(async (signal) => {
      setNotice(undefined);
      const slot =
        action.kind === "edit" ? undefined : actionStorage(action.kind === "retry" ? action.copyId : card.id);
      slot?.write(JSON.stringify(action));
      try {
        if (action.kind === "retry") {
          const receipt = await docFetch(`/api/engine/reply-drafts/${action.copyId}/retry`, emailRetryReceipt, {
            body: action.body,
            signal,
          });
          setUpdated({
            ...card,
            copies: card.copies.map((copy) =>
              copy.draft_id === receipt.draft_id
                ? {
                    ...copy,
                    ...receipt,
                    outcome: "pending",
                    // eslint-disable-next-line no-restricted-syntax -- The successor stays ineligible until the Engine reports a fresh failure.
                    retry_eligible: false,
                    refusal_reason: null,
                    failure_reason: null,
                  }
                : copy,
            ),
          });
        } else {
          const saved = await docFetch(`${path}/${action.kind}`, docEmailDraft, { body: action.body, signal });
          setUpdated(saved);
          setPrevious(undefined);
          setEdits(undefined);
          if (action.kind === "edit") {
            if (action.revise && !saved.approved) onRevise?.(saved);
            else setNotice({ kind: "message", text: "Draft saved." });
            return;
          }
        }
      } catch (error) {
        if (!signal.aborted) {
          const next = emailWriteNotice(error, action);
          if (next.kind !== "uncertain") slot?.write("");
          setNotice(next);
          if (
            card.target_kind === "vendor" &&
            action.kind !== "edit" &&
            (next.kind === "recipient_blocked" || (error instanceof DocRequestFailed && error.status === 409))
          ) {
            onOutreachRefused();
          }
        }
        return;
      }
      slot?.write("");
      try {
        const current = await docFetch(path, docEmailDraft, { signal, boundRead: true });
        if (!signal.aborted) setUpdated(current);
      } catch (error) {
        reportDocReadFailure("read email after reconciliation", error, signal);
      }
    });
  }

  function save(kind: "edit" | "approval", revise = false) {
    if (locked || card.approved || (chooseVendorRecipients && !recipientsEligible)) return;
    const recipients = selectedRecipients;
    if (!recipients.length || !inputs.subject.trim() || !inputs.body.trim()) {
      setNotice({ kind: "message", text: "Enter at least one To address, a subject and an email body." });
      return;
    }
    const command = { idempotency_key: crypto.randomUUID(), version, ...serializeDraftProvenance(provenance) };
    if (kind === "approval") {
      if (!card.cc) return;
      submit({ kind, body: { ...command, recipients, subject: inputs.subject, body: inputs.body, cc: card.cc } });
    } else if (edits) {
      submit({
        kind,
        revise,
        body: {
          ...command,
          ...(edits.values.recipients !== undefined && { recipients }),
          ...(edits.values.subject !== undefined && { subject: inputs.subject }),
          ...(edits.values.body !== undefined && { body: inputs.body }),
        },
      });
    } else if (revise) {
      onRevise?.(card);
    }
  }

  function loadLatest() {
    void work(async (signal) => {
      try {
        const current = await docFetch(path, docEmailDraft, { signal });
        setUpdated(current);
        setPrevious(undefined);
        setEdits(
          (previous) =>
            previous && {
              ...previous,
              version: current.version,
              provenance: rebaseDraftProvenance(previous.provenance),
            },
        );
        setNotice({
          kind: "message",
          text:
            current.approved && edits
              ? "This draft was already approved. Your unsaved edits are shown below."
              : "Latest email draft loaded. Review it before continuing.",
        });
      } catch {
        if (!signal.aborted)
          setNotice({ kind: "stale", text: "The latest draft couldn’t be loaded. Your edits are still here." });
      }
    });
  }

  const check = notice?.kind === "uncertain" ? notice.action : undefined;
  const reviewedCc = check?.kind === "approval" ? check.body.cc : card.cc;
  const noticeText =
    notice?.kind === "recipient_blocked"
      ? notice.holdReason || vendorOutreach?.hold_reason || recipientBlocked
      : notice?.text;
  function emailInput(field: EmailField) {
    const id = `${fieldId}-${field}`;
    const props = {
      id,
      value: inputs[field],
      readOnly: card.approved,
      onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        change(field, event.currentTarget.value),
    };
    return (
      <div className="doc-chat__email-field">
        <label htmlFor={id}>{emailFieldLabels[field]}</label>
        {field === "body" ? <textarea {...props} /> : <input {...props} />}
      </div>
    );
  }

  return (
    <section className="v2-decision-card doc-chat__proposal doc-chat__email" aria-label="Email draft">
      <h3>Email draft</h3>
      <p className="doc-chat__proposal-for">
        Email from your CARR mailbox · saved to{" "}
        <a className="doc-chat__action" href={destination}>
          {targetLabel ?? `the ${card.target_kind}`}
        </a>{" "}
        when sent
      </p>
      {chooseVendorRecipients && (
        <fieldset disabled={locked} className="doc-chat__vendor-recipients">
          <legend>To</legend>
          {eligibleContacts.map(({ contact_id, email, name }) => (
            <label key={`${contact_id}:${email}`}>
              <input
                type="checkbox"
                checked={selectedRecipients.includes(email)}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  const addresses = eligibleContacts
                    .map((contact) => contact.email)
                    .filter((address) => (address === email ? checked : selectedRecipients.includes(address)));
                  change("recipients", [...new Set(addresses)].join(", "));
                }}
              />
              <span>
                <span>{name}</span>
                <small>{email}</small>
              </span>
            </label>
          ))}
          {!notice && !recipientsEligible && (
            <p role="status">
              {vendorOutreach?.hold_reason ??
                (eligibleContacts.length ? "Choose an eligible contact." : "No eligible contacts are available.")}
            </p>
          )}
        </fieldset>
      )}
      <fieldset disabled={!card.approved && locked}>
        {!chooseVendorRecipients && emailInput("recipients")}
        {!card.approved && (
          <div className="doc-chat__email-field">
            <label htmlFor={`${fieldId}-cc`}>Cc</label>
            <input
              id={`${fieldId}-cc`}
              value={reviewedCc ?? ""}
              placeholder="Partner work address unavailable"
              readOnly
            />
          </div>
        )}
        {emailInput("subject")}
        {emailInput("body")}
      </fieldset>
      {!card.approved && (
        <DraftSteering
          target={{ kind: "doc_email", draft_id: card.id, version }}
          liveVersion={String(card.version)}
          owner={edits ?? card}
          text={text}
          disabled={locked || version !== card.version}
          apply={({ subject, body, rewrite_id }) =>
            applyRewrite({ subject, body, provenance: readDraftProvenance(rewrite_id) }, text)
          }
          undo={undo && (() => applyRewrite(undo))}
        />
      )}
      {noticeText && <p role="alert">{noticeText}</p>}
      {notice?.kind === "stale" && (
        <div className="doc-chat__waiting-actions">
          <button type="button" className="v2-btn v2-btn--secondary" disabled={busy || disabled} onClick={loadLatest}>
            Load latest draft
          </button>
        </div>
      )}
      {!card.approved && (
        <div className="doc-chat__waiting-actions">
          {onRevise && (
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              onClick={() => save("edit", true)}
              disabled={locked || (chooseVendorRecipients && !recipientsEligible)}
            >
              Ask Doc to revise
            </button>
          )}
          {edits && !check && (
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              onClick={() => save("edit")}
              disabled={locked || (chooseVendorRecipients && !recipientsEligible)}
            >
              Save draft
            </button>
          )}
          {check && check.kind !== "retry" ? (
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              onClick={() => submit(check)}
              disabled={busy || disabled}
            >
              {emailCheckLabel[check.kind]}
            </button>
          ) : (
            <button
              type="button"
              className={primary}
              onClick={() => save("approval")}
              disabled={!reviewedCc || locked || (chooseVendorRecipients && !recipientsEligible)}
            >
              Approve and send
            </button>
          )}
        </div>
      )}
      {card.copies.length > 0 && (
        <ul className="doc-chat__email-copies" aria-label="Send outcomes">
          {card.copies.map((copy) => {
            const { label, icon } = copy.review_required_at
              ? { label: "Needs review", icon: icons.clock }
              : emailOutcomes[copy.outcome];
            const previous = copy.attempt_id;
            const filedEmail = copy.email_activity_id;
            const filedLink = filedEmail
              ? `${destination}${card.target_kind === "deal" ? "&tab=activity" : ""}&email=${filedEmail}`
              : destination;
            const failure = copy.failure_reason || copy.refusal_reason;
            const reason = failure && (emailFailureReasons.get(failure) ?? failure);
            const replay =
              !copy.review_required_at &&
              copy.outcome === "failed" &&
              check?.kind === "retry" &&
              check.copyId === copy.draft_id
                ? check
                : undefined;
            return (
              <li key={copy.draft_id}>
                <span>{copy.recipient}</span>
                {copy.outcome === "confirmed_sent" ? (
                  <a className="doc-chat__email-outcome doc-chat__action" data-outcome={copy.outcome} href={filedLink}>
                    <Icon path={icon} /> {label}
                  </a>
                ) : (
                  <span className="doc-chat__email-outcome" data-outcome={copy.outcome}>
                    <Icon path={icon} /> {label}
                  </span>
                )}
                {copy.outcome === "failed" && reason && <small>{reason}</small>}
                {replay ? (
                  <button
                    type="button"
                    className="v2-btn v2-btn--secondary"
                    disabled={busy || disabled}
                    onClick={() => submit(replay)}
                  >
                    Check retry
                  </button>
                ) : !copy.review_required_at && copy.outcome === "failed" && copy.retry_eligible && previous ? (
                  <button
                    type="button"
                    className="v2-btn v2-btn--secondary"
                    disabled={locked}
                    onClick={() =>
                      submit({
                        kind: "retry",
                        copyId: copy.draft_id,
                        body: {
                          idempotency_key: crypto.randomUUID(),
                          version: copy.version,
                          previous_attempt_id: previous,
                          attempt_id: crypto.randomUUID(),
                        },
                      })
                    }
                  >
                    Retry
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function draftConflict(error: unknown) {
  const code = conflictCode(error);
  if (code === "version_conflict") return "changed";
  if (code === "draft_changed") return "gone";
}

function proposalRefusal(error: DocRequestFailed, draftId?: string) {
  const conflict = draftId && draftConflict(error);
  if (conflict) {
    return {
      text: draftChangeText[conflict],
      link: { href: draftReviewHref(draftId), label: "Open fresh review" },
      requiresReview: true,
    };
  }
  const refusal = saveRefusal.safeParse(error.payload).data;
  const messages = new Map([
    ["subject", "Keep the subject under 998 characters."],
    ["body", "Enter a reply."],
    ["text", "Enter the note."],
    ["what", "Enter the next step."],
    ["due_on", "Choose a valid due date."],
  ]);
  if (refusal?.fields?.length && refusal.fields.every((field) => messages.has(field))) {
    return { text: refusal.fields.map((field) => messages.get(field)).join(" "), fields: refusal.fields };
  }
  if (error.status === 404) return { text: "This record is no longer available." };
  switch (refusal?.error) {
    case "open_step_exists": {
      const href = refusal.href && recordHref(refusal.href);
      return {
        text: "You already have an open next step on this record.",
        link: href ? { href, label: refusal.next_step_id ? "Open existing next step" : "Open record" } : undefined,
      };
    }
    case "guidance_changed":
      return { text: "The guidance for this task changed. Ask Doc for a fresh proposal." };
    case "target_changed":
      return { text: "This record has changed. Open the record or ask Doc again." };
    case "already_confirmed":
    case "key_reuse":
      return { text: "Reload this chat to check whether this suggestion was saved." };
    default:
      return { text: "Doc couldn’t save this. Check your edits and try again." };
  }
}

const planLineLabels = {
  new_deal: "New deal",
  client_contact: "Link client contact",
  critical_date: "Critical date",
  requirement_email: "Requirement email draft",
};

const planDateKinds = {
  loi_expiry: "LOI expiry",
  option_notice: "Option notice",
  lease_commencement: "Lease commencement",
  rent_start: "Rent start",
  lease_end: "Lease expiration",
  due_diligence: "Due diligence",
  phase_effective_date: "Phase effective date",
  other: "Other",
} satisfies Record<z.infer<typeof dateKind>, string>;

const planPhases = {
  pending: "Prospective client",
  research: "Research",
  site_selection: "Site selection",
  negotiation: "Negotiating",
  legal: "Legal",
  due_diligence: "Due diligence",
  closing: "Closing",
};

const planDealKinds = {
  lease: "Lease",
  purchase: "Purchase",
  sale_leaseback: "Sale-leaseback",
  build_to_suit: "Build-to-suit",
  other: "Other",
};
const planDealReasons = {
  start_up: "Start-up",
  relocation: "Relocation",
  expansion: "Expansion",
  renewal: "Renewal",
  additional_office: "Additional office",
};

function missingPlanDeal(line: PlanLine, draft: PlanDraft) {
  if (line.kind !== "requirement_email" || !("line_id" in line.target)) return false;
  const dealLine = line.target.line_id;
  return !draft.lines.some((row) => row.line_id === dealLine && row.selected);
}

function planSelection(plan: SavePlan, draft: PlanDraft) {
  const byId = new Map(draft.lines.map((row) => [row.line_id, row]));
  return plan.lines.flatMap((line) => {
    const row = byId.get(line.line_id);
    if (!row?.selected || missingPlanDeal(line, draft)) return [];
    const { recipients, ...otherEdits } = row.edits ?? {};
    const edits =
      typeof recipients === "string" ? { ...otherEdits, recipients: emailRecipients(recipients) } : otherEdits;
    return [{ line_id: line.line_id, ...(Object.keys(edits).length > 0 && { edits }) }];
  });
}

function PlanSource({ item }: { item: AnswerSource }) {
  const href = sourceHref(item);
  return href ? <a href={href}>{item.label}</a> : item.label;
}

function PlanInput({
  label,
  value,
  onChange,
  type = "text",
  multiline = false,
  maxLength = 4000,
  optional = false,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "date";
  multiline?: boolean;
  maxLength?: number | null;
  optional?: boolean;
  options?: Record<string, string>;
}) {
  const id = useId();
  return (
    <label htmlFor={id}>
      {label}
      {options ? (
        <select id={id} required={!optional} value={value} onChange={(event) => onChange(event.currentTarget.value)}>
          {optional && <option value="">Not set</option>}
          {value && !Object.hasOwn(options, value) && <option value={value}>{value.replaceAll("_", " ")}</option>}
          {Object.entries(options).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </select>
      ) : multiline ? (
        <textarea
          id={id}
          value={value}
          required={!optional}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      ) : (
        <input
          id={id}
          type={type}
          value={value}
          required={!optional}
          maxLength={maxLength ?? undefined}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      )}
    </label>
  );
}

function PlanEditor({ plan, draft, onEdit }: { plan: SavePlan; draft: PlanDraft; onEdit: (draft: PlanDraft) => void }) {
  const byId = new Map(draft.lines.map((row) => [row.line_id, row]));
  const dealNames = new Map(
    plan.lines.flatMap((line) =>
      line.kind === "new_deal" ? [[line.line_id, byId.get(line.line_id)?.edits?.name ?? line.fields.name]] : [],
    ),
  );
  return (
    <ol className="doc-chat__plan-lines">
      {plan.lines.map((line) => {
        const row = byId.get(line.line_id);
        if (!row) return null;
        const missingDeal = missingPlanDeal(line, draft);
        const selected = row.selected && !missingDeal;
        function update(next: PlanDraft["lines"][number]) {
          onEdit({ lines: draft.lines.map((other) => (other.line_id === next.line_id ? next : other)) });
        }
        return (
          <li key={line.line_id}>
            <label className="doc-chat__plan-choice">
              <input
                type="checkbox"
                checked={selected}
                disabled={missingDeal}
                onChange={(event) => update({ ...row, selected: event.currentTarget.checked })}
              />
              {planLineLabels[line.kind]}
            </label>
            <p className="doc-chat__proposal-for">
              {line.kind === "new_deal" ? (
                <>
                  For <PlanSource item={line.client} />
                </>
              ) : (
                <>
                  {line.kind === "client_contact" && (
                    <>
                      <PlanSource item={line.contact} /> for{" "}
                    </>
                  )}
                  {line.kind === "critical_date" && "On "}
                  {line.kind === "requirement_email" && "For "}
                  {"line_id" in line.target ? (
                    dealNames.get(line.target.line_id) || "the proposed deal"
                  ) : (
                    <PlanSource item={line.target} />
                  )}
                </>
              )}
            </p>
            {missingDeal && row.selected && (
              <p className="doc-chat__proposal-for">Include the new deal to save this draft.</p>
            )}
            {line.kind !== "client_contact" && (
              <fieldset disabled={!selected}>
                <PlanFields line={line} edits={row.edits} onChange={(edits) => update({ ...row, edits })} />
              </fieldset>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function PlanFields({
  line,
  edits,
  onChange,
}: {
  line: Exclude<PlanLine, { kind: "client_contact" }>;
  edits: PlanDraft["lines"][number]["edits"];
  onChange: (edits: NonNullable<PlanDraft["lines"][number]["edits"]>) => void;
}) {
  function bind(field: string, original: string | null | undefined, optional = false) {
    return {
      value: (edits && Object.hasOwn(edits, field) ? edits[field] : original) ?? "",
      optional,
      onChange(value: string) {
        const edited = { ...edits };
        if (value === (original ?? "")) delete edited[field];
        else edited[field] = optional && value === "" ? null : value;
        onChange(edited);
      },
    };
  }
  if (line.kind === "requirement_email") {
    return (
      <>
        <PlanInput label="To" maxLength={null} {...bind("recipients", line.fields.recipients.join(", "))} />
        <PlanInput label="Subject" {...bind("subject", line.fields.subject)} />
        <PlanInput label="Body" multiline {...bind("body", line.fields.body)} />
      </>
    );
  }
  const { fields } = line;
  return line.kind === "new_deal" ? (
    <>
      <PlanInput label="Deal name" {...bind("name", line.fields.name)} />
      <PlanInput label="Owner" options={{ joe: "Joe", dell: "Dell" }} {...bind("owner", line.fields.owner)} />
      <PlanInput label="Phase" options={planPhases} {...bind("phase", line.fields.phase)} />
      <PlanInput label="Deal type" options={planDealKinds} {...bind("kind", fields.kind, true)} />
      <PlanInput label="Reason" options={planDealReasons} {...bind("reason", line.fields.reason, true)} />
    </>
  ) : (
    <>
      <PlanInput label="Date type" options={planDateKinds} {...bind("kind", fields.kind)} />
      <PlanInput label="Date" type="date" {...bind("due_on", line.fields.due_on)} />
      <PlanInput label="Source" {...bind("source", line.fields.source)} />
      <PlanInput label="Note" {...bind("note", line.fields.note, true)} />
    </>
  );
}

const planSavedLabels = {
  new_deal: "Deal saved",
  client_contact: "Client contact linked",
  critical_date: "Critical date saved",
  requirement_email: "Requirement email draft saved",
};

const planDateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

function savedPlanTarget(plan: SavePlan, receipt: SavePlanReceipt, target: z.infer<typeof planTarget>) {
  if ("ref" in target) return target.label;
  const deal = receipt.lines.find((line) => line.line_id === target.line_id);
  const proposed = plan.lines.find((line) => line.line_id === target.line_id);
  return (
    (deal?.status === "applied" && deal.result.kind === "new_deal" ? deal.result.fields?.name : undefined) ??
    (proposed?.kind === "new_deal" ? proposed.fields.name : undefined)
  );
}

function savedPlanIdentity(
  proposed: PlanLine,
  result: z.infer<typeof savedPlanResult>,
  plan: SavePlan,
  receipt: SavePlanReceipt,
) {
  switch (proposed.kind) {
    case "new_deal":
      return (result.kind === "new_deal" ? result.fields?.name : undefined) ?? proposed.fields.name;
    case "client_contact":
      return (result.kind === "client_contact" ? result.contact_label : undefined) ?? proposed.contact.label;
    case "requirement_email":
      return savedPlanTarget(plan, receipt, proposed.target) ?? "Deal";
    case "critical_date": {
      const { kind, due_on } = (result.kind === "critical_date" ? result.fields : undefined) ?? proposed.fields;
      return `${planDateKinds[kind]} on ${planDateFormat.format(new Date(due_on))}`;
    }
  }
}

function AppliedPlanLine({
  turnId,
  line,
  identity,
}: {
  turnId: string;
  line: Extract<SavedPlanLine, { status: "applied" }>;
  identity: string;
}) {
  const [state, setState] = useState<"saved" | "undoing" | "undone" | "changed" | "retry">("saved");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const { line_id, result, undo } = line;
  const href = result.kind === "requirement_email" ? emailDestination.deal + result.deal_id : recordHref(result.href);
  const undone = line.undone || state === "undone";
  const undoLabel = state === "undoing" ? "Undoing…" : state === "retry" ? "Retry Undo" : "Undo";
  async function revert() {
    if (!undo || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState("undoing");
    try {
      const reply = await docFetch(
        `${confirmationPath(turnId)}/${encodeURIComponent(line_id)}/undo`,
        planUndoResponse,
        { body: undo, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (reply.result.line_id !== line_id || reply.result.id !== result.id || reply.result.deal_id !== result.deal_id)
        throw Error("Invalid Doc undo receipt");
      setState("undone");
    } catch (error) {
      if (!controller.signal.aborted) setState(draftConflict(error) === "changed" ? "changed" : "retry");
    } finally {
      request.current = null;
    }
  }

  return (
    <>
      <p className="doc-chat__saved" data-tone="ok">
        <Icon path={icons.check} />
        <span>
          {undone
            ? result.kind === "client_contact"
              ? "Contact link undone"
              : "Critical date undone"
            : planSavedLabels[result.kind]}
          {" · "}
          {identity}
          {result.kind === "requirement_email" && " · Saved for review"}
          {href && (
            <>
              {" "}
              · <a href={href}>Open deal</a>
            </>
          )}
        </span>
        {undo &&
          (result.kind === "client_contact" || result.kind === "critical_date") &&
          !undone &&
          state !== "changed" && (
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              aria-label={`${undoLabel} ${identity}`}
              onClick={() => void revert()}
              disabled={state === "undoing"}
            >
              {undoLabel}
            </button>
          )}
      </p>
      {!undone && state === "changed" && <p role="alert">The deal has changed. Open the deal to review it.</p>}
      {!undone && state === "retry" && <p role="alert">Doc couldn’t tell if this was undone. Try again.</p>}
    </>
  );
}

function planFailure(error: string) {
  switch (error) {
    case "guidance_changed":
      return "The guidance for this task changed. Ask Doc for a fresh proposal.";
    case "target_changed":
    case "version_conflict":
      return "The record has changed.";
    case "deal_name_exists":
      return "A deal with this name already exists.";
    default:
      return "Doc couldn’t save this change.";
  }
}

function SavedPlan({ turnId, plan, receipt }: { turnId: string; plan: SavePlan; receipt: SavePlanReceipt }) {
  const byId = new Map(receipt.lines.map((line) => [line.line_id, line]));
  const rows = plan.lines.map((proposed) => {
    const line = byId.get(proposed.line_id);
    return {
      proposed,
      line,
      identity: line?.status === "applied" ? savedPlanIdentity(proposed, line.result, plan, receipt) : "",
    };
  });
  return (
    <div className="doc-chat__proposal">
      <ol className="doc-chat__plan-lines" aria-label="Save results">
        {rows.map((row, index) => {
          const { proposed, line, identity } = row;
          if (!line) return null;
          const repeated = rows.some(
            (other) => other !== row && other.line?.status === "applied" && other.identity === identity,
          );
          return (
            <li key={line.line_id}>
              {line.status === "applied" ? (
                <AppliedPlanLine
                  turnId={turnId}
                  line={line}
                  identity={repeated ? `${identity} (change ${index + 1})` : identity}
                />
              ) : (
                <p>
                  {proposed.kind === "critical_date"
                    ? planDateKinds[proposed.fields.kind]
                    : planLineLabels[proposed.kind]}
                  {" · "}
                  {line.status === "failed"
                    ? planFailure(line.error)
                    : line.status === "blocked"
                      ? "Didn’t run"
                      : "Skipped"}
                </p>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function planEmailLine(result: Confirmation | null | undefined) {
  if (result?.kind !== "save_plan") return;
  const line = result.lines.find((line) => line.status === "applied" && line.result.kind === "requirement_email");
  return line?.status === "applied" ? line : undefined;
}

function turnEmailTarget(turn: Turn, draft: EmailDraft) {
  const plan = turn.answer?.proposal;
  const receipt = turn.confirmation;
  const emailLine = planEmailLine(receipt);
  if (
    plan?.kind === "save_plan" &&
    receipt?.kind === "save_plan" &&
    emailLine?.status === "applied" &&
    draft.target_kind === "deal" &&
    emailLine.result.id === draft.id &&
    emailLine.result.deal_id === draft.target_id
  ) {
    const line = plan.lines.find((line) => line.line_id === emailLine.line_id);
    if (line?.kind === "requirement_email") {
      return {
        label: savedPlanTarget(plan, receipt, line.target),
        revision: { kind: "deal", id: draft.target_id, skill: "requirement_email" } satisfies z.infer<
          typeof emailSkill
        >,
      };
    }
  }
  const source = turn.answer?.sources.find(({ ref }) => ref.kind === draft.target_kind && ref.id === draft.target_id);
  const context = emailSkill.safeParse(turn.context).data;
  return {
    label: source?.label,
    revision: context?.kind === draft.target_kind && context.id === draft.target_id ? context : undefined,
  };
}

function TurnEmailCard({
  turn,
  conversationId,
  vendorOutreach,
  storage,
  disabled,
  onRevise,
  onOutreachRefused,
}: {
  turn: Turn;
  conversationId: string;
  vendorOutreach: VendorOutreachSession | undefined;
  storage: (field: "doc-email-action", id: string) => TextDraft;
  disabled: boolean;
  onRevise: (draft: EmailDraft, context: z.infer<typeof emailSkill>) => void;
  onOutreachRefused: () => void;
}) {
  const [readback, setReadback] = useState<EmailDraft | "failed">();
  const draft = turn.email_draft ?? (readback === "failed" ? undefined : readback);
  const saved = planEmailLine(turn.confirmation)?.result;
  const turnId = turn.id;
  useEffect(() => {
    if (draft || !saved || readback === "failed") return;
    const controller = new AbortController();
    const { signal } = controller;
    void docFetch(`/email-drafts/${turnId}`, docEmailDraft, { signal, boundRead: true })
      .then((card) => {
        if (signal.aborted) return;
        if (
          card.id !== saved.id ||
          card.conversation_id !== conversationId ||
          card.target_kind !== "deal" ||
          card.target_id !== saved.deal_id
        ) {
          throw Error("Invalid saved email draft");
        }
        setReadback(card);
      })
      .catch(() => {
        if (!signal.aborted) setReadback("failed");
      });
    return () => controller.abort();
  }, [conversationId, draft, readback, saved, turnId]);

  if (!draft) {
    return (
      readback === "failed" && (
        <p role="alert">
          Doc couldn’t open the saved email draft.{" "}
          <button className="v2-btn v2-btn--secondary" type="button" onClick={() => setReadback(undefined)}>
            Retry loading email draft
          </button>
        </p>
      )
    );
  }
  if (draft.conversation_id !== conversationId) return null;
  if (draft.unavailable)
    return (
      <section aria-label="Email needs review">
        <p>The source changed. Review the evidence before sending.</p>
        {draft.subject && <p>{draft.subject}</p>}
        {draft.body && <p style={{ whiteSpace: "pre-wrap" }}>{draft.body}</p>}
      </section>
    );
  const { label, revision } = turnEmailTarget(turn, draft);
  return (
    <EmailDraftCard
      draft={draft}
      storage={storage}
      targetLabel={label}
      vendorOutreach={
        draft.target_kind === "vendor" && vendorOutreach?.record.ref.id === draft.target_id ? vendorOutreach : undefined
      }
      disabled={disabled}
      onRevise={revision ? (card) => onRevise(card, revision) : undefined}
      onOutreachRefused={onOutreachRefused}
    />
  );
}

function matchesArtifactReceipt(result: SkillReceipt, artifact: SkillArtifact) {
  if (result.kind !== artifact.kind || result.deal_id !== artifact.deal_id) return false;
  if (result.kind !== "website_publish") return result.href === `/api/engine/documents/${result.document_id}`;
  const url = URL.parse(result.client_portal_url);
  return Boolean(
    url?.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname.startsWith("/w/") &&
      z.guid().safeParse(url.pathname.slice(3)).success,
  );
}

type WebsitePreview =
  | { kind: "closed" | "loading" | "failed" }
  | { kind: "ready"; html: string; review?: { digest: string; photos: boolean } };

// A srcdoc frame does not receive the artifact response's security headers.
const websitePreviewPolicy = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer">`;
const templateFormat = {
  docx: { label: "Word", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  xlsx: { label: "Excel", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
};
const destinationDeal = z.object({ deal_id: z.guid(), name: z.string().min(1) });

function readDraftJson(value: string): unknown {
  if (!value) return undefined;
  try {
    return JSON.parse(value);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

const localMode = z.enum(["local_only", "both"]);
const localStart = z.object({ operation_id: z.guid() });
const localFiling = localStart.extend({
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
const filingReasons: Record<string, string> = {
  mac_offline: "Your linked Mac is offline.",
  resolving_target: "Checking the folder on your Mac…",
  work_in_progress: "Your Mac is preparing the save.",
  receipt_pending: "Waiting for your Mac to verify whether the file was saved.",
  write_failed: "The Mac couldn’t write the file.",
  artifact_unavailable: "The exact file couldn’t be read.",
  grant_revoked: "The local approval was revoked.",
  claim_superseded: "This local approval has ended. Review it again to save.",
  already_confirmed: "This document was already filed in Deal Documents.",
  target_conflict: "A file already has this name. Choose a new filename.",
  target_changed: "The file changed. Choose a new filename or review the current file.",
  path_rejected: "This path is outside the selected folder or no longer resolves safely.",
  replace_unavailable: "Doc can’t safely replace this file. Choose a new filename.",
  root_changed: "The selected folder changed. Review the new path.",
  root_unconfigured: "Choose a synced folder in Doc Link settings.",
  folder_not_writable: "The folder or its parent is unavailable on the Mac.",
};

function LocalFilingCard({
  id,
  reviewed,
  onBoth,
  onChoosePath,
  pendingApproval,
  // eslint-disable-next-line no-restricted-syntax -- This ID permits a manual retry only for the same approval.
  retryApproval,
}: {
  id: string;
  reviewed: boolean;
  onBoth?: (id: string) => Promise<void>;
  onChoosePath?: (path?: string) => void;
  pendingApproval?: string | undefined;
  retryApproval?: string | undefined;
}) {
  const primary = usePrimaryClass();
  const [filing, setFiling] = useState<z.infer<typeof localFiling>>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [path, setPath] = useState("");
  const decision = useRef<{ approval: string; choice: "approve" | "deny"; idempotency_key: string } | undefined>(
    undefined,
  );
  const base = `/local-filing/${id}`;
  const state = filing?.local.state;
  useEffect(() => {
    const controller = new AbortController();
    const read = () =>
      void docFetch(base, localFiling, { signal: controller.signal, boundRead: true })
        .then((result) => {
          if (!controller.signal.aborted && result.operation_id === id) setFiling(result);
        })
        .catch(() => {
          if (!controller.signal.aborted) setNotice("Couldn’t load the local save status.");
        });
    read();
    // eslint-disable-next-line no-restricted-syntax -- Refresh this filing until a terminal local result or card unmount.
    const timer = state === "saved" || state === "denied" || state === "failed" ? undefined : setInterval(read, 2500);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [base, id, state]);

  if (!filing) return <p role="status">{notice || "Checking local save…"}</p>;
  const { approval_id, deal, file, folder, local, target, download_href } = filing;
  const reason = "reason" in local ? local.reason : undefined;
  const freshPath = reason === "target_conflict" || reason === "replace_unavailable" || reason === "path_rejected";
  const awaitingBoth = filing.mode === "both" && !deal;
  const expired = reason === "claim_superseded";
  async function decide(choice: "approve" | "deny") {
    if (!approval_id || busy) return;
    setBusy(true);
    setNotice("");
    try {
      if (choice === "approve" && awaitingBoth && onBoth) await onBoth(approval_id);
      else {
        if (decision.current?.approval !== approval_id || decision.current.choice !== choice)
          decision.current = { approval: approval_id, choice, idempotency_key: crypto.randomUUID() };
        await docFetch(`/approvals/${approval_id}/decision`, approvalReceipt, {
          body: { decision: choice, idempotency_key: decision.current.idempotency_key },
        });
      }
      setFiling(await docFetch(base, localFiling, { boundRead: true }));
    } catch {
      setNotice(
        choice === "deny"
          ? "Couldn’t decline the local save. Try again."
          : "Couldn’t confirm the local save. Check its status and try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function retry() {
    setBusy(true);
    setNotice("");
    try {
      setFiling(await docFetch(`${base}/retry`, localFiling, { body: path ? { path } : {} }));
    } catch {
      setNotice("Couldn’t retry the local save.");
    } finally {
      setBusy(false);
    }
  }
  if (state === "review" && pendingApproval === approval_id) return null;
  return (
    <section className="v2-decision-card doc-chat__proposal" aria-label="Local folder save">
      {deal && (
        <p>
          Saved to Deal · <a href={deal.href}>Open filed document</a>
        </p>
      )}
      {local.state === "saved" ? (
        <p role="status">Saved to local folder · {local.receipt.relative_path}</p>
      ) : (
        <>
          {local.state === "blocked_by_deal" && <p role="status">Local save blocked because the Deal filing failed.</p>}
          {(local.state === "review" || local.state === "blocked_by_deal") && target && (
            <>
              <p>
                {file.name} · {file.format.toUpperCase()}
              </p>
              {folder && <p>Local synced folder · {folder}</p>}
              <p>{target.relative_path}</p>
              <details>
                <summary>Full path</summary>
                {target.canonical_target}
              </details>
              <button
                type="button"
                className={primary}
                disabled={(!reviewed && retryApproval !== approval_id) || busy}
                onClick={() => void decide("approve")}
              >
                {local.state === "blocked_by_deal"
                  ? "Retry Deal and local folder"
                  : awaitingBoth
                    ? "Confirm Deal and local folder"
                    : "Confirm local folder"}
              </button>
              <button
                type="button"
                className="v2-btn v2-btn--secondary"
                disabled={busy}
                onClick={() => void decide("deny")}
              >
                Decline local save
              </button>
            </>
          )}
          {reason && (
            <p role="status">
              {local.state === "failed" ? "Local folder save failed. " : "Local folder save pending. "}
              {filingReasons[reason]}
            </p>
          )}
          {download_href === `${api}${base}/download` && (
            <a href={download_href} download={file.name}>
              Download
            </a>
          )}
          {local.state === "denied" && <p>Local save declined.</p>}
          {(freshPath || expired) && awaitingBoth && onChoosePath && (
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              onClick={() => onChoosePath(target?.relative_path)}
            >
              {expired ? "Review local folder again" : "Choose a new filename"}
            </button>
          )}
          {freshPath && !awaitingBoth && (
            <label>
              New local filename <input value={path} onChange={(event) => setPath(event.currentTarget.value)} />
            </label>
          )}
          {!awaitingBoth && (local.state === "failed" || reason === "mac_offline" || reason === "receipt_pending") && (
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              disabled={busy || (freshPath && !path.trim())}
              onClick={retry}
            >
              Retry local save only
            </button>
          )}
        </>
      )}
      {notice && <p role="alert">{notice}</p>}
    </section>
  );
}

function SkillResultCard({
  turnId,
  artifact,
  receipt,
  dealLabel,
  storage,
  onSaved,
  macFolder,
  localFilingId,
}: {
  turnId: string;
  artifact: SkillArtifact;
  receipt: Confirmation | null;
  dealLabel: string | undefined;
  storage: TextDraft;
  onSaved: (result: SkillReceipt) => void;
  macFolder: DocLink["localFolder"];
  localFilingId: string | undefined;
}) {
  const primary = usePrimaryClass();
  const [preview, setPreview] = useState<WebsitePreview>({ kind: "closed" });
  const [photosApproved, setPhotosApproved] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [decision, setDecision] = useState(() => storage.read());
  const [localChoice, setLocalChoice] = useState<z.infer<typeof localMode>>();
  const [localPath, setLocalPath] = useState("name" in artifact ? artifact.name : "");
  const [localOperation, setLocalOperation] = useState<string | null>();
  const [legacyDealName, setLegacyDealName] = useState<string | null>();
  const request = useRef<AbortController | null>(null);
  const { kind, deal_id, sha256, preview_href } = artifact;
  const workbook = kind === "loi_comparison";
  const template = kind === "document_template" ? artifact : null;
  const namedDeal = template?.deal_name ?? dealLabel;
  const dealName = namedDeal ?? legacyDealName;
  const publication = kind === "website_publish";
  const shortlist = publication && artifact.shortlist === true;
  const review = preview.kind === "ready" ? preview.review : undefined;
  const combinedKey = z.object({ id: z.guid(), approval: z.guid() }).safeParse(readDraftJson(decision)).data;
  const pendingKey = z.guid().safeParse(decision).data;
  const canConfirm = template
    ? Boolean(dealName && (reviewed || pendingKey))
    : reviewed && (!shortlist || Boolean(review && (!review.photos || photosApproved)));
  const confirmLabel = template
    ? pendingKey
      ? "Retry filing"
      : "Confirm & file"
    : workbook
      ? "File comparison"
      : "Publish";
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (kind !== "document_template" || namedDeal) return;
    const controller = new AbortController();
    const { signal } = controller;
    void docFetch(`/api/engine/deals/${deal_id}`, destinationDeal, { signal, boundRead: true })
      .then((deal) => {
        if (!signal.aborted) setLegacyDealName(deal.deal_id === deal_id ? deal.name : null);
      })
      .catch(() => {
        if (!signal.aborted) setLegacyDealName(null);
      });
    return () => controller.abort();
  }, [deal_id, kind, namedDeal]);

  if (preview_href !== `${api}/turns/${turnId}/skill-artifact/${sha256}`) return null;
  const filed = skillReceipt.safeParse(receipt).data;

  function download(href: string, name: string) {
    const link = document.createElement("a");
    link.href = href;
    link.download = name;
    link.click();
  }

  async function openWebsite() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setReviewed(false);
    setPhotosApproved(false);
    setPreview({ kind: "loading" });
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
      const response = await documentRequest(preview_href, { signal });
      if (response.status !== 200 || !/^text\/html(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""))
        throw Error("Website preview unavailable");
      const bytes = await response.arrayBuffer();
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      const actual = Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
      const bound = response.headers.get("X-Website-Artifact-Sha256") === sha256;
      const renderedDigest = response.headers.get("X-Website-Preview-Sha256");
      if (actual !== (publication && bound ? renderedDigest : sha256))
        throw Error("Website preview does not match the proposal");
      const reviewDigest = artifactFields.sha256.safeParse(response.headers.get("X-Shortlist-Review")).data;
      const photoDecision = response.headers.get("X-Shortlist-Photos");
      const review =
        bound && reviewDigest && (photoDecision === "required" || photoDecision === "none")
          ? { digest: reviewDigest, photos: photoDecision === "required" }
          : undefined;
      if (shortlist && !review) throw Error("Shortlist review unavailable");
      const html = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trimStart();
      if (!html.startsWith("<") || html.includes("\0")) throw Error("Invalid website preview");
      signal.throwIfAborted();
      setPreview({
        kind: "ready",
        html: websitePreviewPolicy + html.replace(/^<!doctype html\s*>/i, ""),
        ...(review && { review }),
      });
    } catch {
      if (!controller.signal.aborted) setPreview({ kind: "failed" });
    } finally {
      request.current = null;
    }
  }

  async function openFile() {
    if (request.current || (artifact.kind !== "loi_comparison" && artifact.kind !== "document_template")) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNotice("");
    try {
      const response = await documentRequest(preview_href, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
      });
      if (!response.ok || (template && response.headers.get("content-type") !== templateFormat[template.format].mime))
        throw Error("File unavailable");
      const file = await response.blob();
      if (template) {
        const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
        if (Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("") !== sha256)
          throw Error("The staged file changed");
      }
      if (controller.signal.aborted) return;
      const href = URL.createObjectURL(file);
      try {
        download(href, artifact.name);
      } finally {
        URL.revokeObjectURL(href);
      }
      setReviewed(true);
    } catch {
      if (!controller.signal.aborted) {
        setNotice(
          template
            ? "Could not download the preview. Try again."
            : "Could not open the comparison workbook. Try again.",
        );
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function confirm(approval?: string) {
    if (
      request.current ||
      (!canConfirm && !(approval && combinedKey?.approval === approval)) ||
      kind === "website_preview"
    )
      return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNotice("");
    const idempotency_key = approval
      ? combinedKey?.approval === approval
        ? combinedKey.id
        : crypto.randomUUID()
      : (pendingKey ?? crypto.randomUUID());
    const key = approval ? JSON.stringify({ id: idempotency_key, approval }) : idempotency_key;
    setDecision(key);
    storage.write(key);
    try {
      const edits = publication
        ? {
            kind,
            deal_id,
            sha256,
            slug: artifact.slug,
            ...(review && { shortlist_review: { digest: review.digest, approve_photos: photosApproved } }),
          }
        : { kind, deal_id, sha256, ...(approval && { mode: "both", approval_id: approval }) };
      const { result } = await docFetch(confirmationPath(turnId), skillResult, {
        body: { edits, idempotency_key },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!matchesArtifactReceipt(result, artifact)) throw Error("Invalid Doc confirmation");
      storage.write("");
      onSaved(result);
      if (result.kind === "loi_comparison" && artifact.kind === "loi_comparison") download(result.href, artifact.name);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (
        !(error instanceof DocRequestFailed) ||
        (template && (error.status >= 500 || [408, 425, 429].includes(error.status)))
      ) {
        setNotice(saveUncertain);
      } else {
        if (template || (shortlist && error.status === 409)) {
          storage.write("");
          setDecision("");
          setReviewed(false);
          setPhotosApproved(false);
          setPreview({ kind: "closed" });
        }
        const code = template && docRefusal.safeParse(error.payload).data?.error;
        if (approval) {
          setNotice(
            `Couldn’t save to Deal. ${(code && documentRefusalMessages.get(code)) || proposalRefusal(error).text}`,
          );
          return;
        }
        setNotice((code && documentRefusalMessages.get(code)) || proposalRefusal(error).text);
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function reviewLocal() {
    if (!localChoice || !localPath.trim() || busy) return;
    setBusy(true);
    setNotice("");
    try {
      const result = await docFetch(`/turns/${turnId}/local-filing`, localStart, {
        body: { mode: localChoice, path: localPath, sha256 },
      });
      setLocalOperation(result.operation_id);
    } catch {
      setNotice("Couldn’t review this local folder. Check the linked Mac and try again.");
    } finally {
      setBusy(false);
    }
  }

  const operation =
    (filed?.kind === "document_template" ? filed.operation_id : undefined) ??
    (localOperation === undefined ? localFilingId : localOperation);
  return (
    <section className="v2-decision-card doc-chat__proposal">
      {template && (
        <>
          <p>
            {template.name} · {templateFormat[template.format].label}
          </p>
          <p className="doc-chat__proposal-for">
            Deal Documents ·{" "}
            {dealName ? (
              <a href={`/deals?deal=${deal_id}`}>{dealName}</a>
            ) : legacyDealName === null ? (
              "Destination deal unavailable"
            ) : (
              "Looking up destination deal…"
            )}
          </p>
          {template.unfilled_slots.length > 0 && (
            <div>
              <p>Fields still to fill</p>
              <ul>
                {[...new Set(template.unfilled_slots.map(({ label }) => label))].map((label) => (
                  <li key={label}>{label}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {filed && matchesArtifactReceipt(filed, artifact) ? (
        filed.kind === "website_publish" ? (
          <>
            <p className="doc-chat__saved" data-tone="ok">
              Client website published
            </p>
            <a
              className="v2-btn v2-btn--secondary"
              href={filed.client_portal_url}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open published website
            </a>
          </>
        ) : filed.kind === "document_template" ? (
          <p className="doc-chat__saved" data-tone="ok">
            <Icon path={icons.check} />
            <span>
              Filed in Deal Documents · <a href={filed.href}>Open filed document</a>
            </span>
          </p>
        ) : (
          <a className="doc-chat__action" href={filed.href}>
            Open filed comparison
          </a>
        )
      ) : template && decision === "declined" ? (
        <p>Dismissed in this tab</p>
      ) : (
        <>
          {publication && <p>Website name · {artifact.slug}</p>}
          {workbook && <p>{artifact.name}</p>}
          {workbook || template ? (
            <button className="v2-btn v2-btn--secondary" type="button" disabled={busy} onClick={() => void openFile()}>
              {workbook ? "Open comparison workbook" : "Download preview"}
            </button>
          ) : (
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              aria-expanded={preview.kind === "ready"}
              disabled={busy || preview.kind === "loading"}
              onClick={() => {
                if (preview.kind === "ready") setPreview({ kind: "closed" });
                else void openWebsite();
              }}
            >
              {preview.kind === "ready" && "Close website preview"}
              {preview.kind === "closed" && "Open website preview"}
              {preview.kind === "loading" && "Opening website preview…"}
              {preview.kind === "failed" && "Retry"}
            </button>
          )}
          {preview.kind === "failed" && <p role="alert">Could not open the website preview. Try again.</p>}
          {preview.kind === "ready" && (
            <iframe
              title="Private website preview"
              className="doc-chat__website-preview"
              sandbox=""
              srcDoc={preview.html}
              onLoad={() => setReviewed(true)}
            />
          )}
          {review?.photos && (
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              disabled={!reviewed || busy}
              aria-pressed={photosApproved}
              onClick={() => setPhotosApproved((approved) => !approved)}
            >
              {photosApproved ? "Photos approved" : "Approve these photos"}
            </button>
          )}
          {kind !== "website_preview" && (
            <form
              className={template ? "doc-chat__proposal-foot" : undefined}
              onSubmit={(event) => {
                event.preventDefault();
                void confirm();
              }}
            >
              {template && !pendingKey && (
                <button
                  className="v2-btn v2-btn--secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    storage.write("declined");
                    setDecision("declined");
                  }}
                >
                  Decline
                </button>
              )}
              <button className={primary} type="submit" disabled={!canConfirm || busy}>
                {template && macFolder?.status === "ready" && !pendingKey ? "Save to Deal" : confirmLabel}
              </button>
            </form>
          )}
        </>
      )}
      {template && macFolder?.status === "ready" && !operation && !filed && (
        <div className="doc-chat__proposal-foot">
          {localChoice ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void reviewLocal();
              }}
            >
              <label>
                Local filename{" "}
                <input value={localPath} onChange={(event) => setLocalPath(event.currentTarget.value)} required />
              </label>
              <button className="v2-btn v2-btn--secondary" type="submit" disabled={busy || !reviewed}>
                Review local target
              </button>
            </form>
          ) : (
            <>
              <button
                className="v2-btn v2-btn--secondary"
                type="button"
                disabled={busy}
                onClick={() => setLocalChoice("local_only")}
              >
                Save to Local Folder
              </button>
              <button
                className="v2-btn v2-btn--secondary"
                type="button"
                disabled={busy || !dealName}
                onClick={() => setLocalChoice("both")}
              >
                Save to Deal + Local Synced Folder
              </button>
            </>
          )}
        </div>
      )}
      {operation && (
        <LocalFilingCard
          key={operation}
          id={operation}
          reviewed={reviewed || Boolean(filed)}
          retryApproval={combinedKey?.approval}
          onBoth={confirm}
          {...(macFolder?.status === "ready" && {
            onChoosePath: (path?: string) => {
              setLocalChoice("both");
              setLocalPath(path ?? localPath);
              setLocalOperation(null);
            },
          })}
        />
      )}
      {notice && <p role="alert">{notice}</p>}
    </section>
  );
}

function ProposalEditor({
  turnId,
  suggestion,
  storage,
  onSaved,
  onAccessRefused,
}: {
  turnId: string;
  suggestion: Proposal;
  storage: TextDraft;
  onSaved: (result: Confirmation) => void;
  onAccessRefused: () => void;
}) {
  const primary = usePrimaryClass();
  const embedded = useContext(EmbeddedChat);
  const [draft, setDraft] = useState(() => readProposalDraft(storage, suggestion));
  const [notice, setNotice] = useState<ReturnType<typeof proposalRefusal> | null>(() =>
    draft.idempotency_key ? { text: saveUncertain } : null,
  );
  const [saving, setSaving] = useState(false);
  const [previous, setPrevious] = useState<DraftTextWithProvenance>();
  const request = useRef<AbortController | null>(null);
  const { edits, idempotency_key } = draft;
  const { kind } = suggestion;
  const target = kind === "preference" || kind === "save_plan" ? null : suggestion.target;
  const selected = kind === "save_plan" && "lines" in edits ? planSelection(suggestion, edits) : null;
  const targetHref = target && recordHref(target.href);
  const [deferred, setDeferred] = useState(false);

  useEffect(() => () => request.current?.abort(), []);

  function writeDraft(next: ProposalDraft, undo?: DraftTextWithProvenance) {
    setPrevious(undo);
    setDraft(next);
    const { edits, ...command } = next;
    let wireEdits: z.input<typeof proposalDraft>["edits"] = {};
    if ("provenance" in edits) {
      const { provenance, ...wording } = edits;
      wireEdits = { ...wording, ...serializeDraftProvenance(provenance) };
    } else if (!("kind" in edits)) wireEdits = edits;
    const body = { ...command, edits: wireEdits };
    storage.write(JSON.stringify(body));
    return body;
  }

  async function save() {
    if (request.current || selected?.length === 0) return;
    if ("body" in edits && edits.body !== undefined && !edits.body.trim()) {
      setNotice({ text: "Enter a reply.", fields: ["body"] });
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    const accepted =
      !idempotency_key && "provenance" in edits ? { ...edits, provenance: editDraftBody(edits.provenance) } : edits;
    const body = writeDraft({ edits: accepted, idempotency_key: idempotency_key ?? crypto.randomUUID() });
    setSaving(true);
    setNotice(null);
    try {
      const { result } = await docFetch(confirmationPath(turnId), saveResponse, {
        body: selected ? { ...body, edits: { lines: selected } } : body,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (result.kind !== kind || (result.kind === "reply_revision" && result.id !== target?.ref.id))
        throw Error("Invalid Doc confirmation");
      storage.write("");
      onSaved(result);
      const href = "href" in result ? recordHref(result.href) : null;
      // A kept saved draft stays on the chat so the partner reads that Doc's wording was not used.
      // Beside other work the panel stays put unless the saved draft is the page behind it, which reloads.
      if (
        (result.kind === "reply_draft" || result.kind === "reply_revision") &&
        href &&
        !keptSavedDraft(result) &&
        (!embedded || new URL(href, location.href).pathname === location.pathname)
      )
        location.assign(href);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (kind === "reply_draft" && error instanceof DocRequestFailed && error.status === 404) {
        storage.write("");
        onAccessRefused();
      } else if (
        error instanceof DocRequestFailed &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 429
      ) {
        writeDraft({ edits });
        setNotice(proposalRefusal(error, kind === "reply_revision" ? suggestion.target.ref.id : undefined));
      } else {
        setNotice({ text: saveUncertain });
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  function fieldNotice(field: string) {
    return notice?.fields?.includes(field) ? <p role="alert">{notice.text}</p> : null;
  }

  if (deferred)
    return (
      <p className="doc-chat__saved">
        <span>
          Not now ·{" "}
          {kind === "save_plan"
            ? "Proposed changes"
            : kind === "preference"
              ? preferenceSummary(suggestion)
              : `${proposalCopy[kind].what} ${suggestion.target.label}`}
        </span>
        <button className="v2-btn v2-btn--quiet" type="button" onClick={() => setDeferred(false)}>
          Review
        </button>
      </p>
    );

  return (
    <form
      className="v2-decision-card doc-chat__proposal"
      aria-labelledby={kind === "save_plan" ? `plan-${turnId}` : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {kind === "save_plan" ? (
        <h3 id={`plan-${turnId}`}>Proposed changes</h3>
      ) : (
        <p className="doc-chat__proposal-for">
          {kind === "preference" ? (
            <>
              {suggestion.value === null && "Reset to default · "}
              {preferenceSummary(suggestion)}
            </>
          ) : (
            <>
              {proposalCopy[kind].what}{" "}
              {targetHref ? <a href={targetHref}>{suggestion.target.label}</a> : suggestion.target.label}
            </>
          )}
        </p>
      )}
      {kind === "save_plan" && "lines" in edits && (
        <fieldset disabled={Boolean(idempotency_key)}>
          <PlanEditor plan={suggestion} draft={edits} onEdit={(next) => writeDraft({ edits: next })} />
        </fieldset>
      )}
      {kind !== "preference" && kind !== "save_plan" && !("lines" in edits) && !("kind" in edits) && (
        <fieldset disabled={Boolean(idempotency_key)}>
          {"text" in edits ? (
            <>
              <textarea
                aria-label="Note"
                required
                maxLength={4000}
                value={edits.text}
                onChange={(event) => writeDraft({ edits: { text: event.currentTarget.value } })}
              />
              {fieldNotice("text")}
            </>
          ) : "what" in edits ? (
            <>
              <textarea
                aria-label="Next step"
                required
                maxLength={4000}
                value={edits.what}
                onChange={(event) => writeDraft({ edits: { ...edits, what: event.currentTarget.value } })}
              />
              {fieldNotice("what")}
              {fieldNotice("due_on")}
            </>
          ) : (
            <>
              {edits.subject !== undefined && (
                <>
                  <input
                    aria-label="Subject"
                    placeholder="Subject"
                    required
                    type="text"
                    maxLength={998}
                    value={edits.subject}
                    onChange={(event) => writeDraft({ edits: { ...edits, subject: event.currentTarget.value } })}
                  />
                  {fieldNotice("subject")}
                </>
              )}
              {edits.body !== undefined && (
                <>
                  <textarea
                    aria-label="Reply"
                    required
                    value={edits.body}
                    onChange={(event) => writeDraft({ edits: { ...edits, body: event.currentTarget.value } })}
                  />
                  {fieldNotice("body")}
                </>
              )}
            </>
          )}
        </fieldset>
      )}
      {kind === "reply_draft" && "provenance" in edits && edits.subject !== undefined && edits.body !== undefined && (
        <DraftSteering
          target={{ kind: "local", editor_id: turnId }}
          liveVersion={undefined}
          owner={draft}
          text={{ subject: edits.subject, body: edits.body }}
          disabled={saving || Boolean(idempotency_key)}
          apply={({ subject, body, rewrite_id }) => {
            if (edits.subject !== undefined && edits.body !== undefined)
              writeDraft(
                { edits: { subject, body, provenance: readDraftProvenance(rewrite_id) } },
                { subject: edits.subject, body: edits.body, provenance: editDraftBody(edits.provenance) },
              );
          }}
          undo={previous && (() => writeDraft({ edits: previous }))}
        />
      )}
      {notice && !notice.fields && (
        <p role="alert">
          {notice.text} {notice.link && <a href={notice.link.href}>{notice.link.label}</a>}
        </p>
      )}
      <div className="doc-chat__proposal-foot">
        {"what" in edits && (
          <>
            <input
              aria-label="Due date"
              type="date"
              disabled={Boolean(idempotency_key)}
              value={edits.due_on ?? ""}
              onChange={(event) => writeDraft({ edits: { ...edits, due_on: event.currentTarget.value || null } })}
            />
            <span>Yours</span>
          </>
        )}
        <button className={primary} type="submit" disabled={saving || notice?.requiresReview || selected?.length === 0}>
          {saving ? "Saving…" : idempotency_key ? (kind === "save_plan" ? "Retry" : "Retry save") : "Confirm"}
        </button>
        {!idempotency_key && !saving && (
          <button className="v2-btn v2-btn--quiet" type="button" onClick={() => setDeferred(true)}>
            Not now
          </button>
        )}
      </div>
    </form>
  );
}

const knowledgeDraftState = z.discriminatedUnion("state", [
  z.object({ state: z.literal("editing"), edits: knowledgeDraftEdits }),
  z.object({ state: z.literal("submitted"), command: knowledgeDraftCommand }),
  z.object({ state: z.literal("reconcile"), edits: knowledgeDraftEdits, message: z.string() }),
]);
type KnowledgeDraftState = z.infer<typeof knowledgeDraftState>;
type KnowledgeRow = Record<string, string | null | undefined>;

const knowledgeLabels: Record<string, string> = {
  locator: "Source name or link",
  gate_on: "Gates",
  supersedes_item_ids: "Predecessors",
  vendor_party_id: "Vendor ID",
  todo_key: "To-do key",
};

const knowledgeFieldLabel = (field: string) => knowledgeLabels[field] ?? words(field).replace(/\bid\b/gi, "ID");
const knowledgeErrorLabel = (path: string) =>
  path
    .split(".")
    .filter((part) => part !== "revision" && part !== "edits")
    .map((part) => (/^\d+$/.test(part) ? String(Number(part) + 1) : knowledgeFieldLabel(part)))
    .join(" · ") || knowledgeFieldLabel(path);

const knowledgeCorrections = new Map([
  ["knowledge_source_unavailable", { message: "Use sources both partners can access.", fields: ["sources"] }],
  [
    "knowledge_concept_links_unavailable",
    { message: "Remove concept links before saving.", fields: ["concept_links"] },
  ],
  [
    "lesson_supersession_unavailable",
    { message: "Remove predecessors before saving a lesson.", fields: ["supersedes_item_ids"] },
  ],
]);
const knowledgeConflicts = new Map([
  ["guidance_changed", "The guidance for this task changed. Ask Doc for a fresh proposal."],
  ["already_confirmed", "This draft was already confirmed. Reload the chat to see the saved revision."],
  ["version_conflict", "Knowledge changed before the draft could save. Reload the chat and review the draft."],
  ["no_proposal", "This proposal is no longer available. Reload the chat to see the latest turn."],
  ["key_reuse", "This confirmation key is already in use. Reload the chat before trying again."],
]);
const knowledgeRevisionDetails = knowledgeRevision.omit({ title: true, notes: true }).keyof().options;

function KnowledgeRows({
  field,
  rows,
  invalid,
  onChange,
}: {
  field: "scopes" | "sources";
  rows: KnowledgeRow[];
  invalid: (path: string) => boolean;
  onChange: (rows: KnowledgeRow[]) => void;
}) {
  const [keys, setKeys] = useState(() => rows.map(() => crypto.randomUUID()));
  const singular = field === "scopes" ? "Scope" : "Source";
  const fields = Object.keys(field === "scopes" ? knowledgeScope.shape : knowledgeSource.shape);
  return (
    <details open={rows.length > 0 || invalid(field)}>
      <summary>
        {knowledgeFieldLabel(field)} ({rows.length})
      </summary>
      {rows.map((row, index) => (
        <fieldset key={keys[index]} className="doc-chat__knowledge-row">
          <legend>
            {singular} {index + 1}
          </legend>
          {fields.map((name) => (
            <label key={name}>
              {knowledgeFieldLabel(name)}
              <input
                value={row[name] ?? ""}
                aria-invalid={invalid(`${field}.${index}.${name}`) || undefined}
                onChange={(event) => {
                  const next = { ...row };
                  const value = event.currentTarget.value;
                  if (value) next[name] = value;
                  else delete next[name];
                  onChange(rows.map((entry, position) => (position === index ? next : entry)));
                }}
              />
            </label>
          ))}
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            onClick={() => {
              setKeys(keys.filter((_, position) => position !== index));
              onChange(rows.filter((_, position) => position !== index));
            }}
          >
            Remove {singular.toLowerCase()} {index + 1}
          </button>
        </fieldset>
      ))}
      <button
        className="v2-btn v2-btn--secondary"
        type="button"
        onClick={() => {
          setKeys([...keys, crypto.randomUUID()]);
          onChange([...rows, {}]);
        }}
      >
        Add {singular.toLowerCase()}
      </button>
    </details>
  );
}

function KnowledgeDraftCard({
  turnId,
  proposal,
  storage,
  onSaved,
}: {
  turnId: string;
  proposal: KnowledgeDraft;
  storage: TextDraft;
  onSaved: (result: KnowledgeReceipt) => void;
}) {
  const primary = usePrimaryClass();
  const [deferred, setDeferred] = useState(false);
  const embedded = useContext(EmbeddedChat);
  const [draft, setDraft] = useState<KnowledgeDraftState>(() => {
    return knowledgeDraftState.safeParse(readDraftJson(storage.read())).data ?? { state: "editing", edits: {} };
  });
  const [notice, setNotice] = useState<{ message: string; fields?: string[] | undefined }>();
  const [saving, setSaving] = useState(false);
  const request = useRef<AbortController | null>(null);
  const edits = (draft.state === "submitted" ? draft.command.edits : draft.edits) ?? {};
  const lesson = proposal.knowledge_kind === "lesson";
  const gates = edits.gate_on ?? proposal.gate_on ?? [];
  const links = edits.concept_links ?? proposal.concept_links ?? [];
  const predecessors = edits.supersedes_item_ids ?? proposal.supersedes_item_ids ?? [];
  const message =
    draft.state === "reconcile"
      ? draft.message
      : draft.state === "submitted"
        ? saving
          ? `${draft.command.action === "save_draft" ? "Saving draft" : "Approving live"}…`
          : "Doc couldn’t tell if this saved. Retry the same request or reload the chat."
        : undefined;

  useEffect(() => () => request.current?.abort(), []);

  function write(next: KnowledgeDraftState) {
    storage.write(JSON.stringify(next));
    setDraft(next);
  }

  function changeArray<K extends Exclude<keyof KnowledgeEdits, "revision">>(
    field: K,
    value: NonNullable<KnowledgeEdits[K]>,
  ) {
    const next = knowledgeDraftEdits.parse({ ...edits, [field]: value });
    // Null and omitted selectors on an array row have the same meaning to the Engine.
    const comparable = (rows: unknown) => JSON.stringify(rows, (_key, entry: unknown) => entry ?? undefined);
    if (comparable(next[field]) === comparable(proposal[field] ?? [])) delete next[field];
    write({ state: "editing", edits: next });
  }

  function changeRevision(field: keyof KnowledgeDraft["revision"], value: string) {
    const revision = { ...edits.revision };
    if (value === String(proposal.revision[field] ?? "")) {
      delete revision[field];
    } else if (field === "title") {
      revision.title = value;
    } else {
      revision[field] = value || null;
    }
    const next = { ...edits };
    if (Object.keys(revision).length) next.revision = revision;
    else delete next.revision;
    write({ state: "editing", edits: next });
  }

  function confirm(action: KnowledgeCommand["action"]) {
    if (draft.state !== "editing") return;
    const submittedEdits = { ...edits };
    if (edits.revision) {
      const revision = { ...edits.revision };
      for (const field of knowledgeAmountFields) {
        const value = revision[field];
        if (typeof value !== "string" || knowledgeDecimal.test(value)) continue;
        const amount = Number(value);
        if (/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(value) && Number.isFinite(amount)) revision[field] = amount;
      }
      submittedEdits.revision = revision;
    }
    void submit(
      knowledgeDraftCommand.parse({
        action,
        idempotency_key: crypto.randomUUID(),
        ...(Object.keys(submittedEdits).length > 0 && { edits: submittedEdits }),
      }),
    );
  }

  async function submit(command: KnowledgeCommand) {
    if (request.current) return;
    const frozen = { state: "submitted", command } satisfies KnowledgeDraftState;
    const snapshot = JSON.stringify(frozen);
    storage.write(snapshot);
    if (storage.read() !== snapshot) {
      setNotice({
        message:
          "Doc couldn’t store this confirmation for retry. Check that session storage is available and try again.",
      });
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setDraft(frozen);
    setSaving(true);
    setNotice(undefined);
    try {
      const { result } = await docFetch(confirmationPath(turnId), saveResponse, {
        body: command,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (result.kind !== "knowledge_draft" || result.action !== command.action)
        throw Error("Invalid Knowledge confirmation");
      onSaved(result);
    } catch (error) {
      if (controller.signal.aborted || !(error instanceof DocRequestFailed)) return;
      const refusal = saveRefusal.safeParse(error.payload).data;
      const code = refusal?.error ?? "";
      if (error.status === 400 || error.status === 422) {
        let fields = refusal?.fields;
        if (fields?.length === 1 && fields[0] === "edits") {
          const validation = knowledgeEditsValidation.safeParse(command.edits ?? {});
          fields = validation.success
            ? undefined
            : [...new Set(validation.error.issues.map(({ path }) => path.join(".")))];
        }
        setNotice(
          knowledgeCorrections.get(code) ?? {
            message: "Doc couldn’t save this draft. Check your edits and try again.",
            fields,
          },
        );
        write({ state: "editing", edits });
      } else if ([401, 403, 404, 409].includes(error.status)) {
        write({
          state: "reconcile",
          edits,
          message:
            knowledgeConflicts.get(code) ??
            "The draft couldn’t be confirmed. Reload the chat to check whether it is available.",
        });
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  function invalid(path: string) {
    return Boolean(
      notice?.fields?.some((field) => {
        const name = field.replace(/^edits\./, "");
        return name === path || name.startsWith(`${path}.`) || path.startsWith(`${name}.`);
      }),
    );
  }

  function revisionInput(field: keyof KnowledgeDraft["revision"]) {
    const props = {
      id: `knowledge-${turnId}-${field}`,
      value:
        (edits.revision && Object.hasOwn(edits.revision, field) ? edits.revision[field] : proposal.revision[field]) ??
        "",
      "aria-invalid": invalid(`revision.${field}`) || undefined,
      onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        changeRevision(field, event.currentTarget.value),
    };
    return (
      <label key={field} htmlFor={props.id}>
        {knowledgeFieldLabel(field)}
        {field === "notes" ? <textarea {...props} /> : <input {...props} />}
      </label>
    );
  }

  function listInput(field: "topics" | "supersedes_item_ids", values: string[]) {
    return (
      <label>
        {knowledgeFieldLabel(field)} (comma-separated)
        <input
          defaultValue={values.join(", ")}
          aria-invalid={invalid(field) || undefined}
          onChange={(event) =>
            changeArray(
              field,
              event.currentTarget.value
                .split(",")
                .map((part) => part.trim())
                .filter(Boolean),
            )
          }
        />
      </label>
    );
  }

  const titleId = `knowledge-draft-${turnId}`;
  if (deferred)
    return (
      <p className="doc-chat__saved">
        <span>Not now · Knowledge draft · {words(proposal.knowledge_kind)}</span>
        <button className="v2-btn v2-btn--quiet" type="button" onClick={() => setDeferred(false)}>
          Review
        </button>
      </p>
    );
  return (
    <section
      className="v2-decision-card doc-chat__proposal doc-chat__knowledge"
      aria-labelledby={titleId}
      aria-busy={saving}
    >
      <h3 id={titleId}>Knowledge draft</h3>
      <p>{words(proposal.knowledge_kind)}</p>
      <p className="doc-chat__proposal-for">Review the content and sources before saving to shared Knowledge.</p>
      {lesson && <p>Live approval saves this lesson as a historical reference.</p>}
      <fieldset disabled={draft.state !== "editing"}>
        {revisionInput("title")}
        {revisionInput("notes")}
        <details
          open={knowledgeRevisionDetails.some(
            (field) =>
              edits.revision?.[field] != null || proposal.revision[field] != null || invalid(`revision.${field}`),
          )}
        >
          <summary>Revision details</summary>
          <div className="doc-chat__knowledge-row">{knowledgeRevisionDetails.map(revisionInput)}</div>
        </details>
        {listInput("topics", edits.topics ?? proposal.topics)}
        <KnowledgeRows
          field="scopes"
          rows={edits.scopes ?? proposal.scopes}
          invalid={invalid}
          onChange={(rows) => changeArray("scopes", rows)}
        />
        <KnowledgeRows
          field="sources"
          rows={edits.sources ?? proposal.sources}
          invalid={invalid}
          onChange={(rows) => changeArray("sources", rows)}
        />
        {proposal.knowledge_kind === "company_rule" && (
          <fieldset className="doc-chat__knowledge-gates" aria-invalid={invalid("gate_on") || undefined}>
            <legend>Gates</legend>
            {knowledgeGate.options.map((gate) => (
              <label key={gate} className="doc-chat__plan-choice">
                <input
                  type="checkbox"
                  checked={gates.includes(gate)}
                  onChange={(event) =>
                    changeArray(
                      "gate_on",
                      event.currentTarget.checked ? [...gates, gate] : gates.filter((value) => value !== gate),
                    )
                  }
                />
                {words(gate)}
              </label>
            ))}
          </fieldset>
        )}
        {links.length > 0 && (
          <div>
            <h3>Concept links</h3>
            <ul>
              {[...new Set(links.map(({ concept, enforcement }) => `${concept} · ${words(enforcement)}`))].map(
                (link) => (
                  <li key={link}>{link}</li>
                ),
              )}
            </ul>
            <button className="v2-btn v2-btn--secondary" type="button" onClick={() => changeArray("concept_links", [])}>
              Remove concept links
            </button>
          </div>
        )}
        {(!lesson || predecessors.length > 0) && listInput("supersedes_item_ids", predecessors)}
      </fieldset>
      {(notice || message) && (
        <p role={saving ? "status" : "alert"}>
          {notice?.message ?? message} {notice?.fields?.map(knowledgeErrorLabel).join(", ")}
        </p>
      )}
      <div className="doc-chat__knowledge-actions">
        {draft.state === "editing" ? (
          <>
            <button className={primary} type="button" onClick={() => confirm("save_draft")}>
              Save draft for review
            </button>
            <button className="v2-btn v2-btn--secondary" type="button" onClick={() => confirm("approve_live")}>
              Approve live now
            </button>
            <button className="v2-btn v2-btn--quiet" type="button" onClick={() => setDeferred(true)}>
              Not now
            </button>
          </>
        ) : (
          !saving && (
            <>
              {draft.state === "submitted" && (
                <button className={primary} type="button" onClick={() => void submit(draft.command)}>
                  Retry
                </button>
              )}
              <button
                className="v2-btn v2-btn--secondary"
                type="button"
                onClick={() => {
                  if (draft.state === "reconcile") write({ state: "editing", edits });
                  if (embedded) openDoc(embedded);
                  else location.reload();
                }}
              >
                Reload chat
              </button>
            </>
          )
        )}
      </div>
    </section>
  );
}

function SavedKnowledgeDraft({
  receipt,
  storage,
}: {
  receipt: KnowledgeReceipt;
  storage: TextDraft | false | undefined;
}) {
  useEffect(() => {
    if (storage) storage.write("");
  }, [storage]);
  const label = { draft: "Saved as draft", approved: "Approved live", reference: "Saved as historical reference" };
  return (
    <p className="doc-chat__saved" data-tone="ok">
      <Icon path={icons.check} />
      <span>
        <span>{label[receipt.status]}</span> · <a href={receipt.href}>Open Knowledge revision</a>
      </span>
    </p>
  );
}

function EditQuestion({ chatId, turn, onClose }: { chatId: string; turn: Turn; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const request = useRef<AbortController>(null);
  const key = useRef<string | null>(null);
  const [question, setQuestion] = useState(turn.question);
  const [review, setReview] = useState<z.infer<typeof editReview>>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    dialog.current?.showModal();
    box.current?.focus();
    return () => request.current?.abort();
  }, []);
  useEffect(() => {
    if (review) reviewHeading.current?.focus();
  }, [review]);

  async function submit(reviewToken?: string) {
    if (request.current || !validQuestion(question)) return;
    const controller = new AbortController();
    request.current = controller;
    key.current ??= crypto.randomUUID();
    setBusy(true);
    setFailed(false);
    try {
      const context = recordContext.safeParse(turn.context).data;
      const { conversation_id } = await docFetch(editPath(chatId, turn.id, context), sendResponse, {
        signal: controller.signal,
        body: {
          idempotency_key: key.current,
          question,
          ...(context && { context }),
          ...(reviewToken && { review_token: reviewToken }),
        },
      });
      if (!controller.signal.aborted) openDoc(chatHref(conversation_id));
    } catch (error) {
      if (controller.signal.aborted) return;
      const nextReview =
        error instanceof DocRequestFailed && error.status === 409
          ? editReview.safeParse(error.payload).data
          : undefined;
      if (nextReview) setReview(nextReview);
      else setFailed(true);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="doc-chat__picker doc-chat__edit"
      aria-labelledby="docEditTitle"
      aria-busy={busy}
      onClose={onClose}
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
    >
      <header>
        <strong id="docEditTitle">Edit from here</strong>
        <button
          type="button"
          className="v2-btn v2-btn--secondary"
          disabled={busy}
          onClick={() => dialog.current?.close()}
        >
          Cancel
        </button>
      </header>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!review) void submit();
        }}
      >
        <label htmlFor="docRevisedQuestion">Revised question</label>
        <textarea
          ref={box}
          id="docRevisedQuestion"
          rows={3}
          value={question}
          readOnly={busy || !!review}
          onChange={(event) => {
            key.current = null;
            setQuestion(event.currentTarget.value);
            setFailed(false);
          }}
        />
        {review && (
          <section aria-labelledby="docEditReview">
            <h2 ref={reviewHeading} id="docEditReview" tabIndex={-1}>
              Review pending questions
            </h2>
            {review.error === "version_conflict" && <p>Pending work changed. Review it again.</p>}
            {review.pending_turns.length ? (
              <ul>
                {review.pending_turns.map(({ id, question, state }) => (
                  <li key={id}>
                    {question} · {state === "working" ? "Working" : "Waiting"}
                  </li>
                ))}
              </ul>
            ) : (
              <p>No questions are pending.</p>
            )}
          </section>
        )}
        {failed && <p role="alert">The revised question couldn’t be sent. Try again.</p>}
        {review ? (
          <button
            type="button"
            className="v2-btn v2-btn--primary"
            disabled={busy}
            onClick={() => void submit(review.review_token)}
          >
            {review.pending_turns.length ? "Stop pending questions and send" : "Send revised question"}
          </button>
        ) : (
          <button type="submit" className="v2-btn v2-btn--primary" disabled={busy || !validQuestion(question)}>
            Send revised question
          </button>
        )}
      </form>
    </dialog>
  );
}

const childStatus = {
  queued: "Queued",
  working: "Working",
  ready: "Ready",
  needs_answer: "Needs answer",
  failed: "Failed",
  cancelled: "Cancelled",
} satisfies Record<ChildJob["state"], string>;

function activeChild({ state }: ChildJob) {
  return state === "queued" || state === "working" || state === "needs_answer";
}

type ChildAction = { kind: "answer"; question_id: string; answer: string } | { kind: "retry" } | { kind: "cancel" };

const leadClient = createLeadClient();

function ReviewedPreview({ jobs }: { jobs: ChildJob[] }) {
  const { state } = useLeadRead(leadClient.sequences);
  const { busy, error, run } = useLeadMutation();
  const [sequenceId, setSequenceId] = useState("");
  const [preview, setPreview] = useState<EnrollmentPreview>();
  const [approval, setApproval] = useState("");
  const jobFor = (lead: string) => jobs.find(({ lead_id }) => lead_id === lead)?.queue_position;
  if (state.kind !== "ready") return state.kind === "error" && <p role="alert">{state.message}</p>;
  const active = state.data.sequences.filter(({ active, steps }) => active && steps.length);
  const sequence = active.find(({ id }) => id === sequenceId) ?? active[0];
  if (!sequence) return <p>No active sequence can take these leads.</p>;
  if (approval) return <p role="status">{approval}</p>;
  return (
    <section className="doc-chat__job-detail" aria-label="Reviewed leads preview">
      {error && <p role="alert">{error}</p>}
      {preview ? (
        <>
          <p role="status">
            {preview.previews.length} {preview.previews.length === 1 ? "message" : "messages"} to review
          </p>
          {preview.missing_contact.length > 0 && (
            <p>
              No email on file for job{" "}
              {preview.missing_contact.map(({ candidate_id }) => `#${jobFor(candidate_id)}`).join(", ")}. Add one on the
              lead before it can join.
            </p>
          )}
          {preview.excluded.length > 0 && (
            <p>
              Not added: {preview.excluded.map(({ candidate_id }) => `#${jobFor(candidate_id)}`).join(", ")}. Open
              Campaigns for the reason.
            </p>
          )}
          {preview.previews.map((message) => (
            <details key={`${message.recipient_email}:${message.step_order}`}>
              <summary>
                Touch {message.step_order} · {message.recipient_email} · {message.subject}
              </summary>
              <p>{message.body}</p>
            </details>
          ))}
          <button
            className="v2-btn v2-btn--primary"
            type="button"
            disabled={busy || !preview.previews.length}
            onClick={() =>
              void run(async () => {
                const result = await leadClient.approve(preview, false);
                setApproval(
                  "replayed" in result
                    ? "These leads were already approved."
                    : `${result.approved} enrolled · ${result.sends_queued} sends scheduled`,
                );
              })
            }
          >
            Approve these messages
          </button>
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () =>
              setPreview(await leadClient.enroll(sequence.id, { child_job_ids: jobs.map(({ id }) => id) }, false)),
            );
          }}
        >
          <label>
            Sequence
            <select value={sequence.id} onChange={(event) => setSequenceId(event.currentTarget.value)}>
              {active.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <button className="v2-btn v2-btn--primary" type="submit" disabled={busy}>
            Preview {jobs.length} reviewed {jobs.length === 1 ? "lead" : "leads"}
          </button>
        </form>
      )}
    </section>
  );
}

function LeadJobAnswer({
  question,
  busy,
  focusOnOpen,
  onAnswer,
}: {
  question: NonNullable<ChildJob["question"]>;
  busy: boolean;
  focusOnOpen: boolean;
  onAnswer(answer: string): void;
}) {
  const [answer, setAnswer] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focusOnOpen) input.current?.focus();
  }, [focusOnOpen]);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && validQuestion(answer)) onAnswer(answer.trim());
      }}
    >
      <p>{question.text}</p>
      <label>
        Answer for Doc
        <textarea ref={input} value={answer} rows={2} onChange={(event) => setAnswer(event.currentTarget.value)} />
      </label>
      <button className="v2-btn v2-btn--secondary" type="submit" disabled={busy || !validQuestion(answer)}>
        Send answer
      </button>
    </form>
  );
}

function LeadJobCount({ total, waiting }: { total: number; waiting: number }) {
  return (
    total > 0 && (
      <span className="doc-chat__jobs-count">
        {total} total
        {waiting > 0 && (
          <>
            {" · "}
            <span className="doc-chat__jobs-waiting">
              {waiting} {waiting === 1 ? "needs" : "need"} an answer
            </span>
          </>
        )}
      </span>
    )
  );
}

function LeadJobs({
  chatId,
  parent,
  jobs,
  initialJob,
  initialQuestion,
  onCloseAdd,
  onJobs,
  childKeyStorage,
}: {
  chatId: string;
  parent: string | undefined;
  jobs: ChildJob[];
  initialJob: string | undefined;
  initialQuestion: string | undefined;
  onCloseAdd(): void;
  onJobs(jobs: ChildJob[]): void;
  childKeyStorage(jobId: string): TextDraft | undefined;
}) {
  const [selected, setSelected] = useState(initialJob);
  const [reviewed, setReviewed] = useState<ReadonlySet<string>>(new Set());
  // A phone folds the queue to its heading line so the conversation keeps the screen.
  const [shown, setShown] = useState(false);
  const [picking, setPicking] = useState(false);
  const [leads, setLeads] = useState<PickerRecord[]>([]);
  const [prompt, setPrompt] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController>(null);
  const usedKeys = useRef(new Map<string, string>());
  const batch = useRef<{ signature: string; jobs: { idempotency_key: string; lead_id: string; prompt: string }[] }>(
    null,
  );
  const detail = useRef<HTMLElement>(null);
  const opened = jobs.find(({ id }) => id === selected);
  const retried = new Set(jobs.map((job) => job.retry_of));

  useLayoutEffect(() => {
    if (opened?.id) detail.current?.scrollIntoView({ block: "start" });
  }, [opened?.id]);

  useEffect(() => () => request.current?.abort(), []);

  async function write(work: (signal: AbortSignal) => Promise<ChildJob[]>, after?: () => void) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setBusy(true);
    setNotice("");
    try {
      const updated = await work(signal);
      if (signal.aborted) return;
      if (updated.some((job) => job.conversation_id !== chatId)) throw Error("Job belongs to a different conversation");
      onJobs(updated);
      after?.();
    } catch (error) {
      if (signal.aborted) return;
      const reason =
        error instanceof DocRequestFailed && z.object({ reason: z.string() }).safeParse(error.payload).data?.reason;
      setNotice(
        reason === "child_queue_full"
          ? "Your lead job queue is full. Try again when a slot opens."
          : reason === "held_by_partner"
            ? "Another partner is working one of these leads. Remove it and queue the rest."
            : "Couldn’t confirm this lead job change. Try again.",
      );
    } finally {
      request.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  function queueJobs() {
    if (!parent || !leads.length || !validQuestion(prompt)) return;
    const signature = JSON.stringify([parent, prompt.trim(), ...leads.map(({ ref }) => ref.id)]);
    if (batch.current?.signature !== signature) {
      batch.current = {
        signature,
        jobs: leads.map(({ ref }) => ({
          idempotency_key: crypto.randomUUID(),
          lead_id: ref.id,
          prompt: prompt.trim(),
        })),
      };
    }
    const body = { jobs: batch.current.jobs };
    void write(
      async (signal) =>
        (await docFetch(`${conversationPath(chatId)}/turns/${parent}/child-jobs`, childBatch, { body, signal }))
          .child_jobs,
      () => {
        batch.current = null;
        setLeads([]);
        setPrompt("");
        setShown(true);
        onCloseAdd();
      },
    );
  }

  function change(job: ChildJob, { kind, ...fields }: ChildAction) {
    void write(async (signal) => {
      const storage = kind === "retry" ? childKeyStorage(job.id) : undefined;
      let body: object = fields;
      if (kind === "retry") {
        const key = usedKeys.current.get(job.id) ?? z.guid().safeParse(storage?.read()).data ?? crypto.randomUUID();
        usedKeys.current.set(job.id, key);
        storage?.write(key);
        body = { idempotency_key: key };
      }
      const updated = await docFetch(`${childPath(job.id)}/${kind}`, childJob, { body, signal });
      if (kind === "retry" ? updated.retry_of !== job.id : updated.id !== job.id)
        throw Error("Unexpected lead job receipt");
      return [updated];
    });
  }

  if (!parent && !jobs.length) return null;
  const expanded = shown || !!parent || !!opened;
  const waiting = jobs.filter((job) => job.state === "needs_answer").length;
  const reviewedJobs = jobs.filter((job) => job.state === "ready" && reviewed.has(job.id));

  return (
    <section id="docLeadJobs" className="doc-chat__lead-jobs" aria-label="Lead jobs" data-shown={expanded || undefined}>
      <div className="doc-chat__jobs-head">
        <h2>Lead jobs</h2>
        <LeadJobCount total={jobs.length} waiting={waiting} />
        {!parent && (
          <button
            className="v2-btn v2-btn--quiet doc-chat__jobs-toggle"
            type="button"
            aria-expanded={expanded}
            aria-controls="docLeadJobs"
            onClick={() => {
              if (expanded) setSelected(undefined);
              setShown(!expanded);
            }}
          >
            {expanded ? "Hide" : "Show"}
          </button>
        )}
      </div>
      {notice && <p role="alert">{notice}</p>}
      {parent && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            queueJobs();
          }}
        >
          <p>Up to five active jobs across chats. Doc runs two at a time.</p>
          <label>
            Instructions for each lead
            <textarea
              rows={2}
              value={prompt}
              disabled={busy}
              onChange={(event) => setPrompt(event.currentTarget.value)}
            />
          </label>
          {leads.length > 0 && (
            <ul aria-label="Selected leads">
              {leads.map(({ ref, label, city }) => (
                <li key={ref.id}>
                  <span>{[label, city].filter(Boolean).join(" · ")}</span>
                  <button
                    type="button"
                    className="v2-btn v2-btn--quiet"
                    aria-label={`Remove ${label}`}
                    disabled={busy}
                    onClick={() => setLeads((rows) => rows.filter((row) => row.ref.id !== ref.id))}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="doc-chat__job-actions">
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              disabled={busy || leads.length >= 5}
              onClick={() => setPicking(true)}
            >
              Pick a lead
            </button>
            <button
              type="submit"
              className="v2-btn v2-btn--primary"
              disabled={busy || !leads.length || !validQuestion(prompt)}
            >
              Queue lead jobs
            </button>
          </div>
        </form>
      )}
      {picking && (
        <DocRecordPicker
          leadOnly
          picked={leads.map(({ ref }) => ref.id)}
          onClose={() => setPicking(false)}
          onPick={(record) => setLeads((rows) => [...rows, record])}
        />
      )}
      {opened && (
        <section ref={detail} className="doc-chat__job-detail" aria-label={`Job #${opened.queue_position}`}>
          <div className="doc-chat__job-heading">
            <h3>Job #{opened.queue_position}</h3>
            <button className="v2-btn v2-btn--quiet" type="button" onClick={() => setSelected(undefined)}>
              Close job
            </button>
          </div>
          <p>{opened.prompt}</p>
          {opened.question && (
            <LeadJobAnswer
              key={opened.question.id}
              question={opened.question}
              busy={busy}
              focusOnOpen={opened.id === initialJob && opened.question.id === initialQuestion}
              onAnswer={(answer) => {
                if (opened.question) change(opened, { kind: "answer", question_id: opened.question.id, answer });
              }}
            />
          )}
          {opened.result && <DocReply text={opened.result.text} />}
        </section>
      )}
      {jobs.length > 0 && (
        <ol aria-label="Job queue" className="doc-chat__job-queue">
          {jobs.map((job) => {
            const mainClass = job.question
              ? "v2-btn v2-btn--primary doc-chat__job-main"
              : "v2-btn v2-btn--secondary doc-chat__job-main";
            return (
              <li key={job.id}>
                <div className="doc-chat__job-heading">
                  <span className="doc-chat__job-state" data-state={job.state}>
                    {job.state === "working" && <Icon path={icons.spinner} />}
                    {childStatus[job.state]}
                  </span>
                </div>
                <p>{job.prompt.replace(/\.\s*$/, "")}</p>
                <div className="doc-chat__job-actions">
                  <button
                    className={mainClass}
                    type="button"
                    aria-expanded={opened === job}
                    onClick={() => setSelected(opened === job ? undefined : job.id)}
                  >
                    {job.question ? "Answer" : job.result ? "View result" : "View details"}
                  </button>
                  {job.state === "failed" && !retried.has(job.id) && (
                    <button
                      className="v2-btn v2-btn--secondary"
                      type="button"
                      disabled={busy}
                      onClick={() => change(job, { kind: "retry" })}
                    >
                      Retry
                    </button>
                  )}
                  <a className="v2-btn v2-btn--quiet" href={`/leads?lead=${job.lead_id}`}>
                    Open lead
                  </a>
                  {job.state === "ready" && (
                    <label>
                      <input
                        type="checkbox"
                        checked={reviewed.has(job.id)}
                        onChange={(event) => {
                          const next = new Set(reviewed);
                          if (event.currentTarget.checked) next.add(job.id);
                          else next.delete(job.id);
                          setReviewed(next);
                        }}
                      />
                      Reviewed
                    </label>
                  )}
                  {activeChild(job) && (
                    <button
                      className="v2-btn v2-btn--quiet doc-chat__job-cancel"
                      type="button"
                      disabled={busy}
                      onClick={() => change(job, { kind: "cancel" })}
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {reviewedJobs.length > 0 && <ReviewedPreview key={reviewedJobs.map(({ id }) => id).join()} jobs={reviewedJobs} />}
    </section>
  );
}

function TitleText({ title, record }: { title: string; record?: string | undefined }) {
  const parts = titleParts(title, record);
  if (!parts) return <span className="doc-chat__title-text">{title}</span>;
  return (
    <span className="doc-chat__title-text">
      <span className="doc-chat__title-topic">{parts.topic}</span>
      <span className="doc-chat__title-sep"> · </span>
      <span className="doc-chat__title-lead">{parts.lead}</span>
    </span>
  );
}

const EmbeddedChat = createContext<string | null>(null);

async function openConversation(id: string | null, jobId: string | undefined, conversations: Conversation[]) {
  if (!id && jobId) {
    const job = await docFetch(childPath(jobId), childJob).catch((error: unknown) => {
      if (error instanceof DocRequestFailed && error.status === 404) throw new ConversationUnavailable();
      throw error;
    });
    if (job.id !== jobId) throw new ConversationUnavailable();
    id = job.conversation_id;
  }
  const [detail, extra] = await Promise.all([
    id ? docFetch(conversationDetailPath(id), conversationDetail) : null,
    id ? openedChat(id, conversations) : [],
  ]);
  if (jobId && !detail?.child_jobs.some((job) => job.id === jobId)) throw new ConversationUnavailable();
  return { id, detail, extra };
}

function DocChat({ panel }: { panel?: DocPanel }) {
  const launch = panel?.launch;
  const [url] = useState(() => launch?.url ?? new URL(location.href));
  const [start] = useState(() => readDocLaunch(url));
  const {
    params,
    legacyLink,
    initialShare,
    initialId,
    initialJob,
    initialTurn,
    initialQuestion,
    initialDraft,
    initialInvoice,
    initialEmailQuote,
    initialEmail,
    initialTourAsk,
    initialLinkedRecord,
    initialContext,
    recentRecord,
  } = start;
  const workspace = new URLSearchParams(url.hash.slice(1)).get("workspace") ?? launch?.originKey ?? null;
  const composerId = questionKey(start, workspace);
  const visible = panel?.visible ?? true;
  const popout = !panel && params.get("popout") === "1";
  const [windowNotice, setWindowNotice] = useState("");
  const [offeredQuestion, setOfferedQuestion] = useState<{ text: string; label: string } | null>(null);

  const [id, setId] = useState(initialId);
  const [recent, setRecent] = useState<Conversation[]>([]);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [partner, setPartner] = useState<string>();
  const [shared, setShared] = useState<ShareSummary[]>([]);
  const [shareUnavailable, setShareUnavailable] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [chatsOpen, setChatsOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(true);
  const [title, setTitle] = useState("");
  const [outreachRead, setOutreachRead] = useState<{ generation: number; session: RecordSkillSession }>();
  const [outreachGeneration, setOutreachGeneration] = useState(0);
  const [olderFailed, setOlderFailed] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [jobs, setJobs] = useState<ChildJob[]>([]);
  const [addingJobsFor, setAddingJobsFor] = useState<string>();
  const childGeneration = useRef(0);
  const [forkedFrom, setForkedFrom] = useState<z.infer<typeof forkOrigin> | null>(null);
  const [edit, setEdit] = useState<Turn | null>(null);
  const [opinionSource, setOpinionSource] = useState<Turn | null>(null);
  const opinionRequests = useRef(new Map<string, Record<string, string>>());
  const [question, setQuestion] = useState("");
  const [emailRevision, setEmailRevision] = useState<EmailRevisionSelection>();
  const [documents, setDocuments] = useState<FiledDocument[]>([]);
  const [questionFiles, setQuestionFiles] = useState<QuestionFile[]>([]);
  const [questionFileMessage, setQuestionFileMessage] = useState<string>();
  const [questionFileTurns, setQuestionFileTurns] = useState<ReadonlySet<string>>(() => new Set());
  const [filing, setFiling] = useState<FilingState>({ kind: "idle" });
  const uploading = filing.kind === "filing";
  const [draggingFile, setDraggingFile] = useState(false);
  const [openDocument, setOpenDocument] = useState<FiledDocument>();
  const upload = useRef<AbortController>(null);
  const documentInput = useRef<HTMLInputElement>(null);
  const privateDraft = useRef<((field: DraftField, id: string | null) => TextDraft) | null>(null);
  const [pickedRecords, setPickedRecords] = useState<RecordPicks>([]);
  const [emailQuote, setEmailQuote] = useState(initialEmailQuote);
  const [emailQuoteMessage, setEmailQuoteMessage] = useState<string>();
  const [firstPick, secondPick] = pickedRecords;
  const [rejectedComparison, setRejectedComparison] = useState<ComparisonPicks>();
  const needsReplacement =
    rejectedComparison &&
    (!secondPick ||
      rejectedComparison.every((ref) =>
        pickedRecords.some((record) => record.ref.kind === ref.kind && record.ref.id === ref.id),
      ));
  const [pickerOpen, setPickerOpen] = useState(false);
  const [choice, setQuickAction] = useState<QuickChoice>();
  const quickAction = choice && "launch" in choice ? choice : undefined;
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const modelPickerButton = useRef<HTMLButtonElement>(null);
  const [pendingAsk, setPendingAsk] = useState<AskAttempt | null>(null);
  const [noteResubmission, setNoteResubmission] = useState<{ turn: string; body: string | null }>();
  const [noteResubmitMessage, setNoteResubmitMessage] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<keyof typeof statusText | null>(null);
  const [draftSendConflict, setDraftSendConflict] = useState<keyof typeof draftChangeText>();
  const [draftSaveCount, setDraftSaveCount] = useState(0);
  const retired = useRef(false);
  const active = useRef(false);
  const saveGeneration = useRef(0);
  const resumeLiveRead = useRef<() => void>(undefined);
  const conversationPane = useRef<HTMLDivElement>(null);
  const linkedTurnElement = useRef<HTMLLIElement>(null);
  const openedLinkedTurn = useRef(false);
  const chatsPanel = useRef<HTMLElement>(null);
  const chatsToggle = useRef<HTMLButtonElement>(null);
  const questionBox = useRef<HTMLTextAreaElement>(null);
  const restoreCaret = useRef<boolean | number>(false);
  const firstContext = turns[0]?.context;
  const origin = recordSkillContext.safeParse(firstContext).data;
  const outreachKind = origin?.kind;
  const outreachId = origin?.id;
  const originSkill = origin?.skill;
  const outreachSession = outreachRead?.session;
  const outreachOrigin =
    outreachSession?.conversation_id === id &&
    outreachSession.record.ref.id === outreachId &&
    outreachSession.record.ref.kind === outreachKind &&
    outreachSession.skill === originSkill
      ? outreachSession
      : undefined;
  const currentVendorOutreach =
    outreachRead?.generation === outreachGeneration && outreachOrigin?.skill === "vendor_outreach"
      ? outreachOrigin
      : undefined;
  const chatTitle = outreachOrigin?.title ?? title;
  const [renamingTitle, setRenamingTitle] = useState(false);
  const [archivedChat, setArchivedChat] = useState<string | null>(null);
  const [changeFailed, setChangeFailed] = useState(false);
  const chatView = useChatView(
    partner !== undefined,
    (path, signal) => docFetch(path, conversationList, { signal, boundRead: true }),
    (page) => {
      setRecent(page.conversations);
      setNextBefore(page.next_before);
      setArchivedChat(null);
    },
  );
  const { view, setView, failed: viewFailed } = chatView;
  const latest = turns.at(-1);
  const playbookPicker = useRef<HTMLSelectElement>(null);
  const playbookTask =
    latest?.playbook_choices?.length && latest.context && !quickAction && !firstPick && !emailRevision
      ? latest.context.kind === "reply_draft"
        ? draftRequest.parse(latest.context)
        : "workflow" in latest.context || "skill" in latest.context
          ? latest.context
          : undefined
      : undefined;
  const latestQuestion = latest?.second_opinion_of ? turns.filter((turn) => !turn.second_opinion_of).at(-1) : latest;
  const comparedTurns = new Set(
    turns.flatMap((turn) => (turn.second_opinion_of && turn.state === "answered" ? [turn.second_opinion_of] : [])),
  );
  const review = latestQuestion?.draft_review;
  const draftId = review?.draft_id ?? initialDraft?.id;
  const savedRevisionVersion = draftId
    ? turns.reduce(
        (max, turn) =>
          turn.confirmation?.kind === "reply_revision" && turn.confirmation.id === draftId
            ? Math.max(max, turn.confirmation.version)
            : max,
        0,
      )
    : 0;
  const draftRevisionKey = `${review?.version ?? initialDraft?.version ?? 0}:${savedRevisionVersion}:${draftSaveCount}`;
  const filingRecord = documentSkill.safeParse(latestQuestion?.context).data;
  const canAttach = ready && !busy && !pendingAsk && (!filingRecord || (!!id && !uploading));
  const attachLabel = filingRecord ? "File a document" : "Attach files";
  const hasQuestionFiles = (turn: Turn) => turn.has_question_files ?? questionFileTurns.has(turn.id);
  const linked = ready ? (id ? linkedRecordRef.safeParse(firstContext).data : initialLinkedRecord) : undefined;
  const knownLabel =
    linked && linked.kind === initialLinkedRecord?.kind && linked.id === initialLinkedRecord.id
      ? panel?.launch.label
      : undefined;
  const linkedLabel = useLinkedRecordLabel(origin ? undefined : linked, outreachOrigin?.record.label ?? knownLabel);
  const quickTargets = [firstPick?.ref, linked, recordRef.safeParse(id ? firstContext : initialContext).data];
  const quickTarget = quickTargets.find((target) => target && target.kind === quickAction?.launch.kind);
  const quickActionsReady =
    ready && !pendingAsk && !draftId && !filingRecord && !emailRevision && !emailQuote && !secondPick;
  const quickActions = useDocQuickActions({
    enabled: quickActionsReady,
    record: quickTargets.map((target) => launchRecord.safeParse(target).data).find(Boolean),
    skill: firstContext && "skill" in firstContext ? firstContext.skill : undefined,
    selected: choice,
    load: (path, signal) => docFetch(path, docWorkflowList, { signal, boundRead: true }),
    onPick(action, { start, end }) {
      setQuickAction(action);
      recall.current = null;
      writeQuestion(question.slice(0, start) + question.slice(end), start);
    },
    onStale: () => setQuickAction(undefined),
  });
  const workflowContext =
    quickAction && quickTarget && quickActions.selectionOffered
      ? { ...quickAction.launch, id: quickTarget.id }
      : undefined;
  const templateDealId = templateDeal(quickAction?.launch, quickTarget?.id);
  const quickRecordKind = quickAction?.launch.kind;
  const pickForAction = quickRecordKind === "deal" || quickRecordKind === "lead" ? quickRecordKind : undefined;
  const canPick =
    ready &&
    !filingRecord &&
    !emailRevision &&
    !secondPick &&
    !pendingAsk &&
    !draftId &&
    (quickAction ? !!pickForAction : id !== null || !initialContext);
  const pickLabel = quickAction
    ? `Choose a ${quickRecordKind}`
    : firstPick
      ? "Add a second record"
      : "Point Doc at a record";
  const draftStatus = latestQuestion?.state === "failed" ? review?.current : undefined;
  const reviewReason = draftStatus === "changed" || draftStatus === "gone" ? draftStatus : draftSendConflict;
  const notice = status
    ? statusText[status]
    : reviewReason
      ? draftChangeText[reviewReason]
      : needsReplacement
        ? "One record is no longer available. Remove a pick and add a replacement."
        : null;
  const activeTurn = currentTurn(turns);
  const contextShown = ready && (!!linked || (!!id && (jobs.length > 0 || !!addingJobsFor)));
  const leadDecisionTurn = turns
    .filter(
      (turn) =>
        !turn.second_opinion_of &&
        !turn.confirmation &&
        (turn.approval ||
          turn.email_draft ||
          turn.local_filing_id ||
          (turn.answer?.kind === "answer" && (turn.answer.proposal || turn.answer.artifact))),
    )
    .at(-1)?.id;
  const waiting = latest?.state === "waiting";
  const pendingTurnId = waiting ? latest.id : activeTurn?.id;
  const stopTurn = question === "" ? activeTurn : undefined;
  const now = useNow(!!activeTurn && !activeTurn.waiting_reason && !activeTurn.progress?.text);
  const revised = latest && forkedFrom?.revised_turn_id === latest.id ? forkedFrom : null;
  // The fork's revised turn is its first owned turn. Earlier positions come from ancestor chats.
  const firstOwnPosition = forkedFrom ? turns.find((turn) => turn.id === forkedFrom.revised_turn_id)?.position : 1;
  const childParent = turns
    .filter((turn) => firstOwnPosition !== undefined && turn.position >= firstOwnPosition && turn.state !== "waiting")
    .at(-1)?.id;
  const [macStatus, setMacStatus] = useState<DocLink | null>();
  const modelPicker = macStatus?.picker;
  const opinionCatalog =
    macStatus?.status === "mac_off" || macStatus?.status === "not_set_up" ? [] : (modelPicker?.providers ?? []);
  const firstChoice = modelPicker?.choice.first;
  const firstReport = modelPicker?.providers.find(({ provider }) => provider === firstChoice?.provider);
  const chosenModel = firstReport?.models.find(({ id }) => id === firstChoice?.model);
  const modelLabel =
    chosenModel?.label ?? (firstChoice && firstReport ? providerNames[firstChoice.provider] : "Choose model");
  const codexOnly = modelPicker?.providers.length === 1 && modelPicker.providers[0]?.provider === "codex";
  const needsModel = codexOnly && !firstReport && modelPicker.choice.second?.provider !== "codex";
  // The Mac can come on, sign out or hit its plan limit while a question waits, so its status is read again when the latest question changes. A replayed ask keeps its state but gets a new id.
  const macCheck = ready && `${latest?.id}:${latest?.state}:${latest?.waiting_reason}`;
  const retry =
    pendingAsk ??
    (latest?.state === "failed" && !latest.home_note && !latest.second_opinion_of && !hasQuestionFiles(latest)
      ? {
          ask: {
            question: latest.question,
            idempotency_key: latest.idempotency_key,
            // The engine hashes the first ask without a conversation ID.
            ...(!revised && latest.position > 1 && id ? { conversation_id: id } : {}),
            ...(latest.context?.kind === "reply_draft"
              ? !revised && latest.position === 1 && { context: draftRequest.parse(latest.context) }
              : latest.context && "quote" in latest.context
                ? {
                    context: emailQuoteAsk.parse({
                      kind: "email",
                      id: latest.context.id,
                      quote: latest.context.quote,
                      ...(latest.context.deal_id && { deal_id: latest.context.deal_id }),
                    }),
                  }
                : latest.context &&
                  !("unavailable" in latest.context) &&
                  (!("skill" in latest.context) ||
                    "email_revision" in latest.context ||
                    ("documents" in latest.context && latest.context.documents?.length)) && {
                    context: latest.context,
                  }),
          },
        }
      : null);
  const canRetry = retry && !uploading && !reviewReason && status !== "loadFailed";
  const failedNote = latest?.state === "failed" && latest.home_note ? latest : undefined;
  const inlineResend =
    failedNote && id && !pendingAsk && !uploading && !reviewReason
      ? noteResubmission?.turn === failedNote.id && noteResubmission.body === null
        ? undefined
        : () => resubmitHomeNote(id, failedNote.id)
      : canRetry && !pendingAsk
        ? () => send(retry)
        : undefined;
  const questionLength = [...question].length;
  const showCount = questionLength >= questionCountFrom;
  const hasBlankQuoteAsk = !id && Boolean(emailQuote) && question.trim().length === 0 && !question.includes("\0");
  const canSend =
    ready &&
    !busy &&
    !uploading &&
    !waiting &&
    macStatus !== undefined &&
    !needsModel &&
    !reviewReason &&
    !needsReplacement &&
    (!quickAction || !!workflowContext) &&
    (!emailRevision || (!emailRevision.stale && emailRevision.context.email_revision.fields.length > 0)) &&
    status !== "loadFailed" &&
    !pendingAsk &&
    !noteResubmission?.body &&
    (validQuestion(question, questionLength) || hasBlankQuoteAsk);

  const clearAttachments = useCallback(() => {
    upload.current?.abort();
    setDocuments([]);
    setOpenDocument(undefined);
    setQuestionFiles([]);
    setQuestionFileMessage(undefined);
    setDraggingFile(false);
    setFiling({ kind: "idle" });
  }, []);

  const showUnavailable = useCallback(() => {
    clearAttachments();
    setTurns([]);
    setJobs([]);
    setAddingJobsFor(undefined);
    setReady(false);
    setStatus(legacyLink ? "older" : "unavailable");
  }, [clearAttachments, legacyLink]);

  const run = useCallback(
    async (failure: keyof typeof statusText | null, work: () => Promise<void>) => {
      if (active.current || retired.current) return;
      active.current = true;
      saveGeneration.current += 1;
      setBusy(true);
      setStatus(null);
      try {
        await work();
        return !retired.current;
      } catch (error) {
        if (retired.current) return;
        if (error instanceof ConversationUnavailable) {
          showUnavailable();
        } else if (failure) {
          setStatus(failure);
        } else {
          throw error;
        }
      } finally {
        active.current = false;
        if (!retired.current) setBusy(false);
      }
    },
    [showUnavailable],
  );

  const load = useCallback(
    async (chatId: string | null) => {
      await run("loadFailed", async () => {
        const { conversations, next_before } = await docFetch("/conversations", conversationList);
        if (retired.current) return;
        setRecent(conversations);
        setNextBefore(next_before);
        const opened = await openConversation(chatId, initialJob, conversations);
        if (retired.current) return;
        chatId = opened.id;
        const { detail, extra } = opened;
        if (extra.length) setRecent((rows) => [...rows, ...extra]);
        const { privateSession, privateTextDraft } = await sessionModule();
        const session = await privateSession()?.verify({ fresh: false });
        if (retired.current || !session) return;
        const actor = session.actor.slug;
        setPartner(actor);
        if (initialShare !== null) return;
        const storage = (field: DraftField, id: string | null) =>
          field === "doc-question" ? docQuestionDraft(actor, id) : privateTextDraft(window, actor, field, id);
        privateDraft.current = storage;
        setId(chatId);
        setTurns(detail?.turns ?? []);
        setJobs(detail?.child_jobs ?? []);
        setForkedFrom(detail?.forked_from ?? null);
        setTitle(detail?.conversation.title ?? "");
        const draft = storage("doc-question", chatId ?? composerId);
        const savedQuestion = draft.read();
        const replyDraft = homeReplyDraft(chatId, savedQuestion, launch);
        const { question, offered, consume } =
          replyDraft ?? startingQuestion(start, url.hash, chatId, savedQuestion, launch);
        setOfferedQuestion(
          offered
            ? {
                text: offered,
                label: replyDraft ? "Restore previous chat draft" : "Replace draft with suggested question",
              }
            : null,
        );
        if (consume) {
          if (question !== savedQuestion) draft.write(question);
          history.replaceState(history.state, "", location.pathname + location.search);
        }
        restoreCaret.current = question.length > 0 && !launch;
        setQuestion(question);
        setReady(true);
      });
    },
    [run, initialJob, initialShare, composerId, start, url, launch],
  );

  useEffect(() => {
    function clear() {
      retired.current = true;
      clearAttachments();
      privateDraft.current = null;
      setId(null);
      setRecent([]);
      setPartner(undefined);
      setShared([]);
      setSharing(false);
      setNextBefore(null);
      setTurns([]);
      setJobs([]);
      setAddingJobsFor(undefined);
      setForkedFrom(null);
      setEdit(null);
      setOpinionSource(null);
      opinionRequests.current.clear();
      setTitle("");
      setOutreachRead(undefined);
      setEmailRevision(undefined);
      setQuestion("");
      setPendingAsk(null);
      setQuestionFileTurns(new Set());
      setPickedRecords([]);
      setEmailQuote(undefined);
      setRejectedComparison(undefined);
      setPickerOpen(false);
      setQuickAction(undefined);
      setModelPickerOpen(false);
      setMacStatus(null);
      setDraftSendConflict(undefined);
      setReady(false);
      setBusy(false);
      setStatus("signIn");
    }
    window.addEventListener("doctorcre-session-invalidated", clear);
    void load(initialId);
    return () => {
      retired.current = true;
      upload.current?.abort();
      window.removeEventListener("doctorcre-session-invalidated", clear);
    };
  }, [clearAttachments, load, initialId]);

  useEffect(() => {
    if (!partner) return;
    const controller = new AbortController();
    const { signal } = controller;
    void docFetch("/shares", incomingShares, { signal })
      .then(({ shares }) => {
        if (!signal.aborted && !retired.current) setShared(shares);
      })
      .catch((error: unknown) => {
        if (!retired.current) reportDocReadFailure("read shared chats", error, signal);
      });
    return () => controller.abort();
  }, [partner]);

  useEffect(() => {
    if (!ready || !id || !outreachKind || !outreachId || !originSkill) return;
    const controller = new AbortController();
    const { signal } = controller;
    const path = `/skill-sessions/${outreachKind}/${outreachId}/${originSkill}`;
    const session =
      outreachKind === "vendor"
        ? docFetch(path, vendorOutreachSession, { signal })
        : outreachKind === "deal"
          ? docFetch(path, dealSkillSession, { signal })
          : docFetch(path, leadOutreachSession, { signal });
    void session
      .then((session) => {
        if (!signal.aborted && !retired.current) setOutreachRead({ generation: outreachGeneration, session });
      })
      .catch((error: unknown) => {
        if (!retired.current) reportDocReadFailure("read outreach session", error, signal);
      });
    return () => controller.abort();
  }, [ready, id, outreachKind, outreachId, originSkill, outreachGeneration]);

  useEffect(() => {
    for (const turn of turns) {
      const sourceId = turn.second_opinion_of;
      if (!sourceId || isPendingTurn(turn)) continue;
      const storage = privateDraft.current?.("doc-second-opinion", sourceId);
      const keys = opinionRequests.current.get(sourceId) ?? readOpinionKeys(storage);
      const settled = Object.keys(keys).find((choice) => keys[choice] === turn.idempotency_key);
      if (!settled) continue;
      delete keys[settled];
      const hasPending = Object.keys(keys).length > 0;
      if (!hasPending) opinionRequests.current.delete(sourceId);
      storage?.write(hasPending ? JSON.stringify(keys) : "");
    }
  }, [turns]);

  const canReadLive = useEffectEvent(() => ready && !busy && !active.current && !retired.current);
  const readLiveConversation = useEffectEvent(async (signal: AbortSignal) => {
    if (!id) return;
    const generation = saveGeneration.current;
    const childRead = childGeneration.current;
    try {
      const { turns: saved, child_jobs: children } = await docFetch(conversationDetailPath(id), conversationDetail, {
        signal,
        boundRead: true,
      });
      if (signal.aborted || retired.current) return;
      if (childRead === childGeneration.current) setJobs(children);
      if (generation === saveGeneration.current) setTurns(saved);
    } catch (error) {
      if (
        error instanceof ConversationUnavailable &&
        !signal.aborted &&
        !retired.current &&
        generation === saveGeneration.current
      ) {
        showUnavailable();
        return;
      }
      return liveReadDelay(error);
    }
  });
  const readLiveChatMarks = useEffectEvent(async (signal: AbortSignal) => {
    const ids = recent.filter((chat) => chat.id !== id && chat.state === "working").map((chat) => chat.id);
    async function readBatch(batch: string[]) {
      const params = new URLSearchParams({ ids: batch.join(",") });
      try {
        const { conversations } = await docFetch(`/conversations?${params}`, conversationList, {
          signal,
          boundRead: true,
        });
        if (signal.aborted || retired.current) return;
        const updates = new Map(conversations.map((chat) => [chat.id, chat]));
        setRecent((chats) => chats.map((chat) => updates.get(chat.id) ?? chat));
      } catch (error) {
        return liveReadDelay(error);
      }
    }
    // eslint-disable-next-line no-restricted-syntax -- Reads only loaded chat IDs, up to 30 at a time.
    for (let offset = 0; offset < ids.length && !signal.aborted; offset += 30) {
      if (document.hidden) return 0;
      const retryAfter = await readBatch(ids.slice(offset, offset + 30));
      if (retryAfter !== undefined) return retryAfter;
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let pending = false;
    let reading = false;
    let readTimer: number | undefined;
    let failures = 0;
    let retryNotBefore = 0;
    const canRead = () => !signal.aborted && !document.hidden && navigator.onLine && canReadLive();

    function clearReadTimer() {
      window.clearTimeout(readTimer);
      readTimer = undefined;
    }

    function wake() {
      clearReadTimer();
      return read();
    }

    function scheduleRead(delay: number) {
      // eslint-disable-next-line no-restricted-syntax -- At most three automatic retries per failed invalidation. Hidden, offline and unmount clear the timer.
      readTimer = window.setTimeout(wake, delay);
    }

    function retryRead(retryAfter: number) {
      if (pending) failures = 0;
      pending = failures < 3 && retryAfter <= 30_000;
      if (!pending) {
        failures = 0;
        return;
      }
      retryNotBefore = Date.now() + retryAfter;
      const backoff = 1_000 * 2 ** failures * (0.5 + Math.random() * 0.5);
      failures++;
      if (canRead()) scheduleRead(Math.max(backoff, retryAfter));
    }

    async function read() {
      if (reading || !pending || readTimer !== undefined || !canRead()) return;
      const remaining = retryNotBefore - Date.now();
      if (remaining > 0) {
        scheduleRead(remaining);
        return;
      }
      reading = true;
      try {
        // eslint-disable-next-line no-restricted-syntax -- Each pass consumes a pending notice or a snapshot superseded by a local write, until unmount.
        while (pending && canRead()) {
          pending = false;
          const turnSave = saveGeneration.current;
          const childSave = childGeneration.current;
          const [turnRetry, marksRetry] = await Promise.all([readLiveConversation(signal), readLiveChatMarks(signal)]);
          if (turnRetry !== undefined || marksRetry !== undefined) {
            // eslint-disable-next-line no-restricted-syntax -- Three automatic retries max per notice while Ask Doc is visible.
            retryRead(Math.max(turnRetry ?? 0, marksRetry ?? 0));
            break;
          }
          failures = 0;
          retryNotBefore = 0;
          // A local write may have superseded the snapshot while the read was in flight.
          pending ||= turnSave !== saveGeneration.current || childSave !== childGeneration.current;
        }
      } finally {
        reading = false;
      }
    }

    resumeLiveRead.current = () => void read();
    const unsubscribe = mountLiveRefresh(
      document,
      ["doc-turn"],
      (notice) => {
        pending = true;
        return notice ? read() : wake();
      },
      { onResume: wake },
    );
    // eslint-disable-next-line no-restricted-syntax -- Wake only the pending live read and remove its listeners on unmount.
    document.addEventListener("visibilitychange", wake, { signal });
    // eslint-disable-next-line no-restricted-syntax -- Focus wakes only the pending live read and the listener is removed on unmount.
    window.addEventListener("focus", wake, { signal });
    // eslint-disable-next-line no-restricted-syntax -- Going online wakes only the pending live read and the listener is removed on unmount.
    window.addEventListener("online", wake, { signal });
    window.addEventListener("offline", clearReadTimer, { signal });
    function stop() {
      unsubscribe();
      clearReadTimer();
      controller.abort();
      resumeLiveRead.current = undefined;
    }
    window.addEventListener("doctorcre-session-invalidated", stop, { once: true });
    return () => {
      window.removeEventListener("doctorcre-session-invalidated", stop);
      stop();
    };
  }, []);

  useEffect(() => {
    if (ready && !busy) resumeLiveRead.current?.();
  }, [busy, ready]);

  useEffect(() => {
    if (!macCheck) return;
    const controller = new AbortController();
    void sessionModule()
      .then(({ sessionFetch }) => readDocLinkStatus(sessionFetch, controller.signal))
      .then((status) => {
        if (!controller.signal.aborted && !retired.current) setMacStatus(status);
      });
    return () => controller.abort();
  }, [macCheck]);

  // While the phone drawer is open, keys anywhere act on it: Escape closes it and Tab stays inside it.
  const onDrawerKey = useEffectEvent((event: KeyboardEvent) => {
    const panel = chatsPanel.current;
    if (launch && !panel?.closest("dialog")?.contains(document.activeElement)) return;
    if (event.key === "Escape") return closeChats();
    if (event.key !== "Tab" || !panel) return;
    const targets = [...panel.querySelectorAll<HTMLElement>("a[href], button:not(:disabled), input")];
    const [first, last] = event.shiftKey ? [targets.at(-1), targets[0]] : [targets[0], targets.at(-1)];
    if (panel.contains(document.activeElement) && document.activeElement !== last) return;
    event.preventDefault();
    first?.focus();
  });

  useEffect(() => {
    if (!visible || !chatsOpen) return;
    document.addEventListener("keydown", onDrawerKey);
    return () => document.removeEventListener("keydown", onDrawerKey);
  }, [chatsOpen, visible]);

  // On a slow phone the drawer can open before the list arrives; focus moves to the current chat once it shows,
  // unless the partner has moved focus since the drawer placed it.
  const sharedChats = shared.filter(({ share_id }) => share_id !== initialShare || !shareUnavailable);
  const listedChats = viewedChats(recent, view);
  const currentListed =
    listedChats.some((chat) => chat.id === id) || sharedChats.some(({ share_id }) => share_id === initialShare);
  const drawerFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!visible || !chatsOpen) {
      drawerFocus.current = null;
      return;
    }
    if (drawerFocus.current && drawerFocus.current !== document.activeElement) return;
    drawerFocus.current =
      chatsPanel.current?.querySelector<HTMLElement>(currentListed ? "[aria-current]" : "a") ?? null;
    drawerFocus.current?.focus();
  }, [chatsOpen, currentListed, visible]);

  function replaceChat(row: Conversation) {
    setRecent((rows) =>
      rows.some((chat) => chat.id === row.id) ? rows.map((chat) => (chat.id === row.id ? row : chat)) : [...rows, row],
    );
  }

  // One chat's changes reach the Engine in the order the partner made them, so Undo always lands after Archive.
  const chatWrites = useRef(new Map<string, Promise<void>>());
  function changeChat(chatId: string, change: ChatChange) {
    const before = recent.find((chat) => chat.id === chatId);
    const shownTitle = title;
    const list = chatView.hold();
    chatView.supersede();
    if (before) replaceChat(applyChange(before, change));
    if (chatId === id && change.kind === "title" && change.title) setTitle(change.title);
    setArchivedChat(change.kind === "archive" && change.archived && !view.archived ? chatId : null);
    setChangeFailed(false);
    function undo() {
      // Another view's list never takes back a row it did not read.
      if (before && list.current()) replaceChat(before);
      if (chatId === id) setTitle(shownTitle);
      setArchivedChat(null);
    }
    const queued = chatWrites.current.get(chatId) ?? Promise.resolve();
    const write: Promise<void> = queued.then(() =>
      saveChange(chatId, change, () => chatWrites.current.get(chatId) === write, undo),
    );
    chatWrites.current.set(chatId, write);
    void write.then(() => {
      if (chatWrites.current.get(chatId) === write) chatWrites.current.delete(chatId);
    });
  }

  /** A refused write puts the row back; once the Engine has saved it, a failed reread keeps what the partner sees. */
  async function saveChange(chatId: string, change: ChatChange, newest: () => boolean, undo: () => void) {
    const { path, body } = changeRequest(chatId, change);
    try {
      await docFetch(path, changedChat, { body });
    } catch (error) {
      if (retired.current) return;
      if (newest()) undo();
      if (change.kind !== "seen") setChangeFailed(true);
      reportDocReadFailure("change chat", error);
      return;
    }
    chatView.supersede();
    if (change.kind === "seen" || !newest()) return;
    await rereadChat(chatId, change.kind === "title", newest).catch((error: unknown) => {
      if (!retired.current) reportDocReadFailure("refresh changed chat", error);
    });
  }

  /** The saved row stays only in a search it still matches; the open chat's header shows its saved name. */
  async function rereadChat(chatId: string, renamed: boolean, newest: () => boolean) {
    const list = chatView.hold();
    const [row] = (await docFetch(chatReadPath(chatId, list.view.q), conversationList)).conversations;
    if (retired.current || !newest() || !list.current()) return;
    if (row) replaceChat(row);
    else if (list.view.q.trim()) setRecent((rows) => rows.filter((chat) => chat.id !== chatId));
    if (chatId !== id || !(row || renamed)) return;
    // A rename can take the open chat out of the search, so its header reads the row without the search.
    const [opened] = row ? [row] : (await docFetch(chatReadPath(chatId), conversationList)).conversations;
    if (opened && !retired.current && newest()) setTitle(opened.title);
  }

  // Opening a chat, or an answer landing while it shows, marks the chat seen once; Mark unread then holds.
  const seenAnswer = useRef("");
  const answeredId = turns.filter((turn) => turn.state === "answered").at(-1)?.id ?? "";
  const openUnseen = recent.find((chat) => chat.id === id)?.unseen;
  const markSeen = useEffectEvent((chatId: string) => changeChat(chatId, { kind: "seen", unseen: false }));
  useEffect(() => {
    // Until the chat's read state is known there is nothing to mark, and opening still counts once it arrives.
    if (!visible || !ready || !id || initialShare !== null || openUnseen === undefined) return;
    const key = `${id} ${answeredId}`;
    if (seenAnswer.current === key) return;
    const opening = !seenAnswer.current.startsWith(`${id} `);
    seenAnswer.current = key;
    if (opening ? openUnseen : answeredId && !document.hidden) markSeen(id);
  }, [visible, ready, id, answeredId, openUnseen, initialShare]);

  function closeChats() {
    setChatsOpen(false);
    chatsToggle.current?.focus();
  }

  function loadOlder() {
    if (!nextBefore) return;
    const list = chatView.hold();
    void run("loadFailed", async () => {
      try {
        const page = await docFetch(chatListPath(list.view, nextBefore), conversationList);
        if (retired.current || !list.current()) return;
        setRecent((rows) => [...new Map([...rows, ...page.conversations].map((chat) => [chat.id, chat])).values()]);
        setNextBefore(page.next_before);
        setOlderFailed(false);
      } catch (error) {
        // An older page of a view the partner has left cannot stop the chat.
        if (retired.current || !list.current()) return;
        setOlderFailed(true);
        throw error;
      }
    });
  }

  async function refreshTurns(chatId: string) {
    const { turns: saved } = await docFetch(conversationDetailPath(chatId), conversationDetail, { boundRead: true });
    if (!retired.current) setTurns(saved);
  }

  function resubmitHomeNote(chatId: string, turnId: string) {
    void run("sendFailed", async () => {
      setNoteResubmitMessage("");
      const body =
        noteResubmission?.turn === turnId && noteResubmission.body
          ? noteResubmission.body
          : homeNoteBody({ action: "retry", conversation_id: chatId, turn_id: turnId });
      const { sessionFetch } = await sessionModule();
      const result = await submitHomeNote(sessionFetch, body);
      if (retired.current) return;
      if (result.state === "unknown") {
        setNoteResubmission({ turn: turnId, body });
        setNoteResubmitMessage("Could not confirm the note. Check outcome before sending again.");
        return;
      }
      setNoteResubmission(result.state === "accepted" ? { turn: turnId, body: null } : undefined);
      setNoteResubmitMessage(result.state === "accepted" ? "Note left for Doc" : "This note couldn’t be retried.");
      try {
        await refreshTurns(chatId);
      } catch (error) {
        reportRevisionRefreshFailure(error);
        if (result.state === "accepted" && !retired.current) setNoteResubmitMessage("Saved. Refresh unavailable.");
      }
    });
  }

  function reportRevisionRefreshFailure(error: unknown) {
    if (!retired.current) reportDocReadFailure("refresh email revision", error);
  }

  function opinionModels(turn: Turn) {
    const provider = docProvider.safeParse(turn.answered_by).data;
    const original = turn.answered_model ?? (provider ? { provider, model: null, effort: null } : null);
    return { originalProvider: original?.provider, providers: secondOpinionProviders(opinionCatalog, original) };
  }

  function noteRecentTurn(chatId: string, chatTitle: string, turn: Turn) {
    setRecent((rows) => {
      const chat = rows.find((row) => row.id === chatId) ?? {
        id: chatId,
        title: chatTitle,
        created_at: turn.created_at,
        unseen: false,
      };
      return [{ ...chat, last_message_at: turn.created_at }, ...rows.filter((row) => row.id !== chatId)];
    });
  }

  async function requestOpinion(sourceId: string, choice: DocChoice) {
    try {
      await run(null, async () => {
        const storage = privateDraft.current?.("doc-second-opinion", sourceId);
        const keys = opinionRequests.current.get(sourceId) ?? readOpinionKeys(storage);
        const choiceKey = opinionChoiceKey(choice);
        const key = keys[choiceKey] ?? crypto.randomUUID();
        keys[choiceKey] = key;
        opinionRequests.current.set(sourceId, keys);
        storage?.write(JSON.stringify(keys));
        const { conversation_id, turn } = await docFetch(
          `/turns/${encodeURIComponent(sourceId)}/second-opinion`,
          sendResponse,
          { body: { idempotency_key: key, model: choice } },
        );
        if (retired.current) return;
        if (conversation_id !== id || turn.second_opinion_of !== sourceId) throw Error("Invalid second opinion");
        if (!latest || turn.position > latest.position) noteRecentTurn(conversation_id, title, turn);
        setTurns((rows) =>
          rows.some((row) => row.id === turn.id)
            ? rows.map((row) => (row.id === turn.id ? turn : row))
            : [...rows, turn],
        );
        conversationPane.current?.scrollTo({ top: 0 });
      });
    } catch (error) {
      if (error instanceof DocRequestFailed && error.status === 422) {
        const refusal = secondOpinionRefusal.safeParse(error.payload).data;
        if (refusal?.error === "invalid_field_value") {
          if (refusal.fields?.some((field) => field === "proposal" || field === "action" || field === "actions"))
            return "Second opinions can’t propose changes or take actions.";
          if (refusal.fields?.includes("model"))
            return "That model is no longer available for a second opinion. Choose another model.";
        }
        return refusal?.hint || "Doc couldn’t accept this second opinion request.";
      }
      if (conflictCode(error) === "turn_in_progress")
        return "Wait for Doc to finish before asking for a second opinion.";
      throw error;
    }
  }

  function changeTurn(turn: Turn, change: { kind: "stop" | "remove" } | { kind: "edit"; question: string }) {
    if (!id) return Promise.resolve(undefined);
    const failure = change.kind === "edit" ? "editFailed" : change.kind === "remove" ? "removeFailed" : "stopFailed";
    return run(failure, async () => {
      const path = `/turns/${encodeURIComponent(turn.id)}`;
      try {
        if (change.kind === "edit") {
          await docFetch(`${path}/question`, turnResponse, { body: { question: change.question } });
        } else {
          await docFetch(`${path}/cancel`, turnResponse, { body: {} });
        }
      } catch (error) {
        const expected = change.kind === "edit" ? "turn_started" : "turn_finished";
        if (conflictCode(error) !== expected) throw error;
      }
      if (!retired.current) await refreshTurns(id);
    });
  }

  function reviseEmail(card: EmailDraft, skill: z.infer<typeof emailSkill>) {
    setEmailRevision({
      context: { ...skill, email_revision: { draft_id: card.id, version: card.version, fields: [] } },
      stale: false,
    });
    questionBox.current?.focus();
  }

  function clearSentDraft(text: string) {
    const draft = privateDraft.current?.("doc-question", id ?? composerId);
    if (!panel || draft?.read() === text) draft?.write("");
  }

  function send(attempt: AskAttempt, focusComposer = false) {
    if (upload.current) return;
    const { ask, files } = attempt;
    void run("sendFailed", async () => {
      setPendingAsk(attempt);
      setQuestionFileMessage(undefined);
      const path =
        revised && latest?.idempotency_key === ask.idempotency_key
          ? editPath(revised.conversation_id, revised.turn_id, ask.context)
          : `/turns${ask.context?.kind === "deal" ? dealOptIn : knowledgeDraftOptIn}`;
      const revision = ask.context && "email_revision" in ask.context ? ask.context : undefined;
      const result = await docFetch(path, sendResponse, { body: askBody(attempt) }).catch(async (error: unknown) => {
        if (retired.current) return;
        const refusal = files?.length ? questionUploadRefusal(error) : undefined;
        if (refusal) {
          setQuestionFileMessage(refusal);
          setPendingAsk(null);
          return;
        }
        if (
          ask.context?.kind === "comparison" &&
          latest?.idempotency_key !== ask.idempotency_key &&
          error instanceof DocRequestFailed &&
          error.status === 404 &&
          docRefusal.safeParse(error.payload).data?.error === "not_found"
        ) {
          setRejectedComparison(ask.context.records);
          setPendingAsk(null);
          return;
        }
        if (
          ask.context &&
          "quote" in ask.context &&
          error instanceof DocRequestFailed &&
          (error.status === 422 || error.status === 404)
        ) {
          setEmailQuoteMessage("The quoted email text could not be verified. Remove the quote or reopen the email.");
          setPendingAsk(null);
          return;
        }
        if (id && conflictCode(error) === "turn_waiting") {
          setPendingAsk(null);
          await refreshTurns(id);
          return;
        }
        const conflict = draftConflict(error);
        if (!conflict) throw error;
        if (revision && id) {
          setEmailRevision({ context: revision, stale: true });
          setPendingAsk(null);
          await refreshTurns(id).catch(reportRevisionRefreshFailure);
          return;
        }
        if (latestQuestion?.state === "failed" && review) {
          setTurns((rows) =>
            rows.map((turn) =>
              turn.id === latestQuestion.id ? { ...turn, draft_review: { ...review, current: conflict } } : turn,
            ),
          );
        } else {
          setDraftSendConflict(conflict);
        }
        setPendingAsk(null);
      });
      if (!result || retired.current) return;
      const { conversation_id, turn } = result;
      if (files?.length) {
        if (turn.has_question_files === undefined) setQuestionFileTurns((ids) => new Set(ids).add(turn.id));
        setQuestionFiles([]);
      }
      if (id !== conversation_id && !ask.conversation_id && ask.context && "skill" in ask.context) {
        clearSentDraft(ask.question);
        if (panel) panel.received(chatHref(conversation_id));
        else openDoc(chatHref(conversation_id));
        return;
      }
      const firstQuestion = id !== conversation_id;
      const chatTitle = firstQuestion ? turn.question : title;
      if (firstQuestion) {
        if (!panel) history.replaceState(history.state, "", chatHref(conversation_id));
        if (
          panel &&
          partner &&
          recentRecord &&
          !quickAction &&
          ask.context?.kind === recentRecord.kind &&
          "id" in ask.context &&
          ask.context.id === recentRecord.id
        ) {
          deviceTextDraft(partner, "doc-recent", `${recentRecord.kind}:${recentRecord.id}`).write(conversation_id);
        }
        setId(conversation_id);
        setTitle(chatTitle);
      }
      if (latest?.id !== turn.id) {
        noteRecentTurn(conversation_id, chatTitle, turn);
      }
      setTurns((rows) => [...rows.filter((row) => row.id !== turn.id), turn]);
      // The pane is column-reverse, so scrollTop 0 is the latest turn.
      conversationPane.current?.scrollTo({ top: 0 });
      setPendingAsk(null);
      if (revision) {
        setEmailRevision(undefined);
        if (turn.state === "answered") await refreshTurns(conversation_id).catch(reportRevisionRefreshFailure);
      }
      if (latest?.idempotency_key !== ask.idempotency_key) {
        clearSentDraft(ask.question);
        restoreCaret.current = focusComposer;
        setQuestion("");
        setPickedRecords([]);
        setQuickAction(undefined);
        setEmailQuote(undefined);
        setRejectedComparison(undefined);
        setDocuments([]);
        setFiling({ kind: "idle" });
      }
    });
  }

  async function fileDocument(attempt: DocumentUpload) {
    if (!id || !filingRecord || !canAttach || active.current || upload.current || retired.current) return;
    const controller = new AbortController();
    upload.current = controller;
    setFiling({ kind: "filing" });
    const { signal } = controller;
    try {
      const { response, filing: filed } = await sendDocument(
        { kind: filingRecord.kind, id: filingRecord.id, conversationId: id },
        documentRequest,
        { ...attempt, kind: "other", replaces: "" },
        signal,
      );
      const body = await response.json().catch(() => null);
      if (signal.aborted) return;
      if (!response.ok) {
        const error = docRefusal.safeParse(body).data?.error ?? "";
        if (response.status >= 500 || response.status === 429) throw Error("Upload result unavailable");
        const message =
          !filed && response.status === 404
            ? "Document saves are off for this record."
            : error === "already_filed"
              ? "This file is already on this record."
              : error === "not_found"
                ? "This record is unavailable."
                : (documentRefusalMessages.get(error) ?? "The document could not be filed.");
        setFiling({ kind: "notice", message });
        return;
      }
      const { document_id, name, deal_id, lead_id } = filedReceipt.parse(body);
      if ((filingRecord.kind === "deal" ? deal_id : lead_id) !== filingRecord.id)
        throw Error("The filing receipt belongs to a different record");
      const { extraction_id } = await readFiledText(filingRecord, document_id, signal);
      if (signal.aborted) return;
      const chip = { document_id, name, extraction_id };
      setDocuments((files) => (files.some((file) => file.document_id === chip.document_id) ? files : [...files, chip]));
      setFiling({
        kind: "notice",
        message: extraction_id ? "Filed in Documents." : "Filed in Documents. No extracted text is available.",
      });
    } catch {
      if (signal.aborted) return;
      setFiling({ kind: "retry", attempt });
    } finally {
      upload.current = null;
    }
  }

  function chooseDocument(file: File) {
    if (!canAttach || active.current || upload.current) return;
    const refusal = fileRefusal(file);
    if (refusal) setFiling({ kind: "notice", message: refusal });
    else void fileDocument({ file, key: crypto.randomUUID() });
  }

  function addQuestionFiles(files: File[]) {
    const refusal = questionFileRefusal([...questionFiles.map(({ file }) => file), ...files]);
    setQuestionFileMessage(refusal);
    if (!refusal) {
      const added = files.map((file) => ({ id: crypto.randomUUID(), file }));
      setQuestionFiles((selected) => [...selected, ...added]);
    }
  }

  function chooseAttachments(files: File[]) {
    if (!canAttach || active.current || !files.length) return;
    if (!filingRecord) return addQuestionFiles(files);
    const [file] = files;
    if (files.length > 1) setFiling({ kind: "notice", message: "Drop one file at a time." });
    else if (file) chooseDocument(file);
  }

  const allChats = isDefaultView(view);
  // A shared copy never makes the private chat ready, but its sidebar list is loaded once the partner is known.
  const noChats = partner !== undefined && listedChats.length === 0 && (!allChats || sharedChats.length === 0);
  const emptyText = view.q.trim() ? "No chats match" : view.archived ? "No archived chats" : "No conversations yet";
  const newEmptyChat = ready && !id && !pendingAsk;
  const [findRequest, setFindRequest] = useState(0);
  const findReturn = useRef<HTMLElement | null>(null);
  const refocusAfterFind = useRef(false);
  const recall = useRef<QuestionRecall>(null);
  const questions = askedQuestions(turns.filter((turn) => !turn.second_opinion_of).map((turn) => turn.question));
  const follow = useFollowLatest(conversationPane, {
    arriving: !!activeTurn,
    latestAnswer: turns.filter((turn) => turn.state === "answered").at(-1)?.id,
  });
  useAnswerReadySignal(turns, id ?? null, () => {
    panel?.resume();
    follow.jump();
  });

  const runningTurn = activeTurn?.id;
  useEffect(() => {
    if (!runningTurn) return;
    return watchHiddenAnswer(async (signal) => {
      if (canReadLive()) await readLiveConversation(signal);
    });
  }, [runningTurn]);

  function showQuestion(text: string, caret: number | true = true) {
    restoreCaret.current = caret;
    setQuestion(text);
  }

  function writeQuestion(text: string, caret?: number) {
    privateDraft.current?.("doc-question", id ?? composerId).write(text);
    showQuestion(text, caret);
  }

  function quoteSelection(text: string) {
    if (!ready || pendingAsk) return;
    recall.current = null;
    writeQuestion(withQuote(question, text));
  }

  function forgetNewChatDraft() {
    if (!panel && initialShare === null && (id || composerId)) privateDraft.current?.("doc-question", null).write("");
  }

  function toggleChats() {
    if (chatsToggle.current?.getClientRects().length) {
      if (chatsOpen) closeChats();
      else setChatsOpen(true);
      return;
    }
    const panel = chatsPanel.current;
    if (panel?.contains(document.activeElement)) questionBox.current?.focus();
    else
      (
        panel?.querySelector<HTMLElement>("li > a[aria-current]") ?? panel?.querySelector<HTMLElement>("li > a")
      )?.focus();
  }

  function openFind() {
    if (!id) return false;
    if (!findRequest)
      findReturn.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setFindRequest((request) => request + 1);
    return true;
  }

  function closeFind() {
    refocusAfterFind.current = true;
    setFindRequest(0);
  }

  // The toolbar's own controls show again only after the find bar closes, so focus returns after that render.
  useLayoutEffect(() => {
    if (findRequest || !refocusAfterFind.current) return;
    refocusAfterFind.current = false;
    (findReturn.current?.isConnected ? findReturn.current : questionBox.current)?.focus();
  }, [findRequest]);

  useDocPageKeys(!panel && ready && initialShare === null, {
    composer: () => questionBox.current,
    onFind: openFind,
    onNewChat() {
      forgetNewChatDraft();
      location.assign(chatHref(null));
    },
    onToggleChats: toggleChats,
    onPaste(text, files) {
      // A paste outside a field only stages files for the question; filing on a record stays on its own control.
      if (files.length && ready && !busy && !pendingAsk && !active.current) addQuestionFiles(files);
      if (text) {
        recall.current = null;
        writeQuestion(question + text);
      } else questionBox.current?.focus();
    },
  });

  useLayoutEffect(() => {
    const box = questionBox.current;
    if (!box) return;
    box.style.height = "auto";
    if (question) box.style.height = `${box.scrollHeight}px`;
    const caret = restoreCaret.current;
    if (caret === false) return;
    restoreCaret.current = false;
    if (launch && document.activeElement !== document.body && !box.closest("dialog")?.contains(document.activeElement))
      return;
    box.focus();
    const position = caret === true ? box.value.length : caret;
    box.setSelectionRange(position, position);
  }, [question, launch]);
  const linkedTurn =
    !initialJob && initialQuestion && turns.some((turn) => turn.id === initialQuestion && turn.state === "waiting")
      ? initialQuestion
      : initialTurn && turns.find((turn) => turn.id === initialTurn)?.id;
  useLayoutEffect(() => {
    if (!ready || !linkedTurn || openedLinkedTurn.current) return;
    const target = linkedTurnElement.current;
    if (!target) return;
    openedLinkedTurn.current = true;
    target.scrollIntoView({ block: "start" });
    if (!initialJob) target.focus({ preventScroll: true });
  }, [ready, linkedTurn, initialJob]);

  const today = new Date();
  const sharedBy = partner === "joe" ? "Dell" : partner === "dell" ? "Joe" : "your partner";
  const newChat = (placement: "topbar" | "list") => (
    <a
      className={
        placement === "topbar" ? "doc-chat__icon doc-chat__topbar-new" : "v2-btn v2-btn--secondary doc-chat__list-new"
      }
      href={chatHref(null)}
      aria-label={placement === "topbar" ? "New chat" : undefined}
      title={`New chat (${shortcutLabel("O", true)})`}
      aria-keyshortcuts={shortcutKeys("O", true)}
      onClick={forgetNewChatDraft}
    >
      <Icon path={icons.newChat} />
      {placement === "list" && <span>New chat</span>}
    </a>
  );

  const docReplyRequest = useCallback(async (path: string, init?: RequestInit) => {
    const { sessionFetch } = await sessionModule();
    return sessionFetch(path, init ?? {}, { recheckForbidden: true });
  }, []);

  function sendQuestion(focusComposer = false) {
    if (!canSend) return;
    recall.current = null;
    askToNotifyAnswers();
    const selected = latest?.playbook_choices?.find(
      ({ item_id, version }) => playbookPicker.current?.value === `${item_id}:${version}`,
    );
    const context: Ask["context"] =
      workflowContext ??
      emailRevision?.context ??
      (!id && emailQuote ? emailQuote.context : undefined) ??
      (filingRecord && documents.length
        ? { ...filingRecord, documents }
        : pickedRecords.length === 2
          ? { kind: "comparison", records: [pickedRecords[0].ref, pickedRecords[1].ref] }
          : (firstPick?.ref ?? playbookTask ?? (!id ? initialContext : undefined)));
    const askQuestion = question.trim().length > 0 ? question : "Review this quoted email.";
    send(
      {
        ask: {
          question: askQuestion,
          idempotency_key: crypto.randomUUID(),
          ...(id && !(workflowContext && "skill" in workflowContext) && { conversation_id: id }),
          ...(context && {
            context: selected
              ? { ...context, playbook_choice: { item_id: selected.item_id, version: selected.version } }
              : context,
          }),
        },
        files: questionFiles.map(({ file }) => file),
      },
      focusComposer,
    );
  }

  const submitted = useRef(false);
  // Only the deal form's explicit submit can carry send intent. A link, draft, or suggestion never does.
  const submitLaunch = useEffectEvent(() => {
    if (!launch?.send || submitted.current) return;
    submitted.current = true;
    if (
      canSend &&
      !id &&
      initialContext?.kind === "deal" &&
      question === launch.question &&
      !questionFiles.length &&
      !quickAction
    )
      sendQuestion(true);
  });
  useEffect(() => {
    if (ready && !busy && macStatus !== undefined) submitLaunch();
  }, [ready, busy, macStatus]);

  useLayoutEffect(() => {
    panel?.state({
      clean:
        newEmptyChat &&
        !question &&
        !quickAction &&
        !pickedRecords.length &&
        !questionFiles.length &&
        !pickerOpen &&
        !modelPickerOpen &&
        !chatsOpen,
      working: !!pendingTurnId || !!pendingAsk,
      answered: answeredId,
      files: !!questionFiles.length || uploading,
    });
  });

  useLayoutEffect(() => {
    if (!launch || !visible || !ready || linkedTurn) return;
    const box = questionBox.current;
    if (!box || (!box.closest("dialog")?.contains(document.activeElement) && document.activeElement !== document.body))
      return;
    box.focus({ preventScroll: true });
    box.setSelectionRange(box.value.length, box.value.length);
  }, [ready, visible, launch, linkedTurn]);

  const lastId =
    panel && newEmptyChat && recentRecord && partner
      ? deviceTextDraft(partner, "doc-recent", `${recentRecord.kind}:${recentRecord.id}`).read()
      : undefined;
  const lastChat = lastId && recent.find((row) => row.id === lastId && !row.archived_at);
  const needsAttention =
    panel?.launch.ambient && panel.launch.originKey.startsWith("page:") && allChats
      ? (recent.find((row) => !row.archived_at && row.state === "waiting_ok") ??
        recent.find((row) => !row.archived_at && row.unseen && row.state !== "working"))
      : undefined;
  function renderOwnedChat() {
    const latestWebsite = turns
      .filter(
        ({ state, answer }) =>
          state === "answered" && answer?.kind === "answer" && answer.proposal?.kind === "website_publish",
      )
      .at(-1);
    return (
      <>
        <section aria-label="Conversation">
          {/* The shell's toolbar slot holds the conversation tools while the chat loads. */}
          {(() => {
            const toolbar = (
              <>
                {!ready && <div className="doc-chat__actions doc-chat__toolbar" />}
                {ready && (
                  <div className="doc-chat__actions doc-chat__toolbar" data-finding={findRequest > 0 || undefined}>
                    {findRequest > 0 && (
                      <FindBar
                        pane={conversationPane}
                        revision={turns}
                        focusRequest={findRequest}
                        onClose={closeFind}
                      />
                    )}
                    {draftId && (
                      <a className="doc-chat__action" href={draftReviewHref(draftId)}>
                        {reviewReason ? "Open fresh review" : "Open reply review"}
                      </a>
                    )}
                    {initialInvoice && (
                      <a
                        className="doc-chat__action"
                        href={`/invoices?invoice=${encodeURIComponent(initialInvoice.key)}`}
                      >
                        Open invoice
                      </a>
                    )}
                    {forkedFrom && (
                      <a className="doc-chat__action doc-chat__previous" href={chatHref(forkedFrom.conversation_id)}>
                        Open previous version
                      </a>
                    )}
                    {outreachKind && outreachId && (
                      <span className="doc-chat__origin">
                        <a className="doc-chat__action" href={emailDestination[outreachKind] + outreachId}>
                          Started from {outreachOrigin?.record.label ?? `this ${outreachKind}`}
                        </a>
                        {origin && origin.kind === "deal" && ` · ${dealSkillNames[origin.skill]}`}
                      </span>
                    )}
                    {id && (
                      <button
                        className="v2-btn v2-btn--quiet doc-chat__band-action"
                        type="button"
                        aria-label="Find in chat"
                        title={`Find in chat (${shortcutLabel("F")})`}
                        aria-keyshortcuts={shortcutKeys("F")}
                        onClick={openFind}
                      >
                        <Icon path={icons.findInChat} />
                        <span className="doc-chat__tool-label">Find</span>
                      </button>
                    )}
                    {contextShown && (
                      <button
                        className="v2-btn v2-btn--quiet doc-chat__band-action doc-chat__context-toggle"
                        type="button"
                        aria-label="Context"
                        title="Context"
                        aria-controls="docContext"
                        aria-expanded={contextOpen}
                        onClick={() => setContextOpen(!contextOpen)}
                      >
                        <Icon path={icons.context} />
                        <span>Context</span>
                      </button>
                    )}
                    {id && (
                      <>
                        {childParent && (
                          <button
                            className="v2-btn v2-btn--quiet doc-chat__band-action"
                            type="button"
                            title={addingJobsFor ? "Close lead job form" : "Add lead jobs"}
                            aria-expanded={!!addingJobsFor}
                            onClick={() => setAddingJobsFor(addingJobsFor ? undefined : childParent)}
                          >
                            <Icon path={addingJobsFor ? icons.remove : icons.addJobs} />
                            <span>{addingJobsFor ? "Close lead job form" : "Add lead jobs"}</span>
                          </button>
                        )}
                        <button
                          className="v2-btn v2-btn--quiet doc-chat__band-action"
                          type="button"
                          title="Share read-only copy"
                          aria-label="Share read-only copy"
                          aria-haspopup="dialog"
                          onClick={() => setSharing(true)}
                        >
                          <Icon path={icons.share} />
                          <span>Share</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </>
            );
            return band ? createPortal(toolbar, band) : toolbar;
          })()}
          {windowNotice && <p role="status">{windowNotice}</p>}
          {ready && id && sharing && <ShareChatDialog key={id} chatId={id} onClose={() => setSharing(false)} />}
          {ready && draftId && (
            <DocReplySchedulePreview draftId={draftId} revisionKey={draftRevisionKey} request={docReplyRequest} />
          )}
          {panel && (
            <DocWatches
              request={docReplyRequest}
              visible={panel.visible}
              scope={
                ["deal", "client", "email"].map((k) => panel.launch.url.searchParams.get(k)).find(Boolean) ?? undefined
              }
            />
          )}
          <div className="doc-chat__scroll" ref={conversationPane} onScroll={follow.onScroll}>
            {follow.showJump && <JumpToLatest onJump={follow.jump} />}
            {panel &&
              newEmptyChat &&
              !question &&
              !quickAction &&
              !firstPick &&
              !questionFiles.length &&
              (panel.launch.suggestions.length > 0 || lastChat || needsAttention) && (
                <div className="doc-companion__suggestions">
                  {needsAttention && (
                    <a href={chatHref(needsAttention.id)}>
                      <Icon path={icons.chats} />
                      <span>
                        {needsAttention.state === "waiting_ok" ? "Needs review" : "Answer ready"} ·{" "}
                        {needsAttention.title}
                      </span>
                    </a>
                  )}
                  {lastChat && (
                    <a href={chatHref(lastChat.id)}>
                      <Icon path={icons.chats} />
                      <span>Continue {lastChat.title}</span>
                    </a>
                  )}
                  {panel.launch.suggestions.map(({ label, question }) => (
                    <button key={label} type="button" onClick={() => writeQuestion(question)}>
                      <span>{label}</span>
                      <Icon path="M5 19 19 5M6 5h13v13" />
                    </button>
                  ))}
                </div>
              )}
            <ol className="doc-chat__turns" aria-live="polite">
              {turns.map((turn) => {
                const linkTarget = turn.id === linkedTurn ? { ref: linkedTurnElement, tabIndex: -1 } : {};
                if (turn.state === "waiting") {
                  return (
                    <li key={turn.id} {...linkTarget}>
                      <WaitingQuestion
                        turn={turn}
                        editable={!hasQuestionFiles(turn)}
                        busy={busy}
                        onEdit={(question) => changeTurn(turn, { kind: "edit", question })}
                        onRemove={() => void changeTurn(turn, { kind: "remove" })}
                      />
                    </li>
                  );
                }
                const opinionOf = turn.second_opinion_of;
                const answer =
                  !opinionOf && turn.state === "answered" && turn.answer?.kind === "answer" ? turn.answer : null;
                const candidate = answer?.proposal;
                const skill =
                  candidate?.kind === "website_publish" ||
                  candidate?.kind === "loi_comparison" ||
                  candidate?.kind === "document_template";
                const artifact = answer?.artifact ?? (skill ? candidate : null);
                const shortlistReplaced =
                  artifact?.kind === "website_publish" &&
                  artifact.shortlist &&
                  !turn.confirmation &&
                  latestWebsite &&
                  latestWebsite.position > turn.position;
                const suggestion =
                  skill || candidate?.kind === "knowledge_draft" || candidate?.kind === "debrief" ? null : candidate;
                const storage = ready && privateDraft.current?.("doc-proposal", turn.id);
                function saveConfirmation(result: Confirmation) {
                  saveGeneration.current += 1;
                  if (result.kind === "reply_revision" || result.kind === "reply_draft")
                    setDraftSaveCount((count) => count + 1);
                  setTurns((rows) => rows.map((row) => (row.id === turn.id ? { ...row, confirmation: result } : row)));
                  if (result.kind === "reply_draft" && turn.why_doc_acted && id) void load(id);
                }
                async function refreshRefusedReply() {
                  saveGeneration.current += 1;
                  setTurns((rows) =>
                    rows.map((row) =>
                      row.id === turn.id
                        ? { ...row, answer: null, context: null, confirmation: null, why_doc_acted: undefined }
                        : row,
                    ),
                  );
                  await refreshTurn();
                }
                async function refreshTurn() {
                  if (!id) return;
                  const generation = saveGeneration.current;
                  try {
                    const { turns: saved } = await docFetch(conversationDetailPath(id), conversationDetail, {
                      boundRead: true,
                    });
                    if (retired.current || generation !== saveGeneration.current) return;
                    const projected = saved.find((row) => row.id === turn.id);
                    if (projected) setTurns((rows) => rows.map((row) => (row.id === turn.id ? projected : row)));
                  } catch (error) {
                    if (!retired.current) reportDocReadFailure("refresh turn", error);
                  }
                }
                const credited = creditedModel(turn, !!opinionOf || comparedTurns.has(turn.id));
                const offersOpinion =
                  !!id &&
                  firstOwnPosition !== undefined &&
                  turn.position >= firstOwnPosition &&
                  !opinionOf &&
                  turn.state === "answered" &&
                  (turn.answered_by === "backup" || docProvider.safeParse(turn.answered_by).success);
                const noAlternative = offersOpinion && !opinionModels(turn).providers.length;
                const opinionReason = macStatus !== undefined && noAlternative ? `doc-opinion-reason-${turn.id}` : null;
                const questionId = `doc-question-${turn.id}`;
                const emailDraft = turn.email_draft || planEmailLine(turn.confirmation);
                const draftStorage = privateDraft.current;
                const revisingDraft = emailRevision?.context.email_revision.draft_id;
                return (
                  <li key={turn.id} {...linkTarget}>
                    <DecisionLead.Provider value={turn.id === leadDecisionTurn}>
                      {opinionOf ? (
                        <div>
                          <a className="doc-chat__action" href={`#doc-question-${opinionOf}`}>
                            Second opinion
                          </a>
                        </div>
                      ) : (
                        <>
                          {turn.context && "unavailable" in turn.context && turn.context.unavailable && (
                            <p className="doc-chat__note">Quoted email unavailable.</p>
                          )}
                          {turn.context && "quote" in turn.context && (
                            <div className="doc-chat__quote">
                              {"source" in turn.context && (
                                <div className="doc-chat__record-chips">
                                  {recordHref(turn.context.source.href) ? (
                                    <a className="doc-chat__record-chip" href={recordHref(turn.context.source.href)}>
                                      <Icon path={icons.mail} />
                                      <span>
                                        {turn.context.source.label}
                                        {turn.context.source.sender ? ` · ${turn.context.source.sender}` : ""}
                                      </span>
                                    </a>
                                  ) : (
                                    <span className="doc-chat__record-chip">
                                      <Icon path={icons.mail} />
                                      <span>
                                        {turn.context.source.label}
                                        {turn.context.source.sender ? ` · ${turn.context.source.sender}` : ""}
                                      </span>
                                    </span>
                                  )}
                                </div>
                              )}
                              <blockquote>{sourceExcerptText(turn.context.quote)}</blockquote>
                            </div>
                          )}
                          <div className="doc-chat__speech">
                            <p className="doc-chat__speaker" data-speaker="partner">
                              You
                            </p>
                            <p className="doc-chat__question" id={questionId}>
                              {turn.question}
                            </p>
                          </div>
                        </>
                      )}
                      {id && !opinionOf && !isPendingTurn(turn) && (
                        <button
                          type="button"
                          className="v2-btn v2-btn--quiet doc-chat__edit-turn"
                          aria-haspopup="dialog"
                          aria-describedby={questionId}
                          disabled={!ready || busy || !!pendingAsk}
                          onClick={() => setEdit(turn)}
                        >
                          Edit from here
                        </button>
                      )}
                      {turn.answer ? (
                        <>
                          <DocReply text={turn.answer.text} sources={turn.answer.sources} turnId={turn.id} />
                          {ready && answer?.follow_ups?.length ? (
                            <fieldset className="doc-chat__follow-ups" aria-label="Suggested follow-ups">
                              {[...new Set(answer.follow_ups)].map((suggestion) => (
                                <button
                                  key={suggestion}
                                  className="doc-chat__record-chip"
                                  type="button"
                                  disabled={!!pendingAsk}
                                  onClick={() => {
                                    recall.current = null;
                                    writeQuestion(suggestion);
                                    questionBox.current?.focus();
                                  }}
                                >
                                  {suggestion}
                                </button>
                              ))}
                            </fieldset>
                          ) : null}
                          {turn.evidence_unavailable && (
                            <p role="status">
                              {turn.evidence_unavailable === "email_evidence"
                                ? "Email evidence unavailable"
                                : "Source unavailable"}
                            </p>
                          )}
                          {turn.evidence_unavailable === "email_evidence" && turn.why_doc_acted?.target && (
                            <a href={sourceHref(turn.why_doc_acted.target)}>Open the source for a fresh read</a>
                          )}
                          {turn.state === "answered" && turn.answer.kind === "answer" && (
                            <DocVisuals blocks={turn.answer.visuals} />
                          )}
                          <Sources
                            sources={turn.answer.sources}
                            matches={turn.answer.kind === "clarification"}
                            comparisonPicks={turn.context?.kind === "comparison" ? turn.context.records : undefined}
                          />
                          {turn.state === "answered" && credited && (
                            <small className="doc-chat__note">Answered by {credited}</small>
                          )}
                        </>
                      ) : (
                        turn.state !== "answered" && (
                          <TurnStatus
                            turn={turn}
                            now={now}
                            withQuestionFiles={hasQuestionFiles(turn)}
                            onResend={turn === latest ? inlineResend : undefined}
                            resendLabel={
                              noteResubmission?.turn === turn.id && noteResubmission.body ? "Check outcome" : "Retry"
                            }
                            busy={busy}
                          />
                        )
                      )}
                      {offersOpinion && (
                        <div>
                          <button
                            type="button"
                            className="v2-btn v2-btn--secondary"
                            aria-haspopup="dialog"
                            aria-describedby={opinionReason ? `${questionId} ${opinionReason}` : questionId}
                            disabled={!ready || busy || uploading || !!pendingAsk || !!pendingTurnId || noAlternative}
                            onClick={() => setOpinionSource(turn)}
                          >
                            Get a second opinion
                          </button>
                          {opinionReason && (
                            <p className="doc-chat__note" id={opinionReason}>
                              No other model is ready for a second opinion.
                            </p>
                          )}
                        </div>
                      )}
                      {!opinionOf && turn.state === "working" && turn.approval && (
                        <DocApprovalCard
                          key={turn.approval.id}
                          scope={turn.approval}
                          onDecided={() => {
                            saveGeneration.current += 1;
                            setTurns((rows) =>
                              rows.map((row) => (row.id === turn.id ? { ...row, approval: null } : row)),
                            );
                          }}
                        />
                      )}
                      {artifact &&
                        storage &&
                        (shortlistReplaced ? (
                          <p className="doc-chat__note">A newer website draft is ready to review.</p>
                        ) : (
                          <SkillResultCard
                            key={artifact.sha256}
                            turnId={turn.id}
                            artifact={artifact}
                            receipt={turn.confirmation}
                            dealLabel={
                              answer?.sources.find(({ ref }) => ref.kind === "deal" && ref.id === artifact.deal_id)
                                ?.label
                            }
                            storage={storage}
                            onSaved={saveConfirmation}
                            macFolder={
                              macStatus?.status === "mac_off" || macStatus?.status === "not_set_up"
                                ? undefined
                                : macStatus?.localFolder
                            }
                            localFilingId={turn.local_filing_id}
                          />
                        ))}
                      {!artifact && turn.local_filing_id && (
                        <LocalFilingCard
                          key={turn.local_filing_id}
                          id={turn.local_filing_id}
                          reviewed={false}
                          pendingApproval={turn.approval?.id}
                        />
                      )}
                      {turn.confirmation?.kind === "debrief" || candidate?.kind === "debrief" ? (
                        draftStorage && (
                          <DocDebrief
                            turnId={turn.id}
                            proposal={candidate?.kind === "debrief" ? candidate : undefined}
                            receipt={turn.confirmation?.kind === "debrief" ? turn.confirmation : undefined}
                            lines={turn.lines}
                            recipient={sharedBy}
                            primary={turn.id === leadDecisionTurn}
                            request={docFetch}
                            storage={(action) => draftStorage("doc-proposal", `${turn.id}:${action}`)}
                            onSaved={(result) => {
                              saveConfirmation(result);
                              if (!result.undone && result.draft_line_ids.length) void refreshTurn();
                            }}
                            onAddStop={(target, prompt) => {
                              setPickedRecords([{ ...target, city: null }]);
                              writeQuestion(question ? `${question}\n${prompt}` : prompt);
                            }}
                          />
                        )
                      ) : turn.confirmation?.kind === "knowledge_draft" ? (
                        <SavedKnowledgeDraft receipt={turn.confirmation} storage={storage} />
                      ) : candidate?.kind === "knowledge_draft" ? (
                        storage && (
                          <KnowledgeDraftCard
                            turnId={turn.id}
                            proposal={candidate}
                            storage={storage}
                            onSaved={saveConfirmation}
                          />
                        )
                      ) : suggestion && turn.confirmation ? (
                        <SavedProposal result={turn.confirmation} suggestion={suggestion} turnId={turn.id} />
                      ) : (
                        suggestion &&
                        storage && (
                          <ProposalEditor
                            turnId={turn.id}
                            suggestion={suggestion}
                            storage={storage}
                            onSaved={saveConfirmation}
                            onAccessRefused={() => void refreshRefusedReply()}
                          />
                        )
                      )}
                      {!opinionOf && turn.why_doc_acted && <ReplyExplanation explanation={turn.why_doc_acted} />}
                      {id && emailDraft && draftStorage && (
                        <TurnEmailCard
                          turn={turn}
                          conversationId={id}
                          storage={draftStorage}
                          vendorOutreach={currentVendorOutreach}
                          disabled={
                            busy || !!pendingAsk || !!pendingTurnId || (!!revisingDraft && !emailRevision?.stale)
                          }
                          onRevise={reviseEmail}
                          onOutreachRefused={() => setOutreachGeneration((generation) => generation + 1)}
                        />
                      )}
                    </DecisionLead.Provider>
                  </li>
                );
              })}
            </ol>
          </div>
          {ready && <SelectionQuote pane={conversationPane} onQuote={quoteSelection} />}
          <p role="status">
            {busy && pendingAsk
              ? "Sending question…"
              : busy && !ready
                ? "Loading chats…"
                : noteResubmitMessage || notice}
          </p>
          {noteResubmission?.body && id && failedNote?.id !== noteResubmission.turn && (
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              disabled={busy}
              onClick={() => resubmitHomeNote(id, noteResubmission.turn)}
            >
              Check outcome
            </button>
          )}
          <div className="doc-chat__actions">
            {!pendingAsk && status === "loadFailed" && (
              <button
                className="v2-btn v2-btn--secondary"
                type="button"
                disabled={busy}
                onClick={() => (olderFailed ? loadOlder() : void load(id))}
              >
                Retry loading
              </button>
            )}
            {canRetry && pendingAsk && (
              <button className="v2-btn v2-btn--secondary" type="button" disabled={busy} onClick={() => send(retry)}>
                Retry
              </button>
            )}
          </div>
        </section>
        {contextShown && (
          <aside id="docContext" className="v2-pane doc-chat__context" aria-label="Context" hidden={!contextOpen}>
            <header className="v2-pane-band">
              <h2 className="doc-chat__context-title">Context</h2>
              <button
                className="v2-btn v2-btn--quiet v2-btn--icon doc-chat__context-close"
                type="button"
                aria-label="Close context"
                onClick={() => setContextOpen(false)}
              >
                <Icon path={icons.remove} />
              </button>
            </header>
            <div className="v2-pane-body">
              {linked && (
                <section className="doc-chat__context-record" aria-label="Linked record">
                  <p className="v2-pane-title">{linkedLabel ?? linkedRecordName[linked.kind]}</p>
                  <a className="v2-btn v2-btn--secondary" href={emailDestination[linked.kind] + linked.id}>
                    Open {linkedRecordName[linked.kind].toLowerCase()}
                  </a>
                </section>
              )}
              {ready && id && (
                <LeadJobs
                  key={id}
                  chatId={id}
                  initialJob={initialJob}
                  initialQuestion={initialQuestion}
                  parent={addingJobsFor}
                  jobs={jobs}
                  onCloseAdd={() => setAddingJobsFor(undefined)}
                  childKeyStorage={(jobId) => privateDraft.current?.("doc-child-retry", jobId)}
                  onJobs={(updated) => {
                    if (retired.current) return;
                    childGeneration.current += 1;
                    setJobs((rows) =>
                      [...new Map([...rows, ...updated].map((job) => [job.id, job])).values()].sort(
                        (left, right) => left.queue_position - right.queue_position,
                      ),
                    );
                  }}
                />
              )}
            </div>
          </aside>
        )}
        <div className="doc-chat__dock">
          {newEmptyChat && !panel && <p className="doc-chat__empty">What do you need?</p>}
          {(newEmptyChat || launch?.send === false) && offeredQuestion && (
            <button
              type="button"
              className="v2-btn v2-btn--quiet"
              onClick={() => {
                writeQuestion(offeredQuestion.text);
                setOfferedQuestion(null);
              }}
            >
              {offeredQuestion.label}
            </button>
          )}
          <form
            className="v2-field doc-chat__composer"
            data-dragging-file={draggingFile || undefined}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return;
              event.preventDefault();
              if (canAttach) setDraggingFile(true);
            }}
            onDragLeave={(event) => {
              if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
                setDraggingFile(false);
            }}
            onDrop={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return;
              event.preventDefault();
              setDraggingFile(false);
              chooseAttachments(Array.from(event.dataTransfer.files));
            }}
            onSubmit={(event) => {
              event.preventDefault();
              sendQuestion(!!panel);
            }}
          >
            {ready &&
              !id &&
              emailQuote &&
              (() => {
                const emailQuoteHref = safeEmailQuoteHref(emailQuote.href);
                return (
                  <section className="doc-chat__quote" aria-label="Quoted email">
                    <div className="doc-chat__record-chips">
                      {emailQuoteHref ? (
                        <a className="doc-chat__record-chip" href={emailQuoteHref}>
                          <Icon path={icons.mail} />
                          <span>
                            {emailQuote.subject || (emailQuote.sender ? `From ${emailQuote.sender}` : "Quoted email")}
                          </span>
                        </a>
                      ) : (
                        <span className="doc-chat__record-chip">
                          <Icon path={icons.mail} />
                          <span>
                            {emailQuote.subject || (emailQuote.sender ? `From ${emailQuote.sender}` : "Quoted email")}
                          </span>
                        </span>
                      )}
                      <button
                        type="button"
                        className="doc-chat__icon"
                        aria-label="Remove quoted email"
                        disabled={busy || !!pendingAsk}
                        onClick={() => {
                          setEmailQuote(undefined);
                          setEmailQuoteMessage(undefined);
                          questionBox.current?.focus();
                        }}
                      >
                        <Icon path={icons.remove} />
                      </button>
                    </div>
                    <blockquote>{sourceExcerptText(emailQuote.context.quote)}</blockquote>
                  </section>
                );
              })()}
            {emailQuoteMessage && <p role="alert">{emailQuoteMessage}</p>}
            {ready && !id && initialTourAsk && (
              <div className="doc-chat__record-chips">
                <a
                  className="doc-chat__record-chip"
                  href={`/deals?deal=${initialTourAsk.id}${params.get("mode") === "live" ? "&mode=live" : ""}`}
                >
                  Open this deal
                </a>
              </div>
            )}
            {linked && <WorkflowRecordBadge record={linked} label={linkedLabel} />}
            {choice && "review" in choice && quickActions.selectionOffered && (
              <GuidanceReview choice={choice} onClose={() => setQuickAction(undefined)} />
            )}
            {templateDealId && (
              <TemplatePrerequisites key={templateDealId} dealId={templateDealId} load={loadTemplateReview} />
            )}
            {quickAction && (
              <div className="doc-chat__record-chips">
                <button
                  className="doc-chat__record-chip"
                  type="button"
                  aria-label={`Remove ${quickAction.label}`}
                  disabled={!!pendingAsk}
                  onClick={() => {
                    setQuickAction(undefined);
                    questionBox.current?.focus();
                  }}
                >
                  <span>{quickAction.label}</span>
                  <Icon path={icons.remove} />
                </button>
                {!workflowContext && <span className="doc-chat__note">Choose a {quickRecordKind} with @.</span>}
              </div>
            )}
            {firstPick && (
              <div className="doc-chat__record-chips">
                {pickedRecords.map((record) => {
                  const label = recordChoiceLabel(record, pickedRecords);
                  return (
                    <button
                      key={record.ref.id}
                      className="doc-chat__record-chip"
                      type="button"
                      aria-label={`Remove ${label}`}
                      disabled={!!pendingAsk}
                      onClick={() => {
                        const remaining = pickedRecords.find((pick) => pick !== record);
                        setPickedRecords(remaining ? [remaining] : []);
                        if (!remaining) setRejectedComparison(undefined);
                        questionBox.current?.focus();
                      }}
                    >
                      <Icon path={sourceIcon[record.ref.kind]} />
                      <span>{label}</span>
                      <Icon path={icons.remove} />
                    </button>
                  );
                })}
              </div>
            )}
            {questionFiles.length > 0 && (
              <div className="doc-chat__record-chips">
                {questionFiles.map(({ id, file }) => (
                  <div className="doc-chat__document-chip" key={id}>
                    {file.type.startsWith("image/") && <QuestionPicture file={file} />}
                    <span className="doc-chat__file-name" title={file.name}>
                      {file.name}
                    </span>
                    <button
                      className="doc-chat__icon"
                      type="button"
                      aria-label={`Remove ${file.name}`}
                      disabled={busy || !!pendingAsk}
                      onClick={() => {
                        setQuestionFiles((files) => files.filter((selected) => selected.id !== id));
                        setQuestionFileMessage(undefined);
                      }}
                    >
                      <Icon path={icons.remove} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {questionFileMessage && <p role="alert">{questionFileMessage}</p>}
            {documents.length > 0 && (
              <div className="doc-chat__record-chips">
                {documents.map((file) => (
                  <div className="doc-chat__document-chip" key={file.document_id}>
                    <button
                      className="doc-chat__record-chip"
                      type="button"
                      aria-label={`Open text for ${file.name}`}
                      onClick={() => setOpenDocument(file)}
                    >
                      <span>{file.name}</span>
                    </button>
                    <button
                      className="doc-chat__icon"
                      type="button"
                      aria-label={`Remove ${file.name}`}
                      disabled={busy || !!pendingAsk}
                      onClick={() => {
                        setDocuments((files) => files.filter((item) => item !== file));
                        if (filing.kind === "notice") setFiling({ kind: "idle" });
                        questionBox.current?.focus();
                      }}
                    >
                      <Icon path={icons.remove} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {emailRevision && (
              <fieldset className="doc-chat__email-revision" disabled={busy || !!pendingAsk}>
                <legend>Which parts should Doc revise?</legend>
                {emailRevision.stale ? (
                  <p role="alert">The email draft changed. Choose Ask Doc to revise on the latest card.</p>
                ) : (
                  emailField.options.map((field) => (
                    <label key={field}>
                      <input
                        type="checkbox"
                        checked={emailRevision.context.email_revision.fields.includes(field)}
                        onChange={(event) => {
                          const { context } = emailRevision;
                          const revision = context.email_revision;
                          const fields = event.currentTarget.checked
                            ? [...revision.fields, field]
                            : revision.fields.filter((item) => item !== field);
                          setEmailRevision({
                            context: { ...context, email_revision: { ...revision, fields } },
                            stale: false,
                          });
                        }}
                      />
                      {field === "recipients" ? "Recipients" : emailFieldLabels[field]}
                    </label>
                  ))
                )}
                <button type="button" className="v2-btn v2-btn--secondary" onClick={() => setEmailRevision(undefined)}>
                  Cancel revision
                </button>
              </fieldset>
            )}
            {playbookTask && latest && (
              <label className="doc-chat__record-chips">
                Playbook
                <select
                  key={latest.id}
                  ref={playbookPicker}
                  disabled={!!pendingAsk}
                  onChange={(event) => {
                    if (event.currentTarget.value && !question.trim()) writeQuestion("Use the selected playbook.");
                  }}
                >
                  <option value="">Choose a playbook</option>
                  {latest.playbook_choices?.map(({ item_id, version, title }) => (
                    <option key={item_id} value={`${item_id}:${version}`}>
                      {title} (v{version})
                    </option>
                  ))}
                </select>
              </label>
            )}
            {quickActions.menu}
            <label className="sr-only" htmlFor="docQuestion">
              Question for Doc
            </label>
            <textarea
              ref={questionBox}
              id="docQuestion"
              {...quickActions.input}
              aria-describedby={showCount ? "docQuestionLength" : undefined}
              rows={1}
              placeholder={
                filingRecord
                  ? documentPrompts[filingRecord.skill]
                  : newEmptyChat
                    ? panel
                      ? "Ask Doc a question"
                      : "Ask about a deal, a lead, a client or your mail"
                    : quickActionsReady
                      ? "Ask Doc · type / for quick actions"
                      : "Ask Doc"
              }
              data-slash-search
              aria-keyshortcuts="/"
              value={question}
              disabled={(!ready && status !== "unavailable" && status !== "older") || !!pendingAsk}
              readOnly={status === "unavailable" || status === "older"}
              onChange={(event) => {
                const value = event.currentTarget.value;
                recall.current = null;
                privateDraft.current?.("doc-question", id ?? composerId).write(value);
                setQuestion(value);
                quickActions.update(event.currentTarget);
              }}
              onKeyDown={(event) => {
                const plain =
                  !event.nativeEvent.isComposing &&
                  !event.altKey &&
                  !event.ctrlKey &&
                  !event.metaKey &&
                  !event.shiftKey;
                if (plain && quickActions.keyDown(event)) return;
                const step = plain && recallQuestion(event.key, event.currentTarget, questions, recall.current);
                if (step) {
                  event.preventDefault();
                  recall.current = step.recall;
                  // Stepping through past questions leaves the saved draft alone until the partner edits or sends.
                  showQuestion(step.text);
                  return;
                }
                if (
                  event.key === "Enter" &&
                  event.metaKey &&
                  !event.shiftKey &&
                  !event.altKey &&
                  !event.ctrlKey &&
                  !isTextEntry(event.nativeEvent)
                ) {
                  event.preventDefault();
                  if (!event.repeat) sendQuestion(true);
                  return;
                }
                submitOnEnter(event.nativeEvent, () => event.currentTarget.form?.requestSubmit());
              }}
            />
            <input
              ref={documentInput}
              type="file"
              hidden
              aria-label={filingRecord ? "Choose document" : "Choose question files"}
              accept={(filingRecord ? fileExtensions : questionFileTypes).join(",")}
              multiple={!filingRecord}
              disabled={!canAttach}
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                chooseAttachments(files);
              }}
            />
            {filingRecord && (
              <div className="doc-chat__upload">
                <p role="status">
                  {filing.kind === "filing" && "Filing document…"}
                  {filing.kind === "notice" && filing.message}
                  {filing.kind === "retry" && "Could not confirm the document. Try again."}
                </p>
                {filing.kind === "retry" && (
                  <button
                    type="button"
                    className="v2-btn v2-btn--secondary"
                    disabled={!canAttach}
                    onClick={() => void fileDocument(filing.attempt)}
                  >
                    Retry document upload
                  </button>
                )}
              </div>
            )}
            <div className="doc-chat__tools">
              <button
                className={canPick ? "doc-chat__icon" : "doc-chat__icon doc-chat__pick"}
                type="button"
                aria-label={attachLabel}
                title={attachLabel}
                disabled={!canAttach}
                onClick={() => documentInput.current?.click()}
              >
                <Icon path={icons.paperclip} />
              </button>
              {canPick && (
                <button
                  className="doc-chat__icon doc-chat__pick"
                  type="button"
                  aria-label={pickLabel}
                  title={pickLabel}
                  aria-haspopup="dialog"
                  onClick={() => setPickerOpen(true)}
                >
                  <Icon path={icons.at} />
                </button>
              )}
              {showCount && (
                <small id="docQuestionLength" data-over={questionLength > questionLimit || undefined}>
                  {questionLength.toLocaleString("en-US")} / {questionLimit.toLocaleString("en-US")}
                </small>
              )}
              {ready && modelPicker && (
                <button
                  className="v2-btn v2-btn--quiet doc-chat__model-trigger"
                  ref={modelPickerButton}
                  type="button"
                  aria-label={`Choose Doc model: ${modelLabel}`}
                  title="Choose Doc model"
                  aria-haspopup="dialog"
                  onClick={() => setModelPickerOpen(true)}
                >
                  <span>{modelLabel}</span>
                  <Icon path={icons.next} />
                </button>
              )}
              {stopTurn ? (
                <button
                  className="v2-btn v2-btn--secondary v2-btn--icon doc-chat__send"
                  type="button"
                  disabled={busy || !!pendingAsk}
                  aria-label="Stop"
                  title="Stop"
                  onClick={() => void changeTurn(stopTurn, { kind: "stop" })}
                >
                  <Icon path={icons.stop} />
                </button>
              ) : (
                <button
                  className={`v2-btn v2-btn--icon ${canSend && question.trim() ? "v2-btn--primary" : "v2-btn--secondary"} doc-chat__send`}
                  type="submit"
                  disabled={!canSend}
                  title="Send"
                >
                  <Icon path={icons.send} />
                  <span className="sr-only">Send</span>
                </button>
              )}
            </div>
          </form>
          {ready && filingRecord && openDocument && (
            <FiledDocumentText record={filingRecord} file={openDocument} onClose={() => setOpenDocument(undefined)} />
          )}
          {ready && id && edit && <EditQuestion chatId={id} turn={edit} onClose={() => setEdit(null)} />}
          {ready && opinionSource && (
            <SecondOpinionPicker
              {...opinionModels(opinionSource)}
              onClose={() => setOpinionSource(null)}
              onAsk={(choice) => requestOpinion(opinionSource.id, choice)}
            />
          )}
          {ready && needsModel && <p className="doc-chat__mac">Choose Codex before asking Doc.</p>}
          {ready && macStatus && !needsModel && <MacStatus status={macStatus} />}
          {ready && modelPickerOpen && modelPicker && (
            <DocModelPicker
              picker={modelPicker}
              onClose={() => {
                setModelPickerOpen(false);
                modelPickerButton.current?.focus();
              }}
              onSave={async (choices, key) => {
                const { choice } = await docFetch("/link/choice", savedModelChoice, {
                  body: { idempotency_key: key, ...choices },
                });
                setMacStatus((link) => (link?.picker ? { ...link, picker: { ...link.picker, choice } } : link));
              }}
            />
          )}
          {pickerOpen && (
            <DocRecordPicker
              firstPick={quickAction ? undefined : firstPick}
              recordKind={pickForAction}
              onClose={() => setPickerOpen(false)}
              onPick={(record) => {
                setPickedRecords(firstPick && !quickAction ? [firstPick, record] : [record]);
                questionBox.current?.focus();
              }}
            />
          )}
        </div>
      </>
    );
  }

  const removedQuote = Boolean(initialEmailQuote && !emailQuote && !id);
  const expandKey = removedQuote ? questionKey({ ...start, initialEmailQuote: undefined }, workspace) : composerId;
  const draftWorkspace =
    question && expandKey?.startsWith("workspace:") ? expandKey.slice("workspace:".length) : undefined;
  const expandHref = fullDocHref(url, id, {
    removedQuote,
    workspace: !panel && expandKey === null ? "" : draftWorkspace,
  });

  function prepareViewChange() {
    const transient =
      questionFiles.length || uploading || documents.length || pickedRecords.length || quickAction || emailRevision;
    if (
      pendingAsk ||
      (transient && !window.confirm("Switch views without your current files, selections or quick action?"))
    )
      return false;
    if (!question) return true;
    const draft = privateDraft.current?.("doc-question", id ?? expandKey);
    const previous = draft?.read();
    if (previous && previous !== question && !window.confirm("Replace your saved draft with this question?"))
      return false;
    draft?.write(question);
    return true;
  }

  const fullAppUrl = new URL(expandHref, url);
  if (params.has("return_to")) fullAppUrl.searchParams.set("return_to", docReturnDestination(url));
  function openPopout() {
    if (!prepareViewChange()) return;
    if (panel) rememberDocScreen();
    const destination = new URL(fullAppUrl);
    destination.searchParams.set("return_to", docReturnDestination(url));
    destination.searchParams.set("popout", "1");
    const opened = window.open(destination.href, "doctorcre-ask-doc", "popup=yes,width=560,height=820");
    if (!opened) {
      setWindowNotice("Allow pop-ups to open Ask Doc in a new window.");
      return;
    }
    // `noopener` also returns null on a successful open. Sever the opener once we have the same-origin window.
    opened.opener = null;
    setWindowNotice("");
    panel?.close();
  }

  const popoutButton = (
    <button
      className="doc-chat__icon"
      type="button"
      aria-label="Pop out"
      title="Pop out"
      disabled={!!pendingAsk}
      onClick={openPopout}
    >
      <Icon path="M13 4h7v7m0-7-9 9M9 5H4v15h15v-5" />
    </button>
  );
  return (
    <>
      {panel && (
        <header className="doc-companion__head">
          <button
            type="button"
            ref={chatsToggle}
            className="doc-chat__icon"
            title="Recent chats"
            aria-label="Recent chats"
            aria-expanded={chatsOpen}
            aria-controls="docChats"
            onClick={toggleChats}
          >
            <Icon path={icons.chats} />
          </button>
          <h2 aria-label="Ask Doc">
            Ask Doc
            <span>
              {chatTitle ||
                panel.launch.label ||
                (initialEmail || emailQuote ? "Email" : initialInvoice ? "Invoice" : "Private chat")}
            </span>
          </h2>
          <button type="button" className="doc-chat__icon" aria-label="New chat" title="New chat" onClick={panel.start}>
            <Icon path={icons.newChat} />
          </button>
          <a
            data-doc-full=""
            className="doc-chat__icon"
            href={pendingAsk ? undefined : expandHref}
            aria-disabled={!!pendingAsk}
            onClick={(event) => {
              if (prepareViewChange()) rememberDocScreen();
              else event.preventDefault();
            }}
            aria-label="Open full Ask Doc"
            title="Open full Ask Doc"
          >
            <Icon path="M14 4h6v6m0-6L13 11M10 20H4v-6m0 6 7-7" />
          </a>
          {popoutButton}
          <button className="doc-chat__icon" type="button" aria-label="Close" title="Close" onClick={panel.close}>
            <Icon path={icons.remove} />
          </button>
          {panel.current.key !== panel.launch.originKey && (
            <button type="button" className="doc-companion__switch v2-btn v2-btn--quiet" onClick={panel.start}>
              Ask about {panel.current.label}
            </button>
          )}
        </header>
      )}
      {!panel &&
        windowActions &&
        createPortal(
          popout ? (
            <a
              className="doc-chat__action"
              href={fullAppUrl.href}
              aria-disabled={!!pendingAsk}
              onClick={(event) => {
                if (!prepareViewChange()) event.preventDefault();
              }}
            >
              Open in full app
            </a>
          ) : (
            <>
              <button
                type="button"
                className="doc-chat__icon"
                aria-label="Collapse to side panel"
                title="Collapse to side panel"
                disabled={!!pendingAsk}
                onClick={() => {
                  if (prepareViewChange() && !collapseDoc(url, expandHref))
                    setWindowNotice("The side panel couldn’t open. Try again.");
                }}
              >
                <Icon path="M4 5h16v14H4zM15 5v14M7 12h5m-2-2 2 2-2 2" />
              </button>
              {popoutButton}
            </>
          ),
          windowActions,
        )}
      {topbarStart &&
        createPortal(
          <button
            ref={chatsToggle}
            className="doc-chat__icon doc-chat__chats-toggle"
            type="button"
            aria-label="Recent chats"
            title={`Recent chats (${shortcutLabel("S", true)})`}
            aria-keyshortcuts={shortcutKeys("S", true)}
            aria-controls="docChats"
            aria-expanded={chatsOpen}
            onClick={toggleChats}
          >
            <Icon path={icons.chats} />
          </button>,
          topbarStart,
        )}
      {topbar && createPortal(newChat("topbar"), topbar)}
      {topbarTitle &&
        chatTitle &&
        createPortal(
          <span className="doc-chat__title">
            <span className="doc-chat__separator" aria-hidden="true">
              {" / "}
            </span>
            {renamingTitle && id ? (
              <TitleEditor
                title={recent.find((chat) => chat.id === id)?.custom_title ?? chatTitle}
                onSave={(name) => changeChat(id, { kind: "title", title: name })}
                onClose={() => setRenamingTitle(false)}
              />
            ) : id && !outreachOrigin ? (
              <button
                className="doc-chat__title-edit"
                type="button"
                title="Rename chat"
                aria-label={chatTitle}
                onClick={() => setRenamingTitle(true)}
              >
                <TitleText title={chatTitle} record={linkedLabel} />
              </button>
            ) : (
              <TitleText title={chatTitle} record={linkedLabel} />
            )}
          </span>,
          topbarTitle,
        )}
      <div className="doc-chat__layout">
        <aside
          id="docChats"
          ref={chatsPanel}
          className="doc-chat__chats"
          data-open={chatsOpen || undefined}
          aria-label="Chats"
        >
          <div className="doc-chat__chats-head">
            <ChatSearch view={view} onView={setView} />
            <ArchivedToggle view={view} onView={setView} />
            {newChat("list")}
          </div>
          {archivedChat && (
            <ArchivedNotice onUndo={() => changeChat(archivedChat, { kind: "archive", archived: false })} />
          )}
          {viewFailed && <p role="status">Chats could not be loaded</p>}
          {changeFailed && <p role="status">Chat could not be changed</p>}
          <ul>
            {listedChats.map((chat) => {
              const current = chat.id === id && ready && latest;
              const timestamp = chat.last_message_at ?? chat.created_at;
              const time = chatTime(timestamp, today);
              const mark = current
                ? pendingTurnId
                  ? "working"
                  : latest.answer?.kind === "clarification" ||
                      turns.some((turn) => !turn.second_opinion_of && turn.answer?.proposal && !turn.confirmation)
                    ? "waiting_ok"
                    : null
                : chat.state;
              return (
                <ChatRow
                  key={chat.id}
                  chat={chat}
                  record={chat.id === id ? linkedLabel : undefined}
                  href={chatHref(chat.id)}
                  current={chat.id === id}
                  onChange={(change) => changeChat(chat.id, change)}
                >
                  <time dateTime={timestamp} title={time.full}>
                    {time.short === time.full ? (
                      time.full
                    ) : (
                      <>
                        <span className="doc-chat__time-full">{time.full}</span>
                        <span className="doc-chat__time-short">{time.short}</span>
                      </>
                    )}
                  </time>
                  <span className="doc-chat__chat-mark" data-mark={mark ?? undefined}>
                    {mark === "working" && <Icon path={icons.spinner} />}
                    {mark && (
                      <span className="sr-only">{mark === "working" ? "Doc is working" : "Needs your attention"}</span>
                    )}
                  </span>
                </ChatRow>
              );
            })}
          </ul>
          {allChats && sharedChats.length > 0 && (
            <>
              <p id="docSharedChats">Shared with me</p>
              <ul aria-labelledby="docSharedChats">
                {sharedChats.map(({ share_id, created_at }) => (
                  <li key={share_id}>
                    <a href={chatHref(null, share_id)} aria-current={share_id === initialShare ? "page" : undefined}>
                      <span>Read-only copy from {sharedBy}</span>
                      <time dateTime={created_at}>{shareTime.format(new Date(created_at))}</time>
                    </a>
                  </li>
                ))}
              </ul>
            </>
          )}
          {noChats && <p>{emptyText}</p>}
          {nextBefore && (
            <button className="doc-chat__older" type="button" aria-disabled={busy || undefined} onClick={loadOlder}>
              Older chats
            </button>
          )}
        </aside>
        {chatsOpen && (
          <button className="doc-chat__scrim" type="button" aria-label="Close chats" onClick={closeChats} />
        )}
        {initialShare === null ? (
          <EmbeddedChat.Provider value={panel ? fullDocHref(url, id) : null}>{renderOwnedChat()}</EmbeddedChat.Provider>
        ) : status === "signIn" ? (
          <section aria-label="Shared conversation">
            <p role="status">{statusText.signIn}</p>
          </section>
        ) : (
          <SharedChat id={initialShare} onUnavailable={() => setShareUnavailable(true)} windowNotice={windowNotice} />
        )}
      </div>
    </>
  );
}

export function mountDocChat(host: Element) {
  const root = createRoot(host);
  if (new URLSearchParams(location.search).get("popout") === "1") document.documentElement.dataset.docPopout = "true";
  root.render(<DocChat />);
  return () => root.unmount();
}

export function mountCompanionChat(host: HTMLDialogElement) {
  const root = createRoot(host);
  return {
    update(key: number, panel: DocPanel) {
      root.render(
        <div className="doc-companion__chat">
          <DocChat key={key} panel={panel} />
        </div>,
      );
    },
    dispose() {
      root.unmount();
    },
  };
}

const root = document.querySelector("#main.doc-chat-page");
if (root) mountDocChat(root);
