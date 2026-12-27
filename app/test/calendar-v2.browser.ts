import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { expect as baseExpect, type Page } from "@playwright/test";
import { buildArtifact } from "../scripts/artifact.ts";
import { createQaServer } from "../scripts/qa-fixture-server.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { calendarDates, calendarMeetings } from "../tests/fixtures/calendar-spatial.ts";
import { chromium, quietLiveSocket, WAIT_MS } from "./browser-harness.ts";

const expect = baseExpect.configure({ timeout: WAIT_MS });
const root = fileURLToPath(new URL("../", import.meta.url));
const app = "https://doctorcre-app-staging.joe-bookout-carr-us.workers.dev";
// January 2027 has six week rows; Jan 14 holds more than any cell shows.
const january = Array.from({ length: 5 }, (_, index) => ({
  id: `00000000-0000-4000-8000-0000000700${index}0`,
  kind: `Example January deadline ${index + 1}`,
  owner: "joe",
  deal_id: "00000000-0000-4000-8000-000000009000",
  deal_name: "Demo Harbor Dental",
  due_on: "2027-01-14",
  done: false,
}));
const longWord = "ExampleUninterruptedCalendarTitle";
const axeScript = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const meetings = {
  ...calendarMeetings,
  meetings: (Array.isArray(calendarMeetings.meetings) ? calendarMeetings.meetings : []).map((section) => {
    if (typeof section !== "object" || section === null || Array.isArray(section) || !Array.isArray(section.items))
      throw Error("Expected a fixture meeting section");
    return {
      ...section,
      items: section.items.map((item: unknown) =>
        typeof item === "object" && item !== null && "key" in item && item.key === "cal-7"
          ? { ...item, location: "  Example   Conference Room  " }
          : item,
      ),
    };
  }),
  tours: {
    state: "ready",
    reason: null,
    items: [
      {
        id: "example-tour",
        planned_on: "2026-12-10",
        deal_name: "Demo Harbor Dental",
        stop_count: 12,
        owner: "joe",
      },
    ],
  },
};
const dates = {
  ...calendarDates,
  critical_dates: [
    ...(Array.isArray(calendarDates.critical_dates) ? calendarDates.critical_dates : []),
    {
      ...january[0],
      id: "00000000-0000-4000-8000-0000000700090",
      kind: "Example site walk prep",
      due_on: "2026-12-08",
    },
    {
      ...january[0],
      id: "00000000-0000-4000-8000-0000000700080",
      kind: longWord,
      due_on: "2026-12-05",
    },
    ...january,
  ],
};

let seeds = 0;
async function openCalendar(
  page: Page,
  server: { origin: string },
  path: string,
  {
    criticalDates = dates,
    meetingPayload = meetings,
    now = "2026-12-03T18:00:00Z",
  }: { criticalDates?: unknown; meetingPayload?: unknown; now?: string } = {},
) {
  await page.clock.install({ time: new Date(now) });
  await quietLiveSocket(page);
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== app) return route.abort();
    if (url.pathname === "/api/engine/calendar/critical-dates") return route.fulfill({ json: criticalDates });
    if (url.pathname === "/api/engine/calendar/meetings") return route.fulfill({ json: meetingPayload });
    const response = await page.request.fetch(`${server.origin}${url.pathname}${url.search}`, {
      method: request.method(),
      data: request.postData() ?? undefined,
      headers: { "content-type": "application/json" },
    });
    if (!page.isClosed() && !page.context().isClosed()) await route.fulfill({ response });
  });
  await page.request.post(`${server.origin}/api/test/seed`, {
    data: { namespace: `calendar-v2-${++seeds}`, reset: true },
  });
  await page.goto(`${app}${path}`);
  await expect(page.locator("#calGrid")).toHaveAttribute("aria-busy", "false");
}

async function closeCalendar(page: Page) {
  try {
    if (!page.isClosed()) await page.unrouteAll({ behavior: "ignoreErrors" });
  } finally {
    await page.context().close();
  }
}

async function expectCalendarAccessible(page: Page, scope: string) {
  await page.route("**/__axe.js{,?v=*}", (route) => route.fulfill({ path: axeScript, contentType: "text/javascript" }));
  await page.addScriptTag({ url: `${app}/__axe.js` });
  const violations = await page.evaluate(async (scope) => {
    const axe: unknown = Reflect.get(window, "axe");
    if (typeof axe !== "object" || axe === null || !("run" in axe) || typeof axe.run !== "function")
      throw Error("axe unavailable");
    const result: { violations: { id: string; nodes: { target: string[] }[] }[] } = await axe.run(scope, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] },
    });
    return result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) }));
  }, scope);
  assert.deepEqual(violations, []);
}

const cellOf = (page: Page, day: string) => page.locator(`#calGrid .cal-day[data-day="${day}"]`);

/** What a day cell shows: whole chips, the folded count, and anything cut off. */
const cellReading = (page: Page, day: string) =>
  cellOf(page, day).evaluate((cell) => {
    const box = cell.getBoundingClientRect();
    const chips = [...cell.querySelectorAll(".cal-chip")];
    return {
      chips: chips.length,
      more: Number(cell.querySelector(".cal-more")?.textContent?.match(/^(\d+) more$/)?.[1] ?? 0),
      clipped: chips.filter((chip) => chip.getBoundingClientRect().bottom > box.bottom).length,
    };
  });

const pageFits = (page: Page) =>
  page.evaluate(() => ({
    width: document.documentElement.scrollWidth <= innerWidth,
    height: document.documentElement.scrollHeight <= innerHeight,
  }));

test("Calendar v2: month, week, pane and phone list", async (t) => {
  const outDir = await temporaryDirectory("calendar-v2-");
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root, outDir, commit: "0".repeat(40) });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  await t.test("The cross-year Calendar week clears Search on narrow phones", async (t) => {
    for (const theme of ["light", "dark"] as const) {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      t.after(() => closeCalendar(page));
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await openCalendar(page, server, "/calendar?view=week&d=2026-12-27");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const period = page.locator(".cal-period");
      await expect(period).toHaveText("Dec 27, 2026 – Jan 2, 2027");
      await expect(page.locator(".app-shell-search")).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      for (const [width, height] of [
        [390, 844],
        [375, 812],
        [360, 800],
      ] as const) {
        await page.setViewportSize({ width, height });
        const fit = await period.evaluate((label) => {
          const search = document.querySelector(".app-shell-search");
          const header = label.closest("#appTopbar");
          if (!search || !header) throw Error("Missing Calendar header or Search");
          const text = document.createRange();
          text.selectNodeContents(label);
          return {
            overlap:
              Math.max(label.getBoundingClientRect().right, text.getBoundingClientRect().right) -
              search.getBoundingClientRect().left,
            fitsHeight: text.getBoundingClientRect().bottom <= header.getBoundingClientRect().bottom,
            overflow: document.documentElement.scrollWidth - innerWidth,
          };
        });
        const report = `${width}×${height} ${theme}: ${JSON.stringify(fit)}`;
        assert.ok(fit.overlap <= 0, report);
        assert.ok(fit.fitsHeight, report);
        assert.equal(fit.overflow, 0, report);
      }
    }
  });

  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const)
    await t.test(`critical dates show their notes and status in Month, List and details at ${width}px`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
      t.after(() => closeCalendar(page));
      const note = "Confirm the suite measurements.";
      const proposed = {
        ...january[0],
        kind: "Other",
        status: "proposed",
        note,
        due_on: "2026-12-08",
      };
      const confirmed = {
        ...january[1],
        kind: "Lease expiration",
        status: "confirmed",
        due_on: "2026-12-08",
      };
      await openCalendar(page, server, "/calendar?view=month&d=2026-12-08", {
        criticalDates: { ...dates, critical_dates: [proposed, confirmed] },
      });
      await cellOf(page, proposed.due_on).getByRole("button").click();
      const details = page.locator("#dayPanel");
      await expect(details.getByRole("heading", { name: "Key date" })).toBeVisible();
      await expect(details.getByText(note, { exact: true })).toBeVisible();
      await expect(details.getByText("Proposed", { exact: true })).toBeVisible();
      await expect(details.getByText("Confirmed", { exact: true })).toBeVisible();
      if (width === 390) await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "List", exact: true }).click();
      const row = page.locator(".cal-agenda-row").filter({ hasText: "Key date" });
      await expect(row.getByText(note, { exact: true })).toBeVisible();
      await expect(row.getByText("Proposed", { exact: true })).toBeVisible();
      await row.click();
      await expect(details.getByText(note, { exact: true })).toBeVisible();
      await expect(details.getByText("Proposed", { exact: true })).toBeVisible();
    });

  for (const [width, height, anchor, busy, chips] of [
    [1440, 900, "2026-12-03", "2026-12-03", 3],
    [1280, 640, "2026-12-03", "2026-12-03", 3],
    [1280, 640, "2027-01-14", "2027-01-14", 2],
  ] as const)
    await t.test(
      `${width}x${height} ${anchor.slice(0, 7)} fills the sheet with whole chips and no page scroll`,
      async () => {
        const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
        try {
          await openCalendar(page, server, `/calendar?view=month&d=${anchor}`);
          await expect(page.locator("#calPaneHost .v2-pane")).toBeVisible();
          const total = (await cellOf(page, busy).locator(".cal-day-open").getAttribute("aria-label"))?.match(
            /(\d+) events/,
          )?.[1];
          await expect.poll(() => cellReading(page, busy)).toEqual({ chips, more: Number(total) - chips, clipped: 0 });
          assert.deepEqual(await pageFits(page), { width: true, height: true });
          if (anchor === "2026-12-03") {
            const label = cellOf(page, "2026-12-05").locator(".cal-chip-label");
            await expect(label).toContainText(longWord);
            assert.deepEqual(
              await label.evaluate((node) => {
                const { whiteSpace, textOverflow } = getComputedStyle(node);
                return { whiteSpace, textOverflow, clipped: node.scrollWidth > node.clientWidth };
              }),
              { whiteSpace: "nowrap", textOverflow: "ellipsis", clipped: true },
            );
          }
        } finally {
          await closeCalendar(page);
        }
      },
    );

  await t.test("1280x640 and 1440x900 keep every month chip one line, time first", async (t) => {
    for (const { width, height } of [
      { width: 1280, height: 640 },
      { width: 1440, height: 900 },
    ]) {
      for (const theme of ["light", "dark"] as const) {
        await t.test(`${width}x${height} ${theme}`, async (t) => {
          const page = await browser.newPage({
            viewport: { width, height },
            colorScheme: theme,
            reducedMotion: "reduce",
          });
          t.after(() => closeCalendar(page));
          await page.addInitScript((theme) => {
            localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
          }, theme);
          await openCalendar(page, server, "/calendar?view=month&d=2026-12-03");
          const chip = cellOf(page, "2026-12-03").locator(".cal-chip").first();
          await expect(chip.locator(".cal-glyph + .cal-chip-time")).toHaveText("9a");
          await expect(chip.locator(".cal-chip-time")).toBeVisible();
          await expect(chip).toHaveAttribute("title", "9a Example pipeline review");
          await expect(page.locator("#calGrid [data-lines]")).toHaveCount(0);
          const chips = await page.locator("#calGrid .cal-chip").evaluateAll((nodes) =>
            nodes.map((node) => {
              const { borderTopWidth, borderRightWidth, borderBottomWidth, borderLeftWidth, boxShadow } =
                getComputedStyle(node);
              const box = node.getBoundingClientRect();
              const day = node.closest(".cal-day-open")?.getBoundingClientRect();
              const label = node.querySelector(".cal-chip-label");
              if (!day || !label) throw Error("Expected a chip inside a day with a title");
              return {
                height: box.height,
                clipped: box.bottom > day.bottom || box.right > day.right,
                whiteSpace: getComputedStyle(label).whiteSpace,
                borders: new Set([borderTopWidth, borderRightWidth, borderBottomWidth, borderLeftWidth]).size,
                shadow: boxShadow,
              };
            }),
          );
          assert.ok(chips.length > 0);
          for (const { height, clipped, whiteSpace, borders, shadow } of chips) {
            assert.ok(Math.abs(height - 22) <= 0.5, `chip is ${height}px tall`);
            assert.equal(clipped, false);
            assert.equal(whiteSpace, "nowrap");
            assert.equal(borders, 1);
            assert.ok(shadow === "none" || /0px 0px 0px .* inset$/.test(shadow), shadow);
          }
          const tour = cellOf(page, "2026-12-10").locator('.cal-chip[data-kind="tour"] .cal-chip-label');
          await expect(tour).toHaveText("12 stops");
          await expect(tour).toHaveCSS("text-overflow", "ellipsis");

          const period = page.locator("#calPeriod");
          const titleSize = await period.evaluate((node) =>
            getComputedStyle(node).getPropertyValue("--font-size-title").trim(),
          );
          await expect(period).toHaveCSS("font-size", titleSize);
          await expect(period).toHaveCSS("font-weight", "600");
          const offset = await page
            .locator(".cal-weekday")
            .first()
            .evaluate((header) => {
              const range = document.createRange();
              range.selectNodeContents(header);
              const band = document.querySelector(".cal-band");
              if (!band) throw Error("Expected a Calendar band");
              return Math.abs(range.getBoundingClientRect().left - band.getBoundingClientRect().left);
            });
          assert.ok(offset <= 1, `weekday text is ${offset}px from the band edge`);
          const more = cellOf(page, "2026-12-03").locator(".cal-more");
          assert.equal(await more.evaluate((node) => getComputedStyle(node, "::before").content), '"+"');
        });
      }
    }
  });

  for (const theme of ["light", "dark"] as const)
    await t.test(`the chosen day is lifted a step from its neighbours (${theme})`, async (t) => {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      t.after(() => closeCalendar(page));
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await openCalendar(page, server, "/calendar?view=month&d=2026-12-03&day=2026-12-22");
      const chosen = cellOf(page, "2026-12-22").locator(".cal-day-open");
      await expect(chosen).toHaveClass(/is-selected/);
      const ratio = await chosen.evaluate((button) => {
        const cell = button.closest(".cal-day");
        const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d");
        const neighbor = cell?.previousElementSibling;
        if (!cell || !neighbor || !context) throw Error("Expected adjacent day cells and a canvas context");
        const paint = (...colors: string[]) => {
          for (const color of colors) {
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
          }
          const [r = 0, g = 0, b = 0] = Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3), (value) => {
            const channel = value / 255;
            return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const ground = getComputedStyle(neighbor).backgroundColor;
        const [base, selected] = [
          paint(ground),
          paint(ground, getComputedStyle(cell).backgroundColor, getComputedStyle(button).backgroundColor),
        ];
        return (Math.max(base, selected) + 0.05) / (Math.min(base, selected) + 0.05);
      });
      assert.ok(ratio >= 1.05, `chosen-day lift is ${ratio.toFixed(3)}:1`);
      assert.equal(await chosen.evaluate((button) => getComputedStyle(button).backgroundImage), "none");
      assert.equal(await cellOf(page, "2026-12-22").evaluate((cell) => getComputedStyle(cell).outlineStyle), "none");
      assert.notEqual(
        await chosen.locator(".cal-day-num").evaluate((node) => getComputedStyle(node).boxShadow),
        "none",
      );
    });

  await t.test("a day is chosen with a ring, read in full in the pane, and today wears the orange circle", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    try {
      await openCalendar(page, server, "/calendar?view=month&d=2026-12-03");
      await expect(page.locator("#calPeriod")).toHaveText("December 2026");
      await expect(page.locator("#calCount")).toHaveText(/^\d+ events$/);
      const todayNumber = cellOf(page, "2026-12-03").locator('.cal-day-num[data-today="true"]');
      await expect(todayNumber).toHaveText("3");
      await expect(todayNumber).not.toHaveCSS("box-shadow", "none");
      await expect(page.locator("#calPaneHost .cal-day-next")).toHaveCount(0);
      await expect(page.locator("#calNewMeeting")).toHaveClass(/v2-btn--secondary/);

      await cellOf(page, "2026-12-22").locator(".cal-day-open").click();
      await expect(page).toHaveURL(/day=2026-12-22/);
      await expect(cellOf(page, "2026-12-22").locator(".cal-day-open")).toHaveClass(/is-selected/);
      const pane = page.locator("#calPaneHost #dayPanel");
      await expect(pane.locator(".v2-pane-title")).toHaveText("Tue, Dec 22, 2026");
      await expect(pane.getByRole("heading", { name: "Example vendor call" })).toBeVisible();
      await expect(pane.getByText("Meeting · Dell · Example Conference Room")).toBeVisible();
      await expect(pane.getByRole("link", { name: "Example Vision Center" }).first()).toHaveAttribute(
        "href",
        /^\/deals\?deal=/,
      );
      await expect(pane.getByRole("button", { name: "Add critical date" })).toBeVisible();
      await expect(pane.getByRole("group", { name: "Record view" })).toHaveCount(0);
      const ask = pane.getByRole("form", { name: "Ask Doc" });
      await expect(ask.getByRole("button", { name: "Prep me for Tuesday's meetings" })).toBeVisible();
      const [details, askBox] = await Promise.all([pane.locator(".v2-pane-body").boundingBox(), ask.boundingBox()]);
      assert.ok(details && askBox && askBox.y >= details.y + details.height - 1, "Ask Doc sits under the day");
      const [addDate, composer] = await Promise.all([
        pane.locator("#calAddDate").boundingBox(),
        ask.locator(".cal-ask-doc-box").boundingBox(),
      ]);
      assert.ok(addDate && composer && Math.abs(addDate.x - composer.x) <= 0.5, "the action and field align");
      assert.match((await pane.locator("#calAddDate").getAttribute("class")) ?? "", /v2-btn--secondary/);
      await expect(ask.getByRole("button", { name: "Ask", exact: true })).toBeDisabled();
      await expect(page.getByRole("link", { name: "New meeting" })).toHaveCount(1);
      await expect(page.locator("#calNewMeeting")).toHaveAttribute("href", /startdt=2026-12-22T09%3A00%3A00/);

      await page.keyboard.press("ArrowRight");
      await expect(page).toHaveURL(/day=2026-12-23/);
      await expect(page.locator("#calPaneHost .v2-pane-title")).toHaveText("Wed, Dec 23, 2026");

      const nextAsk = page.locator("#calPaneHost").getByRole("form", { name: "Ask Doc" });
      const suggestion = nextAsk.locator(".cal-ask-doc-suggestion");
      await expect(suggestion).toHaveText("What needs to happen before these dates?");
      await suggestion.click();
      const question = nextAsk.getByRole("textbox", { name: "Ask Doc" });
      await expect(question).toHaveValue("What needs to happen before these dates?");
      await expect(question).toBeFocused();
      await page.locator("#calRefresh").click();
      await expect(page.locator("#calPaneHost").getByRole("textbox", { name: "Ask Doc" })).toHaveValue(
        "What needs to happen before these dates?",
      );

      await page.getByRole("button", { name: "Close day" }).click();
      await expect(page.locator("#calPaneHost")).toBeHidden();
      await expect(page.locator("#calPaneToggle")).toHaveAttribute("aria-expanded", "false");
      await page.locator("#calPaneToggle").click();
      await expect(page.locator("#calPaneHost .v2-pane-title")).toHaveText("Wed, Dec 23, 2026");
    } finally {
      await closeCalendar(page);
    }
  });

  for (const theme of ["light", "dark"] as const)
    await t.test(`Coming up lets a quiet docked day jump to a later event (${theme})`, async (t) => {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      t.after(() => closeCalendar(page));
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await openCalendar(page, server, "/calendar?view=month&d=2026-12-03&day=2026-12-21");
      const pane = page.locator("#calPaneHost #dayPanel");
      await expect(pane.locator(".cal-day-entries > li")).toHaveCount(1);
      const time = pane.locator(".cal-agenda-time");
      const { color, ink } = await time.evaluate((node) => {
        const style = getComputedStyle(node);
        return { color: style.color, ink: style.getPropertyValue("--fg-2").trim() };
      });
      assert.equal(
        color,
        await page.evaluate((ink) => {
          const probe = document.createElement("span");
          probe.style.color = ink;
          document.body.append(probe);
          const resolved = getComputedStyle(probe).color;
          probe.remove();
          return resolved;
        }, ink),
      );
      const next = pane.getByRole("region", { name: "Coming up" });
      const rows = next.getByRole("button");
      await expect(rows).toHaveCount(3);
      await expect(rows.first().locator(".cal-day-next-when")).toHaveText("Dec 22 1:00 PM");
      await expect(rows.first().locator(".cal-day-next-title")).toHaveText("Example vendor call");
      await expectCalendarAccessible(page, "#calPaneHost");
      await rows.first().click();
      await expect(page).toHaveURL(/day=2026-12-22/);
      await expect(pane.locator(".v2-pane-title")).toHaveText("Tue, Dec 22, 2026");
      await expect(next).toHaveCount(0);
    });

  for (const view of ["month", "week", "list"])
    await t.test(`Coming up moves keyboard focus to the selected date in ${view}`, async (t) => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      t.after(() => closeCalendar(page));
      await openCalendar(page, server, `/calendar?view=${view}&d=2026-12-21&day=2026-12-21`);
      await page.locator("#calPaneHost .cal-day-next-row").first().press("Enter");
      const dates = view === "list" ? "#calStrip" : "#calGrid";
      await expect(page.locator(`${dates} [data-select-day="2026-12-22"]`)).toBeFocused();
    });

  await t.test("Coming up shows later meetings even when critical dates are empty", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    t.after(() => closeCalendar(page));
    await openCalendar(page, server, "/calendar?view=month&d=2026-12-03&day=2026-12-21", {
      criticalDates: { ...dates, critical_dates: [] },
    });
    const next = page.locator("#calPaneHost #dayPanel").getByRole("region", { name: "Coming up" });
    await expect(next.getByRole("button")).toHaveCount(1);
    await expect(next.getByRole("button").first().locator(".cal-day-next-title")).toHaveText("Example vendor call");
  });

  await t.test("Coming up omits a critical date seven years after the chosen day", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 640 }, reducedMotion: "reduce" });
    t.after(() => closeCalendar(page));
    await openCalendar(page, server, "/calendar?view=month&d=2026-12-03&day=2026-12-03&kind=date", {
      criticalDates: { ...dates, critical_dates: [{ ...january[0], due_on: "2033-12-03", kind: "Example lease end" }] },
    });
    const pane = page.locator("#calPaneHost #dayPanel");
    await expect(pane.getByText("Nothing scheduled", { exact: false })).toBeVisible();
    await expect(pane.getByRole("region", { name: "Coming up" })).toHaveCount(0, { timeout: 2000 });
  });

  await t.test("Coming up names the deal on a nearby critical date and wraps its title", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 640 }, reducedMotion: "reduce" });
    t.after(() => closeCalendar(page));
    const dealName = `Example ${longWord} Dental Center Lease`;
    const label = "Option notice deadline";
    const namedLabel = `Inspection for ${dealName}`;
    await openCalendar(page, server, "/calendar?view=month&d=2026-12-03&day=2026-12-03&kind=date", {
      criticalDates: {
        ...dates,
        critical_dates: [
          { ...january[0], kind: label, deal_name: dealName },
          { ...january[1], kind: namedLabel, deal_name: dealName, due_on: "2027-01-15" },
        ],
      },
    });
    const next = page.locator("#calPaneHost #dayPanel").getByRole("region", { name: "Coming up" });
    const titles = next.locator(".cal-day-next-title");
    await expect(titles).toHaveText([`${label} · ${dealName}`, namedLabel], { timeout: 2000 });
    assert.deepEqual(
      await titles.first().evaluate((title) => {
        const range = document.createRange();
        range.selectNodeContents(title);
        return {
          whiteSpace: getComputedStyle(title).whiteSpace,
          wraps: range.getClientRects().length > 1,
          titleOverflow: title.scrollWidth - title.clientWidth,
          pageOverflow: document.documentElement.scrollWidth - innerWidth,
        };
      }),
      { whiteSpace: "normal", wraps: true, titleOverflow: 0, pageOverflow: 0 },
    );
  });

  await t.test("the docked pane reveals a different day and respects reduced motion", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference" });
    t.after(() => closeCalendar(page));
    await openCalendar(page, server, "/calendar?view=month&d=2026-12-03");
    const day = (date: string) =>
      cellOf(page, date)
        .locator(".cal-day-open")
        .evaluate((button: HTMLButtonElement) => {
          button.click();
          return document
            .querySelector("#dayPanel")
            ?.getAnimations({ subtree: true })
            .map((animation) => animation.effect?.getTiming().duration);
        });
    assert.deepEqual(await day("2026-12-03"), []);
    assert.deepEqual(await day("2026-12-22"), [140, 140]);
    assert.deepEqual(await day("2026-12-22"), []);
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.deepEqual(await day("2026-12-23"), []);
  });

  await t.test("light mode distinguishes adjacent months and keeps their day numbers readable", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
    t.after(() => closeCalendar(page));
    await page.addInitScript(() =>
      localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: "light" })),
    );
    await openCalendar(page, server, "/calendar?view=month&d=2026-12-03");
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    const days = page.locator('.cal-day[data-out-month="true"] .cal-day-num');
    assert.ok(await days.count());
    for (const { contrast, surfaceContrast } of await days.evaluateAll((numbers) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d");
      if (!context) throw Error("Cannot read colors without a canvas context");
      const luminance = (color: string) => {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        const [r = 0, g = 0, b = 0] = Array.from(context.getImageData(0, 0, 1, 1).data, (byte) => {
          const channel = byte / 255;
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const inMonth = document.querySelector('.cal-day[data-out-month="false"][aria-selected="false"]');
      if (!inMonth) throw Error("Expected an unselected day in the month");
      const inMonthSurface = luminance(getComputedStyle(inMonth).backgroundColor);
      return numbers.map((number) => {
        const day = number.closest(".cal-day");
        if (!day) throw Error("The date needs a day cell");
        const background = getComputedStyle(day).backgroundColor;
        const surface = luminance(background);
        const ink = luminance(getComputedStyle(number).color);
        return {
          surfaceContrast: (inMonthSurface + 0.05) / (surface + 0.05),
          contrast: (Math.max(surface, ink) + 0.05) / (Math.min(surface, ink) + 0.05),
        };
      });
    })) {
      assert.ok(surfaceContrast >= 1.05, `adjacent-month surface contrast is ${surfaceContrast.toFixed(3)}:1`);
      assert.ok(contrast >= 4.5, `day number contrast is ${contrast.toFixed(2)}:1`);
    }
  });

  await t.test("compact List shows five day groups and all three upcoming events without scrolling", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 640 }, reducedMotion: "reduce" });
    t.after(() => closeCalendar(page));
    const items = [
      ["07T16:00", "Example vision clinic intro", "Teams"],
      ["08T15:00", "Example medical plaza site walk prep", "1400 Example Parkway"],
      ["08T21:00", "Example dental group lease markup", "Teams"],
      ["09T17:00", "Example renewal terms call", "Phone"],
      ["10T19:00", "Example surgical practice tour", "4200 Example Boulevard"],
      ["11T16:30", "Example family practice signing check", "Zoom"],
    ].map(([time, title, location], index) => ({
      key: `compact-${index}`,
      start: `2026-12-${time}:00Z`,
      title,
      location,
    }));
    await openCalendar(page, server, "/calendar?view=list&d=2026-12-08", {
      criticalDates: { ...dates, critical_dates: [] },
      meetingPayload: {
        ...meetings,
        meetings: [{ ...meetings.meetings[0], items }],
        tours: { state: "empty", items: [] },
      },
      now: "2026-12-08T18:00:00Z",
    });

    const agenda = page.getByRole("region", { name: "Agenda" });
    const headings = agenda.getByRole("heading");
    const events = agenda.getByRole("button");
    await expect(headings).toHaveCount(5);
    await expect(events).toHaveCount(6);
    await expect(headings.last()).toHaveText("Fri, Dec 11");
    await expect(events.last()).toBeInViewport({ ratio: 1, timeout: 2000 });

    const pane = page.locator("#calPaneHost");
    const upcoming = pane.getByRole("region", { name: "Coming up" }).getByRole("button");
    await expect(upcoming).toHaveCount(3);
    await expect(upcoming.last()).toBeInViewport({ ratio: 1, timeout: 2000 });
    await expect(headings.nth(1)).toHaveText("Tue, Dec 8 · Today");

    const meta = pane.locator(".cal-day-entry .v2-row-meta").first();
    const { lines, glyphOffset } = await meta.evaluate((row) => {
      const text = row.querySelector("span:last-child");
      const mark = row.querySelector(".cal-glyph");
      if (!text || !mark) throw Error("Expected event metadata and its glyph");
      const lineHeight = Number.parseFloat(getComputedStyle(text).lineHeight);
      const textBox = text.getBoundingClientRect();
      const glyphBox = mark.getBoundingClientRect();
      return {
        lines: textBox.height / lineHeight,
        glyphOffset: glyphBox.top + glyphBox.height / 2 - textBox.top - lineHeight / 2,
      };
    });
    assert.ok(lines >= 2, "the fixture wraps event metadata");
    assert.ok(Math.abs(glyphOffset) <= 1, `the glyph is ${glyphOffset}px from the first line's center`);

    const title = pane.getByRole("heading", { level: 2 });
    await expect(title).toHaveText("Tue, Dec 8, 2026");
    await expect(pane.getByText("2 events · Today", { exact: true })).toBeVisible();
    const top = await title.evaluate((node) => node.getBoundingClientRect().top);
    await page.locator('#calStrip [data-select-day="2026-12-09"]').click();
    await expect(title).toHaveText("Wed, Dec 9, 2026");
    await expect(pane.getByText("1 event", { exact: true })).toBeVisible();
    assert.equal(await title.evaluate((node) => node.getBoundingClientRect().top), top);
  });

  await t.test("Doc follows a selected deadline and releases its deal on Today or close", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    t.after(() => closeCalendar(page));
    await openCalendar(page, server, "/calendar?view=list&d=2026-12-08");
    const deal = { deal_id: "00000000-0000-4000-8000-000000009000", name: "Demo Harbor Dental" };
    await page.route("**/mcp", (route) => {
      const call = route.request().postDataJSON();
      if (call.params.name !== "get-deal-room") return route.fallback();
      assert.equal(call.params.arguments.deal, deal.deal_id);
      return route.fulfill({
        json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(deal) }] } },
      });
    });
    const event = page.locator(".cal-agenda-row", { hasText: "Example site walk prep" });
    const companion = page.locator("#docCompanion");
    const full = companion.getByRole("link", { name: "Open full Ask Doc" });
    for (const leave of [page.getByRole("button", { name: "Close day" }), page.locator("#calToday")]) {
      await event.click();
      await page.keyboard.press("Alt+j");
      await expect(full).toHaveAttribute("href", `/doc-chats?deal=${deal.deal_id}`);
      await page.keyboard.press("Escape");
      await expect(companion).toBeHidden();
      await leave.click();
      await page.keyboard.press("Alt+j");
      await expect(full).toHaveAttribute("href", "/doc-chats");
      await page.keyboard.press("Escape");
      await expect(companion).toBeHidden();
    }
  });

  await t.test("owner scope and kind filters narrow every view and live in the address", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    try {
      await openCalendar(page, server, "/calendar?view=week&d=2026-12-03");
      const day = cellOf(page, "2026-12-03");
      await expect(day.locator(".cal-chip", { hasText: "Example architect review" })).toBeVisible();
      for (const segment of [
        page.locator('#calViewSwitch [data-view="list"]'),
        page.locator('#calOwner [data-owner="joe"]'),
      ]) {
        await expect(segment).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        const hover = await segment.evaluate((node) => {
          const color = document.createElement("span").style;
          color.backgroundColor = getComputedStyle(node).getPropertyValue("--hover");
          return color.backgroundColor;
        });
        await segment.hover();
        await expect(segment).toHaveCSS("background-color", hover);
      }
      await page.locator("#calOwner").getByRole("button", { name: "Joe" }).click();
      await expect(page).toHaveURL(/owner=joe/);
      await expect(day.locator(".cal-chip", { hasText: "Example architect review" })).toHaveCount(0);

      await page.locator("#calFilter").click();
      await page.getByRole("menuitemcheckbox", { name: "Meetings" }).click();
      await expect(page).toHaveURL(/kind=meeting/);
      await page.keyboard.press("Escape");
      await expect(day.locator('.cal-chip[data-kind="date"]')).toHaveCount(0);
      await expect(day.locator('.cal-chip[data-kind="meeting"]')).toHaveCount(3);
      await page.getByRole("button", { name: "Remove filter: Meetings" }).click();
      await expect(page).not.toHaveURL(/kind=/);
      await expect(day.locator('.cal-chip[data-kind="date"]').first()).toBeVisible();
    } finally {
      await closeCalendar(page);
    }
  });

  await t.test("Week is a seven-column calendar that shows a busy day whole", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    try {
      await openCalendar(page, server, "/calendar?view=week&d=2026-12-03");
      await expect(page.locator("#calPeriod")).toHaveText("Nov 29 – Dec 5, 2026");
      await expect(page.locator("#calGrid .cal-day[data-out-month='false']")).toHaveCount(7);
      const total = Number(
        (await cellOf(page, "2026-12-03").locator(".cal-day-open").getAttribute("aria-label"))?.match(
          /(\d+) events/,
        )?.[1],
      );
      await expect.poll(() => cellReading(page, "2026-12-03")).toEqual({ chips: total, more: 0, clipped: 0 });
      assert.deepEqual(await pageFits(page), { width: true, height: true });
    } finally {
      await closeCalendar(page);
    }
  });

  for (const width of [320, 390, 1440]) {
    await t.test(`List focuses the clicked day and returns to the full week at ${width}px`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width < 400 });
      t.after(() => closeCalendar(page));
      await openCalendar(page, server, "/calendar?view=list&d=2026-12-08");
      const agenda = page.locator("#calAgenda");
      const tuesday = agenda.locator('[data-day="2026-12-08"].cal-agenda-group');
      const thursday = agenda.locator('[data-day="2026-12-10"].cal-agenda-group');
      const day = page.locator('#calStrip [data-select-day="2026-12-08"]');
      await expect(tuesday).toContainText("Example site walk prep");
      await expect(thursday).toContainText("12 stops");
      await day.click();
      await expect(day).toHaveAttribute("aria-pressed", "true");
      await expect(tuesday).toContainText("Example site walk prep");
      await expect(thursday).toHaveCount(0);
      const fullWeek = page.getByRole("button", { name: "Full week" });
      await fullWeek.press("Enter");
      await expect(day).toBeFocused();
      await expect(day).toHaveAttribute("aria-pressed", "false");
      await expect(thursday).toContainText("12 stops");
    });
  }

  for (const [width, height] of [
    [820, 1180],
    [728, 900],
    [390, 844],
  ] as const) {
    for (const theme of ["light", "dark"] as const) {
      await t.test(`Week keeps hour labels visible when scrolling to today at ${width}px in ${theme}`, async (t) => {
        const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, reducedMotion: "reduce" });
        t.after(() => closeCalendar(page));
        await page.addInitScript(
          (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
          theme,
        );
        await openCalendar(page, server, "/calendar?view=week", { now: "2026-12-04T18:00:00Z" });
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        const grid = page.locator("#calGrid");
        const rail = grid.getByRole("rowheader", { name: "7 AM to 7 PM Central" });
        const hour = rail.getByText("9 AM", { exact: true });
        const today = cellOf(page, "2026-12-04");
        const [frame, railBox, labels, selected] = await Promise.all([
          grid.boundingBox(),
          rail.boundingBox(),
          hour.boundingBox(),
          today.boundingBox(),
        ]);
        assert.ok(frame && railBox && labels && selected);
        assert.ok(await grid.evaluate((node) => node.scrollLeft > 0), "Week scrolled horizontally to today");
        assert.ok(selected.x >= frame.x && selected.x + selected.width <= frame.x + frame.width, "today is in view");
        assert.ok(railBox.x >= frame.x && railBox.x <= frame.x + 1, `hour rail is pinned at x=${railBox.x}`);
        assert.ok(labels.x >= frame.x && labels.x + labels.width <= width, `hour labels are in view at x=${labels.x}`);
        assert.ok(
          await hour.evaluate((node) => {
            const { left, top, width, height } = node.getBoundingClientRect();
            return document.elementFromPoint(left + width / 2, top + height / 2) === node;
          }),
          "hour labels are painted above the day columns",
        );
        assert.equal((await pageFits(page)).width, true, "Week fits the viewport horizontally");
      });
    }
  }

  await t.test("short phone Week and List meet the bottom navigation", async (t) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    t.after(() => closeCalendar(page));
    await openCalendar(page, server, "/calendar?view=week&d=2026-12-22", {
      criticalDates: { ...dates, critical_dates: [] },
    });
    for (const view of ["week", "list"]) {
      const button = page.locator(`#calViewSwitch [data-view="${view}"]`);
      await button.click();
      await expect(button).toHaveAttribute("aria-pressed", "true");
      const gap = await page.locator("#appSheet").evaluate((sheet) => {
        const nav = document.querySelector(".app-phone-navigation");
        if (!nav) throw Error("Expected phone navigation");
        return nav.getBoundingClientRect().top - sheet.getBoundingClientRect().bottom;
      });
      assert.ok(Math.abs(gap) <= 1, `${view} leaves ${gap}px between the sheet and navigation`);
    }
  });

  for (const theme of ["dark", "light"] as const)
    await t.test(
      `a phone opens on List: a week strip over the agenda, and a tap opens the sheet (${theme})`,
      async () => {
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
          colorScheme: theme,
          reducedMotion: "reduce",
        });
        const page = await context.newPage();
        try {
          await page.addInitScript(
            (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
            theme,
          );
          await openCalendar(page, server, "/calendar?d=2026-12-03");
          const list = page.locator("#calViewSwitch [data-view='list']");
          await expect(list).toHaveAttribute("aria-pressed", "true");
          const [selected, tools] = await Promise.all([
            list.boundingBox(),
            page.locator("#appToolsSlot").boundingBox(),
          ]);
          assert.ok(
            selected && tools && selected.y >= tools.y && selected.y + selected.height <= tools.y + tools.height,
            JSON.stringify({ selected, tools }),
          );
          const strip = page.locator("#calStrip .cal-strip-day");
          await expect(strip).toHaveCount(7);
          for (const box of await strip.evaluateAll((days) => days.map((day) => day.getBoundingClientRect())))
            assert.ok(box.width >= 44 && box.height >= 44, `a strip day is a 44px target: ${JSON.stringify(box)}`);
          await expect(page.locator('#calStrip .cal-day-num[data-today="true"]')).toHaveText("3");

          const today = page.locator("#calToday");
          await expect(today).toHaveText("Today");
          await expect(today).toHaveAccessibleName("Today");
          assert.equal(await today.locator(".v2-icon").count(), 0, "Today uses a visible word");
          const todayFit = await today.evaluate((button) => {
            const range = document.createRange();
            range.selectNodeContents(button);
            const text = range.getBoundingClientRect();
            const box = button.getBoundingClientRect();
            return {
              width: box.width,
              height: box.height,
              inside: text.width > 0 && text.left >= box.left && text.right <= box.right,
              size: getComputedStyle(button).fontSize,
            };
          });
          assert.equal(todayFit.width, 44);
          assert.ok(todayFit.height >= 44 && todayFit.inside, JSON.stringify(todayFit));
          assert.equal(todayFit.size, "13px");

          const longTitle = page.locator(".cal-agenda-row", {
            hasText: "Example lender call about the harbor refinance",
          });
          const geometry = await longTitle.evaluate((row) => {
            const title = row.querySelector(".v2-row-title");
            const time = row.querySelector(".cal-agenda-time");
            if (!title?.firstChild || !time?.firstChild) throw Error("The row needs a title and time");
            const firstLineBottom = (text: ChildNode) => {
              const range = document.createRange();
              range.setStart(text, 0);
              range.setEnd(text, 1);
              return range.getBoundingClientRect().bottom;
            };
            return {
              lines: title.clientHeight / parseFloat(getComputedStyle(title).lineHeight),
              clipped: title.scrollHeight > title.clientHeight + 1,
              baselineGap: Math.abs(firstLineBottom(title.firstChild) - firstLineBottom(time.firstChild)),
              target: row.getBoundingClientRect().height,
            };
          });
          assert.equal(geometry.lines, 2);
          assert.equal(geometry.clipped, false);
          assert.ok(geometry.baselineGap <= 1 && geometry.target >= 44, JSON.stringify(geometry));

          const meeting = page.locator(".cal-agenda-row", { hasText: "Example architect review" });
          await expect(meeting.locator(".cal-agenda-time")).toHaveText("11:00 AM");
          for (const { fits, gap, width } of await page.locator(".cal-agenda-row").evaluateAll((rows) =>
            rows.map((row) => {
              const time = row.querySelector(".cal-agenda-time");
              const title = row.querySelector(".v2-row-title");
              if (!time || !title) throw Error("The row needs a time and title");
              return {
                width: time.getBoundingClientRect().width,
                fits: time.scrollWidth <= time.clientWidth,
                gap: title.getBoundingClientRect().left - time.getBoundingClientRect().right,
              };
            }),
          )) {
            assert.ok(Math.abs(width - 72) <= 0.5, `time column is ${width}px wide`);
            assert.ok(fits && gap >= 8, `the time fits with at least 8px before the title (${gap}px)`);
          }
          const date = page
            .locator('.cal-agenda-group[data-day="2026-12-03"] .cal-agenda-row')
            .filter({ hasText: "Critical date" });
          await expect(date.first()).toBeVisible();

          const small = await page.evaluate(() =>
            [...document.querySelectorAll("#main :is(button, a), #appLayout .app-layout-tabbar :is(button, a)")]
              .filter((node) => node.checkVisibility())
              .map((node) => ({
                name: node.getAttribute("aria-label") || node.textContent?.trim(),
                box: node.getBoundingClientRect(),
              }))
              .filter(({ box }) => box.width < 44 || box.height < 44)
              .map(({ name }) => name),
          );
          assert.deepEqual(small, [], "every phone target is at least 44px");
          assert.deepEqual(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            true,
            "no sideways scroll",
          );

          await meeting.click();
          const sheet = page.locator("dialog.v2-sheet#dayPanel");
          await expect(sheet).toBeVisible();
          await expect(sheet.locator(".v2-pane-title")).toHaveText("Example architect review");
          await expect(sheet.getByRole("link", { name: "New meeting" })).toBeVisible();
          await expect(sheet.getByRole("group", { name: "Record view" })).toHaveCount(0);
          const ask = sheet.getByRole("form", { name: "Ask Doc" });
          for (const target of [
            ask.getByRole("button", { name: "Prep me for this meeting" }),
            ask.getByRole("textbox", { name: "Ask Doc" }),
            ask.getByRole("button", { name: "Ask", exact: true }),
          ]) {
            const box = await target.boundingBox();
            assert.ok(
              box && box.height >= 44 && box.x + box.width <= 390,
              `Ask Doc target fits: ${JSON.stringify(box)}`,
            );
          }
          await sheet.getByRole("button", { name: "Close day" }).click();
          await expect(sheet).toHaveCount(0);
          await expect(meeting).toBeFocused();

          await page.locator('#calViewSwitch [data-view="month"]').click();
          await cellOf(page, "2026-12-04").locator(".cal-day-open").click();
          await expect(sheet.locator(".cal-day-entries > li")).toHaveCount(2);
          await expect(sheet.getByRole("region", { name: "Coming up" })).toHaveCount(0);
          await expectCalendarAccessible(page, "dialog#dayPanel");
          await sheet.getByRole("button", { name: "Close day" }).click();
          await list.click();

          await meeting.click();
          const origin = page.url();
          await ask.getByRole("button", { name: "Prep me for this meeting" }).click();
          await ask.getByRole("button", { name: "Ask", exact: true }).click();
          const companion = page.locator("#docCompanion");
          await expect(companion.locator("#docQuestion")).toHaveValue(
            /^Example architect review · Thu, Dec 3, 2026.*\n\nPrep me for this meeting$/,
          );
          assert.equal(page.url(), origin);
          await page.keyboard.press("Escape");
          await expect(companion).toBeHidden();
          await expect(sheet.locator(".v2-pane-title")).toHaveText("Example architect review");
        } finally {
          await closeCalendar(page);
        }
      },
    );

  await t.test("below 360px the views move into the Filter menu and the band still fits", async () => {
    const context = await browser.newContext({
      viewport: { width: 320, height: 568 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    try {
      await openCalendar(page, server, "/calendar?d=2026-12-03");
      await expect(page.locator("#calViewSwitch")).toBeHidden();
      assert.equal(
        await page.locator("#appToolsSlot").evaluate((slot) => slot.scrollWidth - slot.clientWidth),
        0,
        "the band fits",
      );
      await page.getByRole("button", { name: "Filter" }).click();
      await expect(page.getByRole("menuitemradio", { name: "List" })).toHaveAttribute("aria-checked", "true");
      await page.getByRole("menuitemradio", { name: "Week" }).click();
      await expect(page).toHaveURL(/view=week/);
      await expect(page.getByRole("menuitemradio", { name: "Week" })).toHaveAttribute("aria-checked", "true");
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
        0,
        "no sideways scroll",
      );
    } finally {
      await closeCalendar(page);
    }
  });

  await t.test("out-of-month day numbers share the same vertical baseline as in-month day numbers", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    t.after(() => closeCalendar(page));
    await openCalendar(page, server, "/calendar?view=month&d=2026-12-03");
    const offsets = await page.evaluate(() =>
      [...document.querySelectorAll(".cal-week:not(.cal-weekdays)")].flatMap((week) => {
        const out = week.querySelector('.cal-day[data-out-month="true"] .cal-day-num');
        const inside = week.querySelector('.cal-day[data-out-month="false"] .cal-day-num');
        if (!out || !inside) return [];
        return [Math.abs(out.getBoundingClientRect().top - inside.getBoundingClientRect().top)];
      }),
    );
    assert.ok(offsets.length > 0, "expected weeks mixing out-of-month and in-month days");
    assert.ok(
      offsets.every((delta) => delta <= 0.5),
      `day numbers align across month boundaries: ${JSON.stringify(offsets)}`,
    );
    await cellOf(page, "2026-12-04").locator(".cal-day-open").click();
    const wrap = await page
      .locator(".cal-day-next-title")
      .first()
      .evaluate((el) => getComputedStyle(el).whiteSpace);
    assert.equal(wrap, "normal", "Coming up titles wrap instead of single-line truncating");
  });

  await t.test("Week aligns Central start times, scales duration and gives overlaps separate lanes", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 640 }, reducedMotion: "reduce" });
    t.after(() => closeCalendar(page));
    const items = [
      { key: "early", start: "2026-12-08T11:30:00Z", end: "2026-12-08T12:00:00Z", title: "Example early meeting" },
      { key: "noon-tue", start: "2026-12-08T18:00:00Z", end: "2026-12-08T19:00:00Z", title: "Example Tuesday at noon" },
      {
        key: "overlap",
        start: "2026-12-08T18:30:00Z",
        end: "2026-12-08T19:30:00Z",
        title: "Example overlapping meeting",
      },
      {
        key: "noon-wed",
        start: "2026-12-09T18:00:00Z",
        end: "2026-12-09T20:00:00Z",
        title: "Example Wednesday at noon",
      },
      { key: "later", start: "2026-12-08T20:30:00Z", end: "2026-12-08T20:45:00Z", title: "Example afternoon meeting" },
      { key: "late", start: "2026-12-09T02:00:00Z", end: "2026-12-09T03:00:00Z", title: "Example late meeting" },
      { key: "all-day", start: "2026-12-08T06:00:00Z", all_day: true, title: "Example all-day meeting" },
    ];
    await openCalendar(page, server, "/calendar?view=week&d=2026-12-08", {
      meetingPayload: {
        ...meetings,
        meetings: [{ ...meetings.meetings[0], items }],
        tours: { state: "empty", items: [] },
      },
      now: "2026-12-08T18:00:00Z",
    });
    const hours = page.locator("#calGrid .cal-week-hour");
    await expect(hours).toHaveText([
      "7 AM",
      "8 AM",
      "9 AM",
      "10 AM",
      "11 AM",
      "12 PM",
      "1 PM",
      "2 PM",
      "3 PM",
      "4 PM",
      "5 PM",
      "6 PM",
      "7 PM",
    ]);
    const event = (key: string) => page.locator(`#calGrid [data-entry="meeting:${key}"]`);
    const box = async (locator: ReturnType<Page["locator"]>) => {
      const rect = await locator.boundingBox();
      assert.ok(rect);
      return rect;
    };
    const [start, noon, one, end, tue, wed, overlap, later, early, late, allDay] = await Promise.all([
      box(hours.nth(0)),
      box(hours.nth(5)),
      box(hours.nth(6)),
      box(hours.nth(12)),
      ...["noon-tue", "noon-wed", "overlap", "later", "early", "late", "all-day"].map((key) => box(event(key))),
    ]);
    assert.ok(start && noon && one && end && tue && wed && overlap && later && early && late && allDay);
    const near = (actual: number, expected: number) =>
      assert.ok(Math.abs(actual - expected) <= 0.5, `${actual} vs ${expected}`);
    const noonGuide = cellOf(page, "2026-12-08").locator(".cal-week-line").nth(5);
    await expect(noonGuide).toHaveCSS("border-top-width", "1px");
    near((await box(noonGuide)).y, noon.y);
    near(tue.y, noon.y);
    near(wed.y, noon.y);
    near(later.y, noon.y + 2.5 * (one.y - noon.y));
    near(later.height, tue.height / 4);
    near(tue.height, one.y - noon.y);
    near(wed.height, 2 * tue.height);
    assert.ok(overlap.y < tue.y + tue.height && tue.x + tue.width <= overlap.x);
    near(early.y, start.y);
    near(late.y + late.height, end.y);
    assert.ok(allDay.y + allDay.height <= start.y);
    await expect(cellOf(page, "2026-12-08").getByText("Example site walk prep")).toBeVisible();
    assert.deepEqual(await pageFits(page), { width: true, height: true });
  });

  await t.test(
    "phone Month shows a 7-column dot grid over the month agenda, opens event sheets, and hides the agenda in Week or error",
    async (t) => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      t.after(() => closeCalendar(page));
      await openCalendar(page, server, "/calendar?view=month&d=2026-12-03");
      await expect(page.locator("#calGrid .cal-weekdays")).toBeVisible();
      await expect(page.locator("#calGrid .cal-weekday")).toHaveCount(7);
      await expect(page.locator("#calAgenda")).toBeVisible();
      const agendaDays = await page
        .locator("#calAgenda .cal-agenda-group")
        .evaluateAll((groups) => groups.map((group) => group.getAttribute("data-day")));
      assert.ok(agendaDays.length > 0 && agendaDays.every((day) => day?.startsWith("2026-12-")));

      await page.locator('#calAgenda .cal-agenda-row[data-day="2026-12-03"]').first().click();
      const sheet = page.locator("dialog.v2-sheet#dayPanel");
      await expect(sheet).toBeVisible();
      await expect(sheet.locator(".v2-pane-title")).toHaveText("Example pipeline review");
      await sheet.getByRole("button", { name: "Close day" }).click();
      await expect(sheet).toHaveCount(0);

      await page.locator('#calViewSwitch [data-view="week"]').click();
      await expect(page.locator("#calAgenda")).toBeHidden();

      await page.route("**/api/engine/calendar/critical-dates", (route) =>
        route.fulfill({ status: 503, json: { error: "unavailable" } }),
      );
      await page.route("**/api/engine/deals", (route) =>
        route.fulfill({ status: 503, json: { error: "unavailable" } }),
      );
      await page.goto(`${app}/calendar?view=month&d=2026-12-03`);
      await expect(page.locator("#calState")).toContainText("Calendar unavailable. Refresh.");
      await expect(page.locator("#calAgenda")).toBeHidden();
    },
  );

  for (const width of [375, 390, 414]) {
    await t.test(`the phone band has no horizontal overflow at ${width}px`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
      t.after(() => closeCalendar(page));
      await openCalendar(page, server, "/calendar?d=2026-12-03");
      await expect(page.locator("#calViewSwitch")).toBeVisible();
      const filter = page.getByRole("button", { name: "Filter", exact: true });
      const box = await filter.boundingBox();
      assert.ok(box && box.width >= 44 && box.height >= 44);
      if (width < 400) {
        assert.equal(box.width, 44);
        await expect(filter.locator(".cal-filter-label")).toBeHidden();
      } else {
        await expect(filter.locator(".cal-filter-label")).toBeVisible();
      }
      assert.equal(await page.locator("#appToolsSlot").evaluate((slot) => slot.scrollWidth - slot.clientWidth), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    });
  }
});
