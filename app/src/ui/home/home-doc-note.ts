import { z } from "zod";
import type { HomeDocNotes, HomeDocNotice } from "../../../../shared/home.ts";
import type { HomeDocNoteTarget, HomeDocTarget } from "../../../../shared/home-doc-note.ts";
import type { DocLinkRequest } from "../doc-link.ts";

const item = { item_id: z.string(), base_version: z.string() };
const target = z.discriminatedUnion("kind", [
  z.object({ kind: z.enum(["step", "update"]), ...item }),
  z.object({
    kind: z.literal("proposal"),
    ...item,
    proposal_id: z.guid(),
    activity_id: z.guid().nullable(),
    routing_revision: z.string(),
  }),
  z.object({ kind: z.literal("reply_draft"), ...item, id: z.guid(), version: z.int() }),
  z.object({ kind: z.literal("decision"), key: z.string(), digest: z.string() }),
  z.object({ kind: z.literal("watch"), id: z.guid(), version: z.int() }),
  z.object({
    kind: z.literal("quiet"),
    subject_type: z.enum(["vendor", "lead"]),
    subject_id: z.string(),
    party_id: z.guid(),
    due_on: z.string(),
    last_contact_on: z.string().nullable(),
  }),
  z.object({ kind: z.literal("date"), id: z.guid(), deal_id: z.guid(), due_on: z.string() }),
]) satisfies z.ZodType<HomeDocTarget>;
const chatTurn = { conversation_id: z.guid(), turn_id: z.guid() };
const accepted = z.object(chatTurn);
const sourceHref = z
  .string()
  .regex(/^\/(?![/\\])[^\\\s]*$/)
  .nullable();
const notice = z.object({
  ...chatTurn,
  state: z.enum(["question", "failed", "waiting", "changed", "refused"]),
  note: z.string().nullable(),
  text: z.string(),
  source_href: sourceHref,
}) satisfies z.ZodType<HomeDocNotice>;
const projection = z.object({
  cleared: z.array(target),
  directions: z.array(z.object({ target, text: z.string(), conversation_id: z.guid() })),
}) satisfies z.ZodType<HomeDocNotes>;

export const parseHomeDocNotes = (value: unknown) => projection.safeParse(value).data;
export const parseHomeDocNotice = (value: unknown) => notice.safeParse(value).data;

export const homeDocHeadings: Record<HomeDocNotice["state"], string> = {
  question: "Doc has a question",
  failed: "Doc couldn't act on your note",
  changed: "This changed before Doc could act",
  waiting: "Doc is still waiting",
  refused: "Doc couldn't act on your note",
};

type ChatTurn = z.infer<typeof accepted>;
export const homeDocChatHref = ({ conversation_id, turn_id }: ChatTurn) =>
  `/doc-chats?${new URLSearchParams({ chat: conversation_id, turn: turn_id })}`;

export type HomeNoteIntent =
  | { action: "leave"; target: HomeDocNoteTarget; question: string }
  | ({ action: "reply"; question: string } & ChatTurn)
  | ({ action: "retry" } & ChatTurn);

export function homeNoteBody(intent: HomeNoteIntent, key = crypto.randomUUID()) {
  return JSON.stringify({ ...intent, idempotency_key: key });
}

export async function submitHomeNote(request: DocLinkRequest, body: string) {
  try {
    const response = await request("/api/engine/doc/home-notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(12_000),
      body,
    });
    if ([400, 401, 403, 404, 409, 422].includes(response.status))
      return { state: "refused" as const, stale: response.status === 404 || response.status === 409 };
    if (response.status === 202) {
      const receipt = accepted.safeParse(await response.json()).data;
      if (receipt) return { state: "accepted" as const, receipt };
    }
  } catch {
    return { state: "unknown" as const };
  }
  return { state: "unknown" as const };
}

export function homeDocTargetKey(value: HomeDocNoteTarget) {
  switch (value.kind) {
    case "vendor_intro":
      return JSON.stringify([
        value.kind,
        value.vendor_id,
        value.contact_id,
        value.peer.kind,
        value.peer.id,
        value.version,
      ]);
    case "vendor_meeting":
      return JSON.stringify([value.kind, value.vendor_id, value.contact_id, value.version]);
    case "step":
    case "update":
      return JSON.stringify([value.kind, value.item_id, value.base_version]);
    case "proposal":
      return JSON.stringify([
        value.kind,
        value.item_id,
        value.base_version,
        value.proposal_id,
        value.activity_id,
        value.routing_revision,
      ]);
    case "reply_draft":
      return JSON.stringify([value.kind, value.item_id, value.base_version, value.id, value.version]);
    case "decision":
      return JSON.stringify([value.kind, value.key, value.digest]);
    case "watch":
      return JSON.stringify([value.kind, value.id, value.version]);
    case "date":
      return JSON.stringify([value.kind, value.id, value.deal_id, value.due_on]);
    case "quiet":
      return JSON.stringify([
        value.kind,
        value.subject_type,
        value.subject_id,
        value.party_id,
        value.due_on,
        value.last_contact_on,
      ]);
  }
}
