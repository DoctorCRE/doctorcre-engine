import { z } from "zod";
import type { DraftText } from "../../../../shared/doc.ts";
import type { EmailRewrite, EmailStatus } from "../../../../shared/doc-writing.ts";
import { pollRewrite } from "../draft-steering.ts";

const copy = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => value.trim() !== "" && !value.includes("\0") && !/[\uD800-\uDFFF]/u.test(value));
const draft = z.strictObject({ subject: copy(998).regex(/^[^\r\n]*$/), body: copy(20000) });
const id = z.guid().lowercase();
export const emailRequest = draft.extend({
  idempotency_key: id,
  target: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("local"), editor_id: id }),
    z.strictObject({ kind: z.literal("reply"), draft_id: id, version: z.int32().positive() }),
  ]),
  instruction: copy(8000).refine((value) => [...value].length <= 4000),
}) satisfies z.ZodType<EmailRewrite>;

export const emailStatus = z.discriminatedUnion("state", [
  z.strictObject({ state: z.enum(["queued", "working", "failed"]) }),
  z.strictObject({
    state: z.literal("clarify"),
    need: z.enum(["time", "amount", "recipient", "commitment", "context"]),
  }),
  draft.extend({ state: z.literal("answered") }),
]) satisfies z.ZodType<EmailStatus>;

export function selectedPassage({ subject, body }: DraftText, start: number, end: number) {
  if (start === end) return;
  return { subject, start, end, prefix: body.slice(0, start), text: body.slice(start, end), suffix: body.slice(end) };
}
export type Passage = ReturnType<typeof selectedPassage>;

export function instructionFor(brief: string, selection: Passage) {
  if (!selection) return brief;
  return `${brief}\nOnly change the selected wording (UTF-16 offsets ${selection.start} to ${selection.end}, end excluded): “${selection.text}”. Keep the subject and all other text identical.`;
}

export function withinPassage({ subject, body }: DraftText, selection: Passage) {
  return (
    !selection ||
    (subject === selection.subject &&
      body.length >= selection.prefix.length + selection.suffix.length &&
      body.startsWith(selection.prefix) &&
      body.endsWith(selection.suffix))
  );
}

export function requestEmail(
  request: EmailRewrite,
  signal: AbortSignal,
  status: (state: "queued" | "working") => void,
) {
  if (!emailRequest.safeParse(request).success) throw Error("Check the subject, message and rewrite instruction.");
  return pollRewrite(request, signal, status, true, (data, id) => {
    const result = emailStatus.safeParse(data);
    if (!result.success) throw Error("Doc couldn’t rewrite this draft. Try again.");
    const answer = result.data;
    if (answer.state === "clarify") return answer;
    if (answer.state === "answered") return { ...answer, rewrite_id: id };
    return;
  });
}
