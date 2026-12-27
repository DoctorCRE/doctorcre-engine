import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { transformSync } from "esbuild";
import { homeReminder } from "../../../test/fixtures/home-reminder.ts";
import type { RankedRow, ReadyDocWork } from "./doc-work-client.ts";

const ui = new URL("../", import.meta.url).href;
const hook = registerHooks({
  load(url, context, next) {
    if (!url.startsWith(ui) || !url.endsWith(".tsx")) return next(url, context);
    const source = transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code;
    return { format: "module", source, shortCircuit: true };
  },
});
const { approvalEdits, weeklyUpdateRef } = await import("./doc-work-client.ts");
const { deskRowMatches, queueCount, rankedDeskRows } = await import("./dashboard-read.ts");
const calls = (count: number) =>
  Array.from({ length: count }, (_, n) => ({ lead_id: `sample-lead-${n}`, party_id: `sample-party-${n}` }));
const { parseEngineDashboardCard, currentInboxItems } = await import("./inbox.tsx");
const { fieldNotesLocation, groupDeskRows, queueMoves, rankedDealId, rankedReview } = await import("./move-queue.ts");
const { weeklyAudienceLabel } = await import("./weekly-email.tsx");
test.after(() => hook.deregister());

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const step = (n: number, overrides: Record<string, unknown> = {}) =>
  parseEngineDashboardCard(
    {
      ...homeReminder,
      card_id: `next_action:${id(n)}`,
      item_id: `next_action:${id(n)}`,
      source_id: id(n),
      action_id: id(n),
      deal_id: id(9000 + n),
      merged_source_ids: [id(n)],
      ...overrides,
    },
    {},
  );
const work = {
  id: id(3),
  kind: "deal_quiet",
  title: "Review follow-up",
  why_now: "Reply due",
  version: "first",
  proposals: [
    {
      id: id(4),
      kind: "next_step",
      what: "Send plans",
      due_on: "2026-12-18",
      evidence: "Asked for plans",
      to_phase: null,
      to_stage: null,
    },
  ],
  drafts: [{ id: id(5), subject: "Plans", body: "Here are the plans." }],
} satisfies ReadyDocWork;
const rank = (kind: RankedRow["kind"], n: number, rank_reason: string): RankedRow => ({
  kind,
  record: { ref: { id: id(n) }, label: "Sample", href: "/" },
  rank_reason,
});

test("Home keeps the Engine order, even when a Doc work item has a later local queue position", () => {
  const moves = queueMoves(
    { reminders: [step(1), step(2), step(6)], inbox: [], waiting: [] },
    [],
    [],
    [],
    "2026-12-16",
    "partner",
    [],
  );
  const ranking = [
    rank("follow_up", 2, "Partner ask"),
    rank("doc_work", 3, "Estimated fee $10,000"),
    rank("follow_up", 1, "Waiting since 2026-12-12"),
  ];
  const rows = rankedDeskRows(moves, [work], ranking);
  assert.deepEqual(
    rows.map(({ id }) => id),
    [`next_action:${id(2)}`, `doc-work:${id(3)}`, `next_action:${id(1)}`, `next_action:${id(6)}`],
  );
  const doc = rows.find(({ kind }) => kind === "doc_work");
  assert.ok(doc?.kind === "doc_work");
  assert.equal(doc.work, work);
  assert.equal(doc.rank.rank_reason, "Estimated fee $10,000");
  assert.ok(deskRowMatches(doc, "tasks"));
  assert.ok(!deskRowMatches(doc, "email"));
});

test("a ranked row with no Home card names its record and the work it asks for", () => {
  const suggestion: RankedRow = {
    kind: "follow_up",
    record: {
      ref: { id: id(7) },
      label: "Prepare for the introduction",
      href: `/inbox/card/suggestion%3A${id(7)}?exact=1`,
    },
    rank_reason: "Estimated fee $10,000",
    record_name: "Sample Dental Relocation",
    estimated_fee: 10000,
  };
  const deal: RankedRow = {
    kind: "deal",
    record: { ref: { id: id(8) }, label: "Sample Clinic Lease", href: `/deals?deal=${id(8)}` },
    rank_reason: "Waiting since 2026-12-08",
    attention: { reason: "Email unanswered · 2d" },
  };
  const [first, second] = rankedDeskRows([], [], [suggestion, deal]);
  assert.ok(first?.kind === "move" && first.move.kind === "ranked");
  assert.deepEqual(
    [first.move.category, first.move.record, first.move.title, first.move.filter],
    ["Deal · Suggestion", "Sample Dental Relocation", "Prepare for the introduction", "tasks"],
  );
  assert.deepEqual(rankedReview(suggestion), { itemId: `suggestion:${id(7)}`, exact: true });
  assert.ok(second?.kind === "move" && second.move.kind === "ranked");
  assert.deepEqual(
    [second.move.category, second.move.record, second.move.title],
    ["Deal", "Sample Clinic Lease", "Answer the client or broker email"],
  );
  assert.equal(rankedDealId(deal), id(8));
  assert.equal(rankedReview(deal), null);
});

test("Home collapses same-day same-title Field Notes across candidate records and extracts office locations", () => {
  const note = {
    ...work,
    kind: "weekly_practice_list",
    title: "Field Notes · Example Practice",
    record_kind: "candidate",
    record_id: id(21),
    finished_at: "2026-12-22T05:59:00Z",
    why_now: "• Example Practice · Dental\n• 100 Oak Ave, Austin, TX 78701\n• Visit 1 · Build rapport",
    proposals: [],
    drafts: [],
  };
  const items = [
    { ...note, id: id(22) },
    {
      ...note,
      id: id(23),
      record_id: id(26),
      finished_at: "2026-12-21T23:00:00Z",
      why_now: "• Example Practice · Dental\n• 200 Pine St, Austin, TX 78701\n• Visit 1 · Build rapport",
    },
    { ...note, id: id(24), finished_at: "2026-12-22T06:01:00Z" },
    { ...note, id: id(25), record_id: id(28), title: "Field Notes · Harbor Dental" },
    { ...note, id: id(27), proposals: work.proposals },
  ];
  const rows = rankedDeskRows(
    [],
    items,
    [22, 23, 24, 25, 27].map((n) => rank("doc_work", n, "Waiting")),
  );
  assert.deepEqual(
    groupDeskRows(rows).map((group) => group.rows.map(({ id }) => id)),
    [
      [`doc-work:${id(22)}`, `doc-work:${id(23)}`],
      [`doc-work:${id(24)}`],
      [`doc-work:${id(25)}`],
      [`doc-work:${id(27)}`],
    ],
  );
  assert.equal(fieldNotesLocation(items[0]), "100 Oak Ave, Austin, TX 78701");
  assert.equal(fieldNotesLocation(items[1]), "200 Pine St, Austin, TX 78701");
  assert.equal(fieldNotesLocation({ ...note, why_now: "• Short note\n• Second bullet" }), null);
  assert.equal(fieldNotesLocation(work), null);
});

test("queueCount counts same-day same-title Field Notes once across All and Tasks while keeping All = Email + Tasks + Leads", () => {
  const fieldNote = (n: number, overrides: Partial<ReadyDocWork> = {}): ReadyDocWork => ({
    ...work,
    id: id(n),
    kind: "weekly_practice_list",
    title: "Field Notes · Example Practice",
    record_kind: "candidate",
    record_id: id(n + 100),
    finished_at: "2026-12-22T05:59:00Z",
    why_now: "• Example Practice · Dental\n• 100 Oak Ave, Austin, TX 78701\n• Visit 1 · Build rapport",
    proposals: [],
    drafts: [],
    ...overrides,
  });
  const items = [
    fieldNote(51),
    fieldNote(52, { finished_at: "2026-12-21T23:00:00Z" }),
    fieldNote(53, { title: "Field Notes ·  Example   Practice", finished_at: "2026-12-21T18:00:00Z" }),
    fieldNote(54, { finished_at: "2026-12-22T06:01:00Z" }),
    fieldNote(55, { title: "Field Notes · Harbor Dental" }),
  ];
  const rows = rankedDeskRows([], items, [
    rank("email", 56, "Waiting"),
    ...items.map((_, index) => rank("doc_work", 51 + index, "Waiting")),
  ]);
  assert.equal(groupDeskRows(rows).length, 4);
  const all = queueCount(rows, "all", 2, calls(3));
  const email = queueCount(rows, "email", 2, calls(3));
  const tasks = queueCount(rows, "tasks", 2, calls(3));
  const leads = queueCount(rows, "leads", 2, calls(3));
  assert.equal(email, 1);
  assert.equal(tasks, 3);
  assert.equal(leads, 5);
  assert.equal(all, 9);
  assert.equal(all, email + tasks + leads);
});

test("Daily Digest filing rows share a tile per sender and subject, while partner asks stay separate", () => {
  const digest = (n: number, sender: string, subject: string) => {
    const source = {
      kind: "email",
      id: id(n + 10),
      sender,
      subject,
      happened_at: "2026-12-21T15:00:00Z",
    };
    const filing = {
      proposal_id: id(n),
      activity_id: source.id,
      kind: "file_to_deal",
      deal_id: id(n + 20),
      activity_kind: "email",
      subject,
      display_group: id(n),
    };
    const { covers: _covers, ...base } = step(n);
    return {
      ...base,
      card_id: `suggestion:${id(n)}`,
      item_id: `suggestion:${id(n)}`,
      source_type: "email_proposal" as const,
      source_id: id(n),
      kind_label: "Suggestion" as const,
      action_id: null,
      action_version: null,
      deal_id: filing.deal_id,
      title: subject,
      source_activity: source,
      suggestions: [{ ...filing, id: id(n) }],
      filing_members: [filing],
      primary_action: "Choose deal",
    };
  };
  const first = digest(30, "digest@example.test", "Example Daily Digest");
  const second = digest(31, "digest@example.test", "Example Daily Digest");
  const third = digest(32, "updates@example.test", "Example Daily Digest");
  const ask = { ...digest(33, "digest@example.test", "Example Daily Digest"), partner_ask_id: id(40) };
  const distinct = digest(34, "digest@example.test", "Example Daily Digest for Clinics");
  const moves = queueMoves(
    { reminders: [], inbox: [first, second, third, ask, distinct], waiting: [] },
    [],
    [],
    [],
    "2026-12-22",
    "partner",
  );
  const rows = rankedDeskRows(moves, [], []);
  assert.deepEqual(
    groupDeskRows(rows).map(({ rows }) => rows.map(({ id }) => id)),
    [
      [`suggestion:${id(30)}`, `suggestion:${id(31)}`],
      [`suggestion:${id(32)}`],
      [`suggestion:${id(33)}`],
      [`suggestion:${id(34)}`],
    ],
  );
});

test("one queue count serves each filter, Doc's read and the Home badge", () => {
  const { covers: _covers, ...base } = step(10);
  const bundled = {
    ...base,
    card_id: `email:${id(10)}`,
    item_id: `reply_draft:${id(10)}`,
    source_type: "email_proposal" as const,
    source_id: id(10),
    action_id: null,
    action_version: null,
    kind_label: "Reply draft" as const,
    reply_draft_id: id(10),
    reply_draft_status: "pending",
    suggestions: [{ id: id(11) }, { id: id(12) }],
    merged_source_ids: [id(10), id(11), id(12)],
  };
  const moves = queueMoves(
    { reminders: [step(1), step(2)], inbox: [bundled], waiting: [] },
    [],
    [],
    [],
    "2026-12-16",
    "partner",
    [],
    [],
    [],
    "2026-12-14",
  );
  const rows = rankedDeskRows(moves, [work], [rank("doc_work", 3, "Waiting"), rank("email", 9, "Waiting")]);
  assert.equal(queueCount(rows, "all", 2, calls(10)), 17);
  assert.equal(queueCount(rows, "tasks", 2, calls(10)), 3);
  assert.equal(queueCount(rows, "email", 2, calls(10)), 2);
  assert.equal(queueCount(rows, "leads", 2, calls(10)), 12);
});

test("queueCount matches rendered bundled rows across Email threads, Daily Digest, deal tasks, Field Notes, and Leads", () => {
  const dealA = id(601);
  const digest = (n: number, subject: string) => {
    const source = {
      kind: "email",
      id: id(n + 50),
      sender: "digest@example.test",
      subject,
      happened_at: "2026-12-21T15:00:00Z",
    };
    const filing = {
      proposal_id: id(n),
      activity_id: source.id,
      kind: "file_to_deal",
      deal_id: id(n + 80),
      activity_kind: "email",
      subject,
      display_group: id(n),
    };
    const { covers: _covers, ...base } = step(n);
    return {
      ...base,
      card_id: `suggestion:${id(n)}`,
      item_id: `suggestion:${id(n)}`,
      source_type: "email_proposal" as const,
      source_id: id(n),
      kind_label: "Suggestion" as const,
      action_id: null,
      action_version: null,
      deal_id: filing.deal_id,
      title: subject,
      source_activity: source,
      suggestions: [{ ...filing, id: id(n) }],
      filing_members: [filing],
      primary_action: "Choose deal",
    };
  };
  const threadEmail = (n: number, subject: string) => {
    const { covers: _covers, ...base } = step(n);
    return {
      ...base,
      card_id: `suggestion:${id(n)}`,
      item_id: `suggestion:${id(n)}`,
      source_type: "email_proposal" as const,
      source_id: id(n),
      kind_label: "Suggestion" as const,
      action_id: null,
      action_version: null,
      deal_id: null,
      title: subject,
      source_activity: {
        kind: "email",
        id: id(n + 50),
        sender: "broker@example.test",
        subject,
        happened_at: "2026-12-21T16:00:00Z",
      },
      suggestions: [{ id: id(n), kind: "possible_new_deal" }],
      primary_action: "Choose deal",
    };
  };
  const fieldNote = (n: number): ReadyDocWork => ({
    ...work,
    id: id(n),
    kind: "weekly_practice_list",
    title: "Field Notes · Example Practice",
    record_kind: "candidate",
    record_id: id(n + 100),
    finished_at: "2026-12-22T05:59:00Z",
    why_now: "• Example Practice · Dental\n• 100 Oak Ave, Austin, TX 78701\n• Visit 1 · Build rapport",
    proposals: [],
    drafts: [],
  });
  const moves = queueMoves(
    {
      reminders: [step(61, { deal_id: dealA }), step(62, { deal_id: dealA })],
      inbox: [
        digest(63, "Example Daily Digest"),
        digest(64, "Example Daily Digest"),
        threadEmail(65, "Harbor Lease"),
        threadEmail(66, "Re: Harbor Lease"),
      ],
      waiting: [],
    },
    [],
    [],
    [],
    "2026-12-22",
    "partner",
    [],
    [],
    [],
    "2026-12-21",
  );
  const notes = [fieldNote(67), fieldNote(68)];
  const rows = rankedDeskRows(moves, notes, [rank("doc_work", 67, "Waiting"), rank("doc_work", 68, "Waiting")]);
  const nonWeekly = (filter: "all" | "email" | "tasks") =>
    groupDeskRows(
      rows.filter((row) => deskRowMatches(row, filter) && !(row.kind === "move" && row.move.kind === "weekly_review")),
    ).length;

  assert.equal(nonWeekly("email"), 2);
  assert.equal(nonWeekly("tasks"), 2);
  assert.equal(nonWeekly("all"), 4);

  const email = queueCount(rows, "email", 2, calls(3));
  const tasks = queueCount(rows, "tasks", 2, calls(3));
  const leads = queueCount(rows, "leads", 2, calls(3));
  const all = queueCount(rows, "all", 2, calls(3));
  assert.equal(email, 2);
  assert.equal(tasks, 2);
  assert.equal(leads, 5);
  assert.equal(all, 9);
  assert.equal(all, email + tasks + leads);
});

test("queueCount collapses a mixed email-and-task deal into 1 row on All while counting 1 on Email and 1 on Tasks", () => {
  const sharedDeal = id(701);
  const { covers: _covers, ...base } = step(71, { deal_id: sharedDeal });
  const dealEmail = {
    ...base,
    card_id: `email:${id(71)}`,
    item_id: `reply_draft:${id(71)}`,
    source_type: "email_proposal" as const,
    source_id: id(71),
    action_id: null,
    action_version: null,
    kind_label: "Reply draft" as const,
    reply_draft_id: id(71),
    reply_draft_status: "pending",
    deal_id: sharedDeal,
    merged_source_ids: [id(71)],
  };
  const dealTask = step(72, { deal_id: sharedDeal });
  const dealDoc: ReadyDocWork = {
    ...work,
    id: id(73),
    title: "Shared deal follow-up",
  };
  const moves = queueMoves(
    { reminders: [dealTask], inbox: [dealEmail], waiting: [] },
    [],
    [],
    [],
    "2026-12-22",
    "partner",
  );
  const rows = rankedDeskRows(
    moves,
    [dealDoc],
    [{ ...rank("doc_work", 73, "Waiting"), deal_id: sharedDeal, record_name: "Example Dental" }],
  );
  assert.equal(groupDeskRows(rows).length, 1);
  assert.equal(queueCount(rows, "all", 0), 1);
  assert.equal(queueCount(rows, "email", 0), 1);
  assert.equal(queueCount(rows, "tasks", 0), 1);
  assert.equal(queueCount(rows, "leads", 0), 0);
});

test("approval sends only changed fields, including an explicitly removed due date", () => {
  assert.deepEqual(
    approvalEdits(work, {
      steps: new Map([
        [id(4), { what: " Send plans ", due_on: "" }],
        [id(9), { what: "A removed proposal" }],
      ]),
      drafts: new Map([[id(5), { body: " Here are the new plans. " }]]),
    }),
    {
      step_edits: [{ proposal_id: id(4), due_on: null }],
      draft_edits: [{ draft_id: id(5), body: "Here are the new plans." }],
    },
  );
});

test("shelving one suggestion preserves the other decision and the draft on the same card", () => {
  const { covers: _covers, ...base } = step(1);
  const card = {
    ...base,
    source_type: "email_proposal" as const,
    item_id: `suggestion:${id(1)}`,
    action_id: null,
    action_version: null,
    kind_label: "Suggestion" as const,
    suggestions: [{ id: id(1) }, { id: id(2) }],
    merged_source_ids: [id(1), id(2)],
  };
  const draft = {
    ...card,
    item_id: `reply_draft:${id(3)}`,
    source_id: id(3),
    reply_draft_id: id(3),
    reply_draft_status: "pending",
  };
  const active = currentInboxItems([card], new Set([id(1)]));
  assert.equal(active[0]?.source_id, id(2));
  assert.deepEqual(active[0]?.merged_source_ids, [id(2)]);
  assert.deepEqual(currentInboxItems([card], new Set([id(1), id(2)])), []);
  const retained = currentInboxItems([draft], new Set([id(1), id(2)]));
  assert.equal(retained[0]?.item_id, draft.item_id);
  assert.deepEqual(retained[0]?.merged_source_ids, []);
});

test("only approved weekly letters offer Mark sent, and Cover has no controls", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { DocWorkCard } = await import("./doc-work-card.tsx");
  const letter = {
    ...work,
    kind: "weekly_practice_list",
    state: "approved" as const,
    title: "Mail a letter to Example",
    drafts: [],
    proposals: [],
  };
  const render = (item: ReadyDocWork, readOnly = false) =>
    renderToStaticMarkup(
      createElement(DocWorkCard, {
        work: item,
        rankReason: "Waiting",
        phone: false,
        disabled: false,
        readOnly,
        close() {},
        saving() {},
        changed: async () => undefined,
        decided() {},
      }),
    );
  assert.match(render(letter), />Mark sent</);
  assert.doesNotMatch(render(letter), />Approve<|>Reject</);
  assert.doesNotMatch(render(letter, true), /<button/);
  assert.doesNotMatch(render({ ...letter, state: "ready" }), /Mark sent/);
  assert.doesNotMatch(render({ ...letter, title: "Email Example" }), /Mark sent/);
  assert.doesNotMatch(render({ ...letter, kind: "deal_quiet" }), /Mark sent/);
});

test("a suggested step's due date reads as a day", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { DocWorkCard } = await import("./doc-work-card.tsx");
  const html = renderToStaticMarkup(
    createElement(DocWorkCard, {
      work: {
        ...work,
        drafts: [],
        proposals: [
          {
            id: id(230),
            kind: "next_step",
            what: "Confirm the tour",
            due_on: "2027-12-17",
            to_phase: null,
            to_stage: null,
            evidence: "Example",
          },
        ],
      },
      rankReason: "Waiting",
      phone: false,
      disabled: false,
      readOnly: false,
      close() {},
      saving() {},
      changed: async () => undefined,
      decided() {},
    }),
  );
  assert.match(html, />Due Dec 17(, 2027)?</);
  assert.doesNotMatch(html, /2027-12-17</);
});

test("weeklyUpdateRef enforces matching audience and role, and formats audience labels", () => {
  const base = {
    call_id: id(201),
    update_id: id(202),
    deal_id: id(203),
    conversation_id: id(204),
    turn_id: id(205),
    recipient_name: "Sam Builder",
    address: "contractor@example.test",
    revision: 1,
  };
  assert.ok(weeklyUpdateRef.safeParse({ ...base, audience: "client", role: "client" }).success);
  assert.ok(weeklyUpdateRef.safeParse({ ...base, audience: "vendor", role: "contractor" }).success);
  assert.equal(weeklyUpdateRef.safeParse({ ...base, audience: "vendor", role: "client" }).success, false);
  assert.equal(weeklyUpdateRef.safeParse({ ...base, audience: "client", role: "lender" }).success, false);
  assert.equal(weeklyAudienceLabel("client", "client_contact"), "Client");
  assert.equal(weeklyAudienceLabel("vendor", "contractor"), "Vendor · Contractor");
  assert.equal(weeklyAudienceLabel("vendor", "lender"), "Vendor · Lender");
  assert.equal(weeklyAudienceLabel("vendor", "equipment_it"), "Vendor · Equipment and IT");
});

test("weekly update DocWorkCard omits generic Approve/Reject and hides private copy in Cover", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { DocWorkCard } = await import("./doc-work-card.tsx");
  const { DocStrip } = await import("./doc-strip.tsx");
  const weeklyWork: ReadyDocWork = {
    ...work,
    id: id(301),
    kind: "weekly_update",
    title: "Weekly update · Oak Plaza",
    why_now: "Contractor site access confirmed for Thursday.",
    proposals: [],
    drafts: [],
    weekly_update: {
      call_id: id(302),
      update_id: id(303),
      deal_id: id(304),
      deal_name: "Oak Plaza",
      conversation_id: id(305),
      turn_id: id(306),
      draft_version: 1,
      audience: "vendor",
      role: "contractor",
      recipient_name: "Sam Builder",
      address: "contractor@example.test",
      revision: 1,
    },
  };
  const ownerHtml = renderToStaticMarkup(
    createElement(DocWorkCard, {
      work: weeklyWork,
      rankReason: "Weekly call",
      phone: false,
      disabled: false,
      readOnly: false,
      actor: "joe",
      docLinkRequest: async () => Response.json({}),
      close() {},
      saving() {},
      changed: async () => undefined,
      decided() {},
    }),
  );
  assert.match(ownerHtml, /Vendor · Contractor/);
  assert.doesNotMatch(ownerHtml, />Approve<|>Reject<|>Edit before approving<|>Mark sent</);
  assert.doesNotMatch(ownerHtml, /\bBCC\b|type="file"/i);

  const coverHtml = renderToStaticMarkup(
    createElement(DocWorkCard, {
      work: weeklyWork,
      rankReason: "Weekly call",
      phone: false,
      disabled: false,
      readOnly: true,
      actor: "joe",
      docLinkRequest: async () => Response.json({}),
      close() {},
      saving() {},
      changed: async () => undefined,
      decided() {},
    }),
  );
  assert.doesNotMatch(coverHtml, /<button/);
  assert.doesNotMatch(coverHtml, /contractor@example\.test/);
  assert.match(coverHtml, /deal owner/i);

  const stripHtml = renderToStaticMarkup(
    createElement(DocStrip, {
      data: {
        status: {
          working_count: 1,
          waiting_count: 0,
          failed_count: 1,
          failed_items: [{ id: id(308), title: null, kind: "weekly_call", failure: "no_speech" }],
        },
        extractions: [
          {
            id: id(309),
            kind: "weekly_call",
            state: "working",
            title: "Monday call transcript",
            why_now: null,
            failure: null,
          },
        ],
        offers: [],
        unavailable: false,
      },
      notice: null,
      announce() {},
      refresh: async () => undefined,
      disabled: false,
      readOnly: false,
    }),
  );
  assert.match(stripHtml, /Monday call transcript/);
  assert.match(stripHtml, /weekly call extraction/i);
  assert.match(stripHtml, /weekly call extraction · No speech in the recording/);
});

test("DocWorkCard renders groupSwitcher inside the card for both ordinary and weekly Doc work on desktop and phone", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { DocWorkCard } = await import("./doc-work-card.tsx");
  const switcher = createElement(
    "section",
    { className: "home-group-switcher", "aria-label": "2 waiting on Oak Plaza" },
    "Switcher content",
  );
  const weeklyWork: ReadyDocWork = {
    ...work,
    id: id(310),
    kind: "weekly_update",
    title: "Weekly update · Oak Plaza",
    proposals: [],
    drafts: [],
    weekly_update: {
      call_id: id(311),
      update_id: id(312),
      deal_id: id(313),
      deal_name: "Oak Plaza",
      conversation_id: id(314),
      turn_id: id(315),
      draft_version: 1,
      audience: "client",
      role: "client",
      recipient_name: "Dr. Example",
      address: "client@example.test",
      revision: 1,
    },
  };
  for (const item of [work, weeklyWork]) {
    for (const phone of [false, true]) {
      const html = renderToStaticMarkup(
        createElement(DocWorkCard, {
          work: item,
          rankReason: "Waiting",
          phone,
          disabled: false,
          readOnly: false,
          groupSwitcher: switcher,
          close() {},
          saving() {},
          changed: async () => undefined,
          decided() {},
        }),
      );
      assert.match(
        html,
        /<header class="v2-pane-band">[\s\S]*?<\/header><section class="home-group-switcher" aria-label="2 waiting on Oak Plaza">Switcher content<\/section><h2 class="v2-pane-title"/,
      );
    }
  }
});

test("DocStrip keeps failed work behind a closed disclosure with short plain reasons and Retry", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { DocStrip } = await import("./doc-strip.tsx");
  const essay = `I can’t prepare this. The brief is null for ${id(401)} and log_call, next_step, phase_move need more context. Please add details.`;
  const failed_items = [
    { id: id(402), title: "Prepare availability check", kind: "deal_quiet", failure: "lapsed_three_attempts" },
    { id: id(403), title: null, kind: "email_unanswered", failure: "runner_unavailable" },
    { id: id(404), title: null, kind: "deal_quiet", failure: "budget_exceeded" },
    { id: id(405), title: "Draft a reply", kind: "email_unanswered", failure: essay },
    { id: id(406), title: null, kind: "weekly_call", failure: "unsupported_codec" },
    { id: id(407), title: "Check a date", kind: "date_ahead", failure: `Missing log_call for ${id(408)}` },
    {
      id: id(409),
      title: "Answer a website inquiry",
      kind: "website_inquiry",
      failure: "Doc could not prepare this reply because the thread has many people and no clear question in it",
    },
    { id: id(410), title: "Prepare a brief", kind: "deal_quiet", failure: "No brief.No notes." },
    { id: id(411), title: "Move a phase", kind: "deal_quiet", failure: "Missing context.phase" },
    { id: id(412), title: "Read an answer", kind: "deal_quiet", failure: "invalid_output" },
    { id: id(413), title: "Check a list", kind: "deal_quiet", failure: "constructor" },
    { id: id(414), title: "Log a call", kind: "call_finished", failure: "missing_facts" },
  ];
  const html = renderToStaticMarkup(
    createElement(DocStrip, {
      data: {
        status: { working_count: 0, waiting_count: 0, failed_count: failed_items.length, failed_items },
        extractions: [],
        offers: [],
        unavailable: false,
      },
      notice: null,
      announce() {},
      refresh: async () => undefined,
      disabled: false,
      readOnly: false,
    }),
  );
  assert.match(html, /<details><summary>Doc couldn’t finish 12<\/summary>/);
  for (const line of [
    "Prepare availability check · Timed out after 3 tries",
    "unanswered email · Mac wasn’t reachable",
    "quiet-deal follow-ups · Hit daily limit",
    "Draft a reply · Couldn’t finish automatically",
    "weekly call extraction · Recording format not supported",
    "Check a date · Couldn’t finish automatically",
    "Answer a website inquiry · Couldn’t finish automatically",
    "Prepare a brief · Couldn’t finish automatically",
    "Move a phase · Couldn’t finish automatically",
    "Read an answer · Couldn’t read Doc’s answer",
    "Check a list · Couldn’t finish automatically",
    "Log a call · Missing required facts",
  ])
    assert.ok(html.includes(line), line);
  assert.doesNotMatch(
    html,
    /brief is null|log_call|lapsed_three_attempts|missing_facts|No brief|context\.phase|invalid_output|unsupported_codec|function|00000000-0000-4000-8000-00000000040[18]/,
  );
  assert.equal(html.match(/>Retry</g)?.length, 12);
  assert.match(html, /aria-label="Retry Draft a reply"/);
});

test("DocStrip links Mac waits to System and lists failed reasons on a read-only visit", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { DocStrip } = await import("./doc-strip.tsx");
  const html = renderToStaticMarkup(
    createElement(DocStrip, {
      data: {
        status: {
          working_count: 2,
          waiting_count: 6,
          failed_count: 1,
          failed_items: [{ id: id(420), title: "Draft a reply", kind: "email_unanswered", failure: "stalled" }],
        },
        extractions: [],
        offers: [],
        unavailable: false,
      },
      notice: null,
      announce() {},
      refresh: async () => undefined,
      disabled: false,
      readOnly: true,
    }),
  );
  assert.match(html, /Doc is working on 2/);
  assert.match(html, /<a href="\/status">Waiting for your Mac · 6<\/a>/);
  assert.match(html, /<details><summary>Doc couldn’t finish 1<\/summary>/);
  assert.ok(html.includes("Draft a reply · Mac run stalled"));
  assert.doesNotMatch(html, /<button/);
});
