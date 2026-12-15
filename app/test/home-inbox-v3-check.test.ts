import assert from "node:assert/strict";
import test from "node:test";
import { type InboxRpc, loadInbox, required } from "./home-check-support.ts";

const { parseSnapshot, createInboxClient, command, shelves } = await loadInbox();
const createLegacyInboxClient = (rpc: InboxRpc) =>
  createInboxClient((name, ...args) =>
    ["read-home-inbox-v5", "read-home-inbox-v4"].includes(name)
      ? Promise.resolve({ error: "unknown_tool" })
      : rpc(name, ...args),
  );
const item = (fields: Record<string, unknown>) => ({
  item_id: "task",
  source_type: "next_action",
  source_id: "task",
  source_version: "source:1",
  source_state: "done",
  title: "Synthetic task",
  activity_at: "2026-11-03T12:00:00Z",
  hold_until: null,
  unseen: false,
  disposition: "settled",
  snoozed_until: null,
  explicit_unsettle: false,
  section: "settled",
  base_version: "opaque:1",
  context_label: null,
  due_on: null,
  open_url: null,
  kind_label: "Task",
  merged_source_ids: [],
  action_id: "00000000-0000-0000-0000-000000000001",
  action_version: 7,
  deal_id: null,
  auto_settled: true,
  ...fields,
});
const snapshot = (items: unknown[]) => ({
  ok: true,
  schema_version: "home-inbox.v3",
  auto_settle_enabled: true,
  working_collapsed: true,
  limit: 1000,
  truncated: false,
  items,
});
for (const source_type of ["next_action", "capture_post_call_action", "email_proposal", "fact_review", "tour_feedback"])
  test(`v3 accepts canonical resolution of ${source_type} outside the working list`, () => {
    const task = ["next_action", "capture_post_call_action"].includes(source_type);
    const parsed = parseSnapshot(
      snapshot([
        item({
          source_type,
          ...(task ? {} : { action_id: null, action_version: null }),
          kind_label:
            source_type === "fact_review"
              ? "Fact review"
              : source_type === "tour_feedback"
                ? "Tour feedback"
                : task
                  ? "Task"
                  : "Reply draft",
        }),
      ]),
    );
    assert.equal("auto_settle_enabled" in parsed ? parsed.auto_settle_enabled : undefined, true);
    assert.equal(required(parsed.items[0]).auto_settled, true);
    assert.equal(shelves(parsed.items).working.length, 0);
    assert.equal(shelves(parsed.items).settled.length, 1);
  });
test("v3 cannot manufacture an automatic resolution from malformed data", () => {
  for (const fields of [
    { auto_settled: undefined },
    { auto_settled: "true" },
    { section: "inbox" },
    { disposition: "inbox" },
    { explicit_unsettle: true },
    { source_state: "working" },
    { source_type: "notification", action_id: null, action_version: null, kind_label: "Update" },
  ])
    assert.throws(() => parseSnapshot(snapshot([item(fields)])), JSON.stringify(fields));
});
test("v3 read and disposition readback preserve opaque command authority", async () => {
  const calls: string[] = [];
  const client = createLegacyInboxClient(async (name) => {
    calls.push(name);
    if (name === "read-home-inbox-v3")
      return snapshot([
        item({ auto_settled: false, explicit_unsettle: true, section: "inbox", base_version: "opaque:2" }),
      ]);
    return {
      ok: true,
      schema_version: "home-inbox-command.v1",
      results: [
        {
          item_id: "task",
          ok: true,
          item: item({ section: "inbox", explicit_unsettle: true, auto_settled: false, base_version: "opaque:2" }),
        },
      ],
    };
  });
  const initial = await client.read();
  const result = required((await client.run(command("unsettle", [required(initial.items[0])])))[0]);
  assert.equal(result.ok, true);
  assert.equal(required(result.ok ? result.item : null).explicit_unsettle, true);
  assert.deepEqual(calls, ["read-home-inbox-v3", "unsettle-home-inbox", "read-home-inbox-v3"]);
});
test("unsupported v3 falls back to explicit v2 without claiming automatic settlement", async () => {
  const calls: string[] = [];
  const client = createLegacyInboxClient(async (name) => {
    calls.push(name);
    if (name === "read-home-inbox-v3")
      throw Object.assign(Error("Unsupported"), { payload: { error: "unknown_tool" } });
    return {
      ...snapshot([item({ auto_settled: undefined, section: "done" })]),
      schema_version: "home-inbox.v2",
      auto_settle_enabled: false,
    };
  });
  const read = await client.read();
  assert.equal("auto_settle_enabled" in read ? read.auto_settle_enabled : undefined, false);
  assert.equal(required(read.items[0]).auto_settled, false);
  assert.deepEqual(calls, ["read-home-inbox-v3", "read-home-inbox-v2"]);
});
for (const code of ["partner_required", "network_error", "invalid_projection"])
  test(`v3 ${code} cannot be concealed by a legacy fallback`, async () => {
    const calls: string[] = [];
    const client = createLegacyInboxClient(async (name) => {
      calls.push(name);
      throw Object.assign(Error(code), { payload: { error: code } });
    });
    await assert.rejects(client.read(), new RegExp(code));
    assert.deepEqual(calls, ["read-home-inbox-v3"]);
  });
test("a failed legacy fallback is attempted once and cannot change schema", async () => {
  for (const payload of [{ error: "unknown_tool" }, snapshot([])]) {
    const calls: string[] = [];
    const client = createLegacyInboxClient(async (name) => {
      calls.push(name);
      if (name === "read-home-inbox-v3" || ("error" in payload && payload.error))
        throw Object.assign(Error("Unsupported"), { payload: { error: "unknown_tool" } });
      return payload;
    });
    await assert.rejects(client.read());
    assert.deepEqual(calls, ["read-home-inbox-v3", "read-home-inbox-v2"]);
  }
});
