import assert from "node:assert/strict";
import test from "node:test";
import { Ajv } from "ajv";
import fixture from "./fixtures/home-review-call-contract.json" with { type: "json" };

type Idempotent = { idempotency_key: string };
type Receipt = { ok: boolean; event_id: string };
type Retained = Idempotent & { fields?: { title: string } };
type CallArgs = Idempotent & { session_id?: string; expected_source_version?: string };
type Transport = (path: string, init: { body: string }) => Promise<Response>;
type Client = {
  createNationalAccount(args: { name: string; idempotency_key: string }): Promise<unknown>;
  reviewCallOutcome(args: { session_id: string; expected_source_version: string }): Promise<unknown>;
};

type RetainedCommandsModule = {
  createRetainedCommands(options: { newKey?: () => string; scope?: () => string | Promise<string> }): {
    send<A extends object, R>(
      record: string,
      args: A,
      send: (request: A & Idempotent) => Promise<R>,
      verb?: string,
    ): Promise<R>;
    pending(record: string): Retained | null;
    details(record: string): unknown;
  };
};
function isRetainedCommandsModule(value: unknown): value is RetainedCommandsModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createRetainedCommands" in value &&
    typeof value.createRetainedCommands === "function"
  );
}
const retainedCommands: unknown = await import(import.meta.resolve("../src/ui/js/retained-commands.ts"));
if (!isRetainedCommandsModule(retainedCommands))
  throw new Error("Missing expected exports from ../src/ui/js/retained-commands.ts");
const { createRetainedCommands } = retainedCommands;
type LiveClientModule = {
  createLiveClient(options: { docContext?: boolean; fetchImpl: Transport }): Client;
};
function isLiveClientModule(value: unknown): value is LiveClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createLiveClient" in value &&
    typeof value.createLiveClient === "function"
  );
}
const liveClient: unknown = await import(import.meta.resolve("../src/ui/js/live-client.ts"));
if (!isLiveClientModule(liveClient)) throw new Error("Missing expected exports from ../src/ui/js/live-client.ts");
const { createLiveClient } = liveClient;
function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}
function callArguments(body: string): CallArgs {
  const message: unknown = JSON.parse(body);
  if (
    typeof message !== "object" ||
    message === null ||
    !("params" in message) ||
    typeof message.params !== "object" ||
    message.params === null ||
    !("arguments" in message.params)
  ) {
    throw new Error("Expected command arguments");
  }
  const args = message.params.arguments;
  if (!isCallArgs(args)) throw new Error("Expected a keyed command");
  return args;
}

function isCallArgs(args: unknown): args is CallArgs {
  return (
    typeof args === "object" &&
    args !== null &&
    "idempotency_key" in args &&
    typeof args.idempotency_key === "string" &&
    (!("session_id" in args) || typeof args.session_id === "string") &&
    (!("expected_source_version" in args) || typeof args.expected_source_version === "string")
  );
}

test("a committed write with a lost reply replays its exact frozen request and receipt", async () => {
  let keys = 0,
    scope = "session-a";
  const commands = createRetainedCommands({ newKey: () => `key-${++keys}`, scope: () => scope });
  const receipts = new Map<string, Receipt>();
  const sent: Retained[] = [];
  const send = async (request: Retained) => {
    sent.push(structuredClone(request));
    if (!receipts.has(request.idempotency_key)) {
      receipts.set(request.idempotency_key, { ok: true, event_id: "original-receipt" });
      throw new Error("reply lost after commit");
    }
    return required(receipts.get(request.idempotency_key));
  };
  const args = { base_version: 3, fields: { title: "Reviewed title" }, idempotency_key: "caller-key" };
  await assert.rejects(commands.send("record-a", args, send), /reply lost/);
  args.fields.title = "later unreviewed edit";
  assert.equal(required(required(commands.pending("record-a")).fields).title, "Reviewed title");
  await assert.rejects(commands.send("record-a", args, send), { code: "unresolved_command" });
  const result = await commands.send(
    "record-a",
    { base_version: 3, fields: { title: "Reviewed title" }, idempotency_key: "new-key-per-click" },
    send,
  );
  assert.equal(result.event_id, "original-receipt");
  assert.deepEqual(sent[0], sent[1]);
  assert.equal(required(sent[0]).idempotency_key, "caller-key");
  assert.equal(keys, 0);
  assert.equal(receipts.size, 1);
  assert.equal(commands.pending("record-a"), null);
});

test("unknown replies and failed HTTP responses retain the request; definitive conflict permits a reviewed new intent", async () => {
  let key = 0;
  const commands = createRetainedCommands({ newKey: () => `key-${++key}` });
  await assert.rejects(
    commands.send("record", { base_version: 1 }, async () => {
      throw Object.assign(new Error("unavailable"), { status: 503, payload: { error: "proxy_error" } });
    }),
  );
  assert.equal(required(commands.pending("record")).idempotency_key, "key-1");
  await assert.rejects(
    commands.send("record", { base_version: 1 }, async () => {
      throw Object.assign(new Error("conflict"), { status: 409, payload: { error: "version_conflict" } });
    }),
  );
  assert.equal(commands.pending("record"), null);
  await commands.send("record", { base_version: 2 }, async (request) => ({ ok: true, request }));
  assert.equal(key, 2);
});

test("an authorization failure after an unknown outcome preserves scoped reconciliation and cannot retarget another session", async () => {
  let scope = "session-a",
    sends = 0;
  const commands = createRetainedCommands({ newKey: () => "original-key", scope: () => scope });
  await assert.rejects(
    commands.send("record", { text: "original" }, async () => {
      sends++;
      throw new Error("timeout");
    }),
  );
  await assert.rejects(
    commands.send("record", { text: "original" }, async () => {
      sends++;
      throw Object.assign(new Error("signed out"), { status: 401 });
    }),
  );
  assert.equal(required(commands.pending("record")).idempotency_key, "original-key");
  scope = "session-b";
  await assert.rejects(
    commands.send("record", { text: "original" }, async () => {
      sends++;
      return { ok: true };
    }),
    { code: "session_changed" },
  );
  assert.equal(sends, 2);
});

test("a second click during a send never issues another request", async () => {
  const commands = createRetainedCommands({ newKey: () => "same-key" });
  let release: ((reply: { ok: boolean }) => void) | undefined;
  const sending = commands.send(
    "record",
    { text: "original" },
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await Promise.resolve();
  await assert.rejects(
    commands.send("record", { text: "original" }, () => assert.fail("duplicate send")),
    { code: "command_in_flight" },
  );
  required(release)({ ok: true });
  await sending;
});

test("national/review/candidate writes retain original keys across timeout retries and verified session changes block replay", async () => {
  let binding = "synthetic-session-a",
    lost = true;
  const calls: CallArgs[] = [];
  const receipts = new Map<string, Receipt>();
  const client = createLiveClient({
    docContext: false,
    fetchImpl: async (path, init) => {
      if (path === "/auth/session")
        return new Response(JSON.stringify({ actor: { slug: "joe" }, csrf_token: binding }));
      const args = callArguments(init.body);
      calls.push(args);
      const payload = receipts.get(args.idempotency_key) || { ok: true, event_id: "synthetic-receipt" };
      receipts.set(args.idempotency_key, payload);
      if (lost) {
        lost = false;
        throw new Error("reply lost after commit");
      }
      return new Response(JSON.stringify({ result: { content: [{ type: "text", text: JSON.stringify(payload) }] } }));
    },
  });
  await assert.rejects(client.createNationalAccount({ name: "Synthetic account", idempotency_key: "original-key" }));
  binding = "synthetic-session-b";
  await assert.rejects(client.createNationalAccount({ name: "Synthetic account", idempotency_key: "click-key" }), {
    code: "session_changed",
  });
  assert.equal(calls.length, 1);
  binding = "synthetic-session-a";
  await client.createNationalAccount({ name: "Synthetic account", idempotency_key: "click-key" });
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(receipts.size, 1);
});

test("an email outcome check joins its observed send when it settles during session verification", async () => {
  let releaseSend: ((reply: { ok: boolean }) => void) | undefined;
  let releaseScope: ((scope: string) => void) | undefined;
  let checks = 0,
    sends = 0;
  const commands = createRetainedCommands({
    scope: () =>
      ++checks === 1
        ? "original-session"
        : new Promise((resolve) => {
            releaseScope = resolve;
          }),
  });
  const request = { proposal_id: "proposal", idempotency_key: "original-key" };
  const first = commands.send(
    "email",
    request,
    () => {
      sends++;
      return new Promise((resolve) => {
        releaseSend = resolve;
      });
    },
    "confirmEmailFiling",
  );
  await Promise.resolve();
  const checking = commands.send(
    "email",
    request,
    async () => {
      sends++;
      return { ok: true };
    },
    "confirmEmailFiling",
  );
  required(releaseSend)({ ok: true });
  await first;
  required(releaseScope)("original-session");
  await checking;
  assert.equal(sends, 1);
  assert.equal(commands.details("email"), null);
});

test("Home review forwards the displayed source version and retains it after a lost receipt", async () => {
  const { contract } = fixture;
  const validate = new Ajv({ strict: false }).compile(contract.responseSchema);
  const sent: CallArgs[] = [];
  let lost = true;
  const client = createLiveClient({
    fetchImpl: async (path, init) => {
      if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
      const args = callArguments(init.body);
      sent.push(args);
      if (lost) {
        lost = false;
        throw new Error("lost receipt");
      }
      const payload = { ...contract.receipt, session_id: args.session_id };
      assert.equal(validate(payload), true);
      return Response.json({ result: { content: [{ type: "text", text: JSON.stringify(payload) }] } });
    },
  });
  const args = { session_id: "session-1", expected_source_version: "displayed-v1" };
  await assert.rejects(client.reviewCallOutcome(args));
  await client.reviewCallOutcome(args);
  assert.equal(required(sent[0]).expected_source_version, "displayed-v1");
  assert.deepEqual(sent[0], sent[1]);
  assert.ok(required(sent[0]).idempotency_key);
});
