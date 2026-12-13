/** The parts of a Home move that choose its suggestion; a HomeMove fits this shape. */
type SuggestionMove = {
  kind: "item" | "date" | "meeting" | "prep" | "quiet";
  group: "Overdue" | "Today" | "This week" | "Waiting" | "Nudges";
  filter: "email" | "tasks";
};

/** What a partner most often asks Doc next about a move, offered as a one-tap start. */
export function askDocSuggestion(move: SuggestionMove): string {
  if (move.kind === "prep") return "Help me prepare for this meeting and list key questions.";
  if (move.kind === "meeting") return "Summarize this meeting and draft the follow-up.";
  if (move.kind === "date") return "What needs to happen before this date?";
  if (move.kind === "quiet") return "Want me to check in with an email?";
  if (move.group === "Waiting") return "Draft a short nudge to follow up.";
  if (move.filter === "email") return "Draft a reply to this email.";
  return "Gather the details and draft the follow-up.";
}

/** Short label for the prefill shortcut so it reads as a question insert, not a competing action. */
export function askDocSuggestionLabel(move: SuggestionMove): string {
  if (move.kind === "prep") return "Insert suggested prep question";
  if (move.kind === "meeting") return "Insert suggested summary question";
  if (move.kind === "date") return "Insert suggested checklist question";
  if (move.kind === "quiet") return "Insert suggested check-in question";
  if (move.group === "Waiting") return "Insert suggested nudge question";
  if (move.filter === "email") return "Insert suggested reply question";
  return "Insert suggested question";
}

/** A move with no linked record opens a new chat that carries the move's title with the question. */
export function askDocHref(title: string, question: string) {
  return `/doc-chats#${new URLSearchParams({ question: `${title}\n\n${question}` })}`;
}
