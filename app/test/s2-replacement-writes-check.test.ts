import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import {
  createNationalAccountForms,
  type NationalAccountFormState,
  type OpenFormOptions,
} from "../src/ui/js/national-account-forms.ts";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

type Method = "setNextStep" | "setMarketAgent" | "setNationalAccountOwner";
const methods: Method[] = ["setNextStep", "setMarketAgent", "setNationalAccountOwner"];
const formNames = ["nextStepForm", "marketAgentForm", "accountOwnerForm"] as const;
type FormName = (typeof formNames)[number];
type Writes = Record<Method, (request: Record<string, unknown>) => Promise<unknown>>;
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

type FixtureClientModule = {
  createFixtureClient: (options: { seedUrl: string }) => Promise<
    Writes & {
      getBoard(): Promise<{
        deals: { id: string; version: number }[];
        accounts: { account_client_id: string; base_version: number }[];
      }>;
    }
  >;
};
function isFixtureClientModule(value: unknown): value is FixtureClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createFixtureClient" in value &&
    typeof value.createFixtureClient === "function"
  );
}
const fixtureClientModule: unknown = await import(import.meta.resolve("../src/ui/js/fixture-client.ts"));
if (!isFixtureClientModule(fixtureClientModule))
  throw new Error("Missing expected exports from ../src/ui/js/fixture-client.ts");
const { createFixtureClient } = fixtureClientModule;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function forms({ lost = false } = {}) {
  let options: OpenFormOptions | undefined,
    reads = 0;
  const writes: Record<string, unknown>[] = [];
  const deal = { id: "synthetic-deal", name: "Demo replacement", seen: 1, market_agent: "Prior agent" };
  const account = {
    account_client_id: "synthetic-account",
    account_name: "Demo account",
    base_version: 1,
    account_owner: "joe",
  };
  const send = (method: Method) => async (request: Record<string, unknown>) => {
    writes.push(structuredClone(request));
    if (lost) {
      lost = false;
      throw new Error("timeout after commit");
    }
    return method === "setMarketAgent" ? { ok: true, deal_id: deal.id } : { ok: true };
  };
  const state: NationalAccountFormState = {
    selfActor: "joe",
    deals: new Map([[deal.id, deal]]),
    accounts: [account],
    nextStepRequests: new Map(),
    nextStepInFlight: new Set(),
    boardSync: { requestRefresh() {} },
    nationalCreations: {},
    nationalConfirmations: {},
    client: {
      getDeal: async () => {
        reads++;
        return { deal: { ...deal, seen: 5 }, next_actions: [] };
      },
      setNextStep: send("setNextStep"),
      setMarketAgent: send("setMarketAgent"),
      setNationalAccountOwner: send("setNationalAccountOwner"),
      searchPeople: async () => [],
      getMarketDealChoices: async () => ({ markets: [], locations: [] }),
      createNationalAccount: async () => ({}),
      createNationalMarketDeal: async () => ({}),
    },
  };
  const { nextStepForm, marketAgentForm, accountOwnerForm } = createNationalAccountForms({
    state,
    document: new JSDOM("").window.document,
    openForm: (value) => {
      options = value;
    },
    account: () => account,
    actorName: String,
    today: () => "2026-10-01",
    loadHome: async () => {},
    renderBoardOnly() {},
    showToast() {},
    openNationalAccount() {},
    patchOperatingState: async () => {
      throw new Error("Unexpected parking write");
    },
  });
  const openForms = { nextStepForm, marketAgentForm, accountOwnerForm };
  return {
    open: async (method: FormName) => {
      await openForms[method](deal.id);
      return required(options);
    },
    writes,
    get reads() {
      return reads;
    },
  };
}
function input(): FormData {
  const data = new FormData();
  data.set("text", "New step");
  data.set("next_date", "2026-11-01");
  data.set("agent_party_id", "synthetic-party");
  data.set("owner", "dell");
  return data;
}
const expected: Record<FormName, { request: Record<string, unknown>; reads: number }> = {
  nextStepForm: {
    request: {
      deal: "synthetic-deal",
      text: "New step",
      next_date: "2026-11-01",
      seen_change_id: 5,
      seen_current_step: null,
    },
    reads: 1,
  },
  marketAgentForm: {
    request: { deal: "synthetic-deal", agent_party_id: "synthetic-party", seen_change_id: 1 },
    reads: 0,
  },
  accountOwnerForm: {
    request: { account_client_id: "synthetic-account", owner: "dell", base_version: 1, next_deal_save: true },
    reads: 0,
  },
};
for (const method of formNames) {
  const { request, reads } = expected[method];
  test(`S2 ${method} sends the Engine version it reviewed`, async () => {
    const h = forms();
    await (await h.open(method)).onSubmit(input());
    assert.equal(h.writes.length, 1);
    const { idempotency_key, ...sent } = required(h.writes[0]);
    assert.match(String(idempotency_key), uuid);
    assert.deepEqual(sent, request);
    assert.equal(h.reads, reads);
  });
  test(`S2 ${method} never rereads or rebases an uncertain retry`, async () => {
    const h = forms({ lost: true });
    await assert.rejects((await h.open(method)).onSubmit(input()));
    const readsBefore = h.reads;
    await (await h.open(method)).onSubmit(new FormData());
    assert.equal(h.reads, readsBefore);
    assert.deepEqual(h.writes[1], h.writes[0]);
  });
}

test("S2 fixture replacement contracts match producer CAS and receipt replay", async () => {
  const seed = readFileSync(new URL("../data/board-seed.json", import.meta.url), "utf8");
  const client = await createFixtureClient({
    seedUrl: `data:application/json;base64,${Buffer.from(seed).toString("base64")}`,
  });
  for (const method of methods) {
    const board = await client.getBoard(),
      deal = required(board.deals[0]),
      account = required(board.accounts[0]);
    const args =
      method === "setNationalAccountOwner"
        ? { account_client_id: account.account_client_id, owner: "joe", base_version: account.base_version }
        : {
            deal: deal.id,
            base_version: deal.version,
            ...(method === "setNextStep"
              ? { text: "Synthetic new step", next_date: null }
              : { agent_name: "Synthetic agent", source: "Synthetic stated", market: "Demo city" }),
          };
    assert.ok(Number.isSafeInteger(args.base_version));
    const request = { ...args, idempotency_key: `synthetic-${method}` };
    const result = await client[method](request);
    assert.deepEqual(await client[method](request), result);
    await assert.rejects(
      client[method]({ ...args, idempotency_key: `stale-${method}` }),
      (error: unknown) => isRecord(error) && isRecord(error.payload) && error.payload.error === "version_conflict",
    );
  }
});
