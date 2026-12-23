import type { DocQuestionScope } from "../doc-link.ts";
import { type CardObjective, filingMembers } from "./card-triage.ts";
import type { HomeMove } from "./move-queue.ts";
import { isRecord } from "./record.ts";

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

const contextLine = (line: unknown): line is string => typeof line === "string" && !!line.trim();

export function docSourceContext(...lines: unknown[]): string {
  return [...new Set(lines.filter(contextLine))].join("\n");
}

function itemDocContext({ item }: Extract<HomeMove, { kind: "item" }>, objective: CardObjective | undefined) {
  const source = "source_activity" in item && isRecord(item.source_activity) ? item.source_activity : null;
  const emailId = objective && "emailId" in objective ? objective.emailId : null;
  const exact = !emailId || emailId === source?.id ? source : null;
  const member = objective?.kind === "filing" ? filingMembers(item)?.get(objective.id) : undefined;
  const title = [member?.raw.subject, exact?.subject, objective?.label, item.title].find(contextLine);
  return docSourceContext(
    title,
    exact?.summary,
    exact?.excerpt ?? exact?.quote ?? (exact?.summary ? null : exact?.body),
    !emailId || exact ? (item.presentation?.why ?? item.taskWhy) : null,
    `Home item: ${item.item_id}`,
    typeof exact?.id === "string" && `Source activity: ${exact.id}`,
    emailId && `Email: ${emailId}`,
    item.action_id && `Next step: ${item.action_id}`,
    item.deal_id && `Deal: ${item.deal_id}`,
    item.vendor_party_id && `Vendor: ${item.vendor_party_id}`,
    objective?.kind === "draft" && `Reply draft: ${objective.id}`,
  );
}

export function moveDocContext(move: HomeMove, objective: CardObjective | undefined): string {
  switch (move.kind) {
    case "item":
      return itemDocContext(move, objective);
    case "prep":
      return docSourceContext(
        move.prep.subject,
        move.prep.summary,
        `Meeting: ${move.prep.meeting_id}`,
        `Deal: ${move.prep.deal_id}`,
      );
    case "quiet":
      return docSourceContext(
        move.title,
        move.quiet.last_contact_summary,
        `Record: ${move.quiet.subject_id}`,
        `Party: ${move.quiet.party_id}`,
      );
    case "ranked":
      return docSourceContext(move.rank.record.label, move.rank.rank_reason, `Record: ${move.rank.record.ref.id}`);
    default:
      return docSourceContext(move.title, `Home move: ${move.id}`);
  }
}

export function askDocQuestion(title: string, question: string, scope: DocQuestionScope | undefined, context?: string) {
  const source = context ?? (scope ? "" : title);
  return source ? `${source}\n\n${question}` : question;
}
