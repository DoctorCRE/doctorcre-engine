import { activityDay, activityWhen } from "../../../shared/plain-activity.ts";
import { emailThread } from "./home/email-thread.ts";
import { isRecord } from "./home/record.ts";

export { emailActivity } from "../../../shared/plain-activity.ts";

export const isEmailActivity = (kind: string) => /^email(?:_in|_out)?$/.test(kind);

export function recentDay(at: string) {
  return Number.isFinite(Date.parse(at)) ? activityWhen(at, activityDay(new Date().toISOString())) : "";
}

export function vendorEmailThread(value: unknown) {
  if (!isRecord(value)) return null;
  return emailThread({ thread: value.thread, source_activity: value }, (name) => name);
}
