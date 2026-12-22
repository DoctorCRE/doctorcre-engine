import { readFileSync } from "node:fs";
import { test } from "@e2e-dev/web";
import { expect } from "e2e";

// The synthetic board seed, with one automatic phase move recorded on d14.
const seed = JSON.parse(readFileSync(new URL("../../data/board-seed.json", import.meta.url), "utf8"));
seed.deals.find((deal: { id: string }) => deal.id === "d14").phase = "Negotiation";
seed.seed_events.push({
  id: "e2e-auto-loi",
  actor: "claude",
  verb: "patch-deal-field",
  subject_type: "deal",
  subject_id: "d14",
  field: "phase",
  old_value: "Research",
  new_value: "Negotiation",
  automatic: true,
  change_reason: "LOI sent",
  evidence_date: "2026-10-03",
  recorded_at: "2026-10-03T12:00:00Z",
});

test("W4 Local Deals board moves a deal and undoes only the move just made", async ({ app, browser, screen }) => {
  await browser.route("**/data/board-seed.json", (route) => route.fulfill({ json: seed }));
  await app.open("/deals");

  await expect(browser.locator("#pageTitle")).toHaveText("Deals");
  await expect(browser.locator(".kanban-column")).toHaveCount(7);
  await expect(browser.locator("footer #boardAsOf")).toContainText("Updated");
  const prospects = browser.locator("#prospectsLane [data-collapse-stage]");
  await expect(prospects).toContainText("Prospects");
  await prospects.tap();
  await expect(prospects).toHaveAttribute("aria-expanded", "false");
  await browser.reload();
  await expect(prospects).toHaveAttribute("aria-expanded", "false");
  await prospects.tap();
  await expect(prospects).toHaveAttribute("aria-expanded", "true");
  await expect(browser.locator(".deals-header-actions #addDealOpen")).toBeVisible();
  await expect(browser.locator("#kanban [data-add-to]")).toHaveCount(0);
  await expect(browser.locator('[data-column="negotiation"] [data-id="d14"] .auto-move')).toHaveCount(0);
  // A phone shows only the grouped board; the List view is a computer's.
  const phone = await browser.evaluate(() => innerWidth <= 760);
  if (!phone) {
    await browser.locator('#dealView [data-view="list"]').tap();
    const negotiating = '.deal-list [data-column="negotiation"]';
    await expect(browser.locator(`${negotiating} h3`)).toContainText("Negotiating");
    await expect(browser.locator(`${negotiating} .deal-row[data-id="d14"]`)).toBeVisible();
    await expect(browser.locator('.deal-row[data-id="d14"] .auto-move')).toContainText("Moved automatically: LOI sent");
    await expect(browser.locator('.deal-row[data-id="d14"] [data-undo]')).toHaveCount(0);
    await browser.locator('#dealView [data-view="board"]').tap();
  }

  await expect(browser.locator('[data-id="d14"] [data-undo]')).toHaveCount(0);

  // The fixture keeps the board; the answer is the engine's: a change id, so Undo moves the deal back.
  await browser.evaluate(async () => {
    const { state } = await import(String("/js/ui-pipeline.generated.js"));
    const getBoard = state.client.getBoard.bind(state.client);
    state.client.getBoard = async (...args: unknown[]) => ({ ...(await getBoard(...args)), next_deal_saves: true });
    const patch = state.client.patchDealField.bind(state.client);
    let changeId = 40;
    state.client.patchDealField = async (args: { deal: string }) => {
      const { event_id, event_recorded_at, ...saved } = await patch(args);
      changeId += 1;
      return { ...saved, deal_id: args.deal, change_id: changeId };
    };
    await state.boardSync.refreshBoard({ reason: "test" });
    return null;
  });

  const move = async () => {
    if (phone) {
      // Phones use the deal path; HTML drag remains desktop-only.
      await browser.locator('[data-column="negotiation"] [data-id="d23"] .card-open').tap();
      const legal = browser.locator('.deal-path button[data-path-phase="legal"]');
      await expect(legal).toBeVisible();
      await legal.tap();
    } else {
      await browser.evaluate(() => {
        document
          .querySelector('[data-column="negotiation"] [data-id="d23"]')
          ?.scrollIntoView({ block: "nearest", inline: "center", behavior: "instant" });
        return null;
      });
      await browser
        .locator('[data-column="negotiation"] [data-id="d23"]')
        .dragTo(browser.locator('[data-column="legal"]'));
    }
  };
  await move();
  if (phone) {
    await expect(browser.locator(".deal-path-ask")).toBeVisible();
    await browser.locator(".deal-path-ask [data-path-cancel]").tap();
    await expect(browser.locator(".deal-path-ask")).toBeHidden();
    await browser.locator("#panelClose").tap();
    await expect(browser.locator("#recordPanel")).toBeHidden();
  } else {
    await expect(browser.locator("#completionDialog")).toBeVisible();
    await browser.locator("#completionDialog #completionCancel").tap();
    await expect(browser.locator("#completionDialog")).toBeHidden();
  }
  await expect(browser.locator('[data-column="negotiation"] [data-id="d23"]')).toBeVisible();
  await move();
  if (phone) {
    await expect(browser.locator(".deal-path-ask")).toBeVisible();
    await browser.locator('.deal-path-ask button[type="submit"]').tap();
    await expect(browser.locator(".deal-path-ask")).toBeHidden();
    await browser.locator("#panelClose").tap();
    await expect(browser.locator("#recordPanel")).toBeHidden();
  } else {
    await expect(browser.locator("#completionDialog")).toBeVisible();
    await browser.locator("#completionConfirm").tap();
    await expect(browser.locator("#completionDialog")).toBeHidden();
  }
  await expect(browser.locator('[data-column="legal"] [data-id="d23"]')).toBeVisible();
  await expect(browser.locator('[data-column="negotiation"] [data-id="d23"]')).toHaveCount(0);
  await browser.locator(".toast button:not([data-toast-close])").tap();
  await expect(screen.getByRole("status").filter({ hasText: "moved back to Negotiating" })).toBeVisible();
  await expect(browser.locator('[data-column="negotiation"] [data-id="d23"]')).toBeVisible();
  await expect(browser.locator('[data-id="d23"] [data-undo]')).toHaveCount(0);
});
