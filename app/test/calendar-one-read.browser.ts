import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { expect as baseExpect } from "@playwright/test";
import { buildArtifact } from "../scripts/artifact.ts";
import { createQaServer } from "../scripts/qa-fixture-server.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { chromium, quietLiveSocket, WAIT_MS } from "./browser-harness.ts";

const expect = baseExpect.configure({ timeout: WAIT_MS });
const root = fileURLToPath(new URL("../", import.meta.url));
const app = "https://doctorcre-app-staging.joe-bookout-carr-us.workers.dev";
const calendarRead = "/api/engine/calendar/critical-dates";
const dateTitle = "LeaseOptionNoticeForExampleLeaseRenewalPackageRevision20261020";

test("Calendar reads once and shows critical dates in the visible period", async (t) => {
  const outDir = await temporaryDirectory("calendar-one-read-");
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root, outDir, commit: "0".repeat(40) });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const evidence = join(root, "test-artifacts/calendar-one-read");
  await mkdir(evidence, { recursive: true });

  for (const width of [390, 1440])
    for (const theme of ["light", "dark"]) {
      await t.test(`${width} ${theme}`, async (t) => {
        const { page, close } = await browser.newRoutedPage({
          viewport: { width, height: 900 },
          reducedMotion: "reduce",
        });
        const reads: string[] = [];
        await quietLiveSocket(page);
        await page.clock.install({ time: new Date("2026-10-20T15:00:00Z") });
        await page.addInitScript((theme) => {
          localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
          localStorage.setItem("doctorcre:today", "closed");
        }, theme);
        await page.route("**/*", async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (url.origin !== app) return route.abort();
          if (url.pathname === calendarRead) {
            reads.push(url.pathname);
            return route.fulfill({
              json: {
                schema_version: "calendar-critical-dates.v1",
                critical_dates: [
                  {
                    id: "a",
                    deal_id: "qa-deal-1",
                    deal_name: "Example lease",
                    kind: "LOI expiry",
                    owner: "joe",
                    due_on: "2026-10-20",
                    done: false,
                  },
                  {
                    id: "b",
                    deal_id: "qa-deal-1",
                    deal_name: "Example lease",
                    kind: "Option notice",
                    owner: "dell",
                    due_on: "2026-10-26",
                    done: false,
                  },
                  {
                    id: "long",
                    deal_id: "qa-deal-1",
                    deal_name: "Example lease",
                    kind: dateTitle,
                    owner: "joe",
                    due_on: "2026-10-20",
                    done: false,
                  },
                  {
                    id: "c",
                    deal_id: "qa-deal-2",
                    deal_name: "Example expansion",
                    kind: "Due diligence",
                    owner: "joe",
                    due_on: "2026-11-01",
                    done: false,
                  },
                ],
              },
            });
          }
          if (url.pathname === "/mcp") {
            const verb = request.postDataJSON()?.params?.name;
            if (verb === "get-deal-room") reads.push(verb);
          }
          const response = await page.request.fetch(`${server.origin}${url.pathname}${url.search}`, {
            method: request.method(),
            data: request.postData() ?? undefined,
            headers: { "content-type": "application/json" },
          });
          if (url.pathname === "/calendar") {
            return route.fulfill({
              response,
              body: (await response.text()).replace("<html ", "<html data-home-today-from-engine "),
            });
          }
          return route.fulfill({ response });
        });
        try {
          await page.request.post(`${server.origin}/api/test/seed`, {
            data: { namespace: `calendar-one-read-${width}-${theme}`, reset: true },
          });
          await page.goto(`${app}/calendar?view=month&d=2026-10-01&day=2026-10-20`);
          await expect(page.locator("#calAsOf")).toContainText("Updated");
          await expect(page.locator("#calStatus")).toHaveCount(0);
          await expect(page.getByText("Critical dates from open deals")).toHaveCount(0);
          await expect(page.getByRole("complementary", { name: "Today", exact: true })).toHaveCount(0);
          await expect(page.getByRole("button", { name: "Close Today" })).toHaveCount(0);
          await expect(page.getByRole("button", { name: "Today sidebar" })).toHaveCount(0);
          // A computer reads the address's day in the pane; a phone opens it as a sheet when the day is tapped.
          const phone = width < 1024;
          const todayCell = page.locator('.cal-day-open[data-select-day="2026-10-20"]');
          if (phone) await todayCell.click();
          const panel = page.locator("#dayPanelBody");
          const date = panel.locator(".cal-day-entry").filter({ hasText: dateTitle });
          const title = date.getByRole("heading", { name: dateTitle });
          await expect(title).toBeVisible();
          assert.equal(
            await title.evaluate((node) => {
              const panel = node.closest("#dayPanel");
              return (
                node.scrollWidth <= node.clientWidth &&
                node.getBoundingClientRect().right <= (panel?.getBoundingClientRect().right ?? 0)
              );
            }),
            true,
            "The full critical date title fits inside the chosen day's pane",
          );
          await expect(date.getByRole("link")).toHaveAttribute("href", "/deals?deal=qa-deal-1");
          const loi = panel.locator(".cal-day-entry").filter({ hasText: "LOI expiry" });
          await expect(loi.locator(".v2-tag")).toHaveText(["Critical date", "Confirmed"]);
          await expect(loi.locator(".v2-row-meta")).toContainText("Joe");
          assert.deepEqual(reads, [calendarRead]);
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
          if (!phone)
            await t.test("the period total appears once", async () => {
              const total = page.getByText("3 events", { exact: true });
              await expect(total).toHaveCount(1);
              await expect(total).toBeVisible();
              await expect(total).toHaveAttribute("aria-live", "polite");
            });
          await expect(page.locator("#calGrid .cal-chip")).toHaveCount(3);
          await expect(panel.locator(".cal-day-entry")).toHaveCount(2);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          await page.screenshot({ path: join(evidence, `month-${width}-${theme}.png`), fullPage: true });
          await page.locator("#dayPanel").screenshot({ path: join(evidence, `day-${width}-${theme}.png`) });
          if (phone) await page.getByRole("button", { name: "Close day" }).click();

          const todayButton = page.getByRole("button", { name: "Today", exact: true });
          await t.test("Today brings the period back to today and focuses it", async () => {
            await page.getByRole("button", { name: "Next month" }).click();
            await expect(page.locator("#calPeriod")).toHaveText("November 2026");
            await todayButton.click();
            await expect(page.locator("#calPeriod")).toHaveText("October 2026");
            await expect(todayCell).toBeFocused();
          });
          const week = page.getByRole("button", { name: "Week", exact: true });
          await week.click();
          await expect(week).toHaveAttribute("aria-pressed", "true");
          await expect(page.locator("#calGrid .cal-chip")).toHaveCount(2);
          if (!phone) await expect(page.locator("#calCount")).toHaveText("2 events");
          await page.getByRole("button", { name: "Month", exact: true }).click();
          await page.getByRole("button", { name: "Next month" }).click();
          await expect(page.locator("#calGrid .cal-chip")).toHaveCount(1);
          await page.getByRole("button", { name: "Next month" }).click();
          await expect(page.locator("#calGrid .cal-chip")).toHaveCount(0);
          if (!phone) await expect(page.locator("#calCount")).toHaveText("0 events");
          assert.deepEqual(reads, [calendarRead]);

          await page.getByRole("button", { name: "Previous month" }).click();
          await page.getByRole("button", { name: "Previous month" }).click();
          const updated = page.locator("#calAsOf");
          const record = date.getByRole("link");
          const focusRetained: boolean[] = [];
          await todayCell.click();
          for (const minute of [1, 2, 3, 4, 5]) {
            const focused = phone || minute % 2 ? record : todayCell;
            await focused.focus();
            const previous = await updated.textContent();
            await page.clock.setSystemTime(new Date(Date.UTC(2026, 9, 20, 15, minute)));
            await page.evaluate(() => window.dispatchEvent(new Event("focus")));
            await expect(updated).toContainText("Updated");
            await expect(updated).not.toHaveText(previous ?? "");
            assert.equal(reads.length, minute + 1);
            focusRetained.push(await focused.evaluate((node) => node === document.activeElement));
          }
          await t.test("quiet refresh preserves focus on record links and days", () => {
            assert.deepEqual(focusRetained, [true, true, true, true, true]);
          });
          await t.test("a sixth focus keeps the last data until the deferred read", async () => {
            const previous = await updated.textContent();
            await page.evaluate(() => window.dispatchEvent(new Event("focus")));
            await expect(record).toBeVisible({ timeout: 500 });
            await expect(updated).toHaveText(previous ?? "");
            assert.equal(reads.length, 6);
            await page.clock.fastForward(120_000);
            await expect(updated).not.toHaveText(previous ?? "");
            assert.equal(reads.length, 7);
          });
          await loi.getByRole("link").click();
          await page.waitForURL((url) => url.pathname === "/deals" && url.searchParams.get("deal") === "qa-deal-1");
          await expect(page.locator("#recordPanel .deal-opening-snapshot")).toBeVisible();
          await page.goBack();
          await expect(updated).toContainText("Updated");
          await t.test("failed refresh keeps dates until retry and session expiry clears them", async () => {
            const previous = await updated.textContent();
            const todayChips = page.locator('#calGrid .cal-day[data-day="2026-10-20"] .cal-chip');
            await page.route(`**${calendarRead}`, async () => {});
            await page.locator("#calRefresh").click();
            await page.clock.fastForward(10_001);
            await expect(page.locator("#calNotices").getByText("Calendar could not refresh. Try again.")).toBeVisible();
            await expect(todayChips.filter({ hasText: "LOI expiry" })).toHaveCount(1);
            await expect(page.locator('#calGrid [data-day="2026-10-20"][aria-selected="true"]')).toHaveCount(1);
            await expect(updated).toHaveText(previous ?? "");
            await page.unroute(`**${calendarRead}`);
            await page.route(`**${calendarRead}`, (route) =>
              route.fulfill({
                json: {
                  schema_version: "calendar-critical-dates.v1",
                  critical_dates: [
                    {
                      id: "new",
                      deal_id: "qa-deal-1",
                      deal_name: "Example lease",
                      kind: "New date",
                      due_on: "2026-10-20",
                      done: false,
                    },
                  ],
                },
              }),
            );
            await page.clock.setSystemTime(new Date("2026-10-20T15:10:00Z"));
            await page.getByRole("button", { name: "Retry" }).click();
            await expect(updated).not.toHaveText(previous ?? "");
            await expect(todayChips.filter({ hasText: "New date" })).toHaveCount(1);
            await page.unroute(`**${calendarRead}`);
            await expect(page.locator("#calNotices").getByText("Calendar could not refresh. Try again.")).toHaveCount(
              0,
            );
            await page.route(`**${calendarRead}`, (route) => route.fulfill({ status: 401 }));
            await page.locator("#calRefresh").click();
            await expect(page.getByRole("heading", { name: "Session ended" })).toBeVisible();
            await expect(page.locator("#calGrid .cal-chip")).toHaveCount(0);
            await expect(updated).toBeHidden();
          });
        } finally {
          await close();
        }
      });
    }
});
