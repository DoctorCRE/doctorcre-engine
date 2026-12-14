import { type ActivityContact, activityDay, activityWhen } from "../../../shared/plain-activity.ts";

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
