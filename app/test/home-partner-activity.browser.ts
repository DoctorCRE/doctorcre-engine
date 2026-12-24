import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { expect } from "@playwright/test";
import type { PartnerActivityFeed, PartnerActivityItem } from "../../shared/partner-activity.ts";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer } from "./fixture-probe.ts";
import { homeReminderDashboard } from "./fixtures/home-reminder.ts";
import { dashboard, id, useHomeSectionsArtifact } from "./home-sections-fixture.ts";

const partnerActivityPath = "/api/engine/home/partner-activity";

function sampleItem(n: number, patch: Partial<PartnerActivityItem> = {}): PartnerActivityItem {
  return {
    id: `pa-${n}`,
    kind: "phase_move",
    partner_name: "Dell",
    deal_id: id(200 + n),
    deal_name: `Northstar Clinic ${n}`,
    summary: `Moved to Negotiation ${n}`,
    occurred_at: `2026-11-03T1${5 - Math.min(n, 5)}:30:00.000Z`,
    ...patch,
  };
}

describe("test/home-partner-activity.browser.ts", () => {
  useHomeSectionsArtifact();

  test("stays completely absent from the DOM when the other partner has no recent activity", async (t) => {
    const { page, open } = await dashboard(t, 1440, "light");
    await page.route(`**${partnerActivityPath}`, (route) =>
      route.fulfill({ json: { total: 0, items: [] } satisfies PartnerActivityFeed }),
    );
    const partnerActivityLoaded = page.waitForResponse(
      (response) => new URL(response.url()).pathname === partnerActivityPath && response.ok(),
    );
    await open("/?mode=live");
    await expect(page.locator("#homeRoot[data-home-ready]")).toBeVisible();
    await partnerActivityLoaded;
    await expect(page.locator(".home-partner-activity")).toHaveCount(0);
    await expect(page.getByText("Since you were last here")).toHaveCount(0);
    if (!page.isClosed()) await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("keeps the Home activity clock on one line at 390px", async (t) => {
    const { page, open } = await dashboard(t, 390, "light");
    const items = ["Clinic", "Medical Clinic", "Family Medical Clinic"].map((name, index) =>
      sampleItem(index + 1, {
        deal_name: `Example Northstar Regional ${name}`,
        occurred_at: "2026-11-01T21:15:00.000Z",
      }),
    );
    await page.route(`**${partnerActivityPath}`, (route) => route.fulfill({ json: { total: items.length, items } }));
    await open("/?mode=live");
    const clocks = page.getByRole("region", { name: "Since you were last here" }).locator("time");
    await expect(clocks).toHaveCount(items.length);
    await expect(clocks.first()).toContainText(/3:15\sPM/);
    const separator = await clocks.first().evaluate((clock) => clock.previousSibling?.textContent?.trim() ?? "");
    assert.equal(separator, "");
    const lines = await clocks.evaluateAll((nodes) =>
      nodes.map((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return new Set([...range.getClientRects()].map((rect) => rect.top)).size;
      }),
    );
    assert.deepEqual(lines, [1, 1, 1]);
  });

  test("renders 3 items by default with deal links, expands/collapses >3 items, and fits desktop & phone in light/dark", async (t) => {
    const items = [
      sampleItem(1, { kind: "phase_move", summary: "Moved to Negotiation" }),
      sampleItem(2, { kind: "step_done", summary: "Completed: Send counter LOI" }),
      sampleItem(3, { kind: "deal_note", summary: "Added note: Landlord approved TI budget." }),
      sampleItem(4, { kind: "document_filed", summary: "Filed LOI: Northstar-LOI-v2.pdf" }),
      sampleItem(5, { kind: "deal_note", summary: "Logged call: Confirmed tour time." }),
    ];

    for (const [width, theme] of [
      [1440, "light"],
      [1440, "dark"],
      [390, "light"],
      [390, "dark"],
    ] as const) {
      const { page, open } = await dashboard(t, width, theme);
      await page.route(`**${partnerActivityPath}`, (route) =>
        route.fulfill({ json: { total: items.length, items } satisfies PartnerActivityFeed }),
      );
      await open("/?mode=live");

      const strip = page.locator(".home-partner-activity");
      await expect(strip).toBeVisible();
      await expect(strip.getByText("Since you were last here")).toBeVisible();
      await expect(strip.getByRole("listitem")).toHaveCount(3);
      await expect(strip.getByRole("link", { name: "Northstar Clinic 1" })).toHaveAttribute(
        "href",
        `/deals?deal=${id(201)}`,
      );

      await strip.getByRole("button", { name: "Show 2 more" }).click();
      await expect(strip.getByRole("listitem")).toHaveCount(5);
      await expect(strip.getByRole("link", { name: "Northstar Clinic 4" })).toHaveAttribute(
        "href",
        `/deals?deal=${id(204)}`,
      );

      await strip.getByRole("button", { name: "Show fewer" }).click();
      await expect(strip.getByRole("listitem")).toHaveCount(3);

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      assert.equal(overflow, false, `no horizontal overflow at ${width}px ${theme}`);
      if (!page.isClosed()) await page.unrouteAll({ behavior: "ignoreErrors" });
    }
  });

  test("makes zero extra network fetch to partner-activity when Home boot preloads it", async (t) => {
    const browser = await chromium.launch();
    let server: Awaited<ReturnType<typeof ownedFixtureServer>> | undefined;
    let routed: Awaited<ReturnType<typeof browser.newRoutedPage>> | undefined;
    let closing = false;
    let cleanup: Promise<void> | undefined;
    const teardown = () => {
      cleanup ??= (async () => {
        closing = true;
        try {
          if (routed && !routed.page.isClosed()) await routed.page.unrouteAll({ behavior: "ignoreErrors" });
        } finally {
          try {
            await routed?.close();
          } finally {
            await Promise.allSettled([browser.close(), server?.close()]);
          }
        }
      })();
      return cleanup;
    };
    t.after(teardown);

    server = await ownedFixtureServer();
    const { origin } = server;
    routed = await browser.newRoutedPage({ viewport: { width: 1440, height: 800 } });
    const { page } = routed;
    const preloaded: PartnerActivityFeed = {
      total: 1,
      items: [sampleItem(1, { summary: "Moved to Closing" })],
    };
    let directHits = 0;
    let bootHits = 0;

    await page.route("https://app.doctorcre.com/**", async (route) => {
      if (closing || page.isClosed()) return route.abort().catch(() => {});
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname === "/auth/session") {
        return route.fulfill({
          headers: { "x-doctorcre-partner-sign-in": "engine" },
          json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
        });
      }
      if (url.pathname === partnerActivityPath) {
        directHits++;
        return route.fulfill({ json: preloaded });
      }
      if (url.pathname === "/api/engine/home/boot") {
        bootHits++;
        return route.fulfill({
          json: {
            [partnerActivityPath]: preloaded,
          },
        });
      }
      if (url.pathname === "/api/engine/home/inbox") {
        return route.fulfill({ json: homeReminderDashboard });
      }
      const response = await page.request.fetch(`${origin}${url.pathname}${url.search}`, {
        method: request.method(),
        data: request.postDataBuffer() ?? undefined,
        headers: { "content-type": request.headers()["content-type"] ?? "application/json" },
      });
      if (closing || page.isClosed()) return route.abort().catch(() => {});
      if (url.pathname === "/") {
        const body = (await response.text()).replace(
          "<html ",
          '<html data-home-boot data-home-today-from-engine data-partner-sign-in="engine" ',
        );
        if (closing || page.isClosed()) return route.abort().catch(() => {});
        return route.fulfill({ response, body });
      }
      const body = await response.body();
      if (closing || page.isClosed()) return route.abort().catch(() => {});
      return route.fulfill({ response, body });
    });

    await page.goto("https://app.doctorcre.com/");
    const strip = page.locator(".home-partner-activity");
    await expect(strip).toBeVisible();
    await expect(strip.getByText("Moved to Closing")).toBeVisible();
    assert.equal(bootHits, 1, "Home boot runs once on initial live load");
    assert.equal(directHits, 0, "boot preload avoids a separate /api/engine/home/partner-activity request");
    await teardown();
  });
});
