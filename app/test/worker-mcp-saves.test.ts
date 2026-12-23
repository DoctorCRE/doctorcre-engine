import assert from "node:assert/strict";
import test from "node:test";
import {
  closedRequest,
  type EngineSave,
  engineSave,
  type JsonObject,
  type McpSaveRoutes,
} from "../src/worker-mcp-saves.ts";

const record = "00000000-0000-0000-0000-000000000001";
const related = "00000000-0000-0000-0000-000000000002";
const key = "00000000-0000-0000-0000-000000000003";
const request = new Request("https://app.example.test/mcp");

function fixture(upstream?: Response, save?: EngineSave) {
  const writes: EngineSave[] = [];
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const mcpReply: McpSaveRoutes<undefined>["mcpReply"] = (call, _response, text, isError) =>
    json({ id: call.id, result: { ...(isError && { isError }), content: [{ type: "text", text }] } });
  const deps: McpSaveRoutes<undefined> = {
    json,
    mcpReply,
    saveRefusal: (call, error, hint) => mcpReply(call, new Response(null), JSON.stringify({ error, hint }), true),
    unavailable: () => json({ error: "engine_unavailable" }, 503),
    nextDealSave: () => save ?? null,
    sendEngineSave: async (_request, _env, path, body) => {
      writes.push({ path, body });
      return upstream ?? null;
    },
    engineAnswer: async (_request, _env, call, { path }, { body = call.arguments, mapReceipt } = {}) => {
      assert.ok(body && typeof body === "object");
      writes.push({ path, body: { ...body } });
      assert.ok(upstream);
      const receipt = await upstream.json();
      return mcpReply(call, upstream, JSON.stringify(mapReceipt ? mapReceipt(receipt) : receipt), false);
    },
  };
  return {
    writes,
    save: (name: string, args: unknown) => engineSave(request, undefined, { id: 1, name, arguments: args }, deps),
    closed: (name: string, args: unknown = {}) => closedRequest({ id: 1, name, arguments: args }, deps),
  };
}

async function reply(response: Response | null, body: JsonObject, isError = false) {
  assert.ok(response);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    id: 1,
    result: { ...(isError && { isError }), content: [{ type: "text", text: JSON.stringify(body) }] },
  });
}

async function unavailable(response: Response | null) {
  assert.ok(response);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "engine_unavailable" });
}

test("stale cutover saves return the matching reload hint before writing", async () => {
  const { save, writes } = fixture();
  for (const [name, args, error, hint] of [
    ["undo-automatic-phase-move", {}, "version_conflict", "Reload Deals before using Undo."],
    ["new-deal", {}, "reload_deals", "Reload Deals before adding a deal."],
    ["create-national-account", {}, "reload_deals", "Reload Deals before saving the account."],
    ["complete-deal-item", { seen_change_id: 4 }, "version_conflict", "Reload the item before marking it done."],
  ] as const) {
    await reply(await save(name, args), { error, hint }, true);
  }
  assert.deepEqual(writes, []);
});

const current = { deal: record, next_deal_save: true, seen_change_id: 4 };
const dealSave = { path: `/api/engine/deals/${record}/changes`, body: { idempotency_key: key } };

test("cutover refusals translate Engine errors and company matches", async () => {
  const ended = "Undo would return this deal to Closed deals or Lost deals.";
  const candidates = [{ company_id: record, name: "Example Company" }];
  const cases: [string, JsonObject, JsonObject, JsonObject, boolean?][] = [
    [
      "undo-automatic-phase-move",
      {},
      { error: "version_conflict", hint: ended },
      { error: "undo_returns_to_ended_deals", hint: ended },
    ],
    [
      "create-national-account",
      {},
      { error: "account_name_exists", candidates },
      {
        needs_confirm: true,
        candidates,
        hint: "This name is already on file. Choose a company below or confirm that you want to add a separate company.",
      },
      false,
    ],
    [
      "undo-invoice-close",
      {},
      { error: "database_refused_the_statement", rule: "invoice_email_undo_current", hint: "Refresh the invoice." },
      { error: "version_conflict", rule: "invoice_email_undo_current", hint: "Refresh the invoice." },
    ],
    [
      "new-deal",
      { seen_lease_version_id: related },
      { error: "version_conflict" },
      { error: "version_conflict", hint: "The lease or renewal changed. Refresh Renewals in Clients." },
    ],
    [
      "new-deal",
      {},
      { error: "database_refused_the_statement", rule: "deal_market_id_fkey" },
      { error: "database_refused_the_statement", rule: "deal_market_id_fkey", hint: "Choose an existing market." },
    ],
    [
      "remove-deal-participant",
      {},
      { error: "not_found" },
      { error: "not_found", hint: "That person or company is no longer in that role on the deal." },
    ],
    [
      "set-national-account-owner",
      {},
      { error: "version_conflict" },
      { error: "version_conflict", hint: "This account changed. Reload Deals before saving the owner." },
    ],
  ];
  for (const [name, args, upstream, body, isError = true] of cases) {
    const { save } = fixture(Response.json(upstream, { status: 409 }), dealSave);
    await reply(await save(name, { ...current, ...args }), body, isError);
  }
});

const receiptCases: [string, JsonObject, EngineSave, JsonObject, JsonObject][] = [
  [
    "create-national-account",
    { owner: "joe", company_id: record },
    dealSave,
    { account_client_id: record, owner: "joe" },
    { account_client_id: related },
  ],
  ["new-deal", {}, dealSave, { deal_id: record, change_id: 0 }, { change_id: -1 }],
  [
    "undo-automatic-phase-move",
    {},
    dealSave,
    { deal_id: record, phase: "research", phase_changed_at: "2026-01-01T00:00:00Z" },
    { deal_id: related },
  ],
  [
    "undo-invoice-close",
    { invoice_id: related },
    dealSave,
    { invoice_id: related, status: "undone" },
    { status: "paid" },
  ],
  ["update-deal", {}, dealSave, { deal_id: record }, { deal_id: related }],
  [
    "set-market-agent",
    {},
    { path: "/api/engine/example/participants", body: { party_id: related, role: "market_agent" } },
    { deal_id: record, party_id: related, role: "market_agent" },
    { role: "client" },
  ],
  [
    "resolve-critical-date",
    { critical_date_id: related, resolution: "satisfied" },
    { path: "/api/engine/example/resolve", body: {} },
    { critical_date_id: related, status: "satisfied" },
    { critical_date_id: record },
  ],
  [
    "add-deal-note",
    {},
    { path: "/api/engine/activities", body: {} },
    { activity_id: related },
    { activity_id: "invalid" },
  ],
  [
    "set-next-step",
    {},
    { path: "/api/engine/next-steps", body: {} },
    { next_step_id: related },
    { next_step_id: "invalid" },
  ],
];

for (const [name, args, write, receipt, mismatch] of receiptCases) {
  test(`${name} only confirms a matching cutover receipt`, async () => {
    const accepted = fixture(Response.json(receipt), write);
    await reply(await accepted.save(name, { ...current, ...args }), { ...receipt, ok: true });
    assert.deepEqual(accepted.writes, [write]);
    const refused = fixture(Response.json({ ...receipt, ...mismatch }), write);
    await unavailable(await refused.save(name, { ...current, ...args }));
  });
}

const emailTool = "decide-engine-deal-email";
const emailArgs = { proposal_id: record, decision: "accept", idempotency_key: key };

test("deal email validates arguments and keeps retryable or unavailable outcomes", async () => {
  const { save, writes } = fixture();
  for (const invalid of [
    { proposal_id: "invalid" },
    { idempotency_key: "invalid" },
    { decision: "skip" },
    { edits: [] },
    { decision: "dismiss", edits: {} },
  ]) {
    await reply(
      await save(emailTool, { ...emailArgs, ...invalid }),
      {
        error: "invalid_arguments",
        hint: "Choose a suggestion to review.",
      },
      true,
    );
  }
  assert.deepEqual(writes, []);
  for (const status of [401, 403, 429]) {
    const upstream = new Response("Engine response", { status, headers: { "retry-after": "2" } });
    assert.equal(await fixture(upstream).save(emailTool, emailArgs), upstream);
  }
  await unavailable(await fixture(new Response(null, { status: 500 })).save(emailTool, emailArgs));
  await unavailable(await fixture().save(emailTool, emailArgs));
});

test("deal email maps a refusal and confirms only the chosen suggestion and decision", async () => {
  const refusal = { error: "open_step_exists" };
  await reply(
    await fixture(Response.json(refusal, { status: 409 })).save(emailTool, emailArgs),
    {
      ...refusal,
      hint: "You already have an open step on this deal. Finish or change it first, or dismiss this suggestion.",
    },
    true,
  );
  await unavailable(
    await fixture(Response.json({ proposal_id: related, status: "accepted" })).save(emailTool, emailArgs),
  );
  await unavailable(
    await fixture(Response.json({ proposal_id: record, status: "dismissed" })).save(emailTool, emailArgs),
  );
  const receipt = { proposal_id: record, status: "accepted" };
  const accepted = fixture(Response.json(receipt));
  const edits = { summary: "Example update" };
  await reply(await accepted.save(emailTool, { ...emailArgs, edits }), { ...receipt, ok: true });
  assert.deepEqual(accepted.writes, [
    { path: `/api/engine/proposals/${record}/decision`, body: { decision: "accept", idempotency_key: key, edits } },
  ]);
});

test("lead saves route the requested action and reject an invalid lead", async () => {
  for (const [name, args, change] of [
    ["claim-lead", {}, { action: "claim" }],
    ["acknowledge-lead-email", {}, { action: "acknowledge_email" }],
    ["update-lead", { fields: { stage: "new" } }, { action: "stage", stage: "new" }],
    [
      "link-lead-client",
      { client_id: related, confirmed: true },
      { action: "link", client_id: related, confirmed: true },
    ],
  ] as const) {
    const { save, writes } = fixture(Response.json({ changed: true }));
    const proof = { base_version: 1, expected_actor: "joe", idempotency_key: key };
    await reply(await save(name, { ...args, ...proof, lead_id: record }), { changed: true });
    assert.deepEqual(writes, [{ path: `/api/engine/leads/${record}/changes`, body: { ...change, ...proof } }]);
  }
  const { save, writes } = fixture();
  await reply(
    await save("claim-lead", { lead_id: "invalid" }),
    { error: "invalid_arguments", hint: "Reload Leads." },
    true,
  );
  assert.deepEqual(writes, []);
});

test("Home saves validate before writing and commission receipts carry the Engine marker", async () => {
  const rejected = fixture();
  await reply(
    await rejected.save("save-engine-home-mark", { action: "invalid" }),
    {
      error: "invalid_arguments",
      hint: "Refresh Home and choose an available action.",
    },
    true,
  );
  await reply(
    await rejected.save("end-engine-home-step", { id: "invalid" }),
    {
      error: "not_found",
      hint: "Refresh Home and try again.",
    },
    true,
  );
  assert.deepEqual(rejected.writes, []);
  const mark = fixture(Response.json({ marked: true }));
  await reply(await mark.save("save-engine-home-mark", { action: "done" }), { marked: true });
  assert.deepEqual(mark.writes, [{ path: "/api/engine/home/marks", body: { action: "done" } }]);
  const step = fixture(Response.json({ ended: true }));
  await reply(await step.save("end-engine-home-step", { id: record, base_version: 3 }), { ended: true });
  assert.deepEqual(step.writes, [{ path: `/api/engine/next-steps/${record}/end`, body: { base_version: 3 } }]);
  const payment = fixture(Response.json({ invoice_id: record }));
  await reply(await payment.save("record-commission-receipt", { invoice_id: record }), {
    invoice_id: record,
    engine_receipt: true,
  });
  assert.deepEqual(payment.writes, [{ path: "/api/engine/invoices/mark-paid", body: { invoice_id: record } }]);
});

test("closed MCP tools return their current destinations and unknown tools return 404", async () => {
  const { closed } = fixture();
  const home = "home_routing_changed";
  const retired = "old_save_closed";
  for (const [name, args, error, hint] of [
    ["today-triage", {}, home, "Open Home to review the current work."],
    [
      "call-verb",
      { verb: "answer-board-question", args: '{"board_id":"calendar-agenda"}' },
      home,
      "Refresh Home and answer the question in Today.",
    ],
    [
      "log-activity",
      { kind: "meeting", calendar_event_key: "example" },
      home,
      "Refresh Home and answer the question in Today.",
    ],
    ["review-deal-update", {}, home, "Refresh Home and try again."],
    ["snooze-home-inbox", {}, home, "Refresh Home and try again."],
    ["new-client", {}, retired, "Open Clients and choose New client."],
    ["start-deal-review", {}, retired, "Open Monday review from Deals."],
    ["call-verb", { verb: "new-deal", args: {} }, retired, "Open the deal page to work from the current record."],
  ] as const) {
    await reply(closed(name, args), { error, hint }, true);
  }
  const unknown = closed("example-unknown-tool");
  assert.equal(unknown.status, 404);
  assert.deepEqual(await unknown.json(), { error: "not_available_yet" });
});
