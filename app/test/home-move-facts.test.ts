import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { transformSync } from "esbuild";
import type { HomeQuietFollowUp } from "../../shared/home.ts";
import type { CardObjective } from "../src/ui/home/card-triage.ts";
import type { DealGlance } from "../src/ui/home/deal-tiles.ts";
import type { RankedRow } from "../src/ui/home/doc-work-client.ts";
import type { InboxItem } from "../src/ui/home/inbox.tsx";
import type { HomeMove } from "../src/ui/home/move-queue.ts";
import { meetingPrep } from "./fixtures/home-meeting-prep.ts";
import { homeReminder } from "./fixtures/home-reminder.ts";
import { buildModule, moduleExports } from "./home-check-support.ts";

const uiSource = new URL("../src/ui/", import.meta.url).href;
const hook = registerHooks({
  load(url, context, next) {
    if (!url.startsWith(uiSource) || !url.endsWith(".tsx")) return next(url, context);
    return {
      format: "module",
      source: transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code,
      shortCircuit: true,
    };
  },
});
const { parseEngineDashboardCard } = await import("../src/ui/home/inbox.tsx");
const {
  focusedRecord,
  glanceFacts,
  holdLabel,
  moveDealId,
  moveFacts,
  moveRecord,
  prepRecord,
  quietRecord,
  rankedFacts,
  snoozeLabel,
} = await import("../src/ui/home/home-move-facts.ts");
const { recordRoutes } = moduleExports<{
  recordRoutes: {
    checklist(item: InboxItem): string | null;
    source(item: Pick<InboxItem, "open_url">): string | null;
  };
}>(await buildModule("src/ui/home/routes.tsx"), { recordRoutes: "object" });
test.after(() => hook.deregister());

const today = "2026-11-30";
const dealId = "33333333-3333-4333-8333-333333333333";
const displayDealId = "44444444-4444-4444-8444-444444444444";

function makeItem(fields: Record<string, unknown> = {}): InboxItem {
  return parseEngineDashboardCard({ ...homeReminder, ...fields }, {});
}

function makeItemMove(
  item: InboxItem,
  overrides: Partial<Extract<HomeMove, { kind: "item" }>> = {},
): Extract<HomeMove, { kind: "item" }> {
  return {
    kind: "item",
    id: item.item_id,
    title: item.title,
    record: item.context_label,
    category: "Next step",
    status: undefined,
    filter: "tasks",
    group: "Today",
    due: "Today",
    item,
    ...overrides,
  };
}

function makeQuietMove(
  quietOverrides: Partial<HomeQuietFollowUp> = {},
  moveOverrides: Partial<Extract<HomeMove, { kind: "quiet" }>> = {},
): Extract<HomeMove, { kind: "quiet" }> {
  const quiet: HomeQuietFollowUp = {
    subject_type: "lead",
    subject_id: "lead-1",
    party_id: "party-1",
    name: "Riverfront Dental",
    owner: "joe",
    last_contact_on: "2026-11-29",
    last_contact_kind: "call",
    last_contact_summary: "Discussed suite layout",
    days_overdue: 3,
    due_on: "2026-11-27",
    open_url: "/leads/11111111-1111-4111-8111-111111111111",
    ...quietOverrides,
  };
  return {
    kind: "quiet",
    id: "quiet:lead:lead-1",
    title: "Check in with Riverfront Dental",
    record: "Riverfront Dental",
    category: "Check in",
    status: undefined,
    filter: "tasks",
    group: "Overdue",
    due: "3 days late",
    quiet,
    ...moveOverrides,
  };
}

test("snoozeLabel and holdLabel format snoozed and held timestamps", () => {
  const snoozed = makeItem({ disposition: "snoozed", snoozed_until: "2026-11-06T15:30:00Z" });
  assert.equal(snoozeLabel(snoozed), "Snoozed until Nov 6, 2026, 9:30 AM");
  assert.equal(snoozeLabel(makeItem({ disposition: "inbox", snoozed_until: "2026-11-06T15:30:00Z" })), null);
  assert.equal(snoozeLabel(makeItem({ disposition: "snoozed", snoozed_until: null })), null);

  assert.equal(holdLabel(makeItem({ hold_until: null })), null);
  assert.equal(holdLabel(makeItem({ hold_until: "2026-11-12" })), "On hold until Nov 12, 2026");
  assert.equal(holdLabel(makeItem({ hold_until: "2026-11-12T15:30:00Z" })), "On hold until Nov 12, 2026, 9:30 AM");
});

test("quietRecord marks overdue due dates with danger tone and formats last contact with or without summary", () => {
  const overdue = quietRecord(makeQuietMove(), today);
  assert.equal(overdue.openHref, "/leads/11111111-1111-4111-8111-111111111111");
  assert.deepEqual(overdue.facts, [
    {
      label: "Why reach out",
      value: "The usual check-in date has passed. Ask what has changed since the last update.",
    },
    { label: "Last contact", value: "Discussed suite layout (call yesterday)" },
    { label: "Due", value: "3 days late", tone: "danger" },
  ]);

  const noSummary = quietRecord(
    makeQuietMove(
      { last_contact_summary: null, last_contact_on: null, last_contact_kind: null },
      { group: "Today", due: "Today" },
    ),
    today,
  );
  assert.deepEqual(noSummary.facts, [
    {
      label: "Why reach out",
      value: "The usual check-in date has passed. Ask what has changed since the last update.",
    },
    { label: "Last contact", value: "None on record" },
    { label: "Due", value: "Today" },
  ]);

  const kindOnly = quietRecord(
    makeQuietMove({ last_contact_summary: null, last_contact_on: "2026-11-30", last_contact_kind: "email" }),
    today,
  );
  assert.equal(kindOnly.facts.find(({ label }) => label === "Last contact")?.value, "Email today");
});

test("prepRecord builds meeting time range, suppresses matching deal header, and marks organizer attendees", () => {
  const hiddenDeal = prepRecord(meetingPrep, meetingPrep.deal_name);
  assert.equal(hiddenDeal.openHref, `/deals?deal=${encodeURIComponent(meetingPrep.deal_id)}`);
  assert.deepEqual(hiddenDeal.docScope, { kind: "deal", id: meetingPrep.deal_id });
  assert.deepEqual(hiddenDeal.facts, [
    { label: "Meeting", value: "Tomorrow · 10:30 AM–11:15 AM" },
    { label: "Location", value: "Riverfront Office lobby" },
    { label: "Client", value: "Example Dental" },
    { label: "Phase", value: "Site selection" },
    { label: "Attendees", value: "Dr. Alex Mercer (organizer), visitor@example.test" },
  ]);

  const shownDeal = prepRecord(meetingPrep, "Different Header");
  assert.equal(shownDeal.facts.find(({ label }) => label === "Deal")?.value, meetingPrep.deal_name);
});

test("moveFacts deduplicates matching why, suppresses undated typed-step due, marks overdue danger, and includes Waiting and Purpose", () => {
  const sameWhy = makeItem({
    title: "Confirm the sample showing",
    why: "Confirm the sample showing",
    due_on: "2026-11-28",
  });
  const overdueFacts = moveFacts(
    makeItemMove(sameWhy, { group: "Overdue", due: "2 days late" }),
    today,
    sameWhy.context_label,
  );
  assert.equal(
    overdueFacts.find(({ label }) => label === "Why now"),
    undefined,
  );
  assert.deepEqual(
    overdueFacts.find(({ label }) => label === "Due"),
    { label: "Due", value: "Nov 28 · 2 days late", tone: "danger" },
  );

  const undatedTyped: InboxItem = {
    ...makeItem({ due_on: null, waiting_reason: "Waiting on landlord reply" }),
    taskWhy: "Client requested revised lease options",
    stepDirection: { purpose: "fulfill" },
  };
  const typedFacts = moveFacts(
    makeItemMove(undatedTyped, { status: "hold", group: "Today", due: "Today" }),
    today,
    "Other Header",
  );
  assert.deepEqual(typedFacts, [
    { label: "Why now", value: "Client requested revised lease options" },
    { label: "Waiting", value: "Waiting on landlord reply" },
    { label: "Purpose", value: "Action owed" },
    { label: "Deal", value: "Example Dental" },
  ]);

  const followUp: InboxItem = {
    ...makeItem({
      due_on: "2027-01-15",
      deal_id: null,
      display_deal: { id: displayDealId, name: "Harbor Suite" },
      context_label: "Dr. Jordan Bell",
    }),
    stepDirection: { purpose: "follow_up", draft_intent: "chase" },
  };
  const followUpFacts = moveFacts(
    makeItemMove(followUp, { record: "Dr. Jordan Bell", group: "This week", due: "Jan 15" }),
    today,
    "Dr. Jordan Bell",
  );
  assert.equal(followUpFacts.find(({ label }) => label === "Purpose")?.value, "Follow up");
  assert.equal(followUpFacts.find(({ label }) => label === "Deal")?.value, "Harbor Suite");
  assert.equal(
    followUpFacts.find(({ label }) => label === "Record"),
    undefined,
  );
  assert.equal(followUpFacts.find(({ label }) => label === "Due")?.value, "Jan 15, 2027");
});

test("rankedFacts labels critical_date as Date and other kinds as Due", () => {
  const baseRow: Omit<RankedRow, "kind"> = {
    record: { ref: { id: dealId }, label: "Example Dental", href: `/deals?deal=${dealId}` },
    rank_reason: "Lease contingency expires soon",
    due_on: "2026-12-03",
  };
  assert.deepEqual(rankedFacts({ ...baseRow, kind: "critical_date" }, today), [
    { label: "Why now", value: "Lease contingency expires soon" },
    { label: "Date", value: "Dec 3" },
  ]);
  assert.deepEqual(rankedFacts({ ...baseRow, kind: "follow_up" }, today), [
    { label: "Why now", value: "Lease contingency expires soon" },
    { label: "Due", value: "Dec 3" },
  ]);
});

test("glanceFacts skips duplicate next-step text case-insensitively and clamps Last contact", () => {
  const glance: DealGlance = {
    stage: "Touring",
    next: { text: "  confirm the sample showing ", due: "2026-12-04" },
    last: { text: "Reviewed tour feedback", day: "2026-11-29" },
  };
  assert.deepEqual(glanceFacts(glance, "Confirm the sample showing", today), [
    { label: "Stage", value: "Touring" },
    { label: "Last contact", value: "Reviewed tour feedback (recorded yesterday)", clamp: true },
  ]);

  const distinct = glanceFacts(
    { ...glance, next: { text: "Send LOI redline", due: "2026-12-04" } },
    "Confirm the sample showing",
    today,
  );
  assert.deepEqual(distinct[1], { label: "Next step", value: "Send LOI redline · Dec 4" });
});

test("moveDealId, moveRecord, and focusedRecord handle filing and draft review objectives", () => {
  assert.equal(moveDealId(makeQuietMove()), null);
  assert.equal(
    moveDealId({
      kind: "date",
      id: "date:1",
      title: "LOI expiry",
      record: "Example Dental",
      category: "Date",
      status: undefined,
      filter: "tasks",
      group: "This week",
      due: "Dec 3",
      date: { id: "d1", dealId, dealName: "Example Dental", kind: "LOI expiry", day: "2026-12-03" },
    }),
    dealId,
  );

  const reviewItem = makeItem({
    item_id: "reply_draft:draft-1",
    source_type: "email_proposal",
    source_id: "draft-1",
    action_id: null,
    action_version: null,
    deal_id: null,
    open_url: null,
    kind_label: "Reply draft",
    reply_draft_id: "draft-1",
    reply_draft_status: "pending",
    display_deal: { id: displayDealId, name: "Harbor Suite" },
  });
  const reviewMove = makeItemMove(reviewItem, { record: "Harbor Suite" });
  assert.equal(moveDealId(reviewMove), displayDealId);

  const plainMove = makeItemMove(
    makeItem({
      deal_id: null,
      open_url: null,
      source_type: "email_proposal",
      action_id: null,
      action_version: null,
      kind_label: "Reply draft",
      reply_draft_id: "draft-1",
      reply_draft_status: "pending",
    }),
  );
  const baseMoveRec = moveRecord(plainMove, today, plainMove.record, recordRoutes);
  assert.ok(baseMoveRec.facts.length > 0);
  assert.equal(baseMoveRec.openHref, undefined);

  const filingObjective: CardObjective = {
    kind: "filing",
    id: "prop-42",
    category: "filing",
    label: "File broker email",
    emailId: "email-1",
    vendorOnly: false,
    activityId: "act-1",
    revision: "rev-1",
  };
  assert.deepEqual(focusedRecord(reviewMove, today, undefined, filingObjective, recordRoutes), {
    facts: [],
    openHref: "/inbox/card/suggestion:prop-42?exact=1",
  });

  const draftObjective: CardObjective = {
    kind: "draft",
    id: "draft-1",
    version: 1,
    label: reviewItem.title,
    category: "reply_draft",
  };
  const draftFocus = focusedRecord(
    makeItemMove(
      makeItem({
        item_id: "reply_draft:draft-1",
        source_type: "email_proposal",
        source_id: "draft-1",
        action_id: null,
        action_version: null,
        deal_id: null,
        open_url: null,
        kind_label: "Reply draft",
        reply_draft_id: "draft-1",
        reply_draft_status: "pending",
      }),
    ),
    today,
    { stage: "Negotiation", next: null, last: null },
    draftObjective,
    recordRoutes,
  );
  assert.deepEqual(draftFocus, {
    facts: [],
    openHref: "/inbox/card/reply_draft%3Adraft-1",
  });
});
