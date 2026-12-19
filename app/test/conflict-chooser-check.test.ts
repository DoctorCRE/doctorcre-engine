import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";

type ChangeReceiptsModule = {
  escapeText: (value: unknown) => string;
  fieldLabel: (field: string) => string;
  readableValue: (field: string, value: unknown) => string;
};
const changeReceiptsModule: unknown = await import(import.meta.resolve("../src/ui/js/change-receipts.ts"));
// The legacy change-receipts.mjs module has no types for these exports.
const { escapeText, fieldLabel, readableValue } = changeReceiptsModule as ChangeReceiptsModule;

type CommandFeedbackModule = {
  classifyCommandOutcome: (input: { response?: unknown; error?: unknown; retry?: boolean }) => {
    status: string;
    reason: string | null;
  };
};
const commandFeedbackModule: unknown = await import(import.meta.resolve("../src/ui/js/command-feedback.ts"));
// The legacy command-feedback.mjs module has no types for these exports.
const { classifyCommandOutcome } = commandFeedbackModule as CommandFeedbackModule;

const app = stripTypeScriptTypes(await readFile(new URL("../src/ui/js/app.ts", import.meta.url), "utf8"));
const source = app.slice(app.indexOf("function showConflict("), app.indexOf("async function openDeal("));

type Resolution = { conflict_id: string; winner: string; idempotency_key: string };

function chooser(resolveConflict: (request: Resolution) => Promise<{ ok: boolean; replayed?: boolean }>) {
  const radios = [{ disabled: false }, { disabled: false }];
  const button = { textContent: "Keep selected value" };
  let form: { form: unknown; title: string; onSubmit: (data: Map<string, string>) => Promise<unknown> } | undefined;
  let keys = 0;
  const state = { client: { resolveConflict } };
  const show: unknown = new Function(
    "esc",
    "readableValue",
    "actorName",
    "fieldLabel",
    "openForm",
    "state",
    "uuidv4",
    "$$",
    "$",
    "loadHome",
    "showToast",
    "classifyCommandOutcome",
    `${source}; return showConflict;`,
  )(
    escapeText,
    readableValue,
    (actor: string) => (actor === "joe" ? "Joe" : actor === "dell" ? "Dell" : actor),
    fieldLabel,
    (options: NonNullable<typeof form>) => {
      form = options;
    },
    state,
    () => `key-${++keys}`,
    () => radios,
    () => button,
    async () => {},
    () => {},
    classifyCommandOutcome,
  );
  if (typeof show !== "function") throw new Error("Expected the App conflict chooser");
  show({ conflict_id: "c1", field: "attention", a: { actor: "dell", value: true }, b: { actor: "joe", value: false } });
  return { form: () => required(form), radios, button, keys: () => keys };
}

test("conflict requires an explicit choice and renders both attributed values", () => {
  const view = chooser(async () => ({ ok: true }));
  const { form, title } = view.form();
  assert.equal(title, "Choose the Attention flag value");
  assert.deepEqual(form, {
    kind: "conflict",
    choices: [
      { side: "a", caption: "Previously recorded value", actor: "Dell", value: "Flagged" },
      { side: "b", caption: "Your proposed value", actor: "Joe", value: "Not flagged" },
    ],
  });
});

test("an unanswered resolution reuses the exact choice and key", async () => {
  const sent: Resolution[] = [];
  const view = chooser(async (request) => {
    sent.push(request);
    if (sent.length === 1) throw new Error("answer lost");
    return { ok: true, replayed: true };
  });
  await assert.rejects(view.form().onSubmit(new Map([["winner", "b"]])), /answer lost/);
  assert.equal(view.button.textContent, "Check outcome");
  assert.ok(view.radios.every((radio) => radio.disabled));
  await view.form().onSubmit(new Map()); // disabled radios are omitted by FormData
  assert.deepEqual(sent[1], sent[0]);
  assert.deepEqual(sent[0], { conflict_id: "c1", winner: "b", idempotency_key: "key-1" });
  assert.equal(view.keys(), 1);
});

test("offline refusal leaves the choice editable because no request was sent", async () => {
  const sent: Resolution[] = [];
  const view = chooser(async (request) => {
    sent.push(request);
    if (sent.length === 1) {
      const error = Object.assign(new Error("Offline"), { payload: { error: "offline" } });
      throw error;
    }
    return { ok: true };
  });
  await assert.rejects(view.form().onSubmit(new Map([["winner", "a"]])), /Offline/);
  assert.ok(view.radios.every((radio) => !radio.disabled));
  await view.form().onSubmit(new Map([["winner", "b"]]));
  assert.equal(required(sent[1]).winner, "b");
  assert.notEqual(required(sent[1]).idempotency_key, required(sent[0]).idempotency_key);
});

test("a definitive authorization refusal does not offer outcome reconciliation", async () => {
  const view = chooser(async () => {
    const error = Object.assign(new Error("Unauthorized"), { status: 401 });
    throw error;
  });
  await assert.rejects(view.form().onSubmit(new Map([["winner", "a"]])), /Unauthorized/);
  assert.ok(view.radios.every((radio) => !radio.disabled));
  assert.equal(view.button.textContent, "Keep selected value");
});

function required<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
  return value;
}
