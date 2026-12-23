import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { transformSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { HomeContact, HomeQuietFollowUp } from "../../../../shared/home.ts";
import { meetingPrep } from "../../../test/fixtures/home-meeting-prep.ts";
import { homeReminder } from "../../../test/fixtures/home-reminder.ts";

const uiSource = new URL("../", import.meta.url).href;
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
const { rankedRow } = await import("./doc-work-client.ts");
const { askResultUrl, parseEngineDashboardCard } = await import("./inbox.tsx");
const { cardObjectives, cardDropTarget, decisionCount, retireCardDrop, selectObjective } = await import(
  "./card-triage.ts"
);
const { queueCount } = await import("./dashboard-read.ts");
const {
  decisionQueue,
  groupDeskRows,
  groupQueueMoves,
  leadMove,
  moveGroups,
  moveMatches,
  moveSummary,
  nextMemberInGroup,
  paneHeader,
  queueMoves,
  subtractHomeNotes,
} = await import("./move-queue.ts");
const { dashboardCards } = await import("./sections.tsx");
const { OutreachDraft } = await import("./outreach-draft.tsx");
test.after(() => hook.deregister());

const today = "2026-12-13";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const deal = { id: uuid(90), name: "Example Dental Lease" };
const card = (fields: Record<string, unknown>) => parseEngineDashboardCard({ ...homeReminder, ...fields }, {});
const step = (n: number, fields: Record<string, unknown> = {}) =>
  card({
    item_id: `next_action:${uuid(n)}`,
    card_id: `next_action:${uuid(n)}`,
    source_id: uuid(n),
    action_id: uuid(n),
    merged_source_ids: [uuid(n)],
    due_on: today,
    ...fields,
  });
const review = (n: number, fields: Record<string, unknown>) =>
  card({
    item_id: `suggestion:${uuid(n)}`,
    card_id: `email:${n}`,
    source_type: "email_proposal",
    source_id: uuid(n),
    kind_label: "Suggestion",
    action_id: null,
    action_version: null,
    deal_id: null,
    due_on: null,
    open_url: null,
    merged_source_ids: [uuid(n)],
    primary_action: "Choose deal",
    why: "Pat Example sent the lease.",
    suggestions: [{ id: uuid(n), kind: "possible_new_deal" }],
    ...fields,
  });
const quiet = (fields: Partial<HomeQuietFollowUp>): HomeQuietFollowUp => ({
  subject_type: "vendor",
  subject_id: "sample-vendor",
  party_id: uuid(80),
  name: "Example Surveyors",
  owner: "joe",
  last_contact_on: null,
  last_contact_kind: null,
  last_contact_summary: null,
  days_overdue: 4,
  due_on: "2026-12-09",
  open_url: "/relationships?node=party:sample",
  ...fields,
});

test("Home clearance preserves the saved draft beside another email and exact revisions of copies", () => {
  const proposal = uuid(93);
  const activity = uuid(94);
  const draft = review(91, {
    item_id: `reply_draft:${uuid(91)}`,
    source_version: "3",
    base_version: "3:0:inbox",
    reply_draft_id: uuid(91),
    reply_draft_status: "pending",
    suggestions: [
      { id: uuid(92), kind: "next_step", routing_revision: "first" },
      { id: proposal, kind: "next_step", activity_id: activity, activity_kind: "email", routing_revision: "second" },
    ],
  });
  const first = step(1);
  const sibling = step(2);
  const copies = [first, sibling].map((row) => ({
    item_id: row.item_id,
    action_id: row.source_id,
    action_version: 1,
    base_version: row.base_version,
    record_name: row.context_label,
  }));
  const projected = subtractHomeNotes(
    {
      reminders: [step(1, { covers: copies, merged_source_ids: copies.map((copy) => copy.action_id) })],
      inbox: [draft],
      waiting: [],
    },
    [
      { kind: "step", item_id: first.item_id, base_version: first.base_version },
      { kind: "step", item_id: sibling.item_id, base_version: "older" },
      {
        kind: "proposal",
        item_id: draft.item_id,
        base_version: draft.base_version,
        proposal_id: proposal,
        activity_id: activity,
        routing_revision: "second",
      },
    ],
  );
  assert.deepEqual(
    projected.reminders.map((row) => row.item_id),
    [sibling.item_id],
  );
  assert.deepEqual(
    projected.inbox.flatMap(cardObjectives).map(({ id }) => id),
    [uuid(91), uuid(92)],
  );
});

test("Home clearance of a date and a quiet contact expires when either source changes", () => {
  const date = { id: uuid(81), dealId: deal.id, dealName: deal.name, kind: "Notice deadline", day: today };
  const vendor = quiet({ subject_id: uuid(82) });
  const cleared = [
    { kind: "date", id: date.id, deal_id: date.dealId, due_on: date.day },
    {
      kind: "quiet",
      subject_type: "vendor",
      subject_id: vendor.subject_id,
      party_id: vendor.party_id,
      due_on: vendor.due_on,
      last_contact_on: vendor.last_contact_on,
    },
  ] as const;
  const tiles = { reminders: [], inbox: [], waiting: [] };
  const projected = (dates: [typeof date], quiets: [typeof vendor]) =>
    queueMoves(tiles, dates, [], quiets, today, "Joe", [], [], [], undefined, cleared);
  assert.deepEqual(projected([date], [vendor]), []);
  assert.deepEqual(
    projected([{ ...date, day: "2026-12-15" }], [{ ...vendor, last_contact_on: today }]).map(({ kind }) => kind),
    ["quiet", "date"],
  );
});
const moves = (
  tiles: Partial<Record<"reminders" | "inbox" | "waiting", ReturnType<typeof card>[]>>,
  quiets: HomeQuietFollowUp[] = [],
) =>
  queueMoves(
    { reminders: tiles.reminders ?? [], inbox: tiles.inbox ?? [], waiting: tiles.waiting ?? [] },
    [],
    [],
    quiets,
    today,
    "Dell",
  );

test("Home is one feed: snoozed and held work stays off it, while work in motion and nudges join it", () => {
  const snoozed = step(2, { section: "snoozed", disposition: "snoozed", snoozed_until: "2026-12-20T15:00:00Z" });
  const held = step(3, { section: "held", hold_until: "2026-12-20T15:00:00Z" });
  const sending = step(4, { section: "working" });
  const feed = moves({ reminders: [step(1)], waiting: [snoozed, held, sending] }, [
    quiet({}),
    quiet({ subject_type: "lead", subject_id: "sample-lead", name: "Example Lead" }),
  ]);
  assert.deepEqual(moveGroups, ["Overdue", "Today", "This week"]);
  assert.deepEqual(
    feed.map(({ id, group }) => [id, group]),
    [
      [`next_action:${uuid(1)}`, "Today"],
      [`next_action:${uuid(4)}`, "Today"],
      ["quiet:vendor:sample-vendor", "Today"],
      ["quiet:lead:sample-lead", "Today"],
    ],
  );
  assert.equal(feed[1]?.status, "hold");

  // A snooze that has come due returns once, wherever the card was read.
  const returned = step(2);
  const once = moves({ reminders: [returned], waiting: [] });
  assert.equal(once.filter(({ id }) => id === `next_action:${uuid(2)}`).length, 1);
  const rebuilt = dashboardCards([snoozed], today);
  assert.deepEqual(moves(rebuilt), [], "a reconstructed feed keeps the snooze off Home too");
});

test("Each move leads with its domain and adds the waiting action", () => {
  const vendorDraft = card({
    item_id: `reply_draft:${uuid(10)}`,
    card_id: "email:10",
    source_type: "email_proposal",
    source_id: uuid(10),
    kind_label: "Reply draft",
    action_id: null,
    action_version: null,
    deal_id: null,
    open_url: null,
    reply_draft_id: uuid(10),
    reply_draft_status: "pending",
    primary_action: "Review reply",
    merged_source_ids: [uuid(10)],
    display_deal: deal,
  });
  const filedFiling = review(11, {
    display_deal: deal,
    fallback_reply_draft: { id: uuid(12), version: "2", status: "failed", failure_reason: "attachment_missing" },
  });
  const unresolvedFiling = review(13, {});
  const lead = review(14, { suggestions: [{ id: uuid(14), kind: "email_lead" }], primary_action: "Review lead" });
  const callFollowUp = step(15, { source_type: "capture_post_call_action", kind_label: "Call follow-up" });
  const partyTask = step(16, { deal_id: null, display_deal: deal, context_label: "Example Practice" });
  const feed = moves(
    { reminders: [callFollowUp, partyTask], inbox: [vendorDraft, filedFiling, unresolvedFiling, lead] },
    [
      quiet({ subject_id: "cold" }),
      quiet({ subject_id: "touched", last_contact_on: "2026-08-01" }),
      quiet({ subject_id: "established", established: true }),
    ],
  );
  const byId = new Map(feed.map((move) => [move.id, move]));
  assert.deepEqual(
    feed.map(({ id, category }) => [id, category]),
    [
      [`next_action:${uuid(15)}`, "Deal · Call follow-up"],
      [`next_action:${uuid(16)}`, "Deal"],
      ["email:10", "Deal · Draft ready"],
      ["email:11", "Deal · File email"],
      ["email:13", "Email · File email"],
      ["email:14", "Lead · Review"],
      ["quiet:vendor:cold", "Vendor Outreach"],
      ["quiet:vendor:touched", "Vendor Nurture"],
      ["quiet:vendor:established", "Vendor Nurture"],
    ],
  );
  const draft = byId.get("email:10");
  assert.ok(draft?.kind === "item");
  assert.equal(draft.item.deal_id, null, "the reply still saves against the original draft");
  assert.equal("reply_draft_id" in draft.item && draft.item.reply_draft_id, uuid(10));
  assert.equal(byId.get("email:11")?.status, "danger", "the failed reply stays visible on its filing card");
});

const passedKinds = [
  "Lease commencement",
  "Rent start",
  "Lease end",
  "LOI expiry",
  "Option notice",
  "Due diligence",
] as const;

test("A passed critical date has simply passed: it leaves Home while upcoming dates and late steps stay", () => {
  const lateStep = step(24, { due_on: "2026-12-10", days_late: 3 });
  const feed = queueMoves(
    { reminders: [lateStep], inbox: [], waiting: [] },
    [
      ...passedKinds.map((kind, n) => ({
        id: `passed-${n}`,
        dealId: deal.id,
        dealName: deal.name,
        kind,
        day: "2026-12-10",
      })),
      { id: "today", dealId: deal.id, dealName: deal.name, kind: "Rent start", day: today },
      { id: "soon", dealId: deal.id, dealName: deal.name, kind: "Lease end", day: "2026-12-15" },
    ],
    [],
    [],
    today,
    "Dell",
  );
  assert.deepEqual(
    feed.map(({ id, group, due, status }) => [id, group, due, status]),
    [
      [lateStep.card_id, "Overdue", "3 days late", undefined],
      ["date:today", "Today", "Today", "warn"],
      ["date:soon", "This week", "Tue", "warn"],
    ],
  );
});

test("The lead comes from the earliest actionable group and favors the most days late", () => {
  const lessLate = step(25, { due_on: "2026-12-12", days_late: 1, estimated_fee: 90_000 });
  const mostLate = step(26, { due_on: "2026-12-08", days_late: 5 });
  const feed = queueMoves(
    { reminders: [lessLate, mostLate, step(27, { estimated_fee: 100_000 })], inbox: [], waiting: [] },
    [{ id: "late", dealId: deal.id, dealName: deal.name, kind: "Option notice", day: "2026-12-10" }],
    [],
    [],
    today,
    "Dell",
  );
  const order = feed.map(({ id }) => id);
  assert.deepEqual(leadMove(feed, today), {
    move: feed.find(({ id }) => id === mostLate.card_id),
    reason: { kind: "overdue", days: 5 },
  });
  assert.deepEqual(
    feed.map(({ id }) => id),
    order,
  );

  const next = leadMove(
    feed.filter(({ id }) => id !== mostLate.card_id),
    today,
  );
  assert.equal(next?.move.id, lessLate.card_id, "a passed date never outranks a late step");
  assert.deepEqual(next?.reason, { kind: "overdue", days: 1 });
});

test("The nearest Central meeting prep today takes priority over a later prep, a date, and a fee", () => {
  const noon = { ...meetingPrep, meeting_id: "noon", day_label: "Today", start_at: "2026-12-13T18:00:00Z" };
  const earlier = { ...noon, meeting_id: "morning", start_at: "2026-12-13T16:30:00Z" };
  const priorDay = { ...noon, meeting_id: "yesterday", start_at: "2026-12-13T04:00:00Z" };
  const feed = queueMoves(
    { reminders: [step(28, { estimated_fee: 100_000 })], inbox: [], waiting: [] },
    [{ id: "today", dealId: deal.id, dealName: deal.name, kind: "Option notice", day: today }],
    [],
    [],
    today,
    "Dell",
    [noon, earlier, priorDay],
  );
  const lead = leadMove(feed, today);
  assert.equal(lead?.move.id, `prep:morning:${earlier.deal_id}`);
  assert.deepEqual(lead?.reason, { kind: "prep", start: earlier.start_at });
  const dated = leadMove(
    feed.filter(({ kind }) => kind !== "prep"),
    today,
  );
  assert.equal(dated?.move.id, "date:today");
  assert.deepEqual(dated?.reason, { kind: "date" });
});

test("The lead skips work in motion and chooses fees within its group before falling back to queue order", () => {
  const first = step(29, { estimated_fee: null });
  const smaller = step(30, { estimated_fee: 18_400 });
  const larger = step(31, { estimated_fee: 54_200 });
  const tied = step(32, { estimated_fee: 54_200 });
  const later = step(33, { due_on: "2026-12-14", estimated_fee: 90_000 });
  const sending = step(34, { tile: "waiting", section: "working", estimated_fee: 62_400 });
  const feeFeed = moves({ reminders: [first, smaller, larger, tied, later], waiting: [sending] });
  const lead = leadMove(feeFeed, today);
  assert.equal(lead?.move.id, larger.card_id);
  assert.deepEqual(lead?.reason, { kind: "fee" });

  const noFee = moves({ reminders: [first, step(35)], waiting: [sending] });
  assert.deepEqual(leadMove(noFee, today), { move: noFee[0], reason: { kind: "queue" } });
  const nextGroup = leadMove(moves({ reminders: [later], waiting: [sending] }), today);
  assert.equal(nextGroup?.move.id, later.card_id);
  assert.equal(leadMove(moves({ waiting: [sending] }), today), null);
  assert.equal(leadMove([], today), null);
});

test("A contact pane's header names the record the row title describes", () => {
  const contact: HomeContact = {
    name: "Pat Example",
    kind: "person",
    company: "Example Surveyors",
    vertical: null,
    location: "Tampa, FL",
    email: null,
  };
  const [nudge] = moves({}, [quiet({ contact })]);
  assert.ok(nudge);
  assert.equal(nudge.record, null);
  assert.equal(nudge.title, "Pat Example · Example Surveyors · Tampa, FL");
  assert.equal(paneHeader(nudge), "Example Surveyors");
});

test("A tile says what to do when its title only names the contact or restates the step", () => {
  const contact: HomeContact = {
    name: "Pat Example",
    kind: "person",
    company: "Example Lending",
    vertical: null,
    location: null,
    email: null,
  };
  const why = "First contact with the sample lending desk. They hear about new practices early.";
  const vendor = {
    ...step(1, { title: "Review the next action", deal_id: null }),
    taskCategory: "Vendor Hunt" as const,
    taskWhy: why,
  };
  const lead = {
    ...step(2, { title: "Send the intro email", deal_id: null }),
    taskCategory: "Vendor Nurture" as const,
    contact,
  };
  const queued = moves({ reminders: [vendor, lead] }, [
    quiet({}),
    quiet({ subject_id: "sample-vendor-2", last_contact_on: "2026-11-01" }),
  ]);
  assert.equal(queued[1]?.title, "Pat Example · Example Lending");
  assert.deepEqual(queued.map(moveSummary), [
    "First contact with the sample lending desk.",
    "Send the intro email",
    "Make first contact. No touch is on record yet.",
    "Check in. The usual check-in date has passed.",
  ]);
  const [vendorMove] = queued;
  assert.ok(vendorMove?.kind === "item");
  assert.equal(moveSummary({ ...vendorMove, title: "First contact" }), null);
  assert.equal(moveSummary({ ...vendorMove, item: { ...vendorMove.item, deal_id: deal.id } }), null);
});

test("An outreach draft says what a contact does without calling a job title a field of work", () => {
  const person: HomeContact = {
    name: "Pat Example",
    kind: "person",
    company: "Example Dental",
    title: "Office Manager",
    vertical: null,
    location: null,
    email: null,
  };
  const message = (contact: HomeContact) => {
    const [move] = moves({}, [quiet({ contact, last_contact_on: "2026-08-01" })]);
    assert.ok(move);
    return renderToStaticMarkup(createElement(OutreachDraft, { move, actor: "joe" }));
  };
  assert.match(message(person), /your work as Office Manager at Example Dental\./);
  assert.match(message({ ...person, company: null }), /your work as Office Manager\./);
  assert.match(message({ ...person, title: null }), /your work at Example Dental\./);
  assert.match(message({ ...person, vertical: "Orthodontics" }), /your work in Orthodontics at Example Dental\./);
  for (const contact of [person, { ...person, company: null }])
    assert.doesNotMatch(message(contact), /your work in Office Manager/);
});

test("Work tied to an active deal leads with Deal and keeps where it came from as the subtag", () => {
  const asked = (n: number, target: { kind: "deal" | "lead"; id: string }) => {
    const source = { kind: "note", activity_id: uuid(n + 1) } as const;
    const open_url = askResultUrl(target, source);
    return card({
      item_id: `partner_ask:${uuid(n)}`,
      card_id: `partner_ask:${uuid(n)}`,
      kind: "partner_ask",
      source_type: "notification",
      source_id: uuid(n),
      action_id: null,
      action_version: null,
      deal_id: null,
      kind_label: "Update",
      open_url,
      merged_source_ids: [uuid(n)],
      partner_ask: {
        id: uuid(n),
        author_id: uuid(2),
        recipient_id: uuid(1),
        target,
        source,
        first_read_at: null,
        resolution: null,
        destination: { target, activity_id: source.activity_id, open_url },
      },
    });
  };
  const ask = asked(20, { kind: "deal", id: deal.id });
  const askWithoutDeal = asked(21, { kind: "lead", id: uuid(81) });
  const draftBesideStep = card({
    item_id: `reply_draft:${uuid(22)}`,
    card_id: "email:22",
    source_type: "email_proposal",
    source_id: uuid(22),
    kind_label: "Reply draft",
    action_id: null,
    action_version: null,
    deal_id: null,
    open_url: null,
    reply_draft_id: uuid(22),
    reply_draft_status: "pending",
    primary_action: "Review reply",
    merged_source_ids: [uuid(22), uuid(23)],
    suggestions: [{ id: uuid(23), kind: "next_step" }],
    display_deal: deal,
  });
  const feed = queueMoves(
    { reminders: [], inbox: [ask, askWithoutDeal, draftBesideStep], waiting: [] },
    [{ id: "notice", dealId: deal.id, dealName: deal.name, kind: "Option notice", day: today }],
    [],
    [],
    today,
    "Dell",
    [meetingPrep],
  );
  const categories = new Map(feed.map((move) => [move.id, move.category]));
  assert.equal(categories.get(`partner_ask:${uuid(20)}`), "Deal · From Dell");
  assert.equal(categories.get(`partner_ask:${uuid(21)}`), "From Dell");
  assert.equal(categories.get("email:22"), "Deal · Draft ready");
  assert.equal(categories.get("date:notice"), "Deal · Dates");
  assert.equal(categories.get(`prep:${meetingPrep.meeting_id}:${meetingPrep.deal_id}`), "Deal · Prep");
  const draft = feed.find((move) => move.id === "email:22");
  assert.ok(draft?.kind === "item");
  assert.equal(draft.item.deal_id, null, "the reply still saves against its own draft");
});

test("Home names each deal follow-up without counting weekly review or changing the order", async () => {
  const { B1 } = await import("../../../../shared/doc-deal-decisions.ts");
  const { decisionQueue, moveCount } = await import("./move-queue.ts");
  const stalled = {
    ...B1,
    key: `stalled:${deal.id}`,
    deal_id: deal.id,
    source: { kind: "stalled" as const, event: "Call", last_day: "2026-11-06" },
    reason: "Stalled",
    due_on: today,
    evidence: [{ label: "Earlier name", href: "/deals" }],
  };
  const tiles = { reminders: [], inbox: [], waiting: [] };
  for (const [name, evidence, expected] of [
    [deal.name, stalled.evidence, deal.name],
    [" ", stalled.evidence, "Earlier name"],
    ["", [], "Call on 2026-11-06"],
  ] as const) {
    const { decisions } = decisionQueue(tiles, {
      decisions: [
        { ...stalled, deal_name: name, evidence: [...evidence] },
        { ...B1, deal_name: "Sample move" },
      ],
      handled: [],
      withdrawn: [],
    });
    const rows = queueMoves(tiles, [], [], [], today, "Joe", [], [], decisions, today);
    assert.deepEqual(
      rows.map((row) => row.title),
      [`Stalled · ${expected}`, "Weekly opportunities", "Awaiting broker · Sample move"],
    );
    assert.equal(moveCount(rows), 2);
  }
});

test("exact deal coverage removes only matching members and gives a shared reply to the inbound decision", async () => {
  const { D2, B1 } = await import("../../../../shared/doc-deal-decisions.ts");
  const { decisionQueue, outstandingDecisions } = await import("./move-queue.ts");
  const reply = { kind: "reply" as const, id: uuid(20), version: 2 };
  const first = { kind: "proposal" as const, id: uuid(41), version: "15" };
  const inbound = { ...D2, covered: [reply, first] };
  const nudge = { ...B1, covered: [reply, { kind: "watch" as const, id: uuid(80), version: 1 }] };
  const item = review(41, {
    item_id: `reply_draft:${reply.id}`,
    source_version: "2",
    reply_draft_id: reply.id,
    reply_draft_status: "pending",
    filing_members: [
      { proposal_id: first.id, activity_id: uuid(1), version: "15", subject: "Covered email" },
      { proposal_id: uuid(42), activity_id: uuid(2), version: "16", subject: "Another email" },
    ],
    suggestions: [{ id: uuid(43), kind: "next_step" }],
  });
  const tiles = { reminders: [step(3)], inbox: [item], waiting: [] };
  const read = { decisions: [nudge, inbound, inbound], handled: [], withdrawn: [] };
  const grouped = decisionQueue(tiles, read);
  assert.equal(grouped.decisions.length, 1);
  assert.equal(grouped.decisions[0]?.decision.key, inbound.key);
  assert.deepEqual(
    grouped.decisions[0]?.nudges.map(({ key }) => key),
    [nudge.key],
  );
  assert.deepEqual([...grouped.coveredWatchIds], [uuid(80)]);
  assert.deepEqual(grouped.tiles.reminders, tiles.reminders);
  assert.equal(outstandingDecisions(grouped.tiles.inbox), 2);
  assert.equal(grouped.tiles.inbox[0]?.title, "Another email");
  assert.equal(grouped.stale, false);
  const visible = queueMoves(grouped.tiles, [], [], [], today, "Joe", [], [], grouped.decisions, undefined, [
    { kind: "decision", key: inbound.key, digest: inbound.digest },
  ]);
  assert.deepEqual(
    visible.filter((move) => move.kind === "decision").map((move) => move.id),
    [nudge.key],
  );

  const stale = decisionQueue(tiles, {
    ...read,
    decisions: [{ ...inbound, covered: [{ ...reply, version: 1 }, first] }],
  });
  assert.equal(stale.stale, true);
  assert.deepEqual(stale.tiles.inbox, tiles.inbox);
  assert.equal(stale.decisions.length, 0);
  assert.deepEqual(decisionQueue(tiles, null).tiles, tiles);
});

test("an unversioned group or an unknown delivery stays visible", async () => {
  const { D2 } = await import("../../../../shared/doc-deal-decisions.ts");
  const { decisionQueue, moveCount } = await import("./move-queue.ts");
  const unresolved = review(41, {
    filing_members: [{ proposal_id: uuid(41), activity_id: uuid(1), subject: "Check filing" }],
  });
  const pendingSend = review(20, {
    item_id: `reply_draft:${uuid(20)}`,
    source_version: "2",
    reply_draft_id: uuid(20),
    reply_draft_status: "failed",
    failure_reason: "unconfirmed_after_dispatch",
    section: "working",
    dashboard_tile: "waiting",
  });
  const normal = { reminders: [step(1)], inbox: [unresolved], waiting: [pendingSend] };
  const unverified = { ...D2, covered: [{ kind: "proposal" as const, id: uuid(41), version: "42" }] };
  const sameReply = { ...D2, key: "another-deal", covered: [{ kind: "reply" as const, id: uuid(20), version: 2 }] };
  const result = decisionQueue(normal, { decisions: [unverified, sameReply], handled: [], withdrawn: [] });
  assert.equal(result.stale, true);
  assert.deepEqual(result.tiles, normal);
  const visible = queueMoves(result.tiles, [], [], [], today, "Dell", [], [], result.decisions);
  assert.equal(moveCount(visible), 4);
  assert.deepEqual(
    result.decisions.map(({ decision }) => decision.key),
    [sameReply.key],
  );
});

test("Weekly opportunities stays in Today under All and Tasks through empty and populated reads", async () => {
  const { moveMatches } = await import("./move-queue.ts");
  const { dashboardWeek } = await import("./dashboard-read.ts");
  assert.equal(dashboardWeek("2026-12-13"), "2026-12-07");
  assert.equal(dashboardWeek("2026-12-14"), "2026-12-14");
  for (const reminders of [[step(1)], []]) {
    const moves = queueMoves(
      { reminders, inbox: [], waiting: [] },
      [],
      [],
      [],
      today,
      "Dell",
      [],
      [],
      [],
      dashboardWeek(today),
    );
    const weekly = moves.filter(({ kind }) => kind === "weekly_review");
    assert.equal(weekly.length, 1);
    const [move] = weekly;
    assert.ok(move);
    assert.equal(move.id, "weekly-opportunities:2026-12-07");
    assert.equal(move.group, "Today");
    assert.equal(moveMatches(move, "all"), true);
    assert.equal(moveMatches(move, "tasks"), true);
    assert.equal(moveMatches(move, "email"), false);
  }
});

test("Use exact member IDs and routing revisions after subtracting a privately covered draft", () => {
  const email = uuid(60);
  const draft = uuid(61);
  const step = uuid(62);
  const filing = uuid(63);
  const raw = {
    ...review(62, {}),
    item_id: `reply_draft:${draft}`,
    source_id: draft,
    source_version: "3",
    base_version: "3:0:inbox",
    section: "inbox",
    disposition: "inbox",
    card_id: `email:${email}`,
    reply_draft_id: draft,
    reply_draft_status: "pending",
    home_proposal_drop: true,
    suggestions: [{ id: step, kind: "next_step", activity_id: email, activity_kind: "email", routing_revision: "12" }],
    filing_members: [
      {
        proposal_id: filing,
        activity_id: uuid(64),
        kind: "file_to_deal",
        routing_revision: "13",
        subject: "Older lease",
      },
    ],
  } as const;
  const item = parseEngineDashboardCard(raw, { home_proposal_drop: true });
  const objectives = cardObjectives(item);
  assert.equal(decisionCount(objectives), "1 draft + 1 suggestion + 1 filing decision");
  assert.equal(selectObjective(objectives, uuid(900), filing)?.id, filing);
  assert.equal(selectObjective(objectives, uuid(900))?.id, draft);

  const { tiles } = decisionQueue(
    { inbox: [item], reminders: [], waiting: [] },
    {
      decisions: [],
      withdrawn: [{ kind: "reply", id: draft, revision: 3 }],
      handled: [],
    },
  );
  const visible = tiles.inbox[0];
  assert.ok(visible);
  assert.deepEqual(
    cardObjectives(visible).map(({ id }) => id),
    [step, filing],
  );
  const target = cardDropTarget(visible);
  assert.deepEqual(target, {
    card_id: `email:${email}`,
    item_id: `suggestion:${filing}`,
    base_version: "3:0:inbox",
    draft: null,
    proposals: [
      { id: step, activity_id: email, routing_revision: "12" },
      { id: filing, activity_id: uuid(64), routing_revision: "13" },
    ],
  });
  assert.ok(target);
  const late = {
    ...visible,
    suggestions: [
      ...raw.suggestions,
      {
        id: uuid(65),
        kind: "next_step",
        activity_id: email,
        routing_revision: "14",
      },
    ],
  };
  const remaining = retireCardDrop(late, target);
  assert.ok(remaining);
  assert.deepEqual(
    cardObjectives(remaining).map(({ id }) => id),
    [uuid(65)],
  );
  const newer = { ...late, base_version: "4:0:inbox" };
  assert.equal(retireCardDrop(newer, target), newer);
});

test("groupQueueMoves collapses mixed items for the same deal into one row in the highest-urgency bucket", async () => {
  const { B1 } = await import("../../../../shared/doc-deal-decisions.ts");
  const dealA = { id: uuid(201), name: "Oak Ridge Dental" };
  const dealB = { id: uuid(202), name: "Cedar Park Vet" };

  const overdueStep = step(101, {
    deal_id: dealA.id,
    context_label: dealA.name,
    title: "Send counteroffer",
    due_on: "2026-12-10",
    days_late: 3,
  });
  const todayEmail = review(102, {
    item_id: `reply_draft:${uuid(102)}`,
    card_id: "email:102",
    kind_label: "Reply draft",
    reply_draft_id: uuid(102),
    reply_draft_status: "pending",
    title: "Reply to broker on TI",
    context_label: dealA.name,
    display_deal: dealA,
  });
  const weekDate = { id: uuid(103), dealId: dealA.id, dealName: dealA.name, kind: "LOI expiry", day: "2026-12-16" };
  const prep = { ...meetingPrep, meeting_id: "prep-a", deal_id: dealA.id, deal_name: dealA.name };
  const decision = {
    decision: { ...B1, key: `nudge:${dealA.id}`, deal_id: dealA.id, deal_name: dealA.name, due_on: "2026-12-15" },
    nudges: [],
    record: dealA.name,
  };
  const singletonStep = step(104, {
    deal_id: dealB.id,
    context_label: dealB.name,
    title: "Confirm tour time",
    due_on: today,
  });

  const all = queueMoves(
    { reminders: [overdueStep, singletonStep], inbox: [todayEmail], waiting: [] },
    [weekDate],
    [],
    [quiet({ subject_id: "solo-vendor" })],
    today,
    "Dell",
    [prep],
    [],
    [decision],
    "2026-12-07",
  );

  const grouped = groupQueueMoves(all);
  const dealAGroup = grouped.find((g) => g.key === `deal:${dealA.id}`);
  assert.ok(dealAGroup);
  assert.equal(dealAGroup.kind, "deal");
  assert.equal(dealAGroup.label, dealA.name);
  assert.equal(dealAGroup.group, "Overdue");
  assert.equal(dealAGroup.primary.id, overdueStep.card_id);
  assert.equal(dealAGroup.moves.length, 5);
  assert.equal(grouped[0]?.key, `deal:${dealA.id}`, "highest-urgency bucket places Deal A first");

  const dealBGroup = grouped.find((g) => g.key === `deal:${dealB.id}`);
  assert.ok(dealBGroup);
  assert.equal(dealBGroup.moves.length, 1);

  const quietGroup = grouped.find((g) => g.primary.kind === "quiet");
  assert.ok(quietGroup);
  assert.equal(quietGroup.kind, "single");
  assert.equal(quietGroup.moves.length, 1);

  const weeklyGroup = grouped.find((g) => g.primary.kind === "weekly_review");
  assert.ok(weeklyGroup);
  assert.equal(weeklyGroup.kind, "single");
  assert.equal(weeklyGroup.moves.length, 1);

  // Filter-scoped grouping: Email only includes email moves; Tasks excludes email moves.
  const emailGrouped = groupQueueMoves(all.filter((move) => moveMatches(move, "email")));
  assert.equal(emailGrouped.length, 1);
  assert.equal(emailGrouped[0]?.key, `deal:${dealA.id}`);
  assert.equal(emailGrouped[0]?.group, "Today");
  assert.equal(emailGrouped[0]?.moves.length, 1);

  const taskGrouped = groupQueueMoves(all.filter((move) => moveMatches(move, "tasks")));
  const taskDealA = taskGrouped.find((g) => g.key === `deal:${dealA.id}`);
  assert.ok(taskDealA);
  assert.equal(taskDealA.moves.length, 4);
  assert.equal(taskDealA.group, "Overdue");

  // Unranked fallback wraps moves into DeskRows; queueCount matches groupQueueMoves excluding weekly_review.
  const wrapped = all.map((move) => ({ id: move.id, kind: "move" as const, move }));
  const visibleGroups = (groups: typeof grouped) => groups.filter((g) => g.primary.kind !== "weekly_review").length;
  assert.equal(queueCount(wrapped, "all", 0, 0), visibleGroups(grouped));
  assert.equal(queueCount(wrapped, "email", 0, 0), visibleGroups(emailGrouped));
  assert.equal(queueCount(wrapped, "tasks", 0, 0), visibleGroups(taskGrouped));
});

test("groupQueueMoves groups unlinked emails only when both normalized sender and subject match", () => {
  const diffSenderA = review(110, {
    title: "Question from Alice",
    source_activity: {
      kind: "email",
      id: uuid(510),
      sender: "a@example.test",
      sender_name: "Alice Example",
      subject: "Quick question",
    },
  });
  const diffSenderB = review(111, {
    title: "Question from Bob",
    source_activity: {
      kind: "email",
      id: uuid(511),
      sender: "b@example.test",
      sender_name: "Bob Example",
      subject: "Re: Quick question",
    },
  });
  const sameSenderA = review(112, {
    title: "Lease comments",
    source_activity: {
      kind: "email",
      id: uuid(512),
      sender: "Alice Example <a@example.test>",
      subject: "Re: Fwd: Harbor Plaza Lease",
    },
  });
  const sameSenderB = review(113, {
    title: "More lease comments",
    source_activity: {
      kind: "email",
      id: uuid(513),
      sender: "A@example.test",
      subject: "Harbor Plaza Lease",
    },
  });
  const noSenderA = review(114, {
    title: "Subject only A",
    source_activity: { kind: "email", id: uuid(514), subject: "Following up" },
  });
  const noSenderB = review(115, {
    title: "Subject only B",
    source_activity: { kind: "email", id: uuid(515), subject: "Re: Following up" },
  });
  const unrelatedA = review(116, { title: "Sample Sender · Floor plan" });
  const unrelatedB = review(117, { title: "Sample Sender · Floor plan" });

  const feed = moves({
    inbox: [diffSenderA, diffSenderB, sameSenderA, sameSenderB, noSenderA, noSenderB, unrelatedA, unrelatedB],
  });
  const grouped = groupQueueMoves(feed);
  assert.equal(grouped.length, 7);

  const sameSenderGroup = grouped.find((g) => g.moves.some((m) => m.id === "email:112"));
  assert.ok(sameSenderGroup);
  assert.equal(sameSenderGroup.kind, "thread");
  assert.equal(sameSenderGroup.label, "Harbor Plaza Lease");
  assert.deepEqual(
    sameSenderGroup.moves.map((m) => m.id),
    ["email:112", "email:113"],
  );

  // Different senders with the same subject, or emails missing a sender/subject, stay ungrouped singletons.
  for (const soloId of ["email:110", "email:111", "email:114", "email:115", "email:116", "email:117"]) {
    const group = grouped.find((g) => g.moves.some((m) => m.id === soloId));
    assert.ok(group, `expected singleton group for ${soloId}`);
    assert.equal(group.moves.length, 1, `expected ${soloId} to stay ungrouped`);
  }
});

test("groupDeskRows groups doc work only by real deal_id and never misgroups same-named deals by title", () => {
  const dealLease = { id: uuid(210), name: "Smile Dental" };
  const dealSale = { id: uuid(211), name: "Smile Dental" };
  const leaseStep = step(120, { deal_id: dealLease.id, context_label: dealLease.name, title: "Call landlord" });
  const saleStep = step(121, { deal_id: dealSale.id, context_label: dealSale.name, title: "Review PSA" });
  const leaseEmail = review(122, {
    title: "Broker email",
    context_label: dealLease.name,
    display_deal: dealLease,
  });
  const feed = moves({ reminders: [leaseStep, saleStep], inbox: [leaseEmail] });
  const [leaseStepMove, saleStepMove, leaseEmailMove] = feed;
  assert.ok(leaseStepMove && saleStepMove && leaseEmailMove);

  const weeklyDocWork = {
    id: `doc-work:${uuid(123)}`,
    kind: "doc_work" as const,
    work: {
      id: uuid(123),
      kind: "weekly_update",
      title: "Smile Dental · Client update",
      why_now: "Weekly call completed",
      version: "1",
      proposals: [],
      drafts: [],
      weekly_update: {
        call_id: uuid(301),
        update_id: uuid(302),
        deal_id: dealLease.id,
        deal_name: dealLease.name,
        conversation_id: uuid(303),
        turn_id: uuid(304),
        draft_version: 1,
        audience: "client" as const,
        role: "client" as const,
        recipient_name: "Dr. Example",
        address: "client@example.test",
        revision: 1,
      },
    },
    rank: {
      kind: "doc_work" as const,
      record: { ref: { id: uuid(123) }, label: "Smile Dental · Client update", href: "/" },
      rank_reason: "Weekly call",
    },
  };
  const unlinkedDocWorkA = {
    id: `doc-work:${uuid(124)}`,
    kind: "doc_work" as const,
    work: {
      id: uuid(124),
      kind: "deal_quiet",
      title: "Smile Dental: call landlord",
      why_now: "Quiet for 7 days",
      version: "1",
      proposals: [],
      drafts: [],
    },
    rank: {
      kind: "doc_work" as const,
      record: { ref: { id: uuid(124) }, label: "Smile Dental: call landlord", href: "/" },
      rank_reason: "Estimated fee $25,000",
    },
  };
  const unlinkedDocWorkB = {
    id: `doc-work:${uuid(125)}`,
    kind: "doc_work" as const,
    work: {
      id: uuid(125),
      kind: "deal_quiet",
      title: "Smile Dental - send LOI",
      why_now: "Quiet for 9 days",
      version: "1",
      proposals: [],
      drafts: [],
    },
    rank: {
      kind: "doc_work" as const,
      record: { ref: { id: uuid(125) }, label: "Smile Dental - send LOI", href: "/" },
      rank_reason: "Estimated fee $30,000",
    },
  };

  const deskRows = [
    { id: leaseStepMove.id, kind: "move" as const, move: leaseStepMove },
    weeklyDocWork,
    unlinkedDocWorkA,
    { id: saleStepMove.id, kind: "move" as const, move: saleStepMove },
    unlinkedDocWorkB,
    { id: leaseEmailMove.id, kind: "move" as const, move: leaseEmailMove },
  ];
  const grouped = groupDeskRows(deskRows);
  assert.equal(grouped.length, 4);

  const leaseGroup = grouped.find((g) => g.key === `deal:${dealLease.id}`);
  assert.ok(leaseGroup);
  assert.equal(leaseGroup.primary.id, leaseStepMove.id);
  assert.deepEqual(
    leaseGroup.rows.map((r) => r.id),
    [leaseStepMove.id, weeklyDocWork.id, leaseEmailMove.id],
  );

  const saleGroup = grouped.find((g) => g.key === `deal:${dealSale.id}`);
  assert.ok(saleGroup);
  assert.deepEqual(
    saleGroup.rows.map((r) => r.id),
    [saleStepMove.id],
  );

  for (const unlinked of [unlinkedDocWorkA, unlinkedDocWorkB]) {
    const group = grouped.find((g) => g.rows.some((r) => r.id === unlinked.id));
    assert.ok(group);
    assert.equal(group.kind, "single");
    assert.deepEqual(
      group.rows.map((r) => r.id),
      [unlinked.id],
    );
  }
});

test("groupDeskRows collapses repeated doc_work rows by ranked deal_id with other deal moves and separates distinct same-named deals", () => {
  const dealA = { id: uuid(220), name: "Harbor Dental" };
  const dealB = { id: uuid(221), name: "Harbor Dental" };
  const stepA = step(130, { deal_id: dealA.id, context_label: dealA.name, title: "Confirm rent schedule" });
  const [moveA] = moves({ reminders: [stepA] });
  assert.ok(moveA);

  const makeDocWork = (
    n: number,
    title: string,
    rankFields: { deal_id?: string | null; record_name?: string | null } = {},
  ) => ({
    id: `doc-work:${uuid(n)}`,
    kind: "doc_work" as const,
    work: {
      id: uuid(n),
      kind: "deal_quiet",
      title,
      why_now: "Quiet deal",
      version: "1",
      proposals: [],
      drafts: [],
    },
    rank: rankedRow.parse({
      kind: "doc_work",
      record: { ref: { id: uuid(n) }, label: title, href: "/" },
      rank_reason: "Estimated fee $20,000",
      ...rankFields,
    }),
  });

  const docA1 = makeDocWork(131, "Harbor Dental · Draft LOI", { deal_id: dealA.id, record_name: dealA.name });
  const docA2 = makeDocWork(132, "Harbor Dental · Check plans", { deal_id: dealA.id, record_name: dealA.name });
  const docB1 = makeDocWork(133, "Harbor Dental · Renewal note", { deal_id: dealB.id, record_name: dealB.name });
  const docB2 = makeDocWork(134, "Harbor Dental · Send terms", { deal_id: dealB.id, record_name: dealB.name });
  const docNull = makeDocWork(135, "Harbor Dental · Unlinked note", { deal_id: null, record_name: null });
  const docMissing = makeDocWork(136, "Harbor Dental · Party task");

  const grouped = groupDeskRows([
    docA1,
    docB1,
    { id: moveA.id, kind: "move" as const, move: moveA },
    docNull,
    docA2,
    docB2,
    docMissing,
  ]);
  assert.equal(grouped.length, 4);

  const groupA = grouped.find((g) => g.key === `deal:${dealA.id}`);
  assert.ok(groupA);
  assert.equal(groupA.kind, "deal");
  assert.equal(groupA.label, dealA.name);
  assert.deepEqual(
    groupA.rows.map((r) => r.id),
    [docA1.id, moveA.id, docA2.id],
  );

  const groupB = grouped.find((g) => g.key === `deal:${dealB.id}`);
  assert.ok(groupB);
  assert.equal(groupB.kind, "deal");
  assert.equal(groupB.label, dealB.name);
  assert.deepEqual(
    groupB.rows.map((r) => r.id),
    [docB1.id, docB2.id],
  );

  for (const unlinked of [docNull, docMissing]) {
    const solo = grouped.find((g) => g.rows.some((r) => r.id === unlinked.id));
    assert.ok(solo);
    assert.equal(solo.kind, "single");
    assert.deepEqual(
      solo.rows.map((r) => r.id),
      [unlinked.id],
    );
  }
});

test("nextMemberInGroup advances to the next remaining sibling, falls back backward or to first, and returns undefined when empty", () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.equal(nextMemberInGroup(["a", "b", "c"], "b", [{ id: "a" }, { id: "c" }])?.id, "c");
  assert.equal(nextMemberInGroup(["a", "b", "c"], "c", [{ id: "a" }, { id: "b" }])?.id, "b");
  assert.equal(nextMemberInGroup([], "missing", rows)?.id, "a");
  assert.equal(nextMemberInGroup(["a"], "a", []), undefined);
});
