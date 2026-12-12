import type { NextLeadWorkspaceRow, QuietFollowUp } from "../../../shared/leads.ts";

type LeadAttentionInput = Partial<Pick<NextLeadWorkspaceRow, "new_from_email">> & { new_inquiry?: boolean };
type AttentionBadge = { label: string; tone: "danger" | "info" };
type LeadAttention = {
  priority: 0 | 1 | 2 | 3;
  commitment: string;
  badge: AttentionBadge | null;
  needsAttention: boolean;
};

const badges = {
  lateFollowUp: { label: "Follow-up late", tone: "danger" },
  inquiry: { label: "New inquiry", tone: "info" },
  mail: { label: "New from email", tone: "info" },
  lateStep: { label: "Next step late", tone: "danger" },
  todayStep: { label: "Next step due today", tone: "info" },
  todayFollowUp: { label: "Follow-up due today", tone: "info" },
} satisfies Record<string, AttentionBadge>;

export function leadAttention(
  lead: LeadAttentionInput,
  {
    quiet,
    emailAcknowledged,
    nextActionDay,
    today,
  }: {
    quiet: Pick<QuietFollowUp, "days_overdue"> | undefined;
    emailAcknowledged: boolean;
    nextActionDay: string | null;
    today: string;
  },
): LeadAttention {
  const lateFollowUp = quiet && quiet.days_overdue > 0 ? badges.lateFollowUp : null;
  if (lead.new_inquiry === true)
    return { priority: 0, commitment: "", badge: lateFollowUp ?? badges.inquiry, needsAttention: true };
  if (lead.new_from_email && !emailAcknowledged)
    return { priority: 1, commitment: "", badge: lateFollowUp ?? badges.mail, needsAttention: true };
  if (nextActionDay && nextActionDay <= today) {
    const step = nextActionDay < today ? badges.lateStep : badges.todayStep;
    return { priority: 2, commitment: nextActionDay, badge: lateFollowUp ?? step, needsAttention: true };
  }
  return {
    priority: 3,
    commitment: "",
    badge: quiet ? (lateFollowUp ?? badges.todayFollowUp) : null,
    needsAttention: Boolean(quiet),
  };
}
