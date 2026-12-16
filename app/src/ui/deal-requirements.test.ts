/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { DealRequirements } from "../../../shared/deals.ts";

const compiled = await build({
  entryPoints: [new URL("./deal-requirements.tsx", import.meta.url).pathname],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
  jsx: "automatic",
  logLevel: "silent",
});
const output = compiled.outputFiles[0];
assert.ok(output);
const moduleBag: { exports: unknown } = { exports: {} };
new Function("require", "module", "exports", output.text)(createRequire(import.meta.url), moduleBag, moduleBag.exports);
// esbuild compiled the module whose exports this test loads.
const { DealRequirementsSection } = moduleBag.exports as typeof import("./deal-requirements.tsx");

const deal = "00000000-0000-4000-8000-000000000001";
const market = "00000000-0000-4000-8000-000000000002";

function setup(t: TestContext, initial?: DealRequirements) {
  const { window } = new JSDOM("<main></main>");
  const globals = { window, document: window.document, FormData: window.FormData, IS_REACT_ACT_ENVIRONMENT: true };
  const prior = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const document = window.document;
  const host = document.querySelector("main");
  assert.ok(host);
  const root = createRoot(host);
  t.after(async () => {
    await act(() => root.unmount());
    window.close();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const saves: Array<Record<string, unknown>> = [];
  let requirements = initial;
  let reloads = 0;
  let refusal: Response | undefined;
  const request: typeof fetch = async (input, init) => {
    if (input === "/api/engine/markets") return Response.json([{ market_id: market, name: "Example Market" }]);
    assert.equal(input, `/api/engine/deals/${deal}/requirements`);
    assert.equal(init?.method, "POST");
    const raw = init.body;
    assert.ok(typeof raw === "string");
    const body = JSON.parse(raw);
    saves.push(body);
    if (refusal) return refusal;
    requirements = { name: "Primary requirement", ...body };
    return Response.json({ deal_id: deal });
  };
  const render = () =>
    root.render(createElement(DealRequirementsSection, { deal, requirements, targetMoveIn: null, request, reload }));
  const reload = async () => {
    reloads += 1;
    render();
    return true;
  };
  function field(name: string) {
    const input = document.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
      `[name="${name}"]`,
    );
    assert.ok(input, name);
    return input;
  }
  const toggle = async () =>
    act(async () => {
      const details = document.querySelector("details");
      assert.ok(details);
      const toggled = new Promise<void>((resolve) =>
        details.addEventListener("toggle", () => resolve(), { once: true }),
      );
      details.open = !details.open;
      await toggled;
    });
  const submit = async () =>
    act(async () => {
      const form = document.querySelector("form");
      assert.ok(form);
      form.requestSubmit();
    });
  return {
    document,
    field,
    toggle,
    submit,
    saves,
    reloads: () => reloads,
    refuse: (response: Response) => {
      refusal = response;
    },
    render: () => act(render),
  };
}

test("adds requirements to an empty deal and opens the saved values after reload", async (t) => {
  const view = setup(t);
  await view.render();
  assert.equal(view.document.querySelector("summary")?.textContent, "Add client requirements");
  await view.toggle();
  assert.equal(view.field("min_sf").value, "");
  assert.match(view.field("min_sf").labels?.[0]?.textContent ?? "", /Minimum sq ft/);
  assert.equal(view.field("market_id").querySelector(`[value="${market}"]`)?.textContent, "Example Market");

  view.field("min_sf").value = "1800";
  view.field("max_sf").value = "2400";
  view.field("space_type").value = "Dental";
  view.field("market_id").value = market;
  view.field("max_rate_sf_yr").value = "32.50";
  view.field("must_haves").value = "Covered entrance";
  view.field("target_move_in_on").value = "2027-08-01";
  await view.submit();
  assert.equal(view.reloads(), 1);
  assert.deepEqual(view.saves, [
    {
      idempotency_key: view.saves[0]?.idempotency_key,
      min_sf: 1800,
      max_sf: 2400,
      space_type: "Dental",
      market_id: market,
      max_rate_sf_yr: 32.5,
      must_haves: "Covered entrance",
      target_move_in_on: "2027-08-01",
    },
  ]);
  assert.match(String(view.saves[0]?.idempotency_key), /^[a-f0-9-]{36}$/);
  assert.equal(view.document.querySelector("summary")?.textContent, "Client requirements");
  assert.match(view.document.querySelector('[role="status"]')?.textContent ?? "", /saved/i);
  await view.toggle();
  await view.toggle();
  assert.equal(view.field("market_id").value, market);
  assert.equal(view.field("target_move_in_on").value, "2027-08-01");
});

test("prefills an edit, checks the size range, and keeps the draft on a save refusal", async (t) => {
  const view = setup(t, {
    name: "Example requirement",
    min_sf: 1800,
    max_sf: 2400,
    space_type: "Dental",
    market_id: market,
    max_rate_sf_yr: 32.5,
    must_haves: null,
    target_move_in_on: "2027-08-01",
  });
  await view.render();
  await view.toggle();
  assert.equal(view.field("min_sf").value, "1800");
  assert.equal(view.field("max_sf").value, "2400");
  view.field("max_sf").value = "1600";
  await view.submit();
  assert.equal(view.saves.length, 0);
  assert.match(view.document.querySelector('[role="alert"]')?.textContent ?? "", /maximum.*minimum/i);

  view.field("max_sf").value = "2600";
  view.refuse(Response.json({ error: "invalid_field_value", fields: ["market_id"] }, { status: 400 }));
  await view.submit();
  assert.equal(view.saves[0]?.max_sf, 2600);
  assert.equal(view.saves[0]?.target_move_in_on, undefined);
  assert.equal(view.field("max_sf").value, "2600");
  assert.equal(view.reloads(), 0);
  assert.match(view.document.querySelector('[role="alert"]')?.textContent ?? "", /choose.*market/i);
});
