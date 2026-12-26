import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { expect } from "@playwright/test";
import { recordInsightExamples } from "../../shared/record-insight.ts";
import { chromium, pausedClock } from "./browser-harness.ts";
import { routeLeads } from "./leads-browser-fixture.ts";
import { detail, workspace } from "./leads-workspace-fixture.ts";
import { required } from "./test-values.ts";

test("the phone Leads sheet gives Evidence a marker and styles the Add step button and Repeat menu", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await routeLeads(page, {
    engineSignIn: true,
    getDetail: (row) => ({ ...detail(row), insight: recordInsightExamples.inquiry }),
  });
  await page.route("**/api/engine/home/inbox*", (route) =>
    route.fulfill({ json: { schema_version: "home-inbox.v5", truncated: false, items: [] } }),
  );
  await page.goto("http://localhost/leads?mode=live");
  await page.locator("#leadBoard .lead-open").first().click();
  const sheet = page.locator("#leadDetail[open]");
  const evidence = sheet.locator("summary").filter({ hasText: /^Evidence$/ });
  await expect(evidence).toHaveCSS("display", "list-item");
  await expect(evidence).toHaveCSS("list-style-type", "disclosure-closed");
  const box = await evidence.boundingBox();
  assert.ok(box && box.height >= 44);
  await evidence.press("Enter");
  await expect(evidence).toHaveCSS("list-style-type", "disclosure-open");

  const addStep = sheet.locator("summary").filter({ hasText: /^Add step$/ });
  await t.test("Add step is a centered button without a triangle", async () => {
    await expect(addStep).toHaveCSS("display", "inline-flex");
    await expect(addStep).toHaveCSS("list-style-type", "none");
  });
  await t.test("Repeat has an App field border and a full touch target", async () => {
    await addStep.click();
    const repeat = sheet.getByLabel("Repeat", { exact: true });
    const style = await repeat.evaluate((el) => {
      const field = getComputedStyle(el);
      return { radius: parseFloat(field.borderTopLeftRadius), height: el.getBoundingClientRect().height };
    });
    assert.ok(style.radius > 0 && style.height >= 44, JSON.stringify(style));
  });
});

for (const width of [320, 390])
  test(`Slice A market filters and lead rows have separate 44px phone targets at ${width}`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width, height: 844 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    const writes: unknown[] = [];
    await routeLeads(page, { onWrite: (value) => writes.push(value) });
    await page.goto("http://localhost/leads");
    await page.getByRole("button", { name: "Show territory", exact: true }).click();
    await page.locator(".market-marker").first().waitFor({ state: "attached" });
    await pausedClock(page, new Date("2026-10-03T18:00:00Z"));
    for (const selector of ["#marketCounts button", ".lead-row > .lead-open", ".lead-row [data-claim]"]) {
      const targets = page.locator(selector);
      for (const target of await targets.all()) {
        // A market folded behind +N is not on screen to touch.
        if (
          await target.evaluate((node) => {
            if (!node.closest("#marketCounts")) return false;
            const row = node.parentElement;
            if (!row) throw Error("Expected the market row");
            return node.getBoundingClientRect().top >= row.getBoundingClientRect().bottom;
          })
        )
          continue;
        await target.scrollIntoViewIfNeeded();
        const geometry = await target.evaluate((node) => {
          const r = node.getBoundingClientRect();
          const group = node.closest(".lead-row, #marketCounts");
          if (!group) throw Error("Expected a lead row or the market counts");
          const peers = [...group.querySelectorAll("button")].filter((peer) => peer !== node);
          return {
            width: r.width,
            height: r.height,
            overlap: peers.some((peer) => {
              const p = peer.getBoundingClientRect();
              return (
                Math.min(r.right, p.right) > Math.max(r.left, p.left) &&
                Math.min(r.bottom, p.bottom) > Math.max(r.top, p.top)
              );
            }),
            hit: node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
          };
        });
        assert.ok(geometry.width >= 44 && geometry.height >= 44, `${selector}: ${JSON.stringify(geometry)}`);
        assert.equal(geometry.overlap, false, selector);
        assert.equal(geometry.hit, true, selector);
      }
    }
    assert.equal(await page.locator("#leadFilter").isVisible(), true, "Filter remains available");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(writes, []);
  });

// Every control a finger reaches on Leads, the open lead and its stage review is a whole 44px target, links and
// disclosures included, at every phone and small touch screen size.
for (const [width, height] of [
  [320, 568],
  [390, 844],
  [700, 900],
  [740, 390],
  [844, 390],
] as const)
  test(`Leads, an open lead and its stage review keep 44px touch targets at ${width}x${height}`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width, height },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    await routeLeads(page, { engineSignIn: true });
    await page.goto("http://localhost/leads");
    await page.getByRole("button", { name: "Show territory", exact: true }).click();
    await page.locator(".market-marker").first().waitFor({ state: "attached" });
    const small = (scope: string) =>
      page.evaluate((selector) => {
        const root = document.querySelector(selector);
        if (!root) throw Error(`Expected ${selector}`);
        return [...root.querySelectorAll("button, a[href], input, select, textarea, summary, [data-drag-handle]")]
          .filter(
            (node) =>
              node.checkVisibility() &&
              !node.closest(".sr-only, .maplibregl-ctrl, details:not([open]) > :not(summary)"),
          )
          .map((node) => ({ node, box: node.getBoundingClientRect() }))
          .filter(({ box }) => box.width > 1 && (box.width < 44 || box.height < 44))
          .map(
            ({ node, box }) =>
              `${(node.textContent.trim() || node.getAttribute("aria-label") || node.id).slice(0, 30)} ${Math.round(box.width)}x${Math.round(box.height)}`,
          );
      }, scope);
    assert.deepEqual(await small(".leads-workspace"), [], "board");
    await page.locator("#leadFilter").click();
    assert.deepEqual(await small("#leadFilterPanel"), [], "expanded filters");
    await page.keyboard.press("Escape");
    await page.locator("#leadBoard .lead-open").first().click();
    await page.locator("#leadDetail[open] #detailStage").waitFor();
    assert.deepEqual(await small("#leadDetail"), [], "open lead");
    await page.locator("#detailStage").selectOption("qualified");
    await page.locator("#stageDialog[open] .stage-proposal").waitFor();
    assert.deepEqual(await small("#stageDialog"), [], "stage review");
  });

// A turned phone with both reachable and research leads shows the fifth filter, and still shows the first lead's
// name and owner line above the pinned bottom menu.
for (const width of [740, 844])
  test(`a turned ${width}x390 touch phone shows the first lead above the bottom menu with every filter`, async (t) => {
    const reachable = JSON.parse(
      await readFile(new URL("./fixtures/lead-reachability/producer.json", import.meta.url), "utf8"),
    ).cases.reachable.reachability;
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width, height: 390 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    await routeLeads(page, {
      getBoard: () => {
        const board = workspace();
        required(board.leads[0]).reachability = reachable;
        return board;
      },
    });
    await page.goto("http://localhost/leads");
    await page.locator("#leadBoard [data-lead-id]").first().waitFor();
    assert.equal(
      await page.locator(".reachability-view").getAttribute("hidden"),
      null,
      "both reachability classes offer the contact evidence filter",
    );
    const first = await page.evaluate(() => {
      const menu = Math.min(
        innerHeight,
        ...[...document.querySelectorAll("#appShell, .app-layout-bottom")]
          .filter((node) => getComputedStyle(node).position === "fixed")
          .map((node) => node.getBoundingClientRect().top)
          .filter((top) => top > innerHeight / 2),
      );
      const row = document.querySelector("#leadBoard [data-lead-id]");
      const nameNode = row?.querySelector("[data-lead-name]");
      const ownerNode = row?.querySelector(".v2-row-meta");
      if (!nameNode || !ownerNode) throw Error("Expected the first lead's name and owner line");
      const name = nameNode.getBoundingClientRect();
      const owner = ownerNode.getBoundingClientRect();
      return {
        coarse: matchMedia("(pointer: coarse)").matches,
        menu,
        name: name.top,
        nameBottom: name.bottom,
        owner: owner.bottom,
      };
    });
    assert.equal(first.coarse, true, "the touch phone reports a coarse pointer");
    assert.ok(first.name >= 0 && first.nameBottom <= first.menu && first.owner <= first.menu, JSON.stringify(first));
  });
