import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";

type CommandFeedbackModule = {
  classifyCommandOutcome: (outcome: object) => unknown;
  commandMessage: (outcome: unknown, subject: string) => string | null;
};
function isCommandFeedbackModule(value: unknown): value is CommandFeedbackModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "classifyCommandOutcome" in value &&
    typeof value.classifyCommandOutcome === "function" &&
    "commandMessage" in value &&
    typeof value.commandMessage === "function"
  );
}
const commandFeedbackModule: unknown = await import(import.meta.resolve("../src/ui/js/command-feedback.ts"));
if (!isCommandFeedbackModule(commandFeedbackModule))
  throw new Error("Missing expected exports from ../src/ui/js/command-feedback.ts");
const { classifyCommandOutcome, commandMessage } = commandFeedbackModule;
const { dealStepVersion, partnerDealStep } = await import("../src/ui/js/local-deals-model.ts");

const app = stripTypeScriptTypes(await readFile(new URL("../src/ui/js/app.ts", import.meta.url), "utf8"));
const source = app.slice(app.indexOf("function buildNextStepRequest("), app.indexOf("function parkDealForm("));

type StepRequest = { text: string; idempotency_key: string; seen_change_id: number; seen_current_step: unknown };
type StepReply = { ok: boolean; replayed?: boolean };
type TestForm = { submit: string; form: { text: string }; onSubmit(fields: Map<string, string>): Promise<unknown> };

function harness(setNextStep: (request: StepRequest) => Promise<StepReply>) {
  const fields = {
    "#stepText": { value: "", disabled: false },
    "#stepDate": { value: "", disabled: false },
    "#dialogSubmit": { textContent: "" },
  };
  const forms: TestForm[] = [];
  const refreshes: string[] = [];
  const deals = new Map([["d1", { id: "d1", name: "Demo record", seen: 3, next_step: "Old", next_date: null }]]);
  const state = {
    selfActor: "joe",
    deals,
    nextStepRequests: new Map(),
    nextStepInFlight: new Set(),
    client: { setNextStep, getDeal: async () => ({ deal: { ...deals.get("d1") }, next_actions: [] }) },
    boardSync: { requestRefresh: (reason: string) => refreshes.push(reason) },
  };
  let keys = 0;
  const openForm = (form: TestForm) => forms.push(form);
  const nextStepForm: unknown = new Function(
    "state",
    "openForm",
    "esc",
    "$",
    "uuidv4",
    "classifyCommandOutcome",
    "commandMessage",
    "showToast",
    "renderBoardOnly",
    "businessDay",
    "dealStepVersion",
    "partnerDealStep",
    `${source}; return nextStepForm;`,
  )(
    state,
    openForm,
    String,
    (selector: keyof typeof fields) => fields[selector],
    () => `key-${++keys}`,
    classifyCommandOutcome,
    commandMessage,
    () => {},
    () => {},
    () => "2026-09-21",
    dealStepVersion,
    partnerDealStep,
  );
  if (typeof nextStepForm !== "function") throw new Error("Missing next-step form handler");
  return {
    state,
    fields,
    forms,
    refreshes,
    nextStepForm: (id: string): Promise<void> => nextStepForm(id),
    keys: () => keys,
  };
}

test("lost answer retains the full next-step request across dialog reopen", async () => {
  const sent: StepRequest[] = [];
  const view = harness(async (request) => {
    sent.push(request);
    if (sent.length === 1) throw new Error("answer lost");
    return { ok: true, replayed: true };
  });
  await view.nextStepForm("d1");
  await assert.rejects(
    required(view.forms[0]).onSubmit(
      new Map([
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
  await required(view.forms[1]).onSubmit(new Map());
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
  const sent: StepRequest[] = [];
  const view = harness((request) => {
    sent.push(request);
    return promise;
  });
  await view.nextStepForm("d1");
  const first = required(view.forms[0]).onSubmit(new Map([["text", "Call Friday"]]));
  await assert.rejects(required(view.forms[0]).onSubmit(new Map([["text", "Call Saturday"]])), /still being sent/);
  assert.equal(sent.length, 1);
  release({ ok: true });
  await first;
  assert.equal(view.state.nextStepRequests.size, 0);
});

test("offline no-send allows a revised next step with a new key", async () => {
  const sent: StepRequest[] = [];
  const view = harness(async (request) => {
    sent.push(request);
    if (sent.length === 1) {
      throw Object.assign(new Error("Offline"), { payload: { error: "offline" } });
    }
    return { ok: true };
  });
  await view.nextStepForm("d1");
  await assert.rejects(required(view.forms[0]).onSubmit(new Map([["text", "Call Friday"]])), /Offline/);
  assert.equal(view.state.nextStepRequests.size, 0);
  assert.equal(view.fields["#stepText"].disabled, false);
  await required(view.forms[0]).onSubmit(new Map([["text", "Call Saturday"]]));
  assert.equal(required(sent[1]).text, "Call Saturday");
  assert.notEqual(required(sent[1]).idempotency_key, required(sent[0]).idempotency_key);
});

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
