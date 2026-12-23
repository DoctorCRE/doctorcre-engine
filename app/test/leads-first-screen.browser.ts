import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import test from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { contrastRatio } from "../src/ui/js/visual-system.ts";
import { chromium, quietLiveSocket } from "./browser-harness.ts";
import { chooseFilter, routeLeads } from "./leads-browser-fixture.ts";
import { detail, emptyQuietFollowUps, id, lead, workspace } from "./leads-workspace-fixture.ts";

const stages = ["new", "qualified", "outreach_active", "engaged", "nurture_drip", "opportunity"];
const cities = [
  ["Pensacola", "FL"],
  ["Mobile", "AL"],
  ["Gulf Breeze", "FL"],
  ["Destin", "FL"],
  ["Daphne", "AL"],
];
const { reachability } = JSON.parse(
  await readFile(new URL("./fixtures/lead-reachability/producer.json", import.meta.url), "utf8"),
).cases.reachable;

// Every board stage is populated, New has more than five leads, and Contact evidence has both kinds.
function fullBoard(boardStages = stages) {
  const board = workspace();
  board.leads = boardStages.flatMap((stage, s) =>
    Array.from({ length: stage === "new" ? 14 : 6 }, (_, n) => {
      const number = s * 20 + n + 1;
      const [city, state] = cities[number % cities.length] ?? [];
      return lead(number, {
        doctor_name: `Synthetic practice ${number}`,
        stage,
        city,
        state,
        specialty: number % 2 ? "Dental" : "Veterinary",
        owner: number % 3 ? "example-partner" : null,
        ...(number % 4 ? {} : { reachability }),
      });
    }),
  );
  return board;
}

async function openBoard(
  width: number,
  height: number,
  getBoard: typeof workspace = fullBoard,
  reducedMotion: "reduce" | "no-preference" = "reduce",
) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion });
  await page.addInitScript(() => localStorage.setItem("doctorcre:today:/leads", "open"));
  await routeLeads(page, { getBoard });
  await page.goto("http://localhost/leads");
  await page.locator("#leadBoard :is(.lead-card, .lead-row)").first().waitFor();
  return { browser, page };
}

async function capture(page: Page, name: string) {
  const directory = process.env.LEADS_SCREENSHOT_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${name}.png` });
}

const screen = (page: Page) =>
  page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect();
    const main = document.getElementById("appMainSlot") ?? document.documentElement;
    const columns = box("#leadBoard .stage-columns");
    const board = box("#leadBoard");
    return {
      pageScroll: document.documentElement.scrollHeight - innerHeight,
      mainScroll: main.scrollHeight - main.clientHeight,
      board: { top: board.top, bottom: board.bottom, height: board.height },
      bandCenters: ["#leadView", "#ownerScope", "#quietFilter", "#leadSearch", "#leadFilter"].map((selector) => {
        const { top, height } = box(selector);
        return Math.round(top + height / 2);
      }),
      columns: { left: columns.left, right: columns.right },
      lanes: [...document.querySelectorAll<HTMLElement>("#leadBoard .stage-column")]
        .map((node) => ({
          stage: node.dataset.stage,
          rect: node.getBoundingClientRect(),
          edge: getComputedStyle(node).borderTopWidth,
        }))
        .filter(({ rect }) => rect.width > 0)
        .map(({ stage, rect, edge }) => ({ stage, left: rect.left, right: rect.right, width: rect.width, edge })),
    };
  });

const laneStages = stages.filter((stage) => stage !== "nurture_drip");

test("Fresh inquiries reach the first five in every Leads lane", async (t) => {
  const { browser, page } = await openBoard(1440, 900, () => ({
    ...workspace(),
    leads: laneStages.flatMap((stage, lane) =>
      Array.from({ length: 6 }, (_, index) =>
        lead(lane * 10 + index + 1, {
          stage,
          ...(index === 5 ? { doctor_name: `Zinnia ${stage} practice`, new_inquiry: true } : {}),
        }),
      ),
    ),
  }));
  t.after(() => browser.close());
  for (const stage of laneStages) {
    const lane = page.locator(`.stage-column[data-stage="${stage}"]`);
    await expect(lane.locator(".lead-card")).toHaveCount(5);
    await expect(lane.locator("[data-lead-name]").first()).toHaveText(`Zinnia ${stage} practice`);
    await expect(lane.getByText("New inquiry", { exact: true })).toHaveCount(1);
  }
});

for (const width of [1440, 390])
  test(`Needs attention matches the worked lead scope at ${width}px`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 }, timezoneId: "UTC" });
    await page.clock.setFixedTime(new Date("2026-12-12T05:59:59Z"));
    await routeLeads(page, {
      getBoard: () => ({
        ...workspace(),
        leads: [
          lead(1, { doctor_name: "Aspen Practice" }),
          lead(2, { doctor_name: "Birch Practice", next_action_date: "2026-12-12" }),
          lead(3, { doctor_name: "Cedar Practice" }),
          lead(4, { doctor_name: "Dogwood Practice" }),
          lead(5, { doctor_name: "Elm Practice" }),
          lead(6, { doctor_name: "Hawthorn Practice", next_action_date: "2026-12-11" }),
          lead(7, { doctor_name: "Iris Practice", next_action_date: "2026-12-11" }),
          lead(8, { doctor_name: "Willow Practice", new_from_email: true }),
          lead(9, { doctor_name: "Yarrow Practice", next_action_date: "2026-12-08", owner: "example-partner" }),
          lead(10, { doctor_name: "Zinnia Practice", new_inquiry: true, new_from_email: true }),
          lead(11, { doctor_name: "Nurture Practice", stage: "nurture_drip", new_inquiry: true }),
        ],
      }),
      getQuiet: () => ({
        ...emptyQuietFollowUps(),
        proposals: [1, 10].map((n) => ({
          subject_type: "lead",
          subject_id: id(n),
          ref: `L-${n}`,
          name: `Example ${n}`,
          basis: "last_contact",
          anchor_on: "2026-10-01",
          due_on: "2026-11-15",
          days_overdue: 26,
        })),
      }),
    });
    await page.goto("http://localhost/leads");
    const attention = page.locator("#quietFilter");
    const rows = page.locator("#leadBoard [data-lead-name]");
    const prioritized = ["Zinnia", "Willow", "Yarrow", "Hawthorn", "Iris"].map((name) => `${name} Practice`);
    const ordinary = ["Aspen", "Birch", "Cedar", "Dogwood", "Elm"].map((name) => `${name} Practice`);
    await expect(attention).toHaveAccessibleName("Needs attention, 6");
    await expect(page.locator(`#leadBoard [data-lead-id="${id(10)}"] .lead-badge`)).toHaveText("Follow-up late");
    await expect(page.locator(`#leadBoard [data-lead-id="${id(6)}"] .lead-badge`)).toHaveText("Next step due today");
    if (width === 1440) {
      await expect(rows).toHaveText(prioritized);
      await page.locator("#leadView").getByRole("button", { name: "List", exact: true }).click();
      await expect(attention).toHaveAccessibleName("Needs attention, 7");
      await expect(rows).toHaveText([prioritized[0] ?? "", "Nurture Practice", ...prioritized.slice(1), ...ordinary]);
      await page.locator("#leadView").getByRole("button", { name: "Board" }).click();
    } else {
      await expect(rows).toHaveText([...prioritized, ...ordinary]);
    }
    await attention.click();
    await expect(page.locator("#leadCount")).toHaveText("6 leads");
    await expect(rows).toHaveText(width === 1440 ? prioritized : [...prioritized, "Aspen Practice"]);
    await chooseFilter(page, "owner", "unclaimed");
    await expect(attention).toHaveAccessibleName("Needs attention, 5");
    await page.locator("#leadSearch").fill("Birch");
    await expect(attention).toHaveAccessibleName("Needs attention, 0");
    await page.clock.setFixedTime(new Date("2026-12-12T06:00:00Z"));
    await page.locator("#leadSearch").fill("Birch Practice");
    await expect(attention).toHaveAccessibleName("Needs attention, 1");
    await expect(rows).toHaveText(["Birch Practice"]);
    await page.locator("#leadSearch").fill("");
    await page.getByRole("button", { name: "1 in Nurture" }).click();
    await expect(attention).toHaveAccessibleName("Needs attention, 1");
    await expect(rows).toHaveText(["Nurture Practice"]);
    if (width === 1440) assert.equal((await screen(page)).pageScroll, 0);
  });

for (const width of [390, 1440])
  test(`Needs attention puts new interest and dated work first across stages at ${width}px`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    await quietLiveSocket(page);
    await page.clock.setFixedTime(new Date("2026-12-12T16:00:00Z"));
    const routine = Array.from({ length: 36 }, (_, index) => index + 100);
    const email = { new_from_email: true };
    const source = {
      id: id(800),
      kind: "email",
      occurred_at: "2026-12-10T10:00:00Z",
      summary: "A request for dental space",
      detail: "Please help me find a new clinic.",
    };
    await routeLeads(page, {
      getBoard: () => ({
        ...workspace(),
        leads: [
          ...routine.map((n) => lead(n)),
          lead(1, { next_action_date: "2026-12-11" }),
          lead(3, { stage: "engaged", next_action_date: "2026-12-08", owner: "example-partner" }),
          lead(2, { stage: "qualified", next_action_date: "2026-12-08" }),
          lead(4, { stage: "opportunity", next_action_date: "2026-12-05" }),
          lead(5, { stage: "outreach_active", ...email }),
          lead(6, { stage: "engaged", new_inquiry: true, new_from_email: true, next_action_date: "2026-12-10" }),
          lead(7, { stage: "nurture_drip", next_action_date: "2026-12-12" }),
          lead(8),
        ],
      }),
      getQuiet: () => ({
        ...emptyQuietFollowUps(),
        proposals: [...routine, 6].map((n) => ({
          subject_type: "lead",
          subject_id: id(n),
          ref: `L-${n}`,
          name: `Dr. Example ${n}`,
          basis: "last_contact",
          anchor_on: "2026-10-01",
          due_on: "2026-11-15",
          days_overdue: 27,
        })),
      }),
      getDetail: (row) => ({ ...detail(row), source_email: row?.id === id(5) ? source : null }),
      saveLead: (leadId, args) => {
        assert.equal(leadId, id(5));
        assert.equal(args.action, "acknowledge_email");
        email.new_from_email = false;
        return Response.json({ ok: true, lead_id: leadId });
      },
    });
    await page.goto("http://localhost/leads");
    const desktop = width === 1440;
    if (desktop) await page.locator("#leadView").getByRole("button", { name: "List", exact: true }).click();
    const board = page.locator("#leadBoard");
    const rows = board.locator("[data-lead-name]");
    const names = (numbers: number[]) => numbers.map((n) => `Dr. Example ${n}`);
    const row = (n: number) =>
      board.getByRole("listitem").filter({ has: page.getByRole("button", { name: `Dr. Example ${n}`, exact: true }) });
    const ordered = [6, 5, 4, 3, 2, 1, ...(desktop ? [7] : [])];
    const count = ordered.length + routine.length;
    const filter = page.locator("#quietFilter");
    await expect(filter).toHaveAccessibleName(`Needs attention, ${count}`);
    await filter.click();
    await expect(page.locator("#leadCount")).toHaveText(`${count} leads`);
    assert.deepEqual((await rows.allTextContents()).slice(0, ordered.length), names(ordered));
    await expect(rows).toHaveText(names([...ordered, ...routine]));
    await expect(board.getByRole("list")).toHaveCount(1);
    await expect(row(6).getByText("Engaged", { exact: true })).toBeVisible();
    await expect(row(6).locator(".lead-badge")).toHaveText(["Follow-up late"]);
    await expect(row(3).getByRole("button")).toHaveAccessibleDescription(/Engaged.*Example-partner/);
    await expect(row(4).getByText("Opportunity", { exact: true })).toBeVisible();
    await expect(row(4).getByRole("button", { name: "Claim" })).toBeEnabled();
    await expect(row(1).getByRole("button", { name: "Claim" })).toBeEnabled();
    await expect(row(100).getByText("New", { exact: true })).toBeVisible();

    await chooseFilter(page, "owner", "example-partner");
    await expect(rows).toHaveText(names([3]));
    await chooseFilter(page, "owner", "");
    await chooseFilter(page, "stage", "opportunity");
    await expect(rows).toHaveText(names([4]));
    await page.getByRole("button", { name: "Remove filter: Opportunity" }).click();

    const mail = row(5).getByRole("button", { name: "Dr. Example 5" });
    await mail.focus();
    await page.keyboard.press("Enter");
    const pane = page.getByRole("dialog", { name: "Dr. Example 5" });
    await expect(pane.getByText(source.summary)).toBeVisible();
    await expect(filter).toHaveAccessibleName(`Needs attention, ${count - 1}`);
    await expect(rows).toHaveText(names([6, ...ordered.slice(2), ...routine]));
    await expect(pane.getByText(source.summary)).toBeVisible();
    await page.locator("#closeDetail").click();

    await filter.click();
    await expect(board.getByRole("heading")).toHaveText([/^New /, /^Outreach active /]);
    await expect(rows).toHaveText(
      names(desktop ? [6, 4, 3, 2, 1, 7, ...routine, 8, 5] : [6, 4, 3, 2, 1, ...routine.slice(0, 5), 5]),
    );
  });

test("Needs attention keeps keyboard focus and the reading pane through quiet follow-up refreshes", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await quietLiveSocket(page);
  const pending = Promise.withResolvers<unknown>();
  t.after(() => pending.resolve(emptyQuietFollowUps()));
  let refuse = false;
  await routeLeads(page, {
    getBoard: () => ({ ...workspace(), leads: [lead(1, { new_inquiry: true }), lead(2)] }),
    getQuiet: () => (refuse ? { error: "database_unavailable" } : pending.promise),
  });
  await page.goto("http://localhost/leads");
  const filter = page.getByRole("button", { name: "Needs attention, 1", exact: true });
  const board = page.locator("#leadBoard");
  await filter.click();
  const inquiry = board.getByRole("button", { name: "Dr. Example 1", exact: true });
  await inquiry.focus();
  pending.resolve({
    ...emptyQuietFollowUps(),
    proposals: [
      {
        subject_type: "lead",
        subject_id: id(2),
        ref: "L-2",
        name: "Dr. Example 2",
        basis: "last_contact",
        anchor_on: "2026-10-01",
        due_on: "2026-11-15",
        days_overdue: 26,
      },
    ],
  });
  await expect(page.locator("#leadCount")).toHaveText("2 leads");
  await expect(inquiry).toBeFocused();

  await board.getByRole("button", { name: "Dr. Example 2", exact: true }).click();
  const detail = page.getByRole("dialog", { name: "Dr. Example 2" });
  await expect(detail.getByText(/Follow-up due/)).toBeVisible();
  refuse = true;
  await page.locator("#refreshBoard").click();
  await expect(page.locator("#quietStatus")).toHaveText("Quiet leads unavailable. Refresh to try again.");
  await expect(filter).toHaveAttribute("aria-pressed", "true");
  await expect(board.locator("[data-lead-name]")).toHaveText(["Dr. Example 1"]);
  await expect(detail).toBeVisible();
});

for (const [width, height] of [
  [1280, 800],
  [1440, 900],
] as const)
  test(`Leads board fills the first screen without a page scroll at ${width}x${height}`, async (t) => {
    const { browser, page } = await openBoard(width, height);
    t.after(() => browser.close());
    await capture(page, `leads-${width}x${height}`);
    const layout = await screen(page);
    const detail = JSON.stringify(layout);
    assert.equal(layout.pageScroll, 0, detail);
    assert.ok(layout.mainScroll <= 0, `the main region does not scroll: ${detail}`);
    assert.equal(new Set(layout.bandCenters).size, 1, `the band holds one row: ${detail}`);
    if (width === 1440) {
      const heights = await page
        .locator("#ownerScope, #leadSearch")
        .evaluateAll((controls) => controls.map((control) => control.getBoundingClientRect().height));
      assert.deepEqual(heights, [28, 28], "owner scope and search share the same height");
    }
    assert.ok(layout.board.top <= 140, `the board starts near the top: ${detail}`);
    assert.ok(
      layout.board.bottom <= height && layout.board.height >= height / 2,
      `the board fills the height: ${detail}`,
    );
    assert.deepEqual(
      layout.lanes.map((lane) => lane.stage),
      laneStages,
      "five lanes; Nurture waits in the list",
    );
    assert.ok(
      layout.lanes.every((lane) => lane.width >= 172 && lane.edge === "0px"),
      `every lane is borderless and readable: ${detail}`,
    );
    const lane = page.locator('.stage-column[data-stage="new"]');
    await lane.getByRole("button", { name: "Show all 14 New leads", exact: true }).click();
    const stack = await lane.evaluate((node) => ({
      overflow: node.scrollHeight - node.clientHeight,
      bottom: node.getBoundingClientRect().bottom,
    }));
    assert.ok(stack.overflow > 0 && stack.bottom <= height, `the lane scrolls inside itself: ${JSON.stringify(stack)}`);
    assert.ok((await screen(page)).mainScroll <= 0, "expanding a lane does not scroll the page");
  });

test("Leads at 1280x640 anchors every card's owner on its last row", async (t) => {
  const { browser, page } = await openBoard(1280, 640, () => {
    const board = fullBoard();
    return {
      ...board,
      leads: board.leads.map((lead, index) => (index === 0 ? { ...lead, new_from_email: true } : lead)),
    };
  });
  t.after(() => browser.close());
  const cards = await page.evaluate(() =>
    [...document.querySelectorAll("#leadBoard .lead-card")].map((card) => {
      const box = card.getBoundingClientRect();
      const meta = card.querySelector(".v2-card-meta")?.getBoundingClientRect();
      const source = card.querySelector(".lead-source[id]")?.getBoundingClientRect();
      if (!meta) throw Error("Missing card owner or Claim");
      return {
        claim: card.querySelector("[data-claim]") !== null,
        tags: card.querySelector(".lead-badge") !== null,
        meta: meta.height,
        metaRight: box.right - meta.right,
        metaBottom: box.bottom - meta.bottom,
        centers: source && Math.abs(source.top + source.height / 2 - (meta.top + meta.height / 2)),
        title: card.querySelector(".v2-card-title")?.getBoundingClientRect().height ?? 0,
        height: box.height,
      };
    }),
  );
  assert.equal(
    await page.locator(".lead-card .lead-unclaimed").count(),
    0,
    "unclaimed active leads offer Claim consistently",
  );
  const lane = page.locator('.stage-column[data-stage="new"]');
  const cue = () => lane.evaluate((node) => getComputedStyle(node, "::after").display);
  await expect.poll(cue).toBe("block");
  await lane.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await expect.poll(cue).toBe("none");
  assert.ok(cards.some((card) => card.claim) && cards.some((card) => !card.claim), JSON.stringify(cards));
  assert.ok(
    cards.some((card) => card.tags),
    "the fixture includes cards with tags",
  );
  for (const card of cards) {
    const layout = JSON.stringify(card);
    assert.equal(card.meta, card.claim ? 28 : 20, layout);
    assert.ok(Math.abs(card.metaRight - 8) <= 0.5, layout);
    assert.ok(card.metaBottom >= 7.5 && card.metaBottom <= 16, layout);
    if (card.centers !== undefined) assert.ok(card.centers <= 12, layout);
  }
});

for (const width of [1280, 1440])
  test(`Leads opens on the whole board with nothing selected at ${width}; a click opens the pane and Escape returns`, async (t) => {
    const { browser, page } = await openBoard(width, 800);
    t.after(() => browser.close());
    const view = () =>
      page.evaluate(() => {
        const dialog = document.getElementById("leadDetail");
        if (!(dialog instanceof HTMLDialogElement)) throw new Error("the lead pane is missing");
        const board = document.getElementById("leadBoard")?.getBoundingClientRect() ?? new DOMRect();
        return {
          open: dialog.open,
          selected: document.querySelectorAll(".lead-card.is-selected").length,
          toggle: document.getElementById("leadPaneToggle")?.getAttribute("aria-pressed"),
          url: location.search,
          boardRight: Math.round(board.right),
        };
      });
    await page.locator("#leadBoard .lead-card").nth(1).waitFor();
    const start = await view();
    assert.deepEqual(
      { ...start, boardRight: undefined },
      {
        open: false,
        selected: 0,
        toggle: "false",
        url: "",
        boardRight: undefined,
      },
    );
    assert.ok(start.boardRight > width - 400, `the board takes the whole width: ${start.boardRight}`);
    const closedWidths = await page
      .locator("#leadBoard .stage-column")
      .evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().width)));
    const lanes = await page
      .locator("#leadBoard .stage-columns, #leadBoard .stage-column")
      .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).scrollbarWidth));
    assert.ok(
      lanes.length > 1 && lanes.every((value) => value === "none"),
      `no drawn lane scrollbars, as on Deals: ${lanes}`,
    );

    await page
      .locator("#leadBoard .lead-card .lead-open")
      .filter({ hasText: /^Synthetic practice 2$/ })
      .click();
    await page
      .locator("#detailTitle")
      .filter({ hasText: /^Synthetic practice 2$/ })
      .waitFor();
    const opened = await view();
    assert.equal(opened.open, true);
    assert.equal(opened.selected, 1);
    assert.ok(opened.boardRight <= start.boardRight - 399, `the pane sits beside the board: ${opened.boardRight}`);
    if (width === 1440) {
      const well = page.locator("#leadBoard .stage-columns");
      const whole = await page.locator("#leadBoard .stage-columns").evaluate((well) => {
        const edge = well.getBoundingClientRect().right;
        return [...well.querySelectorAll(".stage-column")].filter((lane) => lane.getBoundingClientRect().right <= edge)
          .length;
      });
      assert.ok(whole >= 3, `whole lanes keep their width beside the pane: ${whole}`);
      const widths = await well.evaluate((node) =>
        [...node.querySelectorAll(".stage-column")].map((lane) => Math.round(lane.getBoundingClientRect().width)),
      );
      assert.deepEqual(widths, closedWidths, "opening a lead never squeezes the lanes");
      const cue = () => well.evaluate((node) => getComputedStyle(node, "::after").display);
      await expect.poll(cue).toBe("grid");
      await well.evaluate((node) => {
        node.scrollLeft = node.scrollWidth;
      });
      await expect.poll(cue).toBe("none");
    }

    await page.keyboard.press("Escape");
    await page.waitForFunction(() => {
      const dialog = document.getElementById("leadDetail");
      return dialog instanceof HTMLDialogElement && !dialog.open;
    });
    const closed = await view();
    assert.equal(closed.open, false);
    assert.equal(closed.boardRight, start.boardRight, "closing returns the whole board");
  });

test("opening a lead slides the pane in and settles the board", async (t) => {
  for (const motion of ["no-preference", "reduce", "app reduced"] as const) {
    await t.test(motion, async (t) => {
      const { browser, page } = await openBoard(1440, 900, fullBoard, motion === "reduce" ? motion : "no-preference");
      t.after(() => browser.close());
      if (motion === "app reduced") {
        await page.evaluate(() => {
          document.documentElement.dataset.motion = "reduced";
        });
      }
      const result = await page
        .locator("#leadBoard .lead-card .lead-open")
        .first()
        .evaluate(async (button) => {
          if (!(button instanceof HTMLElement)) throw Error("Missing lead opener");
          button.click();
          const pane = document.querySelector<HTMLDialogElement>("#leadDetail");
          const board = document.querySelector(".lead-main");
          if (!pane?.open || !board) throw Error("The board and docked pane must be open");
          const animations = document
            .getAnimations()
            .filter(
              ({ effect }) => effect instanceof KeyframeEffect && (effect.target === board || effect.target === pane),
            );
          const lane = board.querySelector(".stage-column");
          const movingLane = Boolean(lane?.getAnimations().length);
          const targets = animations
            .map((animation) => (animation instanceof CSSAnimation ? animation.animationName : "board"))
            .sort();
          const timing = animations.map(({ effect }) => Number(effect?.getComputedTiming().endTime));
          const effect = pane.getAnimations()[0]?.effect;
          const firstOpacity = effect instanceof KeyframeEffect ? Number(effect.getKeyframes()[0]?.opacity) : null;
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          const firstWidth = board.getBoundingClientRect().width;
          await Promise.all(animations.map(({ finished }) => finished));
          return {
            targets,
            timing,
            firstOpacity,
            movingLane,
            widthChange: board.getBoundingClientRect().width - firstWidth,
          };
        });
      assert.equal(result.movingLane, false, "the lanes hold their width while the pane opens");
      assert.deepEqual(result.targets, motion === "no-preference" ? ["board", "lead-pane-in"] : []);
      assert.ok(
        result.timing.every((end) => end <= 260),
        `animation end times: ${result.timing.join(", ")}`,
      );
      if (motion === "no-preference")
        assert.ok(result.firstOpacity !== null && result.firstOpacity >= 0.4, `first opacity: ${result.firstOpacity}`);
      assert.ok(Math.abs(result.widthChange) <= 0.5, `board width change: ${result.widthChange}px`);
    });
  }
});

test("Leads board well sits on the ground tone", async (t) => {
  const { browser, page } = await openBoard(1440, 900);
  t.after(() => browser.close());
  const tones = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--bg-app)";
    document.body.append(probe);
    const ground = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      ground,
      well: getComputedStyle(document.querySelector("#leadBoard .stage-columns") ?? document.body).backgroundColor,
    };
  });
  assert.equal(tones.well, tones.ground);
});

test("Leads connection warning is one line that keeps the board on screen", async (t) => {
  let fail = false;
  const { browser, page } = await openBoard(1440, 900, () => {
    if (fail) throw new Error("synthetic outage");
    return fullBoard();
  });
  t.after(() => browser.close());
  fail = true;
  await page.locator("#refreshBoard").click();
  const banner = page.locator("#leadBoardError");
  await banner.getByRole("button", { name: "Retry", exact: true }).waitFor();
  await capture(page, "leads-1440x900-connection-warning");
  const height = (await banner.boundingBox())?.height ?? 0;
  assert.ok(height <= 48, `the warning holds one line: ${height}`);
  const layout = await screen(page);
  assert.ok(layout.mainScroll <= 0 && layout.board.bottom <= 900, JSON.stringify(layout));
});

// Fourteen markets: more than one line of the territory strip holds at 1280 or 1440.
function manyMarkets() {
  const board = fullBoard();
  for (const [n, lead] of board.leads.entries()) Object.assign(lead, { city: `Town ${(n % 14) + 1}`, state: "FL" });
  return board;
}

const marketStrip = (page: Page) =>
  page.evaluate(async () => {
    // A resize reaches the "+N" label at the next frame; measure after it.
    await new Promise((settled) => requestAnimationFrame(() => requestAnimationFrame(settled)));
    const strip = document.getElementById("marketCounts")?.getBoundingClientRect() ?? new DOMRect();
    const chips = [...document.querySelectorAll("#marketCounts [data-market]")].map((chip) =>
      chip.getBoundingClientRect(),
    );
    const shown = chips.filter((chip) => chip.top < strip.bottom);
    return {
      sideways: (document.getElementById("marketCounts")?.scrollWidth ?? 0) > Math.ceil(strip.width),
      cut: shown.filter((chip) => chip.left < strip.left - 0.5 || chip.right > strip.right + 0.5).length,
      shown: shown.length,
      folded: chips.length - shown.length,
      more: document.getElementById("moreMarkets")?.checkVisibility()
        ? document.getElementById("moreMarkets")?.textContent
        : null,
    };
  });

for (const width of [1280, 1440])
  test(`Leads folds the markets that do not fit into a +N chip at ${width}`, async (t) => {
    const { browser, page } = await openBoard(width, 800, manyMarkets);
    t.after(() => browser.close());
    await capture(page, `leads-markets-${width}`);
    const strip = await marketStrip(page);
    assert.equal(strip.sideways, false, "the strip does not scroll sideways");
    assert.equal(strip.cut, 0, "no market chip is cut off");
    assert.ok(strip.shown >= 3 && strip.folded > 0, JSON.stringify(strip));
    assert.equal(strip.more, `+${strip.folded}`);
    await page.locator("#moreMarkets").click();
    await capture(page, `leads-markets-${width}-open`);
    const open = await marketStrip(page);
    assert.deepEqual([open.folded, open.cut, open.more], [0, 0, "Fewer"], "+N shows every market");
    assert.equal((await screen(page)).pageScroll, 0, "the page still does not scroll");
  });

// Two markets: the strip has room for both, so nothing folds.
function twoMarkets() {
  const board = fullBoard();
  for (const [n, lead] of board.leads.entries()) Object.assign(lead, { city: n % 2 ? "Mobile" : "Destin" });
  return board;
}

test("Leads shows a focused market chip's whole focus ring", async (t) => {
  const { browser, page } = await openBoard(1280, 800, twoMarkets);
  t.after(() => browser.close());
  await page.keyboard.press("Tab");
  await page.locator("#marketCounts [data-market]").first().focus();
  const ring = await page.evaluate(() => {
    const strip = document.getElementById("marketCounts");
    const chip = strip?.querySelector("[data-market]");
    if (!strip || !chip) throw new Error("no market chip");
    const style = getComputedStyle(chip);
    const reach = Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
    const box = chip.getBoundingClientRect();
    const clip = strip.getBoundingClientRect();
    return {
      outline: style.outlineStyle,
      ring: { top: box.top - reach, left: box.left - reach, bottom: box.bottom + reach, right: box.right + reach },
      clip: {
        top: clip.top + strip.clientTop,
        left: clip.left + strip.clientLeft,
        bottom: clip.top + strip.clientTop + strip.clientHeight,
        right: clip.left + strip.clientLeft + strip.clientWidth,
      },
    };
  });
  assert.notEqual(ring.outline, "none", "the chip shows a focus ring");
  const inside =
    ring.ring.top >= ring.clip.top &&
    ring.ring.left >= ring.clip.left &&
    ring.ring.bottom <= ring.clip.bottom &&
    ring.ring.right <= ring.clip.right;
  assert.ok(inside, `the strip does not clip the ring: ${JSON.stringify(ring)}`);
  assert.equal(await page.locator("#moreMarkets").isHidden(), true, "nothing folds");
  assert.equal(await page.locator("#moreMarkets").getAttribute("aria-label"), null, "a hidden +N chip has no label");
});

test("Leads becomes a grouped list with large targets at 390x844", async (t) => {
  const { browser, page } = await openBoard(390, 844, () => {
    const board = fullBoard();
    return {
      ...board,
      leads: board.leads.map((lead, index) => (index === 0 ? { ...lead, new_from_email: true } : lead)),
    };
  });
  t.after(() => browser.close());
  const first = page.locator("#leadBoard .lead-row .lead-open").first();
  await expect(first).toHaveAccessibleName("Synthetic practice 1");
  await expect(first).toHaveAccessibleDescription(/New from email/);
  await capture(page, "leads-390x844");
  const layout = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth > innerWidth,
    view: document.getElementById("leadBoard")?.dataset.view,
    lanes: document.querySelectorAll("#leadBoard .stage-column").length,
    groups: [...document.querySelectorAll("#leadBoard .lead-group-heading")].map((node) => node.textContent?.trim()),
    boardTop: document.getElementById("leadBoard")?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY,
    firstRow: document.querySelector("#leadBoard .lead-row")?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY,
    small: [...document.querySelectorAll<HTMLElement>("#appToolsSlot :is(button, input), #leadBoard :is(button, a)")]
      .filter((node) => node.checkVisibility())
      .map((node) => ({ text: node.textContent?.trim() || node.id, box: node.getBoundingClientRect() }))
      .filter(({ box }) => box.height < 44 || box.left < 0 || box.right > 390)
      .map(({ text }) => text),
  }));
  const detail = JSON.stringify(layout);
  assert.equal(layout.overflow, false, detail);
  assert.equal(layout.view, "list", detail);
  assert.equal(layout.lanes, 0, detail);
  assert.ok(layout.groups.length >= 5, `leads are grouped by stage: ${detail}`);
  assert.ok(layout.boardTop <= 200, `phone chrome stays within 200px: ${detail}`);
  assert.ok(layout.firstRow <= 232, `a lead starts just below the controls: ${detail}`);
  assert.deepEqual(layout.small, [], `every control is a whole 44px target: ${detail}`);
  const quiet = await page.locator("#quietFilter").boundingBox();
  const count = await page.locator("#leadCount").boundingBox();
  assert.ok(quiet && count && quiet.x + quiet.width + 24 <= count.x, "the quiet filter has room beside the count");
  const [search, filter, inquiries] = await Promise.all(
    ["#leadSearch", "#leadFilter", "#showInquiries"].map((selector) => page.locator(selector).boundingBox()),
  );
  assert.ok(search && filter && inquiries);
  assert.ok(search.width >= 140 && search.x >= 8, "Search has at least 140px inside the gutter");
  assert.equal(search.y, filter.y, "Search and Filter share a row");
  assert.equal(search.y, inquiries.y, "Inquiries shares the search row");
  assert.ok(quiet.y >= search.y + search.height && inquiries.x + inquiries.width <= 382);
  await expect(page.locator("#ownerScope")).toBeHidden();
  await expect(page.locator("#leadView")).toBeHidden();
  await page.locator("#leadFilter").click();
  const panel = page.getByRole("group", { name: "More lead filters" });
  await expect(panel.getByRole("group", { name: "Owner" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Call list", exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Unclaimed", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Unclaimed", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Remove filter: Unclaimed" }).click();
  await page.locator("#leadBoard .lead-row .lead-open").first().click();
  const sheet = await page.locator("#leadDetail").evaluate((dialog) => ({
    modal: dialog.matches(":modal"),
    sheet: dialog.classList.contains("v2-sheet"),
  }));
  assert.deepEqual(sheet, { modal: true, sheet: true }, "a phone reads a lead in a sheet");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
});

for (const theme of ["dark", "light"])
  test(`Claim text has AA contrast in the ${theme} theme, including disabled actions`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    for (const disabled of [true, false]) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await routeLeads(page, {
        getBoard: () => ({
          ...workspace(),
          leads: [lead(1, { base_version: disabled ? null : 1 })],
        }),
      });
      await page.goto("http://localhost/leads");
      const claim = page.locator(".lead-card [data-claim]").first();
      if (disabled) await expect(claim).toBeDisabled();
      else await expect(claim).toBeEnabled();
      const { foreground, background } = await claim.evaluate((button) => {
        const canvas = document.createElement("canvas");
        canvas.width = 2;
        canvas.height = 1;
        const pixel = canvas.getContext("2d");
        if (!pixel) throw new Error("Expected a canvas");
        const layers: string[] = [];
        for (let node = button.parentElement; node; node = node.parentElement)
          layers.unshift(getComputedStyle(node).backgroundColor);
        for (const layer of layers) {
          pixel.fillStyle = layer;
          pixel.fillRect(0, 0, 2, 1);
        }
        const style = getComputedStyle(button);
        pixel.globalAlpha = Number(style.opacity);
        pixel.fillStyle = style.backgroundColor;
        pixel.fillRect(0, 0, 1, 1);
        pixel.fillStyle = style.color;
        pixel.fillRect(1, 0, 1, 1);
        const hex = (x: number) =>
          `#${Array.from(pixel.getImageData(x, 0, 1, 1).data.slice(0, 3), (channel) => channel.toString(16).padStart(2, "0")).join("")}`;
        return { foreground: hex(1), background: hex(0) };
      });
      assert.ok(contrastRatio(foreground, background) >= 4.5, `${foreground} on ${background} (disabled: ${disabled})`);
      await page.close();
    }
  });

test("Leads asks for leads without waiting for the identity check", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await routeLeads(page, { getBoard: fullBoard });
  let release = () => {};
  const identity = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("http://localhost/auth/session", async (route) => {
    await identity;
    return route.fallback();
  });
  const boardRead = page.waitForResponse(
    (response) =>
      response.url() === "http://localhost/mcp" && response.request().postDataJSON()?.params?.name === "lead-board",
  );
  await page.goto("http://localhost/leads");
  await (await boardRead).finished();
  assert.equal(
    await page.locator("#leadBoard .lead-card").count(),
    0,
    "nothing renders before the identity check answers",
  );
  assert.equal(
    await page.evaluate(
      async (path) => (await import(path)).pageDocContext.snapshot().records.length,
      "/js/ui-doc-context.generated.js",
    ),
    0,
    "Ask Doc gets no leads before the identity check answers",
  );
  release();
  await page.locator("#leadBoard .lead-card").first().waitFor();
});

for (const width of [1280, 1440])
  test(`Leads filters show their whole selected text at ${width}`, async (t) => {
    const { browser, page } = await openBoard(width, 800);
    t.after(() => browser.close());
    await page.locator("#leadFilter").click();
    await page.locator("#leadFilterPanel").waitFor();
    await capture(page, `leads-${width}x800-filters`);
    const filters = await page.evaluate(() => {
      const context = document.createElement("canvas").getContext("2d");
      return [...document.querySelectorAll<HTMLSelectElement>("#leadFilterPanel select")]
        .filter((select) => select.offsetWidth)
        .map((select) => {
          const style = getComputedStyle(select);
          if (context) context.font = style.font;
          const text = select.selectedOptions[0]?.textContent ?? "";
          return {
            id: select.id,
            text,
            needed: (context?.measureText(text).width ?? 0) + Number.parseFloat(style.paddingLeft),
            width: select.clientWidth,
          };
        });
    });
    assert.ok(filters.length >= 3, JSON.stringify(filters));
    for (const filter of filters)
      assert.ok(filter.width >= filter.needed, `${filter.id} fits "${filter.text}": ${JSON.stringify(filter)}`);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollHeight - innerHeight),
      0,
      "the page does not scroll",
    );
  });

const style = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((node) => {
      const { backgroundColor, borderTopColor, borderTopWidth, opacity } = getComputedStyle(node);
      return { backgroundColor, borderTopColor, borderTopWidth, opacity };
    });

test("Leads cards carry one action: Claim, consistently on unclaimed leads across active lanes", async (t) => {
  const { browser, page } = await openBoard(1440, 900);
  t.after(() => browser.close());
  const cards = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("#leadBoard .lead-card")].map((card) => ({
      stage: card.closest<HTMLElement>("[data-stage]")?.dataset.stage,
      claim: card.querySelector("[data-claim]") !== null,
      unclaimed: card.querySelector(".v2-tag")?.textContent === "Unclaimed",
      owner: card.querySelector(".lead-owner .v2-avatar") !== null,
      buttons: [...card.querySelectorAll("button")].filter((button) => !button.matches(".lead-open")).length,
      handles: card.querySelectorAll(".drag-handle").length,
      sourceLines: card.querySelectorAll(".lead-source").length,
    })),
  );
  assert.ok(
    cards.some((card) => card.claim),
    "an unclaimed lead offers Claim",
  );
  for (const card of cards) {
    assert.equal(card.handles, 0, "no drag handle");
    assert.ok(card.buttons <= 1, `one card action at most: ${JSON.stringify(card)}`);
    assert.equal(card.sourceLines, 1, `one source block: ${JSON.stringify(card)}`);
    assert.ok(card.owner !== card.claim, `every active card shows either an owner or Claim: ${JSON.stringify(card)}`);
    assert.equal(card.unclaimed, false, `no dashed Unclaimed placeholder tag: ${JSON.stringify(card)}`);
  }
  const claim = page.locator(".lead-card [data-claim]").first();
  const before = await claim.evaluate((node) => getComputedStyle(node).opacity);
  assert.equal(before, "1", "Claim shows at rest, not on hover");
});

test("Leads Show all is quiet and markets are counted buttons", async (t) => {
  const { browser, page } = await openBoard(1440, 900);
  t.after(() => browser.close());
  const expand = await style(page, "[data-expand-stage]");
  assert.equal(expand.borderTopWidth, "0px", `Show all draws no box: ${JSON.stringify(expand)}`);
  assert.equal(expand.backgroundColor, "rgba(0, 0, 0, 0)", `Show all has no fill at rest: ${JSON.stringify(expand)}`);
  assert.equal(
    await page
      .locator("#marketCounts [data-market]")
      .first()
      .evaluate((node) => node.matches(".v2-btn") && node.querySelector(".v2-count") !== null),
    true,
    "a market is a button with its count",
  );
});

for (const width of [1440, 390])
  test(`Lead detail uses only the type scale at ${width}`, async (t) => {
    const { browser, page } = await openBoard(width, 900);
    t.after(() => browser.close());
    await page.locator("#leadBoard .lead-open").nth(1).click();
    await page.locator("#detailBody .detail-score").waitFor();
    const sizes = await page.locator("#leadDetail").evaluate((dialog) => {
      const found = new Set<string>();
      const walker = document.createTreeWalker(dialog, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        // Since your last visit is the shared card from since-last-visit.css, outside this screen.
        if (!node.textContent?.trim() || !parent?.checkVisibility() || parent.closest("#leadSinceLastVisit")) continue;
        found.add(getComputedStyle(parent).fontSize);
      }
      return [...found];
    });
    const tokens = await page.evaluate(() =>
      ["small", "body", "title", "figure"].map((name) => {
        const probe = document.createElement("span");
        probe.style.fontSize = `var(--font-size-${name})`;
        document.body.append(probe);
        const size = getComputedStyle(probe).fontSize;
        probe.remove();
        return size;
      }),
    );
    assert.deepEqual(
      sizes.filter((size) => !tokens.includes(size)),
      [],
      `only the type scale: ${JSON.stringify({ sizes, tokens })}`,
    );
  });

for (const width of [390, 1440])
  test(`Lead board filters work from the Filter panel at ${width}px`, async (t) => {
    const { browser, page } = await openBoard(width, 900);
    t.after(() => browser.close());
    await page.locator("#leadFilter").click();
    await page.locator("#stageFilter").selectOption("qualified");
    assert.equal(await page.getByRole("button", { name: "Views", exact: true }).count(), 0);
    assert.equal(await page.locator("#stageFilter").inputValue(), "qualified");
    await page.keyboard.press("Escape");
    await page.locator("#leadChips [data-chip]").first().waitFor();
    assert.equal(await page.locator("#leadFilter").getAttribute("aria-pressed"), "true", "Filter shows a filter is on");
  });

for (const theme of ["light", "dark"] as const)
  test(`Leads at 390x844 ${theme} shows every owner name whole in Filter`, async (t) => {
    const { browser, page } = await openBoard(390, 844);
    t.after(() => browser.close());
    await page.emulateMedia({ colorScheme: theme });
    await page.locator("#leadFilter").click();
    await expect(page.getByRole("group", { name: "Owner" })).toBeVisible();
    const band = await page.evaluate(() => {
      const scope = document.getElementById("ownerScope")?.getBoundingClientRect() ?? new DOMRect();
      return {
        owners: [...document.querySelectorAll<HTMLElement>("#ownerScope .v2-segment")].map((node) => ({
          name: node.textContent,
          whole: node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= scope.right + 0.5,
          height: node.getBoundingClientRect().height,
        })),
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    assert.ok(band.owners.length >= 3, JSON.stringify(band));
    for (const owner of band.owners) assert.ok(owner.whole && owner.height >= 44, JSON.stringify(owner));
    assert.equal(band.overflow, 0);
  });

const longPlaceCities = [
  ["Fort Walton Beach", "FL"],
  ["Panama City Beach", "FL"],
  ["Orange Beach", "AL"],
] as const;

function longPlaceBoard() {
  const board = workspace();
  board.leads = stages
    .filter((stage) => stage !== "nurture_drip")
    .flatMap((stage, s) =>
      Array.from({ length: stage === "new" ? 8 : 3 }, (_, n) => {
        const number = s * 20 + n + 1;
        const [city, state] = longPlaceCities[number % longPlaceCities.length] ?? longPlaceCities[0];
        return lead(number, {
          doctor_name:
            number === 1
              ? "Synthetic Comprehensive Behavioral Health and Multi-Specialty Coastal Practice Group Plaza"
              : `Synthetic practice ${number}`,
          stage,
          city,
          state,
          specialty: "Behavioral health",
          owner: number % 2 ? "example-partner" : null,
        });
      }),
    );
  return board;
}

for (const [label, width, height, openPane] of [
  ["1440x900 closed", 1440, 900, false],
  ["1440x900 with pane open", 1440, 900, true],
  ["1280x640", 1280, 640, false],
] as const)
  test(`Leads gives specialty and place readable space on cards at ${label}`, async (t) => {
    const { browser, page } = await openBoard(width, height, longPlaceBoard);
    t.after(() => browser.close());
    if (openPane) {
      await page.locator("#leadBoard .lead-card .lead-open").first().click();
      await page.locator("#leadDetail[open] #detailTitle").waitFor();
    }
    const sources = await page.evaluate(() => {
      const well = document.querySelector("#leadBoard .stage-columns")?.getBoundingClientRect();
      const probe = document.createElement("span");
      probe.style.lineHeight = "var(--line-height-small)";
      document.body.append(probe);
      const smallLine = Number.parseFloat(getComputedStyle(probe).lineHeight);
      probe.remove();
      const cards = [...document.querySelectorAll<HTMLElement>("#leadBoard .lead-card")].filter((card) => {
        const box = card.getBoundingClientRect();
        return card.checkVisibility() && (!well || (box.right > well.left + 1 && box.left < well.right - 1));
      });
      return {
        smallLine,
        cards: cards.map((card) => {
          const source = card.querySelector<HTMLElement>(".lead-source[id]");
          const specialty = source?.querySelector<HTMLElement>(".lead-specialty");
          const place = source?.querySelector<HTMLElement>(".lead-place");
          const canvas = document.createElement("canvas").getContext("2d");
          if (!specialty || !canvas) throw new Error("Expected a specialty and a canvas");
          canvas.font = getComputedStyle(specialty).font;
          return {
            text: source?.textContent ?? "",
            sourceHeight: source?.getBoundingClientRect().height ?? 0,
            hasPlace: Boolean(place),
            specialtyWidth: specialty.clientWidth,
            readableWidth: Math.ceil(canvas.measureText("Beh…").width),
            placeWidth: place?.clientWidth ?? 0,
          };
        }),
      };
    });
    assert.ok(sources.cards.length > 0);
    for (const card of sources.cards) {
      assert.equal(card.hasPlace, true, JSON.stringify(card));
      assert.ok(card.specialtyWidth >= card.readableWidth, `at least three letters fit: ${JSON.stringify(card)}`);
      assert.ok(card.placeWidth > 20, `place has room to render: ${JSON.stringify(card)}`);
      assert.ok(
        card.sourceHeight <= sources.smallLine + 1,
        `specialty and place stay on one line: ${JSON.stringify({ card, smallLine: sources.smallLine })}`,
      );
      assert.match(card.text, /^Behavioral health .+, [A-Z]{2}$/);
    }
  });

test("Leads clamps 90-character names to two pretty lines, ranks lane headings above card names, and aligns Show all", async (t) => {
  const { browser, page } = await openBoard(1440, 900, longPlaceBoard);
  t.after(() => browser.close());
  const metrics = await page.evaluate(() => {
    const textLeft = (node: Element | null) => {
      if (!node) throw Error("Missing element for text edge");
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        if (!text.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(text);
        return range.getBoundingClientRect().left;
      }
      throw Error("Missing text node");
    };
    const lane = document.querySelector('#leadBoard .stage-column[data-stage="new"]');
    const heading = lane?.querySelector(".v2-lane-heading");
    const title = lane?.querySelector(".lead-card .v2-card-title");
    const name = lane?.querySelector(".lead-card [data-lead-name]");
    const expand = lane?.querySelector("[data-expand-stage]");
    if (!heading || !title || !name || !expand) throw Error("Missing board elements");
    const titleStyle = getComputedStyle(title);
    return {
      nameLength: name.textContent?.length ?? 0,
      nameHeight: name.getBoundingClientRect().height,
      twoLines: Number.parseFloat(titleStyle.lineHeight) * 2,
      textWrapStyle: titleStyle.getPropertyValue("text-wrap-style"),
      headingWeight: getComputedStyle(heading).fontWeight,
      titleWeight: titleStyle.fontWeight,
      expandLeft: textLeft(expand),
      nameLeft: textLeft(name),
    };
  });
  assert.ok(metrics.nameLength >= 90, JSON.stringify(metrics));
  assert.ok(metrics.nameHeight <= metrics.twoLines + 0.5, JSON.stringify(metrics));
  assert.equal(metrics.textWrapStyle, "pretty", JSON.stringify(metrics));
  assert.equal(metrics.headingWeight, "600", JSON.stringify(metrics));
  assert.equal(metrics.titleWeight, "500", JSON.stringify(metrics));
  assert.ok(Math.abs(metrics.expandLeft - metrics.nameLeft) <= 0.5, JSON.stringify(metrics));
});

test("Leads places page tabs in the phone tab slot with 44px targets at 390x844", async (t) => {
  const { browser, page } = await openBoard(390, 844);
  t.after(() => browser.close());
  const tabs = await page.evaluate(() => {
    const host = document.getElementById("leadManagementTabs");
    return {
      parentId: host?.parentElement?.id ?? null,
      items: [...document.querySelectorAll<HTMLElement>("#leadManagementTabs .v2-tab")].map((tab) => {
        const box = tab.getBoundingClientRect();
        return { text: tab.textContent, width: box.width, height: box.height };
      }),
    };
  });
  assert.equal(tabs.parentId, "appTabsSlot", JSON.stringify(tabs));
  assert.equal(tabs.items.length, 5, JSON.stringify(tabs));
  for (const item of tabs.items) {
    assert.ok(item.width >= 44 && item.height >= 44, JSON.stringify(item));
  }
});

test("Leads SOPs tab hides the empty tabbar and aligns directly under the topbar at 1440x900", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  await routeLeads(page, { getBoard: fullBoard });
  await page.route("http://localhost/api/engine/lead-management/**", (route) =>
    route.fulfill({ json: { schema_version: "lead-sops.v1", sops: [] } }),
  );
  await page.goto("http://localhost/leads?tab=sops");
  await page.locator("#leadManagement:not([hidden])").waitFor();
  await page.locator('#leadManagementTabs [aria-current="page"]').waitFor();
  const layout = await page.evaluate(() => {
    const tabbar = document.querySelector(".app-layout-tabbar");
    const topbar = document.getElementById("appTopbar")?.getBoundingClientRect();
    const mainSlot = document.getElementById("appMainSlot");
    const slotBox = mainSlot?.getBoundingClientRect();
    const slotPaddingTop = mainSlot ? Number.parseFloat(getComputedStyle(mainSlot).paddingTop) : 0;
    const main = document.getElementById("leadManagement")?.getBoundingClientRect();
    const current = document.querySelector('#appTopbar #leadManagementTabs [aria-current="page"]')?.textContent;
    return {
      tabbarVisible: Boolean(tabbar?.checkVisibility()),
      slotGap: topbar && slotBox ? Math.abs(slotBox.top - topbar.bottom) : 999,
      mainGap: topbar && main ? Math.abs(main.top - (topbar.bottom + slotPaddingTop)) : 999,
      current,
    };
  });
  assert.equal(layout.tabbarVisible, false, JSON.stringify(layout));
  assert.ok(layout.slotGap <= 1, JSON.stringify(layout));
  assert.ok(layout.mainGap <= 1, JSON.stringify(layout));
  assert.equal(layout.current, "SOPs", JSON.stringify(layout));
});

test("Leads desktop page links support arrow keys and Home and End without navigating", async (t) => {
  const { browser, page } = await openBoard(1280, 800);
  t.after(() => browser.close());
  const links = page.getByRole("navigation", { name: "Lead pages" }).getByRole("link");
  await links.first().focus();
  for (const [key, label] of [
    ["ArrowRight", "Pipeline"],
    ["End", "Sources"],
    ["ArrowRight", "Categories"],
    ["ArrowLeft", "Sources"],
    ["Home", "Categories"],
  ] as const) {
    await page.keyboard.press(key);
    assert.deepEqual(await page.locator("#leadManagementTabs a:focus").allTextContents(), [label]);
  }
  assert.equal(await page.locator("#leadManagementTabs [aria-current]").textContent(), "Pipeline");
});

test("opening an Opportunity lead beside the desktop board scrolls its lane into view", async (t) => {
  const { browser, page } = await openBoard(1280, 800);
  t.after(() => browser.close());
  const card = page.locator('.stage-column[data-stage="opportunity"] .lead-card').first();
  await card.getByRole("button").first().click();
  await page.locator("#leadDetail[open]").waitFor();
  const visible = await card.evaluate((node) => {
    const columns = node.closest(".stage-columns")?.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    const detail = document.getElementById("leadDetail")?.getBoundingClientRect();
    if (!columns || !detail) throw Error("Missing board columns or detail pane");
    return {
      left: box.left,
      right: box.right,
      columnsLeft: columns.left,
      columnsRight: columns.right,
      detailLeft: detail.left,
    };
  });
  assert.ok(
    visible.left >= visible.columnsLeft - 1 && visible.right <= Math.min(visible.columnsRight, visible.detailLeft) + 1,
    `selected Opportunity card stays visible beside the detail pane: ${JSON.stringify(visible)}`,
  );
});

test("activating Show all with Enter on a phone focuses the first newly revealed lead", async (t) => {
  const { browser, page } = await openBoard(390, 844);
  t.after(() => browser.close());
  const showAll = page.locator('.lead-group[data-stage="new"] [data-expand-stage="new"]');
  await showAll.focus();
  await page.keyboard.press("Enter");
  const focus = await page.evaluate(() => {
    const active = document.activeElement;
    const sixth = document.querySelector("#leads-new > li:nth-child(6) [data-open]");
    const box = active?.getBoundingClientRect();
    return {
      isSixth: active === sixth,
      top: box?.top ?? -1,
      bottom: box?.bottom ?? 9999,
      height: window.innerHeight,
    };
  });
  assert.equal(focus.isSixth, true, `focus moves to the first revealed lead: ${JSON.stringify(focus)}`);
  assert.ok(
    focus.top >= 0 && focus.bottom <= focus.height,
    `revealed lead stays in viewport: ${JSON.stringify(focus)}`,
  );
});
