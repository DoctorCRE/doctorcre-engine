import { z } from "zod";
import type { DraftText } from "../../../../shared/doc.ts";
import type { Compose, ConfirmReply, EmailRewrite, EmailStatus } from "../../../../shared/doc-writing.ts";
import type { DocLinkRequest } from "../doc-link.ts";
import { pollRewrite, WritingChanged, wait } from "../draft-steering.ts";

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
    z.strictObject({ kind: z.literal("proposal"), turn_id: id }),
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
  return `${brief}\nChange only the body passage at UTF-16 offsets ${selection.start} to ${selection.end} (end excluded). Keep the subject and all other text identical.`;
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

const doc = "/api/engine/doc";
const eligibility = z.strictObject({ sender: copy(998), cc: copy(998), ask: copy(24000), draft_id: id.nullable() });
export type ReplyOffer = z.infer<typeof eligibility>;
const turn = z.object({
  id,
  state: z.enum(["queued", "working", "waiting", "answered", "failed", "cancelled"]),
  answer: z.unknown().optional(),
  confirmation: z.unknown().nullish(),
  evidence_unavailable: z.string().optional(),
});
const reserved = z.object({ conversation_id: id, turn });
const proposal = draft
  .extend({ kind: z.literal("reply_draft"), target: z.object({ ref: z.object({ kind: z.literal("email"), id }) }) })
  .strip();
const result = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("clarification"), text: copy(500), proposal: z.null() }),
  z.object({ kind: z.literal("answer"), proposal }),
]);
export const composition = emailRequest.pick({ instruction: true, idempotency_key: true }).extend({
  target: z.strictObject({ kind: z.literal("email"), workflow: z.literal("email_reply"), id }),
}) satisfies z.ZodType<Compose>;

export async function replyOffer(request: DocLinkRequest, email: string, signal: AbortSignal) {
  const response = await request(doc + "/email-compositions/" + email, { signal, cache: "no-store" });
  if (response.ok) return eligibility.safeParse(await response.json()).data;
}

function post(body: object, signal = AbortSignal.timeout(15000)) {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal };
}

async function data(response: Response) {
  if (response.status === 404 || response.status === 409)
    throw new WritingChanged("Writing context changed. Review the email again.");
  if (!response.ok) throw Error("Doc couldn’t complete this request. Try again.");
  return response.json();
}
export async function writeReply(
  request: DocLinkRequest,
  command: Compose,
  signal: AbortSignal,
  onCancelFailure: () => void,
) {
  const receipt = reserved.parse(
    await data(await request(doc + "/email-compositions", post(composition.parse(command)))),
  );
  const turnId = receipt.turn.id;
  const cancel = () => {
    void request(doc + "/turns/" + turnId + "/cancel", post({})).then((response) => {
      if (!response.ok && response.status !== 404 && response.status !== 409) onCancelFailure();
    }, onCancelFailure);
  };
  if (signal.aborted) {
    cancel();
    signal.throwIfAborted();
  }
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const active = AbortSignal.any([signal, AbortSignal.timeout(60000)]);
    let current = receipt.turn;
    // eslint-disable-next-line no-restricted-syntax -- Poll the reserved turn twice a second until cancellation or the 60-second deadline.
    while (current.state !== "answered") {
      if (current.state === "failed" || current.state === "cancelled")
        throw new WritingChanged("Review the current email and try again.");
      await wait(active);
      const detail = z
        .object({ turns: z.array(turn) })
        .parse(
          await data(
            await request(doc + "/conversations/" + receipt.conversation_id, { signal: active, cache: "no-store" }),
          ),
        );
      const next = detail.turns.find((t) => t.id === turnId);
      if (!next) throw new WritingChanged("Review the current email and try again.");
      current = next;
    }
    signal.throwIfAborted();
    const answer = result.safeParse(current.answer).data;
    if (!answer || current.confirmation || current.evidence_unavailable)
      throw new WritingChanged("Review the current email and try again.");
    if (answer.kind === "clarification") return answer;
    const { subject, body, target } = answer.proposal;
    if (target.ref.id !== command.target.id) throw new WritingChanged("Review the current email and try again.");
    return { kind: "reply" as const, turnId, subject, body };
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export async function saveReply(request: DocLinkRequest, turnId: string, command: ConfirmReply) {
  const response = await request(doc + "/turns/" + turnId + "/confirmation", post(command));
  return z
    .object({ result: z.object({ kind: z.literal("reply_draft"), id, existing: z.boolean() }) })
    .parse(await data(response)).result;
}
