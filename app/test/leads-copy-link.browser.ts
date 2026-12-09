import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Route } from "@playwright/test";
import { chromium } from "./browser-harness.mjs";
import { routeLeads } from "./leads-browser-fixture.mjs";
import { detail, id } from "./leads-workspace-fixture.mjs";

const leadId = id(1);

/** Opens a made-up lead drawer on /leads, with clipboard access. */
async function openLeadDrawer(t: TestContext, email?: string) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: "http://localhost" });
  await routeLeads(page);
  const url = `http://localhost/leads?lead=${encodeURIComponent(leadId)}${email ? `&email=${email}` : ""}`;
  await page.goto(url);
  const dialog = page.locator("#leadDetail");
  await dialog.getByRole("heading", { name: "Dr. Example 1" }).waitFor();
  assert.equal(await dialog.evaluate((node: HTMLDialogElement) => node.open), true);
  return { page, dialog, url };
}

test("a lead link opens the exact captured email", async (t) => {
  const { dialog } = await openLeadDrawer(t, id(600));
  await dialog.getByText("Synthetic original email: please show available dental space.").waitFor({ timeout: 5000 });
  assert.equal(await dialog.getByText("Synthetic calendar entry: 2,000 square feet.").isVisible(), false);
});

for (const parameter of ["lead", "id"]) {
  test(`a lead link with ${parameter} opens and focuses older correspondence`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    const occurredAt = "2026-10-01T10:00:00Z";
    const recent = Array.from({ length: 100 }, (_, index) => ({
      id: id(1100 - index),
      kind: "email_out",
      occurred_at: occurredAt,
      summary: "Recent synthetic correspondence",
    }));
    const cursor = { id: id(1001), occurred_at: occurredAt };
    const older = {
      id: id(1000),
      kind: "email_out",
      occurred_at: "2026-09-29T10:00:00Z",
      summary: "Older filed email",
      detail: "Synthetic body of the older filed lead email.",
    };
    const continuations: unknown[] = [];
    await routeLeads(page, {
      getDetail: (row, { correspondence_cursor }) => {
        if (correspondence_cursor) continuations.push(correspondence_cursor);
        return {
          ...detail(row),
          correspondence: correspondence_cursor ? [older] : recent,
          correspondence_page: {
            total: 101,
            has_more: !correspondence_cursor,
            next_cursor: correspondence_cursor ? null : cursor,
          },
        };
      },
    });
    await page.goto(`http://localhost/leads?${parameter}=${leadId}&email=${older.id}`);
    const entry = page.locator("#leadDetail details").filter({ hasText: older.detail });
    await entry.getByText(older.detail, { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await entry.getAttribute("open"), "");
    assert.equal(await entry.locator("summary").evaluate((summary) => summary === document.activeElement), true);
    assert.deepEqual(continuations, [cursor]);
  });
}

for (const width of [390, 1440]) {
  test(`the lead pane band holds only its views, Open and Close at ${width}px, even for a long name`, async (t) => {
    const { page, dialog } = await openLeadDrawer(t);
    await page.setViewportSize({ width, height: 900 });
    await dialog.locator("#detailTitle").evaluate((node) => {
      node.textContent = "Dr. Alexandria Montgomery-Featherstonehaugh of the Very Long Named Dental Group";
    });
    const band = dialog.locator(".v2-pane-band");
    assert.deepEqual(
      await band
        .locator("button, a")
        .evaluateAll((nodes) =>
          nodes
            .filter((node) => node.checkVisibility())
            .map((node) => node.getAttribute("aria-label") ?? node.textContent),
        ),
      ["Details", "Doc", "Open", "Close lead details"],
    );
    const fits = await dialog.locator("#detailTitle").evaluate((node) => node.scrollWidth <= node.clientWidth);
    assert.equal(fits, true, "a long name wraps inside the pane");
    const close = await dialog.locator("#closeDetail").boundingBox();
    assert.ok(close && close.x + close.width <= width, "Close stays on screen");
  });
}

test("the Where picture marks the lead's market once it is on screen, and a phone reads its map data only then", async (t) => {
  const { page, dialog } = await openLeadDrawer(t);
  const picture = dialog.getByRole("img", { name: "Pensacola, FL on the territory map" });
  await dialog.locator("[data-lead-location] .lead-location-body").scrollIntoViewIfNeeded();
  await picture.waitFor();
  await dialog.getByText("Pensacola, FL · Market area only").waitFor();

  const reads: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/data/leads-")) reads.push(request.url());
  });
  await page.setViewportSize({ width: 390, height: 600 });
  await page.reload();
  await dialog.getByRole("heading", { name: "Dr. Example 1" }).waitFor();
  const where = dialog.locator("[data-lead-location] .lead-location-body");
  assert.equal(
    await where.evaluate((node) => node.getBoundingClientRect().top > innerHeight),
    true,
    "Where sits below the fold",
  );
  assert.deepEqual(reads, [], "no map data before the picture shows");
  await where.scrollIntoViewIfNeeded();
  await picture.waitFor();
  assert.equal(reads.length, 2);
});

for (const width of [320, 360, 390])
  test(`the Where picture fills its reserved space without moving what follows at ${width}px`, async (t) => {
    const { page, dialog } = await openLeadDrawer(t);
    const held: Route[] = [];
    let bothHeld = () => {};
    const holding = new Promise<void>((resolve) => {
      bothHeld = resolve;
    });
    await page.route("**/data/leads-*", (route) => {
      held.push(route);
      if (held.length === 2) bothHeld();
    });
    await page.setViewportSize({ width, height: 700 });
    await page.reload();
    await dialog.getByRole("heading", { name: "Dr. Example 1" }).waitFor();
    await dialog.locator("[data-lead-location] .lead-location-body").scrollIntoViewIfNeeded();
    await holding;
    const following = () =>
      dialog.locator(".detail-overview").evaluate((overview) => {
        const next = overview.nextElementSibling;
        return (next?.getBoundingClientRect().top ?? 0) - (overview.parentElement?.getBoundingClientRect().top ?? 0);
      });
    const before = await following();
    for (const route of held) await route.fallback();
    await dialog.getByText("Pensacola, FL · Market area only").waitFor();
    assert.equal(await following(), before, "the section after Where stays put");
  });
