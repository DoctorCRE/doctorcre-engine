import { createContext, memo, type RefObject, useContext, useEffect, useRef, useState } from "react";
import type { z } from "zod";
import {
  creditedModel,
  DocReply,
  isPendingTurn,
  ReplyExplanation,
  Sources,
  sourceHref,
  TurnStatus,
  WaitingQuestion,
} from "./doc-chat-display.tsx";
import { Icon, icons } from "./doc-chat-icons";
import { KnowledgeDraftCard, SavedKnowledgeDraft } from "./doc-chat-knowledge.tsx";
import { chatHref, editPath, recordHref, type TextDraft, validQuestion } from "./doc-chat-launch.ts";
import { planEmailLine } from "./doc-chat-plan.tsx";
import { ProposalEditor, proposalRefusal, SavedProposal, saveUncertain, TurnEmailCard } from "./doc-chat-proposals.tsx";
import type { createDocChatRequests, DraftField } from "./doc-chat-requests.ts";
import {
  type Confirmation,
  editReview,
  type emailSkill,
  type Proposal,
  recordContext,
  type SkillArtifact,
  sendResponse,
  type Turn,
  type VendorOutreachSession,
} from "./doc-chat-schemas.ts";
import { DocApprovalCard } from "./doc-chat-share.tsx";
import { LocalFilingCard, SkillResultCard } from "./doc-chat-skill-results.tsx";
import { openDoc } from "./doc-companion";
import { DocDebrief, type debriefProposal } from "./doc-debrief";
import { DocRequestFailed, type EmailDraft } from "./doc-email-card.tsx";
import type { DocLink } from "./doc-link";
import { DocVisuals } from "./doc-visuals";
import { sourceExcerptText } from "./home/source-excerpt.ts";

type TurnRequests = Pick<ReturnType<typeof createDocChatRequests>, "docFetch" | "documentRequest">;

export const EmbeddedChat = createContext<string | null>(null);

// Only the latest open decision in a thread is orange; older ones keep a neutral button.
function decisionPrimaryClass(lead: boolean) {
  return lead ? "v2-btn v2-btn--primary" : "v2-btn v2-btn--secondary";
}

export function EditQuestion({
  chatId,
  turn,
  docFetch,
  onClose,
}: {
  chatId: string;
  turn: Turn;
  docFetch: TurnRequests["docFetch"];
  onClose: () => void;
}) {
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

type ConversationTurnProps = TurnRequests & {
  turn: Turn;
  conversationId: string | null;
  ready: boolean;
  busy: boolean;
  uploading: boolean;
  hasPendingAsk: boolean;
  hasPendingTurn: boolean;
  isLinkedTurn: boolean;
  linkedTurnRef: RefObject<HTMLLIElement | null>;
  isLeadDecision: boolean;
  hasQuestionFiles: boolean;
  isCompared: boolean;
  shortlistReplaced: boolean;
  offersOpinion: boolean;
  noAlternative: boolean;
  macStatusLoaded: boolean;
  macFolder: DocLink["localFolder"];
  sharedBy: string;
  draftStorage: ((field: DraftField, id: string | null) => TextDraft) | null;
  vendorOutreach: VendorOutreachSession | undefined;
  revisingActiveDraft: boolean;
  canResend: boolean;
  resendLabel: string;
  onEditWaiting: (turn: Turn, question: string) => Promise<boolean | undefined>;
  onRemoveWaiting: (turn: Turn) => void;
  onEditFromHere: (turn: Turn) => void;
  onFollowUp: (suggestion: string) => void;
  onOpinion: (turn: Turn) => void;
  onResend: () => void;
  onApprovalDecided: (turnId: string) => void;
  onSaveConfirmation: (turn: Turn, result: Confirmation) => void;
  onRefreshTurn: (turnId: string) => Promise<void>;
  onRefreshRefusedReply: (turnId: string) => Promise<void>;
  onAddStop: (target: z.infer<typeof debriefProposal>["target"], prompt: string) => void;
  onReviseEmail: (card: EmailDraft, skill: z.infer<typeof emailSkill>) => void;
  onOutreachRefused: () => void;
};

function TurnPrompt({ turn, questionId }: { turn: Turn; questionId: string }) {
  if (turn.second_opinion_of) {
    return (
      <div>
        <a className="doc-chat__action" href={`#doc-question-${turn.second_opinion_of}`}>
          Second opinion
        </a>
      </div>
    );
  }
  return (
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
  );
}

type AnsweredTurnAnswer = NonNullable<Turn["answer"]>;

function TurnAnswerBody({
  turn,
  answer,
  ready,
  hasPendingAsk,
  isCompared,
  onFollowUp,
  docFetch,
}: {
  turn: Turn;
  answer: AnsweredTurnAnswer | null;
  ready: boolean;
  hasPendingAsk: boolean;
  isCompared: boolean;
  onFollowUp: (suggestion: string) => void;
  docFetch: TurnRequests["docFetch"];
}) {
  if (!turn.answer) return null;
  const credited = turn.second_opinion_of || isCompared ? creditedModel(turn) : null;
  return (
    <>
      <DocReply text={turn.answer.text} sources={turn.answer.sources} turnId={turn.id} />
      {ready && answer?.follow_ups?.length ? (
        <fieldset className="doc-chat__follow-ups" aria-label="Suggested follow-ups">
          {[...new Set(answer.follow_ups)].map((followUp) => (
            <button
              key={followUp}
              className="doc-chat__record-chip"
              type="button"
              disabled={hasPendingAsk}
              onClick={() => onFollowUp(followUp)}
            >
              {followUp}
            </button>
          ))}
        </fieldset>
      ) : null}
      {turn.evidence_unavailable && (
        <p role="status">
          {turn.evidence_unavailable === "email_evidence" ? "Email evidence unavailable" : "Source unavailable"}
        </p>
      )}
      {turn.evidence_unavailable === "email_evidence" && turn.why_doc_acted?.target && (
        <a href={sourceHref(turn.why_doc_acted.target)}>Open the source for a fresh read</a>
      )}
      {turn.state === "answered" && turn.answer.kind === "answer" && <DocVisuals blocks={turn.answer.visuals} />}
      <Sources
        sources={turn.answer.sources}
        matches={turn.answer.kind === "clarification"}
        comparisonPicks={turn.context?.kind === "comparison" ? turn.context.records : undefined}
        docFetch={docFetch}
      />
      {turn.state === "answered" && credited && <small className="doc-chat__note">Answered by {credited}</small>}
    </>
  );
}

function TurnArtifactSection({
  turn,
  answer,
  artifact,
  storage,
  isLeadDecision,
  shortlistReplaced,
  macFolder,
  onSaveConfirmation,
  docFetch,
  documentRequest,
}: TurnRequests & {
  turn: Turn;
  answer: AnsweredTurnAnswer | null;
  artifact: SkillArtifact | null;
  storage: TextDraft | false | undefined;
  isLeadDecision: boolean;
  shortlistReplaced: boolean;
  macFolder: DocLink["localFolder"];
  onSaveConfirmation: (result: Confirmation) => void;
}) {
  const dealLabel = artifact
    ? answer?.sources.find(({ ref }) => ref.kind === "deal" && ref.id === artifact.deal_id)?.label
    : undefined;
  const primaryClass = decisionPrimaryClass(isLeadDecision);
  if (artifact && storage) {
    if (shortlistReplaced) return <p className="doc-chat__note">A newer website draft is ready to review.</p>;
    return (
      <SkillResultCard
        key={artifact.sha256}
        turnId={turn.id}
        artifact={artifact}
        receipt={turn.confirmation}
        dealLabel={dealLabel}
        storage={storage}
        onSaved={onSaveConfirmation}
        macFolder={macFolder}
        localFilingId={turn.local_filing_id}
        docFetch={docFetch}
        documentRequest={documentRequest}
        primaryClass={primaryClass}
        saveUncertain={saveUncertain}
        formatRefusal={(error) => proposalRefusal(error).text}
      />
    );
  }
  if (!artifact && turn.local_filing_id) {
    return (
      <LocalFilingCard
        key={turn.local_filing_id}
        id={turn.local_filing_id}
        reviewed={false}
        docFetch={docFetch}
        primaryClass={primaryClass}
        pendingApproval={turn.approval?.id}
      />
    );
  }
  return null;
}

function TurnProposalCard({
  turn,
  candidate,
  suggestion,
  storage,
  isLeadDecision,
  sharedBy,
  draftStorage,
  onSaveConfirmation,
  onRefreshTurn,
  onRefreshRefusedReply,
  onAddStop,
  docFetch,
}: {
  turn: Turn;
  candidate: AnsweredTurnAnswer["proposal"] | undefined;
  suggestion: Proposal | null | undefined;
  storage: TextDraft | false | undefined;
  isLeadDecision: boolean;
  sharedBy: string;
  draftStorage: ((field: DraftField, id: string | null) => TextDraft) | null;
  onSaveConfirmation: (result: Confirmation) => void;
  onRefreshTurn: (turnId: string) => Promise<void>;
  onRefreshRefusedReply: (turnId: string) => Promise<void>;
  onAddStop: (target: z.infer<typeof debriefProposal>["target"], prompt: string) => void;
  docFetch: TurnRequests["docFetch"];
}) {
  const embedded = useContext(EmbeddedChat);
  if (turn.confirmation?.kind === "debrief" || candidate?.kind === "debrief") {
    if (!draftStorage) return null;
    return (
      <DocDebrief
        turnId={turn.id}
        proposal={candidate?.kind === "debrief" ? candidate : undefined}
        receipt={turn.confirmation?.kind === "debrief" ? turn.confirmation : undefined}
        lines={turn.lines}
        recipient={sharedBy}
        primary={isLeadDecision}
        request={docFetch}
        storage={(action) => draftStorage("doc-proposal", `${turn.id}:${action}`)}
        onSaved={(result) => {
          onSaveConfirmation(result);
          if (!result.undone && result.draft_line_ids.length) void onRefreshTurn(turn.id);
        }}
        onAddStop={onAddStop}
      />
    );
  }
  if (turn.confirmation?.kind === "knowledge_draft") {
    return <SavedKnowledgeDraft receipt={turn.confirmation} storage={storage} />;
  }
  if (candidate?.kind === "knowledge_draft") {
    return storage ? (
      <KnowledgeDraftCard
        turnId={turn.id}
        proposal={candidate}
        storage={storage}
        docFetch={docFetch}
        primaryClass={decisionPrimaryClass(isLeadDecision)}
        onSaved={onSaveConfirmation}
        onReload={() => {
          if (embedded) openDoc(embedded);
          else location.reload();
        }}
      />
    ) : null;
  }
  if (suggestion && turn.confirmation) {
    return <SavedProposal result={turn.confirmation} suggestion={suggestion} turnId={turn.id} docFetch={docFetch} />;
  }
  if (suggestion && storage) {
    return (
      <ProposalEditor
        turnId={turn.id}
        suggestion={suggestion}
        storage={storage}
        docFetch={docFetch}
        primaryClass={decisionPrimaryClass(isLeadDecision)}
        embedded={Boolean(embedded)}
        onSaved={onSaveConfirmation}
        onAccessRefused={() => void onRefreshRefusedReply(turn.id)}
      />
    );
  }
  return null;
}

function TurnProposalSection({
  turn,
  answer,
  ready,
  isLeadDecision,
  shortlistReplaced,
  macFolder,
  sharedBy,
  draftStorage,
  onSaveConfirmation,
  onRefreshTurn,
  onRefreshRefusedReply,
  onAddStop,
  docFetch,
  documentRequest,
}: TurnRequests & {
  turn: Turn;
  answer: AnsweredTurnAnswer | null;
  ready: boolean;
  isLeadDecision: boolean;
  shortlistReplaced: boolean;
  macFolder: DocLink["localFolder"];
  sharedBy: string;
  draftStorage: ((field: DraftField, id: string | null) => TextDraft) | null;
  onSaveConfirmation: (result: Confirmation) => void;
  onRefreshTurn: (turnId: string) => Promise<void>;
  onRefreshRefusedReply: (turnId: string) => Promise<void>;
  onAddStop: (target: z.infer<typeof debriefProposal>["target"], prompt: string) => void;
}) {
  const candidate = answer?.proposal;
  const skill =
    candidate?.kind === "website_publish" ||
    candidate?.kind === "presentation_edit" ||
    candidate?.kind === "loi_comparison" ||
    candidate?.kind === "document_template";
  const artifact = answer?.artifact ?? (skill ? candidate : null);
  const suggestion = skill || candidate?.kind === "knowledge_draft" || candidate?.kind === "debrief" ? null : candidate;
  const storage = ready && draftStorage?.("doc-proposal", turn.id);
  return (
    <>
      <TurnArtifactSection
        docFetch={docFetch}
        documentRequest={documentRequest}
        turn={turn}
        answer={answer}
        artifact={artifact}
        storage={storage}
        isLeadDecision={isLeadDecision}
        shortlistReplaced={shortlistReplaced}
        macFolder={macFolder}
        onSaveConfirmation={onSaveConfirmation}
      />
      <TurnProposalCard
        docFetch={docFetch}
        turn={turn}
        candidate={candidate}
        suggestion={suggestion}
        storage={storage}
        isLeadDecision={isLeadDecision}
        sharedBy={sharedBy}
        draftStorage={draftStorage}
        onSaveConfirmation={onSaveConfirmation}
        onRefreshTurn={onRefreshTurn}
        onRefreshRefusedReply={onRefreshRefusedReply}
        onAddStop={onAddStop}
      />
    </>
  );
}

function TurnOpinionAction({
  turn,
  questionId,
  disabled,
  opinionReason,
  onOpinion,
}: {
  turn: Turn;
  questionId: string;
  disabled: boolean;
  opinionReason: string | null;
  onOpinion: (turn: Turn) => void;
}) {
  return (
    <div>
      <button
        type="button"
        className="v2-btn v2-btn--secondary"
        aria-haspopup="dialog"
        aria-describedby={opinionReason ? `${questionId} ${opinionReason}` : questionId}
        disabled={disabled}
        onClick={() => onOpinion(turn)}
      >
        Get a second opinion
      </button>
      {opinionReason && (
        <p className="doc-chat__note" id={opinionReason}>
          No other model is ready for a second opinion.
        </p>
      )}
    </div>
  );
}

export const ConversationTurn = memo(function ConversationTurn({
  docFetch,
  documentRequest,
  turn,
  conversationId: id,
  ready,
  busy,
  uploading,
  hasPendingAsk,
  hasPendingTurn,
  isLinkedTurn,
  linkedTurnRef,
  isLeadDecision,
  hasQuestionFiles,
  isCompared,
  shortlistReplaced,
  offersOpinion,
  noAlternative,
  macStatusLoaded,
  macFolder,
  sharedBy,
  draftStorage,
  vendorOutreach,
  revisingActiveDraft,
  canResend,
  resendLabel,
  onEditWaiting,
  onRemoveWaiting,
  onEditFromHere,
  onFollowUp,
  onOpinion,
  onResend,
  onApprovalDecided,
  onSaveConfirmation,
  onRefreshTurn,
  onRefreshRefusedReply,
  onAddStop,
  onReviseEmail,
  onOutreachRefused,
}: ConversationTurnProps) {
  const linkTarget = isLinkedTurn ? { ref: linkedTurnRef, tabIndex: -1 } : {};
  if (turn.state === "waiting") {
    return (
      <li {...linkTarget}>
        <WaitingQuestion
          turn={turn}
          editable={!hasQuestionFiles}
          busy={busy}
          onEdit={(nextQuestion) => onEditWaiting(turn, nextQuestion)}
          onRemove={() => onRemoveWaiting(turn)}
        />
      </li>
    );
  }
  const opinionOf = turn.second_opinion_of;
  const answer = !opinionOf && turn.state === "answered" && turn.answer?.kind === "answer" ? turn.answer : null;
  const opinionReason = macStatusLoaded && noAlternative ? `doc-opinion-reason-${turn.id}` : null;
  const questionId = `doc-question-${turn.id}`;
  const emailDraft = turn.email_draft || planEmailLine(turn.confirmation);
  const blocked = busy || hasPendingAsk || hasPendingTurn;
  return (
    <li {...linkTarget}>
      <TurnPrompt turn={turn} questionId={questionId} />
      {id && !opinionOf && !isPendingTurn(turn) && (
        <button
          type="button"
          className="v2-btn v2-btn--quiet doc-chat__edit-turn"
          aria-haspopup="dialog"
          aria-describedby={questionId}
          disabled={!ready || busy || hasPendingAsk}
          onClick={() => onEditFromHere(turn)}
        >
          Edit from here
        </button>
      )}
      {turn.answer ? (
        <TurnAnswerBody
          docFetch={docFetch}
          turn={turn}
          answer={answer}
          ready={ready}
          hasPendingAsk={hasPendingAsk}
          isCompared={isCompared}
          onFollowUp={onFollowUp}
        />
      ) : (
        turn.state !== "answered" && (
          <TurnStatus
            turn={turn}
            withQuestionFiles={hasQuestionFiles}
            onResend={canResend ? onResend : undefined}
            resendLabel={resendLabel}
            busy={busy}
          />
        )
      )}
      {offersOpinion && (
        <TurnOpinionAction
          turn={turn}
          questionId={questionId}
          disabled={!ready || blocked || uploading || noAlternative}
          opinionReason={opinionReason}
          onOpinion={onOpinion}
        />
      )}
      {!opinionOf && turn.state === "working" && turn.approval && (
        <DocApprovalCard
          key={turn.approval.id}
          scope={turn.approval}
          docFetch={docFetch}
          primaryClass={decisionPrimaryClass(isLeadDecision)}
          onDecided={() => onApprovalDecided(turn.id)}
        />
      )}
      <TurnProposalSection
        docFetch={docFetch}
        documentRequest={documentRequest}
        turn={turn}
        answer={answer}
        ready={ready}
        isLeadDecision={isLeadDecision}
        shortlistReplaced={shortlistReplaced}
        macFolder={macFolder}
        sharedBy={sharedBy}
        draftStorage={draftStorage}
        onSaveConfirmation={(result) => onSaveConfirmation(turn, result)}
        onRefreshTurn={onRefreshTurn}
        onRefreshRefusedReply={onRefreshRefusedReply}
        onAddStop={onAddStop}
      />
      {!opinionOf && turn.why_doc_acted && <ReplyExplanation explanation={turn.why_doc_acted} docFetch={docFetch} />}
      {id && emailDraft && draftStorage && (
        <TurnEmailCard
          turn={turn}
          conversationId={id}
          storage={draftStorage}
          vendorOutreach={vendorOutreach}
          disabled={blocked || revisingActiveDraft}
          docFetch={docFetch}
          primaryClass={decisionPrimaryClass(isLeadDecision)}
          onRevise={onReviseEmail}
          onOutreachRefused={onOutreachRefused}
        />
      )}
    </li>
  );
});
