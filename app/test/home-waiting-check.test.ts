import assert from "node:assert/strict";
import test from "node:test";
import { buildModule, loadInbox, moduleExports, record, required } from "./home-check-support.ts";

const api = await loadInbox();
const { fixtureInboxRpc } = moduleExports<{ fixtureInboxRpc(): (name: string, args: unknown) => Promise<unknown> }>(
  await buildModule("src/ui/home/fixture.tsx"),
  { fixtureInboxRpc: "function" },
);
async function fixtureSnapshot() {
  const value: unknown = await fixtureInboxRpc()("read-home-inbox-v5", {});
  if (!record(value) || !Array.isArray(value.items)) throw new Error("Expected v5 fixture card rows");
  const items: unknown[] = value.items;
  return {
    ...value,
    items: items.map((row) => {
      if (!record(row)) throw new Error("Expected a fixture card");
      return row;
    }),
  };
}
test("v5 unsupported falls back through every legacy version only for unknown_tool", async () => {
  for (const supported of ["v5", "v4", "v3", "v2"]) {
    const calls: string[] = [];
    const rpc = fixtureInboxRpc();
    const client = api.createInboxClient(async (name, args) => {
      calls.push(name);
      return name === `read-home-inbox-${supported}` ? rpc(name, args) : { error: "unknown_tool" };
    });
    const snapshot = await client.read();
    assert.equal(snapshot.schema_version, `home-inbox.${supported}`);
    assert.deepEqual(
      calls,
      ["v5", "v4", "v3", "v2"]
        .slice(0, ["v5", "v4", "v3", "v2"].indexOf(supported) + 1)
        .map((v) => `read-home-inbox-${v}`),
    );
  }
});
test("malformed v5 waiting identity never falls back to a legacy read", async () => {
  const snapshot = await fixtureSnapshot();
  for (const fields of [{ waiting_version: undefined }, { waiting_on: undefined }, { waiting_version: -1 }]) {
    const calls: string[] = [];
    const client = api.createInboxClient(async (name) => {
      calls.push(name);
      return { ...snapshot, items: [{ ...snapshot.items[0], ...fields }] };
    });
    await assert.rejects(client.read(), /Waiting/);
    assert.deepEqual(calls, ["read-home-inbox-v5"]);
  }
});
test("the Home fixture supplies a valid waiting identity", async () => {
  const snapshot = await fixtureSnapshot();
  assert.equal(api.parseSnapshot(snapshot).schema_version, "home-inbox.v5");
  assert.ok(snapshot.items.every((item) => Number.isSafeInteger(item.waiting_version)));
});

test("v5 accepts only scalar waiting kinds and names for available identities", async () => {
  const snapshot = await fixtureSnapshot();
  const row = required(snapshot.items[0]);
  const party = { kind: "party", id: row.action_id, available: true, display_name: "Example Company" };
  function parse(identity: unknown) {
    const waiting_on = { identity, version: 1, reason: "Awaiting terms", evidence: ["Requested terms"] };
    const items = [{ ...row, waiting_version: 1, waiting_on }];
    return required(required(api.parseSnapshot({ ...snapshot, items }).items[0]).waiting_on).identity;
  }
  const actor = { ...party, kind: "actor", available: false, display_name: null };
  for (const identity of [party, actor]) assert.deepEqual(parse(identity), identity);
  for (const identity of [
    { ...party, kind: ["party"] },
    { ...party, available: false },
    { ...actor, available: true },
  ])
    assert.throws(() => parse(identity), /Waiting identity unavailable/);
});
