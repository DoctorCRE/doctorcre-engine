import assert from "node:assert/strict";
import test from "node:test";
import type { InboxItem } from "../src/ui/home/inbox.tsx";
import type { ActionArgs } from "../src/ui/home/task-done.ts";
import { buildModule, loadInbox, moduleExports, required, rpcArgs } from "./home-check-support.ts";

const { parseActionReceipt, completeAction, complete, retain } = moduleExports<
  Pick<typeof import("../src/ui/home/task-done.ts"), "parseActionReceipt" | "completeAction" | "complete" | "retain">
>(await buildModule("src/ui/home/task-done.ts"), {
  parseActionReceipt: "function",
  completeAction: "function",
  complete: "function",
  retain: "function",
});
const { createInboxClient, taskCommand } = await loadInbox();
const event = "00000000-0000-4000-8000-000000000009";
const args = {
  action_id: "00000000-0000-4000-8000-000000000002",
  base_version: 1,
  idempotency_key: "00000000-0000-4000-8000-000000000003",
};
const receipt = { ok: true, action_id: args.action_id, version: 2, status: "done", completion_event_id: event };
for (const [name, fields] of [
  ["absent", { completion_event_id: undefined }],
  ["null", { completion_event_id: null }],
  ["malformed", { completion_event_id: "bad" }],
  ["number", { completion_event_id: 4 }],
  ["unrelated", { action_id: event }],
  ["contradictory", { status: "open" }],
  ["stale", { version: 1 }],
  ["unsafe", { version: Number.MAX_SAFE_INTEGER + 1 }],
] satisfies [string, Record<string, unknown>][]) {
  test(`done refuses ${name} receipt`, async () => {
    const value: Record<string, unknown> = { ...receipt, ...fields };
    if (name === "absent") delete value.completion_event_id;
    assert.throws(() => parseActionReceipt(value, args, "done"));
    await assert.rejects(completeAction({ completeOneAction: async () => value }, args));
  });
}
test("completeAction retries exact request after missing event", async () => {
  const writes: unknown[] = [];
  const client = {
    completeOneAction: async (value: ActionArgs) => {
      writes.push(structuredClone(value));
      return writes.length === 1 ? { ok: true, action_id: args.action_id, version: 2, status: "done" } : receipt;
    },
  };
  await assert.rejects(completeAction(client, args));
  assert.equal((await completeAction(client, args)).completion_event_id, event);
  assert.deepEqual(writes, [args, args]);
});
test("reopen admits only the original completion event", () => {
  const reopen = { ...args, base_version: 2, completion_event_id: event };
  assert.equal(
    parseActionReceipt({ ...receipt, version: 3, status: "open" }, reopen, "open").completion_event_id,
    event,
  );
  for (const completion_event_id of [undefined, null, "bad", args.action_id])
    assert.throws(() =>
      parseActionReceipt({ ...receipt, version: 3, status: "open", completion_event_id }, reopen, "open"),
    );
});
const item = (
  fields: Partial<Extract<InboxItem, { source_type: "next_action" | "capture_post_call_action" }>> = {},
): InboxItem => ({
  engine_marks: true,
  waiting_version: 0,
  waiting_on: null,
  completed_at: null,
  item_id: `next_action:${args.action_id}`,
  source_type: "next_action",
  source_id: args.action_id,
  source_version: "1",
  source_state: "needs_attention",
  title: "Synthetic task",
  activity_at: "2026-10-30T12:00:00Z",
  hold_until: null,
  unseen: false,
  disposition: "inbox",
  snoozed_until: null,
  section: "inbox",
  base_version: "opaque:1",
  context_label: null,
  due_on: null,
  open_url: null,
  kind_label: "Task",
  merged_source_ids: [args.action_id],
  action_id: args.action_id,
  action_version: 1,
  deal_id: null,
  ...fields,
});
test("actual Home client requires Engine completion confirmation before readback and recovers by exact replay", async () => {
  let attempts = 0,
    reads = 0;
  const writes: unknown[] = [];
  const current = item({ source_state: "done", section: "done", action_version: 2 });
  const client = createInboxClient(async (name, value) => {
    if (name === "read-home-inbox-v5") {
      reads++;
      return {
        ok: true,
        schema_version: "home-inbox.v5",
        engine_marks: true,
        truncated: false,
        limit: 1000,
        items: [current],
        working_collapsed: true,
      };
    }
    writes.push(structuredClone(value));
    if (name === "reopen-engine-home-step") {
      Object.assign(current, { source_state: "needs_attention", section: "inbox", action_version: 3 });
      return { next_step_id: args.action_id, status: "open", change_id: 3 };
    }
    return ++attempts === 1
      ? { next_step_id: args.action_id, status: "done" }
      : { next_step_id: args.action_id, status: "done", change_id: 2 };
  });
  const request = taskCommand("complete", item());
  await assert.rejects(client.run(request));
  assert.equal(reads, 0);
  const result = required((await client.run(request))[0]);
  assert.equal(result.ok, true);
  assert.deepEqual(writes[0], writes[1]);
  const undone = required((await client.run(taskCommand("reopen", required(result.item), result.receipt)))[0]);
  assert.equal(undone.ok, true);
  assert.equal(rpcArgs(writes[2]).base_version, 2);
});

test("Home readback failure retains request and stale version refreshes before a new write", async () => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM(
    `<main><button data-task-done="${args.action_id}" data-deal="synthetic" data-version="1">Done</button></main>`,
  );
  const host = required(dom.window.document.querySelector("main"));
  const button = required(host.querySelector("button"));
  const snapshot = { details: new Map([["synthetic", { next_actions: [{ id: args.action_id, status: "open" }] }]]) };
  let reads = 0,
    updates = 0;
  const writes: unknown[] = [];
  const client = {
    completeOneAction: async (value: ActionArgs) => {
      writes.push(structuredClone(value));
      return writes.length === 3 ? { error: "version_conflict" } : receipt;
    },
    getDeal: async () => {
      if (++reads === 1) throw Error("Read unavailable");
      return { next_actions: [{ id: args.action_id, status: writes.length === 3 ? "open" : "done" }] };
    },
  };
  await complete(
    host,
    button,
    client,
    () => updates++,
    () => true,
    snapshot,
  );
  assert.equal(updates, 0);
  await complete(
    host,
    button,
    client,
    () => updates++,
    () => true,
    snapshot,
  );
  assert.equal(updates, 1);
  assert.deepEqual(writes[0], writes[1]);
  await complete(
    host,
    button,
    client,
    () => updates++,
    () => true,
    snapshot,
  );
  assert.equal(updates, 2);
  assert.notEqual(rpcArgs(writes[2]).idempotency_key, rpcArgs(writes[1]).idempotency_key);
  assert.match(required(host.textContent), /changed/);
  const fresh = { details: new Map([["synthetic", { next_actions: [] }]]) };
  retain(host, fresh);
  assert.equal(required(fresh.details.get("synthetic")).next_actions.length, 0);
  dom.window.close();
});
test("unavailable task operation retires controls and stops subsequent writes", async () => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM(
    `<main><button data-task-done="${args.action_id}" data-deal="synthetic" data-version="1">Done</button></main>`,
  );
  const host = required(dom.window.document.querySelector("main"));
  const button = required(host.querySelector("button"));
  let writes = 0;
  const client = {
    completeOneAction: async () => {
      writes++;
      throw Object.assign(Error("Unavailable"), { rpcCode: -32601 });
    },
    getDeal: async () => {
      throw Error("Unexpected read");
    },
  };
  await complete(
    host,
    button,
    client,
    () => assert.fail("Unexpected update"),
    () => true,
    null,
  );
  assert.equal(host.querySelector("button"), null);
  await complete(
    host,
    button,
    client,
    () => assert.fail("Unexpected update"),
    () => true,
    null,
  );
  assert.equal(writes, 1);
  dom.window.close();
});
test("disposed Home ignores a late completion reply", async () => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM(
    `<main><button data-task-done="${args.action_id}" data-deal="synthetic" data-version="1">Done</button></main>`,
  );
  const host = required(dom.window.document.querySelector("main"));
  const button = required(host.querySelector("button"));
  const { promise: pending, resolve: release } = Promise.withResolvers<typeof receipt>();
  let current = true;
  const request = complete(
    host,
    button,
    {
      completeOneAction: () => pending,
      getDeal: async () => ({ next_actions: [{ id: args.action_id, status: "done" }] }),
    },
    () => assert.fail("Disposed view updated"),
    () => current,
    null,
  );
  current = false;
  host.remove();
  release(receipt);
  await request;
  dom.window.close();
});
