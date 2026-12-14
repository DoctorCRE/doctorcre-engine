import assert from "node:assert/strict";
import test from "node:test";

type Item = { id: string; due_on: string | null; status: string; bullets: { kind: string; text: string }[] };

type FixtureClientModule = {
  createFixtureClient: (options: { seedUrl: string; docContext: boolean }) => Promise<{
    getDeal: (id: string) => Promise<{ deal: { items: Item[] } }>;
    instructDealItem: (args: Record<string, unknown>) => Promise<unknown>;
    recordDealItem: (args: Record<string, unknown>) => Promise<unknown>;
  }>;
};

type LiveClientModule = {
  createLiveClient: (options: { fetchImpl: (path: string, init: { body: string }) => Promise<Response> }) => {
    recordDealItem: (args: Record<string, unknown>) => Promise<unknown>;
    instructDealItem: (args: Record<string, unknown>) => Promise<unknown>;
    completeDealItem: (args: Record<string, unknown>) => Promise<unknown>;
  };
};
const liveClientModule: unknown = await import(import.meta.resolve("../js/live-client.js"));
// The legacy live-client.js module has no types for these exports.
const { createLiveClient } = liveClientModule as LiveClientModule;

test("Tell Dr. CRE and Done use item-specific canonical verbs and retain supplied safety keys", async () => {
  const calls: unknown[] = [];
  const client = createLiveClient({
    fetchImpl: async (path, init) => {
      const parsed: unknown = JSON.parse(init.body);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        !("id" in parsed) ||
        !("params" in parsed) ||
        typeof parsed.params !== "object" ||
        parsed.params === null
      )
        throw new Error("Expected an RPC request");
      const request = parsed;
      calls.push({ path, ...parsed.params });
      return Response.json({
        jsonrpc: "2.0",
        id: request.id,
        result: { content: [{ type: "text", text: JSON.stringify({ ok: true, item: { id: "demo-item" } }) }] },
      });
    },
  });
  await client.recordDealItem({
    deal: "demo-deal",
    title: "Arrange next call",
    due_on: null,
    bullets: [{ kind: "promised", text: "Arrange next call" }],
    idempotency_key: "demo-record",
  });
  await client.instructDealItem({
    deal: "demo-deal",
    item_id: "demo-item",
    text: "Arrange a call.",
    idempotency_key: "demo-instruct",
  });
  await client.completeDealItem({ deal: "demo-deal", item_id: "demo-item", idempotency_key: "demo-complete" });
  assert.deepEqual(calls, [
    {
      path: "/mcp",
      name: "record-deal-item",
      arguments: {
        deal: "demo-deal",
        title: "Arrange next call",
        due_on: null,
        bullets: [{ kind: "promised", text: "Arrange next call" }],
        idempotency_key: "demo-record",
        source_ref: "app:deal-item:demo-record",
      },
    },
    {
      path: "/mcp",
      name: "instruct-deal-item",
      arguments: { deal: "demo-deal", item_id: "demo-item", text: "Arrange a call.", idempotency_key: "demo-instruct" },
    },
    {
      path: "/mcp",
      name: "complete-deal-item",
      arguments: { deal: "demo-deal", item_id: "demo-item", idempotency_key: "demo-complete" },
    },
  ]);
});

test("the fixture records instructions as status facts and stores later follow-ups as items", async () => {
  const loadedFixtureClientModule: unknown = await import(import.meta.resolve("../js/fixture-client.js"));
  // The fixture adapter does not declare its deal-item methods.
  const { createFixtureClient } = loadedFixtureClientModule as FixtureClientModule;
  const { readFile } = await import("node:fs/promises");
  const seed = await readFile(new URL("../data/board-seed.json", import.meta.url), "utf8");
  const client = await createFixtureClient({
    seedUrl: `data:application/json;base64,${Buffer.from(seed).toString("base64")}`,
    docContext: false,
  });
  const original = structuredClone((await client.getDeal("d14")).deal.items);
  await client.instructDealItem({
    deal: "d14",
    item_id: required(original[0]).id,
    text: "Arrange the call.",
    idempotency_key: "synthetic-instruction",
  });
  assert.equal(required(required((await client.getDeal("d14")).deal.items[0]).bullets.at(-1)).kind, "status");
  await client.recordDealItem({
    deal: "d14",
    title: "Arrange next call",
    due_on: "2026-10-23",
    bullets: [{ kind: "promised", text: "Arrange the next call." }],
    idempotency_key: "synthetic-follow-up",
  });
  const items = (await client.getDeal("d14")).deal.items;
  assert.equal(items.length, original.length + 1);
  assert.deepEqual(
    items.slice(0, original.length).map((i) => i.id),
    original.map((i) => i.id),
  );
  assert.equal(required(items.at(-1)).due_on, "2026-10-23");
  assert.equal(required(items.at(-1)).status, "open");
  assert.equal(required(required(items.at(-1)).bullets[0]).text, "Arrange the next call.");
  await client.recordDealItem({
    deal: "d14",
    title: "Arrange next call",
    due_on: "2026-10-23",
    bullets: [{ kind: "promised", text: "Arrange the next call." }],
    idempotency_key: "synthetic-follow-up",
  });
  assert.equal((await client.getDeal("d14")).deal.items.length, items.length);
});

function required<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
  return value;
}
