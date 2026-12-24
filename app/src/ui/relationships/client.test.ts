import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import type { Subject } from "../../../../shared/relationships-core-wire.ts";
import { relationshipMapHref, relationshipsHref } from "../js/routes.ts";
import { createRelationshipsClient, RelationshipsError } from "./client.ts";
import "./wire.ts";

const DEAL = "00000000-0000-4000-8000-000000000001";
const CLIENT = "00000000-0000-4000-8000-000000000002";
const PROVIDER = "00000000-0000-4000-8000-000000000003";
const FIRM = "00000000-0000-4000-8000-000000000004";
const version = "a".repeat(64);
const { signal } = new AbortController();
const seat = { kind: "deal", id: DEAL, service: "lender" } as const;
const client: Subject = { kind: "party", id: CLIENT, context: "client" };
const none = { people: [], firms: [] };

const decision = {
  view: "team",
  subject: seat,
  headline: "Ask about a lender",
  reason: "Financing starts Dec 30",
  limit: null,
  facts: [],
  actions: [],
  version,
};
const teamDecision = { ...decision, body: { seat: null, seats: [], roster: [], offers: [], candidates: null } };
const recordDecision = { ...decision, subject: client, body: { context: "lead", holder: null, contact: null } };
const book = { view: "team", mode: "seats", groups: [], total: 0, next_cursor: null };
const evidence = {
  id: `seat:${DEAL}:lender`,
  sentence: "The client wants names.",
  on: "2026-12-24",
  precision: "day",
  trust: "recorded",
  partner: "joe",
  provenance: "Saved by Joe",
  disagreement: null,
  corrections: [],
} as const;

function answering(body: unknown, status = 200) {
  const sent: { path: string; init: RequestInit }[] = [];
  const api = createRelationshipsClient(async (path, init) => {
    sent.push({ path, init });
    return Response.json(body, { status });
  });
  return { api, sent };
}
const pathsOf = ({ sent }: ReturnType<typeof answering>) => sent.map(({ path }) => decodeURIComponent(path));

test("a full map link names its record, view, role and seat", () => {
  for (const [href, expected] of [
    [relationshipsHref(client, "intro"), `node=party:${CLIENT}&view=intro&context=client`],
    [
      relationshipsHref(client, "team", { deal_id: DEAL, service: "title" }),
      `node=party:${CLIENT}&view=team&context=client&deal=${DEAL}&service=title`,
    ],
    [
      relationshipsHref({ kind: "party", id: PROVIDER, context: "vendor" }, "ref"),
      `node=party:${PROVIDER}&view=ref&context=vendor`,
    ],
    [relationshipsHref({ kind: "deal", id: DEAL }, "team"), `node=deal:${DEAL}&view=team&context=deal`],
    [relationshipsHref(seat, "team"), `node=deal:${DEAL}&view=team&context=deal&deal=${DEAL}&service=lender`],
  ] as const)
    assert.equal(href, `/relationships?${expected}`);
  assert.equal(relationshipMapHref(CLIENT), `/relationships?node=party:${CLIENT}`);
});

test("reads ask for the seats, decision, record and evidence they name", async () => {
  const seats = answering(book);
  assert.deepEqual(
    await seats.api.book({ q: "Example", kind: "lender", owner: "dell", cursor: undefined }, signal),
    book,
  );
  assert.deepEqual(pathsOf(seats), [
    "/api/engine/relationships/book?view=team&mode=seats&q=Example&kind=lender&owner=dell",
  ]);

  const team = answering(teamDecision);
  assert.deepEqual(
    await team.api.teamDecision(seat, { people: [PROVIDER, CLIENT], firms: [FIRM] }, signal),
    teamDecision,
  );
  await team.api.teamDecision(client, none, signal);
  assert.deepEqual(pathsOf(team), [
    `/api/engine/relationships/decision?node=deal:${DEAL}&context=deal&service=lender&view=team&exclude_people=${PROVIDER}&exclude_people=${CLIENT}&exclude_firms=${FIRM}`,
    `/api/engine/relationships/decision?node=party:${CLIENT}&context=client&view=team`,
  ]);

  const record = answering(recordDecision);
  assert.deepEqual(await record.api.recordDecision(client, signal), recordDecision);
  await record.api.recordDecision({ kind: "party", id: PROVIDER, context: "vendor" }, signal);
  await record.api.recordDecision({ kind: "party", id: PROVIDER, context: "lead" }, signal);
  await record.api.recordDecision({ kind: "deal", id: DEAL }, signal);
  assert.deepEqual(pathsOf(record), [
    `/api/engine/relationships/decision?node=party:${CLIENT}&context=client&view=team&form=record`,
    `/api/engine/relationships/decision?node=party:${PROVIDER}&context=vendor&view=ref&form=record`,
    `/api/engine/relationships/decision?node=party:${PROVIDER}&context=lead&view=intro&form=record`,
    `/api/engine/relationships/decision?node=deal:${DEAL}&context=deal&view=team&form=record`,
  ]);

  const proof = answering(evidence);
  assert.deepEqual(await proof.api.evidence(evidence.id, signal), evidence);
  assert.deepEqual(pathsOf(proof), [`/api/engine/relationships/evidence/seat:${DEAL}:lender`]);
});

test("a save posts its command once and returns the next version", async () => {
  const saved = answering({ version, replayed: true });
  const body = {
    idempotency_key: "00000000-0000-4000-8000-000000000009",
    version,
    deal_id: DEAL,
    service: "lender",
    provider_party_id: PROVIDER,
  } as const;
  assert.deepEqual(await saved.api.save("seat-choice", body), { version, replayed: true });
  const [post, ...rest] = saved.sent;
  assert.ok(post);
  assert.equal(rest.length, 0);
  assert.equal(post.path, "/api/engine/relationships/seat-choice");
  assert.equal(post.init.method, "POST");
  assert.equal(new Headers(post.init.headers).get("content-type"), "application/json");
  assert.deepEqual(JSON.parse(String(post.init.body)), body);
});

test("a refusal keeps its facts and says what the partner can do", async () => {
  const refusals = [
    [403, { error: "read_only_session" }, /read-only view/],
    [404, { error: "view_unavailable" }, /not available yet/],
    [409, { error: "version_conflict", current_version: version }, /changed since you opened it/],
    [409, { error: "names_already_offered" }, /already offered/],
    [422, { error: "provider_ineligible", party_id: PROVIDER }, /cannot be offered/],
    [422, { error: "returning_needs_earlier_deal" }, /no earlier deal/],
  ] as const;
  await Promise.all(
    refusals.map(([status, body, message]) =>
      assert.rejects(answering(body, status).api.teamDecision(seat, none, signal), (error) => {
        assert.ok(error instanceof RelationshipsError);
        assert.deepEqual(error.refusal, body);
        assert.match(error.message, message);
        return true;
      }),
    ),
  );
});

test("an unreadable answer or a lost connection reads as unavailable", async () => {
  const requests = [
    async () => Response.json({ error: "example_later" }, { status: 422 }),
    async () => Response.json({ view: "team" }),
    async () => new Response("<html>", { status: 502 }),
    () => Promise.reject(new TypeError("fetch failed")),
  ];
  await Promise.all(
    requests.map((request) =>
      assert.rejects(createRelationshipsClient(request).book({}, signal), (error) => {
        assert.ok(error instanceof RelationshipsError);
        assert.equal(error.refusal, null);
        assert.match(error.message, /unavailable right now/);
        return true;
      }),
    ),
  );
});

test("a read the screen left behind is not reported as a failure", async () => {
  const left = new AbortController();
  const api = createRelationshipsClient(async () => {
    left.abort();
    throw new TypeError("fetch failed");
  });
  await assert.rejects(api.book({}, left.signal), { name: "AbortError" });
});

test("answers are parsed without the eval the page's Content Security Policy blocks", () => {
  assert.equal(z.config().jitless, true);
});
