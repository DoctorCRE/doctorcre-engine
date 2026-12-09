import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { type Browser, test } from "@e2e-dev/web";
import { expect } from "e2e";
import { workspace } from "../../test/leads-workspace-fixture.mjs";

const deals = JSON.parse(readFileSync(new URL("../../test/fixtures/charts-synthetic.json", import.meta.url), "utf8"));

async function serveFixtures(browser: Browser) {
  await browser.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "dell" }, csrf_token: "synthetic-e2e-token" } }),
  );
  await browser.route("**/mcp", (route) => {
    const { name } = JSON.parse(route.request.postData ?? "{}").params;
    const body = name === "deal-room-board" ? deals : name === "lead-board" ? workspace() : { ok: true };
    return route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(body) }] } } });
  });
  await browser.route("**/api/**", (route) =>
    route.fulfill({ json: { actor: { slug: "dell" }, csrf_token: "synthetic-e2e-token", items: [], counts: {} } }),
  );
}

test("W16 the By phase chart draws its bars in proportion to the board", async ({ app, browser }) => {
  await serveFixtures(browser);
  await app.open("/?view=charts&mode=live");
  await expect(browser.locator("#chartPhase tbody tr").first()).toBeVisible();
  const rows = await browser.evaluate(() =>
    Array.from(document.querySelectorAll("#chartPhase tbody tr"), (row) => {
      const count = Number(row.querySelector(".chart-count")?.textContent);
      const bar = row.querySelector(".chart-bar");
      const cell = row.querySelector(".chart-bar-cell");
      return {
        phase: row.querySelector("th")?.textContent?.trim() ?? "",
        count,
        width: bar?.getBoundingClientRect().width ?? 0,
        height: bar?.getBoundingClientRect().height ?? 0,
        cellWidth: cell
          ? cell.getBoundingClientRect().width -
            parseFloat(getComputedStyle(cell).paddingLeft) -
            parseFloat(getComputedStyle(cell).paddingRight)
          : 0,
      };
    }),
  );
  assert.deepEqual(
    rows.map(({ phase, count }) => [phase, count]),
    [
      ["Prospective Client", 31],
      ["Research", 17],
      ["Site Selection", 1],
      ["Negotiating", 9],
      ["Legal", 6],
      ["Due Diligence", 5],
      ["Closing", 1],
      ["Closed", 4],
    ],
  );
  if (await browser.evaluate(() => matchMedia("(max-width: 480px)").matches)) {
    for (const row of rows) {
      assert.equal(row.width, 0, `${row.phase}: phone bar width`);
      assert.equal(row.height, 0, `${row.phase}: phone bar height`);
    }
    return;
  }
  const largest = Math.max(...rows.map((row) => row.count));
  assert.ok(largest > 0);
  for (const row of rows) {
    assert.ok(row.width > 0 && row.height > 0, `${row.phase}: bar ${row.width} x ${row.height}`);
    const expected = Math.max(2, (row.cellWidth * Math.round((row.count / largest) * 100)) / 100);
    assert.ok(Math.abs(row.width - expected) < 1, `count ${row.count}: width ${row.width}, expected ${expected}`);
  }
});

// The pins are DOM markers projected over a canvas map.
test("W16 the territory map pins every lead market on the Gulf Coast", async ({ app, browser }) => {
  await serveFixtures(browser);
  await app.open("/leads?mode=live");
  await browser.locator("#showTerritory").tap();
  await expect(browser.locator(".market-marker")).toHaveCount(2);
  const mobileLabel = "Mobile, AL: 1 leads · 1 need action";
  const mobileMarker = `.market-marker[aria-label="${mobileLabel}"]`;
  await expect(browser.locator(`${mobileMarker} b`)).toHaveText("1");
  // A computer's board keeps the Pensacola Nurture lead out of its lanes, and the pins count the board.
  const pensacola = (await browser.evaluate(() => innerWidth <= 760)) ? 12 : 11;
  const coastalMarker = browser.locator(".market-marker").filter({ hasText: String(pensacola + 1) });
  await expect(coastalMarker).toHaveCount(1);
  await expect(coastalMarker).toHaveAttribute("aria-label", new RegExp(`Pensacola, FL: ${pensacola}`));
  await expect(coastalMarker).toHaveAttribute("aria-label", /Gulf Breeze, FL: 1/);
  const { map, markers } = await browser.evaluate(() => {
    const territoryMap = document.querySelector("#territoryMap");
    if (!territoryMap) throw new Error("Territory map is missing");
    territoryMap.scrollIntoView({ block: "center" });
    const bounds = (element: Element) => {
      const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
      return { left, top, right, bottom, width, height };
    };
    return {
      map: bounds(territoryMap),
      markers: Array.from(document.querySelectorAll(".market-marker"), (marker) => ({
        label: marker.getAttribute("aria-label"),
        ...bounds(marker),
      })),
    };
  });
  await expect(browser.locator(mobileMarker)).toBeVisible();
  await expect(coastalMarker).toBeVisible();
  assert.ok(map.width > 0 && map.height > 0, "the territory map has rendered bounds");
  for (const marker of markers) {
    assert.ok(
      marker.left > map.left && marker.right < map.right && marker.top > map.top && marker.bottom < map.bottom,
      `${marker.label} is strictly inside the territory map`,
    );
  }
  const mobile = markers.find(({ label }) => label === mobileLabel);
  const coast = markers.find(({ label }) => label?.includes(`Pensacola, FL: ${pensacola}`));
  assert.ok(mobile && coast, "both pins have rendered bounds");
  assert.ok(
    mobile.left + mobile.width / 2 < coast.left + coast.width / 2,
    "Mobile is west of the Pensacola and Gulf Breeze cluster",
  );
});
