import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { detail, tourId } from "../../test/fixtures/tour-day.synthetic.mjs";
import { routeLeads } from "../../test/leads-browser-fixture.mjs";
import { id, workspace } from "../../test/leads-workspace-fixture.mjs";

test.afterEach(async ({ page }, testInfo) => {
  await page.screenshot({ path: testInfo.outputPath("route.png"), fullPage: true });
});

async function tourPage(page: Page, { accepted = false, failedLibrary = false } = {}) {
  const tour = structuredClone(detail);
  const [route] = tour.routes;
  Object.assign(tour, {
    name: `Synthetic ${tourId} draft tour`,
    route_version_id: route.id,
    route_version_state: accepted ? "accepted" : "draft",
    accepted_route_version: accepted ? 1 : 0,
  });
  Object.assign(route, { accepted, acceptance_digest: `sha256:${"a".repeat(64)}` });
  // The synthetic tour's top-level stops share the route's stop objects.
  for (const stop of route.stops) {
    if (!accepted) Object.assign(stop, { stop_state: "excluded", route_sequence: null, route_label: null });
    stop.locked_appointment = false;
  }
  let fail = failedLibrary;
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://localhost") return route.abort();
    if (url.pathname === "/auth/session")
      return route.fulfill({
        headers: { "x-doctorcre-partner-sign-in": "engine" },
        json: { actor: { slug: "joe" }, csrf_token: "synthetic-fixture" },
      });
    if (url.pathname === "/api/tours/library" && fail)
      return route.fulfill({ status: 503, json: { error: "unavailable" } });
    if (url.pathname.startsWith("/api/")) {
      const data =
        url.pathname === "/api/tours/library"
          ? { tours: [{ id: tourId, name: tour.name, status: "draft" }] }
          : url.pathname === "/api/tours/detail"
            ? tour
            : url.pathname === "/api/tours/property-evidence"
              ? { schema: "tour-property-evidence.v1", facts: {} }
              : {};
      return route.fulfill({
        json: { data, csrf_token: "synthetic-fixture", actor: { slug: "joe" }, items: [], counts: {} },
      });
    }
    if (url.pathname === "/mcp")
      return route.fulfill({ json: { result: { content: [{ type: "text", text: '{"ok":true,"deals":[]}' }] } } });
    const file = url.pathname.slice(1);
    try {
      const body = await readFile(new URL(`../../${file}`, import.meta.url));
      return route.fulfill({
        body,
        contentType: /\.m?js$/.test(file)
          ? "text/javascript"
          : file.endsWith(".css")
            ? "text/css"
            : file.endsWith(".json")
              ? "application/json"
              : "text/html",
      });
    } catch {
      return route.fulfill({ status: 404, body: "" });
    }
  });
  return {
    recover() {
      fail = false;
    },
  };
}

for (const theme of ["light", "dark"])
  test(`Leads mobile keeps stage context and switches past 43 New leads in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(
      (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
      theme,
    );
    await routeLeads(page, {
      getBoard() {
        const board = workspace();
        const isNew = (lead: { id: string }) => "stage" in lead && lead.stage === "new";
        const source = board.leads.find(isNew);
        board.leads = [
          ...Array.from({ length: 43 }, (_, i) => ({
            ...source,
            id: id(1000 + i),
            company: `Synthetic New ${i}`,
            owner: "joe",
          })),
          ...board.leads.filter((lead) => !isNew(lead)),
        ];
        return board;
      },
    });
    await page.goto("http://localhost/leads?mode=live");
    // A phone lists the active board stages; Nurture stays under Show nurture and the stage choice lives in Filter.
    const rows = page.locator("#leadBoard [data-open]:visible");
    const filter = page.getByRole("button", { name: "Filter", exact: true });
    const stage = page.getByRole("combobox", { name: "Stage", exact: true });
    const chooseStage = async (value: string) => {
      await filter.click();
      await stage.selectOption(value);
      await page.keyboard.press("Escape");
      await expect(stage).toBeHidden();
    };
    await expect(rows).toHaveCount(9);
    await expect(page.getByRole("button", { name: "Show all 43 New leads", exact: true })).toBeVisible();
    await expect(page.locator("#filterSummary")).toHaveText("47 matching leads");
    await expect(page.locator("#leadCount")).toHaveText("47 leads");
    await chooseStage("new");
    await expect(rows).toHaveCount(43);
    await expect(page.locator("#leadCount")).toHaveText("43 leads");
    await expect(page.locator("#leadBoard").getByRole("heading", { level: 2 })).toHaveText([/^New\s*43$/]);
    await expect(page.locator("body")).toHaveClass(/has-app-layout/);
    const distantRow = rows.nth(30);
    await distantRow.evaluate((row) => row.scrollIntoView());
    await expect(distantRow).toBeInViewport();
    await expect(page.locator("#leadCount")).toHaveText("43 leads");
    await chooseStage("qualified");
    await expect(page.locator("#leadBoard").getByRole("heading", { level: 2 })).toHaveText([/^Qualified\s*1$/]);
    await expect(page.locator("#leadCount")).toHaveText("1 lead");
    await page.locator("#marketCounts button").filter({ hasText: "Gulf Breeze" }).click();
    await filter.click();
    await expect(stage).toHaveValue("qualified");
    await page.keyboard.press("Escape");
    await expect(rows).toHaveCount(1);
    await expect(rows).toHaveAttribute("data-open", id(8));
  });

for (const width of [390, 1440])
  for (const theme of ["light", "dark"])
    test(`Itinerary draft prioritizes editing and folds excluded stops at ${width} ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await tourPage(page);
      await page.goto(`http://localhost/tours/route-editor.html?tour=${tourId}`);
      await expect(page.locator("#tour-panel")).toBeVisible();
      await expect(page.locator("#save-composer")).toBeVisible();
      for (const name of ["reconcile", "retry", "reload"]) await expect(page.locator(`#${name}-composer`)).toBeHidden();
      const stop = page.locator(".composer-stop").first();
      await expect(stop.locator('[data-field="stop_state"]')).toBeVisible();
      await expect(stop.locator('[data-field="dwell_minutes"]')).toBeHidden();
      await page.screenshot({ path: test.info().outputPath("excluded-collapsed.png"), fullPage: true });
      await stop.locator(".stop-edit-details > summary").click();
      await expect(stop.locator('[data-field="dwell_minutes"]')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });

test("Itinerary failed library retries next to its message", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await tourPage(page, { failedLibrary: true });
  await page.goto("http://localhost/tours/route-editor.html");
  const retry = page.getByRole("button", { name: "Retry tour library", exact: true });
  await expect(retry).toBeVisible();
  fixture.recover();
  await retry.click();
  await expect(page.locator("#empty-tours button")).toHaveCount(1);
  await expect(retry).toBeHidden();
});

for (const accepted of [false, true])
  for (const width of [390, 1440])
    for (const theme of ["light", "dark"])
      test(`Tour day ${accepted ? "accepted route" : "draft recovery"} at ${width} ${theme}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 1000 });
        await page.addInitScript(
          (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
          theme,
        );
        await tourPage(page, { accepted });
        await page.goto(`http://localhost/tours/day.html?tour=${tourId}`);
        await expect(page.locator("#day-title")).toHaveText("Synthetic draft tour");
        if (accepted) {
          await expect(page.locator(".day-stop")).toHaveCount(2);
          await expect(page.locator("#day-current")).toContainText("Demo waterfront office");
          await page.locator(".day-stop").last().click();
          await expect(page.locator("#day-current")).toContainText("Demo garden suites");
          await expect(page.locator("#day-map a.day-empty-link")).toHaveCount(0);
        } else {
          const recovery = page.getByRole("link", { name: "Review route in Itinerary" });
          await expect(recovery).toHaveAttribute("href", `/tours/route-editor.html?tour=${tourId}`);
          await expect(recovery).toBeVisible();
          await expect(page.locator("#day-record")).toBeDisabled();
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      });
