// Made-up updates, changes, an ask and filings that fill the Updates screen for its spatial specs.
import type { JsonValue } from "e2e";

type Json = { [key: string]: JsonValue };
const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const at = (hoursAgo: number) => new Date(Date.parse("2026-12-03T16:00:00Z") - hoursAgo * 3_600_000).toISOString();

const updatesDealId = uuid(9000);
export const updatesDeal: Json = {
  deal_id: updatesDealId,
  name: "Example Dental Group",
  phase: "Touring",
  owner: "Joe",
};

const titles = [
  "Example Dental checklist item is due",
  "Tour feedback on Sample Plaza suite 200",
  "Example Vision lease draft came back with comments",
  "Sample Pediatrics asked for a second tour",
  "Example Orthodontics signed the letter of intent",
];

function update(index: number): Json {
  const feedback = index % 5 === 1;
  return {
    source_id: uuid(9100 + index),
    title: `${titles[index % titles.length]} ${index + 1}`,
    why: `Example step ${index + 1} · Due Dec ${(index % 20) + 4}`,
    primary_action: feedback ? "Review feedback" : "Open deal",
    kind_label: feedback ? "Tour feedback" : "Update",
    open_url: `/deals?deal=${updatesDealId}`,
    activity_at: at(index * 7),
    read_at: index % 3 === 0 ? null : at(index * 7 - 1),
    unseen: index % 3 === 0,
  };
}

// A partner's ask on a note: opening it beside the feed offers Reply and Make it my step.
export const updatesAskId = uuid(9300);
const askNote = uuid(9301);
const askUrl = `/deals?deal=${updatesDealId}&activity=${askNote}`;
const askTarget = { kind: "deal", id: updatesDealId };
export const updatesAsk: Json = {
  source_id: updatesAskId,
  item_id: `partner_ask:${updatesAskId}`,
  kind: "partner_ask",
  source_type: "notification",
  source_state: "needs_attention",
  source_version: "0",
  title: "Review the sample exhibit",
  why: "Example note from Dell",
  primary_action: "Open source note",
  kind_label: "Update",
  context_label: "Example Dental Group",
  deal_id: updatesDealId,
  base_version: "0:0:inbox",
  disposition: "inbox",
  section: "inbox",
  tile: "inbox",
  completed_at: null,
  due_on: null,
  hold_until: null,
  snoozed_until: null,
  action_id: null,
  action_version: null,
  waiting_version: 0,
  waiting_on: null,
  merged_source_ids: [updatesAskId],
  open_url: askUrl,
  activity_at: at(0.5),
  read_at: null,
  unseen: true,
  partner_ask: {
    id: updatesAskId,
    author_id: uuid(9302),
    recipient_id: uuid(9303),
    target: askTarget,
    source: { kind: "note", activity_id: askNote },
    first_read_at: null,
    resolution: null,
    destination: { target: askTarget, activity_id: askNote, open_url: askUrl },
  },
};

function change(index: number): Json {
  return {
    id: `change-${index}`,
    changed_at: at(index * 5 + 1),
    who: index % 2 ? "dell" : "joe",
    record: `Example Dental Group ${(index % 6) + 1}`,
    what: index % 3 ? "moved the deal to Touring" : "added a note about the sample lease",
    open_url: `/deals?deal=${updatesDealId}`,
  };
}

export const updatesPreferences: Json = {
  time_zone: "America/Chicago",
  quiet_from: null,
  quiet_until: null,
  push_to_device: false,
  base_version: 1,
};

const feed = (count: number): Json => {
  const updates = [...(count > 20 ? [updatesAsk] : []), ...Array.from({ length: count }, (_, index) => update(index))];
  const unread_count = updates.filter((row) => row.read_at === null).length;
  return { unread_count, updates, next_before: count > 20 ? "older-updates" : null };
};
const changes = (count: number): Json => ({
  changes: Array.from({ length: count }, (_, index) => change(index)),
  next_before: count > 20 ? "older-changes" : null,
});

/** Each state the screen is drawn in: its feed and its Who did what list. */
export const updatesStates = {
  empty: { feed: feed(0), changes: changes(0) },
  sparse: { feed: feed(2), changes: changes(2) },
  full: { feed: feed(40), changes: changes(30) },
} as const;

/** The assistant's filings for one day, two waiting for a check and one checked. */
export function updatesFilings(day: string): Json {
  const filings = [0, 1, 2].map((index) => ({
    change_id: String(500 + index),
    filed_at: at(index * 2 + 1),
    checked_at: index === 2 ? at(index * 2) : null,
    deal_id: updatesDealId,
    activity_id: uuid(9400 + index),
    open_url: `/deals?deal=${updatesDealId}&email=${uuid(9400 + index)}`,
    subject: `Example lease question ${index + 1}`,
    deal_name: "Example Dental Group",
    sender_name: "Sample Sender",
  }));
  return { day, filings, checked_count: 1, total_count: filings.length };
}
