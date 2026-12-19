import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

import seedFixture from "../data/board-seed.json" with { type: "json" };

function loadSeed(): Seed {
  return structuredClone(seedFixture);
}

type ItemOptions = {
  today?: string;
  viewer?: string;
  board?: boolean;
  buttons?: boolean;
  actorName?: (name: string) => string | undefined;
};
type Seed = {
  deals: {
    id: string;
    next_step?: string;
    next_date?: string | null;
    email_actions?: { completed_at?: string; outcome?: string }[];
  }[];
  history?: unknown;
};
type Board = {
  schema_version: string;
  deals: { id: string; owner: string; attention: unknown; open_actions: unknown; last_step: unknown }[];
};
type FixtureClient = {
  getBoard: () => Promise<Board>;
  getDeal: (id: string) => Promise<{
    next_actions: { description: string }[];
    history: { summary: string }[];
    activities: { summary: string }[];
  }>;
  patchDealField: (patch: object) => Promise<{ status: string }>;
};
const fixtureModule: unknown = await import(import.meta.resolve("../src/ui/js/fixture-client.ts"));
// The fixture client has no declaration for the board and deal reads under test.
const { createFixtureClient } = fixtureModule as {
  createFixtureClient: (options: { seedUrl: string; docContext: boolean }) => Promise<FixtureClient>;
};

type DealItemsModule = {
  renderDealAlert: (deal: unknown, options?: ItemOptions) => string;
  renderDealItemDetail: (document: Document, item: unknown, options?: ItemOptions) => Node[];
  renderDealItems: (deal: unknown, options?: ItemOptions) => string;
  renderDealSummary: (deal: unknown, options?: ItemOptions) => string;
  stepText: (value: unknown) => string;
};
const dealItemsModule: unknown = await import(import.meta.resolve("../src/ui/js/deal-items.ts"));
// The check types only the exports it exercises.
const dealItemsExports = dealItemsModule as DealItemsModule;
const { renderDealAlert, renderDealItemDetail, renderDealItems, renderDealSummary, stepText } = dealItemsExports;

function itemDetail(item: unknown, options?: ItemOptions) {
  const document = new JSDOM().window.document;
  document.body.replaceChildren(...renderDealItemDetail(document, item, options));
  return document;
}

const deal = {
  id: "synthetic-deal",
  short_name: "Dr. Demo's Sample Deal",
  next_step: "A legacy paragraph that must not appear.",
  items: [
    { id: "intro", title: "Vendor Introductions", due_on: "2026-10-01", status: "open", bullets: [] },
    { id: "market", title: "Prelim Market Study", due_on: null, status: "open", bullets: [] },
    { id: "etl", title: "ETL not completed", due_on: null, status: "open", bullets: [] },
    { id: "done", title: "Completed Item", status: "done", bullets: [] },
  ],
};

test("an alert contains only its short heading, Still needed, numbered open item titles and due chips", () => {
  const doc = new JSDOM(renderDealAlert(deal, { today: "2026-10-22" })).window.document;
  assert.equal(required(doc.querySelector("h3")).textContent, "Dr. Demo's Sample Deal");
  assert.equal(required(doc.querySelector("p")).textContent, "Still needed:");
  assert.deepEqual(
    [...doc.querySelectorAll("ol li a")].map((n) => n.textContent),
    ["Vendor Introductions", "Prelim Market Study", "ETL not completed"],
  );
  assert.equal(required(doc.querySelector("ol a")).getAttribute("href"), "/deals?deal=synthetic-deal&item=intro");
  assert.equal(required(doc.querySelector("time")).getAttribute("datetime"), "2026-10-01");
  assert.ok(doc.querySelector('[data-overdue="true"]'));
  assert.doesNotMatch(doc.body.textContent, /legacy|Completed Item|Overdue|Joe|Research/);
});

test("item detail uses dated fact bullets and offers instruction and completion for that item", () => {
  const item = {
    ...deal.items[0],
    source_ref: "capture:synthetic",
    bullets: [
      { date: "2026-09-11", kind: "promised", text: "Introduce a lender." },
      { date: null, kind: "call", text: "Purchase discussed." },
      { date: null, kind: "suggestion", text: "Arrange the introduction." },
      { date: "2026-10-01", kind: "status", text: "Awaiting introduction." },
    ],
  };
  const doc = itemDetail(item);
  assert.deepEqual(
    [...doc.querySelectorAll("section h3")].map((n) => n.textContent),
    ["What was promised", "From the call", "Suggested next steps", "Status"],
  );
  assert.equal(required(doc.querySelector("section li")).textContent, "2026-09-11 · Introduce a lender.");
  assert.equal(doc.querySelectorAll("section p").length, 0);
  assert.equal(required(doc.querySelector("textarea")).getAttribute("aria-label"), "Tell Dr. CRE");
  assert.equal(required(doc.querySelector("[data-complete-item]")).textContent, "Mark done");
  assert.equal(doc.querySelectorAll("time").length, 3);
});

test("the item sheet keeps the overdue date visible as a due chip", () => {
  const doc = itemDetail(deal.items[0], { today: "2026-10-22" });
  assert.match(required(required(doc.querySelector(".deal-item-date")).textContent), /Overdue/);
  assert.equal(
    required(doc.querySelector('.deal-item-date[data-overdue="true"] time')).getAttribute("datetime"),
    "2026-10-01",
  );
});

test("the instruction input caps the text at 240 characters", () => {
  const doc = itemDetail(deal.items[0]);
  assert.equal(required(doc.querySelector("textarea")).maxLength, 240);
});

test("an empty structured item list states the gap without restoring legacy prose", () => {
  const doc = new JSDOM(renderDealAlert({ ...deal, items: [] })).window.document;
  assert.match(doc.body.textContent, /No action items recorded/);
  assert.doesNotMatch(doc.body.textContent, /legacy paragraph/);
});

test("an overdue alert states how many days it is overdue", () => {
  const one = new JSDOM(renderDealAlert({ ...deal, overdue_since: "2026-10-21" }, { today: "2026-10-22" })).window
    .document;
  assert.equal(required(one.querySelector(".work-card-status")).textContent, "1 day overdue");
  const many = new JSDOM(renderDealAlert({ ...deal, overdue_since: "2026-10-01" }, { today: "2026-10-22" })).window
    .document;
  assert.equal(required(many.querySelector(".work-card-status")).textContent, "21 days overdue");
});

test("board summaries use the real fixture and live adapters for detail-only actions and recorded steps", async () => {
  const liveModule: unknown = await import(import.meta.resolve("../src/ui/js/live-client.ts"));
  // The live adapter declaration omits the board request used by this test.
  const { createLiveClient } = liveModule as {
    createLiveClient: (options: { fetchImpl: () => Promise<Response> }) => Pick<FixtureClient, "getBoard">;
  };
  const seed = loadSeed();
  Object.assign(required(seed.deals[0]), {
    next_step: "",
    next_date: null,
    email_actions: [
      { id: "later", status: "open", owner: "joe", description: "Call the lender", due_on: "2026-10-30" },
      { id: "earlier", status: "open", owner: "dell", description: "Tour the property", due_on: "2026-10-12" },
      { id: "done", status: "done", owner: "joe", description: "Old action", due_on: "2026-10-01" },
    ],
  });
  seed.history = {
    [required(seed.deals[0]).id]: [
      { id: "old", summary: "Sent the proposal", recorded_at: "2026-10-20T10:00:00Z" },
      { id: "new", summary: "Met the client", recorded_at: "2026-10-22T10:00:00Z" },
    ],
  };
  const fixture = await createFixtureClient({
    seedUrl: `data:application/json;base64,${Buffer.from(JSON.stringify(seed)).toString("base64")}`,
    docContext: false,
  });
  const detail = await fixture.getDeal(required(seed.deals[0]).id);
  assert.equal(required(detail.next_actions[1]).description, "Tour the property");
  const board = await fixture.getBoard();
  assert.equal(board.schema_version, "local-deals-board.v2");
  const row = board.deals.find((row) => row.id === required(seed.deals[0]).id);
  assert.deepEqual(required(row).open_actions, [
    {
      id: "earlier",
      item_id: "next_action:earlier",
      owner: "dell",
      description: "Tour the property",
      due_on: "2026-10-12",
    },
    { id: "later", item_id: "next_action:later", owner: "joe", description: "Call the lender", due_on: "2026-10-30" },
  ]);
  assert.deepEqual(required(row).last_step, {
    kind: "note",
    summary: "Met the client",
    occurred_at: "2026-10-22T10:00:00Z",
  });
  const live = createLiveClient({
    fetchImpl: async () => Response.json({ result: { content: [{ text: JSON.stringify(board) }] } }),
  });
  for (const client of [fixture, live]) {
    const deal = (await client.getBoard()).deals.find((row) => row.id === required(seed.deals[0]).id);
    const doc = new JSDOM(
      renderDealSummary(deal, { today: "2026-10-29", viewer: "joe", board: true }) +
        renderDealItems(deal, { today: "2026-10-29", buttons: true, board: true }),
    ).window.document;
    assert.match(doc.body.textContent, /Next: Tour the property/);
    assert.doesNotMatch(doc.body.textContent, /· D/);
    assert.match(doc.body.textContent, /Last: Met the client · Thu Oct 22/);
    assert.doesNotMatch(doc.body.textContent, /Old action|No next step/);
  }
  required(required(required(seed.deals[0]).email_actions)[2]).completed_at = "2026-10-23T12:00:00Z";
  required(required(required(seed.deals[0]).email_actions)[2]).outcome = "Proposal accepted";
  const completedClient = await createFixtureClient({
    seedUrl: `data:application/json;base64,${Buffer.from(JSON.stringify(seed)).toString("base64")}`,
    docContext: false,
  });
  const completed = (await completedClient.getBoard()).deals.find((row) => row.id === required(seed.deals[0]).id);
  assert.deepEqual(required(completed).last_step, {
    kind: "completed_action",
    summary: "Proposal accepted",
    occurred_at: "2026-10-23T12:00:00Z",
  });
});

test("field audit writes preserve the recorded Last step", async () => {
  const seed = loadSeed();
  seed.history = {
    d14: [{ id: "recorded-note", actor: "joe", summary: "Met the client", recorded_at: "2026-10-22T10:00:00Z" }],
  };
  const fixture = await createFixtureClient({
    seedUrl: `data:application/json;base64,${Buffer.from(JSON.stringify(seed)).toString("base64")}`,
    docContext: false,
  });
  const before = (await fixture.getBoard()).deals.find((row) => row.id === "d14");
  const result = await fixture.patchDealField({
    deal: "d14",
    field: "owner",
    value: "dell",
    base_event_id: null,
    idempotency_key: "board-field-audit",
  });
  assert.equal(result.status, "ok");
  const after = (await fixture.getBoard()).deals.find((row) => row.id === "d14");
  assert.equal(required(after).owner, "dell");
  assert.deepEqual(required(after).attention, required(before).attention);
  assert.deepEqual(required(after).last_step, required(before).last_step);
  const detail = await fixture.getDeal("d14");
  assert.ok(detail.history.some((entry) => /owner/.test(entry.summary)));
  assert.ok(detail.activities.every((entry) => !/owner/.test(entry.summary)));
  const doc = new JSDOM(renderDealSummary(after, { today: "2026-10-29" })).window.document;
  assert.match(doc.body.textContent, /Last: Met the client · Thu Oct 22/);
});

test("a field edit date never becomes a recorded last step", () => {
  const doc = new JSDOM(renderDealSummary({ id: "empty", last_touch: "2026-10-22" })).window.document;
  assert.match(doc.body.textContent, /No next step/);
  assert.doesNotMatch(doc.body.textContent, /Last:|Contact recorded/);
});

test("an empty last step shows no Last line, never brackets", () => {
  for (const last_step of [
    { kind: "note", summary: "[]", occurred_at: "2026-07-31T12:00:00Z" },
    { kind: "note", summary: [], occurred_at: "2026-07-31T12:00:00Z" },
    { kind: "note", summary: null, occurred_at: "2026-07-31T12:00:00Z" },
    null,
    undefined,
  ]) {
    const text = new JSDOM(renderDealSummary({ id: "demo", last_step })).window.document.body.textContent;
    assert.doesNotMatch(text, /Last:|\[\]/, JSON.stringify(last_step));
  }
});

test("board summaries state a repeated action and its due date only once", () => {
  const row = {
    id: "demo",
    open_actions: [{ id: "action", description: "Review sample documents", due_on: "2026-10-12", owner: "joe" }],
    items: [{ id: "item", title: "Review sample documents", due_on: "2026-10-12", status: "open" }],
  };
  const doc = new JSDOM(
    renderDealSummary(row, { today: "2026-10-01" }) + renderDealItems(row, { board: true, today: "2026-10-01" }),
  ).window.document;
  assert.equal(required(doc.body.textContent.match(/Review sample documents/g)).length, 1);
  assert.equal(doc.querySelectorAll("time").length, 1);
  assert.doesNotMatch(doc.body.textContent, /Still needed/);
});

test("national account action identifies the other owner by name", () => {
  const deal = { open_actions: [{ id: "a", description: "Review terms", owner: "dell" }] };
  const doc = new JSDOM(
    renderDealSummary(deal, { viewer: "joe", actorName: (name) => (name === "dell" ? "Dell" : undefined) }),
  ).window.document;
  assert.match(doc.body.textContent, /Review terms · Dell/);
});

test("a step read from the deal's client is marked as the client's step", () => {
  assert.equal(stepText({ description: " Call the practice ", client_step: true }), "Client step: Call the practice");
  assert.equal(stepText({ description: " Send the plans " }), "Send the plans");
});

test("deal item instructions and fact bullets render as literal text", () => {
  const payload = "<strong>sample</strong><script>sample</script>";
  const document = itemDetail({
    ...deal.items[0],
    instruction: payload,
    bullets: [{ kind: "call", date: null, text: payload }],
  });
  const instruction = document.querySelector(".deal-item-instruction");
  const bullet = document.querySelector("section li");
  for (const line of [instruction, bullet]) {
    assert.equal(required(required(line).firstChild).nodeType, required(document.defaultView).Node.TEXT_NODE);
    assert.equal(required(required(line).firstChild).textContent, payload);
    assert.equal(required(line).childElementCount, 0);
  }
  required(document.defaultView).close();
});

function required<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
  return value;
}
