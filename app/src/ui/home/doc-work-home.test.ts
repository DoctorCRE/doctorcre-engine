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
const { approvalEdits } = await import("./doc-work-client.ts");
const { deskRowMatches, rankedDeskRows } = await import("./dashboard-read.ts");
const { parseEngineDashboardCard, currentInboxItems } = await import("./inbox.tsx");
const { queueMoves } = await import("./move-queue.ts");
test.after(() => hook.deregister());

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const step = (n: number) =>
  parseEngineDashboardCard(
    {
      ...homeReminder,
      card_id: `next_action:${id(n)}`,
      item_id: `next_action:${id(n)}`,
      source_id: id(n),
      action_id: id(n),
      merged_source_ids: [id(n)],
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
