import assert from "node:assert/strict";
import test from "node:test";
import { createFixtureClient, type FixtureClient } from "../src/ui/js/fixture-client.ts";
import { dealStepVersion, partnerDealStep } from "../src/ui/js/local-deals-model.ts";

const accountId = "demo-account-001";
const seed = {
  deals: [
    {
      id: "demo-deal",
      name: "Demo North",
      market: "Demo City",
      owner: "joe",
      next_step: "Review sample terms",
    },
    {
      id: "demo-partner-deal",
      name: "Demo South",
      market: "Demo City",
      owner: "dell",
      next_step: "Review sample plans",
    },
  ],
};
const fixture = () =>
  createFixtureClient({ seedUrl: `data:application/json,${encodeURIComponent(JSON.stringify(seed))}` });

async function readDeal(client: FixtureClient, id: string) {
  const detail = await client.getDeal(id);
  assert.ok("schema_version" in detail);
  return detail;
}

function versionConflict(error: unknown) {
  assert.ok(error instanceof Error && "status" in error && "payload" in error);
  assert.equal(error.status, 409);
  assert.ok(typeof error.payload === "object" && error.payload && "error" in error.payload);
  assert.equal(error.payload.error, "version_conflict");
  return true;
}

test("national board and detail expose the same deal version after a field change", async () => {
  const client = await fixture();
  const board = () => client.getBoard({ workspace: "national_account", account_client_id: accountId });
  const initial = (await board()).deals.find((row) => row.id === "demo-deal");
  assert.ok(initial && typeof initial.seen === "number" && Number.isSafeInteger(initial.seen));
  assert.equal((await readDeal(client, initial.id)).deal.seen, initial.seen);

  await client.patchDealField({
    deal: initial.id,
    field: "phase",
    value: "Legal",
    seen_change_id: initial.seen,
    idempotency_key: "phase-change",
  });
  const updated = (await readDeal(client, initial.id)).deal;
  assert.equal(updated.seen, initial.seen + 1);
  assert.equal((await board()).deals.find((row) => row.id === initial.id)?.seen, updated.seen);
  await assert.rejects(
    client.patchDealField({
      deal: initial.id,
      field: "phase",
      value: "Negotiation",
      seen_change_id: initial.seen,
      idempotency_key: "stale-phase-change",
    }),
    versionConflict,
  );
});

test("team fixture writes accept an Engine deal version absent from the fixture", async (t) => {
  const client = await fixture();
  const { deal } = await client.createDeal({
    name: "Demo Local Practice",
    phase: "Legal",
    idempotency_key: "create-team-deal",
  });
  assert.equal(deal.workspace_kind, "team");
  assert.equal(deal.seen, undefined);

  await t.test("Undo returns the deal to Negotiation", async () => {
    await client.patchDealField({
      deal: deal.id,
      field: "phase",
      value: "Negotiation",
      seen_change_id: 41,
      idempotency_key: "undo-team-phase",
    });
    assert.equal((await readDeal(client, deal.id)).deal.phase, "Negotiation");
  });
  await t.test("Next step saves using its current action proof", async () => {
    await client.setNextStep({
      deal: deal.id,
      text: "Check sample proposal",
      next_date: null,
      seen_change_id: 42,
      seen_current_step: null,
      idempotency_key: "save-team-step",
    });
    assert.equal(partnerDealStep(await readDeal(client, deal.id), "joe")?.description, "Check sample proposal");
  });
});

test("market deal choices contain unique markets and the account's member locations", async () => {
  const client = await fixture();
  const { markets, locations } = await client.getMarketDealChoices(accountId);
  assert.deepEqual(
    markets.map(([, name]) => name),
    ["Demo City"],
  );
  assert.deepEqual(
    locations.map(([, name]) => name),
    ["Demo North", "Demo South"],
  );
  assert.equal(new Set(locations.map(([id]) => id)).size, 2);
});

test("people search matches names case-insensitively and respects cancellation", async () => {
  const client = await fixture();
  const matches = await client.searchPeople("  aLeX  ");
  assert.deepEqual(
    matches.map(([, name]) => name),
    ["Alex Morgan"],
  );
  assert.deepEqual(await client.searchPeople(" "), []);
  assert.deepEqual(await client.searchPeople("No such demo person"), []);
  await assert.rejects(client.searchPeople("Alex", AbortSignal.abort()), { name: "AbortError" });
});

test("market agent assignment resolves a party ID, replays, rejects a stale version and clears", async () => {
  const client = await fixture();
  const { deal } = await readDeal(client, "demo-deal");
  const [agent] = await client.searchPeople("Taylor");
  assert.ok(agent && typeof deal.seen === "number");
  const args = { deal: deal.id, agent_party_id: agent[0], seen_change_id: deal.seen, idempotency_key: "assign-agent" };
  const receipt = await client.setMarketAgent(args);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.deal_id, deal.id);
  assert.deepEqual(await client.setMarketAgent(args), receipt);
  const assigned = (await readDeal(client, deal.id)).deal;
  assert.equal(assigned.market_agent, "Taylor Reed");
  assert.equal(assigned.seen, deal.seen + 1);

  await assert.rejects(
    client.setMarketAgent({ deal: deal.id, agent_party_id: null, seen_change_id: deal.seen }),
    versionConflict,
  );
  assert.equal((await readDeal(client, deal.id)).deal.market_agent, "Taylor Reed");
  const cleared = await client.setMarketAgent({ deal: deal.id, agent_party_id: null, seen_change_id: deal.seen + 1 });
  assert.equal(cleared.ok, true);
  assert.equal((await readDeal(client, deal.id)).deal.market_agent, null);
});

test("creating a national account makes it visible and saves owner changes on that account", async () => {
  const client = await fixture();
  const args = { name: "Demo Grove Network", owner: "joe", next_deal_save: true, idempotency_key: "add-account" };
  const created = await client.createNationalAccount(args);
  assert.equal(created.ok, true);
  assert.deepEqual(await client.createNationalAccount(args), created);
  const account = async () => {
    const result = (await client.getBoard()).accounts.find(
      (row) => row.account_client_id === created.account_client_id,
    );
    assert.ok(result);
    return result;
  };
  const initial = await account();
  assert.equal(initial.account_name, args.name);
  assert.equal(initial.account_owner, "joe");
  assert.deepEqual((await client.getMarketDealChoices(created.account_client_id)).locations, []);
  const change = {
    account_client_id: created.account_client_id,
    owner: "dell",
    base_version: initial.base_version,
    next_deal_save: true,
    idempotency_key: "change-owner",
  };
  const saved = await client.setNationalAccountOwner(change);
  assert.equal(saved.ok, true);
  assert.deepEqual(await client.setNationalAccountOwner(change), saved);
  assert.equal((await account()).account_owner, "dell");
  assert.equal((await account()).base_version, initial.base_version + 1);
  await assert.rejects(
    client.setNationalAccountOwner({ ...change, owner: "joe", idempotency_key: "stale-owner" }),
    versionConflict,
  );
});

test("the Add account form can use a company on file or create a separate company", async () => {
  const client = await fixture();
  const args = { name: "Demo North", owner: "joe", next_deal_save: true, idempotency_key: "find-company" };
  const match = await client.createNationalAccount(args);
  assert.ok("candidates" in match && match.needs_confirm);
  const [company] = match.candidates;
  assert.ok(company);
  assert.equal(company.name, args.name);
  const used = await client.createNationalAccount({ ...args, company_id: company.id, idempotency_key: "use-company" });
  assert.equal(used.account_client_id, company.id);
  const separate = await client.createNationalAccount({
    ...args,
    force_new: true,
    idempotency_key: "separate-company",
  });
  assert.ok(separate.account_client_id && separate.account_client_id !== company.id);
  assert.equal((await client.getBoard()).accounts.filter((row) => row.account_name === args.name).length, 2);
});

test("creating market deals uses the chosen account, market, location and agent", async () => {
  const client = await fixture();
  const { account_client_id } = await client.createNationalAccount({
    name: "Demo Grove Network",
    owner: "joe",
    next_deal_save: true,
    idempotency_key: "add-market-account",
  });
  assert.ok(account_client_id);
  const { markets } = await client.getMarketDealChoices(account_client_id);
  const [agent] = await client.searchPeople("Taylor");
  assert.ok(markets[0] && agent);
  const common = {
    next_deal_save: true,
    account_client_id,
    market_id: markets[0][0],
    owner: "dell",
    phase: "pending",
    reason: "start_up",
  };
  const args = {
    ...common,
    name: "Demo Grove Expansion",
    new_location: { kind: "company", name: "Demo Grove East" },
    market_agent_id: agent[0],
    idempotency_key: "new-location-deal",
  } satisfies Parameters<FixtureClient["createNationalMarketDeal"]>[0];
  const created = await client.createNationalMarketDeal(args);
  assert.equal(created.ok, true);
  assert.equal(created.account_client_id, account_client_id);
  assert.deepEqual(await client.createNationalMarketDeal(args), created);
  const [location] = (await client.getMarketDealChoices(account_client_id)).locations;
  assert.ok(location);
  assert.equal(location[1], "Demo Grove East");
  assert.equal((await client.getMarketDealChoices(accountId)).locations.length, 2);

  const { deal } = await readDeal(client, created.deal_id);
  assert.equal(deal.name, args.name);
  assert.equal(deal.client_id, location[0]);
  assert.equal(deal.client_name, location[1]);
  assert.equal(deal.market, "Demo City");
  assert.equal(deal.phase, "On Deck");
  assert.equal(deal.reason, "start_up");
  assert.equal(deal.market_agent, "Taylor Reed");
  assert.equal(deal.owner, "dell");
  assert.equal(deal.account_owner, "joe");
  assert.ok(Number.isSafeInteger(deal.seen));
  const existing = await client.createNationalMarketDeal({
    ...common,
    name: "Demo Grove Renewal",
    client_id: location[0],
    idempotency_key: "existing-location-deal",
  });
  assert.equal((await readDeal(client, existing.deal_id)).deal.client_id, location[0]);
  const board = await client.getBoard({ workspace: "national_account" });
  const account = board.accounts.find((row) => row.account_client_id === account_client_id);
  assert.equal(account?.open_deals, 2);
  await client.setNationalAccountOwner({
    account_client_id,
    base_version: account.base_version,
    owner: "dell",
    next_deal_save: true,
    idempotency_key: "new-owner",
  });
  assert.equal((await readDeal(client, created.deal_id)).deal.account_owner, "dell");
  assert.equal((await readDeal(client, created.deal_id)).deal.owner, "dell");
  assert.equal(board.deals.find((row) => row.id === created.deal_id)?.seen, deal.seen);
});

test("Next step saves and reopens using the Engine request and current step proof", async () => {
  const client = await fixture();
  const detail = await readDeal(client, "demo-deal");
  const seen_current_step = dealStepVersion(partnerDealStep(detail, "joe"));
  assert.ok(seen_current_step);
  assert.ok(typeof detail.deal.seen === "number");
  const args = {
    deal: detail.deal.id,
    text: "Confirm sample signing date",
    next_date: "2027-01-15",
    seen_change_id: detail.deal.seen,
    seen_current_step,
    idempotency_key: "next-step",
  };
  const saved = await client.setNextStep(args);
  assert.deepEqual(await client.setNextStep(args), saved);
  const reopened = await readDeal(client, detail.deal.id);
  const step = partnerDealStep(reopened, "joe");
  assert.equal(step?.description, args.text);
  assert.equal(step.due_on, args.next_date);
  assert.equal(reopened.deal.seen, args.seen_change_id + 1);
  assert.notDeepEqual(dealStepVersion(step), seen_current_step);
  await assert.rejects(client.setNextStep({ ...args, idempotency_key: "stale-step" }), versionConflict);
  await assert.rejects(
    client.setNextStep({ ...args, seen_change_id: args.seen_change_id + 1, idempotency_key: "stale-step-proof" }),
    versionConflict,
  );
});

test("a partner can save their own next step on another partner's market deal", async () => {
  const client = await fixture();
  const { deal } = await readDeal(client, "demo-partner-deal");
  assert.ok(typeof deal.seen === "number");
  await client.setNextStep({
    deal: deal.id,
    text: "Send sample checklist",
    next_date: null,
    seen_change_id: deal.seen,
    seen_current_step: null,
    idempotency_key: "additional-partner-step",
  });
  const detail = await readDeal(client, deal.id);
  assert.equal(partnerDealStep(detail, "joe")?.description, "Send sample checklist");
  assert.equal(partnerDealStep(detail, "dell")?.description, "Review sample plans");
});

test("an email-derived next step can be reviewed and replaced on a market deal", async () => {
  const client = await createFixtureClient({
    seedUrl: `data:application/json,${encodeURIComponent(
      JSON.stringify({
        deals: [
          {
            ...seed.deals[0],
            email_actions: [
              { id: "demo-email-action", description: "Read sample email", owner: "joe", status: "open", due_on: null },
            ],
          },
        ],
      }),
    )}`,
  });
  const detail = await readDeal(client, "demo-deal");
  const proof = dealStepVersion(partnerDealStep(detail, "joe"));
  assert.ok(proof && typeof detail.deal.seen === "number");
  await client.setNextStep({
    deal: detail.deal.id,
    text: "Reply to sample email",
    next_date: null,
    seen_change_id: detail.deal.seen,
    seen_current_step: proof,
    idempotency_key: "replace-email-step",
  });
  const updated = await readDeal(client, detail.deal.id);
  assert.equal(partnerDealStep(updated, "joe")?.description, "Reply to sample email");
  assert.equal(
    updated.next_actions.some((row) => row.id === "demo-email-action"),
    false,
  );
});
