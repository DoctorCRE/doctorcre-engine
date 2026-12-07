import assert from "node:assert/strict";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { expect as baseExpect, type Page } from "@playwright/test";
import { buildArtifact } from "../scripts/artifact.mjs";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium, quietLiveSocket, WAIT_MS } from "./browser-harness.mjs";

const expect = baseExpect.configure({ timeout: WAIT_MS });
const root = fileURLToPath(new URL("../", import.meta.url));
const app = "https://doctorcre-app-staging.joe-bookout-carr-us.workers.dev";
const listPath = "/api/engine/calendar/list";
const today = "2026-10-20";
const id = (value: number) => `10000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const deal = id(900);
const criticalDate = (value: number, additions = {}) => ({
  source_kind: "critical_date",
  id: id(value),
  owner: "joe",
  title: `Example deadline ${value}`,
  instruction: null,
  due_on: "2026-10-22",
  hold_until: null,
  record_kind: "deal",
  record_id: deal,
  record_label: "Example renewal",
  beside: `deal:${deal}`,
  beside_source: `critical_date:${id(value)}`,
  open_url: `/deals?deal=${deal}`,
  ...additions,
});
const records = [
  ...Array.from({ length: 55 }, (_, index) =>
    criticalDate(200 + index, {
      source_kind: "next_step",
      title: "Synthetic reminder",
      due_on: "2026-10-19",
      beside_source: `next_step:${id(200 + index)}`,
    }),
  ),
  ...Array.from({ length: 104 }, (_, index) => criticalDate(index + 1)),
  criticalDate(105, { due_on: today, title: "Confirmed option deadline" }),
  criticalDate(106, { owner: "dell", due_on: "2026-11-09" }),
];
const groupLabels = ["Late", "Today", "This week", "Next week", "Later", "No date"];
const groupKeys = ["late", "today", "this_week", "next_week", "later", "no_date"];
const timeRank = (day: string | null, asOf: string) =>
  !day ? 5 : day < asOf ? 0 : day === asOf ? 1 : day <= "2026-10-23" ? 2 : day <= "2026-10-30" ? 3 : 4;

async function open(page: Page, server: { origin: string }, theme: string) {
  await quietLiveSocket(page);
  await page.clock.setFixedTime(new Date("2026-10-21T04:59:59Z"));
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
    localStorage.setItem("doctorcre:today", "closed");
  }, theme);
  await page.request.post(`${server.origin}/api/test/seed`, { data: { namespace: "calendar-list", reset: true } });
  const queries: URLSearchParams[] = [];
  let asOf = today;
  await page.route(`${app}/**/*`, async (route) => {
    const request = route.request();
    const { pathname, search, searchParams } = new URL(request.url());
    if (pathname === listPath) {
      queries.push(searchParams);
      const owner = searchParams.get("owner") ?? "both";
      const group = searchParams.get("group") ?? "time";
      const cursor = searchParams.get("cursor");
      const source = searchParams.get("source");
      const cursorScope = `${owner}:${group}:${asOf}:`;
      if (cursor && !cursor.startsWith(cursorScope))
        return route.fulfill({
          status: 409,
          json: { error: "invalid_field_value", fields: ["cursor"], reason: "cursor_scope_changed" },
        });
      const rows = records
        .filter((row) => owner === "both" || owner === row.owner)
        .filter((row) => row.source_kind === "next_step" || row.due_on >= asOf)
        .map((row) => {
          const time = timeRank(row.due_on, asOf);
          const label =
            group === "time"
              ? groupLabels[time]
              : !row.owner
                ? "Unassigned"
                : row.record_kind === "deal"
                  ? row.record_label
                  : "Other records";
          const group_key =
            group === "time"
              ? groupKeys[time]
              : !row.owner
                ? "unassigned"
                : row.record_kind === "deal"
                  ? `deal:${row.record_id}`
                  : "other_records";
          return {
            ...row,
            group_key,
            group_label: label,
            rank: group === "time" ? time : !row.owner ? 1 : row.record_kind === "deal" ? 0 : 2,
          };
        })
        .sort(
          (a, b) =>
            a.rank - b.rank ||
            (a.due_on ?? "infinity").localeCompare(b.due_on ?? "infinity") ||
            a.source_kind.localeCompare(b.source_kind) ||
            a.id.localeCompare(b.id),
        );
      const offset = cursor ? Number(cursor.slice(cursorScope.length)) : 0;
      const items = source ? rows.filter((row) => row.beside_source === source) : rows.slice(offset, offset + 50);
      if (source && !items.length) return route.fulfill({ status: 404, json: { error: "not_found" } });
      return route.fulfill({
        json: {
          schema_version: "calendar-list.v1",
          as_of: asOf,
          items,
          next_cursor: !source && rows.length > offset + 50 ? `${cursorScope}${offset + 50}` : null,
        },
      });
    }
    const response = await page.request.fetch(`${server.origin}${pathname}${search}`, {
      method: request.method(),
      data: request.postData() ?? undefined,
      headers: { "content-type": "application/json" },
    });
    return route.fulfill({ response });
  });
  await page.goto(`${app}/calendar?view=month&d=${today}`);
  await expect(page.locator("#calAsOf")).toContainText("Updated");
  return {
    queries,
    crossMidnight: () => {
      asOf = "2026-10-21";
    },
  };
}

async function more(page: Page, count: number) {
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(page.locator("#calList li")).toHaveCount(count);
}

async function list(page: Page) {
  await page.getByRole("button", { name: "List", exact: true }).click({ timeout: 4_000 });
}

test("Calendar List critical dates", async (t) => {
  const outDir = temporaryDirectory("calendar-list-", t);
  await buildArtifact({ root, outDir, commit: "0".repeat(40) });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  async function newPage(t: TestContext, width = 1440, height = 900, theme = "dark") {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
    t.after(() => page.close());
    return { page, ...(await open(page, server, theme)) };
  }

  await t.test("time and deal groups, owner scope, typed pagination and Central rollover", async (t) => {
    const { page, queries, crossMidnight } = await newPage(t);
    await list(page);
    const rows = page.locator("#calList li");
    const headings = page.locator("#calList h3");
    await expect(rows).toHaveCount(45);
    await expect(headings).toHaveText(["Today", "This week"]);
    assert.deepEqual(
      queries.map((query) => query.get("cursor")),
      [null, "both:time:2026-10-20:50"],
    );
    await expect(page.getByText("Synthetic reminder")).toHaveCount(0);

    const scroller = page.locator("#calList");
    await scroller.evaluate((node) => {
      node.scrollTop = 400;
    });
    await more(page, 95);
    assert.equal(await scroller.evaluate((node) => node.scrollTop), 400);
    await more(page, 106);
    await expect(headings).toHaveText(["Today", "This week", "Later"]);

    await page.getByRole("button", { name: "By deal" }).click();
    await expect(rows).toHaveCount(45);
    await expect(headings).toHaveText(["Example renewal"]);
    await page.getByRole("button", { name: "Dell", exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Example deadline 106");
    assert.equal(queries.at(-1)?.get("owner"), "dell");
    assert.equal(queries.at(-1)?.get("group"), "deal");
    assert.equal(queries.at(-1)?.has("cursor"), false);

    await page.getByRole("button", { name: "Both", exact: true }).click();
    await page.getByRole("button", { name: "By time" }).click();
    await expect(headings).toHaveText(["Today", "This week"]);
    crossMidnight();
    await page.clock.setFixedTime(new Date("2026-10-21T05:00:00Z"));
    await page.getByRole("button", { name: "Show more" }).click();
    await expect(headings).toHaveText(["This week"]);
    await expect(rows).toHaveCount(45);
    assert.deepEqual(
      queries.slice(-3).map((query) => query.get("cursor")),
      ["both:time:2026-10-20:100", null, "both:time:2026-10-21:50"],
    );
    await more(page, 95);
    await page.getByRole("button", { name: "Refresh Calendar" }).click();
    await expect(rows).toHaveCount(45);
  });

  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    for (const theme of ["light", "dark"]) {
      await t.test(`${width}×${height} ${theme}: exact open beside returns focus and scroll`, async (t) => {
        const { page, queries } = await newPage(t, width, height, theme);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await list(page);
        await page.getByRole("button", { name: "By deal" }).click();
        await page.getByRole("button", { name: "Joe", exact: true }).click();
        await expect(page.locator("#calList li")).toHaveCount(45);
        await more(page, 95);
        const trigger = page.getByRole("button", { name: /^Example deadline 74\b/ });
        await trigger.scrollIntoViewIfNeeded();
        const y = () => trigger.evaluate((node) => node.getBoundingClientRect().y);
        const original = await y();
        await trigger.click();
        const panel = page.getByRole("dialog", { name: "Example renewal" });
        await expect(panel).toBeVisible();
        await expect(panel.getByText("Example deadline 74", { exact: true })).toBeVisible();
        assert.equal(new URL(page.url()).searchParams.get("beside-source"), `critical_date:${id(74)}`);
        assert.ok(
          queries.some((query) => query.get("source") === `critical_date:${id(74)}` && query.get("owner") === "joe"),
        );
        if (width === 1440)
          assert.ok(await panel.evaluate((node) => node.getBoundingClientRect().left > innerWidth / 2));
        else assert.ok(await panel.evaluate((node) => node.matches(":modal")));
        await page.keyboard.press("Escape");
        await expect(panel).toBeHidden();
        await expect(trigger).toBeFocused();
        assert.ok(Math.abs((await y()) - original) <= 1);
        await expect(page.getByRole("button", { name: "By deal" })).toHaveAttribute("aria-pressed", "true");
        await expect(page.getByRole("button", { name: "Joe", exact: true })).toHaveAttribute("aria-pressed", "true");

        await expect(page.getByText("Synthetic reminder")).toHaveCount(0);
      });
    }
  }

  await t.test("the exact source survives Back, Forward and reload under the same filter", async (t) => {
    const { page } = await newPage(t);
    await list(page);
    await page.getByRole("button", { name: "Joe", exact: true }).click();
    await expect(page.locator("#calList li")).toHaveCount(45);
    await more(page, 95);
    const row = page.getByRole("button", { name: /^Example deadline 74\b/ });
    await row.click();
    const panel = page.getByRole("dialog", { name: "Example renewal" });
    const source = panel.getByText("Example deadline 74", { exact: true });
    await expect(source).toBeVisible();
    const selected = new URL(page.url());

    await page.goBack();
    await expect(row).toBeFocused();
    await page.goForward();
    await expect(source).toBeVisible();
    await page.reload();
    await expect(source).toBeVisible();
    await expect(page.locator("#calList li")).toHaveCount(95);
    await panel.getByRole("button", { name: "Close record" }).click();
    await expect(row).toBeFocused();
    await expect(page.getByRole("button", { name: "Joe", exact: true })).toHaveAttribute("aria-pressed", "true");

    selected.searchParams.set("beside", `deal:${id(999)}`);
    await page.goto(selected.href);
    await expect(page.getByRole("dialog", { name: "Record unavailable" })).toBeVisible();
  });

  await t.test("remembers the List owner restored by browser history", async (t) => {
    const { page } = await newPage(t);
    const month = page.getByRole("button", { name: "Month", exact: true });
    const dell = page.getByRole("button", { name: "Dell", exact: true });
    const joe = page.getByRole("button", { name: "Joe", exact: true });

    await list(page);
    await dell.click();
    await expect(dell).toHaveAttribute("aria-pressed", "true");
    await month.click();
    await list(page);
    await joe.click();
    await expect(joe).toHaveAttribute("aria-pressed", "true");
    await month.click();

    for (let step = 0; step < 4; step++) await page.goBack();
    await expect(dell).toHaveAttribute("aria-pressed", "true");
    await page.goForward();
    await expect(month).toHaveAttribute("aria-pressed", "true");
    await list(page);
    assert.equal(new URL(page.url()).searchParams.get("owner"), "dell");
    await expect(dell).toHaveAttribute("aria-pressed", "true");
  });

  await t.test("keeps cleared List filters after jumping back to Month", async (t) => {
    const { page } = await newPage(t);
    const month = page.getByRole("button", { name: "Month", exact: true });
    const both = page.getByRole("button", { name: "Both", exact: true });
    const byTime = page.getByRole("button", { name: "By time" });

    await list(page);
    await page.getByRole("button", { name: "Dell", exact: true }).click();
    await page.getByRole("button", { name: "By deal" }).click();
    await month.click();
    await list(page);
    await both.click();
    await byTime.click();
    await expect(both).toHaveAttribute("aria-pressed", "true");
    await expect(byTime).toHaveAttribute("aria-pressed", "true");

    await page.evaluate(() => history.go(-3));
    await expect(month).toHaveAttribute("aria-pressed", "true");
    await list(page);
    const restored = new URL(page.url()).searchParams;
    assert.deepEqual([restored.get("owner"), restored.get("group")], ["both", "time"]);
    await expect(both).toHaveAttribute("aria-pressed", "true");
    await expect(byTime).toHaveAttribute("aria-pressed", "true");
  });

  await t.test(
    "distinct critical dates on one deal restore exactly and old reminder links are unavailable",
    async (t) => {
      const { page } = await newPage(t);
      let denySource: string | null = null;
      await page.route(`${app}${listPath}**`, async (route) => {
        const source = new URL(route.request().url()).searchParams.get("source");
        if (denySource && source === denySource) {
          return route.fulfill({ status: 404, json: { error: "not_found" } });
        }
        await route.fallback();
      });

      await list(page);
      await page.getByRole("button", { name: "By deal" }).click();
      await page.getByRole("button", { name: "Joe", exact: true }).click();
      await expect(page.locator("#calList li")).toHaveCount(45);

      const date1 = page.getByRole("button", { name: /^Example deadline 1\b/ });
      const date2 = page.getByRole("button", { name: /^Example deadline 2\b/ });
      const panel = page.getByRole("dialog", { name: "Example renewal" });

      await date1.click();
      await expect(panel.getByText("Example deadline 1", { exact: true })).toBeVisible();
      const date1Url = new URL(page.url());
      assert.equal(date1Url.searchParams.get("beside"), `deal:${deal}`);
      assert.equal(date1Url.searchParams.get("beside-source"), `critical_date:${id(1)}`);
      await panel.getByRole("button", { name: "Close record" }).click();
      await expect(date1).toBeFocused();

      await date2.click();
      await expect(panel.getByText("Example deadline 2", { exact: true })).toBeVisible();
      const date2Url = new URL(page.url());
      assert.equal(date2Url.searchParams.get("beside"), `deal:${deal}`);
      assert.equal(date2Url.searchParams.get("beside-source"), `critical_date:${id(2)}`);
      assert.notEqual(date2Url.href, date1Url.href);

      await page.reload();
      await expect(panel.getByText("Example deadline 2", { exact: true })).toBeVisible();
      await page.goBack();
      await expect(panel).toBeHidden();
      await expect(date2).toBeFocused();
      await page.goForward();
      await expect(panel.getByText("Example deadline 2", { exact: true })).toBeVisible();
      await panel.getByRole("button", { name: "Close record" }).click();
      await expect(date2).toBeFocused();

      denySource = `critical_date:${id(2)}`;
      await date2.click();
      const unavailablePanel = page.getByRole("dialog", { name: "Record unavailable" });
      await expect(unavailablePanel).toBeVisible();
      assert.equal(await unavailablePanel.getByText("Example deadline 2").count(), 0);
      assert.equal(await unavailablePanel.getByRole("button", { name: "Retry" }).count(), 0);
      await unavailablePanel.getByRole("button", { name: "Close record" }).click();
      await expect(unavailablePanel).toBeHidden();
      assert.equal(new URL(page.url()).searchParams.has("beside"), false);
      assert.equal(new URL(page.url()).searchParams.has("beside-source"), false);
      await expect(date2).toBeFocused();
      denySource = null;

      const crafted = new URL(page.url());
      crafted.searchParams.set("beside", `deal:${deal}`);
      crafted.searchParams.set("beside-source", `next_step:${id(200)}`);
      await page.goto(crafted.href);
      await expect(unavailablePanel).toBeVisible();
      await unavailablePanel.getByRole("button", { name: "Close record" }).click();
      await expect(unavailablePanel).toBeHidden();
      assert.equal(new URL(page.url()).searchParams.has("beside"), false);
    },
  );
});
