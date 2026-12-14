import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { type Descriptor, startFixture } from "../scripts/fixture-http.mjs";
import { uiAssets } from "../scripts/ui-bundle.mjs";
import type { Plan } from "../src/ui/deal-plan-model.ts";
import { chromium } from "./browser-harness.mjs";

const plan = {
  rows: [
    {
      kind: "todo",
      id: "intro_call",
      phase: "research",
      label: "Onboarding call",
      typical_days: null,
      state: "finished",
      from_on: "2026-11-03",
      to_on: "2026-11-03",
      parts: [
        { id: "requirements", label: "Confirm client requirements", state: "recorded", on: "2026-11-03" },
        { id: "purchase_lease_analysis", label: "Compare purchase and lease", state: "covered", on: null },
        { id: "record_intro", label: "Record the call with consent", state: "skipped", on: null },
      ],
    },
    {
      kind: "todo",
      id: "bank_approval",
      phase: "research",
      label: "Secure funding approval",
      typical_days: null,
      state: "expected",
      expected_from_on: "2026-12-01",
      expected_to_on: "2026-12-10",
      parts: [{ id: "financing_prework", label: "Prepare purchase financing", state: "open", on: null }],
    },
    {
      kind: "critical_date",
      id: "critical-date:example",
      phase: "research",
      label: "Example option notice",
      on: "2026-11-20",
      status: "proposed",
      review_reason: "overdue",
      at_risk: false,
    },
  ],
  phases: [
    { phase: "research", from_on: "2026-11-01", to_on: null, expected_from_on: null, expected_to_on: "2026-12-10" },
    { phase: "site_selection", from_on: null, to_on: null, expected_from_on: "2026-12-10", expected_to_on: null },
  ],
  arrows: [],
  stale: null,
  expected_signing_on: null,
} satisfies Plan;

test("Onboarding call is one dated Plan row that opens its topic checklist as status chips", async (t) => {
  const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
  const routes = new Map<string, Descriptor>(
    [...(await uiAssets(read))].map(([path, body]) => [`/${path}`, { body, contentType: "text/javascript" }]),
  );
  for (const css of ["css/tokens.css", "css/timeline.css"])
    routes.set(`/${css}`, { body: await read(css), contentType: "text/css" });
  routes.set("/", {
    contentType: "text/html",
    body: '<!doctype html><html data-theme="light"><head><link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/timeline.css"><style>body{margin:0}#workspace-plan{height:650px}</style></head><body class="app-layout-main"><section id="workspace-plan"></section></body></html>',
  });
  const server = await startFixture({ routes });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  await page.goto(server.origin);
  await page.evaluate(async (plan) => {
    const modulePath = "/js/ui-deal-plan.generated.js";
    const { mountDealPlan }: typeof import("../src/ui/deal-plan.tsx") = await import(modulePath);
    const host = document.querySelector<HTMLElement>("#workspace-plan");
    if (!host) throw Error("The page has no Plan host");
    const statusHost = document.createElement("div");
    host.after(statusHost);
    const opened: string[] = [];
    Object.assign(window, { opened });
    mountDealPlan(host).update({
      mode: "plan",
      today: "2026-12-01",
      viewer: "joe",
      deal: "example-purchase",
      phase: "research",
      active: true,
      kind: "purchase",
      plan,
      steps: [],
      canSave: false,
      statusHost,
      openWorkflow: { items: new Set(["purchase_lease_analysis"]), open: (item) => opened.push(item) },
      request: () => {
        throw Error("Opening a checklist never writes");
      },
      reload: async () => {},
    });
  }, plan);

  const items = page.getByRole("list", { name: "Plan items" });
  assert.deepEqual(await items.locator("[data-plan-item]").allTextContents(), [
    "Onboarding call",
    "Example option notice",
    "Secure funding approval",
  ]);
  await items.getByRole("button", { name: "Onboarding call" }).click();
  const checklist = page.getByRole("region", { name: "Onboarding call checklist" });
  assert.deepEqual(await checklist.locator("li > span:first-child").allTextContents(), [
    "Confirm client requirements",
    "Compare purchase and lease",
    "Record the call with consent",
  ]);
  assert.deepEqual(await checklist.locator(".deal-plan-part-status").allTextContents(), [
    "Done · Nov 3",
    "Covered",
    "Skipped",
  ]);
  assert.equal(await page.locator('#workspace-plan input[type="checkbox"]').count(), 0, "no checkboxes");
  assert.equal(await checklist.getByRole("button").count(), 1, "only a topic with guidance opens it");
  await checklist.getByRole("button", { name: "Compare purchase and lease: Covered. Guidance and actions" }).click();
  assert.deepEqual(await page.evaluate(() => Reflect.get(window, "opened")), ["purchase_lease_analysis"]);

  await items.getByRole("button", { name: "Example option notice" }).click();
  await page.getByText("This proposed date has passed. Review it before confirming.").waitFor();
  assert.equal(await page.getByText(/overdue/i).count(), 0, "a passed proposal is never called overdue");
});
