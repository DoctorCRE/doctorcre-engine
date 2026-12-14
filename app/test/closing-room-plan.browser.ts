import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { Locator } from "playwright";
import type { PlanClosingRoom } from "../../shared/deals.ts";
import { type Descriptor, startFixture } from "../scripts/fixture-http.mjs";
import { uiAssets } from "../scripts/ui-bundle.mjs";
import type { Plan } from "../src/ui/deal-plan-model.ts";
import { chromium } from "./browser-harness.mjs";

const packet = (subject: string, lines: number) => ({
  to: "Example Counsel, Example Dental PLLC",
  emails: ["counsel@example.test", "client@example.test"],
  subject,
  body: Array.from({ length: lines }, (_, n) => `- Example line ${n + 1}`).join("\n"),
});

const room: PlanClosingRoom = {
  readiness: (
    [
      ["entity", "Final entity", "verify"],
      ["attorney", "Attorney", "ready"],
      ["title", "Title contact", "missing"],
      ["conditions", "Outstanding conditions", "verify"],
      ["signatures", "Required signatures", "missing"],
      ["estoppel", "Estoppel", "verify"],
      ["critical_dates", "Critical dates", "verify"],
      ["final_agreements", "Final agreements", "ready"],
      ["executed_comparable", "Executed comparable", "missing"],
      ["cpa_lease_back", "CPA and lease-back", "verify"],
    ] as const
  ).map(([key, label, state]) => ({ key, label, state, detail: `Example detail for ${label}.` })),
  closing_statement: {
    state: "unsigned",
    document: {
      id: "statement",
      name: "Example closing statement",
      kind: "other",
      version: 1,
      signature: "unsigned",
      reason: "a signature line is blank",
    },
    blocks_won: true,
    message: "Unsigned closing statement — cannot mark deal won",
  },
  final_agreements: [],
  dates: [{ id: "d1", label: "Closing", on: "2027-01-15", status: "confirmed" }],
  conditions: ["Order the survey · due 2027-01-03"],
  questions: ["Is an estoppel certificate required before closing, and who is collecting it?"],
  payment: { alerts: [], mentions: 0, unreadable: [] },
  packets: {
    closing: packet("Example Clinic Purchase: closing coordination", 24),
    documents: packet("Example Clinic Purchase: final documents", 8),
  },
};

const plan = {
  rows: [
    {
      kind: "critical_date",
      id: "critical-date:closing",
      phase: "closing",
      label: "Closing",
      on: "2027-01-15",
      status: "open",
      at_risk: false,
    },
  ],
  phases: [
    { phase: "legal", from_on: "2026-11-12", to_on: null, expected_from_on: null, expected_to_on: null },
    { phase: "closing", from_on: null, to_on: null, expected_from_on: null, expected_to_on: null },
  ],
  arrows: [],
  stale: null,
  expected_signing_on: null,
  closing_room: room,
} satisfies Plan;

async function height(locator: Locator) {
  const found = await locator.boundingBox();
  assert.ok(found, "the element is laid out");
  return found.height;
}

test("an opened closing room keeps the 1280x800 Plan chart and both Mail links in reach", async (t) => {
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
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(server.origin);
  await page.evaluate(async (plan) => {
    const modulePath = "/js/ui-deal-plan.generated.js";
    const { mountDealPlan }: typeof import("../src/ui/deal-plan.tsx") = await import(modulePath);
    const host = document.querySelector<HTMLElement>("#workspace-plan");
    if (!host) throw Error("The page has no Plan host");
    const statusHost = document.createElement("div");
    host.after(statusHost);
    mountDealPlan(host).update({
      mode: "plan",
      today: "2026-12-01",
      viewer: "joe",
      deal: "example-purchase",
      phase: "legal",
      active: true,
      kind: "purchase",
      plan,
      steps: [],
      canSave: false,
      statusHost,
      request: () => {
        throw Error("Opening the closing room never writes");
      },
      reload: async () => {},
    });
  }, plan);

  const plot = page.locator("#workspace-plan .deal-plan-chart");
  const closed = await height(plot);
  await page.getByText("Closing room", { exact: false }).first().click();
  const opened = await height(plot);
  assert.ok(opened >= 200, `the chart keeps a usable height (${opened}px of ${closed}px)`);

  const links = page.getByRole("link", { name: "Open in Mail" });
  assert.equal(await links.count(), 2);
  const hostBox = await page.locator("#workspace-plan").boundingBox();
  assert.ok(hostBox);
  for (const link of await links.all()) {
    await link.scrollIntoViewIfNeeded();
    const box = await link.boundingBox();
    assert.ok(box, "the Mail link is laid out");
    assert.ok(
      box.y >= hostBox.y && box.y + box.height <= hostBox.y + hostBox.height,
      "the Mail link sits inside the Plan",
    );
    const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("a")?.textContent ?? null, {
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
    });
    assert.equal(hit, "Open in Mail", "nothing covers or clips the Mail link");
  }
  assert.ok((await height(plot)) >= 200, "scrolling the closing room leaves the chart in place");
});
