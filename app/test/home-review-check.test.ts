import assert from "node:assert/strict";
import test from "node:test";
import { buildModule, loadHomeDashboard, moduleExports, required } from "./home-check-support.ts";

const { agendaSnapshot, readHomeDashboard, topNewLeads } = await loadHomeDashboard();

import type { ReviewRequest } from "../src/ui/home/inbox.tsx";

const { createLeadBoardClient } = moduleExports<{
  createLeadBoardClient(options: { fetchImpl(path: string, init: RequestInit): Promise<Response> }): {
    getLeadBoard(options?: { signal: AbortSignal }): Promise<unknown>;
  };
}>(await import(import.meta.resolve("../src/ui/js/leads-client.ts")), { createLeadBoardClient: "function" });

const now = Date.parse("2026-10-01T15:00:00Z");
const lead = (score: string | null) => ({
  id: `demo-${score}`,
  name: "Demo practice",
  stage: "new",
  score,
  created_at: new Date(now).toISOString(),
});
test("R1 live lead decimals rank numerically while malformed score strings are excluded", async () => {
  const rows = ["98.00", "9.50", "80.25", "", " ", "98x", "0x62", "Infinity", "1e2", null].map(lead);
  const client = createLeadBoardClient({
    fetchImpl: async () =>
      new Response(JSON.stringify({ result: { content: [{ type: "text", text: JSON.stringify({ leads: rows }) }] } })),
  });
  const ranked = topNewLeads(await client.getLeadBoard(), { now });
  assert.deepEqual(
    ranked.map((row) => row.score),
    [98, 80.25, 9.5],
  );
});

test("R8 timed-out and disposed Home reads abort the live lead transport", async () => {
  const requests: RequestInit[] = [];
  const leads = createLeadBoardClient({
    fetchImpl: (_path, init) => {
      requests.push(init);
      return new Promise((_resolve, reject) =>
        init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }),
      );
    },
  });
  const client = {
    getHomeAgenda: async () => ({ schema_version: "home-agenda.v1", actor: "joe", deals: [] }),
    getLeadBoard: leads.getLeadBoard,
  };
  for (let i = 0; i < 3; i++) await readHomeDashboard(client, { now: () => now, timeoutMs: 5 });
  assert.equal(requests.length, 3);
  assert.ok(requests.every((init) => init.signal?.aborted));
  const controller = new AbortController();
  const pending = readHomeDashboard(client, { now: () => now, signal: controller.signal });
  controller.abort();
  await pending;
  assert.equal(required(required(requests.at(-1)).signal).aborted, true);
});

test("R12 malformed optional rows do not throw or remove valid independent agenda entries", () => {
  const board = { actor: "joe", deals: [{ id: "demo", name: "Demo deal" }] };
  const details = new Map([
    [
      "demo",
      {
        critical_dates: [null, 1, { id: "demo-date", due_on: "2026-10-02", status: "open" }],
        next_actions: [
          null,
          1,
          {},
          { id: "demo-task", description: "Demo task", status: "open", due_on: "2026-10-01" },
        ],
      },
    ],
  ]);
  const agenda = required(agendaSnapshot(board, details, { today: "2026-10-01" }));
  assert.deepEqual(
    agenda.entries.map((row) => row.key),
    ["task:demo-task", "demo-date"],
  );
  assert.deepEqual(agenda.failed, ["demo"]);
});

const { parseReference, parseReview } = moduleExports<
  Pick<typeof import("../src/ui/home/review.ts"), "parseReference" | "parseReview">
>(await buildModule("src/ui/home/review.ts"), { parseReference: "function", parseReview: "function" });
test("Home offers no inline fact review, whose old save is gone", () => {
  const reference = {
    kind: "fact_review",
    item_id: "demo-fact",
    source_version: "v1",
    operations: ["resolve-fact-review"],
  };
  assert.equal(parseReference(reference), null);
  const response = {
    ok: true,
    schema_version: "home-review.v1",
    reference,
    detail: { canonical_fact: null, observations: [] },
    operations: [
      {
        verb: "resolve-fact-review",
        decisions: ["reject"],
        args: {
          entity_ref: "00000000-0000-4000-8000-000000000001",
          fact_key: "term_months",
          base_version: 0,
          review_version: "v1",
        },
      },
    ],
  };
  assert.throws(() => Reflect.apply(parseReview, undefined, [response, reference]), /not supported safely/);
});

type EngineReviewModule = typeof import("../src/ui/home/engine-review.ts");
type FilingItem = {
  engine_marks: true;
  suggestions: { id: string; activity_kind?: string; activity_id?: string | null }[];
};
type LoadEngineReview = EngineReviewModule["loadEngineReview"];
const { loadEngineReview, saveEngineReview } = moduleExports<{
  loadEngineReview(
    rpc: Parameters<LoadEngineReview>[0],
    item: FilingItem,
    signal?: AbortSignal,
    owners?: Parameters<LoadEngineReview>[3],
  ): Promise<Extract<Awaited<ReturnType<LoadEngineReview>>, { kind: "suggestions" }>>;
  saveEngineReview(
    rpc: Parameters<EngineReviewModule["saveEngineReview"]>[0],
    item: FilingItem,
    request: ReviewRequest,
  ): ReturnType<EngineReviewModule["saveEngineReview"]>;
}>(await buildModule("src/ui/home/engine-review.ts"), { loadEngineReview: "function", saveEngineReview: "function" });
const filingItem: FilingItem = { engine_marks: true, suggestions: [{ id: "sample-proposal" }] };
const filingProposal = { proposal_id: "sample-proposal", kind: "possible_new_deal", evidence: "Sample email" };
const deal = { kind: "deal", label: "Choose deal" };
const vendor = { kind: "vendor", label: "Choose vendor" };
test("A next-step review uses partner party IDs and preserves the proposed default", async () => {
  const joe = "00000000-0000-4000-8000-000000000001";
  const dell = "00000000-0000-4000-8000-000000000002";
  const partners = [
    { slug: "dell", owner_party_id: dell, label: "Dell" },
    { slug: "joe", owner_party_id: joe, label: "Joe" },
    { slug: "sample", owner_party_id: "00000000-0000-4000-8000-000000000003", label: "Sample" },
  ];
  for (const [owner_party_id, expected] of [
    [dell, dell],
    [null, joe],
  ]) {
    const detail = await loadEngineReview(
      async () => ({
        ...filingProposal,
        kind: "next_step",
        owner_party_id,
      }),
      filingItem,
      undefined,
      { actor: "joe", read: async () => partners },
    );
    assert.deepEqual(required(detail.proposals[0]).owner, {
      defaultId: expected,
      options: [
        { id: dell, label: "Dell" },
        { id: joe, label: "Joe" },
      ],
    });
  }
});

test("Home keeps the exact filing choices from the proposal detail", async () => {
  for (const choices of [[deal, vendor], [vendor], undefined]) {
    const detail = await loadEngineReview(
      async () => ({
        ...filingProposal,
        ...(choices && { filing_choices: choices }),
      }),
      filingItem,
    );
    assert.deepEqual(required(detail.proposals[0]).filingChoices, choices);
  }
});

test("Home orders emails by time, breaking ties with the last received entry first", async () => {
  const detail = await loadEngineReview(
    async () => ({
      ...filingProposal,
      thread: [
        { activity_id: "a", happened_at: "2026-12-02T12:00:00Z", body: "First offer", summary: "Offered $32" },
        { activity_id: "b", happened_at: "2026-12-01T12:00:00Z", body: "Request" },
        { activity_id: "c", happened_at: "2026-12-02T06:00:00-06:00", body: "Revised offer" },
      ],
    }),
    filingItem,
  );
  assert.deepEqual(
    required(detail.thread).messages.map(({ id, summary }) => [id, summary]),
    [
      ["c", null],
      ["a", "Offered $32"],
      ["b", null],
    ],
  );
});

test("A filing review uses the proposal email ID even if the thread shows a display copy", async () => {
  const thread = ["first", "display-copy", "latest"].map((activity_id, index) => ({
    activity_id,
    happened_at: `2026-11-0${index + 1}T12:00:00Z`,
    body: "Example message",
  }));
  for (const [activity_kind, activity_id, expected] of [
    ["email", "origin", "origin"],
    ["email", null, null],
    ["call", "origin", null],
  ] satisfies [string, string | null, string | null][]) {
    const detail = await loadEngineReview(
      async () => ({
        ...filingProposal,
        thread,
        filing_choices: [deal, vendor],
        source_activity: { kind: "email", id: "display-copy" },
      }),
      { ...filingItem, suggestions: [{ id: filingProposal.proposal_id, activity_kind, activity_id }] },
    );
    assert.equal(required(detail.proposals[0]).filingEmailId, expected);
  }
});

test("Home treats only a 409 already_decided response as a settled filing", async () => {
  const request: ReviewRequest = {
    verb: "decide-engine-home-proposal",
    args: {
      id: "sample-proposal",
      decision: "accept",
      vendor_id: "sample-vendor",
      idempotency_key: "sample-key",
    },
  };
  const settle = (error: string, http_status: number) =>
    saveEngineReview(
      async (verb, body) => {
        assert.equal(verb, request.verb);
        assert.deepEqual(body, request.args);
        throw Object.assign(Error(error), { payload: { error, http_status } });
      },
      filingItem,
      request,
    );
  assert.equal(await settle("already_decided", 409), "already_decided");
  await assert.rejects(settle("invalid_field_value", 422), { message: "invalid_field_value" });
  await assert.rejects(settle("already_decided", 422), { message: "home_review_resolved" });
});
