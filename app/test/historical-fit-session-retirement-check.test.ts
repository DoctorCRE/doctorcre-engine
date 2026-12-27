import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

type FitFixture = { coverage: string; profiles: { won_deals: number; evidence: { closed_on: string }[] }[] };
type FitMount = typeof import("../src/ui/ideal-client-profile.tsx").mountIdealClientProfile;
type FitFilters = Parameters<Parameters<FitMount>[1]["getIdealClientProfile"]>[0];
function isHistoricalFit(value: unknown): value is { mountIdealClientProfile: FitMount } {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountIdealClientProfile" in value &&
    typeof value.mountIdealClientProfile === "function"
  );
}
type ProveHistoricalFitSessionRetirementModule = {
  responseFixture: () => Promise<FitFixture>;
};
function isProveHistoricalFitSessionRetirementModule(
  value: unknown,
): value is ProveHistoricalFitSessionRetirementModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "responseFixture" in value &&
    typeof value.responseFixture === "function"
  );
}
const proveHistoricalFitSessionRetirementModule: unknown = await import(
  import.meta.resolve("../scripts/prove-historical-fit-session-retirement.ts")
);
if (!isProveHistoricalFitSessionRetirementModule(proveHistoricalFitSessionRetirementModule))
  throw new Error("Missing expected exports from ../scripts/prove-historical-fit-session-retirement.ts");
const { responseFixture } = proveHistoricalFitSessionRetirementModule;

const bundle = await build({
  entryPoints: ["src/ui/ideal-client-profile.tsx"],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "HistoricalFit",
  jsx: "automatic",
});
const payload = await responseFixture();
const fixture = () => structuredClone(payload);
async function mounted(t: TestContext) {
  const dom = new JSDOM("<main></main>", { runScripts: "dangerously", pretendToBeVisual: true });
  dom.window.eval(`${required(required(bundle.outputFiles)[0]).text};window.HistoricalFit = HistoricalFit;`);
  const host = required(dom.window.document.querySelector("main"));
  const pending: { resolve: (value: unknown) => void; reject: (error: Error) => void }[] = [];
  const reads: FitFilters[] = [];
  const historicalFit: unknown = dom.window.HistoricalFit;
  if (!isHistoricalFit(historicalFit)) throw new Error("Missing historical fit mount");
  const mount = historicalFit.mountIdealClientProfile(host, {
    getIdealClientProfile(filters) {
      reads.push(filters);
      return new Promise((resolve, reject) => pending.push({ resolve, reject }));
    },
  });
  t.after(() => {
    mount.dispose();
    dom.window.close();
  });
  const tick = () => new Promise((resolve) => dom.window.setTimeout(resolve, 0));
  const event = (name: string) => dom.window.dispatchEvent(new dom.window.Event(name));
  const open = async () => {
    const details = host.querySelector("details");
    if (details) {
      details.open = true;
      details.dispatchEvent(new dom.window.Event("toggle"));
    }
    await tick();
  };
  return { dom, host, mount, pending, reads, tick, event, open };
}
for (const state of ["idle", "loading", "ready", "error"]) {
  test(`${state} retires permanently and saved controls cannot read`, async (t) => {
    const p = await mounted(t);
    if (state !== "idle") await p.open();
    if (state === "ready") {
      required(p.pending[0]).resolve(fixture());
      await p.tick();
      assert.ok(p.host.querySelector("table"));
    }
    if (state === "error") {
      required(p.pending[0]).reject(Error("offline"));
      await p.tick();
      assert.ok(p.host.querySelector("[role=alert]"));
    }
    const controls = [...p.host.querySelectorAll<HTMLElement>("button,form,details")];
    p.event("doctorcre-session-invalidated");
    assert.equal(p.host.querySelectorAll("table, input, button, details").length, 0);
    assert.match(required(p.host.textContent), /Sign in again/);
    const count = p.reads.length;
    p.mount.clear();
    p.event("pagehide");
    p.event("doctorcre-session-invalidated");
    await p.open();
    controls.forEach((el) => {
      el.click();
      el.dispatchEvent(
        new p.dom.window.Event(el.tagName === "FORM" ? "submit" : "toggle", { bubbles: true, cancelable: true }),
      );
    });
    for (const item of p.pending) item.resolve(fixture());
    await p.tick();
    assert.equal(p.reads.length, count);
    assert.equal(p.host.querySelectorAll("table").length, 0);
    assert.match(required(p.host.textContent), /Sign in again/);
  });
  test(`${state} clear and pagehide recover, disposal stays terminal`, async (t) => {
    const p = await mounted(t);
    if (state !== "idle") await p.open();
    if (state === "ready") {
      required(p.pending[0]).resolve(fixture());
      await p.tick();
    }
    if (state === "error") {
      required(p.pending[0]).reject(Error("offline"));
      await p.tick();
    }
    for (const clear of [() => p.mount.clear(), () => p.event("pagehide")]) {
      clear();
      const count = p.reads.length;
      await p.open();
      assert.equal(p.reads.length, count + 1);
    }
    p.mount.clear();
    p.event("doctorcre-session-invalidated");
    p.mount.dispose();
    p.mount.dispose();
    p.mount.clear();
    p.event("doctorcre-session-invalidated");
    for (const item of p.pending) item.reject(Error("late failure"));
    await p.tick();
    assert.equal(p.host.textContent, "");
  });
}
test("newer requests win and late success after disposal stays hidden", async (t) => {
  const p = await mounted(t);
  await p.open();
  required(p.host.querySelector<HTMLButtonElement>("button[type=button]")).click();
  required(p.pending[1]).resolve(fixture());
  await p.tick();
  assert.ok(p.host.querySelector("table"));
  required(p.pending[0]).reject(Error("stale"));
  await p.tick();
  assert.ok(p.host.querySelector("table"));
  required(p.host.querySelector<HTMLButtonElement>("button[type=button]")).click();
  p.mount.dispose();
  required(p.pending[2]).resolve(fixture());
  await p.tick();
  assert.equal(p.host.textContent, "");
});

for (const state of ["idle", "loading", "ready", "error"]) {
  test(`${state} disposes directly without reentry`, async (t) => {
    const p = await mounted(t);
    if (state !== "idle") await p.open();
    if (state === "ready") {
      required(p.pending[0]).resolve(fixture());
      await p.tick();
    }
    if (state === "error") {
      required(p.pending[0]).reject(Error("offline"));
      await p.tick();
    }
    const reads = p.reads.length;
    p.mount.dispose();
    p.mount.clear();
    p.event("pagehide");
    p.event("doctorcre-session-invalidated");
    for (const item of p.pending) item.resolve(fixture());
    await p.tick();
    await p.open();
    assert.equal(p.reads.length, reads);
    assert.equal(p.host.textContent, "");
  });
}
test("late failure after retirement cannot replace sign-in status", async (t) => {
  const p = await mounted(t);
  await p.open();
  p.event("doctorcre-session-invalidated");
  required(p.pending[0]).reject(Error("late failure"));
  await p.tick();
  assert.match(required(p.host.textContent), /Sign in again/);
  assert.equal(p.host.querySelectorAll("[role=alert],table").length, 0);
});
test("retired idle details cannot reenter the read path", async (t) => {
  const p = await mounted(t);
  p.event("doctorcre-session-invalidated");
  await p.open();
  assert.equal(p.reads.length, 0, "opening details after session retirement must issue zero reads");
});
for (const scenario of ["empty", "overflow", "invalid-date", "duplicate-evidence", "invalid-coverage"]) {
  test(`${scenario} retains historical evidence behavior`, async (t) => {
    const p = await mounted(t);
    await p.open();
    const payload = fixture();
    if (scenario === "empty") payload.profiles = [];
    if (scenario === "invalid-date") required(required(payload.profiles[0]).evidence[0]).closed_on = "2026-02-31";
    if (scenario === "duplicate-evidence") {
      required(payload.profiles[0]).won_deals = 2;
      required(payload.profiles[0]).evidence.push(required(required(payload.profiles[0]).evidence[0]));
    }
    if (scenario === "invalid-coverage") payload.coverage = "all_deals";
    if (scenario === "overflow")
      required(p.pending[0]).reject(Object.assign(Error("limit"), { code: "client_profile_limit_exceeded" }));
    else required(p.pending[0]).resolve(payload);
    await p.tick();
    assert.equal(p.host.querySelectorAll("table").length, 0);
    assert.match(
      required(p.host.textContent),
      scenario === "empty"
        ? /No completed wins match/
        : scenario === "overflow"
          ? /Narrow.*filters/
          : /Historical client fit unavailable/,
    );
    assert.doesNotMatch(required(p.host.textContent), /Historical fit, not a prediction or qualification rule/);
  });
}

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
