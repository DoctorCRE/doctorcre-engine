import { z } from "zod";
import type { DraftText } from "../../../../shared/doc.ts";
import type {
  Compose,
  ConfirmReply,
  Destinations,
  EmailRewrite,
  EmailStatus,
  NewRecord,
} from "../../../../shared/doc-writing.ts";
import {
  WEEKLY_COPY_REASONS,
  WEEKLY_UNSAFE_COPY,
  type WeeklyCopyReason,
  type WeeklyUpdateSkip,
} from "../../../../shared/weekly-update-wire.ts";
import type { DocLinkRequest } from "../doc-link.ts";
import { pollRewrite, RewriteRefusal, UnconfirmedRewrite, WritingChanged, wait } from "../draft-steering.ts";
import { isRecord } from "./record.ts";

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
    z.strictObject({ kind: z.enum(["reply", "doc_email"]), draft_id: id, version: z.int32().positive() }),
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

export type WeeklyCopyIssue = {
  reason: "invisible_character" | "markup" | "link";
  field: keyof DraftText;
  sentence: string;
  message: string;
};

const invisibleCharPattern = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/u;
const markupPattern = /<\/?[a-z][^>]*>/iu;
const linkPattern = /\b(?:https?:\/\/|mailto:)/iu;

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\r?\n+/u)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function checkWeeklyLocalCopy(draft: DraftText): WeeklyCopyIssue | null {
  for (const field of ["subject", "body"] as const) {
    for (const sentence of splitSentences(draft[field])) {
      if (invisibleCharPattern.test(sentence)) {
        return {
          reason: "invisible_character",
          field,
          sentence,
          message: "Remove the hidden character before saving.",
        };
      }
      if (markupPattern.test(sentence)) {
        return {
          reason: "markup",
          field,
          sentence,
          message: "Remove markup before saving.",
        };
      }
      if (linkPattern.test(sentence)) {
        return {
          reason: "link",
          field,
          sentence,
          message: "Remove links before saving.",
        };
      }
    }
  }
  return null;
}

const unsafeCopyExplanations: Record<WeeklyCopyReason, string> = {
  hidden_character: "Remove the hidden character before saving.",
  markup: "Remove markup before saving.",
  link: "Remove links before saving.",
  subject: "Use one of the offered subject lines.",
  unsupported_sentence: "No confirmed fact supports this sentence. Remove it or restore the last safe copy.",
  ambiguous_sentence: "This sentence could describe more than one fact. Reword it to match one.",
  repeated_sentence: "This sentence appears twice. Remove the repeat.",
  missing_request: "Keep this reader’s request in the email.",
  no_fact: "Keep at least one confirmed fact in the email.",
  shape: "Keep the greeting, closing and signature.",
};
const unsafeRefusal = z.object({
  reason: z.literal(WEEKLY_UNSAFE_COPY),
  copy_reason: z.enum(WEEKLY_COPY_REASONS).optional(),
  sentence: z.string().optional(),
});

export type UnsafeCopyNotice = {
  explanation: string;
  sentence?: string | undefined;
};

export function parseUnsafeCopyRefusal(payload: unknown): UnsafeCopyNotice | null {
  const refusal = unsafeRefusal.safeParse(payload).data;
  if (!refusal) return null;
  return {
    explanation: refusal.copy_reason
      ? unsafeCopyExplanations[refusal.copy_reason]
      : "Review facts before saving this wording.",
    sentence: refusal.sentence?.trim() || undefined,
  };
}

const weeklyUpdateSkip = z.strictObject({
  idempotency_key: z.uuid(),
  version: z.int().positive(),
}) satisfies z.ZodType<WeeklyUpdateSkip>;

export class WeeklySkipRefusal extends Error {}
export class UnconfirmedWeeklySkip extends Error {}

const skipResult = z.union([
  z.object({ state: z.literal("skipped") }),
  z.object({ status: z.literal("skipped") }),
  z.object({ skipped: z.literal(true) }),
]);

export async function skipWeeklyUpdate(
  request: DocLinkRequest,
  callId: string,
  updateId: string,
  command: WeeklyUpdateSkip,
  signal: AbortSignal,
) {
  const payload = weeklyUpdateSkip.parse(command);
  const active = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  let response: Response;
  try {
    response = await request(`/api/engine/weekly-calls/${callId}/updates/${updateId}/skip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: active,
    });
  } catch (cause) {
    if (signal.aborted) throw cause;
    throw new UnconfirmedWeeklySkip("Doc couldn’t confirm the skip. Check the same request again.", { cause });
  }
  if (response.status === 409) throw new WritingChanged("This draft changed. Load the latest draft before skipping.");
  if (response.status === 403 || response.status === 404 || response.status === 400 || response.status === 422) {
    throw new WeeklySkipRefusal("Only the deal owner can skip an available weekly update.");
  }
  if (!response.ok) {
    throw new UnconfirmedWeeklySkip("Doc couldn’t confirm the skip. Check the same request again.");
  }
  const parsed = skipResult.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new UnconfirmedWeeklySkip("Doc couldn’t confirm the skip. Check the same request again.");
  return { state: "skipped" as const };
}

const rewriteUnavailable = "Doc’s Mac is unavailable. Try again when it’s connected.";
const rewriteFailed = "Doc couldn’t rewrite this draft. Try again.";

async function readInjectedRewriteResponse(response: Response) {
  if (response.status === 409) {
    const problem: unknown = await response.json().catch(() => null);
    if (isRecord(problem) && problem.error === "draft_changed")
      throw new WritingChanged("Writing context changed. Review the draft again.");
    const unsafe = parseUnsafeCopyRefusal(problem);
    if (unsafe) throw new RewriteRefusal(unsafe.explanation);
    throw new RewriteRefusal("This draft changed. Review the latest version before rewriting.");
  }
  if (response.status === 400 || response.status === 422) {
    const problem: unknown = await response.json().catch(() => null);
    const unsafe = parseUnsafeCopyRefusal(problem);
    if (unsafe) throw new RewriteRefusal(unsafe.explanation);
    throw new RewriteRefusal("Check the subject, message and rewrite instruction.");
  }
  if (response.status === 404) throw new RewriteRefusal("This draft is no longer available.");
  if (!response.ok) throw Error(rewriteUnavailable);
  const parsed: unknown = await response.json();
  if (!isRecord(parsed)) throw Error(rewriteFailed);
  return parsed;
}

async function pollInjectedEmailRewrite(
  request: EmailRewrite,
  signal: AbortSignal,
  status: (state: "queued" | "working") => void,
  fetchFn: DocLinkRequest,
) {
  const rewritePath = "/api/engine/doc/email-rewrites";
  const timeout = AbortSignal.timeout(60_000);
  const active = AbortSignal.any([signal, timeout]);
  async function send(url: string, init?: RequestInit) {
    active.throwIfAborted();
    const response = await fetchFn(url, { ...init, signal: active }).catch(() => {
      if (init) throw new UnconfirmedRewrite(rewriteUnavailable);
      throw Error(rewriteUnavailable);
    });
    active.throwIfAborted();
    return readInjectedRewriteResponse(response);
  }
  try {
    status("queued");
    const created = await send(rewritePath, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
    if (created.id !== request.idempotency_key) throw Error(rewriteFailed);
    // eslint-disable-next-line no-restricted-syntax -- Poll through the injected request at most twice a second until the 60-second deadline.
    while (true) {
      await wait(active);
      const current = await send(`${rewritePath}/${request.idempotency_key}`);
      active.throwIfAborted();
      const parsed = emailStatus.safeParse(current);
      if (!parsed.success) throw Error(rewriteFailed);
      const answer = parsed.data;
      if (answer.state === "clarify") return answer;
      if (answer.state === "answered") return { ...answer, rewrite_id: request.idempotency_key };
      if (answer.state === "failed") throw new RewriteRefusal(rewriteFailed);
      status(answer.state);
    }
  } catch (error) {
    if (timeout.aborted) throw Error(rewriteUnavailable);
    throw error;
  }
}

export function requestEmail(
  request: EmailRewrite,
  signal: AbortSignal,
  status: (state: "queued" | "working") => void,
  fetchFn?: DocLinkRequest,
) {
  if (!emailRequest.safeParse(request).success) throw Error("Check the subject, message and rewrite instruction.");
  if (fetchFn) return pollInjectedEmailRewrite(request, signal, status, fetchFn);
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
const record = z.strictObject({ kind: z.enum(["deal", "lead", "vendor"]), id });
const newProposal = z.object({
  kind: z.literal("new_email"),
  target: z.object({ ref: record }),
  recipients: z.array(z.string()),
});
const result = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("clarification"), text: copy(500), proposal: z.null() }),
  z.object({ kind: z.literal("answer"), proposal: z.union([proposal, newProposal]) }),
]);
export const composition = emailRequest.pick({ instruction: true, idempotency_key: true }).extend({
  target: z.union([
    z.strictObject({ kind: z.literal("email"), workflow: z.literal("email_reply"), id }),
    record.extend({ recipient: z.email() }),
  ]),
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
const destinations = z.object({
  cc: z.string().nullable(),
  recipients: z.array(z.object({ name: copy(998), address: z.email() })),
}) satisfies z.ZodType<Destinations>;
export async function readDestinations(request: DocLinkRequest, { kind, id }: NewRecord, signal: AbortSignal) {
  return destinations.parse(
    await data(
      await request(doc + "/email-compositions/" + kind + "/" + id + "/recipients", { signal, cache: "no-store" }),
    ),
  );
}
export const savedTurn = z.object({ conversation_id: id, turnId: id });
export type SavedTurn = z.infer<typeof savedTurn>;
async function readTurn(request: DocLinkRequest, { conversation_id, turnId }: SavedTurn, signal: AbortSignal) {
  const detail = z
    .object({ turns: z.array(turn) })
    .parse(await data(await request(doc + "/conversations/" + conversation_id, { signal, cache: "no-store" })));
  const next = detail.turns.find((t) => t.id === turnId);
  if (!next) throw new WritingChanged("Review the current email and try again.");
  return next;
}
export async function reopenEmail(request: DocLinkRequest, receipt: SavedTurn, record: NewRecord, signal: AbortSignal) {
  const current = await readTurn(request, receipt, signal);
  const answer = result.safeParse(current.answer).data;
  if (
    current.state !== "answered" ||
    current.evidence_unavailable ||
    answer?.kind !== "answer" ||
    answer.proposal.kind !== "new_email" ||
    answer.proposal.target.ref.id !== record.id ||
    answer.proposal.target.ref.kind !== record.kind
  )
    throw new WritingChanged("This draft is unavailable.");
}
export async function writeEmail(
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
      current = await readTurn(request, { conversation_id: receipt.conversation_id, turnId }, active);
    }
    signal.throwIfAborted();
    const answer = result.safeParse(current.answer).data;
    if (!answer || current.confirmation || current.evidence_unavailable)
      throw new WritingChanged("Review the current email and try again.");
    if (answer.kind === "clarification") return answer;
    if (answer.proposal.kind === "new_email") {
      const { target, recipients } = answer.proposal;
      if (
        command.target.kind === "email" ||
        command.target.kind !== target.ref.kind ||
        target.ref.id !== command.target.id ||
        recipients.length !== 1 ||
        recipients[0] !== command.target.recipient
      )
        throw new WritingChanged("Review the recipient and try again.");
      return { kind: "new" as const, turnId, conversation_id: receipt.conversation_id };
    }
    if (command.target.kind !== "email") throw new WritingChanged("Review the current email and try again.");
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
