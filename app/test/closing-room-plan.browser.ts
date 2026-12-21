import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { Locator } from "playwright";
import type { PlanClosingRoom, PlanContractReview } from "../../shared/deals.ts";
import { type Descriptor, startFixture } from "../scripts/fixture-http.ts";
import { uiAssets } from "../scripts/ui-bundle.ts";
import type { Plan } from "../src/ui/deal-plan-model.ts";
import { chromium } from "./browser-harness.ts";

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
  sections_on_open: ["contract_review", "closing_room"],
} satisfies Plan;

const review: PlanContractReview = {
  kind: "purchase",
  workflow: { id: "workflow", version: 3 },
  steps: [],
  lenders: ["Example Lender"],
  dates: [],
  terms: null,
  offers: [],
};

async function height(locator: Locator) {
  const found = await locator.boundingBox();
  assert.ok(found, "the element is laid out");
  return found.height;
}

test("the contract review and closing room read on open and keep the 1280x800 Plan chart and both Mail links in reach", async (t) => {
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
  await page.evaluate(
    async ({ plan, room, review }) => {
      const modulePath = "/js/ui-deal-plan.generated.js";
      const { mountDealPlan }: typeof import("../src/ui/deal-plan.tsx") = await import(modulePath);
      const host = document.querySelector<HTMLElement>("#workspace-plan");
      if (!host) throw Error("The page has no Plan host");
      const statusHost = document.createElement("div");
      host.after(statusHost);
      const calls: string[] = [];
      document.body.dataset.calls = "[]";
      const answers: Record<string, unknown> = {
        "/api/engine/deals/example-purchase/closing-room": { closing_room: room },
        "/api/engine/deals/example-purchase/contract-review": { contract_review: review },
      };
      const handle = mountDealPlan(host);
      const show = (shown: typeof plan) =>
        handle.update({
          mode: "plan",
          today: "2026-12-01",
          viewer: "joe",
          deal: "example-purchase",
          phase: "legal",
          active: true,
          kind: "purchase",
          plan: shown,
          steps: [],
          canSave: false,
          statusHost,
          request: async (input, init) => {
            calls.push(`${init?.method ?? "GET"} ${String(input)}`);
            document.body.dataset.calls = JSON.stringify(calls);
            // The first closing room read fails so the partner can try again.
            if (calls.length === 1) return new Response(null, { status: 503 });
            return Response.json(answers[String(input)]);
          },
          reload: async () => {},
        });
      show(plan);
      Reflect.set(window, "refreshDeal", () => show({ ...plan }));
    },
    { plan, room, review },
  );
  const calls = async (): Promise<string[]> =>
    JSON.parse((await page.locator("body").getAttribute("data-calls")) ?? "[]");
  const roomRead = "GET /api/engine/deals/example-purchase/closing-room";
  const reviewRead = "GET /api/engine/deals/example-purchase/contract-review";
  assert.deepEqual(await calls(), [], "nothing is read until a section opens");

  const plot = page.locator("#workspace-plan .deal-plan-chart");
  const closed = await height(plot);
  const closingRoom = page.locator("details.closing-room");
  await closingRoom.locator("summary").click();
  await closingRoom.getByRole("alert").getByText("Couldn’t read the closing room.").waitFor();
  await closingRoom.getByRole("button", { name: "Try again" }).click();
  await closingRoom.getByText("Closing coordination packet").first().waitFor();
  assert.deepEqual(await calls(), [roomRead, roomRead]);
  assert.equal(
    await closingRoom.locator("summary").textContent(),
    "Closing room · Unsigned closing statement — cannot mark deal won",
  );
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

  await closingRoom.locator("summary").click();
  await closingRoom.locator("summary").click();
  await closingRoom.getByText("Closing coordination packet").first().waitFor();
  assert.deepEqual(await calls(), [roomRead, roomRead], "reopening keeps the room already read");

  const contractReview = page.locator("details.contract-review:not(.closing-room)");
  assert.equal(await contractReview.locator("summary").textContent(), "Purchase diligence");
  await contractReview.locator("summary").click();
  await contractReview.getByText("Lender on file · Example Lender").waitFor();
  assert.deepEqual(await calls(), [roomRead, roomRead, reviewRead]);
  await contractReview.locator("summary").click();

  await page.evaluate(() => Reflect.get(window, "refreshDeal")());
  await page.waitForFunction(() => JSON.parse(document.body.dataset.calls ?? "[]").length === 4);
  await closingRoom.getByText("Closing coordination packet").first().waitFor();
  assert.deepEqual(
    await calls(),
    [roomRead, roomRead, reviewRead, roomRead],
    "a fresh deal read rereads the open room",
  );
  await contractReview.locator("summary").click();
  await contractReview.getByText("Lender on file · Example Lender").waitFor();
  assert.deepEqual(
    await calls(),
    [roomRead, roomRead, reviewRead, roomRead, reviewRead],
    "a folded section reads the fresh deal when it opens again",
  );
});
