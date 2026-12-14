import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { buildArtifact } from "../../scripts/artifact.mjs";
import { targetFloor } from "./target-floor.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
let output: string | undefined;
const archives = [
  ["Closed deals", "won"],
  ["Lost deals", "lost"],
] as const;

async function showArchive(page: Page, name: string) {
  await page.getByRole("button", { name: "Display options", exact: true }).click();
  await page.getByRole("button", { name, exact: true }).click();
}

async function undersizedTargets(page: Page, selectors: string[], floor: number) {
  const targets = await page.locator(selectors.join(", ")).evaluateAll((nodes) =>
    nodes
      .filter((node) => node.getClientRects().length)
      .map((node) => {
        const { width, height } = node.getBoundingClientRect();
        return { text: node.textContent.trim(), selector: node.id || node.className || node.tagName, width, height };
      }),
  );
  return targets.filter((target) => target.width < floor || target.height < floor);
}

test.beforeAll(async () => {
  output = await mkdtemp(join(tmpdir(), "doctorcre-card-floors-"));
  await buildArtifact({ root, outDir: output });
});
test.afterAll(async () => {
  if (output) await rm(output, { recursive: true, force: true });
});

for (const width of [390, 1280])
  for (const theme of ["light", "dark"] as const) {
    const floor = targetFloor(width);
    test.describe(`${width}px ${theme}`, () => {
      test.use({
        viewport: { width, height: 960 },
        hasTouch: width <= 760,
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      test.beforeEach(async ({ page }) => {
        await page.addInitScript(
          (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
          theme,
        );
        const artifact = output;
        assert.ok(artifact, "the built fixture directory is available");
        const seed: unknown = JSON.parse(await readFile(join(artifact, "site/data/board-seed.json"), "utf8"));
        assert.ok(typeof seed === "object" && seed !== null && "deals" in seed && Array.isArray(seed.deals));
        const deals: unknown[] = seed.deals;
        const deal = deals.find((row) => typeof row === "object" && row !== null && "id" in row && row.id === "d14");
        assert.ok(deal, "the fixture board includes d14");
        Object.assign(deal, {
          phase: "Negotiation",
          operating_state: "active",
          phase_started_on: { pending: "2026-08-10", research: "2026-08-31", negotiation: "2026-09-20" },
        });
        const vendors = ["lender", "lender", "landlord_rep"].map((role, index) => ({
          party_id: `demo-vendor-${index}`,
          role,
          company: { id: `demo-company-${index}`, name: `Demo company ${index}` },
          contact: { id: `demo-contact-${index}`, name: `Demo contact ${index}` },
        }));
        for (const outcome of ["won", "lost"])
          deals.push({
            ...deal,
            id: `demo-${outcome}`,
            phase: "Closed",
            outcome,
            closed_on: "2026-10-01",
            vendors,
          });
        await page.route("**/*", async (route) => {
          const url = new URL(route.request().url());
          if (url.origin !== "http://localhost") return route.abort();
          if (url.pathname === "/data/board-seed.json") return route.fulfill({ json: seed });
          if (url.pathname.startsWith("/api/") || url.pathname === "/app-release") return route.fulfill({ json: {} });
          const path = url.pathname === "/deals" ? "pipeline.html" : url.pathname.slice(1);
          try {
            return route.fulfill({
              body: await readFile(join(artifact, "site", path)),
              contentType: /\.m?js$/.test(path)
                ? "text/javascript"
                : path.endsWith(".css")
                  ? "text/css"
                  : path.endsWith(".json")
                    ? "application/json"
                    : "text/html",
            });
          } catch {
            return route.fulfill({ status: 404, body: "" });
          }
        });
        await page.goto("http://localhost/deals?deal=d14");
        await expect(page.locator(".deal-path")).toBeVisible();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await page.evaluate(() => document.fonts.ready);
      });

      test("built deal Park controls meet the control size floor", async ({ page }) => {
        const park = page.locator("button[data-open-park]");
        const collapsed = await park.boundingBox();
        assert.ok(collapsed, "the collapsed Park button has a bounding box");
        await park.click();
        const sizes = await page.locator("button[data-open-park], #detailParkForm input").evaluateAll((nodes) =>
          nodes.map((node) => {
            const { width, height } = node.getBoundingClientRect();
            return { control: node.tagName, width, height };
          }),
        );
        expect(sizes).toHaveLength(2);
        sizes.unshift({ control: "Collapsed Park", width: collapsed.width, height: collapsed.height });
        expect(
          sizes.filter((size) => size.width < floor || size.height < floor),
          JSON.stringify(sizes),
        ).toEqual([]);
      });

      test("built deal phase labels and dates meet the 12px text floor", async ({ page }) => {
        const labels = page.locator(".phase-rail li > span");
        const dates = page.locator(".phase-rail :is(time, small)");
        await expect(labels).toHaveCount(8);
        expect(await dates.count()).toBeGreaterThanOrEqual(3);
        const sizes = await labels.or(dates).evaluateAll((nodes) =>
          nodes.map((node) => ({
            text: node.textContent,
            size: parseFloat(getComputedStyle(node).fontSize),
          })),
        );
        expect(
          sizes.filter((item) => item.size < 12),
          JSON.stringify(sizes),
        ).toEqual([]);
      });

      test("built Closed and Lost vendor roles retain 16px separation", async ({ page }) => {
        await page.getByRole("button", { name: "Back to deals", exact: true }).click();
        for (const [view, outcome] of archives) {
          await showArchive(page, view);
          const card = page.locator(`#closedDealsList [data-id="demo-${outcome}"]`);
          await expect(card).toBeVisible();
          await expect(card.locator(".deal-vendor-group")).toHaveCount(2);
          const gaps = await card.locator(".deal-vendors").evaluate((node) => {
            const [firstRole, secondRole] = node.querySelectorAll(".deal-vendor-group");
            if (!firstRole || !secondRole) throw new Error("The deal must show two vendor roles");
            const [firstAssignment, secondAssignment] = firstRole.querySelectorAll("li");
            if (!firstAssignment || !secondAssignment) throw new Error("The first role must show two assignments");
            return {
              roles: secondRole.getBoundingClientRect().top - firstRole.getBoundingClientRect().bottom,
              assignments:
                secondAssignment.getBoundingClientRect().top - firstAssignment.getBoundingClientRect().bottom,
            };
          });
          expect(gaps.roles, `${view}: ${JSON.stringify(gaps)}`).toBeGreaterThanOrEqual(16);
          expect(gaps.roles).toBeGreaterThanOrEqual(2 * gaps.assignments);
        }
      });

      if (width === 1280) {
        test("built board controls meet the desktop control size", async ({ page }) => {
          const small = await undersizedTargets(
            page,
            ['#boardChips [data-filter="all"]', ".card-open", "#appSyncRefresh", "#retryRead"],
            floor,
          );
          expect(small, JSON.stringify(small)).toEqual([]);
        });

        for (const [view, outcome] of archives) {
          test(`built ${view.toLowerCase()} title controls meet the desktop control size`, async ({ page }) => {
            await page.getByRole("button", { name: "Back to deals", exact: true }).click();
            await showArchive(page, view);
            await expect(page.locator(`#closedDealsList [data-id="demo-${outcome}"] .card-open`)).toBeVisible();
            const small = await undersizedTargets(page, [".card-open", "#appSyncRefresh", "#retryRead"], floor);
            expect(small, JSON.stringify(small)).toEqual([]);
          });
        }
      }
    });
  }
