import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { DealBuildout } from "../../shared/buildout.ts";
import { type Descriptor, startFixture } from "../scripts/fixture-http.mjs";
import { uiAssets } from "../scripts/ui-bundle.mjs";
import type { Plan } from "../src/ui/deal-plan-model.ts";
import { chromium } from "./browser-harness.mjs";

const draft = (kind: "missing_bid" | "estoppel", to: string) => ({
  kind,
  to,
  emails: [`${kind}@example.test`],
  subject: `Example Dental Lease: ${kind}`,
  body: Array.from({ length: 12 }, (_, n) => `- Example line ${n + 1}`).join("\n"),
});

const buildout: DealBuildout = {
  allowance: {
    unit: "per_sf",
    per_sf_cents: 4000,
    area_sf: 2500,
    area_basis: "rentable",
    total_cents: 10_000_000,
    source: "Lease version 2",
  },
  offer_allowance: { unit: "lump_sum", total_cents: 9_000_000, source: "Accepted round 3" },
  trades: [
    { trade: "Electrical", responsibility: "landlord" },
    { trade: "HVAC", responsibility: "unassigned" },
    { trade: "Plumbing", responsibility: "tenant" },
  ],
  bids: [
    {
      file: { id: "a", name: "Example_Builders_tenant_improvement_bid_revised_final_version.pdf" },
      contractor: "Example Builders",
      readable: true,
      total_cents: 4_250_000,
      answers: {
        Electrical: { state: "priced", cents: 3_000_000 },
        HVAC: { state: "open" },
        Plumbing: { state: "priced", cents: 1_250_000 },
      },
      open_trades: ["HVAC"],
      exclusions: [],
      overage: { state: "within", remaining_cents: 5_750_000, complete: false },
    },
    {
      file: { id: "b", name: "Other quote.pdf" },
      contractor: null,
      readable: true,
      total_cents: 5_000_000,
      answers: {
        Electrical: { state: "priced", cents: 2_800_000 },
        HVAC: { state: "priced", cents: 2_200_000 },
        Plumbing: { state: "excluded" },
      },
      open_trades: ["Plumbing"],
      exclusions: ["Plumbing - excluded"],
      overage: { state: "within", remaining_cents: 5_000_000, complete: false },
    },
  ],
  change_orders: [
    { file: { id: "co", name: "Change order 1.pdf" }, cents: null },
    { file: { id: "co2", name: "Change order 2.pdf" }, cents: 150_000 },
  ],
  proof: [
    { need: "paid_invoices", files: [] },
    { need: "lien_waivers", files: [{ id: "w", name: "Lien waiver.pdf" }] },
    { need: "certificate_of_occupancy", files: [] },
  ],
  delivery: null,
  rent_start: { basis: "after_delivery", days: 90, source: "Lease version 2" },
  commencement: { basis: "fixed", on: "2027-03-01", source: "Lease version 2" },
  occupancy: { state: "planned", on: "2027-06-01" },
  estoppels: [],
  flags: [
    { kind: "allowance_mismatch", lease: "$40.00 per sq ft", offer: "$90,000.00 lump sum" },
    { kind: "unpriced_trades", bid: "Other quote.pdf", trades: ["Plumbing"] },
    { kind: "rent_waits_on_delivery", days: 90 },
  ],
  drafts: [draft("missing_bid", "Example Builders"), draft("estoppel", "Example Landlord LLC")],
};

const plan = {
  rows: [],
  phases: [{ phase: "legal", from_on: "2026-11-12", to_on: null, expected_from_on: null, expected_to_on: null }],
  arrows: [],
  stale: null,
  expected_signing_on: null,
} satisfies Plan;

test("Build-out and TI reads on open, keeps open trades visible and fits 320, 390 and 1440px touch screens", async (t) => {
  const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
  const routes = new Map<string, Descriptor>(
    [...(await uiAssets(read))].map(([path, body]) => [`/${path}`, { body, contentType: "text/javascript" }]),
  );
  for (const css of ["css/tokens.css", "css/timeline.css"])
    routes.set(`/${css}`, { body: await read(css), contentType: "text/css" });
  routes.set("/", {
    contentType: "text/html",
    body: '<!doctype html><html data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/timeline.css"><style>body{margin:0}#workspace-plan{height:650px}</style></head><body class="app-layout-main"><section id="workspace-plan"></section></body></html>',
  });
  const server = await startFixture({ routes });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [320, 390, 1440]) {
    await t.test(`${width}px`, async () => {
      const context = await browser.newContext({
        viewport: { width, height: 800 },
        hasTouch: true,
        isMobile: true,
      });
      const page = await context.newPage();
      await page.goto(server.origin);
      await page.evaluate(
        async ({ plan, buildout }) => {
          const modulePath = "/js/ui-deal-plan.generated.js";
          const { mountDealPlan }: typeof import("../src/ui/deal-plan.tsx") = await import(modulePath);
          const host = document.querySelector<HTMLElement>("#workspace-plan");
          if (!host) throw Error("The page has no Plan host");
          const statusHost = document.createElement("div");
          host.after(statusHost);
          const calls: string[] = [];
          document.body.dataset.calls = "[]";
          mountDealPlan(host).update({
            mode: "plan",
            today: "2026-12-01",
            viewer: "joe",
            deal: "example-lease",
            phase: "legal",
            active: true,
            kind: "lease",
            plan,
            steps: [],
            canSave: true,
            statusHost,
            request: async (input, init) => {
              calls.push(`${init?.method ?? "GET"} ${String(input)}`);
              document.body.dataset.calls = JSON.stringify(calls);
              return new Response(JSON.stringify(buildout), { headers: { "content-type": "application/json" } });
            },
            reload: async () => {},
          });
        },
        { plan, buildout },
      );
      const calls = async (): Promise<string[]> =>
        JSON.parse((await page.locator("body").getAttribute("data-calls")) ?? "[]");
      assert.deepEqual(await calls(), [], "nothing is read until the section opens");

      const section = page.locator(".deal-plan-buildout");
      await section.locator("summary").click();
      await page.getByText("Scope by trade").waitFor();
      assert.deepEqual(await calls(), ["GET /api/engine/buildout/example-lease"]);

      const text = (await section.textContent()) ?? "";
      assert.doesNotMatch(text, /\$0\.00/, "no open trade or unread change order shows as $0");
      assert.match(text, /HVAC · Who does it is not in the lease/);
      assert.match(text, /Example_Builders_tenant_improvement_bid_revised_final_version\.pdf: Not priced/);
      assert.match(text, /Other quote\.pdf: Excluded, not priced/);
      assert.match(text, /Change order 1\.pdf · Amount unreadable/);
      assert.match(text, /Filed change orders · at least \$1,500\.00, 1 unread/);
      assert.match(text, /Rent starts · 90 days after delivery · Lease version 2/);
      assert.match(text, /Commencement · Mar 1, 2027 · Lease version 2/);
      assert.match(text, /Occupancy · Planned move-in Jun 1, 2027/);
      assert.match(text, /Delivery · Not evidenced yet/);
      assert.equal(
        await section
          .locator(".deal-plan-buildout-answer > strong", { hasText: /: (Not priced|Excluded, not priced)$/ })
          .count(),
        2,
        "both open answers stand out",
      );
      assert.equal(await section.locator("[style]").count(), 0, "no inline styles");

      for (const link of await page.getByRole("link", { name: "Open in Mail" }).all())
        assert.match((await link.getAttribute("href")) ?? "", /^mailto:/);
      await page.getByRole("button", { name: "Copy draft" }).first().click();
      assert.equal((await calls()).length, 1, "copying a draft sends, saves and approves nothing");

      const targets = section.locator("summary, button, a");
      assert.ok((await targets.count()) >= 5);
      for (const target of await targets.all()) {
        await target.scrollIntoViewIfNeeded();
        const box = await target.boundingBox();
        assert.ok(box, "the control is laid out");
        assert.ok(box.height >= 44, `${await target.textContent()} is ${box.height}px tall at ${width}px`);
      }
      const overflow = await page.evaluate(() => {
        const band = document.querySelector<HTMLElement>(".deal-plan-buildout");
        return {
          page: document.documentElement.scrollWidth - innerWidth,
          band: band ? band.scrollWidth - band.clientWidth : Number.NaN,
        };
      });
      assert.deepEqual(overflow, { page: 0, band: 0 }, `nothing overflows sideways at ${width}px`);
      await context.close();
    });
  }
});
