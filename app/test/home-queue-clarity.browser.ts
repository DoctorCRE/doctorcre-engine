import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import { quietLiveSocket } from "./browser-harness.mjs";
import { dashboard, id, mailCard, useHomeSectionsArtifact as prepareHome, step } from "./home-sections-fixture.mjs";

prepareHome();

const vendorStep = step(1, "Review the next action", {
  task_category: "Vendor Hunt",
  context_label: "Sample Lender",
  deal_id: null,
  open_url: `/relationships?node=party:${id(70)}&step=${id(1)}`,
  why: "First contact with the sample lending desk. They hear about new practices early.",
});
const suggestionHref = `/inbox/card/suggestion%3A${id(42)}?exact=1`;
const rank = (fields: Record<string, unknown>) => ({ ...fields, rank_reason: "Waiting since 2026-11-02" });
const ranked = [
  rank({
    kind: "follow_up",
    record: {
      ref: { kind: "attention_item", id: id(42) },
      label: "Prepare for the introduction",
      href: suggestionHref,
    },
    record_name: "Sample Dental Relocation",
    estimated_fee: 10000,
    due_on: null,
  }),
  rank({
    kind: "deal",
    record: {
      ref: { kind: "attention_item", id: id(60) },
      label: "Sample Clinic Lease",
      href: `/deals?deal=${id(60)}`,
    },
    attention: { reason: "Email unanswered · 2d", since: "2026-11-02" },
    due_on: null,
  }),
  rank({
    kind: "follow_up",
    record: { ref: { kind: "attention_item", id: id(1) }, label: vendorStep.title, href: "/" },
    record_name: "Sample Lender",
  }),
];

async function open(t: TestContext, width: number, theme: "light" | "dark" = "dark") {
  const fixture = await dashboard(t, width, theme);
  const { page, state } = fixture;
  await quietLiveSocket(page);
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      headers: { "x-doctorcre-partner-sign-in": "engine" },
      json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
    }),
  );
  state.items = [vendorStep, step(2, "Send the sample floor plan", { due_on: null })];
  Object.assign(state, { linkedDisposition: { ...mailCard, requested_item_id: `suggestion:${id(42)}` } });
  await page.route("**/api/engine/doc/work/ranked", (route) =>
    route.fulfill({ json: { items: ranked, unavailable_sources: [] } }),
  );
  await page.route("**/api/engine/doc/work/ready", (route) => route.fulfill({ json: { items: [] } }));
  await fixture.open("/?mode=live");
  return page;
}

test("every ranked Home card names its record and the work it asks for", async (t) => {
  const page = await open(t, 1440);
  const rows = page.locator(".home-move-list .home-move-row");
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(0)).toContainText("Deal · Suggestion");
  await expect(rows.nth(0).locator(".home-move-record")).toHaveText("Sample Dental Relocation");
  await expect(rows.nth(0).locator(".v2-row-title")).toHaveText("Prepare for the introduction");
  await expect(rows.nth(1).locator(".home-move-record")).toHaveText("Sample Clinic Lease");
  await expect(rows.nth(1).locator(".v2-row-title")).toHaveText("Answer the client or broker email");
  await expect(rows.nth(2).locator(".home-move-record")).toHaveText("Sample Lender");
  await expect(rows.nth(2).locator(".home-move-summary")).toHaveText("First contact with the sample lending desk.");
  assert.equal(await page.locator(".home-move-list a.home-move-row").count(), 0);
});

test("a ranked card opens in the Home pane with its review and a link out", async (t) => {
  const page = await open(t, 1440);
  const pane = page.getByRole("region", { name: "Selected move" });
  await page.locator(".home-move-list .home-move-row").nth(1).click();
  assert.equal(new URL(page.url()).pathname, "/");
  await expect(pane.locator(".v2-pane-title")).toHaveText("Answer the client or broker email");
  await expect(pane.getByRole("link", { name: "Open deal" })).toHaveAttribute("href", `/deals?deal=${id(60)}`);

  await page.locator(".home-move-list .home-move-row").nth(0).click();
  assert.equal(new URL(page.url()).pathname, "/");
  await expect(pane.locator(".v2-pane-title")).toHaveText("Prepare for the introduction");
  await expect(pane.locator(".home-focus-context")).toHaveText("Sample Dental Relocation");
  await expect(pane.locator(".home-embedded-review, .inbox-detail").first()).toBeVisible();
  await expect(pane.getByRole("link", { name: "Open record" })).toHaveAttribute("href", suggestionHref);
});

test("the Home badge, Doc's read and All count the same moves, ranked or not", async (t) => {
  const page = await open(t, 1440);
  const all = page.locator(".v2-segment", { hasText: "All" }).locator(".v2-count");
  await expect(all).toHaveText("4");
  await expect(page.locator("#navUnreadBadge")).toHaveText("4");
  await expect(page.locator(".home-docs-read p").first()).toContainText("4 moves.");
  assert.match(await page.title(), /^\(4\) /);
});

test("a phone opens a ranked card in the sheet", async (t) => {
  const page = await open(t, 390);
  await page.locator(".home-move-list .home-move-row").nth(1).click();
  const sheet = page.locator("dialog[open]");
  await expect(sheet.locator(".v2-pane-title")).toHaveText("Answer the client or broker email");
  assert.equal(new URL(page.url()).pathname, "/");
});
