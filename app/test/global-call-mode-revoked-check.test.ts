// A sign-out that removes the toolbar while the recorder probe is in flight must not throw when the probe settles.

import assert from "node:assert/strict";
import test from "node:test";

type CallControl = { hidden: boolean; disabled: boolean; textContent: string };
type GlobalCallModeModule = {
  mountGlobalCallMode: (root: {
    getElementById(id: string): CallControl | null;
  }) => Promise<{ checkEligibility(): Promise<unknown> }>;
};
function isGlobalCallModeModule(value: unknown): value is GlobalCallModeModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountGlobalCallMode" in value &&
    typeof value.mountGlobalCallMode === "function"
  );
}
const globalCallModeModule: unknown = await import(import.meta.resolve("../src/ui/js/global-call-mode.ts"));
if (!isGlobalCallModeModule(globalCallModeModule))
  throw new Error("Missing expected exports from ../src/ui/js/global-call-mode.ts");
const { mountGlobalCallMode } = globalCallModeModule;

type PostCallClientModule = {
  CALL_MODE_STATES: string[];
};
function isPostCallClientModule(value: unknown): value is PostCallClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "CALL_MODE_STATES" in value &&
    Array.isArray(value.CALL_MODE_STATES) &&
    value.CALL_MODE_STATES.every((state: unknown) => typeof state === "string")
  );
}
const postCallClientModule: unknown = await import(import.meta.resolve("../src/ui/js/post-call-client.ts"));
if (!isPostCallClientModule(postCallClientModule))
  throw new Error("Missing expected exports from ../src/ui/js/post-call-client.ts");
const { CALL_MODE_STATES } = postCallClientModule;

test("a recorder probe that settles after the toolbar is removed leaves the page quiet", async () => {
  const elements = new Map(
    ["callModeButton", "callModeAvailability", "callModeRetry"].map((id) => [
      id,
      { hidden: false, disabled: false, textContent: "" },
    ]),
  );
  const root = { getElementById: (id: string) => elements.get(id) ?? null };
  let answer: ((response: Response) => void) | undefined;
  const saved = globalThis.fetch;
  globalThis.fetch = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  try {
    const call = await mountGlobalCallMode(root);
    const mounting = call.checkEligibility();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(typeof answer, "function", "the probe is in flight");
    elements.clear();
    const idle = CALL_MODE_STATES.find((state) => state !== "recording");
    required(answer)(
      new Response(JSON.stringify({ state: idle }), { headers: { "content-type": "application/json" } }),
    );
    await assert.doesNotReject(mounting);
  } finally {
    globalThis.fetch = saved;
  }
});

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
