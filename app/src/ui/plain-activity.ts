import { emailThread } from "./home/email-thread.ts";
import { isRecord } from "./home/record.ts";
import { redactEmailAddresses, sourceExcerptText } from "./home/source-excerpt.ts";

export * from "./activity-phrasing.ts";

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
