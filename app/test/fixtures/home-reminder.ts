const step = "11111111-1111-4111-8111-111111111111";
const deal = "22222222-2222-4222-8222-222222222222";
const item = `next_action:${step}`;

export const homeReminder = {
  card_id: item,
  item_id: item,
  source_type: "next_action",
  source_id: step,
  source_version: "1",
  base_version: "1:0:inbox",
  source_state: "needs_attention",
  title: "Confirm the sample showing",
  activity_at: "2026-11-05T15:00:00Z",
  completed_at: null,
  due_on: "2026-11-05",
  hold_until: null,
  snoozed_until: null,
  unseen: false,
  disposition: "inbox",
  section: "inbox",
  context_label: "Example Dental",
  kind_label: "Task",
  open_url: `/deals?deal=${deal}&focus=next-step&step=${step}`,
  deal_id: deal,
  action_id: step,
  action_version: 1,
  merged_source_ids: [step],
  waiting_version: 0,
  waiting_on: null,
  why: "The sample practice requested an update.",
  primary_action: "Mark done",
  source_activity: null,
  undo_completion: false,
  returns_at: null,
  waiting_reason: null,
  days_late: null,
  late_label: null,
  tile: "reminders",
};

export const homeReminderDashboard = {
  ok: true,
  schema_version: "home-inbox.v6",
  reminders: { count: 1, items: [homeReminder] },
  inbox: { count: 0, items: [] },
  waiting: { count: 0, items: [] },
};
