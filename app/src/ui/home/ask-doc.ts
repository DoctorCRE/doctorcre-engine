import type { DocQuestionScope } from "../doc-link.ts";
import type { CardObjective } from "./card-triage.ts";
import type { HomeMove } from "./move-queue.ts";

type SuggestionMove = {
  kind: HomeMove["kind"];
  status?: string | undefined;
  filter: "email" | "tasks";
  item?: { research_only?: true };
};

/** What a partner most often asks Doc next about a move, offered as a one-tap start. */
export function askDocSuggestion(move: SuggestionMove): string {
  if (move.kind === "item" && move.item?.research_only) return "Research this practice from permitted sources.";
  if (move.kind === "prep") return "Help me prepare for this meeting and list key questions.";
  if (move.kind === "meeting") return "Summarize this meeting and draft the follow-up.";
  if (move.kind === "date") return "What needs to happen before this date?";
  if (move.kind === "quiet") return "Want me to check in with an email?";
  if (move.status === "hold") return "Draft a short nudge to follow up.";
  if (move.filter === "email") return "Draft a reply to this email.";
  return "Gather the details and draft the follow-up.";
}

/** Short label for the prefill shortcut so it reads as a specific question insert, not a competing action. */
export function askDocSuggestionLabel(move: SuggestionMove): string {
  if (move.kind === "item" && move.item?.research_only) return "Insert research question";
  if (move.kind === "prep") return "Insert meeting prep question";
  if (move.kind === "meeting") return "Insert meeting summary question";
  if (move.kind === "date") return "Insert checklist question";
  if (move.kind === "quiet") return "Insert check-in question";
  if (move.status === "hold") return "Insert nudge question";
  if (move.filter === "email") return "Insert reply question";
  return "Insert follow-up question";
}

export function objectiveDocScope(objective: CardObjective | undefined): DocQuestionScope | undefined {
  if (objective?.kind === "draft") return { kind: "reply_draft", id: objective.id, version: objective.version };
  if (!objective?.emailId) return undefined;
  return objective.kind === "filing"
    ? { kind: "email", id: objective.emailId, workflow: "email_filing", proposal_id: objective.id }
    : { kind: "email", id: objective.emailId };
}

export function askDocQuestion(title: string, question: string, scope: DocQuestionScope | undefined) {
  return scope ? question : `${title}\n\n${question}`;
}
