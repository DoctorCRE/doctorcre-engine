import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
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
const today = "2026-10-20";
const dealUrl = "/deals?deal=qa-deal-1";
const titles = ["Lease review", "2 stops", "Option notice", "Rent start"];
const calendar = {
  schema_version: "calendar-critical-dates.v1",
  critical_dates: ["Option notice", "Rent start", "Lease expiration", "Lease signed"].map((kind, index) => ({
    id: `d-${index}`,
    deal_id: "qa-deal-1",
    deal_name: "Synthetic lease",
    kind,
    owner: "joe",
    due_on: [today, today, "2026-10-27", "2026-11-05"][index],
    done: false,
  })),
  next_steps: [
    { id: "late", due_on: "2026-10-15", days_late: 5 },
    { id: "due", due_on: today, days_late: 0 },
    { id: "future", due_on: "2026-10-23", days_late: 0 },
  ].map((step) => ({
    ...step,
    what: "Synthetic reminder",
    owner: "dell",
    record_label: "Synthetic lease",
    open_url: dealUrl,
  })),
};
const schedule = {
  schema_version: "calendar-meetings.v1",
  meetings: [
    {
      partner: "joe",
      name: "Example partner",
      state: "ready",
      items: [
        {
          title: titles[0],
          start: `${today}T15:00:00Z`,
          possible_deals: [{ name: "Synthetic lease", open_url: dealUrl }],
        },
      ],
    },
  ],
  tours: {
    state: "ready",
    items: [
      { id: "t1", planned_on: today, deal_name: "Synthetic lease", owner: "dell", stop_count: 2, open_url: dealUrl },
    ],
  },
};

test("Calendar shows commitments and excludes reminders in every view and its day pane", async (t) => {
  const outDir = await temporaryDirectory("calendar-dated-days-");
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root, outDir, commit: "0".repeat(40) });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [1440, 390])
    await t.test(`${width}px`, async () => {
      const height = 900;
      const { page, close } = await browser.newRoutedPage({ viewport: { width, height }, reducedMotion: "reduce" });
      try {
        await page.clock.install({ time: new Date("2026-10-20T15:00:00Z") });
        await page.addInitScript(() => localStorage.setItem("doctorcre:today", "closed"));
        await quietLiveSocket(page);
        await page.route("**/*", async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (url.origin !== app) return route.abort();
          if (url.pathname === "/api/engine/calendar/critical-dates") return route.fulfill({ json: calendar });
          if (url.pathname === "/api/engine/calendar/meetings") return route.fulfill({ json: schedule });
          const response = await page.request.fetch(`${server.origin}${url.pathname}${url.search}`, {
            method: request.method(),
            data: request.postData() ?? undefined,
            headers: { "content-type": "application/json" },
          });
          return route.fulfill({ response });
        });
        await page.request.post(`${server.origin}/api/test/seed`, {
          data: { namespace: `calendar-dated-days-${width}`, reset: true },
        });
        for (const view of ["month", "week", "list"]) {
          await page.goto(`${app}/calendar?view=${view}&d=${today}`);
          await expect(page.locator("#calGrid")).toHaveAttribute("aria-busy", "false");
          await expect(page.locator("#calCount")).toHaveText(view === "month" ? "5 events" : "4 events");
          if (view === "list") {
            const agenda = page.locator(`#calAgenda .cal-agenda-group[data-day="${today}"]`);
            await expect(agenda.locator(".cal-agenda-row")).toHaveCount(titles.length);
            await expect(page.locator("#calAgenda")).not.toContainText("Synthetic reminder");
            continue;
          }
          const grid = page.locator("#calGrid");
          const cell = grid.locator(`.cal-day[data-day="${today}"]`);
          // A month day folds what does not fit into "N more"; every item is still counted.
          await expect
            .poll(async () => {
              const more = (await cell.locator(".cal-more").allTextContents()).join("");
              return (await cell.locator(".cal-chip").count()) + Number(more.match(/\d+/)?.[0] ?? 0);
            })
            .toBe(titles.length);
          await expect(grid).not.toContainText("Synthetic reminder");
          await expect(grid.locator('.cal-day[data-day="2026-10-15"] .cal-chip')).toHaveCount(0);

          await cell.locator(".cal-day-open").click();
          const panel = page.locator("#dayPanel");
          await expect(panel).toBeVisible();
          await expect(panel.locator(".cal-day-entry")).toHaveCount(titles.length);
          for (const title of titles) {
            const item = panel
              .locator(".cal-day-entry")
              .filter({ has: page.getByRole("heading", { name: title, exact: true }) });
            await expect(item.getByRole("link", { name: "Synthetic lease" })).toHaveAttribute("href", dealUrl);
          }
          await expect(panel).not.toContainText("Synthetic reminder");
          await expect(panel.getByRole("button", { name: /Add step|Move step/ })).toHaveCount(0);
          await page.getByRole("button", { name: "Close day" }).click();
          await expect(panel).toHaveCount(0);
        }

        if (width > 1024) {
          await page.goto(`${app}/calendar?view=month&d=2026-10-23&day=2026-10-23`);
          await expect(page.locator("#dayPanel .v2-pane-eyebrow")).toHaveText("Nothing scheduled");
          await expect(page.locator("#dayPanelBody .cal-day-entry")).toHaveCount(0);
        }
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      } finally {
        await close();
      }
    });
});
