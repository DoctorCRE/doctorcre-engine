import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { relationshipNetworkFixture } from "../../src/ui/js/relationship-network-fixture.ts";
import { targetFloor } from "./target-floor.ts";

const root = new URL("../../", import.meta.url);
const at = "2026-10-04T17:00:00Z";
const board = {
  snapshot: {
    board_id: "density-demo",
    version: 1,
    updated_at: at,
    snapshot_json: {
      kind: "project",
      title: "Synthetic delivery",
      tasks: {
        review: {
          title: "Resolve synthetic review feedback",
          status: "running",
          stage: "review",
          health: "blocked",
          blocked_reason: "Review feedback needs a repair",
          updated_at: at,
          stage_entered_at: at,
        },
      },
    },
  },
  questions: [],
};

for (const width of [1440, 390])
  for (const theme of ["dark", "light"] as const) {
    test.describe(`${width} ${theme}`, () => {
      test.use({
        viewport: { width, height: width === 390 ? 844 : 1000 },
        hasTouch: width <= 760,
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      test.beforeEach(async ({ page }) => {
        await page.clock.install({ time: new Date(at) });
        await page.addInitScript(
          (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
          theme,
        );
        await page.route("**/*", async (route) => {
          const url = new URL(route.request().url());
          if (url.origin !== "http://localhost") return route.abort();
          if (url.pathname === "/api/v1/business/relationships") {
            const network = relationshipNetworkFixture(at);
            const first = network.nodes[0];
            const fourth = network.nodes[3];
            assert.ok(first && fourth, "the network fixture has both example nodes");
            first.name = "Synthetic staging Healthcare Lending North Partners";
            fourth.name = "Synthetic staging Healthcare Lending South Partners";
            return route.fulfill({ json: network });
          }
          if (["/api/system-work/session", "/auth/session"].includes(url.pathname))
            return route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-session" } });
          if (url.pathname === "/mcp") {
            const body: unknown = route.request().postDataJSON();
            assert.ok(typeof body === "object" && body !== null && "params" in body);
            const { params } = body;
            assert.ok(
              typeof params === "object" && params !== null && "name" in params && typeof params.name === "string",
            );
            const { name } = params;
            const payload =
              name === "read-progress-board"
                ? { ok: true, ...board }
                : name === "list-progress-boards"
                  ? {
                      schema: "progress-board-directory.v1",
                      boards: [{ board_id: "density-demo", title: "Synthetic delivery" }],
                    }
                  : name === "deal-room-board"
                    ? { deals: [], actor: "joe" }
                    : { ok: true, items: [], events: [], cursor: null };
            return route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(payload) }] } } });
          }
          if (url.pathname.startsWith("/api/") || url.pathname === "/app-release") return route.fulfill({ json: {} });
          const file =
            { "/deals": "pipeline.html", "/relationships": "relationships.html" }[url.pathname] ||
            url.pathname.slice(1);
          try {
            const body = await readFile(new URL(file, root));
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
      });

      async function capture(page: Page, subject: string) {
        await page.evaluate((color) => {
          document.documentElement.dataset.theme = color;
        }, theme);
        await page.evaluate(() => document.fonts.ready);
        const dir = process.env.S8_SCREENSHOTS || new URL("out/test-artifacts/s8-final/", root).pathname;
        await mkdir(dir, { recursive: true });
        await page.screenshot({ path: `${dir}/${subject}-${width}-${theme}.png`, animations: "disabled" });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }

      test("Deals lists keep touch targets and metadata readable", async ({ page }) => {
        await page.goto("http://localhost/deals");
        await expect(page.locator(".kanban-card").first()).toBeVisible();
        // A phone shows only the grouped board; the List view is a computer's.
        const phone = width <= 760;
        if (!phone) await page.locator('#dealView [data-view="list"]').click();
        await capture(page, phone ? "deals-board" : "deals-list");
        const row = page
          .locator(phone ? ".kanban-column .kanban-card" : ".deal-row")
          .filter({ hasNot: page.locator(".auto-move") })
          .first();
        const target = row.getByRole("button").first();
        const targetBox = await target.boundingBox();
        assert.ok(targetBox, "the deal target has a bounding box");
        expect(targetBox.height).toBeGreaterThanOrEqual(targetFloor(width));
        if (!phone) await expect(row.locator(".next-line")).toBeVisible();
        const bounds = await row.boundingBox();
        assert.ok(bounds, "the deal row has a bounding box");
        for (const slot of await row.locator(".work-card-title, .work-card-meta, .deal-stage, .deal-row-next").all()) {
          const box = await slot.boundingBox();
          assert.ok(box, "the deal slot has a bounding box");
          expect(box.y).toBeGreaterThanOrEqual(bounds.y);
          expect(box.y + box.height).toBeLessThanOrEqual(bounds.y + bounds.height);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
        }
        await target.click();
        await expect(page.locator("#recordPanel")).toBeVisible();
      });

      test("Relationships phone opens with full distinguishable connection names", async ({ page }) => {
        await page.goto("http://localhost/relationships?mode=live&earlier=1&view=list");
        await expect(page.locator("#networkNodes button").first()).toBeVisible();
        await capture(page, "relationships");
        if (width === 390) {
          // A phone opens on the List; the map and referrals wait behind their tabs.
          await expect(page.locator("#mapView")).toBeHidden();
          await expect(page.locator("#referralsView")).toBeHidden();
          const names = await page.locator("#networkNodes .rel-row-name").evaluateAll((nodes) =>
            nodes.map((node) => ({
              text: node.textContent,
              fits: node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight,
            })),
          );
          expect(names.every((name) => name.fits)).toBe(true);
          expect(names.some((name) => name.text.endsWith("North Partners"))).toBe(true);
          expect(names.some((name) => name.text.endsWith("South Partners"))).toBe(true);
          await page.locator("#networkNodes button").first().click();
          await expect(page.locator("#networkDetail")).toBeVisible();
          await page.keyboard.press("Escape");
          await expect(page.locator("#networkNodes button").first()).toBeFocused();
        }
      });
    });
  }
