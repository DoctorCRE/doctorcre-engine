import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { chromium } from "./browser-harness.ts";
import { docCompanionReads } from "./doc-companion-fixture.ts";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.ts";

const shots = "out/test-artifacts/clients-first-screen";
await mkdir(shots, { recursive: true });

async function openClients(
  t: TestContext,
  width: number,
  height: number,
  {
    path = "/clients?all=true",
    ready = ".record-row",
    held,
    sortFixture = false,
    legacyEngine = false,
    partyId,
  }: {
    path?: string;
    ready?: string;
    held?: Promise<void>;
    sortFixture?: boolean;
    legacyEngine?: boolean;
    partyId?: string;
  } = {},
) {
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height } });
  await page.clock.install({ time: new Date("2026-10-01T18:00:00Z") });
  await page.route("https://**", (r) => r.abort());
  if (partyId) {
    await page.route("**/auth/session", (route) =>
      route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
    );
    await docCompanionReads(page);
  }
  await page.route("**/api/v1/business/**", async (r) => {
    await held;
    const url = new URL(r.request().url());
    const dealOwners = url.searchParams.has("deal_owners");
    const checkIn = url.searchParams.get("check_in") === "1";
    if (legacyEngine && (dealOwners || checkIn))
      return r.fulfill({
        status: 400,
        json: {
          error: "QUERY_INVALID",
          detail: { parameter: dealOwners ? "deal_owners" : "check_in", reason: "unsupported" },
        },
      });
    const fixture = directoryFixture(url.href);
    if (partyId && fixture.record) fixture.record = { ...fixture.record, party_id: partyId };
    const tileSummary =
      url.searchParams.has("tiles") &&
      !checkIn &&
      (url.searchParams.get("sort") === "recent" || url.searchParams.get("national_account") === "any");
    if (sortFixture && url.pathname === "/api/v1/business/clients" && !tileSummary) {
      const source = directoryFixture("http://fixture.test/api/v1/business/clients?contract=vendor-directory.v2");
      assert.ok(Array.isArray(source.rows));
      const rows = source.rows.slice(0, 6).map((row: unknown, index: number) => {
        assert.ok(row && typeof row === "object" && "name" in row && typeof row.name === "string");
        assert.ok("owner_label" in row && typeof row.owner_label === "string");
        return {
          ...row,
          name: row.name,
          owner_label: "Joe",
          vertical: ["B", "A", "D", "C", "F", "E"][index] ?? "",
          updated_at: `2026-09-0${index + 1}T12:00:00Z`,
          ...(dealOwners &&
            index === 0 && {
              active_deals: [
                {
                  id: "00000000-0000-4000-8000-000000000011",
                  name: "Example Expansion into a Second Office and Extended Lease",
                  other_owner: "dell",
                },
              ],
            }),
          ...(checkIn && {
            last_touch: index === 5 ? null : `2026-09-0${index + 1}`,
            next_date: index === 0 ? null : `2026-10-0${7 - index}`,
            next_date_label: index === 0 ? null : "Option notice",
          }),
        };
      });
      const sort = url.searchParams.get("sort") || "name";
      rows.sort((a, b) => {
        const value = (row: (typeof rows)[number]) =>
          sort === "owner" ? row.owner_label : sort === "vertical" ? row.vertical : row.name;
        if (sort === "last_contact") return (a.last_touch ?? "").localeCompare(b.last_touch ?? "");
        if (sort === "next_date") return (a.next_date ?? "9999-12-31").localeCompare(b.next_date ?? "9999-12-31");
        return sort === "recent"
          ? b.updated_at.localeCompare(a.updated_at)
          : value(a).localeCompare(value(b)) || a.name.localeCompare(b.name);
      });
      fixture.rows = rows;
      fixture.total = 6;
      fixture.page_count = 1;
    }
    return r.fulfill({ json: fixture });
  });
  await page.route("**/mcp", (route) => {
    const request = route.request().postDataJSON();
    const text =
      partyId && request.params.name === "find-and-catch-up"
        ? JSON.stringify({
            state: "completed",
            match: { target: request.params.arguments.ref },
            catch_up: { timeline: [] },
          })
        : "{}";
    return route.fulfill({
      json: { jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text }] } },
    });
  });
  await page.goto(`${server.url}${path}`);
  await page.locator(ready).first().waitFor();
  return { page };
}

const firstScreen = (page: Page) =>
  page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect();
    const rows = [...document.querySelectorAll(".record-item")].map((row) => row.getBoundingClientRect());
    return {
      pageScrolls: document.documentElement.scrollHeight > innerHeight,
      sideways: document.documentElement.scrollWidth > innerWidth,
      listTop: Math.round(box("#recordList").top),
      wholeRows: rows.filter((row) => row.top >= 0 && row.bottom <= innerHeight).length,
      rowHeights: [...new Set(rows.map((row) => Math.round(row.height)))],
    };
  });

const headings = (page: Page) =>
  page
    .locator(".group-heading h2")
    .evaluateAll((nodes) => nodes.map((node) => node.textContent?.replace(/\s+/g, " ").trim()));

for (const [width, height] of [
  [1280, 800],
  [1440, 900],
] as const)
  test(`Clients fills the first screen with one grouped table at ${width}x${height}`, async (t) => {
    const { page } = await openClients(t, width, height);
    await page.screenshot({ path: `${shots}/clients-${width}.png` });
    const fit = await firstScreen(page);
    assert.equal(fit.pageScrolls, false, "the page itself does not scroll");
    assert.equal(fit.sideways, false, "nothing scrolls sideways");
    assert.ok(fit.listTop <= 140, `the table starts under the header, band and scope bar, not at ${fit.listTop}px`);
    assert.ok(fit.wholeRows >= 12, `at least twelve clients show whole, not ${fit.wholeRows}`);
    assert.deepEqual(fit.rowHeights, [36], "every row is one 36px line");
    assert.equal(
      await page.locator(".directory-rail, #directoryTiles, a.directory-tile").count(),
      0,
      "no facet rail or tiles",
    );
    const before = await page.locator("#searchInput").boundingBox();
    await page.mouse.move(width / 2, height - 100);
    await page.mouse.wheel(0, 400);
    await page.waitForFunction(() => (document.querySelector("#listRegion")?.scrollTop ?? 0) > 0);
    assert.equal(await page.evaluate(() => scrollY), 0, "the table scrolls, not the page");
    assert.deepEqual(await page.locator("#searchInput").boundingBox(), before, "the band stays in place");
    const sticky = await page.evaluate(() => {
      const region = document.querySelector("#listRegion")?.getBoundingClientRect().top ?? 0;
      const head = document.querySelector(".list-head")?.getBoundingClientRect().top ?? -1;
      const groups = [...document.querySelectorAll(".group-heading")].map((node) => node.getBoundingClientRect().top);
      return {
        head: Math.round(head - region),
        group: Math.round(Math.min(...groups.filter((top) => top >= region)) - region),
      };
    });
    assert.deepEqual(sticky, { head: 0, group: 32 }, "the column heading and the current group stay at the top");
  });

test("Clients rows group by practice type under counted headings, with values under their column names", async (t) => {
  const { page } = await openClients(t, 1280, 800);
  assert.deepEqual(await page.locator(".list-head > *").allTextContents(), [
    "Name",
    "Type",
    "Owner",
    "Last contact",
    "Next date",
    "Open deals",
  ]);
  await page.getByRole("heading", { name: "Primary care 13 of 31" }).waitFor();
  assert.deepEqual((await headings(page)).slice(0, 2), ["Dental 12 of 31", "Primary care 13 of 31"]);
  const columns = await page.evaluate(() => {
    const left = (node: Element | null | undefined) => Math.round(node?.getBoundingClientRect().left ?? Number.NaN);
    const item = document.querySelector(".record-item");
    const row = item?.querySelector(".record-row");
    const head = [...document.querySelectorAll(".list-head > *")].map(left);
    return {
      head,
      values: [
        left(row?.querySelector(".row-name")),
        left(row?.querySelector('[data-fact="Type"] .fact-value')),
        left(row?.querySelector(".row-owner")),
        left(row?.querySelector(".contact-note")),
        left(row?.querySelector(".client-next-date")),
        left(item?.querySelector(".client-deals")),
      ],
    };
  });
  assert.deepEqual(columns.values, columns.head, "each value starts under its column name");
  const inline = await page.evaluate(
    () =>
      [...document.querySelectorAll(".record-row .fact-label")].filter((l) => l.getBoundingClientRect().width > 1)
        .length,
  );
  assert.equal(inline, 0, "rows drop the labels the heading already shows");
});

test("Group by Owner and Stage regroup the table and keep the choice in the address", async (t) => {
  const { page } = await openClients(t, 1280, 800);
  const group = page.getByRole("group", { name: "Group by" });
  await group.getByRole("button", { name: "Owner" }).click();
  await page.waitForURL(/group=owner/);
  await page.waitForFunction(() => document.querySelector(".group-heading h2")?.textContent?.startsWith("Dell"));
  assert.deepEqual(
    (await headings(page)).map((text) => text?.replace(/ \d+$/, "")),
    ["Dell", "Joe"],
  );
  assert.equal(await group.getByRole("button", { name: "Owner" }).getAttribute("aria-pressed"), "true");
  await group.getByRole("button", { name: "Stage" }).click();
  await page.waitForURL(/group=stage/);
  await page.waitForFunction(() =>
    /^(Open deal|Past client|No deal yet)/.test(document.querySelector(".group-heading h2")?.textContent ?? ""),
  );
  await group.getByRole("button", { name: "Type" }).click();
  await page.waitForURL((url) => !url.searchParams.has("group"));
});

// One frame: the band's first control and the rows' text start 24px in from the sheet, and nothing draws its own box.
test("the Clients band and table share one 24px left edge and draw no box", async (t) => {
  const { page } = await openClients(t, 1280, 800);
  const edges = await page.evaluate(() => {
    const left = (selector: string) =>
      Math.round(document.querySelector(selector)?.getBoundingClientRect().left ?? Number.NaN);
    const border = (selector: string) =>
      getComputedStyle(document.querySelector(selector) ?? document.body).borderTopWidth;
    const sheet = left("#appSheet");
    return {
      title: left("#resultsTitle") - sheet,
      band: left("#scopeSwitch") - sheet,
      name: left(".record-row .row-name") - sheet,
      list: border("#recordList"),
    };
  });
  assert.deepEqual(edges, { title: 24, band: 24, name: 24, list: "0px" });
});

test("the Clients header holds the tabs, the pane toggle and a quiet Add client", async (t) => {
  const { page } = await openClients(t, 1280, 800);
  const tabs = page.locator("#directoryTabs .v2-tab");
  assert.deepEqual(await tabs.allTextContents(), ["Categories", "Active", "Past", "Closing anniversaries", "Renewals"]);
  assert.equal(await tabs.first().getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator("#addRecord").textContent(), "+ Add client");
  assert.match((await page.locator("#addRecord").getAttribute("class")) ?? "", /\bv2-btn--secondary\b/);
  assert.equal(await page.locator("#appActionsSlot .v2-btn--primary").count(), 0, "nothing in the header is orange");
  await tabs.filter({ hasText: "Active" }).click();
  await page.waitForURL(/status=active_deal/);
  await page.waitForFunction(
    () =>
      document.querySelector('#directoryTabs [data-tab-status="active_deal"]')?.getAttribute("aria-pressed") === "true",
  );
  await tabs.filter({ hasText: "Categories" }).click();
  await page.waitForURL((url) => !url.searchParams.has("status"));
  await page.locator('#vendorTiles a[data-tile="all"]').waitFor();
});

test("Filter opens one popover of choices, and a choice becomes a removable chip", async (t) => {
  const { page } = await openClients(t, 1280, 800);
  const menu = page.locator("#filterMenu");
  assert.equal(await menu.isVisible(), false, "Filter starts closed");
  await page.locator("#filterButton").click();
  await menu.waitFor();
  const button = await page.locator("#filterButton").boundingBox();
  const box = await menu.boundingBox();
  assert.ok(button && box && box.y >= button.y + button.height, "the popover opens under Filter");
  await menu.getByRole("button", { name: /^Dental/ }).click();
  await page.waitForURL(/practice_type=Dental/);
  const chip = page.locator("#chipBar .v2-chip");
  await chip.first().waitFor();
  assert.match((await chip.first().textContent()) ?? "", /Dental/);
  await chip.first().getByRole("button").click();
  await page.waitForURL((url) => !url.searchParams.has("practice_type"));
  assert.equal(await chip.count(), 0);
});

test("selecting a row opens its record in the docked 400px pane, and Open goes to its page", async (t) => {
  const { page } = await openClients(t, 1440, 900);
  const toggle = page.locator("#recordPaneToggle");
  const row = page.locator(".record-item").first();
  await row.locator(".record-row").click();
  const pane = page.getByRole("complementary");
  await pane.getByRole("heading", { name: "Demo Practice 02" }).waitFor();
  assert.match((await row.getAttribute("class")) ?? "", /\bis-selected\b/);
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  const fit = await page.evaluate(() => {
    const pane = document.querySelector("#recordPanel")?.getBoundingClientRect() ?? new DOMRect();
    const sheet = document.querySelector("#appSheet")?.getBoundingClientRect() ?? new DOMRect();
    const list = document.querySelector("#listRegion")?.getBoundingClientRect() ?? new DOMRect();
    return {
      width: Math.round(pane.width),
      right: Math.round(sheet.right - pane.right),
      beside: list.right <= pane.left + 1,
    };
  });
  assert.deepEqual(fit, { width: 400, right: 0, beside: true }, "the pane docks beside the table at the sheet's edge");
  assert.equal(await pane.getByRole("group", { name: "Record view" }).count(), 0);
  assert.deepEqual(await page.locator("#recordFooter > *").allTextContents(), ["Email", "Log a call", "Add note"]);
  const ask = pane.getByRole("form", { name: "Ask Doc" });
  const question = ask.getByRole("textbox", { name: "Question for Doc about Demo Practice 02" });
  assert.match(await question.inputValue(), /Demo Practice 02/);
  await question.fill("What did we last promise?");
  await page.screenshot({ path: `${shots}/clients-pane-1440.png` });
  for (const [width, height] of [
    [1440, 900],
    [1280, 800],
  ] as const) {
    await t.test(`the open pane leaves single-line rows at ${width}px`, async () => {
      await page.setViewportSize({ width, height });
      const { rowHeights, sideways } = await firstScreen(page);
      assert.deepEqual(rowHeights, [36]);
      assert.equal(sideways, false);
      assert.equal(await page.locator("#listRegion").evaluate((list) => list.scrollWidth - list.clientWidth), 0);
    });
  }
  await pane.getByRole("link", { name: "Open", exact: true }).click();
  await page.waitForURL(/record-view=page/);
  await page.waitForFunction(() => document.body.dataset.recordView === "page");
  assert.equal(await page.locator(".result-column").isVisible(), false, "the full page replaces the table");
  const client = new URL(page.url()).searchParams.get("record");
  assert.equal(await question.inputValue(), "What did we last promise?");
  await ask.getByRole("button", { name: "Ask Doc" }).click();
  await page.waitForURL((url) => url.pathname === "/doc-chats" && url.searchParams.get("client") === client);
  assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("question"), "What did we last promise?");
});

test("the quick switcher and inline Ask Doc use the client’s party without leaving the directory", async (t) => {
  const partyId = "00000000-0000-4000-8000-000000005531";
  const { page } = await openClients(t, 1440, 900, { path: "/clients?all=true&mode=live", partyId });
  await page.locator(".record-row").first().click();
  const pane = page.locator("#recordPanel");
  const heading = pane.getByRole("heading", { name: "Demo Practice 02" });
  await heading.waitFor();
  await pane.getByText("No recent activity", { exact: true }).waitFor();
  const address = page.url();
  assert.notEqual(new URL(address).searchParams.get("record"), partyId);
  const companion = page.locator("#docCompanion");
  const full = companion.getByRole("link", { name: "Open full Ask Doc" });
  await page.getByRole("button", { name: "Quick switcher" }).click();
  const switcher = page.getByRole("dialog", { name: "Quick switcher" });
  await switcher.getByRole("option", { name: "Ask Doc", exact: true }).click();
  await expect(switcher).toBeHidden();
  await expect(full).toHaveAttribute("href", new RegExp(`[?&]client=${partyId}(?:&|$)`));
  await companion.locator(".doc-companion__head").getByRole("button", { name: "Close", exact: true }).click();
  const ask = pane.getByRole("form", { name: "Ask Doc" });
  await ask.getByRole("textbox").fill("Who needs an update?");
  await ask.getByRole("button", { name: "Ask Doc" }).click();
  await expect(companion.locator("#docQuestion")).toHaveValue("Who needs an update?");
  await expect(full).toHaveAttribute("href", new RegExp(`[?&]client=${partyId}(?:&|$)`));
  assert.equal(page.url(), address);
  await page.keyboard.press("Escape");
  await expect(companion).toBeHidden();
  await expect(heading).toBeVisible();
});

test("a Clients search with no match says so in one line with one action", async (t) => {
  const { page } = await openClients(t, 1280, 800, { path: "/clients?q=Nobody", ready: ".record-empty" });
  const lines = await page.locator(".record-empty > *").allTextContents();
  assert.deepEqual(lines, ["No clients match these filters", "Clear filters"]);
});

test("loading Clients shows row-height placeholders that fill the table", async (t) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { page } = await openClients(t, 1280, 800, { ready: ".record-skeleton", held });
  const heights = await page.locator(".record-skeleton").evaluateAll((rows) => rows.map((row) => row.clientHeight));
  release();
  assert.ok(heights.length >= 8, `${heights.length} placeholders`);
  assert.ok(Math.max(...heights) <= 40, `placeholders are one row tall, not ${Math.max(...heights)}px`);
});

test("a column name sorts the table and a second click returns to name order", async (t) => {
  const { page } = await openClients(t, 1440, 900, { sortFixture: true, path: "/clients?all=true&group=owner" });
  const expansion = page.getByRole("link", { name: /Example Expansion/ });
  await expect(expansion).toHaveAccessibleName(/Example Expansion.*Deal owner Dell/);
  const dealOwner = expansion.locator(".client-deal-owner");
  await expect(dealOwner).toBeVisible();
  assert.equal(
    await expansion.evaluate((link) => {
      const owner = link.querySelector(".client-deal-owner")?.getBoundingClientRect();
      const name = link.querySelector(".client-deal-name");
      const cell = link.parentElement?.getBoundingClientRect();
      return Boolean(owner && cell && name && name.scrollWidth > name.clientWidth && owner.right <= cell.right + 1);
    }),
    true,
    "the owner remains visible beside a long deal name",
  );
  await page.screenshot({ path: `${shots}/clients-deal-owner-1440.png` });
  async function sortBy(label: string, sort: string | null, order: number[]) {
    const heading = page.locator(".list-head").getByRole("button", { name: label, exact: true });
    const [response] = await Promise.all([
      page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === "/api/v1/business/clients" &&
          !url.searchParams.has("tiles") &&
          url.searchParams.get("sort") === sort
        );
      }),
      heading.click(),
    ]);
    assert.equal(response.ok(), true);
    const names = order.map((n) => `Demo Practice ${String(n).padStart(2, "0")}`);
    await page.waitForFunction((expected) => {
      const actual = [...document.querySelectorAll(".record-row .row-name")].map((row) => row.textContent);
      return actual.join() === expected.join();
    }, names);
    assert.equal(await heading.getAttribute("aria-pressed"), sort ? "true" : "false");
  }
  await sortBy("Type", "vertical", [2, 1, 4, 3, 6, 5]);
  await sortBy("Last contact", "last_contact", [6, 1, 2, 3, 4, 5]);
  await expect(page.locator(".record-row").first().locator(".contact-note.quiet")).toHaveText(
    "Last touch No touch logged",
  );
  await expect(page.locator(".record-row").nth(1).locator(".contact-note.quiet")).toContainText("30 days");
  await sortBy("Next date", "next_date", [6, 5, 4, 3, 2, 1]);
  await expect(page.locator(".record-row").first().locator(".client-next-date time")).toHaveText("Oct 2, 2026");
  await expect(page.locator(".record-row").first().locator(".client-next-date")).toContainText("Option notice");
  await sortBy("Next date", null, [1, 2, 3, 4, 5, 6]);
  assert.equal(
    await page.locator(".list-head").getByRole("button", { name: "Open deals" }).count(),
    0,
    "Open deals does not sort",
  );
});

test("phone rows show the next date without widening the Clients list", async (t) => {
  const { page } = await openClients(t, 390, 844, { sortFixture: true, path: "/clients?all=true&sort=next_date" });
  const date = page.locator(".client-next-date:not(:empty)").first();
  await expect(date).toBeVisible();
  await expect(date).toContainText("Option notice");
  assert.equal((await firstScreen(page)).sideways, false);
});

test("a phone row names a deal's different owner without widening the Clients list", async (t) => {
  const { page } = await openClients(t, 390, 844, { sortFixture: true });
  const expansion = page.getByRole("link", { name: /Example Expansion/ });
  await expect(expansion).toHaveAccessibleName(/Example Expansion.*Deal owner Dell/);
  await expect(expansion.locator(".client-deal-owner")).toBeVisible();
  const fit = await expansion.evaluate((link) => {
    const row = link.closest(".record-item")?.getBoundingClientRect();
    const owner = link.querySelector(".client-deal-owner")?.getBoundingClientRect();
    const list = document.querySelector("#listRegion");
    return {
      ownerInside: Boolean(row && owner && owner.left >= row.left && owner.right <= row.right + 1),
      tap: Math.round(link.getBoundingClientRect().height),
      listSideways: list ? list.scrollWidth - list.clientWidth : -1,
      rowHeight: Math.round(row?.height ?? 0),
    };
  });
  assert.equal(fit.ownerInside, true, "the owner stays inside its row");
  assert.ok(fit.tap >= 24, `the deal link is a 24px target, not ${fit.tap}`);
  assert.ok(fit.rowHeight <= 96, `the row stays compact, not ${fit.rowHeight}px`);
  assert.equal(fit.listSideways, 0);
  assert.equal((await firstScreen(page)).sideways, false);
  await page.screenshot({ path: `${shots}/clients-deal-owner-390.png` });
});

test("a client check-in sort keeps the list readable on an older Engine", async (t) => {
  const { page } = await openClients(t, 1280, 800, { legacyEngine: true, sortFixture: true });
  const [refusal, fallback] = await Promise.all([
    page.waitForResponse((response) => response.status() === 400 && response.url().includes("sort=last_contact")),
    page.waitForResponse((response) => {
      if (!response.ok()) return false;
      const url = new URL(response.url());
      return (
        url.pathname === "/api/v1/business/clients" &&
        url.searchParams.get("contract") === "vendor-directory.v2" &&
        !url.searchParams.has("check_in") &&
        !url.searchParams.has("sort") &&
        !url.searchParams.has("national_account")
      );
    }),
    page.getByRole("button", { name: "Last contact", exact: true }).click(),
  ]);
  assert.equal(new URL(refusal.url()).searchParams.get("check_in"), "1");
  assert.equal(new URL(fallback.url()).searchParams.has("check_in"), false);
  await expect(page.locator(".record-row").first().locator(".contact-note")).toContainText("Not recorded");
});

test("on a phone Clients is a grouped list of 44px rows and a record opens as a bottom sheet", async (t) => {
  const { page } = await openClients(t, 390, 844);
  await page.screenshot({ path: `${shots}/clients-390.png` });
  const fit = await firstScreen(page);
  assert.equal(fit.sideways, false, "nothing scrolls sideways");
  assert.ok(Math.min(...fit.rowHeights) >= 44, `rows are at least 44px, not ${fit.rowHeights.join(", ")}`);
  assert.equal(await page.locator(".list-head").isVisible(), false, "the phone list needs no column names");
  assert.ok((await headings(page)).length > 0, "rows stay grouped");
  await page.locator(".record-row").first().click();
  const sheet = page.locator("dialog#recordSheet[open]");
  await sheet.getByRole("heading", { name: "Demo Practice 02" }).waitFor();
  await sheet.evaluate((node) =>
    Promise.all(node.getAnimations({ subtree: true }).map((animation) => animation.finished)),
  );
  const box = await sheet.boundingBox();
  assert.deepEqual(
    box && { width: Math.round(box.width), bottom: Math.round(box.y + box.height) },
    { width: 390, bottom: 844 },
    "the sheet spans the width from the bottom",
  );
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.screenshot({ path: `${shots}/clients-390-sheet.png` });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("dialog#recordSheet[open]"));
});

test("Closing anniversaries is a Clients tab, and its old address opens it", async (t) => {
  const { page } = await openClients(t, 1280, 800, { path: "/leases", ready: "#clientAnniversaries:not([hidden])" });
  await page.waitForURL(/\/clients\?tab=anniversaries/);
  assert.equal(await page.locator("#listRegion").isHidden(), true);
  assert.equal(await page.locator("#directoryTabs [data-tab-anniversaries]").getAttribute("aria-pressed"), "true");
  await page.locator("#directoryTabs .v2-tab", { hasText: "Categories" }).click();
  await page.waitForURL((url) => !url.searchParams.has("tab"));
  await page.locator('#vendorTiles a[data-tile="all"]').waitFor();
});

const axeScript = createRequire(import.meta.url).resolve("axe-core/axe.min.js");

/** Axe's heading-order rule over the page, loaded from the page's own origin so its policy allows it. */
async function headingOrderViolations(page: Page) {
  await page.route("**/__axe.js{,?v=*}", (route) => route.fulfill({ path: axeScript, contentType: "text/javascript" }));
  await page.addScriptTag({ url: `${new URL(page.url()).origin}/__axe.js` });
  return page.evaluate(async () => {
    const axe: unknown = Reflect.get(window, "axe");
    if (typeof axe !== "object" || axe === null || !("run" in axe) || typeof axe.run !== "function") {
      throw Error("axe unavailable");
    }
    const result: { violations: { id: string }[] } = await axe.run(document, { runOnly: ["heading-order"] });
    return result.violations.map((violation) => violation.id);
  });
}

for (const [path, width, height] of [
  ["/clients?all=true", 1440, 900],
  ["/clients?all=true", 390, 844],
  ["/vendors?all=true", 1440, 900],
  ["/vendors?all=true", 390, 844],
] as const)
  test(`${path} group headings follow the page title without skipping a level at ${width}px`, async (t) => {
    const { page } = await openClients(t, width, height, { path });
    assert.deepEqual(await headingOrderViolations(page), []);
  });

test("A vendor row on a phone names its relationship in words beside its shape", async (t) => {
  const { page } = await openClients(t, 390, 844, { path: "/vendors?all=true" });
  const row = page.locator(".record-row").first();
  const word = row.locator('[data-fact="Relationship"] .fact-value');
  assert.equal(await word.isVisible(), true, "the relationship word shows on the phone row");
  assert.ok((await word.textContent())?.trim(), "the word is not empty");
  const [name, words] = await Promise.all([row.locator(".row-name").boundingBox(), word.boundingBox()]);
  assert.ok(name && words && words.y > name.y, "the word reads on the second line, under the name");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
});

test("The band's segmented controls stay on one line and Group by keeps its label on a phone", async (t) => {
  const { page } = await openClients(t, 390, 844);
  const lines = await page
    .locator(".directory-band .v2-segmented")
    .evaluateAll((groups) =>
      groups.map(
        (group) => new Set([...group.children].map((segment) => Math.round(segment.getBoundingClientRect().top))).size,
      ),
    );
  assert.deepEqual(lines, [1, 1], "Owner and Group by each keep their segments on one line");
  assert.equal(await page.locator("#groupByLabel").isVisible(), true);
  assert.equal(await page.locator(".directory-search > .v2-icon").isVisible(), true, "search shows its magnifier");
});

for (const width of [1280, 1440]) {
  for (const path of ["/clients", "/vendors"]) {
    test(`${path} count ends on the category grid edge at ${width}px`, async (t) => {
      const { page } = await openClients(t, width, 900, { path, ready: '#vendorTiles [data-tile="all"]' });
      const [count, tile] = await Promise.all([
        page.locator(".directory-count").boundingBox(),
        page.locator("#vendorTiles .vendor-tile-grid").evaluate((grid) => grid.getBoundingClientRect().right),
      ]);
      assert.ok(count && tile);
      assert.ok(Math.abs(count.x + count.width - tile) <= 1, JSON.stringify({ count, tile }));
    });
  }
}
