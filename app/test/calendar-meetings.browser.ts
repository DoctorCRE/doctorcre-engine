import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { expect as baseExpect, type Page } from "@playwright/test";
import { buildArtifact } from "../scripts/artifact.ts";
import { createQaServer } from "../scripts/qa-fixture-server.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { chromium, quietLiveSocket, WAIT_MS } from "./browser-harness.ts";

const expect = baseExpect.configure({ timeout: WAIT_MS });
const root = fileURLToPath(new URL("../", import.meta.url));
const app = "https://doctorcre-app-staging.joe-bookout-carr-us.workers.dev";
const datesRead = "/api/engine/calendar/critical-dates";
const meetingsRead = "/api/engine/calendar/meetings";
const engineStaleNote = "This calendar was last read from Outlook more than 18 hours ago.";

const dates = {
  schema_version: "calendar-critical-dates.v1",
  critical_dates: [
    ["a", "2026-10-20"],
    ["b", "2026-11-12"],
  ].map(([id, due_on]) => ({
    id,
    deal_id: "qa-deal-1",
    deal_name: "Example lease",
    kind: "LOI expiry",
    owner: "joe",
    due_on,
    done: false,
  })),
  next_steps: [],
};

const meetings = {
  ok: true,
  schema_version: "calendar-meetings.v1",
  meetings: [
    {
      partner: "dell",
      name: "Dell Example",
      state: "partial",
      reason: null,
      observed_at: "2026-10-19T14:00:00Z",
      window_end: null,
      stale: true,
      notes: [engineStaleNote],
      items: [{ title: "Site walk", start: "2026-10-20T19:30:00Z", end: "2026-10-20T20:30:00Z" }],
    },
    {
      partner: "joe",
      name: "Joe Example",
      state: "ready",
      reason: null,
      observed_at: "2026-10-20T14:48:00Z",
      window_end: "2026-11-03T05:00:00Z",
      stale: false,
      notes: [],
      items: [
        {
          title: "Lease review",
          start: "2026-10-20T14:00:00Z",
          end: "2026-10-20T15:00:00Z",
          open_url: "/deals?deal=qa-deal-1",
          context_label: "Example lease",
        },
        // 11:30 PM Central on Oct 21 is already Oct 22 in UTC.
        { title: "Late dinner", start: "2026-10-22T04:30:00Z", end: "2026-10-22T05:30:00Z" },
      ],
    },
  ],
  tours: {
    state: "ready",
    reason: null,
    items: [
      {
        id: "tour-1",
        deal_id: "qa-deal-2",
        deal_name: "Example expansion",
        owner: "dell",
        planned_on: "2026-10-23",
        stop_count: 3,
        open_url: "/deals?deal=qa-deal-2",
      },
    ],
  },
};

type CalendarReply = Response | Record<string, unknown>;
type Reply = () => CalendarReply | Promise<CalendarReply>;

async function routeApp(page: Page, origin: string, ranges: string[], answer: Reply, datesAnswer: Reply = () => dates) {
  await quietLiveSocket(page);
  await page.addInitScript(() => {
    // Tests dispatch window focus when it belongs to the scenario.
    window.addEventListener(
      "focus",
      (event) => {
        if (event.isTrusted && event.target === window) event.stopImmediatePropagation();
      },
      true,
    );
  });
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== app) return route.abort();
    const read = url.pathname === datesRead ? datesAnswer : url.pathname === meetingsRead ? answer : null;
    if (read) {
      if (read === answer) ranges.push(url.search);
      const reply = await read();
      return reply instanceof Response
        ? route.fulfill({ status: reply.status, body: await reply.text() })
        : route.fulfill({ json: reply });
    }
    const response = await page.request.fetch(`${origin}${url.pathname}${url.search}`, {
      method: request.method(),
      data: request.postData() ?? undefined,
      headers: { "content-type": "application/json" },
    });
    return route.fulfill({ response });
  });
}

test("Calendar shows both partners' meetings and tours on their Central day with times", async (t) => {
  const outDir = await temporaryDirectory("calendar-meetings-");
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root, outDir, commit: "0".repeat(40) });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const evidence = join(root, "test-artifacts/calendar-meetings");
  await mkdir(evidence, { recursive: true });

  for (const width of [390, 1440])
    for (const theme of ["light", "dark"]) {
      await t.test(`${width} ${theme}`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
        await page.clock.install({ time: new Date("2026-10-20T15:00:00Z") });
        await page.addInitScript((theme) => {
          localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
          localStorage.setItem("doctorcre:today", "closed");
        }, theme);
        const ranges: string[] = [];
        let answer: Reply = () => meetings;
        await routeApp(page, server.origin, ranges, async () => {
          if (ranges.length === 1) await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          return answer();
        });
        try {
          await page.request.post(`${server.origin}/api/test/seed`, {
            data: { namespace: `calendar-meetings-${width}-${theme}`, reset: true },
          });
          await page.goto(`${app}/calendar?view=month&d=2026-10-01&day=2026-10-20`);
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
          await expect(page.locator("#calCount")).toHaveText("5 events");
          const october = "?from=2026-09-27&to=2026-10-31";
          assert.deepEqual(ranges, [october]);
          await Promise.all([
            page.waitForResponse((reply) => new URL(reply.url()).pathname === meetingsRead),
            page.evaluate(() => window.dispatchEvent(new Event("focus"))),
          ]);
          assert.deepEqual(ranges, [october, october]);
          await expect(page.locator("main")).not.toContainText("two weeks");
          await expect(page.locator("body")).not.toContainText(/\b(CST|CDT)\b/);
          // A partner's Outlook sync state is never a notice, only the page's as-of line.
          await expect(page.locator("#calNotices")).toBeEmpty();
          await expect(page.locator("#calAsOf")).toContainText("Dell's Outlook behind (last synced Oct 19)");

          // A computer reads the address's day in the pane; a phone opens a tapped day as a sheet, which is modal.
          const phone = width < 1024;
          if (!phone) {
            await expect(page.locator("#calGrid .cal-chip-time")).toHaveText(["9a", "2:30p", "11:30p"]);
          }
          const closeOnPhone = async () => {
            if (phone) await page.getByRole("button", { name: "Close day" }).click();
          };
          const openDay = async (day: string) => {
            await page.locator(`#calGrid [data-select-day="${day}"]`).click();
          };
          if (phone) await openDay("2026-10-20");
          const panel = page.locator("#dayPanelBody");
          await expect(panel.locator(".cal-day-entry h3")).toHaveText(["Lease review", "Site walk", "LOI expiry"]);
          const review = panel.locator(".cal-day-entry").filter({ hasText: "Lease review" });
          await expect(review.locator(".v2-row-meta")).toHaveText("Meeting · Joe");
          await expect(review.locator(".cal-agenda-time")).toHaveText("9:00 AM");
          await expect(review.locator(".cal-entry-for")).toHaveText("Example lease");
          await expect(review.getByRole("link", { name: "Example lease" })).toHaveAttribute(
            "href",
            "/deals?deal=qa-deal-1",
          );
          const walk = panel.locator(".cal-day-entry").filter({ hasText: "Site walk" });
          await expect(walk.locator(".cal-agenda-time")).toHaveText("2:30 PM");
          await expect(walk.locator(".v2-row-meta")).toHaveText("Meeting · Dell");
          await expect(panel.locator(".cal-day-entry").filter({ hasText: "LOI expiry" }).locator(".v2-tag")).toHaveText(
            ["Critical date", "Confirmed"],
          );
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          await page.screenshot({ path: join(evidence, `month-${width}-${theme}.png`), fullPage: true });

          await closeOnPhone();
          await openDay("2026-10-21");
          await expect(panel.locator(".cal-day-entry h3")).toHaveText(["Late dinner"]);
          await expect(panel.locator(".cal-agenda-time")).toHaveText(["11:30 PM"]);
          await closeOnPhone();
          await openDay("2026-10-22");
          await expect(page.locator("#dayPanel .v2-pane-eyebrow")).toHaveText("Nothing scheduled");
          await expect(panel.locator(".cal-day-entry")).toHaveCount(0);
          await expect(page.locator("#dayPanel .v2-pane-title")).toHaveText(/Oct 22/);
          await closeOnPhone();
          await openDay("2026-10-23");
          await expect(panel.locator(".cal-day-entry h3")).toHaveText(["3 stops"]);
          await expect(panel.locator(".cal-day-entry .v2-row-meta")).toHaveText("Tour · Dell");
          await expect(panel.getByRole("link", { name: "Example expansion" })).toHaveAttribute(
            "href",
            "/deals?deal=qa-deal-2",
          );

          await closeOnPhone();
          await page.getByRole("button", { name: "Week", exact: true }).click();
          await expect(page.locator("#calCount")).toHaveText("5 events");
          assert.deepEqual(ranges.at(-1), "?from=2026-10-18&to=2026-10-24");
          const chip = page.locator('#calGrid .cal-chip[data-kind="meeting"]', { hasText: "Lease review" });
          await expect(chip.locator(".cal-chip-label")).toHaveText("Lease review");
          if (!phone) await expect(chip.locator(".cal-chip-time")).toHaveText("9a");
          await expect(page.locator('#calGrid .cal-chip[data-kind="tour"]', { hasText: "3 stops" })).toBeVisible();
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          await page.screenshot({ path: join(evidence, `week-${width}-${theme}.png`), fullPage: true });

          answer = () => new Response("{}", { status: 503 });
          await page.getByRole("button", { name: "Month", exact: true }).click();
          await page.getByRole("button", { name: "Next month" }).click();
          await expect(page.locator("#calNotices")).toHaveText("Meetings could not be loaded. Refresh to try again.");
          await expect(page.locator("#calCount")).toBeEmpty();
          await openDay("2026-11-12");
          await expect(panel.locator(".cal-day-entry h3")).toHaveText(["LOI expiry"]);
          await closeOnPhone();

          answer = () => ({
            ...meetings,
            meetings: [
              {
                ...meetings.meetings[0],
                state: "unavailable",
                reason: "No calendar snapshot has been synced from Outlook yet.",
                items: [],
              },
              meetings.meetings[1],
            ],
          });
          await page.locator("#calRefresh").click();
          await expect(page.locator("#calCount")).toHaveText("1 event");
          await expect(page.locator("#calNotices")).toBeEmpty();
          await expect(page.locator("main")).not.toContainText("snapshot");

          answer = () => new Response("{}", { status: 404 });
          await page.getByRole("button", { name: "Next month" }).click();
          await expect(page.locator("#calNotices")).toBeEmpty();
        } finally {
          await page.close();
        }
      });
    }

  const fresh = (partner: (typeof meetings.meetings)[number]) => ({
    ...partner,
    state: "ready",
    observed_at: "2026-10-20T14:48:00Z",
    window_end: "2026-11-03T05:00:00Z",
    stale: false,
    notes: [],
  });
  const late = (partner: (typeof meetings.meetings)[number]) => ({
    ...fresh(partner),
    observed_at: "2026-10-20T13:00:00Z",
  });
  const behind = (partner: (typeof meetings.meetings)[number]) => ({ ...partner, ...fresh(partner), stale: true });
  for (const width of [320, 390])
    for (const [sync, expected] of [
      [fresh, ""],
      [late, "Outlook synced 2 hr ago"],
      [behind, "Dell's Outlook behind (last synced Oct 20) · Joe's Outlook behind (last synced Oct 20)"],
    ] as const) {
      await t.test(`a ${width}px phone shows the whole as-of line when Outlook is ${sync.name}`, async () => {
        const page = await browser.newPage({
          viewport: { width, height: 700 },
          hasTouch: true,
          reducedMotion: "reduce",
        });
        try {
          await page.clock.install({ time: new Date("2026-10-20T15:00:00Z") });
          await routeApp(page, server.origin, [], () => ({ ...meetings, meetings: meetings.meetings.map(sync) }));
          await page.request.post(`${server.origin}/api/test/seed`, {
            data: { namespace: `calendar-as-of-${width}-${sync.name}`, reset: true },
          });
          await page.goto(`${app}/calendar?view=month&d=2026-10-01`);
          const asOf = page.locator("#appStatusLine #calAsOf");
          await expect(page.locator("#calAgenda").getByText("Lease review", { exact: true })).toBeVisible();
          await expect(asOf).toHaveText(expected);
          const fit = await asOf.evaluate((node) => {
            const box = node.getBoundingClientRect();
            const row = node.closest("#appStatusLine")?.getBoundingClientRect();
            return {
              unclipped: node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight,
              onScreen: box.left >= 0 && box.right <= innerWidth,
              inRow: !!row && box.top >= row.top && box.bottom <= row.bottom,
              noSideScroll: document.documentElement.scrollWidth <= innerWidth,
            };
          });
          assert.deepEqual(fit, { unclipped: true, onScreen: true, inRow: true, noSideScroll: true });
          await page.screenshot({ path: join(evidence, `as-of-${width}-${sync.name}.png`), fullPage: true });
        } finally {
          await page.close();
        }
      });
    }

  for (const [width, height] of [
    [1280, 640],
    [1440, 900],
    [360, 800],
    [390, 844],
  ] as const) {
    await t.test(`the Calendar header and band fit at ${width}px`, async () => {
      const phone = width <= 640;
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: phone, reducedMotion: "reduce" });
      try {
        await page.clock.install({ time: new Date("2026-10-20T15:00:00Z") });
        await routeApp(
          page,
          server.origin,
          [],
          () => meetings,
          () => ({
            ...dates,
            critical_dates: dates.critical_dates.map((date) => ({
              ...date,
              due_on: "2026-10-20",
              status: date.id === "a" ? "confirmed" : "proposed",
            })),
            next_steps: ["a", "b", "c"].map((id) => ({
              id: `step-${id}`,
              what: "Synthetic next step",
              owner: "joe",
              record_label: "Example lease",
              due_on: "2026-10-20",
              days_late: 0,
              open_url: null,
            })),
          }),
        );
        await page.request.post(`${server.origin}/api/test/seed`, {
          data: { namespace: `calendar-toolbar-fit-${width}`, reset: true },
        });
        await page.goto(`${app}/calendar?view=month&d=2026-10-01`);
        for (const pane of phone ? [false] : [false, true]) {
          if (pane) await page.locator('[data-select-day="2026-10-20"]').click();
          else if (!phone) await page.locator("#calPaneToggle").click();
          await expect(page.locator("#calPaneHost")).toBeVisible({ visible: pane });
          const count = page.locator("#calCount");
          // A phone's header has room for the title and period only; the count is a computer's.
          if (!phone) {
            await expect(count).toHaveText("6 events");
            const lines = await count.evaluate(
              (node) => node.clientHeight / Number.parseFloat(getComputedStyle(node).lineHeight),
            );
            assert.ok(lines < 1.1, "the count stays on one line");
          }
          await expect(page.locator("#appStatusLine #calAsOf")).toHaveText(
            "Dell's Outlook behind (last synced Oct 19)",
          );
          const header = await page
            .locator("#pageTitle, #calPeriod, #calCount, #calPaneToggle, #calNewMeeting")
            .evaluateAll((nodes) =>
              nodes
                .filter((node) => node.checkVisibility())
                .map((node) => {
                  const { left, right, top, bottom } = node.getBoundingClientRect();
                  return { id: node.id, left, right, top, bottom };
                }),
            );
          for (const [i, box] of header.entries())
            for (const other of header.slice(i + 1))
              assert.ok(
                box.right <= other.left ||
                  other.right <= box.left ||
                  box.bottom <= other.top ||
                  other.bottom <= box.top,
                `${box.id} and ${other.id} do not overlap`,
              );
          const band = await page.locator("#appToolsSlot").evaluate((node) => node.scrollWidth - node.clientWidth);
          assert.ok(band <= 0, `the band's controls fit its width (${band}px over)`);
          if (!phone) {
            const lastWeek = await page.evaluate(
              () => document.querySelector("#calGrid .cal-week:last-child")?.getBoundingClientRect().bottom ?? Infinity,
            );
            assert.ok(lastWeek <= height, "the last week fits on screen");
          }
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        }
      } finally {
        await page.close();
      }
    });
  }
});

const standingNotes = [
  "May include meetings you declined or that were cancelled or deleted. Check Outlook.",
  "Invites sent only to a group you belong to are not shown.",
];
const sharedMeeting = {
  key: "0123456789abcdef",
  title: "Joint  call",
  start: "2026-10-20T16:00:00Z",
  end: "2026-10-20T17:00:00Z",
};
const sharedMeetings = {
  ok: true,
  schema_version: "calendar-meetings.v1",
  meetings: [
    {
      partner: "dell",
      name: "Dell Example",
      state: "partial",
      reason: null,
      notes: standingNotes,
      meetings_may_be_missing: true,
      items: [
        {
          ...sharedMeeting,
          context_label: "Example lease, Example expansion",
          open_url: null,
          possible_deals: [
            { id: "qa-deal-1", name: "Example lease", open_url: "/deals?deal=qa-deal-1" },
            { id: "qa-deal-2", name: "Example expansion", open_url: "/deals?deal=qa-deal-2" },
          ],
        },
      ],
    },
    {
      partner: "joe",
      name: "Joe Example",
      state: "partial",
      reason: null,
      notes: standingNotes,
      meetings_may_be_missing: false,
      items: [{ ...sharedMeeting, title: "Joint call" }],
    },
  ],
  tours: { state: "empty", reason: null, items: [] },
};

test("Calendar waits for the visible period's meetings across view switches and week steps", async (t) => {
  const outDir = await temporaryDirectory("calendar-meetings-period-");
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root, outDir, commit: "0".repeat(40) });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  await page.clock.install({ time: new Date("2026-10-21T15:00:00Z") });
  const month = Promise.withResolvers<CalendarReply>();
  const week = Promise.withResolvers<CalendarReply>();
  const nextWeek = Promise.withResolvers<CalendarReply>();
  const empty = { ...meetings, meetings: [], tours: { state: "empty", items: [] } };
  t.after(() => {
    month.resolve(empty);
    week.resolve(empty);
    nextWeek.resolve(empty);
  });
  const ranges: string[] = [];
  await routeApp(
    page,
    server.origin,
    ranges,
    () => {
      if (ranges.length === 1) return month.promise;
      if (ranges.length === 2) return week.promise;
      if (ranges.length === 3) return nextWeek.promise;
      return empty;
    },
    () => ({ ...dates, critical_dates: [] }),
  );
  await page.request.post(`${server.origin}/api/test/seed`, {
    data: { namespace: "calendar-meetings-period", reset: true },
  });
  await page.goto(`${app}/calendar?view=month&d=2026-10-01&day=2026-10-21`);
  const count = page.locator("#calCount");
  const grid = page.locator("#calGrid");
  const state = page.locator("#calState");
  const panel = page.locator("#dayPanel");
  const emptyCopy = page.getByText(/^(?:No events\.|No events scheduled\.|Nothing scheduled(?: · Today)?)$/);
  const expectPending = async () => {
    await expect(count).toBeEmpty();
    await expect(grid).toHaveAttribute("aria-busy", "true");
    await expect(state).toHaveText("Reading Calendar…");
    await expect(state).toBeVisible();
    await expect(panel).toContainText("Reading Calendar…");
    await expect(emptyCopy).toHaveCount(0);
    await expect(page.getByRole("button", { name: /, (?:no|0) events$/i })).toHaveCount(0);
  };
  await expect.poll(() => ranges.length).toBe(1);
  await expectPending();
  await expect(panel.locator(".v2-pane-eyebrow")).toHaveText("Today");
  month.resolve(empty);
  await expect(count).toHaveText("0 events");
  await expect(panel).toContainText("Nothing scheduled");

  await page.locator('#calViewSwitch [data-view="week"]').click();
  await expect.poll(() => ranges.length).toBe(2);
  await expectPending();
  await page.locator('#calGrid [data-select-day="2026-10-21"]').press("ArrowRight");
  await expect(page.locator("#calLive")).not.toContainText("0 events");
  await page.locator('#calViewSwitch [data-view="list"]').click();
  await expectPending();
  week.resolve(meetings);
  await expect(count).toHaveText("4 events");
  await expect(page.locator("#calAgenda")).toContainText("Lease review");

  await page.locator("#calNext").click();
  await expect.poll(() => ranges.length).toBe(3);
  await expectPending();
  nextWeek.resolve(new Response(null, { status: 404 }));
  await expect(grid).toHaveAttribute("aria-busy", "false");
  await expect(count).toHaveText("0 events");
  await expect(page.locator("#calAgenda")).toContainText("No events.");
});

test("A meeting both partners attend shows once, sync notes stay quiet, and Refresh retries a failed read", async (t) => {
  const outDir = await temporaryDirectory("calendar-meetings-shared-");
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root, outDir, commit: "0".repeat(40) });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  await page.clock.install({ time: new Date("2026-10-21T15:00:00Z") });
  await page.addInitScript(() => localStorage.setItem("doctorcre:today", "closed"));
  const ranges: string[] = [];
  const failed = () => new Response("{}", { status: 503 });
  let answer: Reply = failed;
  await routeApp(page, server.origin, ranges, () => answer());
  await page.request.post(`${server.origin}/api/test/seed`, {
    data: { namespace: "calendar-meetings-shared", reset: true },
  });

  await page.goto(`${app}/calendar?view=week&d=2026-10-18&day=2026-10-21`);
  await expect(page.locator("#calNotices")).toContainText("Meetings could not be loaded. Refresh to try again.");
  await page.locator('#calViewSwitch [data-view="list"]').click();
  await expect(page.locator("#calCount")).toBeEmpty();
  await expect(page.getByText(/^(?:No events\.|No events scheduled\.|Nothing scheduled)$/)).toHaveCount(0);
  await expect(page.locator("#calAgenda")).toContainText("LOI expiry");
  const opened = ranges.length;

  answer = () => sharedMeetings;
  await page.locator('#calViewSwitch [data-view="week"]').click();
  await page.locator('#calGrid [data-select-day="2026-10-20"]').click();
  await page.locator("#calRefresh").click();
  await expect(page.locator("#calCount")).toHaveText("2 events");
  assert.equal(ranges.length, opened + 1, "Refresh reads the meetings again");
  await expect(page.locator("#calNotices")).toBeEmpty();

  const panel = page.locator("#dayPanelBody");
  const joint = panel.locator(".cal-day-entry").filter({ hasText: "Joint call" });
  await expect(joint).toHaveCount(1);
  await expect(joint.locator(".cal-agenda-time")).toHaveText("11:00 AM");
  await expect(joint.locator(".v2-row-meta")).toHaveText("Meeting · Dell and Joe");
  await expect(joint.locator(".cal-entry-for")).toHaveText("Deals Example lease, Example expansion");
  await expect(joint.getByRole("link", { name: "Example lease" })).toHaveAttribute("href", "/deals?deal=qa-deal-1");
  await expect(joint.getByRole("link", { name: "Example expansion" })).toHaveAttribute("href", "/deals?deal=qa-deal-2");
  const past = page.locator('.cal-chip[data-entry="meeting:0123456789abcdef"]');
  await expect(past).toHaveAttribute("data-past", "true");
  await expect(past).toHaveCSS("box-shadow", /0px 0px 0px 1px inset/);
});

test("November meetings show Central standard time, all-day meetings say so, and a failed refresh keeps them", async (t) => {
  const outDir = await temporaryDirectory("calendar-meetings-november-");
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root, outDir, commit: "0".repeat(40) });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  await page.clock.install({ time: new Date("2026-11-09T15:00:00Z") });
  await page.addInitScript(() => localStorage.setItem("doctorcre:today", "closed"));
  const november = {
    ok: true,
    schema_version: "calendar-meetings.v1",
    meetings: [
      {
        partner: "joe",
        name: "Joe Example",
        state: "ready",
        reason: null,
        observed_at: "2026-11-09T14:00:00Z",
        notes: [],
        items: [
          { title: "Budget call", start: "2026-11-10T15:00:00Z", end: "2026-11-10T16:00:00Z" },
          { title: "Office closed", start: "2026-11-11T06:00:00Z", end: "2026-11-12T06:00:00Z", all_day: true },
        ],
      },
    ],
    tours: { state: "empty", reason: null, items: [] },
  };
  const ranges: string[] = [];
  let answer: Reply = () => november;
  await routeApp(page, server.origin, ranges, () => answer());
  await page.request.post(`${server.origin}/api/test/seed`, {
    data: { namespace: "calendar-meetings-november", reset: true },
  });

  await page.goto(`${app}/calendar?view=week&d=2026-11-08&day=2026-11-10`);
  await expect(page.locator("#calCount")).toHaveText("3 events");
  const panel = page.locator("#dayPanelBody .cal-day-entry");
  await expect(panel.locator("h3")).toHaveText(["Budget call"]);
  await expect(panel.locator(".cal-agenda-time")).toHaveText(["9:00 AM"]);
  await page.locator('#calGrid [data-select-day="2026-11-11"]').click();
  await expect(panel.locator("h3")).toHaveText(["Office closed"]);
  await expect(panel.locator(".cal-agenda-time")).toHaveText(["All day"]);

  answer = () => new Response("{}", { status: 503 });
  await page.locator("#calRefresh").click();
  await expect(page.locator("#calNotices")).toHaveText("Calendar could not refresh. Try again.Retry");
  await expect(page.locator("#calCount")).toHaveText("3 events");
  await expect(panel.locator("h3")).toHaveText(["Office closed"]);
  await expect(page.locator(".cal-chip", { hasText: "Budget call" }).locator(".cal-chip-time")).toHaveText("9a");

  answer = () => november;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.locator("#calNotices")).toBeEmpty();
  assert.equal(ranges.length, 3, "Refresh and Retry each read the meetings again");
});

test("Calendar keeps adjacent today legible and touch views steady", async (t) => {
  const outDir = await temporaryDirectory("calendar-layout-", t);
  await buildArtifact({ root, outDir, commit: "0".repeat(40) });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  const seed = (page: Page) =>
    page.request.post(`${server.origin}/api/test/seed`, { data: { namespace: "calendar-layout", reset: true } });

  for (const width of [390, 1440])
    for (const theme of ["light", "dark"])
      await t.test(`adjacent today at ${width}px in ${theme}`, async (t) => {
        const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
        t.after(() => page.close());
        await page.clock.setFixedTime(new Date("2026-12-27T15:00:00Z"));
        await page.addInitScript((theme) => {
          localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
        }, theme);
        await routeApp(page, server.origin, [], () => meetings);
        await seed(page);
        await page.goto(`${app}/calendar?view=month&d=2026-12-27`);
        await expect(page.locator("#calGrid")).toHaveAttribute("aria-busy", "false");
        await page.getByRole("button", { name: "Next month" }).click();
        await expect(page.locator("#calPeriod")).toHaveText("January 2027");
        await expect(page.locator("#calGrid")).toHaveAttribute("aria-busy", "false");
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

        const day = page.locator('#calGrid [data-out-month="true"] .cal-day-num[data-today="true"]');
        await expect(day).toBeVisible();
        await expect(day).toHaveText("27");
        const ink = await day.evaluate((node) => {
          const sample = document.createElement("span");
          node.append(sample);
          const color = (token: string) => {
            sample.style.color = `var(${token})`;
            return getComputedStyle(sample).color;
          };
          const style = getComputedStyle(node);
          const result = {
            actual: style.color,
            onAccent: color("--on-accent"),
            muted: color("--cal-out-month-ink"),
            quiet: color("--fg-3"),
            weight: style.fontWeight,
            strong: style.getPropertyValue("--font-weight-strong").trim(),
          };
          sample.remove();
          return result;
        });
        assert.equal(ink.actual, ink.onAccent);
        assert.notEqual(ink.actual, ink.muted);
        assert.notEqual(ink.actual, ink.quiet);
        assert.equal(ink.weight, ink.strong);
      });

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 820, height: 1180 },
  ]) {
    await t.test(`pending meetings at ${viewport.width}px`, async (t) => {
      const page = await browser.newPage({ viewport, hasTouch: true, reducedMotion: "reduce" });
      t.after(() => page.close());
      await page.clock.setFixedTime(new Date("2026-12-27T15:00:00Z"));
      const initialRead = Promise.withResolvers<void>();
      let pending = initialRead.promise;
      await routeApp(
        page,
        server.origin,
        [],
        async () => {
          await pending;
          return meetings;
        },
        () => ({
          ...dates,
          critical_dates: dates.critical_dates.slice(0, 1).map((date) => ({
            ...date,
            due_on: "2027-01-13",
          })),
        }),
      );
      await seed(page);
      const state = page.locator("#calState");
      const headings = page.locator("#calAgenda .cal-agenda-day");
      const checkListMessage = async () => {
        await expect(headings.first()).toBeVisible();
        await expect(page.locator(".app-phone-navigation")).toBeVisible();
        await expect(state).toBeVisible();
        await expect(state).toHaveText("Reading Calendar…");
        return state.locator("p").evaluate((message) => {
          const text = document.createRange();
          text.selectNodeContents(message);
          const box = text.getBoundingClientRect();
          const navigation = document.querySelector(".app-phone-navigation")?.getBoundingClientRect();
          const clearOfHeadings = Array.from(document.querySelectorAll("#calAgenda .cal-agenda-day")).every(
            (heading) => {
              const bounds = heading.getBoundingClientRect();
              return box.bottom <= bounds.top || box.top >= bounds.bottom;
            },
          );
          // Probe painting without making the status intercept touches in the app.
          message.style.pointerEvents = "auto";
          try {
            const y = box.top + box.height / 2;
            return {
              hits: [box.left + 1, box.left + box.width / 2, box.right - 1].filter(
                (x) => document.elementFromPoint(x, y) === message,
              ).length,
              clearOfHeadings,
              aboveBottomBar: box.bottom <= (navigation?.top ?? innerHeight),
            };
          } finally {
            message.style.pointerEvents = "";
          }
        });
      };
      let firstOpen: Awaited<ReturnType<typeof checkListMessage>>;
      try {
        await page.goto(`${app}/calendar?view=list&d=2026-12-27`);
        await expect(headings.first()).toContainText("Today");
        firstOpen = await checkListMessage();
      } finally {
        initialRead.resolve();
      }
      await expect(state).toBeHidden();
      const top = async (selector: string) =>
        page.locator(selector).evaluate((node) => node.getBoundingClientRect().top + scrollY);
      const jumps: { action: string; surface: string; pixels: number }[] = [];
      const weekSteps: Awaited<ReturnType<typeof checkListMessage>>[] = [];
      for (const [action, surfaces] of [
        ["Next week", ["#calStrip", "#calAgenda"]],
        ["Next week", ["#calStrip", "#calAgenda"]],
        ["Month", ["#calGrid", "#calAgenda"]],
        ["Next month", ["#calGrid", "#calAgenda"]],
        ["Week", ["#calGrid"]],
        ["Next week", ["#calGrid"]],
      ] as const) {
        const read = Promise.withResolvers<void>();
        pending = read.promise;
        let loadingTop: { surface: string; y: number }[];
        try {
          await page.getByRole("button", { name: action, exact: true }).click();
          await expect(state).toBeVisible();
          await expect(state).toHaveText("Reading Calendar…");
          if (surfaces[0] === "#calStrip") weekSteps.push(await checkListMessage());
          loadingTop = await Promise.all(surfaces.map(async (surface) => ({ surface, y: await top(surface) })));
        } finally {
          read.resolve();
        }
        await expect(state).toBeHidden();
        for (const { surface, y } of loadingTop) {
          const pixels = y - (await top(surface));
          if (pixels !== 0) jumps.push({ action, surface, pixels });
        }
      }
      assert.deepEqual(jumps, [], "No Calendar surface moves while loading");
      const visible = { hits: 3, clearOfHeadings: true, aboveBottomBar: true };
      assert.deepEqual({ firstOpen, weekSteps }, { firstOpen: visible, weekSteps: [visible, visible] });
    });

    await t.test(`full-board messages at ${viewport.width}px`, async (t) => {
      const page = await browser.newPage({ viewport, hasTouch: true, reducedMotion: "reduce" });
      t.after(() => page.close());
      await routeApp(
        page,
        server.origin,
        [],
        () => meetings,
        () => new Response(null, { status: 503 }),
      );
      await seed(page);
      await page.goto(`${app}/calendar?view=month&d=2026-12-27`);
      const state = page.locator("#calState");
      await expect(state).toHaveText("Calendar unavailable. Refresh.");
      await expect(state).toBeVisible();
      await expect(page.locator("#calGrid")).toBeHidden();
      await expect(page.locator("#calAgenda")).toBeHidden();
      assert(
        await state.evaluate(
          (node) => node.getBoundingClientRect().bottom <= (node.parentElement?.getBoundingClientRect().bottom ?? 0),
        ),
        "The board has room for the Calendar message",
      );
      // The shared session shell redirects on 403, so exercise Calendar's fallback link in the same board state.
      await state.locator("p").evaluate((node) => {
        const link = document.createElement("a");
        link.href = "/auth/login?return_to=%2Fcalendar";
        link.textContent = "Sign in";
        node.replaceChildren("Your session has ended. ", link);
      });
      await state.getByRole("link", { name: "Sign in" }).click();
      await expect(page.getByRole("heading", { name: "Fixture sign in required" })).toBeVisible();
    });
  }
});
