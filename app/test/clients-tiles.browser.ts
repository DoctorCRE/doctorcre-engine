import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import type { Page } from "playwright";
import { chromium } from "./browser-harness.ts";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.ts";

const shots = "out/test-artifacts/clients-tiles";
await mkdir(shots, { recursive: true });

const TILES = [
  "All clients",
  "Dental",
  "Medical",
  "National accounts",
  "Chiropractic",
  "Wellness",
  "Veterinary",
  "Optometry",
];

async function openClients(
  t: TestContext,
  { path = "/clients", width = 1440, height = 900, theme = "dark", failTiles = false } = {},
) {
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: phone, isMobile: phone });
  await page.addInitScript((saved) => localStorage.setItem("dealroom-theme", saved), theme);
  await page.clock.install({ time: new Date("2026-10-01T18:00:00Z") });
  const reads: URL[] = [];
  const served = { failTiles };
  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/v1/business/**", (r) => {
    const url = new URL(r.request().url());
    reads.push(url);
    if (served.failTiles && url.searchParams.get("tiles") === "true")
      return r.fulfill({ status: 503, json: { error: "DEPENDENCY_UNAVAILABLE" } });
    const answer = directoryFixture(url.href);
    if (url.searchParams.get("sort") === "recent" && Array.isArray(answer.rows)) {
      answer.rows.reverse();
    }
    return r.fulfill({ json: answer });
  });
  await page.route("**/mcp", (r) => r.fulfill({ json: { jsonrpc: "2.0", id: 1, result: { content: [] } } }));
  await page.goto(`${server.url}${path}`);
  return { page, reads, served };
}

const tiles = (page: Page) => page.locator("#vendorTiles a[data-tile]");
const tileTexts = (page: Page) =>
  tiles(page).evaluateAll((links) =>
    links.map((link) => [
      link.querySelector(".vendor-tile-name")?.textContent,
      link.querySelector(".vendor-tile-count")?.textContent,
    ]),
  );
const rowNames = (page: Page) => page.locator(".record-row .row-name").allTextContents();

test("Clients opens on its category tiles, each counted, with the list controls set aside", async (t) => {
  const { page, reads } = await openClients(t);
  await tiles(page).first().waitFor();
  assert.equal(await page.locator("#vendorTiles").getAttribute("aria-label"), "Client categories");
  // The made-up roster: 62 clients, half Dental and half Primary care, every tenth a national account location.
  assert.deepEqual(await tileTexts(page), [
    ["All clients", "62"],
    ["Dental", "25"],
    ["Medical", "31"],
    ["National accounts", "6"],
    ["Chiropractic", "0"],
    ["Wellness", "0"],
    ["Veterinary", "0"],
    ["Optometry", "0"],
  ]);
  assert.match(
    (await page.locator('[data-tile="dental"] .vendor-tile-mix').textContent()) ?? "",
    /Open deal.*Past client.*No deal yet/,
  );
  assert.equal(await page.locator("#resultSummary").textContent(), "62 clients");
  assert.equal(await page.locator("#listRegion").isHidden(), true);
  assert.equal(await page.locator("#filterButton").isVisible(), false, "Filter waits for a list");
  assert.equal(await page.locator("#directoryTabs [data-tab-categories]").getAttribute("aria-pressed"), "true");
  assert.equal(
    reads.filter((url) => url.searchParams.get("tiles") !== "true").length,
    0,
    "recent clients reuse the tile requests",
  );
});

for (const width of [390, 1280]) {
  test(`Client drawer keeps Ask Doc clear of its footer at ${width}px`, async (t) => {
    const { page } = await openClients(t, { width, height: width === 390 ? 844 : 640 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.getByRole("region", { name: "Recently updated clients" }).getByRole("link").first().click();
    const scroll = page.locator("#recordScroll");
    const doc = page.locator("#recordDoc");
    await doc.locator("textarea").waitFor();
    await scroll.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    const docBox = await doc.boundingBox();
    const footer = await page.locator("#recordFooter").boundingBox();
    assert.ok(docBox && footer && footer.y - (docBox.y + docBox.height) >= 30, "Ask Doc has space above the footer");
  });
  test(`Categories opens any of the eight most recently updated clients at ${width}px`, async (t) => {
    const { page } = await openClients(t, { width, height: width === 390 ? 844 : 640 });
    await tiles(page).first().waitFor();
    const recent = page.getByRole("region", { name: "Recently updated clients" });
    const links = recent.getByRole("link");
    assert.equal(await links.count(), 8);
    assert.deepEqual(
      await links.locator(".row-name").allTextContents(),
      [25, 24, 23, 22, 21, 20, 19, 18].map((n) => `Demo Practice ${n}`),
    );
    assert.match((await links.first().textContent()) ?? "", /Medical.*Demo City, FL.*Active deal/s);
    assert.doesNotMatch((await recent.textContent()) ?? "", /Discussed|New office/);
    if (width === 390) assert.ok(((await links.last().boundingBox())?.height ?? 0) >= 44);
    else assert.equal(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight), 0);
    await links.last().click();
    await page.getByRole("heading", { name: "Demo Practice 18", exact: true }).first().waitFor();
  });
}

test("Changing the owner refreshes recent clients with the category counts", async (t) => {
  const { page } = await openClients(t);
  const recent = page.getByRole("region", { name: "Recently updated clients" });
  await recent.getByText("Demo Practice 25").waitFor();
  await page.locator('[data-owner="dell"]').click();
  await recent.getByText("Demo Practice 50").waitFor();
  assert.deepEqual(
    await recent.locator(".row-name").allTextContents(),
    [50, 48, 46, 44, 42, 40, 38, 36].map((n) => `Demo Practice ${n}`),
  );
  assert.equal(await page.locator("#resultSummary").textContent(), "31 clients");
});

test("A practice tile lists its clients by name under a scope bar back to the tiles", async (t) => {
  const { page, reads } = await openClients(t);
  await page.locator('#vendorTiles [data-tile="dental"]').click();
  await page.waitForURL(/\/clients\?tile=dental$/);
  await page.locator(".record-row").first().waitFor();
  const names = await rowNames(page);
  assert.equal(names.length, 25, "the tile lists what it counts");
  assert.deepEqual(
    names,
    names.toSorted((a, b) => a.localeCompare(b)),
    "by name",
  );
  assert.equal(names.includes("Demo Practice 10"), false, "a national account location is in its own tile");
  assert.equal(await page.locator("#vendorScopeTitle").textContent(), "Dental25");
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    "vendorScopeTitle",
    "focus lands on the list's name",
  );
  const asked = reads.filter((url) => url.searchParams.has("practice_type"));
  assert.deepEqual([...new Set(asked.map((url) => url.searchParams.get("practice_type")))], ["Dental"]);
  assert.equal(
    asked.every((url) => !url.searchParams.has("tile")),
    true,
    "the engine never hears the tile",
  );

  await page.locator("#vendorScope [data-tiles-back]").click();
  await page.waitForURL(/\/clients$/);
  await tiles(page).first().waitFor();
  assert.equal(
    await page.evaluate(() =>
      document.activeElement instanceof HTMLElement ? document.activeElement.dataset.tile : null,
    ),
    "dental",
    "back lands on the tile it left",
  );
});

test("National accounts lists every account location, and All lists every client", async (t) => {
  const { page } = await openClients(t, { path: "/clients?tile=national" });
  await page.locator(".record-row").first().waitFor();
  assert.deepEqual(
    await rowNames(page),
    [10, 20, 30, 40, 50, 60].map((n) => `Demo Practice ${n}`),
  );
  assert.equal(await page.locator("#vendorScopeTitle").textContent(), "National accounts6");
  assert.equal(await page.locator("#chipBar .v2-chip").count(), 0, "the scope bar names it, so no chip repeats it");

  await page.goto(page.url().replace(/\?.*$/, "?all=true"));
  await page.locator(".record-row").first().waitFor();
  assert.equal(await page.locator("#vendorScopeTitle").textContent(), "All clients62");
  assert.equal(await page.locator("#resultSummary").textContent(), "62 clients");
  await page.getByRole("heading", { name: "Dental 12 of 31" }).waitFor();
  assert.deepEqual(
    await page.locator("#recordList .group-heading h2").allTextContents(),
    ["Dental 12 of 31", "Primary care 13 of 31"],
    "each Type heading counts the whole directory while its first page is listed",
  );
});

test("Filtered, searched, and scoped Type-grouped client lists show full matching counts from tiles=true across pages", async (t) => {
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const listReads: URL[] = [];
  const base = directoryFixture("https://example.test/api/v1/business/clients?page=1&owner=all&sort=name");
  const baseRows = Array.isArray(base.rows) ? base.rows : [];
  const mix = (total: number) => ({ total, open_deal: 0, past_client: 0, no_deal_yet: total });

  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/v1/business/**", (r) => {
    const url = new URL(r.request().url());
    if (url.pathname === "/api/v1/business/clients" && url.searchParams.has("check_in")) listReads.push(url);
    const answer = directoryFixture(url.href);
    if (
      url.pathname === "/api/v1/business/clients" &&
      url.searchParams.get("tiles") === "true" &&
      url.searchParams.has("check_in") &&
      (url.searchParams.get("status") === "no_deal_yet" ||
        url.searchParams.get("q") === "Demo" ||
        url.searchParams.get("scope") === "mine")
    ) {
      const pageNum = Number(url.searchParams.get("page") || "1");
      const page2 = directoryFixture("https://example.test/api/v1/business/clients?page=2&owner=all&sort=name");
      const page2Rows = Array.isArray(page2.rows) ? page2.rows : [];
      const rows = pageNum === 1 ? baseRows : page2Rows.slice(0, 12);
      return r.fulfill({
        json: {
          ...answer,
          total: 37,
          page: pageNum,
          page_size: 25,
          page_count: 2,
          out_of_range: false,
          rows,
          tiles: {
            all: mix(37),
            national_accounts: { accounts: 0, ...mix(0) },
            practice_types: [
              { practice_type: "Dental", ...mix(18) },
              { practice_type: "Primary care", ...mix(19) },
            ],
            not_set: mix(0),
          },
        },
      });
    }
    if (
      url.pathname === "/api/v1/business/clients" &&
      url.searchParams.get("page") === "2" &&
      url.searchParams.has("check_in")
    ) {
      const page2 = directoryFixture("https://example.test/api/v1/business/clients?page=2&owner=all&sort=name");
      const page2Rows = Array.isArray(page2.rows) ? page2.rows : [];
      return r.fulfill({
        json: {
          ...answer,
          total: 37,
          page: 2,
          page_size: 25,
          page_count: 2,
          out_of_range: false,
          rows: page2Rows.slice(0, 12),
        },
      });
    }
    return r.fulfill({ json: answer });
  });
  await page.route("**/mcp", (r) => r.fulfill({ json: { jsonrpc: "2.0", id: 1, result: { content: [] } } }));

  for (const path of ["/clients?status=no_deal_yet", "/clients?q=Demo", "/clients?all=true&scope=mine"]) {
    listReads.length = 0;
    await page.goto(`${server.url}${path}`);
    await page.getByRole("heading", { name: "Dental 12 of 18" }).waitFor();
    assert.deepEqual(
      await page.locator("#recordList .group-heading h2").allTextContents(),
      ["Dental 12 of 18", "Primary care 13 of 19"],
      `${path} shows matching-query Type counts on page 1`,
    );
    assert.equal(listReads[0]?.searchParams.get("tiles"), "true", `${path} requests tiles=true on page 1`);
  }

  // Scrolling to page 2 keeps page 1's matching-query tiles counts and drops "of" once all rows of each group arrive.
  await page.locator("#scrollSentinel").scrollIntoViewIfNeeded();
  await page.getByRole("heading", { name: "Dental 18" }).waitFor();
  assert.deepEqual(await page.locator("#recordList .group-heading h2").allTextContents(), [
    "Dental 18",
    "Primary care 19",
  ]);
  assert.equal(listReads.at(-1)?.searchParams.get("page"), "2");
  assert.equal(listReads.at(-1)?.searchParams.has("tiles"), false, "page 2 does not re-request tiles");
});

test("Switching a filtered client list from Owner or Stage grouping to Type reloads with tiles=true and shows full denominators", async (t) => {
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const listReads: URL[] = [];
  const base = directoryFixture("https://example.test/api/v1/business/clients?page=1&owner=all&sort=name");
  const baseRows = Array.isArray(base.rows) ? base.rows : [];
  const mix = (total: number) => ({ total, open_deal: 0, past_client: 0, no_deal_yet: total });

  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/v1/business/**", (r) => {
    const url = new URL(r.request().url());
    if (url.pathname === "/api/v1/business/clients" && url.searchParams.has("check_in")) listReads.push(url);
    const answer = directoryFixture(url.href);
    if (
      url.pathname === "/api/v1/business/clients" &&
      url.searchParams.has("check_in") &&
      url.searchParams.get("status") === "no_deal_yet"
    ) {
      const { tiles: _omitted, ...withoutTiles } = answer;
      const payload = {
        ...withoutTiles,
        total: 62,
        page: 1,
        page_size: 25,
        page_count: 3,
        out_of_range: false,
        rows: baseRows,
        ...(url.searchParams.get("tiles") === "true" && {
          tiles: {
            all: mix(62),
            national_accounts: { accounts: 0, ...mix(0) },
            practice_types: [
              { practice_type: "Dental", ...mix(31) },
              { practice_type: "Primary care", ...mix(31) },
            ],
            not_set: mix(0),
          },
        }),
      };
      return r.fulfill({ json: payload });
    }
    return r.fulfill({ json: answer });
  });
  await page.route("**/mcp", (r) => r.fulfill({ json: { jsonrpc: "2.0", id: 1, result: { content: [] } } }));

  await page.goto(`${server.url}/clients?status=no_deal_yet&group=owner`);
  await page.locator(".record-row").first().waitFor();
  assert.equal(listReads.length, 1);
  assert.equal(listReads[0]?.searchParams.has("tiles"), false, "initial group=owner read omits tiles=true");

  const group = page.getByRole("group", { name: "Group by" });
  await group.getByRole("button", { name: "Stage" }).click();
  await page.waitForURL(/group=stage/);
  assert.equal(listReads.length, 1, "switching owner -> stage does not refetch");

  await group.getByRole("button", { name: "Type" }).click();
  await page.waitForURL((url) => !url.searchParams.has("group"));
  await page.getByRole("heading", { name: "Dental 12 of 31" }).waitFor();
  assert.deepEqual(await page.locator("#recordList .group-heading h2").allTextContents(), [
    "Dental 12 of 31",
    "Primary care 13 of 31",
  ]);
  assert.equal(listReads.length, 2, "switching to Type reloads with tiles=true");
  assert.equal(listReads[1]?.searchParams.get("tiles"), "true");

  await group.getByRole("button", { name: "Owner" }).click();
  await page.waitForURL(/group=owner/);
  await group.getByRole("button", { name: "Type" }).click();
  await page.waitForURL((url) => !url.searchParams.has("group"));
  await page.getByRole("heading", { name: "Dental 12 of 31" }).waitFor();
  assert.equal(listReads.length, 2, "returning to Type with payload.tiles present makes zero extra reads");
});

test("Direct /vendors?all=true render does not request /vendors/summary", async (t) => {
  const { page, reads } = await openClients(t, { path: "/vendors?all=true" });
  await page.locator(".record-row").first().waitFor();
  assert.equal(
    reads.some((url) => url.pathname === "/api/v1/business/vendors/summary"),
    false,
    "direct /vendors?all=true never fetches /vendors/summary",
  );
});

test("Other tile counts clients outside named practices and opens only those clients", async (t) => {
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const base = directoryFixture("https://example.test/api/v1/business/clients?page=1&owner=all&sort=name");
  const sample = Array.isArray(base.rows) ? base.rows[0] : null;
  if (!sample || typeof sample !== "object") throw new Error("Missing sample row");
  const baseQuery = typeof base.query === "object" && base.query !== null ? base.query : {};
  const makeRow = (id: string, name: string, vertical: string | null, group: string | null, national = false) => ({
    ...sample,
    id: `00000000-0000-4000-8000-00000000090${id}`,
    name,
    vertical,
    client_tile_group: group,
    is_national_account: national,
  });
  const rowsByType: Record<string, Record<string, unknown>[]> = {
    Other: [
      makeRow("1", "Demo Uncategorized Co", "Other", null),
      makeRow("2", "Demo National Unit", "Other", "national", true),
    ],
    "": [makeRow("3", "Demo Blank Type", null, null)],
  };
  const mix = (total: number, open_deal = 0) => ({ total, open_deal, past_client: 0, no_deal_yet: total - open_deal });
  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/v1/business/**", (r) => {
    const url = new URL(r.request().url());
    if (url.searchParams.get("tiles") === "true") {
      const nationalOnly = url.searchParams.get("national_account") === "any";
      const tilesData = nationalOnly
        ? {
            all: mix(1, 1),
            national_accounts: { accounts: 1, ...mix(1, 1) },
            practice_types: [{ practice_type: "Other", ...mix(1, 1) }],
            not_set: mix(0),
          }
        : {
            all: mix(4, 2),
            national_accounts: { accounts: 1, ...mix(1, 1) },
            practice_types: [
              { practice_type: "Dental", ...mix(1, 0) },
              { practice_type: "Other", ...mix(2, 1) },
            ],
            not_set: mix(1, 1),
          };
      return r.fulfill({ json: { ...base, total: tilesData.all.total, page_count: 1, rows: [], tiles: tilesData } });
    }
    const type = url.searchParams.get("practice_type") ?? "";
    const rows = rowsByType[type] ?? [];
    return r.fulfill({
      json: {
        ...base,
        query: { ...baseQuery, practice_type: type, sort: "name", page: 1 },
        total: rows.length,
        page: 1,
        page_size: 25,
        page_count: 1,
        out_of_range: false,
        rows,
      },
    });
  });
  await page.route("**/mcp", (r) => r.fulfill({ json: { jsonrpc: "2.0", id: 1, result: { content: [] } } }));
  await page.goto(`${server.url}/clients`);
  await page.locator('#vendorTiles a[data-tile="other"]').waitFor();
  assert.equal(await page.locator('#vendorTiles [data-tile="other"] .vendor-tile-count').textContent(), "2");
  await page.locator('#vendorTiles a[data-tile="other"]').click();
  await page.waitForURL(/\/clients\?tile=other$/);
  await page.locator(".record-row").first().waitFor();
  assert.equal(await page.locator("#vendorScopeTitle").textContent(), "Other2");
  assert.deepEqual(await page.locator("#recordList .group-heading h2").allTextContents(), ["Other 1", "Not set 1"]);
  assert.deepEqual(await rowNames(page), ["Demo Uncategorized Co", "Demo Blank Type"]);
});

test("The tiles are reached and opened from the keyboard", async (t) => {
  const { page } = await openClients(t);
  await tiles(page).first().waitFor();
  await page.locator('#vendorTiles [data-tile="all"]').focus();
  for (let press = 0; press < 2; press++) await page.keyboard.press("Tab");
  assert.equal(
    await page.evaluate(() =>
      document.activeElement instanceof HTMLElement ? document.activeElement.dataset.tile : null,
    ),
    "medical",
  );
  const ring = await page.locator("#vendorTiles :focus").evaluate(async (tile) => {
    await Promise.all(tile.getAnimations().map((animation) => animation.finished));
    const { outlineStyle, boxShadow } = getComputedStyle(tile);
    return { outlineStyle, boxShadow };
  });
  assert.equal(ring.outlineStyle, "none", "one ring, drawn inside the tile");
  assert.match(ring.boxShadow, /0px 0px 0px 2px inset$/, "one ring, drawn inside the tile");
  await page.keyboard.press("Enter");
  await page.waitForURL(/tile=medical/);
  await page.locator(".record-row").first().waitFor();
  assert.equal(await page.locator("#vendorScopeTitle").textContent(), "Medical31");
  await page.locator("#vendorScope [data-tiles-back]").focus();
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/clients$/);
  await tiles(page).first().waitFor();
  assert.equal(
    await page.evaluate(() =>
      document.activeElement instanceof HTMLElement ? document.activeElement.dataset.tile : null,
    ),
    "medical",
  );
});

test("A failed tiles read says so in an alert with a retry that recovers", async (t) => {
  const { page, served } = await openClients(t, { failTiles: true });
  const alert = page.locator('#vendorTiles [role="alert"]');
  await alert.waitFor();
  assert.equal(await alert.locator(".empty-title").textContent(), "This did not load");
  assert.equal(await page.locator("#resultSummary").textContent(), "Nothing loaded");
  served.failTiles = false;
  await alert.getByRole("button", { name: "Try again" }).click();
  await tiles(page).first().waitFor();
  assert.deepEqual(
    (await tileTexts(page)).map(([name]) => name),
    TILES,
  );
});

for (const [width, height] of [
  [1440, 900],
  [1280, 800],
  [390, 844],
] as const)
  for (const theme of ["dark", "light"])
    test(`Client tiles fit ${width}x${height} in ${theme} without sideways scroll`, async (t) => {
      const { page } = await openClients(t, { width, height, theme });
      await tiles(page).first().waitFor();
      await page.screenshot({ path: `${shots}/tiles-${width}-${theme}.png`, fullPage: width === 390 });
      const fit = await page.evaluate(() => {
        const boxes = [...document.querySelectorAll("#vendorTiles a[data-tile]")].map((tile) =>
          tile.getBoundingClientRect(),
        );
        const populatedBoxes = [...document.querySelectorAll("#vendorTiles .vendor-tile-grid a[data-tile]")].map(
          (tile) => tile.getBoundingClientRect(),
        );
        const emptyBoxes = [...document.querySelectorAll("#vendorTiles .client-tiles-empty a[data-tile]")].map((tile) =>
          tile.getBoundingClientRect(),
        );
        return {
          sideways: document.documentElement.scrollWidth - innerWidth,
          outside: boxes.filter((box) => box.left < 0 || box.right > innerWidth).length,
          populatedColumns: new Set(populatedBoxes.map((box) => Math.round(box.left))).size,
          emptyColumns: new Set(emptyBoxes.map((box) => Math.round(box.left))).size,
          shortest: Math.min(...boxes.map((box) => box.height)),
          narrowest: Math.min(...boxes.map((box) => box.width)),
        };
      });
      assert.ok(fit.sideways <= 0, `nothing scrolls sideways: ${JSON.stringify(fit)}`);
      assert.equal(fit.outside, 0);
      assert.ok(fit.shortest >= 44 && fit.narrowest >= 44, `each tile is at least 44x44: ${JSON.stringify(fit)}`);
      if (width === 390) {
        assert.equal(fit.populatedColumns, 1, `a phone stacks populated tiles: ${JSON.stringify(fit)}`);
        assert.equal(fit.emptyColumns, 2, `a phone places empty categories in 2 columns: ${JSON.stringify(fit)}`);
      } else {
        assert.ok(fit.populatedColumns > 1, `a computer lays the tiles side by side: ${JSON.stringify(fit)}`);
      }

      const shape = await tiles(page).evaluateAll((links) =>
        links.map((tile) => {
          const name = tile.querySelector(".vendor-tile-name")?.getBoundingClientRect();
          const count = tile.querySelector(".vendor-tile-count");
          const box = tile.getBoundingClientRect();
          return {
            key: tile.getAttribute("data-tile"),
            empty: count?.textContent === "0",
            top: box.top,
            rowTop: tile.parentElement?.getBoundingClientRect().top ?? box.top,
            bottom: box.bottom,
            height: box.height,
            strip: tile.querySelector(".vendor-tile-strip")?.checkVisibility() ?? false,
            mix: tile.querySelector(".vendor-tile-mix")?.checkVisibility() ?? false,
            oneLine: name && count && Math.abs(name.bottom - count.getBoundingClientRect().bottom) <= 1,
          };
        }),
      );
      const report = JSON.stringify(shape);
      if (width === 390) {
        for (const tile of shape.filter((tile) => tile.empty)) {
          assert.equal(tile.height, 44, report);
          assert.equal(tile.strip, false, report);
          assert.equal(tile.mix, false, report);
          assert.ok(tile.oneLine, report);
        }
        for (const tile of shape.filter((tile) => !tile.empty)) assert.ok(tile.strip && tile.height > 44, report);
        const all = shape.find((tile) => tile.key === "all");
        const dental = shape.find((tile) => tile.key === "dental");
        assert.ok(all && dental, report);
        assert.equal(Math.round(dental.top - all.bottom), 8, `one gap below All: ${report}`);
        const national = shape.find((tile) => tile.key === "national");
        const nav = await page.getByRole("navigation", { name: "Phone navigation" }).boundingBox();
        assert.ok(
          national && nav && national.bottom <= nav.y,
          `National accounts clears the phone navigation: ${report}`,
        );
      } else {
        assert.ok(
          shape.every((tile) => tile.strip === !tile.empty && tile.mix === !tile.empty),
          `a computer shows the strip and mix only for populated tiles: ${report}`,
        );
        const rows = Map.groupBy(shape, (tile) => tile.rowTop);
        for (const row of rows.values()) {
          const populated = row.filter((tile) => !tile.empty);
          const empty = row.filter((tile) => tile.empty);
          assert.equal(
            populated.length > 0 && empty.length > 0,
            false,
            `no row holds both a populated and an empty tile: ${report}`,
          );
          assert.ok(new Set(populated.map((tile) => Math.round(tile.height))).size <= 1, report);
          for (const tile of empty) {
            assert.ok(tile.oneLine && tile.height >= 44 && tile.height <= 64, report);
            assert.ok(Math.abs(tile.top - tile.rowTop) <= 0.5, report);
          }
        }
      }
      await page.locator('#vendorTiles [data-tile="dental"]').click();
      await page.locator(".record-row").first().waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth <= 0), true);
      await page.screenshot({ path: `${shots}/dental-${width}-${theme}.png`, fullPage: width === 390 });
    });

for (const [width, height] of [
  [1440, 900],
  [1280, 800],
] as const)
  for (const theme of ["dark", "light"])
    test(`Empty client categories sit in a quiet compact row below populated tiles at ${width}x${height} in ${theme}`, async (t) => {
      const { page } = await openClients(t, { width, height, theme });
      await tiles(page).first().waitFor();
      const measured = await page.evaluate(() => {
        const probe = document.createElement("div");
        probe.style.backgroundColor = "var(--bg-raised)";
        document.body.append(probe);
        const raised = getComputedStyle(probe).backgroundColor;
        probe.remove();

        const read = (selector: string) =>
          [...document.querySelectorAll<HTMLElement>(selector)].map((tile) => {
            const box = tile.getBoundingClientRect();
            return {
              key: tile.dataset.tile ?? "",
              count: tile.querySelector(".vendor-tile-count")?.textContent ?? "",
              top: box.top,
              bottom: box.bottom,
              left: box.left,
              height: box.height,
              bg: getComputedStyle(tile).backgroundColor,
            };
          });
        const allTiles = read("#vendorTiles a[data-tile]");
        const populated = read("#vendorTiles .vendor-tile-grid a[data-tile]");
        const empty = read("#vendorTiles .client-tiles-empty a[data-tile]");
        return { raised, allTiles, populated, empty };
      });
      const report = JSON.stringify(measured);
      const zeroTiles = measured.allTiles.filter((tile) => tile.count === "0");
      assert.ok(measured.empty.length > 0, `expected empty category tiles: ${report}`);
      assert.deepEqual(
        measured.empty.map((tile) => tile.key),
        zeroTiles.map((tile) => tile.key),
        `empty list holds exactly the zero-count tiles: ${report}`,
      );
      const lowestPopulatedBottom = Math.max(...measured.populated.map((tile) => tile.bottom));
      for (const tile of measured.empty) {
        assert.ok(tile.top > lowestPopulatedBottom, `empty tile sits below every populated tile: ${report}`);
        assert.equal(tile.bg, "rgba(0, 0, 0, 0)", `empty tile background is transparent: ${report}`);
        assert.ok(tile.height >= 44 && tile.height <= 64, `empty tile height between 44 and 64px: ${report}`);
      }
      assert.equal(
        new Set(measured.empty.map((tile) => Math.round(tile.height))).size,
        1,
        `empty tiles share one height: ${report}`,
      );
      for (const tile of measured.populated) {
        assert.equal(tile.bg, measured.raised, `populated tile background equals --bg-raised: ${report}`);
      }
      const rows = Map.groupBy(measured.allTiles, (tile) => Math.round(tile.top));
      for (const row of rows.values()) {
        const hasPopulated = row.some((tile) => tile.count !== "0");
        const hasEmpty = row.some((tile) => tile.count === "0");
        assert.equal(hasPopulated && hasEmpty, false, `no grid row mixes populated and empty tiles: ${report}`);
      }
      const allTile = measured.populated.find((tile) => tile.key === "all");
      const firstEmpty = measured.empty[0];
      assert.ok(allTile && firstEmpty, report);
      assert.ok(
        Math.abs(firstEmpty.left - allTile.left) <= 1,
        `first empty tile aligns with All's left edge: ${report}`,
      );
    });

test("Every populated tile's legend keeps two lines and fixed places", async (t) => {
  for (const [width, height] of [
    [1440, 900],
    [1280, 800],
    [390, 844],
  ] as const) {
    for (const theme of ["dark", "light"]) {
      const { page } = await openClients(t, { width, height, theme });
      await tiles(page).first().waitFor();
      const measured = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("#vendorTiles .vendor-tile-grid a[data-tile]")].map((tile) => {
          const tileBox = tile.getBoundingClientRect();
          const mix = tile.querySelector<HTMLElement>(".vendor-tile-mix");
          const mixBox = mix?.getBoundingClientRect();
          const items = [...tile.querySelectorAll<HTMLElement>(".vendor-tile-mix > li")].map((item) => {
            const box = item.getBoundingClientRect();
            return {
              stage: item.dataset.clientStage ?? "",
              top: box.top,
              left: box.left,
              right: box.right,
            };
          });
          return {
            key: tile.dataset.tile ?? "",
            tileLeft: tileBox.left,
            tileHeight: tileBox.height,
            mixRight: mixBox?.right ?? 0,
            items,
          };
        }),
      );
      const report = `${width}x${height} ${theme}: ${JSON.stringify(measured)}`;
      assert.ok(measured.length > 0, report);
      const pastOffsets: number[] = [];
      for (const tile of measured) {
        const rows = new Set(tile.items.map((item) => Math.round(item.top)));
        assert.equal(rows.size, 2, `legend forms exactly 2 rows: ${report}`);
        const openDeal = tile.items.find((item) => item.stage === "open_deal");
        const pastClient = tile.items.find((item) => item.stage === "past_client");
        const noDealYet = tile.items.find((item) => item.stage === "no_deal_yet");
        assert.ok(openDeal && pastClient && noDealYet, report);
        assert.ok(Math.abs(openDeal.left - noDealYet.left) <= 1, `open_deal aligns with no_deal_yet: ${report}`);
        pastOffsets.push(pastClient.left - tile.tileLeft);
        for (const item of tile.items) {
          assert.ok(item.right <= tile.mixRight + 0.5, `legend item stays inside .vendor-tile-mix: ${report}`);
        }
      }
      assert.ok(
        Math.max(...pastOffsets) - Math.min(...pastOffsets) <= 1,
        `past_client keeps one horizontal offset across populated tiles: ${report}`,
      );
      if (width === 390) {
        const heights = measured.map((tile) => tile.tileHeight);
        assert.ok(
          Math.max(...heights) - Math.min(...heights) <= 1,
          `populated tile heights on phone match within 1px: ${report}`,
        );
      }
    }
  }
});

test("No deal yet reads as a quantity", async (t) => {
  for (const theme of ["dark", "light"]) {
    const { page } = await openClients(t, { width: 1440, height: 900, theme });
    await tiles(page).first().waitFor();
    const measured = await page.evaluate(() => {
      const segments = [
        ...document.querySelectorAll<HTMLElement>('.vendor-tile-strip > [data-client-stage="no_deal_yet"]'),
      ].map((segment) => {
        const style = getComputedStyle(segment);
        return {
          borderTopStyle: style.borderTopStyle,
          backgroundColor: style.backgroundColor,
          widths: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
        };
      });
      const circles = [
        ...document.querySelectorAll<SVGCircleElement>(
          '.vendor-tile-mix [data-client-stage="no_deal_yet"] .rel-shape circle',
        ),
      ].map((circle) => ({
        attr: circle.getAttribute("fill-opacity"),
        computed: getComputedStyle(circle).fillOpacity,
      }));
      return { segments, circles };
    });
    const report = `${theme}: ${JSON.stringify(measured)}`;
    assert.ok(measured.segments.length > 0, report);
    for (const segment of measured.segments) {
      assert.equal(segment.borderTopStyle, "dashed", report);
      assert.notEqual(segment.backgroundColor, "rgba(0, 0, 0, 0)", report);
      assert.notEqual(segment.backgroundColor, "transparent", report);
      assert.equal(new Set(segment.widths).size, 1, `all four border widths match: ${report}`);
      assert.notEqual(segment.widths[0], "0px", report);
    }
    assert.ok(measured.circles.length > 0, report);
    for (const circle of measured.circles) {
      assert.equal(circle.attr, "0.18", report);
      assert.equal(circle.computed, "0.18", report);
    }
  }
});

test("a phone legend keeps its height and stage position when only one stage has clients", async (t) => {
  const { page } = await openClients(t, { width: 390, height: 844 });
  const legend = page.locator(".vendor-tile-grid .vendor-tile-mix").first();
  await legend.waitFor();
  const layout = await legend.evaluate((list) => {
    const stage = list.querySelector('[data-client-stage="no_deal_yet"]');
    if (!stage) throw Error("Missing stage");
    const measure = () => ({
      height: list.getBoundingClientRect().height,
      offset: stage.getBoundingClientRect().top - list.getBoundingClientRect().top,
    });
    const before = measure();
    list.replaceChildren(stage);
    return { before, after: measure() };
  });
  assert.deepEqual(layout.after, layout.before);
});
