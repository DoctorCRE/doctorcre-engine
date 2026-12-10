export type QuestionRecall = { index: number; draft: string } | null;
type Box = Pick<HTMLTextAreaElement, "value" | "selectionStart" | "selectionEnd">;

export function askedQuestions(questions: readonly string[]): string[] {
  return questions.filter((question, index) => question !== questions[index - 1]);
}

function olderQuestion(box: Box, questions: readonly string[], recall: QuestionRecall) {
  const { value, selectionStart } = box;
  const onFirstLine = !value.slice(0, selectionStart).includes("\n");
  if (recall ? !onFirstLine : value !== "" && selectionStart !== 0) return null;
  const index = (recall?.index ?? questions.length) - 1;
  const text = questions[index];
  return text === undefined ? null : { recall: { index, draft: recall?.draft ?? value }, text };
}

function newerQuestion(box: Box, questions: readonly string[], recall: QuestionRecall) {
  if (!recall || box.value.slice(box.selectionEnd).includes("\n")) return null;
  const index = recall.index + 1;
  const text = questions[index];
  return text === undefined ? { recall: null, text: recall.draft } : { recall: { ...recall, index }, text };
}

/** ArrowUp steps back through the chat's questions and ArrowDown forward, then back to the unsent draft. */
export function recallQuestion(
  key: string,
  box: Box,
  questions: readonly string[],
  recall: QuestionRecall,
): { recall: QuestionRecall; text: string } | null {
  if (box.selectionStart !== box.selectionEnd) return null;
  if (key === "ArrowUp") return olderQuestion(box, questions, recall);
  return key === "ArrowDown" ? newerQuestion(box, questions, recall) : null;
}

/** A selection from an answer goes into the question as a quote block, ahead of anything already typed. */
export function withQuote(draft: string, selection: string) {
  const quote = selection
    .trim()
    .split(/\r?\n/)
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");
  return draft.trim() ? `${quote}\n\n${draft.trimStart()}` : `${quote}\n\n`;
}

/** Reads a prefilled composer question from #question=... on a fresh chat without auto-sending. */
export function prefillQuestionFromHash(
  hash: string,
  {
    chatId,
    hasInvoiceOrEmail,
    hasInitialContext,
  }: { chatId: string | null; hasInvoiceOrEmail: boolean; hasInitialContext: boolean },
): string | null {
  if (chatId || !(hasInvoiceOrEmail || !hasInitialContext)) return null;
  const question = new URLSearchParams(hash.slice(1)).get("question");
  return question?.trim() ? question : null;
}
