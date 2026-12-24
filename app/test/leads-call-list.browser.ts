import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { expect } from "@playwright/test";
import type { LeadTargetSuggestion } from "../../shared/leads.ts";
import { chromium } from "./browser-harness.ts";
import { answeredTurn } from "./doc-chat-fixture.ts";
import { chooseFilter, routeLeads } from "./leads-browser-fixture.ts";
import { id, lead, workspace } from "./leads-workspace-fixture.ts";

const { cases } = JSON.parse(
  await readFile(new URL("./fixtures/lead-reachability/producer.json", import.meta.url), "utf8"),
);
const { reachability } = cases.reachable;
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

for (const width of [1440, 1280, 700, 390]) {
  test(`Call list opens at ${width}px and fits with the lead reader open`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    await routeLeads(page, { getBoard: dailyBoard });
    await page.goto("http://localhost/leads");
    const phone = width <= 760;
    const filter = page.getByRole("button", { name: "Filter", exact: true });
    if (phone) await filter.click();
    const layout = page.getByRole("group", { name: "Layout" });
    const board = layout.getByRole("button", { name: "Board", exact: true, includeHidden: true });
    const list = layout.getByRole("button", { name: "List", exact: true });
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (phone) {
      await expect(board).toBeHidden();
      await expect(list).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("#leadBoard")).toHaveAttribute("data-view", "list");
      assert.equal(await overflow(), 0);
    } else {
      await expect(board).toBeVisible();
      await expect(board).toHaveAttribute("aria-pressed", "true");
    }
    const calls = page.locator('#leadView [data-lead-view="calls"]');
    await calls.click();
    await expect(page).toHaveURL(/\?view=calls$/);
    await expect(calls).toHaveAttribute("aria-pressed", "true");
    const listControl = page.locator('#leadView [data-lead-view="list"]');
    await expect(listControl).toHaveAttribute("aria-pressed", "false");
    if (phone) {
      assert.equal(await overflow(), 0);
      await filter.click();
      await list.click();
      await expect(listControl).toHaveAttribute("aria-pressed", "true");
      await expect(calls).toHaveAttribute("aria-pressed", "false");
      await expect(page.locator("#leadBoard")).toHaveAttribute("data-view", "list");
      assert.equal(await overflow(), 0);
      await filter.click();
      await calls.click();
    }
    const rows = page.locator("#leadBoard .lead-call-row");
    await expect(rows).toHaveCount(10);
    await expect(page.locator("#leadCount")).toHaveText("10 leads");
    await expect(rows.first()).toContainText(reason);
    assert.equal(await overflow(), 0);
    assert.equal(await rows.evaluateAll((items) => items.every((row) => row.scrollWidth <= row.clientWidth)), true);

    await rows.first().getByRole("button", { name: "Dr. Example 1", exact: true }).click();
    const pane = page.locator("#leadDetail");
    await expect(pane).toBeVisible();
    await expect(page.locator("#detailTitle")).toHaveText("Dr. Example 1");
    await expect(rows.first().locator("[data-open]")).toHaveAttribute("aria-current", "true");
    assert.equal(await pane.evaluate((dialog) => dialog.matches(":modal")), phone);
    assert.equal(await overflow(), 0);
  });
}

test("the phone reader's contact link stays in place while the sheet opens", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    document.addEventListener("animationstart", ({ target }) => {
      if (target instanceof HTMLDialogElement && target.id === "leadDetail")
        for (const animation of target.getAnimations()) animation.pause();
    });
  });
  await routeLeads(page, { getBoard: dailyBoard });
  await page.goto("http://localhost/leads");
  await page.getByRole("button", { name: "Dr. Example 1", exact: true }).click();
  const phone = page.locator('#leadDetail a[href^="tel:"]').first();
  const [opening, open] = await phone.evaluate((link) => {
    const animations = link.closest("dialog")?.getAnimations() ?? [];
    for (const animation of animations) animation.currentTime = 0;
    const opening = link.getBoundingClientRect().top;
    for (const animation of animations) animation.finish();
    return [opening, link.getBoundingClientRect().top];
  });
  assert.equal(opening, open, "opening the sheet keeps the phone link at its final position");
});

test("Call list filters and restores the ranked queue and provides contact links", async (t) => {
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
});

for (const width of [1440, 390]) {
  test(`a lead not yet reached still offers one-tap Call and Email at ${width}px`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const board = dailyBoard();
    const research = cases.unknown.reachability;
    board.leads[1] = lead(2, {
      reachability: {
        ...research,
        source_inputs: { ...research.source_inputs, email: "research@example.test", phone: "+12025550102" },
      },
    });
    await routeLeads(page, { getBoard: () => board });
    await page.goto("http://localhost/leads?view=calls");
    const row = page.locator(".lead-call-row").nth(1);
    const call = row.getByRole("link", { name: "Call", exact: true });
    const email = row.getByRole("link", { name: "Email", exact: true });
    await expect(call).toHaveAttribute("href", "tel:+12025550102");
    await expect(email).toHaveAttribute("href", "mailto:research@example.test");
    await expect(page.locator(".lead-call-row").nth(2).getByRole("link", { name: "Call", exact: true })).toHaveCount(0);
    if (width === 390)
      for (const link of [call, email]) {
        const box = await link.boundingBox();
        assert.ok(box && box.height >= 44, "a contact link is a 44px touch target on a phone");
      }
  });
}

test("Draft opener opens Ask Doc and sends the lead's exact evidence on one click in live mode", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const board = dailyBoard();
  await routeLeads(page, { getBoard: () => board, engineSignIn: true, actor: "joe" });
  await page.route("**/api/engine/doc/conversations", (route) =>
    route.fulfill({ json: { conversations: [], next_before: null } }),
  );
  const turns = /\/api\/engine\/doc\/turns\?/;
  const accept = Promise.withResolvers<void>();
  await page.route(turns, async (route) => {
    await accept.promise;
    const { question, context, idempotency_key } = route.request().postDataJSON();
    await route.fulfill({
      json: {
        conversation_id: id(200),
        turn: {
          ...answeredTurn,
          question,
          context,
          idempotency_key,
          answer: { ...answeredTurn.answer, text: "Example call opener and first email." },
        },
      },
    });
  });
  await page.goto("http://localhost/leads?mode=live&view=calls");
  const doc = page.getByRole("dialog", { name: "Ask Doc" });
  try {
    const [request] = await Promise.all([
      page.waitForRequest(turns, { timeout: 5_000 }),
      page.locator(".lead-call-row").first().getByRole("button", { name: "Draft opener" }).click(),
    ]);
    await expect(doc.getByRole("heading", { name: "Ask Doc" })).toContainText("Dr. Example 1");
    assert.equal(request.method(), "POST");
    const sent = request.postDataJSON();
    assert.deepEqual(sent.context, { kind: "lead", id: board.leads[0]?.party_id });
    assert.ok(sent.question.includes("Draft a brief call opener and a short first email for Dr. Example 1"));
    assert.ok(sent.question.includes(`Why now: ${reason}\n`));
    assert.ok(sent.question.includes(`Territory Radar source: Example clinic permit · ${source}\n`));
  } finally {
    accept.resolve();
  }
  await expect(doc.getByText("Example call opener and first email.")).toBeVisible();
  await expect(doc.getByRole("link", { name: "Open full Ask Doc" })).toHaveAttribute("href", /[?&]mode=live(?:&|$)/);
  await expect(page.locator("#leadDetail")).toBeHidden();
});

test("a read-only Call list disables writes and older workspaces offer the Board from an empty Call list", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  let board: ReturnType<typeof workspace> = dailyBoard();
  await routeLeads(page, { engineSignIn: true, readOnly: true, getBoard: () => board });
  await page.goto("http://localhost/leads?mode=live&view=calls");
  await expect(page.locator(".lead-call-row").first().getByRole("button", { name: "Claim" })).toBeDisabled();
  await expect(page.locator(".lead-call-row").first().getByRole("button", { name: "Draft opener" })).toBeDisabled();
  board = workspace();
  await page.reload();
  await expect(page.getByText("No leads to call today.")).toBeVisible();
  await page.getByRole("button", { name: "Show board" }).click();
  await expect(page).toHaveURL("http://localhost/leads?mode=live");
  await expect(page.locator("#leadBoard")).toHaveAttribute("data-view", "board");
});
