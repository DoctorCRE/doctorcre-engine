import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import {
  createNationalAccountForms,
  type NationalAccountFormState,
  type NextStepRequest,
  type OpenFormOptions,
} from "../src/ui/js/national-account-forms.ts";

type StepReply = { ok: boolean; replayed?: boolean };

function harness(setNextStep: (request: NextStepRequest) => Promise<StepReply>) {
  const dom = new JSDOM('<textarea id="stepText"></textarea><input id="stepDate"><button id="dialogSubmit"></button>');
  const document = dom.window.document;
  const fields = {
    "#stepText": required(document.querySelector<HTMLTextAreaElement>("#stepText")),
    "#stepDate": required(document.querySelector<HTMLInputElement>("#stepDate")),
    "#dialogSubmit": required(document.querySelector<HTMLButtonElement>("#dialogSubmit")),
  };
  const forms: { submit: string; form: { text: string }; onSubmit: OpenFormOptions["onSubmit"] }[] = [];
  const refreshes: string[] = [];
  const deal = { id: "d1", name: "Demo record", seen: 3, next_step: "Old", next_date: null };
  const state = {
    selfActor: "joe",
    deals: new Map([[deal.id, deal]]),
    nextStepRequests: new Map<string, NextStepRequest>(),
    nextStepInFlight: new Set<string>(),
    client: {
      setNextStep,
      getDeal: async () => ({ deal: { ...deal }, next_actions: [] }),
      searchPeople: async () => [],
      getMarketDealChoices: async () => ({ markets: [], locations: [] }),
      setMarketAgent: async () => ({}),
      createNationalAccount: async () => ({}),
      createNationalMarketDeal: async () => ({}),
      setNationalAccountOwner: async () => ({}),
    },
    boardSync: { requestRefresh: (reason: string) => refreshes.push(reason) },
    accounts: [],
    nationalCreations: {},
    nationalConfirmations: {},
  } satisfies NationalAccountFormState;
  let keys = 0;
  const { nextStepForm } = createNationalAccountForms({
    state,
    document,
    openForm: ({ form, submit, onSubmit }) => {
      if (Array.isArray(form) || form.kind !== "next-step" || !submit) throw new Error("Expected next-step form");
      forms.push({ form, submit, onSubmit });
    },
    account: () => null,
    actorName: String,
    newKey: () => `key-${++keys}`,
    today: () => "2026-09-21",
    loadHome: async () => {},
    showToast() {},
    openNationalAccount() {},
    patchOperatingState: async () => {
      throw new Error("Unexpected parking write");
    },
    renderBoardOnly() {},
  });
  return { state, fields, forms, refreshes, nextStepForm, keys: () => keys };
}

function input(fields: [name: string, value: string][] = []): FormData {
  const data = new FormData();
  for (const [name, value] of fields) data.set(name, value);
  return data;
}

test("lost answer retains the full next-step request across dialog reopen", async () => {
  const sent: NextStepRequest[] = [];
  const view = harness(async (request) => {
    sent.push(request);
    if (sent.length === 1) throw new Error("answer lost");
    return { ok: true, replayed: true };
  });
  await view.nextStepForm("d1");
  await assert.rejects(
    required(view.forms[0]).onSubmit(
      input([
        ["text", "Call Friday"],
        ["next_date", "2026-09-25"],
      ]),
    ),
    /could not be confirmed/,
  );
  assert.equal(view.fields["#dialogSubmit"].textContent, "Check outcome");
  assert.equal(view.fields["#stepText"].disabled, true);
  await view.nextStepForm("d1");
  assert.equal(required(view.forms[1]).submit, "Check outcome");
  assert.match(required(view.forms[1]).form.text, /Call Friday/);
  await required(view.forms[1]).onSubmit(input());
  assert.deepEqual(sent[1], sent[0]);
  assert.deepEqual(
    { seen_change_id: required(sent[0]).seen_change_id, seen_current_step: required(sent[0]).seen_current_step },
    { seen_change_id: 3, seen_current_step: null },
  );
  assert.equal(view.keys(), 1);
  assert.equal(view.state.nextStepRequests.size, 0);
  assert.equal(required(view.state.deals.get("d1")).next_step, "Old"); // A later board value must not be painted over by replay.
  assert.deepEqual(view.refreshes, ["after-write"]);
});

test("second submit during an open next-step request sends nothing", async () => {
  const { promise, resolve: release } = Promise.withResolvers<StepReply>();
  const sent: NextStepRequest[] = [];
  const view = harness((request) => {
    sent.push(request);
    return promise;
  });
  await view.nextStepForm("d1");
  const first = required(view.forms[0]).onSubmit(input([["text", "Call Friday"]]));
  await assert.rejects(required(view.forms[0]).onSubmit(input([["text", "Call Saturday"]])), /still being sent/);
  assert.equal(sent.length, 1);
  release({ ok: true });
  await first;
  assert.equal(view.state.nextStepRequests.size, 0);
});

test("offline no-send allows a revised next step with a new key", async () => {
  const sent: NextStepRequest[] = [];
  const view = harness(async (request) => {
    sent.push(request);
    if (sent.length === 1) {
      throw Object.assign(new Error("Offline"), { payload: { error: "offline" } });
    }
    return { ok: true };
  });
  await view.nextStepForm("d1");
  await assert.rejects(required(view.forms[0]).onSubmit(input([["text", "Call Friday"]])), /Offline/);
  assert.equal(view.state.nextStepRequests.size, 0);
  assert.equal(view.fields["#stepText"].disabled, false);
  await required(view.forms[0]).onSubmit(input([["text", "Call Saturday"]]));
  assert.equal(required(sent[1]).text, "Call Saturday");
  assert.notEqual(required(sent[1]).idempotency_key, required(sent[0]).idempotency_key);
});

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
