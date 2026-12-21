import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { expect } from "@playwright/test";
import type { LeadTargetSuggestion } from "../../shared/leads.ts";
import { chromium } from "./browser-harness.ts";
import { chooseFilter, routeLeads } from "./leads-browser-fixture.ts";
import { id, lead, workspace } from "./leads-workspace-fixture.ts";

const { reachability } = JSON.parse(
  await readFile(new URL("./fixtures/lead-reachability/producer.json", import.meta.url), "utf8"),
).cases.reachable;
const reason = "Example clinic permit reported this week";
const source = "https://example.test/clinic-permit";

function dailyBoard() {
  const leads = Array.from({ length: 12 }, (_, i) => lead(i + 1, { owner: i < 10 ? null : "joe" }));
  leads[0] = lead(1, {
    reachability: {
      ...reachability,
      source_inputs: { ...reachability.source_inputs, cell: "+12025550101" },
    },
  });
  const suggested_targets = leads.map(
    (row, i): LeadTargetSuggestion => ({
      lead_id: row.id,
      party_id: row.party_id,
      name: row.doctor_name,
      practice_name: null,
      specialty: row.specialty,
      city: row.city,
      market: null,
      stage: row.stage,
      stage_label: "New",
      owner: row.owner,
      reason_kind: "territory_radar_signal",
      reason_summary: i ? "Example reason to call" : reason,
      radar_signal: {
        item_id: id(90),
        title: "Example clinic permit",
        category: "medical",
        corridor: "Example corridor",
        source_url: i ? "http://example.test/unsafe-source" : source,
        published_at: null,
      },
    }),
  );
  return { ...workspace(), leads, suggested_targets };
}

for (const width of [1440, 1280, 390]) {
  test(`Call list opens at ${width}px and fits with the lead reader open`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    await routeLeads(page, { getBoard: dailyBoard });
    await page.goto("http://localhost/leads");
    const calls = page.getByRole("button", { name: "Call list", exact: true });
    await calls.click();
    await expect(page).toHaveURL(/\?view=calls$/);
    const rows = page.locator("#leadBoard .lead-call-row");
    await expect(rows).toHaveCount(10);
    await expect(page.locator("#leadCount")).toHaveText("10 leads");
    await expect(rows.first()).toContainText(reason);
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.equal(await overflow(), 0);
    assert.equal(await rows.evaluateAll((items) => items.every((row) => row.scrollWidth <= row.clientWidth)), true);

    await rows.first().getByText(reason).click();
    const pane = page.locator("#leadDetail");
    await expect(pane).toBeVisible();
    await expect(page.locator("#detailTitle")).toHaveText("Dr. Example 1");
    await expect(rows.first().locator("[data-open]")).toHaveAttribute("aria-current", "true");
    assert.equal(await pane.evaluate((dialog) => dialog.matches(":modal")), width === 390);
    assert.equal(await overflow(), 0);
  });
}

test("Call list filters and restores the ranked queue, provides contact links, and opens a Doc draft", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const board = dailyBoard();
  const claims: string[] = [];
  await routeLeads(page, {
    getBoard: () => board,
    saveLead(leadId) {
      const row = board.leads.find(({ id }) => id === leadId);
      assert.ok(row);
      row.owner = "example-partner";
      claims.push(leadId);
      return Response.json({ ok: true, lead_id: leadId });
    },
  });
  await page.goto("http://localhost/leads?view=calls");
  const rows = page.locator(".lead-call-row");
  await expect(rows).toHaveCount(10);
  await chooseFilter(page, "owner", "joe");
  await expect(rows).toHaveCount(2);
  await page.locator("#leadSearch").fill("example 12");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Dr. Example 12");
  await page.locator("#leadSearch").fill("no matching practice");
  await expect(page.getByText("No leads to call match these filters.")).toBeVisible();
  await page.getByRole("button", { name: "Reset filters" }).click();
  await expect(rows).toHaveCount(10);

  const first = rows.first();
  await expect(first.getByRole("link", { name: "Source", exact: true })).toHaveAttribute("href", source);
  await expect(rows.nth(1).getByRole("link", { name: "Source", exact: true })).toHaveCount(0);
  for (const [name, scheme] of [
    ["Call", "tel:"],
    ["Email", "mailto:"],
  ] as const) {
    const link = first.getByRole("link", { name, exact: true });
    await expect(link).toHaveAttribute("href", new RegExp(`^${scheme}`));
    await link.evaluate((node) => node.addEventListener("click", (event) => event.preventDefault(), { once: true }));
    await link.click();
    await expect(page.locator("#leadDetail")).toBeHidden();
  }
  await first.getByRole("button", { name: "Claim", exact: true }).click();
  await expect(page.locator("#moveAnnouncement")).toHaveText("Lead claimed");
  assert.deepEqual(claims, [id(1)]);
  await expect(first.getByRole("button", { name: "Claim", exact: true })).toHaveCount(0);
  await expect(page.locator("#leadDetail")).toBeHidden();

  await first.getByRole("button", { name: "Draft opener" }).click();
  await expect(page.locator('[data-pane-tab="doc"]')).toHaveAttribute("aria-pressed", "true");
  const question = page.getByRole("textbox", { name: "Opener prompt" });
  await expect(question).toHaveValue(/Dr\. Example 1/);
  await expect(question).toHaveValue(new RegExp(reason));
  await expect(question).toHaveValue(/short first email/);
  await page.locator("#closeDetail").click();
  await rows.nth(1).getByRole("button", { name: "Dr. Example 2", exact: true }).click();
  await expect(page.locator("#detailTitle")).toBeVisible();
  await expect(question).toHaveCount(0);
});

test("a read-only Call list disables Claim and older workspaces offer the Board from an empty Call list", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  let board: ReturnType<typeof workspace> = dailyBoard();
  await routeLeads(page, { engineSignIn: true, readOnly: true, getBoard: () => board });
  await page.goto("http://localhost/leads?mode=live&view=calls");
  await expect(page.locator(".lead-call-row").first().getByRole("button", { name: "Claim" })).toBeDisabled();
  board = workspace();
  await page.reload();
  await expect(page.getByText("No leads to call today.")).toBeVisible();
  await page.getByRole("button", { name: "Show board" }).click();
  await expect(page).toHaveURL("http://localhost/leads?mode=live");
  await expect(page.locator("#leadBoard")).toHaveAttribute("data-view", "board");
});
