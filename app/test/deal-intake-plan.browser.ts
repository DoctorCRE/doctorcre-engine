import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { Locator } from "playwright";
import type { IntakeDraft, PlanIntakePrep } from "../../shared/deals.ts";
import { type Descriptor, startFixture } from "../scripts/fixture-http.mjs";
import { uiAssets } from "../scripts/ui-bundle.mjs";
import type { Plan } from "../src/ui/deal-plan-model.ts";
import { chromium } from "./browser-harness.mjs";

const draft = (to: string, emails: string[], subject: string): IntakeDraft => ({
  to,
  emails,
  subject,
  body: Array.from({ length: 8 }, (_, n) => `Example line ${n + 1}`).join("\n"),
});

const prep: PlanIntakePrep = {
  representation: { state: "signed", detail: "Signed agreement on file: Example agreement." },
  holds: [],
  welcome: draft("Example Dental PLLC", ["office@example.test"], "Example Relocation: welcome"),
  feasibility: {
    verified: [
      { label: "Deal type", value: "Lease · Relocation", source: "Deal record" },
      { label: "Size", value: "2,400–3,000 SF", source: "Space need “Example need”" },
    ],
    unverified: [{ label: "Target move-in", question: "When does the client need to be open in the new space?" }],
  },
  guidance: [],
  team: (
    [
      ["attorney", "Attorney", ["counsel@example.test"]],
      ["contractor", "Contractor", ["office@example.test"]],
      ["architect", "Architect", ["office@example.test"]],
      ["equipment_it", "Equipment and IT", []],
    ] as const
  ).map(([role, label, emails]) => ({
    role,
    label,
    reason: `Example reason for ${label}.`,
    on_deal: [],
    introduction: draft(emails.length ? "Example recipient" : "Client", [...emails], `Example: ${label} introduction`),
  })),
  market: [
    { label: "Target market", state: "ready", detail: "Example City" },
    { label: "Market survey", state: "verify", detail: "Inputs are on file. No survey recorded yet." },
  ],
};

const plan = {
  rows: [
    {
      kind: "critical_date",
      id: "critical-date:move-in",
      phase: "research",
      label: "Move-in",
      on: "2027-06-01",
      status: "open",
      at_risk: false,
    },
  ],
  phases: [
    { phase: "research", from_on: "2026-11-12", to_on: null, expected_from_on: null, expected_to_on: null },
    { phase: "site_selection", from_on: null, to_on: null, expected_from_on: null, expected_to_on: null },
  ],
  arrows: [],
  stale: null,
  expected_signing_on: null,
  intake_prep: prep,
} satisfies Plan;

async function height(locator: Locator) {
  const found = await locator.boundingBox();
  assert.ok(found, "the element is laid out");
  return found.height;
}

test("opened intake prep keeps the 1280x800 Plan chart and every Mail link in reach", async (t) => {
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
      deal: "example-relocation",
      phase: "research",
      active: true,
      kind: "lease",
      plan,
      steps: [],
      canSave: false,
      statusHost,
      request: () => {
        throw Error("Opening intake prep never writes");
      },
      reload: async () => {},
    });
  }, plan);

  const plot = page.locator("#workspace-plan .deal-plan-chart");
  const closed = await height(plot);
  await page.getByText("Intake & team prep", { exact: false }).first().click();
  const opened = await height(plot);
  assert.ok(opened >= 200, `the chart keeps a usable height (${opened}px of ${closed}px)`);

  const links = page.getByRole("link", { name: "Open in Mail" });
  assert.equal(await links.count(), 4, "the welcome note and three introductions with reviewed recipients");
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
  assert.equal(await page.getByRole("button", { name: "Copy" }).count(), 5);
  assert.ok((await height(plot)) >= 200, "scrolling intake prep leaves the chart in place");
});
