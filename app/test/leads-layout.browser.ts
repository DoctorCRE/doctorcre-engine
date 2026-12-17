import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import type { Page } from "playwright";
import { chromium } from "./browser-harness.ts";
import type * as LeadsFixture from "./leads-browser-fixture.ts";
import { chooseFilter } from "./leads-browser-fixture.ts";
import { lead, workspace } from "./leads-workspace-fixture.ts";

const renderedText = "innerText";

type LeadWrite = unknown;
type FixtureOptions = NonNullable<Parameters<typeof LeadsFixture.routeLeads>[1]>;
const {
  routeLeads,
}: {
  routeLeads(
    page: Page,
    options?: Omit<FixtureOptions, "onWrite"> & { onWrite?: (request: LeadWrite) => void },
  ): Promise<void>;
} = await import(new URL("./leads-browser-fixture.ts", import.meta.url).href);

const shownIds = (page: Page) =>
  page.locator("#leadBoard [data-lead-id]").evaluateAll((nodes) => nodes.map((node) => node.dataset.leadId));

for (const width of [390, 1440])
  test(`Specialty filters the board and territory together at ${width}px`, async (t) => {
    const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
    const board = workspace();
    board.leads = [
      lead(1),
      lead(2, { specialty: "Veterinary" }),
      lead(3, { specialty: "Dental", city: "Mobile", state: "AL" }),
    ];
    const writes: LeadWrite[] = [];
    await routeLeads(page, { getBoard: () => board, onWrite: (value) => writes.push(value) });
    await page.goto("http://localhost/leads");
    await page.locator("#leadBoard [data-lead-id]").first().waitFor();
    await page.getByRole("button", { name: "Show territory", exact: true }).click();
    await page.locator(".market-marker").first().waitFor();
    const canvas = await page.locator(".maplibregl-canvas").elementHandle();
    await chooseFilter(page, "specialty", "Dental");
    assert.deepEqual(await shownIds(page), [lead(1).id, lead(3).id]);
    assert.equal(await page.locator("#filterSummary").textContent(), "2 matching leads");
    assert.deepEqual(
      await page.locator("#leadChips [data-chip]").evaluateAll((nodes) => nodes.map((node) => node.dataset.chip)),
      ["specialty"],
    );
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll<HTMLElement>(".market-marker")].flatMap((node) => {
          const ids = node.dataset.leadIds;
          if (ids === undefined) throw Error("Market marker is missing lead IDs");
          const leadIds: string[] = JSON.parse(ids);
          return leadIds;
        }).length === 2,
    );
    assert.deepEqual(
      await page.locator(".market-marker").evaluateAll((nodes) =>
        nodes
          .flatMap((node) => {
            const ids = node.getAttribute("data-lead-ids");
            if (ids === null) throw Error("Market marker is missing lead IDs");
            const leadIds: string[] = JSON.parse(ids);
            return leadIds;
          })
          .sort(),
      ),
      [lead(1).id, lead(3).id],
    );
    assert.equal(await canvas.evaluate((node) => node === document.querySelector(".maplibregl-canvas")), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await mkdir("test-artifacts/wr221-specialty", { recursive: true });
    await page.screenshot({ path: `test-artifacts/wr221-specialty/leads-${width}.png`, fullPage: true });
    await chooseFilter(page, "market", "Mobile, AL");
    assert.deepEqual(await shownIds(page), [lead(3).id]);
    await chooseFilter(page, "specialty", "Veterinary");
    assert.equal(await page.getByText("No leads match these filters.", { exact: true }).isVisible(), true);
    await page.getByRole("button", { name: "Reset filters", exact: true }).click();
    assert.equal(await page.locator("#specialtyFilter").inputValue(), "");
    assert.equal(await page.locator("#leadChips [data-chip]").count(), 0);
    assert.equal(await page.locator("#leadBoard [data-lead-id]").count(), 3);
    assert.deepEqual(writes, []);
  });

test("A chip removes its filter and Board and List switch without a write", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const writes: LeadWrite[] = [];
  await routeLeads(page, { onWrite: (value) => writes.push(value) });
  await page.goto("http://localhost/leads");
  await page.locator("#leadBoard .lead-card").first().waitFor();
  await chooseFilter(page, "stage", "qualified");
  assert.equal(await page.locator("#leadBoard").getAttribute("data-view"), "list", "one stage reads as a list");
  await page.getByRole("button", { name: /^Remove filter: / }).click();
  assert.equal(await page.locator("#stageFilter").inputValue(), "");
  assert.equal(await page.locator("#leadBoard").getAttribute("data-view"), "board");
  assert.equal(
    await page.locator("#leadFilter").evaluate((node) => node === document.activeElement),
    true,
    "focus returns to Filter",
  );
  await page.locator('[data-lead-view="list"]').click();
  assert.equal((await page.locator("#leadBoard .lead-row").count()) > 0, true);
  assert.ok(
    await page.locator('#leadBoard .lead-group[data-stage="nurture_drip"]').count(),
    "the list carries Nurture",
  );
  await page.locator('[data-lead-view="board"]').click();
  assert.equal(await page.locator("#leadBoard .stage-column").count(), 5);
  assert.deepEqual(writes, []);
});

test("Lead lanes start with five cards and expand without losing their controls", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const board = workspace();
  board.leads = Array.from({ length: 200 }, (_, n) =>
    lead(n + 1, {
      doctor_name: `Synthetic practice ${n + 1}`,
      stage: n < 100 ? "new" : "qualified",
    }),
  );
  const writes: LeadWrite[] = [];
  await routeLeads(page, { getBoard: () => board, onWrite: (value) => writes.push(value) });
  await page.goto("http://localhost/leads");
  const lane = page.locator('.stage-column[data-stage="new"]');
  await lane.locator(".lead-card").first().waitFor();
  assert.equal(await lane.locator(".lead-card").count(), 5);
  assert.equal(await page.locator("#filterSummary")[renderedText](), "200 matching leads");
  const expand = lane.getByRole("button", { name: "Show all 100 New leads", exact: true });
  await expand.focus();
  await page.keyboard.press("Enter");
  const collapse = lane.getByRole("button", { name: "Show fewer New leads", exact: true });
  assert.equal(await lane.locator(".lead-card").count(), 100);
  assert.equal(await page.locator('.stage-column[data-stage="qualified"] .lead-card').count(), 5);
  assert.equal(await collapse.evaluate((node) => node === document.activeElement), true);
  const headTop = await lane.locator(".v2-lane-heading").evaluate((node) => node.getBoundingClientRect().top);
  await lane.evaluate((node) => {
    node.scrollTop = 900;
  });
  assert.equal(
    await lane.locator(".v2-lane-heading").evaluate((node) => node.getBoundingClientRect().top),
    headTop,
    "the heading stays while the lane scrolls",
  );
  await page.locator("#refreshBoard").click();
  await page.waitForFunction(() => document.querySelector("#leadBoard")?.getAttribute("aria-busy") === "false");
  assert.equal(await lane.locator(".lead-card").count(), 100);
  assert.equal(await lane.evaluate((node) => node.scrollTop), 900, "a refresh keeps the lane where it was");
  await lane.getByRole("button", { name: "Synthetic practice 100", exact: true }).click();
  await page.locator("#detailStage").waitFor();
  assert.equal(await page.locator("#detailTitle")[renderedText](), "Synthetic practice 100");
  await collapse.scrollIntoViewIfNeeded();
  await collapse.click();
  assert.equal(await lane.locator(".lead-card").count(), 5);
  await page.locator("#leadSearch").fill("Synthetic practice 100");
  assert.equal(await lane.locator(".lead-card").count(), 1, "search reaches leads outside the initial five");
  assert.equal(await lane.locator("[data-lead-name]")[renderedText](), "Synthetic practice 100");
  assert.deepEqual(writes, []);
});

for (const width of [390, 1440])
  for (const theme of ["light", "dark"] satisfies ("light" | "dark")[])
    test(`lead board targets and empty stages ${width} ${theme}`, async (t) => {
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      const board = workspace();
      board.leads = [lead(1, { stage: "new", doctor_name: "Demo practice" })];
      await routeLeads(page, { getBoard: () => board });
      await page.goto("http://localhost/leads");
      await page.locator("#leadBoard [data-lead-id]").first().waitFor();
      // v2 targets are 24px inside a card with a pointer, and 44px on a touch screen.
      const floor = width > 760 ? 24 : 44;
      // A card's name button stretches over the whole card, so the card is its target.
      const controls = page.locator("#leadBoard :is(.lead-card, .lead-row > .lead-open, [data-claim]):visible");
      assert.equal(await controls.count(), 2);
      for (const control of await controls.all()) {
        const box = await control.boundingBox();
        if (!box) throw Error("Missing lead control bounds");
        assert.ok(box.height >= floor, await control.evaluate((n) => n.className || n.outerHTML));
      }
      await mkdir("out/test-artifacts/WR572.S6.J1", { recursive: true });
      await page.screenshot({ path: `out/test-artifacts/WR572.S6.J1/leads-${width}-${theme}.png` });
      if (width === 390) {
        assert.equal(await page.locator(".lead-group").count(), 1, "a phone lists only stages that hold leads");
      } else {
        assert.equal(await page.locator(".stage-column").count(), 5, "every lane keeps its place");
        assert.equal(
          await page.locator('.stage-column[data-stage="engaged"] .stage-empty')[renderedText](),
          "No leads",
        );
      }
      await chooseFilter(page, "stage", "qualified");
      assert.equal(await page.locator(".filtered-empty").isVisible(), true);
    });
