import assert from "node:assert/strict";
import test from "node:test";
import type { Action, InboxItem, ItemResult } from "../src/ui/home/inbox.tsx";
import { buildModule, loadInbox, moduleExports, type RpcCall, required, rpcArgs } from "./home-check-support.ts";

const { command, parseItem, parseSnapshot, shelves, createInboxClient, taskCommand, coverCommand } = await loadInbox();

const actionId = "00000000-0000-0000-0000-000000000002";

function item<F extends Record<string, unknown>>(item_id: string, fields?: F) {
  const base = {
    engine_marks: true,
    waiting_version: 0,
    waiting_on: null,
    completed_at: null,
    item_id,
    source_type: "next_action",
    source_id: actionId,
    source_version: "7",
    source_state: "needs_attention",
    title: "Synthetic follow-up",
    activity_at: "2026-10-30T12:00:00Z",
    hold_until: null,
    unseen: false,
    disposition: "inbox",
    snoozed_until: null,
    section: "inbox",
    base_version: "opaque:1",
    context_label: "Demo practice",
    due_on: "2026-11-05",
    open_url: "/deals?deal=00000000-0000-0000-0000-000000000001&focus=next-step",
    kind_label: "Task",
    merged_source_ids: [actionId],
    action_id: actionId,
    action_version: 7,
    deal_id: "00000000-0000-0000-0000-000000000001",
  } satisfies InboxItem;
  return { ...base, ...fields };
}

function successfulResult(result: ItemResult | undefined) {
  if (!result?.ok) throw new Error("Expected a successful Home command");
  return result;
}

function refused(result: ItemResult | undefined) {
  if (!result || result.ok) throw new Error("Expected a Home command refusal");
  return result;
}

const { recordRoutes } = moduleExports<{ recordRoutes: { source(item: Pick<InboxItem, "open_url">): string | null } }>(
  await buildModule("src/ui/home/routes.tsx"),
  { recordRoutes: "object" },
);

const snapshot = (items: unknown[]) => ({
  ok: true,
  schema_version: "home-inbox.v5",
  engine_marks: true,
  truncated: false,
  limit: 1000,
  items,
  working_collapsed: true,
});

test("Client portal cards keep their portal link in Home", () => {
  const deal = "00000000-0000-0000-0000-000000000001";
  const id = "00000000-0000-0000-0000-000000000002";
  const open_url = `/deals?deal=${deal}&tab=client-portal`;
  const card = parseItem(
    item(`notification:${id}`, {
      source_type: "notification",
      source_id: id,
      kind_label: "Client portal",
      due_on: null,
      open_url,
      action_id: null,
      action_version: null,
      checklist_item_ref: `client-portal:upload:${id}`,
    }),
  );
  assert.equal(card.kind_label, "Client portal");
  assert.equal(card.checklistItemRef, undefined);
  assert.equal(recordRoutes.source(card), open_url);
});

test("actor snapshot rejects duplicate identities and refusal is not empty", () => {
  assert.throws(() => parseSnapshot(snapshot([item("next_action:a"), item("next_action:a")])));
  assert.throws(() => parseSnapshot({ ok: false, error: "read_limit_exceeded" }));
  assert.deepEqual(parseSnapshot(snapshot([])).items, []);
});

test("current Working card remains reachable in its shelf", () => {
  const state = parseSnapshot(
    snapshot([
      item("next_action:done", { source_state: "done", section: "done", unseen: true }),
      item("next_action:work", { source_state: "working", section: "working" }),
    ]),
  );
  const placed = shelves(state.items, "next_action:work");
  assert.deepEqual(
    placed.done.map((row) => row.item_id),
    ["next_action:done"],
  );
  assert.equal(required(placed.current).item_id, "next_action:work");
  assert.equal(placed.working.length, 1);
});

test("wire states must be strings and placement uses the canonical section", () => {
  for (const fields of [{ source_state: ["done"] }, { disposition: ["inbox"] }, { section: "unknown" }])
    assert.throws(() => parseSnapshot(snapshot([item("next_action:a", fields)])));
  const state = parseSnapshot(snapshot([item("next_action:a", { source_state: "working", section: "inbox" })]));
  assert.deepEqual(
    shelves(state.items).inbox.map((row) => row.item_id),
    ["next_action:a"],
  );
});

test("Engine v5 preserves producer context, completion identity and opaque versions", () => {
  const parsed = parseSnapshot(
    snapshot([item("next_action:a"), item("next_action:loop", { deal_id: null, context_label: null, open_url: null })]),
  );
  assert.equal(required(parsed.items[0]).action_version, 7);
  assert.equal(required(parsed.items[0]).base_version, "opaque:1");
  assert.equal(required(parsed.items[1]).deal_id, null);
  for (const fields of [
    { action_id: null },
    { action_version: null },
    { action_version: "7" },
    { action_version: -1 },
    { action_version: 1.5 },
    { action_id: "bad" },
    { deal_id: "bad" },
    { deal_id: undefined },
    { action_id: undefined },
    { action_version: undefined },
  ]) {
    assert.throws(() => parseSnapshot(snapshot([item("next_action:bad", fields)])), JSON.stringify(fields));
  }
  assert.doesNotThrow(() =>
    parseSnapshot(
      snapshot([
        item("notification:update", {
          source_type: "notification",
          kind_label: "Update",
          action_id: null,
          action_version: null,
          deal_id: null,
          section: "held",
        }),
      ]),
    ),
  );
  assert.throws(() =>
    parseSnapshot(snapshot([item("notification:update", { source_type: "notification", kind_label: "Update" })])),
  );
});

test("source links use only supported producer destinations", () => {
  for (const open_url of [
    null,
    "javascript:alert(1)",
    "https://example.com",
    "//example.com",
    "/\\example.com",
    "/missing-page",
  ])
    assert.equal(recordRoutes.source(item("next_action:a", { open_url })), null);
  const url = "/deals?deal=00000000-0000-0000-0000-000000000001&focus=next-step";
  assert.equal(recordRoutes.source(item("next_action:a", { open_url: url })), url);
});

test("Engine mark commands retain exact retry identity, handle intervening changes, and stay offline-safe", async () => {
  const future = "2099-01-01T00:00:00Z";
  const target = item("next_action:a", { base_version: "opaque:1" });
  const calls: RpcCall[] = [];
  let attempt = 0;
  let current = item("next_action:a", {
    disposition: "snoozed",
    section: "snoozed",
    snoozed_until: future,
    base_version: "opaque:2",
  });
  const client = createInboxClient(async (name, args) => {
    if (name === "read-home-inbox-v5") return snapshot([current]);
    calls.push({ name, args: structuredClone(args) });
    if (++attempt === 1) throw Error("Response lost");
    return {
      ok: true,
      item_id: target.item_id,
      base_version: "opaque:2",
      previous: { disposition: null, snoozed_until: null },
    };
  });
  const request = command("snooze", [target], future);
  await assert.rejects(client.run(request), /Response lost/);
  const [result] = await client.run(request);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(required(successfulResult(result).item).disposition, "snoozed");

  current = item("next_action:a", { ...current, base_version: "later:3", title: "Edited elsewhere" });
  const [intervened] = await client.run(command("snooze", [target], future));
  assert.equal(refused(intervened).error, "intervening_change");
  assert.equal(required(refused(intervened).current_item).title, "Edited elsewhere");

  const offline = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: false } });
  try {
    const before = calls.length;
    await assert.rejects(client.run(request), /Offline/);
    assert.equal(calls.length, before);
  } finally {
    Object.defineProperty(globalThis, "navigator", required(offline));
  }
});

test("Engine completion receipt authorizes only its exact task version", async () => {
  const calls: RpcCall[] = [];
  const client = createInboxClient(async (name, args) => {
    calls.push({ name, args });
    if (name === "read-home-inbox-v5")
      return snapshot([item("next_action:a", { source_state: "done", section: "done", action_version: 8 })]);
    return { next_step_id: actionId, status: "done", change_id: 8 };
  });
  const [result] = await client.run(taskCommand("complete", item("next_action:a")));
  assert.equal(required(result).ok, true);
  const undo = taskCommand("reopen", required(successfulResult(result).item), successfulResult(result).receipt);
  assert.equal(undo.args.base_version, 8);
  assert.equal(undo.args.action_id, actionId);
  assert.equal(required(calls[0]).name, "end-engine-home-step");
  assert.equal(rpcArgs(required(calls[0]).args).base_version, 7);
  assert.equal(rpcArgs(required(calls[0]).args).resolution, "done");
});

for (const laterVersion of [9, 10])
  for (const lost of [false, true])
    test(`completion cannot authorize a newer version ${laterVersion}, lost response ${lost}`, async () => {
      const writes: unknown[] = [];
      const client = createInboxClient(async (name, args) => {
        if (name === "read-home-inbox-v5")
          return snapshot([
            item("next_action:a", { source_state: "done", section: "done", action_version: laterVersion }),
          ]);
        writes.push(structuredClone(args));
        if (lost && writes.length === 1) throw Error("Response lost");
        return { next_step_id: actionId, status: "done", change_id: 8 };
      });
      const request = taskCommand("complete", item("next_action:a"));
      if (lost) await assert.rejects(client.run(request), /Response lost/);
      const [result] = await client.run(request);
      assert.equal(required(result).ok, false);
      assert.equal(refused(result).error, "intervening_change");
      assert.equal(required(refused(result).current_item).action_version, laterVersion);
      if (lost) assert.deepEqual(writes[0], writes[1]);
    });

for (const invalid of [
  {},
  { change_id: 7 },
  { change_id: null },
  { next_step_id: "00000000-0000-0000-0000-000000000099", change_id: 8 },
])
  test(`invalid Engine completion receipt refuses confirmation and retains exact retry ${JSON.stringify(invalid)}`, async () => {
    const calls: RpcCall[] = [];
    let valid = false;
    const client = createInboxClient(async (name, args) => {
      calls.push({ name, args: structuredClone(args) });
      if (name === "read-home-inbox-v5")
        return snapshot([item("next_action:a", { source_state: "done", section: "done", action_version: 8 })]);
      return valid
        ? { next_step_id: actionId, status: "done", change_id: 8 }
        : { next_step_id: actionId, status: "done", ...invalid };
    });
    const request = taskCommand("complete", item("next_action:a"));
    await assert.rejects(client.run(request), /Task change could not be confirmed/);
    assert.deepEqual(
      calls.map((call) => call.name),
      ["end-engine-home-step"],
      "invalid receipts cannot authorize readback",
    );
    assert.throws(() => taskCommand("reopen", item("next_action:a")), /Can't undo/);
    valid = true;
    const [result] = await client.run(request);
    assert.deepEqual(calls[1], calls[0]);
    assert.equal(required(result).ok, true);
    assert.throws(
      () =>
        taskCommand("reopen", required(successfulResult(result).item), {
          ...required(successfulResult(result).receipt),
          action_id: "00000000-0000-0000-0000-000000000099",
        }),
      /Can't undo/,
    );
    assert.throws(
      () => taskCommand("complete", item("next_action:working", { source_state: "working" })),
      /cannot be marked done/,
    );
  });

test("v5 watch notification routes to its exact client record", async () => {
  const url = "/clients?record=00000000-0000-4000-8000-000000000002";
  const card = item("notification:watch", {
    source_type: "notification",
    source_id: "00000000-0000-4000-8000-000000000009",
    kind_label: "Update",
    open_url: url,
    action_id: null,
    action_version: null,
    waiting_version: 0,
    waiting_on: null,
  });
  const client = createInboxClient(async (name) => {
    assert.equal(name, "read-home-inbox-v5");
    return snapshot([card]);
  });
  const parsed = await client.read();
  assert.equal(recordRoutes.source(required(parsed.items[0])), url);
  for (const open_url of [
    "/clients",
    "/clients?record=bad",
    "/clients?record=",
    "/clients?record=00000000-0000-4000-8000-000000000002&record=00000000-0000-4000-8000-000000000003",
  ])
    assert.equal(recordRoutes.source({ ...required(parsed.items[0]), open_url }), null);
  for (const open_url of ["/deals?deal=demo", "/calls?session=demo", "/doc-chats?conversation=demo"])
    assert.equal(recordRoutes.source({ ...required(parsed.items[0]), open_url }), open_url);
  for (const open_url of ["/updates", "/updates?notification=demo", "/notifications?watch=demo"])
    assert.equal(recordRoutes.source({ ...required(parsed.items[0]), open_url }), null);
});

test("engine Home returns previously hidden work and wakes a snooze through unsnooze", async () => {
  const target = item("next_action:example", {
    disposition: "settled",
    section: "settled",
    waiting_version: 0,
    waiting_on: null,
  });
  const engineSnapshot = snapshot([target]);
  const parsed = required(parseSnapshot(engineSnapshot).items[0]);
  assert.equal(parsed.section, "inbox");
  assert.equal(parsed.disposition, "inbox");
  assert.equal(parsed.base_version, target.base_version);
  const calls: unknown[] = [];
  const client = createInboxClient(async (name, args) => {
    if (name === "read-home-inbox-v5") return engineSnapshot;
    calls.push(rpcArgs(args).action);
    return {
      ok: true,
      item_id: target.item_id,
      base_version: target.base_version,
      previous: { disposition: "snoozed", snoozed_until: "2099-01-01T00:00:00Z" },
    };
  });
  await client.run(command("unsnooze", [parsed]));
  assert.deepEqual(calls, ["unsnooze"]);
});

test("Home accepts only Engine mark actions and rejects retired settlement actions", () => {
  const card = item("next_action:example");
  for (const action of ["settle", "unsettle"]) {
    assert.throws(() => Reflect.apply(command, undefined, [action, [card]]), /unavailable/);
  }
  for (const action of ["unsnooze", "done", "undo_done"] satisfies Action[]) {
    assert.equal(command(action, [card]).action, action);
  }
  assert.throws(() => command("snooze", [card]), /future snooze time/);
});

const { restoreMark } = moduleExports<Pick<typeof import("../src/ui/home/engine-marks.ts"), "restoreMark">>(
  await buildModule("src/ui/home/engine-marks.ts"),
  { restoreMark: "function" },
);
const future = "2099-01-01T00:00:00Z";
const expired = "2001-01-01T00:00:00Z";
for (const [disposition, snoozed_until, expected] of [
  ["snoozed", null, null],
  [null, future, null],
  ["settled", future, null],
  ["snoozed", "invalid", null],
  ["snoozed", expired, { action: "unsnooze" }],
  ["snoozed", future, { action: "snooze", until: future }],
  ["settled", null, { action: "unsnooze" }],
  [null, null, { action: "unsnooze" }],
] satisfies [string | null, string | null, { action: Action; until?: string } | null][])
  test(`engine Undo for previous ${disposition} with deadline ${snoozed_until}`, async () => {
    const target = item("next_action:example", {
      waiting_version: 0,
      waiting_on: null,
    } satisfies Partial<InboxItem>);
    const saved = {
      ...target,
      base_version: "opaque:2",
      disposition: "snoozed",
      section: "snoozed",
      snoozed_until: future,
    };
    const calls: RpcCall[] = [];
    const client = createInboxClient(async (name, args) => {
      calls.push({ name, args });
      if (name === "read-home-inbox-v5") return snapshot([saved]);
      return {
        ok: true,
        item_id: target.item_id,
        base_version: saved.base_version,
        previous: { disposition, snoozed_until },
      };
    });
    const request = command("snooze", [target], future);
    if (!expected) {
      await assert.rejects(client.run(request), /Home change could not be confirmed/);
      assert.deepEqual(
        calls.map((call) => call.name),
        ["save-engine-home-mark"],
      );
      return;
    }
    const [result] = await client.run(request);
    assert.equal(required(result).ok, true);
    const change = required(restoreMark(required(successfulResult(result).undo)));
    assert.deepEqual(change, expected);
    const undo = command(
      change.action,
      [required(successfulResult(result).item)],
      "until" in change ? change.until : undefined,
    );
    await client.run(undo);
    assert.notEqual(undo.args.idempotency_key, request.args.idempotency_key);
    const writes = calls.filter((call) => call.name === "save-engine-home-mark").map((call) => call.args);
    assert.deepEqual(writes, [
      {
        item_id: target.item_id,
        base_version: target.base_version,
        idempotency_key: request.args.idempotency_key,
        action: "snooze",
        until: future,
      },
      {
        item_id: target.item_id,
        base_version: saved.base_version,
        idempotency_key: undo.args.idempotency_key,
        ...expected,
      },
    ]);
  });

type DropFields = {
  home_mark_drop?: boolean | undefined;
  home_proposal_drop?: boolean | undefined;
  reply_draft_id?: string;
  reply_draft_status?: string;
  failure_reason?: string;
  suggestions?: { id: string }[];
  source_state?: InboxItem["source_state"];
  source_version?: string;
};
type DropFixture = Pick<InboxItem, "item_id" | "base_version"> & {
  source_type: string;
  kind_label: string;
} & DropFields;
const { dropCommand, dropTarget, rememberChoices } = moduleExports<{
  dropCommand(item: DropFixture, reason: string): ReturnType<typeof import("../src/ui/home/inbox.tsx").dropCommand>;
  dropTarget(item: DropFixture): ReturnType<typeof import("../src/ui/home/inbox.tsx").dropTarget>;
  rememberChoices(item: object): ReturnType<typeof import("../src/ui/home/inbox.tsx").rememberChoices>;
}>(await buildModule("src/ui/home/inbox.tsx"), {
  dropCommand: "function",
  dropTarget: "function",
  rememberChoices: "function",
});

test("Not mine offers the card's email sender, its domain and its deal", () => {
  const card = item("suggestion:00000000-0000-0000-0000-000000000001");
  const deal = { id: "00000000-0000-0000-0000-000000000009", name: "Demo Dental" };
  assert.deepEqual(
    rememberChoices({
      ...card,
      source_activity: { kind: "email", sender: " Casey@Vendor.Example.Test " },
      display_deal: deal,
    }),
    [
      { scope: "sender_email", match_value: "casey@vendor.example.test" },
      { scope: "sender_domain", match_value: "vendor.example.test" },
      { scope: "deal", match_value: deal.id, label: deal.name },
    ],
  );
  assert.deepEqual(
    rememberChoices({ ...card, source_activity: { kind: "call", sender: "casey@vendor.example.test" } }),
    [],
  );
  assert.deepEqual(rememberChoices({ ...card, source_activity: { kind: "email", sender: "Casey Example" } }), []);
});

test("engine card Drop selects the reason-bearing door and confirms no Undo receipt", async () => {
  const id = "00000000-0000-0000-0000-000000000001";
  const base = item(`next_action:${id}`, { action_id: id });
  const draft = {
    ...base,
    item_id: `reply_draft:${id}`,
    source_type: "email_proposal",
    source_version: "3",
    reply_draft_id: id,
    reply_draft_status: "pending",
  };
  const suggestion = {
    ...base,
    item_id: `suggestion:${id}`,
    source_type: "email_proposal",
    suggestions: [{ id }],
    home_proposal_drop: true,
  };
  const update = {
    ...base,
    item_id: `notification:${id}`,
    source_type: "notification",
    kind_label: "Update",
    home_mark_drop: true,
  };
  assert.equal(dropTarget({ ...suggestion, home_proposal_drop: undefined }), null);
  assert.equal(dropTarget({ ...update, home_mark_drop: undefined }), null);
  assert.equal(dropTarget({ ...update, source_type: "fact_review", kind_label: "Fact review" }), null);
  assert.throws(() => dropCommand(base, "   "));

  for (const [card, verb, receipt] of [
    [base, "end-engine-home-step", { next_step_id: id, status: "cancelled" }],
    [draft, "dismiss-engine-home-draft", { draft_id: id, status: "dismissed" }],
    [suggestion, "decide-engine-home-proposal", { proposal_id: id, status: "dismissed" }],
    [update, "save-engine-home-mark", { ok: true, item_id: update.item_id }],
  ] satisfies [DropFixture, string, object][]) {
    const calls: [string, unknown][] = [];
    const client = createInboxClient(async (name, args) => {
      if (name === "read-home-inbox-v5") return snapshot([]);
      calls.push([name, args]);
      if (calls.length === 1) throw Error("Response lost");
      return receipt;
    });
    const cmd = dropCommand(card, "  Work moved.  ");
    await assert.rejects(client.run(cmd), /Response lost/);
    const [result] = await client.run(cmd);
    assert.equal(required(result).ok, true);
    assert.equal(successfulResult(result).item, null);
    assert.equal(successfulResult(result).undo, undefined);
    assert.deepEqual(calls[0], calls[1]);
    assert.equal(required(calls[1])[0], verb);
    assert.equal(rpcArgs(required(calls[1])[1]).reason, "Work moved.");
  }
});

test("a grouped card writes every step it covers under its own key and reports each result", async () => {
  const ids = [11, 12, 13, 14].map((n) => `00000000-0000-0000-0000-0000000000${n}`);
  const covers = ids.map((id, index) => ({
    item_id: `next_action:${id}`,
    base_version: `${index + 3}:0:inbox`,
    action_id: id,
    action_version: index + 3,
    record_name: null,
  }));
  const card = item(required(covers[0]).item_id, {
    action_id: ids[0],
    action_version: 3,
    base_version: required(covers[0]).base_version,
    merged_source_ids: ids,
    covers,
  });
  assert.equal(required(parseItem(card).covers).length, 4);
  assert.equal(parseItem({ ...card, covers: undefined }).covers, undefined, "a card without covers is its own step");
  assert.equal(parseItem({ ...card, covers: [covers[0]] }).covers, undefined);
  assert.deepEqual(
    required(parseItem({ ...card, covers: covers.map((entry) => ({ ...entry, record_name: "" })) }).covers).map(
      (entry) => entry.record_name,
    ),
    [null, null, null, null],
    "a blank record name reads as none",
  );
  assert.throws(() => parseItem({ ...card, covers: covers.slice(1) }), /unreadable reminders/);
  const until = new Date(Date.now() + 3_600_000).toISOString();
  for (const [change, verb] of [
    [{ change: "complete" }, "end-engine-home-step"],
    [{ change: "drop", reason: " Work moved. " }, "end-engine-home-step"],
    [{ change: "snooze", until }, "save-engine-home-mark"],
  ] satisfies [Parameters<typeof coverCommand>[1], string][]) {
    const calls: Record<string, unknown>[] = [];
    const client = createInboxClient(async (name, value) => {
      if (name === "read-home-inbox-v5") return snapshot([]);
      const args = rpcArgs(value);
      calls.push(args);
      const target =
        args.id ?? (typeof args.item_id === "string" ? args.item_id.slice("next_action:".length) : undefined);
      if (target === ids[1]) return { error: "step_ended", http_status: 409 };
      if (target === ids[2]) return { error: "version_conflict", http_status: 409 };
      return args.id
        ? { next_step_id: args.id, status: args.resolution, change_id: 9 }
        : {
            ok: true,
            item_id: args.item_id,
            base_version: "next",
            previous: { disposition: null, snoozed_until: null },
          };
    });
    const results = await client.run(coverCommand(covers, change));
    assert.equal(calls.length, 4, `${change.change} writes each covered step`);
    assert.equal(new Set(calls.map((args) => args.idempotency_key)).size, 4, "each step has its own retry key");
    if (verb === "end-engine-home-step")
      assert.deepEqual(
        calls.map((args) => [args.id, args.base_version, args.resolution, args.reason]),
        covers.map((c) => [
          c.action_id,
          c.action_version,
          change.change === "drop" ? "cancelled" : "done",
          change.reason?.trim(),
        ]),
      );
    else
      assert.deepEqual(
        calls.map((args) => [args.item_id, args.base_version, args.until]),
        covers.map((c) => [c.item_id, c.base_version, until]),
      );
    assert.deepEqual(
      results.map((result) => required(result).ok),
      [true, change.change !== "snooze", false, true],
      "a step already ended counts as finished; a refusal is reported for that step only",
    );
  }
  assert.throws(() => coverCommand(covers, { change: "drop", reason: " " }));
});

test("engine inbox cards drop through the route the engine accepts, with no Drop on Tour feedback or Fact review", () => {
  const id = "00000000-0000-0000-0000-000000000001";
  const engine = (item_id: string, source_type: string, kind_label: string, fields: DropFields = {}) =>
    item(item_id, {
      source_type,
      kind_label,
      section: "inbox",
      source_state: "needs_attention",
      home_mark_drop: true,
      home_proposal_drop: true,
      action_id: null,
      action_version: null,
      ...fields,
    });
  const pendingReply = engine(`reply_draft:${id}`, "email_proposal", "Reply draft", {
    source_version: "2",
    reply_draft_id: id,
    reply_draft_status: "pending",
  });
  const failedReply = (failure_reason: string) =>
    engine(`reply_draft:${id}`, "email_proposal", "Reply draft", {
      source_state: "failed",
      source_version: "3",
      reply_draft_id: id,
      reply_draft_status: "failed",
      failure_reason,
    });
  const bareSuggestion = engine(`suggestion:${id}`, "email_proposal", "Suggestion");
  assert.deepEqual(dropTarget(engine(`capture_post_call_action:${id}`, "capture_post_call_action", "Call follow-up")), {
    kind: "mark",
  });
  assert.deepEqual(dropTarget(engine(`notification:${id}`, "notification", "Update")), { kind: "mark" });
  assert.deepEqual(dropTarget(pendingReply), { kind: "draft", id, version: 2 });
  assert.deepEqual(dropTarget(bareSuggestion), { kind: "suggestions", ids: [id] });
  assert.deepEqual(dropTarget(failedReply("invalid_submission")), { kind: "mark" });
  for (const reason of ["aborted_before_dispatch", "submission_recipients_invalid", "unconfirmed_after_30"])
    assert.equal(dropTarget(failedReply(reason)), null, reason);
  assert.equal(dropTarget({ ...failedReply("invalid_submission"), home_mark_drop: undefined }), null);
  assert.equal(dropTarget({ ...pendingReply, reply_draft_status: "approved" }), null);
  assert.equal(dropTarget({ ...bareSuggestion, home_proposal_drop: undefined }), null);
  assert.equal(dropTarget({ ...bareSuggestion, suggestions: [{ id }], home_proposal_drop: undefined }), null);
  assert.equal(dropTarget(engine(`notification:${id}`, "notification", "Tour feedback")), null);
  assert.equal(dropTarget(engine(`tour_feedback:${id}`, "tour_feedback", "Tour feedback")), null);
  assert.equal(dropTarget(engine(`notification:${id}`, "notification", "Fact review")), null);
  assert.equal(dropTarget(engine(`notification:${id}`, "fact_review", "Update")), null);
});

test("engine suggestion refusals say drop, never dismiss", async () => {
  const { proposalRefusal } = moduleExports<Pick<typeof import("../src/ui/home/engine-review.ts"), "proposalRefusal">>(
    await buildModule("src/ui/home/engine-review.ts"),
    { proposalRefusal: "function" },
  );
  for (const payload of [
    { http_status: 409, error: "version_conflict", current_stage: "x" },
    { http_status: 409, error: "version_conflict" },
    { http_status: 409, error: "open_step_exists" },
    { http_status: 422, error: "other" },
  ]) {
    const text = proposalRefusal({ payload });
    assert.match(required(text), /drop/i, payload.error);
    assert.doesNotMatch(required(text), /ismiss/, payload.error);
  }
});

test("engine Home v5 reads open and completed work without settlement fields", () => {
  const open = item("next_action:open", { waiting_version: 0, waiting_on: null });
  const done = {
    ...open,
    item_id: "next_action:done",
    source_state: "done",
    section: "done",
    completed_at: "2026-11-19T18:00:00Z",
  };
  const read = parseSnapshot(snapshot([open, done]));
  assert.deepEqual(
    read.items.map((row) => row.section),
    ["inbox", "done"],
  );
  assert.equal("auto_settle_enabled" in read, false);
  for (const row of read.items) {
    assert.equal("explicit_unsettle" in row, false);
    assert.equal("auto_settled" in row, false);
  }
});

test("parseSnapshot rejects retired pre-Engine v2/v3/v4 snapshots and v5 without engine_marks", async () => {
  const engineItem = item("next_action:00000000-0000-0000-0000-000000000002");
  for (const retired of [
    {
      ok: true,
      schema_version: "home-inbox.v2",
      truncated: false,
      limit: 1000,
      working_collapsed: true,
      auto_settle_enabled: false,
      items: [engineItem],
    },
    {
      ok: true,
      schema_version: "home-inbox.v3",
      truncated: false,
      limit: 1000,
      working_collapsed: true,
      auto_settle_enabled: true,
      items: [engineItem],
    },
    {
      ok: true,
      schema_version: "home-inbox.v4",
      truncated: false,
      limit: 1000,
      working_collapsed: true,
      auto_settle_enabled: true,
      items: [engineItem],
    },
    {
      ok: true,
      schema_version: "home-inbox.v5",
      truncated: false,
      limit: 1000,
      working_collapsed: true,
      auto_settle_enabled: true,
      items: [engineItem],
    },
    {
      ok: true,
      schema_version: "home-inbox.v5",
      truncated: false,
      limit: 1000,
      working_collapsed: true,
      items: [engineItem],
    },
  ]) {
    assert.throws(() => parseSnapshot(retired), /Inbox unavailable/, JSON.stringify(retired.schema_version));
  }
  const calls: string[] = [];
  const client = createInboxClient(async (name) => {
    calls.push(name);
    return { error: "unknown_tool" };
  });
  await assert.rejects(client.read(), /Inbox unavailable/);
  assert.deepEqual(calls, ["read-home-inbox-v5"]);
});

test("dashboardCards excludes completed items without an explicit tile", async () => {
  const { dashboardCards } = moduleExports<{
    dashboardCards: (
      items: readonly InboxItem[],
      today?: string,
    ) => { reminders: InboxItem[]; inbox: InboxItem[]; waiting: InboxItem[] };
  }>(await buildModule("src/ui/home/sections.tsx"), { dashboardCards: "function" });
  const active = parseItem(item(`next_action:${actionId}`, { due_on: "2026-11-05" }));
  const done = parseItem(
    item("next_action:00000000-0000-0000-0000-000000000003", {
      action_id: "00000000-0000-0000-0000-000000000003",
      source_state: "done",
      section: "inbox",
      due_on: "2026-11-05",
      completed_at: "2026-11-05T12:00:00Z",
    }),
  );
  const tiles = dashboardCards([active, done], "2026-11-05");
  assert.deepEqual(
    tiles.reminders.map((row) => row.item_id),
    [active.item_id],
  );
  assert.deepEqual(tiles.inbox, []);
  assert.deepEqual(tiles.waiting, []);
});
