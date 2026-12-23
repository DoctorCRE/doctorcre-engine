import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { expect } from "@playwright/test";
import { chromium, quietLiveSocket } from "./browser-harness.ts";
import { chooseFilter, routeLeads } from "./leads-browser-fixture.ts";
import { emptyQuietFollowUps, id, lead, workspace } from "./leads-workspace-fixture.ts";

const renderedText = "innerText";

test("Needs attention counts worked follow-ups, open next steps and inquiries instead of import age", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await quietLiveSocket(page);
  await page.clock.setFixedTime(new Date("2026-12-12T16:00:00Z"));
  const due = "2026-12-11";
  const proposal = (n: number, fields: Record<string, unknown> = {}) => ({
    subject_type: "lead",
    subject_id: id(n),
    ref: null,
    name: `Dr. Example ${n}`,
    basis: "created_at",
    anchor_on: "2026-10-27",
    due_on: due,
    days_overdue: 1,
    ...fields,
  });
  await routeLeads(page, {
    getBoard: () => ({
      ...workspace(),
      leads: [
        lead(1),
        lead(2, { owner: "joe", next_action_date: due }),
        lead(3, { next_action_date: due }),
        lead(4, { stage: "outreach_active", owner: "joe", last_touch: "2026-10-27T12:00:00Z" }),
        lead(5, { new_inquiry: true }),
        lead(6, { stage: "outreach_active", owner: "joe" }),
      ],
    }),
    getQuiet: () => ({
      ...emptyQuietFollowUps(),
      proposals: [
        proposal(1),
        proposal(2, { next_action_date: due }),
        proposal(4, { basis: "last_contact" }),
        proposal(5),
        proposal(6),
      ],
    }),
  });
  await page.goto("http://localhost/leads");
  const attention = page.locator("#quietFilter");
  await expect(attention).toHaveAccessibleName("Needs attention, 3");
  const board = page.locator("#leadBoard");
  await expect(page.locator("#leadCount")).toHaveText("6 leads");
  await attention.click();
  await expect(page.locator("#leadCount")).toHaveText("3 leads");
  for (const [n, badge] of [
    [3, "Next step late"],
    [4, "Follow-up late"],
    [5, "New inquiry"],
  ] as const) {
    await expect(board.locator(`[data-lead-id="${id(n)}"] .lead-badge`)).toHaveText(badge);
  }
});

test("a recorded expansion segment stays a possible signal and a lead without a reason stays searchable", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await quietLiveSocket(page);
  await routeLeads(page, {
    getBoard: () => ({
      ...workspace(),
      leads: [
        lead(1, { segment: "Associate Doctor" }),
        lead(2, { segment: "New Entity - Formation" }),
        lead(3, { segment: "Additional location" }),
        lead(4, { segment: "Out-of-state mover" }),
        lead(5, { segment: "Practice transition and exit" }),
        lead(6, { est_lease_event: "2027-05-01", event_confidence: "medium", stage: "qualified" }),
        lead(7, { doctor_name: "Example Unknown Practice", segment: "Other", stage: "qualified" }),
      ],
    }),
  });
  await page.goto("http://localhost/leads");
  const board = page.locator("#leadBoard");
  await expect(page.locator("#leadCount")).toHaveText("7 leads");
  await expect(board.locator(".lead-badge")).toHaveText([
    "Possible associate",
    "Possible startup",
    "Possible expansion",
    "Possible relocation",
    "Possible transition",
    "Possible renewal",
  ]);
  await board.getByRole("button", { name: "Dr. Example 3", exact: true }).click();
  const drawer = page.locator("#leadDetail[open]");
  await expect(drawer.getByText("Possible expansion", { exact: true })).toBeVisible();
  await expect(drawer.getByText("Additional location", { exact: true })).toBeVisible();
  await page.locator("#closeDetail").click();
  await page.locator("#leadSearch").fill("Unknown Practice");
  await expect(page.locator("#leadCount")).toHaveText("1 lead");
  await expect(board.getByRole("button", { name: "Example Unknown Practice" })).toBeVisible();
});

test("the ranked List moves urgent leads ahead of quiet stages and keeps the same totals and destinations on phones", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const quiet = [1, 2, 3, 4, 5];
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 320, height: 568 },
    { width: 390, height: 844 },
  ]) {
    const page = await browser.newPage({ viewport, reducedMotion: "reduce", hasTouch: viewport.width < 400 });
    await quietLiveSocket(page);
    await page.clock.setFixedTime(new Date("2026-12-12T16:00:00Z"));
    await routeLeads(page, {
      getBoard: () => ({
        ...workspace(),
        leads: [
          ...quiet.map((n) => lead(n)),
          lead(6, { stage: "opportunity", next_action_date: "2026-12-11" }),
          lead(7, { stage: "outreach_active", new_from_email: true }),
          lead(8, { stage: "engaged", new_inquiry: true, city: "Mobile", state: "AL" }),
          lead(9, { stage: "qualified", doctor_name: "Example Unknown Practice" }),
        ],
      }),
      getQuiet: () => ({
        ...emptyQuietFollowUps(),
        proposals: quiet.map((n) => ({
          subject_type: "lead",
          subject_id: id(n),
          ref: `L-${n}`,
          name: `Dr. Example ${n}`,
          basis: "last_contact",
          anchor_on: "2026-10-01",
          due_on: "2026-11-15",
          days_overdue: 27,
        })),
      }),
    });
    await page.goto("http://localhost/leads");
    await expect(page.locator("#quietFilter")).toHaveAccessibleName("Needs attention, 8");
    if (viewport.width === 1440) await page.getByRole("button", { name: "List", exact: true }).click();

    const board = page.locator("#leadBoard");
    await expect(page.locator("#leadCount")).toHaveText("9 leads");
    await expect(board.locator("[data-lead-name]")).toHaveText([
      ...[8, 7, 6, ...quiet].map((n) => `Dr. Example ${n}`),
      "Example Unknown Practice",
    ]);
    const first = board.locator("[data-lead-name]").first();
    assert.ok(
      await first.evaluate((name) => name.getBoundingClientRect().bottom <= innerHeight),
      "the inquiry starts on screen",
    );
    const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    const boardOverflow = await sideways();
    assert.ok(boardOverflow <= 0, `${viewport.width}px board has ${boardOverflow}px sideways overflow`);

    await first.click();
    await expect(page.locator("#detailTitle")).toHaveText("Dr. Example 8");
    await expect(page.locator("#openLeadPage")).toHaveAttribute("href", `/leads?lead=${id(8)}&record-view=page`);
    const detailOverflow = await sideways();
    assert.ok(detailOverflow <= 0, `${viewport.width}px detail has ${detailOverflow}px sideways overflow`);
    await page.locator("#closeDetail").click();
    await chooseFilter(page, "market", "Mobile, AL");
    await expect(page.locator("#leadCount")).toHaveText("1 lead");
    await expect(board.locator("[data-lead-name]")).toHaveText(["Dr. Example 8"]);
    await page.close();
  }
});

for (const width of [390, 800, 1280])
  for (const theme of ["dark", "light"] satisfies ("light" | "dark")[]) {
    test(`Lead filters and records precede supporting panels at ${width}px ${theme}`, async (t) => {
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await routeLeads(page);
      await page.goto("http://localhost/leads");
      await page.getByRole("button", { name: "Show territory", exact: true }).click();
      await page.locator(".market-marker").first().waitFor();
      if (process.env.UI_SCREENSHOT_DIR) {
        await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({ path: `${process.env.UI_SCREENSHOT_DIR}/leads-${width}-${theme}.png`, fullPage: true });
        await page.screenshot({ path: `${process.env.UI_SCREENSHOT_DIR}/leads-${width}-${theme}-viewport.png` });
      }
      assert.equal(await page.locator("#leadSearch").isVisible(), true, "search is available in the main page");
      const controlsFit = await page.locator(".leads-band").evaluate((node) => {
        const box = node.getBoundingClientRect();
        return [...node.querySelectorAll("input, select, button")].every((child) => {
          const bounds = child.getBoundingClientRect();
          return bounds.width === 0 || (bounds.left >= box.left && bounds.right <= box.right);
        });
      });
      assert.equal(controlsFit, true, "the band fits the available width");
      {
        const positions = await page.evaluate(() => {
          const top = (selector: string) => {
            const element = document.querySelector(selector);
            if (!element) throw Error(`Missing element ${selector}`);
            return element.getBoundingClientRect().top;
          };
          return {
            "#leadSearch": top("#leadSearch"),
            "#leadBoard [data-lead-id]": top("#leadBoard [data-lead-id]"),
            ".territory": top(".territory"),
          };
        });
        assert.ok(positions["#leadSearch"] < positions["#leadBoard [data-lead-id]"], JSON.stringify(positions));
        assert.ok(positions["#leadBoard [data-lead-id]"] < 700, "matching records start on the first screen");
        assert.ok(
          positions["#leadBoard [data-lead-id]"] < positions[".territory"],
          "matching records precede territory",
        );
      }

      await chooseFilter(page, "stage", "qualified");
      assert.equal(await page.locator("#leadCount")[renderedText](), "1 lead");
      assert.equal(await page.locator("#filterSummary")[renderedText](), "1 matching lead");
      assert.equal(await page.locator("#hotLeads").count(), 0);
      if (process.env.UI_SCREENSHOT_DIR)
        await page.screenshot({
          path: `${process.env.UI_SCREENSHOT_DIR}/qualified-${width}-${theme}.png`,
          fullPage: true,
        });
      await page.locator("#leadBoard .lead-open").first().click();
      await page.locator("#detailStage").waitFor();
      if (process.env.UI_SCREENSHOT_DIR)
        await page.screenshot({
          path: `${process.env.UI_SCREENSHOT_DIR}/detail-${width}-${theme}.png`,
          fullPage: true,
        });
      const detailLayout = await page.locator("#detailBody").evaluate((node) => {
        const score = node.querySelector(".detail-score");
        const stage = node.querySelector("#detailStage");
        const contact = [...node.querySelectorAll("h3")].find((heading) => heading.textContent === "Contact");
        if (!score || !stage || !contact) throw Error("Missing score, stage action, or contact heading");
        return {
          scoreTop: score.getBoundingClientRect().top,
          stageTop: stage.getBoundingClientRect().top,
          contactTop: contact.getBoundingClientRect().top,
          panelsAreFlat: [...node.querySelectorAll(".detail-panel")].every((panel) => {
            const style = getComputedStyle(panel);
            return (
              style.backgroundColor === "rgba(0, 0, 0, 0)" &&
              parseFloat(style.borderLeftWidth) === 0 &&
              parseFloat(style.borderRadius) === 0
            );
          }),
        };
      });
      assert.ok(
        detailLayout.scoreTop < detailLayout.contactTop && detailLayout.stageTop < detailLayout.contactTop,
        "score and stage action lead the detail",
      );
      assert.equal(detailLayout.panelsAreFlat, true, "detail groups use spacing and dividers instead of nested cards");
      const detailText = await page.locator("#detailBody")[renderedText]();
      assert.doesNotMatch(
        detailText,
        /[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/i,
        "human details do not expose raw record UUIDs",
      );
      const sizes = await page
        .locator(".history small")
        .evaluateAll((nodes) => nodes.map((node) => parseFloat(getComputedStyle(node).fontSize)));
      // The small step of the type scale is 12px with a pointer and 13px on a touch screen.
      assert.ok(
        sizes.every((size) => size >= 12),
        JSON.stringify(sizes),
      );
      await page.locator("#closeDetail").click();
      await page.locator("#leadSearch").fill("no-synthetic-result");
      assert.equal(await page.locator("#leadBoard [data-lead-id]").count(), 0);
      assert.equal(await page.locator("#filterSummary")[renderedText](), "0 matching leads");
      if (process.env.UI_SCREENSHOT_DIR)
        await page.screenshot({ path: `${process.env.UI_SCREENSHOT_DIR}/empty-${width}-${theme}.png`, fullPage: true });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    });
  }
