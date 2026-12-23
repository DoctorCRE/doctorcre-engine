import { CurrentCallStep, callStepConflict, seenCallStep } from "../call-suggestion-step.tsx";
import type { DocLinkRequest } from "../doc-link.ts";
import { submitOnEnter } from "../keyboard-input.ts";
import type { CardObjective } from "./card-triage.ts";
import type { TextDraft } from "./draft-edits.ts";
import { type DropCategory, dropCategoryForKey } from "./drop-reasons.ts";
import type { FilingReasonRefusal, Suggestion } from "./engine-review.ts";
import { FilingControls, type FilingDestination, filingDeclineReason, renderFilingGroups } from "./filing-controls.tsx";
import type { ReviewItem, ReviewRequest } from "./inbox.tsx";
import {
  ActiveProposalSource,
  DraftReplyWithDoc,
  DueDate,
  type Review,
  SuggestionDates,
  type SuggestionEdit,
  SuggestionHeading,
  suggestionActionLabel,
} from "./review-card-source.tsx";

type SuggestionProblem =
  | { phase: "step-conflict"; id: string }
  | { phase: "proposal-refused"; id: string; filing: FilingReasonRefusal | null }
  | null;

type SuggestionTriage = {
  objectives: readonly CardObjective[];
  today: string;
  direction?(objective: CardObjective): string | undefined;
  refresh(): void;
};

export type SuggestionDropRequest = {
  id: string;
  title: string;
  category: DropCategory | null;
  opener: HTMLButtonElement;
  confirm(reason: string): void;
};

type SuggestionDecisionInput = {
  proposal: Suggestion;
  decision: "accept" | "dismiss";
  fields: Pick<FormData, "get">;
  saved?: SuggestionEdit | undefined;
  filing: boolean;
  reason?: string | undefined;
  destination?: FilingDestination | undefined;
  dueToday?: string | undefined;
  idempotencyKey?: string | undefined;
};

type SuggestionDecisionResult = { ok: true; request: ReviewRequest } | { ok: false; message: string };

type SuggestionDecisionContext = {
  readOnly: boolean;
  engineMarks: boolean;
  homeProposalDrop: boolean;
  triageObjectiveCount: number | undefined;
};

export type ReviewCardSuggestionsProps = {
  item: ReviewItem;
  reviewKind: Review["kind"] | undefined;
  shownProposals: Suggestion[];
  relatedStepCount: number;
  showMore: boolean;
  showReply: boolean;
  hasSavedDraft: boolean;
  hasEditingProposal: boolean;
  filing: boolean;
  embedded: boolean;
  readOnly: boolean;
  editable: boolean;
  waiting: boolean;
  hasClient: boolean;
  docLinkRequest: DocLinkRequest | undefined;
  problem: SuggestionProblem;
  suggestionEdit: string | null;
  suggestionEdits: ReadonlyMap<string, SuggestionEdit>;
  triage: SuggestionTriage | undefined;
  filingReasonDraft(proposalId: string, dealId: string): TextDraft | undefined;
  onDecide(
    proposal: Suggestion,
    decision: "accept" | "dismiss",
    reason?: string,
    destination?: FilingDestination,
    dueToday?: string,
    filingLabel?: string,
  ): void;
  onOpenDrop(drop: SuggestionDropRequest): void;
  onRefreshStep(): void;
  onToggleEdit(proposalId: string, startEditing: boolean): void;
  onToggleShowMore(): void;
};

function stepConflictMessage(proposal: Suggestion) {
  return proposal.leadStep
    ? "The lead’s next step changed before you saved. Review the current next step before accepting again."
    : callStepConflict;
}

export function buildSuggestionDecisionRequest({
  proposal,
  decision,
  fields,
  saved,
  filing,
  reason,
  destination,
  dueToday,
  idempotencyKey = crypto.randomUUID(),
}: SuggestionDecisionInput): SuggestionDecisionResult {
  const what = fields.get(`${proposal.id}-what`) ?? saved?.what ?? proposal.what;
  const dueOn = dueToday ?? fields.get(`${proposal.id}-date`) ?? saved?.dueOn ?? proposal.dueOn;
  const owner = fields.get(`${proposal.id}-owner`) ?? saved?.owner ?? proposal.owner?.defaultId;
  const ownerEdit = proposal.owner?.options.find(({ id }) => id === owner && id !== proposal.owner?.defaultId);
  const activityId = proposal.filingEmailId ?? (filing && decision === "dismiss" ? proposal.emailId : null);
  const edits = decision === "accept" && proposal.editable;
  if (edits && (typeof what !== "string" || !what.trim())) {
    return { ok: false, message: "Enter a next step before accepting." };
  }
  return {
    ok: true,
    request: {
      verb: "decide-engine-home-proposal",
      args: {
        id: proposal.id,
        decision,
        ...(activityId && { activity_id: activityId }),
        ...(reason && { reason }),
        ...destination,
        idempotency_key: idempotencyKey,
        ...(edits && {
          edits: {
            what,
            due_on: dueOn || null,
            ...(ownerEdit && { owner_party_id: ownerEdit.id }),
          },
        }),
        ...(decision === "accept" &&
          !ownerEdit &&
          typeof what === "string" &&
          proposal.currentStep !== undefined && {
            seen_current_step: proposal.leadStep
              ? proposal.currentStep && {
                  next_step_id: proposal.currentStep.next_step_id,
                  change_id: proposal.currentStep.change_id,
                }
              : seenCallStep(proposal.currentStep, what),
          }),
      },
    },
  };
}

export function canAcceptSuggestion(proposal: Suggestion, problem: SuggestionProblem): boolean {
  return proposal.canAccept && !(problem !== null && problem.id === proposal.id);
}

export function suggestionDecisions(
  proposal: Suggestion,
  { readOnly, engineMarks, homeProposalDrop, triageObjectiveCount }: SuggestionDecisionContext,
): readonly ("accept" | "dismiss")[] {
  if (readOnly || proposal.filingChoices) return [];
  return !engineMarks ||
    proposal.completion ||
    (homeProposalDrop && (triageObjectiveCount === undefined || triageObjectiveCount > 1))
    ? ["accept", "dismiss"]
    : ["accept"];
}

export function ReviewCardSuggestions({
  item,
  reviewKind,
  shownProposals,
  relatedStepCount,
  showMore,
  showReply,
  hasSavedDraft,
  hasEditingProposal,
  filing,
  embedded,
  readOnly,
  editable,
  waiting,
  hasClient,
  docLinkRequest,
  problem,
  suggestionEdit,
  suggestionEdits,
  triage,
  filingReasonDraft,
  onDecide,
  onOpenDrop,
  onRefreshStep,
  onToggleEdit,
  onToggleShowMore,
}: ReviewCardSuggestionsProps) {
  const decisionContext: SuggestionDecisionContext = {
    readOnly,
    engineMarks: Boolean(item.engine_marks),
    homeProposalDrop: Boolean(item.home_proposal_drop),
    triageObjectiveCount: triage?.objectives.length,
  };

  function submitSuggestion(
    proposal: Suggestion,
    decision: "accept" | "dismiss",
    opener: HTMLButtonElement,
    dueToday?: string,
  ) {
    if (embedded || !item.engine_marks || decision === "accept" || proposal.completion) {
      onDecide(proposal, decision, undefined, undefined, decision === "accept" ? dueToday : undefined);
      return;
    }
    onOpenDrop({
      id: proposal.id,
      title: proposal.label.toLowerCase(),
      category: dropCategoryForKey(proposal.kind),
      opener,
      confirm: (reason) => onDecide(proposal, decision, reason),
    });
  }

  function renderSuggestionActions(
    proposal: Suggestion,
    collapsed: boolean,
    compact: boolean,
    dueToday: string | undefined,
  ) {
    return (
      <div className="inbox-actions">
        {!embedded && editable && docLinkRequest && reviewKind === "suggestions" && (
          <DraftReplyWithDoc item={item} proposal={proposal.id} />
        )}
        {suggestionDecisions(proposal, decisionContext).map((decision) => (
          <button
            key={decision}
            type="button"
            className={
              embedded
                ? decision === "dismiss"
                  ? "v2-btn v2-btn--quiet"
                  : compact
                    ? "v2-btn v2-btn--secondary"
                    : "v2-btn v2-btn--primary"
                : undefined
            }
            disabled={decision === "accept" && !canAcceptSuggestion(proposal, problem)}
            onClick={(event) => submitSuggestion(proposal, decision, event.currentTarget, dueToday)}
          >
            {decision === "dismiss" && !item.engine_marks
              ? "Dismiss"
              : suggestionActionLabel(decision, proposal, embedded, Boolean(dueToday))}
          </button>
        ))}
        {triage && !readOnly && proposal.editable && (
          <button
            type="button"
            className="v2-btn v2-btn--quiet"
            aria-label={collapsed ? "Edit suggestion" : "Cancel suggestion edit"}
            onClick={() => onToggleEdit(proposal.id, collapsed)}
          >
            {collapsed ? "Edit" : "Cancel"}
          </button>
        )}
      </div>
    );
  }

  function renderSuggestionEditor(proposal: Suggestion, saved: SuggestionEdit | undefined, direction?: string) {
    return (
      <>
        <label>
          Next step
          <textarea
            className="home-suggestion-instruction"
            name={`${proposal.id}-what`}
            defaultValue={saved?.what ?? direction ?? proposal.what ?? ""}
            onKeyDown={(event) => {
              if (editable && !proposal.filingChoices && canAcceptSuggestion(proposal, problem))
                submitOnEnter(event.nativeEvent, () => onDecide(proposal, "accept"));
            }}
          />
        </label>
        <DueDate name={`${proposal.id}-date`} suggested={saved?.dueOn ?? proposal.dueOn ?? ""} />
        {proposal.owner && (
          <label>
            Owner
            <select name={`${proposal.id}-owner`} defaultValue={saved?.owner ?? proposal.owner.defaultId}>
              {!proposal.owner.defaultId && <option value="">Suggested owner</option>}
              {proposal.owner.options.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
      </>
    );
  }

  function renderFilingControls(proposal: Suggestion) {
    if (!proposal.filingChoices?.length || !hasClient) return null;
    if (!proposal.filingEmailId) return <p role="status">Filing directory unavailable for this email.</p>;
    const pair = { proposal_id: proposal.id, activity_id: proposal.filingEmailId };
    return (
      <>
        <FilingControls
          key={`${proposal.id}:${proposal.filingEmailId}:${proposal.routingRevision ?? ""}`}
          pair={pair}
          revision={proposal.routingRevision}
          reasonDraft={(dealId) => filingReasonDraft(proposal.id, dealId)}
          refusal={problem?.phase === "proposal-refused" && problem.id === proposal.id ? problem : null}
          disabled={!editable}
          file={(destination, label, reason) => onDecide(proposal, "accept", reason, destination, undefined, label)}
          dismiss={!embedded && !readOnly ? () => onDecide(proposal, "dismiss", filingDeclineReason) : undefined}
          refresh={triage?.refresh}
        />
        {!embedded && editable && docLinkRequest && (
          <a
            className="btn"
            href={`/doc-chats?${new URLSearchParams({
              email: pair.activity_id,
              proposal: pair.proposal_id,
              workflow: "email_filing",
            })}#${new URLSearchParams({ question: "Where should I file this email?" })}`}
          >
            Ask Doc
          </a>
        )}
      </>
    );
  }

  function renderStepComparison(proposal: Suggestion) {
    const stepConflict = problem?.phase === "step-conflict" && problem.id === proposal.id;
    return (
      <>
        {proposal.currentStep !== undefined && <CurrentCallStep step={proposal.currentStep} stale={stepConflict} />}
        {stepConflict && (
          <>
            <p role="alert">{stepConflictMessage(proposal)}</p>
            <button type="button" disabled={waiting} onClick={onRefreshStep}>
              Refresh current next step
            </button>
          </>
        )}
      </>
    );
  }

  return (
    <>
      {!triage && reviewKind === "reply_draft" && shownProposals.length > 0 && <h4>Suggestions</h4>}
      {renderFilingGroups(shownProposals, (proposal) => {
        const collapsed = Boolean(triage && proposal.editable && suggestionEdit !== proposal.id);
        const compact = collapsed && showReply && hasSavedDraft;
        const savedEdit = suggestionEdits.get(proposal.id);
        const objective = triage?.objectives.find(({ id }) => id === proposal.id);
        const direction = objective && triage?.direction?.(objective);
        const due = savedEdit?.dueOn ?? proposal.dueOn;
        const overdue = Boolean(triage && due && due < triage.today);
        return (
          <section
            key={proposal.id}
            className={compact ? "home-compact-suggestion" : undefined}
            aria-label={proposal.member?.subject ?? proposal.label}
          >
            {!filing && (
              <SuggestionHeading
                proposal={proposal}
                compact={compact}
                collapsed={collapsed}
                edited={savedEdit}
                overdue={overdue}
              />
            )}
            <ActiveProposalSource compact={compact} filing={filing} proposal={proposal} />
            {overdue && due && triage && (
              <SuggestionDates instant={proposal.sourceDate} due={proposal.dueOn ?? due} today={triage.today} />
            )}
            {renderStepComparison(proposal)}
            {direction && (
              <p>
                <strong>Your direction</strong> · {direction}
              </p>
            )}
            {proposal.editable && !collapsed
              ? renderSuggestionEditor(proposal, savedEdit, direction)
              : !compact && (savedEdit?.what ?? proposal.what) && <p>{savedEdit?.what ?? proposal.what}</p>}
            {!readOnly && !proposal.canAccept && (
              <p>
                This step changed after the suggestion. Mark it done from the step, or choose{" "}
                {embedded ? "Keep open" : "Not yet"}.
              </p>
            )}
            {renderFilingControls(proposal)}
            {renderSuggestionActions(proposal, collapsed, compact, collapsed && overdue ? triage?.today : undefined)}
          </section>
        );
      })}
      {triage && showReply && hasSavedDraft && !hasEditingProposal && relatedStepCount > 2 && (
        <button type="button" className="v2-btn v2-btn--quiet" onClick={onToggleShowMore}>
          {showMore ? "Show fewer" : `Show ${relatedStepCount - 2} more`}
        </button>
      )}
    </>
  );
}
