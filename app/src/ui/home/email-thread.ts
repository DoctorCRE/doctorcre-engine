import { type SendOutcome, sendOutcome } from "../send-outcome.ts";
import { isRecord } from "./record.ts";

const string = (value: unknown) => (typeof value === "string" ? value : null);

export type EmailThread = {
  subject: string | null;
  messages: {
    id: string;
    sender: string | null;
    occurredAt: string;
    body: string;
    summary: string | null;
    folded: string | null;
    sendOutcome: SendOutcome | null;
  }[];
};

const firstName = (name: string) => name.trim().split(/\s+/, 1)[0] || null;

/** The engine's thread as it answers it: each message's text, and its earlier text for Show earlier text. */
export function emailThread(value: Record<string, unknown>, senderLabel = firstName): EmailThread {
  const messages = Array.isArray(value.thread)
    ? value.thread.flatMap((message: unknown) => {
        if (!isRecord(message)) return [];
        const { activity_id: id, happened_at: occurredAt, body, sender_name } = message;
        if (
          typeof id !== "string" ||
          !id ||
          typeof occurredAt !== "string" ||
          !Number.isFinite(Date.parse(occurredAt)) ||
          typeof body !== "string"
        )
          return [];
        return [
          {
            id,
            occurredAt,
            body,
            summary: string(message.summary),
            sender: typeof sender_name === "string" ? senderLabel(sender_name) : null,
            folded: string(message.folded),
            sendOutcome: sendOutcome(message.send_outcome),
          },
        ];
      })
    : [];
  return {
    messages,
    subject: messages.length && isRecord(value.source_activity) ? string(value.source_activity.subject) : null,
  };
}
