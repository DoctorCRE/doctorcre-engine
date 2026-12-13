import { type ActivityContact, activityDay, activityWhen } from "../../../shared/plain-activity.ts";
import { emailThread } from "./home/email-thread.ts";
import { isRecord } from "./home/record.ts";
import { redactEmailAddresses, sourceExcerptText } from "./home/source-excerpt.ts";

export { activitySender, activityWhen, emailActivity, emailTopic } from "../../../shared/plain-activity.ts";

export const isEmailActivity = (kind: string) => /^email(?:_in|_out)?$/.test(kind);

export function recentDay(at: string, today = activityDay(new Date().toISOString())) {
  return Number.isFinite(Date.parse(at)) ? activityWhen(at, today) : "";
}

export function dealActivityContacts(
  participants: readonly Partial<ActivityContact>[] = [],
  client: { client_name?: string | null; client_email?: string | null } = {},
): ActivityContact[] {
  return [
    ...participants.map(({ name = null, email = null, role = null, actor = null }) => ({ name, email, role, actor })),
    { name: client.client_name ?? null, email: client.client_email ?? null, role: "client" },
  ];
}

const vendorMessageText = (text: string) => redactEmailAddresses(sourceExcerptText(text)).trim();

export function vendorEmailThread(value: unknown) {
  if (!isRecord(value)) return null;
  const thread = emailThread({ thread: value.thread, source_activity: value }, (name) => name);
  for (const message of thread.messages) {
    message.body = vendorMessageText(message.body);
    message.folded = message.folded && vendorMessageText(message.folded);
  }
  return thread;
}
