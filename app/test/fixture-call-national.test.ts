import assert from "node:assert/strict";
import test from "node:test";
import { createFixtureCallNational } from "../src/ui/js/fixture-call-national.ts";
import { createFixtureClient, createFixtureDealStore } from "../src/ui/js/fixture-client.ts";

const now = "2026-12-22T16:00:00.000Z";
const accountId = "demo-account-001";
const seed = {
  deals: [
    { id: "d01", name: "Demo North", market: "Demo City", owner: "joe" },
    { id: "d05", name: "Demo Family Clinic", owner: "dell", next_step: "Review sample terms" },
    { id: "d20", name: "Demo Diligence" },
    { id: "d23", name: "Demo Specialty Clinic", next_step: "File sample terms" },
    { id: "d06", name: "Demo Parked" },
  ],
};

function setup() {
  const store = createFixtureDealStore(seed);
  const callOutcomes = [
    { session_id: "demo-call", applied: [{ candidate_id: "demo-candidate", undone_at: null }] },
    { session_id: "demo-reviewed", reviewed: true, applied: [] },
  ];
  const history: string[] = [];
  const archived: string[] = [];
  const idem = new Map<string, unknown>();
  function getDealOrThrow(id: string) {
    const deal = store.deals.get(id);
    assert.ok(deal);
    return deal;
  }

  const { client: fixture, reviewState } = createFixtureCallNational({
    selfActor: "joe",
    partnerActor: "dell",
    deals: store.deals,
    accounts: store.accounts,
    leases: store.leases,
    lastFieldEvent: store.lastFieldEvent,
    seedDemoDeals: true,
    callOutcomes,
    nowIso: () => now,
    getDealOrThrow,
    withIdem<T>(key: string | null | undefined, fn: () => T): T {
      if (!key) return fn();
      // Each replay reuses the key from the same command.
      if (idem.has(key)) return structuredClone(idem.get(key)) as T;
      const result = fn();
      idem.set(key, structuredClone(result));
      return result;
    },
    refuse(verb, code, extra, status) {
      throw Object.assign(new Error(verb), { status, payload: { error: code, ...extra } });
    },
    guardVersion(row, version) {
      assert.equal(row.version, Number(version));
    },
    guardSeen(_verb, row, seen) {
      assert.equal(row.version, seen);
    },
    guardDealSeen(_verb, row, seen) {
      assert.equal(row.version, seen);
    },
    addDeal(args, account, location, agent) {
      assert.ok(account);
      const id = `demo-added-${store.seq++}`;
      const deal = {
        id,
        name: args.name ?? "",
        phase: args.phase ?? "On Deck",
        next_step: null,
        next_date: null,
        owner: args.owner ?? "joe",
        version: 1,
        market: args.market ?? null,
        account_client_id: account.id,
        account_owner: account.owner,
        client_ref: location?.id ?? args.client ?? null,
        client_id: location?.id ?? null,
        client_name: location?.name ?? null,
        market_agent: agent ?? null,
      };
      store.deals.set(id, deal);
      return { deal };
    },
    async createDeal({ name }) {
      return { created_name: name };
    },
    applyFieldWrite({ deal, field, value, base_event_id }) {
      getDealOrThrow(deal)[field] = value;
      return { base_event_id };
    },
    pushEvent(partial) {
      const event = {
        ...partial,
        id: `demo-event-${store.seq++}`,
        recorded_at: now,
        subject_type: "deal",
        change_reason: null,
        automatic: false,
        evidence_date: null,
      };
      store.events.push(event);
      return event;
    },
    pushHistory(_deal, _actor, summary) {
      history.push(summary);
    },
    archiveNextStep(deal, actor, text) {
      if (text?.trim()) archived.push(`${deal}|${actor}|${text}`);
    },
  });
  return { fixture, reviewState, store, callOutcomes, history, archived, deal: getDealOrThrow };
}

test("weekly review replaces a deal's disposition, counts the final decisions, and closes the session", async () => {
  const { fixture, reviewState } = setup();
  const start = { workspace_kind: "national_account", account_client_id: accountId, idempotency_key: "start" };
  const session = await fixture.startReview(start);
  const { session_id } = session;
  assert.deepEqual(await fixture.startReview(start), session);
  assert.deepEqual(reviewState(), {
    as_of: "2026-08-08",
    last_call_at: "2026-08-07T16:00:00Z",
    open_session: {
      session_id,
      workspace_kind: "national_account",
      account_client_id: accountId,
      started_at: now,
      status: "open",
      items: [],
    },
  });
  const review = { session_id, deal: "d01", disposition: "reviewed", note: "Sample terms" };
  await fixture.reviewDeal({ ...review, disposition: "skipped", idempotency_key: "initial" });
  const receipt = await fixture.reviewDeal({ ...review, idempotency_key: "revisit" });
  assert.deepEqual(receipt, { ok: true, session_id, deal_id: "d01", disposition: "reviewed" });
  assert.deepEqual(reviewState().open_session?.items, [{ deal: "d01", disposition: "reviewed", note: "Sample terms" }]);
  await fixture.reviewDeal({ session_id, deal: "d05", disposition: "skipped", idempotency_key: "skip" });
  assert.deepEqual(await fixture.endReview({ session_id, idempotency_key: "end" }), {
    ok: true,
    session_id,
    status: "completed",
    reviewed: 1,
    skipped: 1,
  });
  assert.equal(reviewState().last_call_at, now);
  assert.equal(reviewState().open_session, null);
  await assert.rejects(fixture.reviewDeal({ ...review, idempotency_key: "after-end" }), /review session is not open/);
});

test("national accounts seed choices, create market deals, and propagate a versioned owner", async () => {
  const { fixture, store, deal } = setup();
  const { markets, locations } = await fixture.getMarketDealChoices(accountId);
  assert.deepEqual(markets, [["demo-market-1", "Demo City"]]);
  assert.ok(locations.some(([id, name]) => id === "demo-location-d01" && name === "Demo North"));
  assert.deepEqual(await fixture.createNationalAccount({ name: "demo north", owner: "joe" }), {
    needs_confirm: true,
    candidates: [{ id: "demo-location-d01", name: "Demo North", is_national_account: false }],
  });
  const created = await fixture.createNationalAccount({ name: " Demo West ", owner: "joe", force_new: true });
  assert.ok("account_client_id" in created && created.account_client_id);
  const account = created.account_client_id;
  assert.equal(store.accounts.get(account)?.name, "Demo West");
  assert.deepEqual(await fixture.getMarketDealChoices(account), { markets, locations: [] });

  const search = await fixture.searchPeople("  aLeX  ");
  assert.deepEqual(search, [["demo-agent-1", "Alex Morgan"]]);
  await assert.rejects(fixture.searchPeople("Alex", AbortSignal.abort()), { name: "AbortError" });
  const marketDeal = await fixture.createNationalMarketDeal({
    account_client_id: account,
    name: "Demo West Market",
    market_id: "demo-market-1",
    phase: "legal",
    owner: "joe",
    new_location: { name: " Demo West Clinic ", kind: "company" },
    market_agent_id: "demo-agent-1",
  });
  const row = deal(marketDeal.deal_id);
  assert.equal(row.phase, "Legal");
  assert.equal(row.market, "Demo City");
  assert.equal(row.market_agent, "Alex Morgan");
  assert.deepEqual((await fixture.getMarketDealChoices(account)).locations, [
    [marketDeal.client_ref, "Demo West Clinic"],
  ]);
  assert.deepEqual(await fixture.setMarketAgent({ deal: row.id, agent_party_id: "demo-agent-2", seen_change_id: 1 }), {
    ok: true,
    deal_id: row.id,
    market_agent: "Taylor Reed",
  });
  assert.equal(row.version, 2);
  await fixture.setNationalAccountOwner({ account_client_id: account, owner: "dell", base_version: 1 });
  assert.equal(row.account_owner, "dell");
  assert.equal(store.accounts.get(account)?.version, 2);
});

test("call context excludes parked deals and reviewing an outcome hides it after undo", async () => {
  const { fixture, callOutcomes } = setup();
  assert.deepEqual(await fixture.getCallContext({ deal_ids: ["d06", "d05", "missing"] }), {
    deals: [{ id: "d05", name: "Demo Family Clinic", owner: "dell", operating_state: "active", participants: [] }],
  });
  assert.deepEqual(await fixture.readCallOutcomes(), {
    schema_version: "call-outcomes.v1",
    send: false,
    calls: [callOutcomes[0]],
  });
  assert.deepEqual(await fixture.undoCallChange({ candidate_id: "demo-candidate" }), {
    ok: true,
    candidate_id: "demo-candidate",
    undone: true,
  });
  const undo = (await fixture.readCallOutcomes()).calls[0]?.applied[0]?.undone_at;
  assert.ok(undo && Number.isFinite(Date.parse(undo)));
  await fixture.undoCallChange({ candidate_id: "demo-candidate" });
  assert.equal((await fixture.readCallOutcomes()).calls[0]?.applied[0]?.undone_at, undo);
  assert.equal(callOutcomes[0]?.applied[0]?.undone_at, null);
  await assert.rejects(fixture.undoCallChange({ candidate_id: "missing" }), { payload: { error: "not_found" } });
  await fixture.reviewCallOutcome({ session_id: "demo-call" });
  assert.deepEqual((await fixture.readCallOutcomes()).calls, []);
  assert.deepEqual(await fixture.readDealUpdateReviews(), { schema_version: "deal-update-reviews.v1", proposals: [] });
  await assert.rejects(fixture.reviewDealUpdate(), { payload: { error: "assessment_not_found" } });
});

test("partner call simulation changes presence, stages three proposals, and resolves them once", async () => {
  const { fixture, store, deal, archived, history } = setup();
  const { steps } = await fixture.simulatePartnerCall();
  assert.deepEqual(
    steps.map(({ at }) => at),
    [400, 1500, 3300, 5000, 7200, 12500],
  );
  assert.deepEqual(await fixture.getPendingConfirms(), { proposals: [] });
  function run(at: number) {
    const step = steps.find((entry) => entry.at === at);
    assert.ok(step);
    step.run();
  }
  run(400);
  assert.equal(store.leases.get("dell|d05|next_step")?.deal_id, "d05");
  run(1500);
  run(3300);
  assert.equal(store.leases.has("dell|d05|next_step"), false);
  assert.equal(deal("d05").next_step, "Synthetic signature received");
  assert.deepEqual(archived, ["d05|dell|Review sample terms"]);
  assert.deepEqual(history, ["set synthetic next step"]);
  run(5000);
  assert.equal(store.leases.has("dell|d20|next_step"), true);
  run(7200);
  run(12500);
  assert.equal(store.leases.size, 0);
  const { proposals } = await fixture.getPendingConfirms();
  assert.deepEqual(
    proposals.map(({ id, verb }) => [id, verb]),
    [
      ["p-1", "patch-deal-field"],
      ["p-2", "set-next-step"],
      ["p-3", "create-deal"],
    ],
  );
  assert.equal(deal("d05").phase, "On Deck");
  store.lastFieldEvent.set("d05|phase", "demo-latest-phase");
  const decision = { candidate_id: "p-1", accept: true, idempotency_key: "accept-phase" };
  assert.deepEqual(await fixture.resolvePostCallCandidate(decision), { base_event_id: "demo-latest-phase" });
  assert.deepEqual(await fixture.resolvePostCallCandidate(decision), { base_event_id: "demo-latest-phase" });
  assert.equal(deal("d05").phase, "Closed");
  const nextStep = await fixture.resolveConfirm({ proposal_id: "p-2", accept: true, idempotency_key: "accept-step" });
  assert.ok("event" in nextStep);
  assert.equal(nextStep.event?.verb, "set-next-step");
  assert.equal(deal("d23").next_step, "accept the sample term");
  assert.deepEqual(archived, ["d05|dell|Review sample terms", "d23|joe|File sample terms"]);
  const skipped = await fixture.resolveConfirm({ proposal_id: "p-3", accept: false, idempotency_key: "skip-create" });
  assert.ok("event" in skipped);
  assert.equal(skipped.event?.verb, "skip-confirm");
  assert.equal(skipped.event?.new_value, "p-3");
  assert.deepEqual(await fixture.getPendingConfirms(), { proposals: [] });
});

test("the fixture client loads its commission splits only when requested", async (t) => {
  const reads: string[] = [];
  t.mock.getter(globalThis, "sessionStorage", () => ({
    length: 0,
    clear() {},
    getItem(key: string) {
      reads.push(key);
      return null;
    },
    key: () => null,
    removeItem() {},
    setItem() {},
  }));
  const client = await createFixtureClient({
    seedUrl: `data:application/json,${encodeURIComponent(JSON.stringify(seed))}`,
  });
  const key = "doctorcre.fixture.commission-splits";
  assert.equal(reads.includes(key), false);
  assert.equal((await client.commissionSplits()).partners.length, 2);
  await client.commissionSplits();
  assert.equal(reads.filter((read) => read === key).length, 1);
});
