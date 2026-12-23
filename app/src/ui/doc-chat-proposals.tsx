import { useEffect, useRef, useState } from "react";
import type { z } from "zod";
import { Icon, icons } from "./doc-chat-icons.tsx";
import { confirmationPath, draftReviewHref, recordHref, type TextDraft } from "./doc-chat-launch.ts";
import {
  draftConflict,
  PlanEditor,
  planEmailLine,
  planSelection,
  SavedPlan,
  savedPlanTarget,
} from "./doc-chat-plan.tsx";
import {
  attribution,
  type Confirmation,
  type EmailRevision,
  emailSkill,
  type KnowledgeReceipt,
  noteFields,
  type Proposal,
  type ProposalDraft,
  planDraft,
  preferenceDraftEdits,
  type preferenceProposal,
  proposalDraft,
  readProposalReply,
  replyFields,
  saveRefusal,
  saveResponse,
  stepFields,
  storedReplyRevision,
  type Turn,
  type VendorOutreachSession,
} from "./doc-chat-schemas.ts";
import {
  DocRequestFailed,
  type DraftTextWithProvenance,
  docEmailDraft,
  type EmailDraft,
  EmailDraftCard,
} from "./doc-email-card.tsx";
import { DraftSteering } from "./draft-steering.tsx";
import { editDraftBody, readDraftProvenance, serializeDraftProvenance } from "./home/draft-edits.ts";

type DocFetch = <T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
) => Promise<T>;

export const draftChangeText = {
  changed: "This draft has a newer revision.",
  gone: "This draft is no longer pending.",
};

const proposalCopy = {
  preference: { saved: "Saved preference" },
  note: { what: "Note on", saved: "Saved note on" },
  next_step: { what: "Next step on", saved: "Saved next step on" },
  reply_draft: { what: "Reply to", saved: "Saved reply to" },
  reply_revision: { what: "Revision of", saved: "Saved revision of" },
};

export function keptSavedDraft(result: Confirmation) {
  return result.kind === "reply_draft" && result.existing;
}

export function preferenceSummary(suggestion: z.infer<typeof preferenceProposal>) {
  return `${suggestion.label} · ${suggestion.value_label} · ${suggestion.scope === "team" ? "Team" : "Personal"}`;
}

export function SavedProposal({
  result,
  suggestion,
  turnId,
  docFetch,
}: {
  result: Exclude<Confirmation, KnowledgeReceipt | { kind: "debrief" }>;
  suggestion: Proposal;
  turnId: string;
  docFetch: DocFetch;
}) {
  if (suggestion.kind === "save_plan")
    return result.kind === suggestion.kind ? (
      <SavedPlan turnId={turnId} plan={suggestion} receipt={result} docFetch={docFetch} />
    ) : null;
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

export function readProposalDraft(storage: TextDraft, suggestion: Proposal): ProposalDraft {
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

export const saveUncertain = "Doc couldn’t tell if this saved. Try again.";

export type EmailRevisionSelection = { context: EmailRevision; stale: boolean };

export function proposalRefusal(error: DocRequestFailed, draftId?: string) {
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

export function turnEmailTarget(turn: Turn, draft: EmailDraft) {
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

function isValidSavedEmailDraft(
  card: EmailDraft,
  conversationId: string,
  saved: { id: string; deal_id: string },
): boolean {
  return (
    card.id === saved.id &&
    card.conversation_id === conversationId &&
    card.target_kind === "deal" &&
    card.target_id === saved.deal_id
  );
}

export function TurnEmailCard({
  turn,
  conversationId,
  vendorOutreach,
  storage,
  disabled,
  docFetch,
  primaryClass,
  onRevise,
  onOutreachRefused,
}: {
  turn: Turn;
  conversationId: string;
  vendorOutreach: VendorOutreachSession | undefined;
  storage: (field: "doc-email-action", id: string) => TextDraft;
  disabled: boolean;
  docFetch: DocFetch;
  primaryClass: string;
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
        if (!isValidSavedEmailDraft(card, conversationId, saved)) throw Error("Invalid saved email draft");
        setReadback(card);
      })
      .catch(() => {
        if (!signal.aborted) setReadback("failed");
      });
    return () => controller.abort();
  }, [conversationId, docFetch, draft, readback, saved, turnId]);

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
      docFetch={docFetch}
      primary={primaryClass}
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

type ProposalNotice = ReturnType<typeof proposalRefusal>;

function serializeProposalDraft(next: ProposalDraft) {
  const { edits, ...command } = next;
  let wireEdits: z.input<typeof proposalDraft>["edits"] = {};
  if ("provenance" in edits) {
    const { provenance, ...wording } = edits;
    wireEdits = { ...wording, ...serializeDraftProvenance(provenance) };
  } else if (!("kind" in edits)) {
    wireEdits = edits;
  }
  return { ...command, edits: wireEdits };
}

function matchesProposalConfirmation(result: Confirmation, suggestion: Proposal): boolean {
  if (result.kind !== suggestion.kind) return false;
  if (result.kind === "reply_revision" && suggestion.kind === "reply_revision") {
    return result.id === suggestion.target.ref.id;
  }
  return true;
}

function savedReplyRedirectHref(result: Confirmation, embedded: boolean): string | null {
  if (result.kind !== "reply_draft" && result.kind !== "reply_revision") return null;
  // A kept saved draft stays on the chat so the partner reads that Doc's wording was not used.
  if (keptSavedDraft(result)) return null;
  const href = recordHref(result.href);
  if (!href) return null;
  // Beside other work the panel stays put unless the saved draft is the page behind it, which reloads.
  if (embedded && new URL(href, location.href).pathname !== location.pathname) return null;
  return href;
}

function isClientRefusal(error: unknown): error is DocRequestFailed {
  return error instanceof DocRequestFailed && error.status >= 400 && error.status < 500 && error.status !== 429;
}

type SaveErrorOutcome =
  | { kind: "access_refused" }
  | { kind: "refusal"; notice: ProposalNotice }
  | { kind: "uncertain"; notice: ProposalNotice };

function classifyProposalSaveError(error: unknown, suggestion: Proposal): SaveErrorOutcome {
  if (suggestion.kind === "reply_draft" && error instanceof DocRequestFailed && error.status === 404) {
    return { kind: "access_refused" };
  }
  if (isClientRefusal(error)) {
    const draftId = suggestion.kind === "reply_revision" ? suggestion.target.ref.id : undefined;
    return { kind: "refusal", notice: proposalRefusal(error, draftId) };
  }
  return { kind: "uncertain", notice: { text: saveUncertain } };
}

function hasBlankReplyBody(edits: ProposalDraft["edits"]): boolean {
  return "body" in edits && edits.body !== undefined && !edits.body.trim();
}

function DeferredProposal({ suggestion, onReview }: { suggestion: Proposal; onReview: () => void }) {
  const summary =
    suggestion.kind === "save_plan"
      ? "Proposed changes"
      : suggestion.kind === "preference"
        ? preferenceSummary(suggestion)
        : `${proposalCopy[suggestion.kind].what} ${suggestion.target.label}`;
  return (
    <p className="doc-chat__saved">
      <span>Not now · {summary}</span>
      <button className="v2-btn v2-btn--quiet" type="button" onClick={onReview}>
        Review
      </button>
    </p>
  );
}

function ProposalHeader({ turnId, suggestion }: { turnId: string; suggestion: Proposal }) {
  if (suggestion.kind === "save_plan") {
    return <h3 id={`plan-${turnId}`}>Proposed changes</h3>;
  }
  if (suggestion.kind === "preference") {
    return (
      <p className="doc-chat__proposal-for">
        {suggestion.value === null && "Reset to default · "}
        {preferenceSummary(suggestion)}
      </p>
    );
  }
  const targetHref = recordHref(suggestion.target.href);
  return (
    <p className="doc-chat__proposal-for">
      {proposalCopy[suggestion.kind].what}{" "}
      {targetHref ? <a href={targetHref}>{suggestion.target.label}</a> : suggestion.target.label}
    </p>
  );
}

function ProposalFieldNotice({ notice, field }: { notice: ProposalNotice | null; field: string }) {
  return notice?.fields?.includes(field) ? <p role="alert">{notice.text}</p> : null;
}

function ProposalFields({
  suggestion,
  edits,
  disabled,
  notice,
  onEdit,
}: {
  suggestion: Proposal;
  edits: ProposalDraft["edits"];
  disabled: boolean;
  notice: ProposalNotice | null;
  onEdit: (next: ProposalDraft["edits"]) => void;
}) {
  if (suggestion.kind === "save_plan") {
    if (!("lines" in edits)) return null;
    return (
      <fieldset disabled={disabled}>
        <PlanEditor plan={suggestion} draft={edits} onEdit={onEdit} />
      </fieldset>
    );
  }
  if (suggestion.kind === "preference" || "lines" in edits || "kind" in edits) return null;
  if ("text" in edits) {
    return (
      <fieldset disabled={disabled}>
        <textarea
          aria-label="Note"
          required
          maxLength={4000}
          value={edits.text}
          onChange={(event) => onEdit({ text: event.currentTarget.value })}
        />
        <ProposalFieldNotice notice={notice} field="text" />
      </fieldset>
    );
  }
  if ("what" in edits) {
    return (
      <fieldset disabled={disabled}>
        <textarea
          aria-label="Next step"
          required
          maxLength={4000}
          value={edits.what}
          onChange={(event) => onEdit({ ...edits, what: event.currentTarget.value })}
        />
        <ProposalFieldNotice notice={notice} field="what" />
        <ProposalFieldNotice notice={notice} field="due_on" />
      </fieldset>
    );
  }
  return (
    <fieldset disabled={disabled}>
      {edits.subject !== undefined && (
        <>
          <input
            aria-label="Subject"
            placeholder="Subject"
            required
            type="text"
            maxLength={998}
            value={edits.subject}
            onChange={(event) => onEdit({ ...edits, subject: event.currentTarget.value })}
          />
          <ProposalFieldNotice notice={notice} field="subject" />
        </>
      )}
      {edits.body !== undefined && (
        <>
          <textarea
            aria-label="Reply"
            required
            value={edits.body}
            onChange={(event) => onEdit({ ...edits, body: event.currentTarget.value })}
          />
          <ProposalFieldNotice notice={notice} field="body" />
        </>
      )}
    </fieldset>
  );
}

function ProposalFooter({
  kind,
  edits,
  idempotencyKey,
  saving,
  primaryClass,
  submitDisabled,
  onEdit,
  onDefer,
}: {
  kind: Proposal["kind"];
  edits: ProposalDraft["edits"];
  idempotencyKey: string | undefined;
  saving: boolean;
  primaryClass: string;
  submitDisabled: boolean;
  onEdit: (next: ProposalDraft["edits"]) => void;
  onDefer: () => void;
}) {
  const submitLabel = saving ? "Saving…" : idempotencyKey ? (kind === "save_plan" ? "Retry" : "Retry save") : "Confirm";
  return (
    <div className="doc-chat__proposal-foot">
      {"what" in edits && (
        <>
          <input
            aria-label="Due date"
            type="date"
            disabled={Boolean(idempotencyKey)}
            value={edits.due_on ?? ""}
            onChange={(event) => onEdit({ ...edits, due_on: event.currentTarget.value || null })}
          />
          <span>Yours</span>
        </>
      )}
      <button className={primaryClass} type="submit" disabled={submitDisabled}>
        {submitLabel}
      </button>
      {!idempotencyKey && !saving && (
        <button className="v2-btn v2-btn--quiet" type="button" onClick={onDefer}>
          Not now
        </button>
      )}
    </div>
  );
}

export function ProposalEditor({
  turnId,
  suggestion,
  storage,
  docFetch,
  primaryClass,
  embedded,
  onSaved,
  onAccessRefused,
  onNavigate = (href) => location.assign(href),
}: {
  turnId: string;
  suggestion: Proposal;
  storage: TextDraft;
  docFetch: DocFetch;
  primaryClass: string;
  embedded: boolean;
  onSaved: (result: Confirmation) => void;
  onAccessRefused: () => void;
  onNavigate?: (href: string) => void;
}) {
  const [draft, setDraft] = useState(() => readProposalDraft(storage, suggestion));
  const [notice, setNotice] = useState<ProposalNotice | null>(() =>
    draft.idempotency_key ? { text: saveUncertain } : null,
  );
  const [saving, setSaving] = useState(false);
  const [previous, setPrevious] = useState<DraftTextWithProvenance>();
  const [deferred, setDeferred] = useState(false);
  const request = useRef<AbortController | null>(null);
  const { edits, idempotency_key } = draft;
  const { kind } = suggestion;
  const selected = kind === "save_plan" && "lines" in edits ? planSelection(suggestion, edits) : null;

  useEffect(() => () => request.current?.abort(), []);

  function writeDraft(next: ProposalDraft, undo?: DraftTextWithProvenance) {
    setPrevious(undo);
    setDraft(next);
    const body = serializeProposalDraft(next);
    storage.write(JSON.stringify(body));
    return body;
  }

  async function save() {
    if (request.current || selected?.length === 0) return;
    if (hasBlankReplyBody(edits)) {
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
      if (!matchesProposalConfirmation(result, suggestion)) throw Error("Invalid Doc confirmation");
      storage.write("");
      onSaved(result);
      const href = savedReplyRedirectHref(result, embedded);
      if (href) onNavigate(href);
    } catch (error) {
      if (controller.signal.aborted) return;
      const outcome = classifyProposalSaveError(error, suggestion);
      if (outcome.kind === "access_refused") {
        storage.write("");
        onAccessRefused();
      } else {
        if (outcome.kind === "refusal") writeDraft({ edits });
        setNotice(outcome.notice);
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  if (deferred) return <DeferredProposal suggestion={suggestion} onReview={() => setDeferred(false)} />;

  const steeringDraft =
    kind === "reply_draft" && "provenance" in edits && edits.subject !== undefined && edits.body !== undefined
      ? { subject: edits.subject, body: edits.body, provenance: edits.provenance }
      : null;

  return (
    <form
      className="v2-decision-card doc-chat__proposal"
      aria-labelledby={kind === "save_plan" ? `plan-${turnId}` : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <ProposalHeader turnId={turnId} suggestion={suggestion} />
      <ProposalFields
        suggestion={suggestion}
        edits={edits}
        disabled={Boolean(idempotency_key)}
        notice={notice}
        onEdit={(next) => writeDraft({ edits: next })}
      />
      {steeringDraft && (
        <DraftSteering
          target={{ kind: "local", editor_id: turnId }}
          liveVersion={undefined}
          owner={draft}
          text={{ subject: steeringDraft.subject, body: steeringDraft.body }}
          disabled={saving || Boolean(idempotency_key)}
          apply={({ subject, body, rewrite_id }) => {
            writeDraft(
              { edits: { subject, body, provenance: readDraftProvenance(rewrite_id) } },
              {
                subject: steeringDraft.subject,
                body: steeringDraft.body,
                provenance: editDraftBody(steeringDraft.provenance),
              },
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
      <ProposalFooter
        kind={kind}
        edits={edits}
        idempotencyKey={idempotency_key}
        saving={saving}
        primaryClass={primaryClass}
        submitDisabled={saving || Boolean(notice?.requiresReview) || selected?.length === 0}
        onEdit={(next) => writeDraft({ edits: next })}
        onDefer={() => setDeferred(true)}
      />
    </form>
  );
}
