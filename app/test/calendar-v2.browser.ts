import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { expect as baseExpect, type Page } from "@playwright/test";
import { buildArtifact } from "../scripts/artifact.mjs";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { calendarDates, calendarMeetings } from "../tests/fixtures/calendar-spatial.ts";
import { chromium, quietLiveSocket, WAIT_MS } from "./browser-harness.mjs";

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
const tourTitle = "Meadowbrook Surgical tour";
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
    {
      ...january[0],
      id: "00000000-0000-4000-8000-0000000700070",
      kind: tourTitle,
      due_on: "2026-12-10",
    },
    ...january,
  ],
};

let seeds = 0;
async function openCalendar(page: Page, server: { origin: string }, path: string) {
  await page.clock.install({ time: new Date("2026-12-03T18:00:00Z") });
  await quietLiveSocket(page);
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== app) return route.abort();
    if (url.pathname === "/api/engine/calendar/critical-dates") return route.fulfill({ json: dates });
    if (url.pathname === "/api/engine/calendar/meetings") return route.fulfill({ json: calendarMeetings });
    const response = await page.request.fetch(`${server.origin}${url.pathname}${url.search}`, {
      method: request.method(),
      data: request.postData() ?? undefined,
      headers: { "content-type": "application/json" },
    });
    return route.fulfill({ response });
  });
  await page.request.post(`${server.origin}/api/test/seed`, {
    data: { namespace: `calendar-v2-${++seeds}`, reset: true },
  });
  await page.goto(`${app}${path}`);
  await expect(page.locator("#calAsOf")).toContainText("Updated");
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
          await page.evaluate(() => document.fonts.ready.then(() => undefined));
          const splitWords = await page.locator('#calGrid[data-view="month"] .cal-chip-label').evaluateAll((labels) => {
            const range = document.createRange();
            return labels.flatMap((label) => {
              const text = label.firstChild;
              if (!(label instanceof HTMLElement) || !(text instanceof Text))
                throw Error("Expected calendar title text");
              // Chromium returns two rects on the same line when an ellipsis hides part of a word.
              label.style.textOverflow = "clip";
              label.style.webkitLineClamp = "unset";
              try {
                return [...text.data.matchAll(/\S+/g)].flatMap((word) => {
                  range.setStart(text, word.index);
                  range.setEnd(text, word.index + word[0].length);
                  return range.getClientRects().length === 1 ? [] : [word[0]];
                });
              } finally {
                label.style.removeProperty("text-overflow");
                label.style.removeProperty("-webkit-line-clamp");
              }
            });
          });
          assert.deepEqual(splitWords, []);
          if (width === 1440 && anchor === "2026-12-03") {
            const columns = await page.locator("#calGrid .cal-weekday").evaluateAll((headers) => {
              const range = document.createRange();
              const textLeft = (node: Element) => {
                range.selectNodeContents(node);
                return range.getBoundingClientRect().left;
              };
              return headers.map((header, index) => {
                const cells = [...document.querySelectorAll(`#calGrid .cal-day:nth-child(${index + 1})`)];
                return {
                  header: textLeft(header),
                  days: cells.flatMap((cell) =>
                    [...cell.querySelectorAll('.cal-day-num:not([data-today="true"])')].map(textLeft),
                  ),
                  chips: cells.flatMap((cell) =>
                    [...cell.querySelectorAll(".cal-chip")].map((chip) => chip.getBoundingClientRect().left),
                  ),
                };
              });
            });
            assert.equal(columns.length, 7);
            for (const { header, days, chips } of columns) {
              assert.ok(days.length > 0 && chips.length > 0);
              assert.ok(
                [...days, ...chips].every((left) => Math.abs(left - header) <= 1),
                JSON.stringify({ header, days, chips }),
              );
            }
            const tour = cellOf(page, "2026-12-10").locator(".cal-chip").filter({ hasText: tourTitle });
            const title = await tour.locator(".cal-chip-label").evaluate((label) => {
              const text = label.firstChild;
              if (!(text instanceof Text)) throw Error("Expected tour title text");
              const range = document.createRange();
              const box = label.getBoundingClientRect();
              const wordsByLine = new Map<number, string[]>();
              const clipped = [];
              for (const word of text.data.matchAll(/\S+/g)) {
                range.setStart(text, word.index);
                range.setEnd(text, word.index + word[0].length);
                const rect = range.getBoundingClientRect();
                if (rect.right > box.right + 0.5 || rect.bottom > box.bottom + 0.5) clipped.push(word[0]);
                const words = wordsByLine.get(rect.top) ?? [];
                words.push(word[0]);
                wordsByLine.set(rect.top, words);
              }
              return { lines: [...wordsByLine.values()].map((words) => words.join(" ")), clipped };
            });
            assert.deepEqual(title, { lines: ["Meadowbrook", "Surgical tour"], clipped: [] });
            const mismatched = await page.locator("#calGrid [data-lines] .cal-chip").evaluateAll((chips) => {
              const range = document.createRange();
              return chips.flatMap((chip) => {
                const label = chip.querySelector(".cal-chip-label");
                if (!(label instanceof HTMLElement) || !(label.firstChild instanceof Text))
                  throw Error("Expected calendar title text");
                const text = label.firstChild;
                label.style.textOverflow = "clip";
                label.style.webkitLineClamp = "none";
                let widest = 0;
                for (const word of text.data.matchAll(/\S+/g)) {
                  range.setStart(text, word.index);
                  range.setEnd(text, word.index + word[0].length);
                  widest = Math.max(widest, range.getBoundingClientRect().width);
                }
                const expected = widest > label.getBoundingClientRect().width;
                label.style.removeProperty("text-overflow");
                label.style.removeProperty("-webkit-line-clamp");
                return chip.hasAttribute("data-one-line") === expected ? [] : [text.data];
              });
            });
            assert.deepEqual(mismatched, []);
          }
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
          await page.close();
        }
      },
    );

  await t.test("1280x640 gives two events on a short laptop's day two lines each", async (t) => {
    for (const theme of ["light", "dark"] as const) {
      await t.test(theme, async (t) => {
        const page = await browser.newPage({
          viewport: { width: 1280, height: 640 },
          colorScheme: theme,
          reducedMotion: "reduce",
        });
        t.after(() => page.close());
        await page.addInitScript((theme) => {
          localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
        }, theme);
        await openCalendar(page, server, "/calendar?view=month&d=2026-12-03");
        const day = cellOf(page, "2026-12-08").locator(".cal-day-open");
        await expect(day).toHaveAttribute("data-lines", "2");
        const labels = day.locator(".cal-chip-label");
        await expect(labels).toHaveCount(2);
        assert.deepEqual(
          await labels.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).webkitLineClamp)),
          ["2", "2"],
        );
        assert.ok(
          await day.evaluate((button) => {
            const { bottom } = button.getBoundingClientRect();
            return [...button.querySelectorAll(".cal-chip")].every(
              (chip) => chip.getBoundingClientRect().bottom <= bottom,
            );
          }),
        );
        const singleLabels = page.locator("#calGrid .cal-chips:has(> :only-child) .cal-chip-label");
        assert.ok((await singleLabels.count()) > 0);
        assert.ok(
          await singleLabels.evaluateAll((nodes) =>
            nodes.every((node) => getComputedStyle(node).webkitLineClamp === "2"),
          ),
        );
        const outside = page.locator('.cal-day[data-out-month="true"]').first();
        const inside = page.locator('.cal-day[data-out-month="false"]:not([aria-selected="true"])').first();
        const surface = (cell: typeof outside) => cell.evaluate((node) => getComputedStyle(node).backgroundColor);
        assert.notEqual(await surface(outside), await surface(inside));
        assert.deepEqual(await pageFits(page), { width: true, height: true });
      });
    }
  });

  for (const theme of ["light", "dark"] as const)
    await t.test(`the chosen day is lifted a step from its neighbours (${theme})`, async (t) => {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      t.after(() => page.close());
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
      assert.equal(await cellOf(page, "2026-12-22").evaluate((cell) => getComputedStyle(cell).outlineWidth), "1px");
    });

  await t.test("a day is chosen with a ring, read in full in the pane, and today wears the orange circle", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    try {
      await openCalendar(page, server, "/calendar?view=month&d=2026-12-03");
      await expect(page.locator("#calPeriod")).toHaveText("December 2026");
      const spaciousDay = cellOf(page, "2026-12-08").locator(".cal-day-open");
      await expect(spaciousDay).toHaveAttribute("data-lines", "3");
      const labels = spaciousDay.locator(".cal-chip-label");
      await expect(labels).toHaveCount(2);
      assert.ok(await labels.evaluateAll((nodes) => nodes.every((node) => node.scrollHeight <= node.clientHeight + 1)));
      await expect(page.locator("#calCount")).toHaveText(/^\d+ events$/);
      await expect(page.locator('.cal-day-num[data-today="true"]')).toHaveText("3");
      await expect(page.locator("#calNewMeeting")).toHaveClass(/v2-btn--secondary/);

      await cellOf(page, "2026-12-22").locator(".cal-day-open").click();
      await expect(page).toHaveURL(/day=2026-12-22/);
      await expect(cellOf(page, "2026-12-22").locator(".cal-day-open")).toHaveClass(/is-selected/);
      const pane = page.locator("#calPaneHost #dayPanel");
      await expect(pane.locator(".v2-pane-title")).toHaveText("Tue, Dec 22, 2026");
      await expect(pane.getByRole("heading", { name: "Example vendor call" })).toBeVisible();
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
      await page.close();
    }
  });

  await t.test("the docked pane reveals a different day and respects reduced motion", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference" });
    t.after(() => page.close());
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

  await t.test("out-of-month day numbers are readable on the light app background", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
    t.after(() => page.close());
    await page.addInitScript(() =>
      localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: "light" })),
    );
    await openCalendar(page, server, "/calendar?view=month&d=2026-12-03");
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    const days = page.locator('.cal-day[data-out-month="true"] .cal-day-num');
    assert.ok(await days.count());
    for (const { contrast, ground } of await days.evaluateAll((numbers) => {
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
      const appBackground = luminance(getComputedStyle(document.documentElement).getPropertyValue("--bg-app"));
      return numbers.map((number) => {
        const day = number.closest(".cal-day");
        if (!day) throw Error("The date needs a day cell");
        const background = getComputedStyle(day).backgroundColor;
        const surface = luminance(background);
        const ink = luminance(getComputedStyle(number).color);
        return {
          ground: surface === appBackground,
          contrast: (Math.max(surface, ink) + 0.05) / (Math.min(surface, ink) + 0.05),
        };
      });
    })) {
      assert.ok(ground, "out-of-month cells use the app background");
      assert.ok(contrast >= 4.5, `day number contrast is ${contrast.toFixed(2)}:1`);
    }
  });

  await t.test("Doc follows a selected deadline and releases its deal on Today or close", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    await openCalendar(page, server, "/calendar?view=list&d=2026-12-10");
    const deal = { deal_id: "00000000-0000-4000-8000-000000009000", name: "Demo Harbor Dental" };
    await page.route("**/mcp", (route) => {
      const call = route.request().postDataJSON();
      if (call.params.name !== "get-deal-room") return route.fallback();
      assert.equal(call.params.arguments.deal, deal.deal_id);
      return route.fulfill({
        json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(deal) }] } },
      });
    });
    const event = page.locator(".cal-agenda-row", { hasText: tourTitle });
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
      await page.close();
    }
  });

  await t.test("Week is a seven-column agenda that shows a busy day whole", async () => {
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
      await page.close();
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
          for (const { fits, gap } of await page.locator(".cal-agenda-row").evaluateAll((rows) =>
            rows.map((row) => {
              const time = row.querySelector(".cal-agenda-time");
              const title = row.querySelector(".v2-row-title");
              if (!time || !title) throw Error("The row needs a time and title");
              return {
                fits: time.scrollWidth <= time.clientWidth,
                gap: title.getBoundingClientRect().left - time.getBoundingClientRect().right,
              };
            }),
          )) {
            assert.ok(fits && gap >= 12, `the time fits with at least 12px before the title (${gap}px)`);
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
          await context.close();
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
      await context.close();
    }
  });

  for (const width of [375, 390, 414]) {
    await t.test(`the phone band has no horizontal overflow at ${width}px`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
      t.after(() => page.close());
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
