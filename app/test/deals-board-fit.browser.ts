import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import worker from "../src/worker.ts";
import { chromium } from "./browser-harness.ts";

const phases = ["pending", "research", "site_selection", "negotiation", "legal", "due_diligence", "closing"];
const names = [
  "Example Practitioner, DMD",
  "Example Northfield — Riverbend Purchase",
  "Example Imaging Partners – Second Office",
  "Example Dermatology Group",
  "Example Orthodontics – North / 5 Corners",
];
const replyReason = "A client or broker email has had no answer for 2 working days.";
const deals = Array.from({ length: 70 }, (_, n) => ({
  id: `00000000-0000-4000-8000-${String(n + 1).padStart(12, "0")}`,
  name: `${names[n % names.length]} ${n + 1}`,
  owner: n % 2 ? "joe" : "dell",
  phase: phases[n % phases.length],
  operating_state: "active",
  attention: n % 5 === 0 ? { reason: replyReason } : null,
  card_attention: n % 5 === 0 ? { label: "Reply due", reason: replyReason } : null,
  open_actions: [
    {
      id: `step-${n}`,
      description: "Call the landlord about the lease draft",
      owner: n % 2 ? "joe" : "dell",
      due_on: n % 3 ? "2026-11-02" : "2027-01-15",
    },
  ],
}));
const prospects = Array.from({ length: 12 }, (_, n) => ({
  party_id: `00000000-0000-4000-9000-${String(n + 1).padStart(12, "0")}`,
  name: `Example Prospect Practice ${n + 1}`,
  how_found: "referral",
  owner: n % 3 ? "joe" : null,
  needs_attention: n % 4 === 0,
  follow_ups: [],
  latest_note: null,
  change_id: 1,
}));

const accounts = Array.from({ length: 9 }, (_, n) => ({
  account_client_id: `00000000-0000-4000-a000-${String(n + 1).padStart(12, "0")}`,
  account_name: `Example National Dental Partners ${n + 1}`,
  account_owner: n % 2 ? "joe" : "dell",
  open_deals: 12 - n,
  overdue_deals: n % 3,
  parked_deals: n % 2,
}));

async function openBoard(page: Page, view: "board" | "list" | "national" = "board", board = { deals, prospects }) {
  const session = { actor: { slug: "joe" }, csrf_token: "synthetic-joe" };
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => "on" },
    PARTNER_APP: {
      async fetch(request: Request) {
        const path = new URL(request.url).pathname;
        if (path === "/auth/session") return Response.json(session);
        if (path === "/api/engine/doc/link") return Response.json({ status: "ready" });
        if (path === "/api/engine/doc/conversations") return Response.json({ conversations: [], next_before: null });
        if (path === "/api/engine/doc/shares") return Response.json({ shares: [] });
        return path.endsWith("/prospects")
          ? Response.json({ count: board.prospects.length, prospects: board.prospects })
          : Response.json({
              schema_version: "local-deals-board.v2",
              actor: "joe",
              deals: board.deals,
              closed_deals: [],
              lost_deals: [],
              accounts,
            });
      },
    },
  };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env });
  await page.route(/\/(mcp|api\/engine\/.*)$/, async (route) => {
    const request = route.request();
    const body = request.postData();
    const reply = await worker.fetch(
      new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        ...(body === null ? {} : { body }),
      }),
      env,
    );
    await route.fulfill({
      status: reply.status,
      headers: Object.fromEntries(reply.headers),
      body: Buffer.from(await reply.arrayBuffer()),
    });
  });
  await page.goto(`${server.origin}/deals?mode=live&view=${view}`);
  await page
    .locator(
      { list: ".deal-list .kanban-card", board: ".kanban-column[data-column] .kanban-card", national: ".account-card" }[
        view
      ],
    )
    .first()
    .waitFor();
  if (view !== "national") await page.locator("#prospectsLane > h3").waitFor();
  return server;
}

// Words in deal names and lane names that the browser split across two lines.
const splitWords = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".kanban-card .v2-card-title, .v2-lane-heading span:not(.v2-count)")].flatMap(
      (element) =>
        [...(element.textContent ?? "").matchAll(/\S+/g)].flatMap((word) => {
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          const range = document.createRange();
          for (let offset = 0, node = walker.nextNode(); node; node = walker.nextNode()) {
            const length = node.textContent?.length ?? 0;
            if (word.index >= offset && word.index < offset + length) {
              range.setStart(node, word.index - offset);
              range.setEnd(node, Math.min(length, word.index - offset + word[0].length));
            }
            offset += length;
          }
          return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size > 1 ? [word[0]] : [];
        }),
    ),
  );

const sidewaysFit = (page: Page) =>
  page.evaluate(() => ({
    board:
      (document.getElementById("kanban")?.scrollWidth ?? 0) <= (document.getElementById("kanban")?.clientWidth ?? 0),
    page: document.documentElement.scrollWidth <= innerWidth,
  }));

test("Deals has no Today drawer and never scrolls the page sideways", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  t.after(() => context.close());
  await context.addInitScript(() => localStorage.setItem("doctorcre:today:/deals", "open"));
  const page = await context.newPage();
  const server = await openBoard(page);
  t.after(() => server.close());
  assert.equal(await page.locator("#appTodayToggle").count(), 0, "Deals omits the generic Today toggle");
  assert.equal((await sidewaysFit(page)).page, true, "the page itself never scrolls sideways");
});

for (const theme of ["light", "dark"] as const)
  test(`on a touch tablet Deals has one selected pill border and flat rows in ${theme}`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 820, height: 1180 },
      hasTouch: true,
      isMobile: true,
      colorScheme: theme,
      reducedMotion: "reduce",
    });
    await page.addInitScript((theme) => localStorage.setItem("dealroom-theme", theme), theme);
    const server = await openBoard(page);
    t.after(() => server.close());
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true);
    const local = page
      .getByRole("navigation", { name: "Deals pages" })
      .getByRole("link", { name: "Local", exact: true });
    const all = page.locator("#dealsBoardControls").getByRole("button", { name: "All", exact: true });
    for (const pill of [local, all]) {
      await expect(pill).toHaveCSS("box-shadow", "none");
      assert.match(await pill.evaluate((el) => getComputedStyle(el, "::before").boxShadow), /inset/);
    }
    const row = page.locator(".kanban-column[data-column] .kanban-card:not(.is-selected)").first();
    await expect(row).toHaveCSS("box-shadow", "none");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  });

test("on a computer the board fills one screen and each lane scrolls its own cards", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const shots = "out/test-artifacts/deals-board-fit";
  await mkdir(shots, { recursive: true });

  for (const [width, height] of [
    [1280, 800],
    [1440, 900],
    [1920, 1080],
  ] as const)
    for (const theme of ["light", "dark"] as const)
      await t.test(`${width} ${theme}`, async (t) => {
        const context = await browser.newContext({ viewport: { width, height } });
        t.after(() => context.close());
        await context.addInitScript((theme) => localStorage.setItem("dealroom-theme", theme), theme);
        const page = await context.newPage();
        const server = await openBoard(page);
        t.after(() => server.close());
        await page.screenshot({ path: `${shots}/board-${width}-${theme}.png` });

        assert.deepEqual(await splitWords(page), [], "no deal or lane name breaks inside a word");
        assert.deepEqual(await sidewaysFit(page), { board: true, page: true }, "nothing scrolls sideways");
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight),
          true,
          "the board fits the screen without page scrolling",
        );
        const layout = await page.evaluate(() => {
          const lanes = [...document.querySelectorAll<HTMLElement>(".kanban > .kanban-column:not([hidden])")];
          const boxes = lanes.map((lane) => lane.getBoundingClientRect());
          return {
            narrowest: Math.min(...boxes.map((box) => box.width)),
            gaps: [...new Set(boxes.slice(1).map((box, n) => Math.round(box.left - (boxes[n]?.right ?? 0))))],
            headingLines: new Set(
              lanes.map((lane) =>
                Math.round(lane.querySelector(".v2-lane-heading")?.getBoundingClientRect().bottom ?? 0),
              ),
            ).size,
            laneEdges: lanes.flatMap((lane) => {
              const style = getComputedStyle(lane);
              return ["Top", "Right", "Bottom", "Left"].some(
                (side) => style.getPropertyValue(`border-${side.toLowerCase()}-width`) !== "0px",
              )
                ? [lane.dataset.column]
                : [];
            }),
          };
        });
        assert.ok(layout.narrowest >= 148, `every lane is at least 148px (${layout.narrowest})`);
        assert.deepEqual(layout.gaps, [8], "lanes sit 8px apart");
        assert.equal(layout.headingLines, 1, "every lane heading shares one line");
        assert.deepEqual(layout.laneEdges, [], "lanes draw no borders or dividers");

        const cards = await page.locator(".kanban-column[data-column] .kanban-card.v2-card").evaluateAll((cards) =>
          cards.slice(0, 40).map((card) => {
            const box = card.getBoundingClientRect();
            const title = card.querySelector(".v2-card-title");
            const titleStyle = title ? getComputedStyle(title) : null;
            const meta = card.querySelector(".v2-card-meta")?.getBoundingClientRect();
            const avatar = card.querySelector(".v2-avatar")?.getBoundingClientRect();
            const pills = [...card.querySelectorAll(".deal-board-badge")].map((pill) => pill.getBoundingClientRect());
            const style = getComputedStyle(card);
            return {
              name: card.getAttribute("aria-label"),
              titleSize: titleStyle?.fontSize,
              titleWeight: titleStyle?.fontWeight,
              titleLines: title
                ? Math.round(title.getBoundingClientRect().height / Number.parseFloat(titleStyle?.lineHeight ?? "20"))
                : 0,
              metaHeight: meta?.height,
              avatarFirst: Boolean(avatar && meta && Math.round(avatar.left - meta.left) === 0),
              avatarSize: avatar && [avatar.width, avatar.height],
              pills: pills.length,
              pillInside: pills.every((pill) => pill.right <= box.right - 7.5 && pill.left >= box.left),
              radius: style.borderTopLeftRadius,
              padding: style.paddingTop,
              edges: [style.borderLeftWidth, style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth],
              time: card.querySelectorAll("time").length,
            };
          }),
        );
        assert.ok(cards.length > 0);
        for (const card of cards) {
          assert.equal(card.titleSize, "14px", `${card.name} names the deal at 14px`);
          assert.equal(card.titleWeight, "500", `${card.name} names the deal at weight 500`);
          assert.ok(card.titleLines <= 3, `${card.name} clamps its name to three lines`);
          assert.equal(card.metaHeight, 20, `${card.name} has a 20px meta row`);
          assert.ok(card.avatarFirst, `${card.name} starts its meta row with the owner`);
          assert.deepEqual(card.avatarSize, [20, 20], `${card.name} shows a 20px owner avatar`);
          assert.ok(card.pills <= 1, `${card.name} shows at most one pill`);
          assert.ok(card.pillInside, `${card.name} keeps its pill inside the card padding`);
          assert.equal(card.radius, "6px");
          assert.equal(card.padding, "8px");
          assert.deepEqual(card.edges, ["0px", "0px", "0px", "0px"], `${card.name} draws no accent edge`);
          assert.equal(card.time, 0, `${card.name} shows no due date or late count`);
        }

        const lane = page.locator('.kanban-column[data-column="research"]');
        const scrolled = await lane.evaluate((lane) => {
          lane.scrollTop = lane.scrollHeight;
          const heading = lane.querySelector(".v2-lane-heading")?.getBoundingClientRect();
          return {
            scrolls: lane.scrollHeight <= lane.clientHeight || lane.scrollTop > 0,
            bottom: Math.round(lane.getBoundingClientRect().bottom),
            headingInLane: Boolean(heading && heading.top >= lane.getBoundingClientRect().top - 0.5),
          };
        });
        assert.ok(scrolled.scrolls, "a lane too full for the screen scrolls inside itself");
        assert.ok(scrolled.bottom <= height, "a full lane ends on screen");
        assert.ok(scrolled.headingInLane, "its heading stays in view while its cards scroll");
        assert.equal(await page.evaluate(() => scrollY), 0, "the page itself never scrolls");
      });
});

test("narrow computer screens slide the board sideways before a lane heading or pill clips", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height] of [
    [1024, 768],
    [1280, 720],
  ] as const)
    await t.test(`${width}x${height}`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height } });
      t.after(() => page.close());
      const server = await openBoard(page);
      t.after(() => server.close());
      const fit = await page.evaluate(() => {
        const slot = document.getElementById("appMainSlot");
        return {
          clippedHeadings: [...document.querySelectorAll(".v2-lane-heading span:not(.v2-count)")]
            .filter((name) => name.scrollWidth > name.clientWidth)
            .map((name) => name.textContent),
          overflowingPills: [...document.querySelectorAll(".kanban-column .deal-board-badge")].filter((pill) => {
            const card = pill.closest(".kanban-card")?.getBoundingClientRect();
            return card && pill.getBoundingClientRect().right > card.right + 0.5;
          }).length,
          page: document.documentElement.scrollHeight - innerHeight,
          pageSideways: document.documentElement.scrollWidth - innerWidth,
          main: slot ? slot.scrollHeight - slot.clientHeight : 0,
        };
      });
      assert.deepEqual(
        fit,
        { clippedHeadings: [], overflowingPills: 0, page: 0, pageSideways: 0, main: 0 },
        JSON.stringify(fit),
      );
    });
});

function backgroundPixel(node: Element, pseudo?: string) {
  const canvas = document.createElement("canvas").getContext("2d");
  if (!canvas) throw Error("No canvas");
  canvas.fillStyle = getComputedStyle(node, pseudo).backgroundColor;
  canvas.fillRect(0, 0, 1, 1);
  return [...canvas.getImageData(0, 0, 1, 1).data];
}

test("desktop headings show phase dots and chevrons, and owners have distinct opaque fills", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const server = await openBoard(page);
  t.after(() => server.close());
  const heading = (phase: string) => page.locator(`.kanban > [data-column="${phase}"] > h3 > button`);
  const dot = (phase: string) => heading(phase).evaluate(backgroundPixel, "::before");
  const research = await dot("research");
  const legal = await dot("legal");
  assert.ok(research[3]);
  assert.ok(legal[3]);
  assert.notDeepEqual(research, legal);
  for (const phase of ["research", "legal", "pending"]) {
    assert.equal(await heading(phase).locator(".disclosure-chevron").count(), 1);
    assert.equal(await heading(phase).evaluate((el) => getComputedStyle(el).fontWeight), "600");
  }

  const fill = (owner: string) =>
    page.locator(`.kanban-card .v2-avatar[title="Owner: ${owner}"]`).first().evaluate(backgroundPixel);
  const joe = await fill("Joe");
  const dell = await fill("Dell");
  assert.notDeepEqual(joe, dell);
  assert.equal(joe[3], 255);
  assert.equal(dell[3], 255);
});

test("the phone phase strip scrolls seven phases and keeps the selected tab in view", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const board = { deals: deals.slice(0, 16), prospects: [] };
  for (const theme of ["light", "dark"] as const)
    await t.test(theme, async (t) => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      });
      t.after(() => context.close());
      await context.addInitScript((theme) => localStorage.setItem("dealroom-theme", theme), theme);
      const page = await context.newPage();
      const server = await openBoard(page, "board", board);
      t.after(() => server.close());
      const tabs = page.locator(".deals-phase-jump [data-jump-phase]:not([hidden])");
      await tabs.first().waitFor({ state: "visible" });
      await page.evaluate(() => document.fonts.ready);
      const strip = page.locator(".deals-phase-jump");
      const layout = () =>
        strip.evaluate((el) => {
          const boxes = [...el.querySelectorAll("[data-jump-phase]:not([hidden])")].map((tab) =>
            tab.getBoundingClientRect(),
          );
          return {
            rows: new Set(boxes.map((box) => Math.round(box.top))).size,
            scrolls: el.scrollWidth > el.clientWidth,
            fullSize: boxes.every((box) => box.width >= 44 && box.height >= 44),
            count: boxes.length,
          };
        });
      await expect.poll(layout).toEqual({ rows: 1, scrolls: true, fullSize: true, count: 7 });
      assert.equal(await strip.locator(".deals-phase-jump-more").getAttribute("aria-hidden"), "true");
      const closing = strip.locator('[data-jump-phase="closing"]');
      await closing.tap();
      assert.equal(await closing.getAttribute("aria-current"), "location");
      const pill = closing.locator(".deals-jump-pill");
      const selected = await pill.evaluate((el) => ({
        ring: getComputedStyle(el).boxShadow,
        height: el.getBoundingClientRect().height,
      }));
      assert.ok((await pill.evaluate(backgroundPixel))[3]);
      assert.match(selected.ring, /inset/);
      assert.equal(selected.height, 32);
      assert.ok(
        await closing.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const container = el.closest(".deals-phase-jump")?.getBoundingClientRect();
          return container && box.left >= container.left && box.right <= container.right;
        }),
        "the selected tab stays fully in view",
      );

      const offset = await strip.evaluate((el) => el.scrollLeft);
      assert.ok(offset > 0);
      const lane = page.locator('[data-collapse-stage="closing"]');
      await lane.tap();
      assert.equal(await lane.getAttribute("aria-expanded"), "false");
      assert.equal(
        await strip.evaluate((el) => el.scrollLeft),
        offset,
        "redrawing the board preserves the strip's position",
      );
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    });
});

test("the phone toolbar has an 8px row gap and aligns Display options with Add deal", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [320, 390])
    await t.test(`${width}px`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
      t.after(() => page.close());
      const server = await openBoard(page);
      t.after(() => server.close());
      await page.locator("#dealDisplayOpen").waitFor();
      await page.evaluate(() => document.fonts.ready);
      const tabs = await page.locator(".deals-tabs").boundingBox();
      const owners = await page.locator("#boardChips").boundingBox();
      const filter = await page.locator("#dealFilterOpen").boundingBox();
      const display = await page.locator("#dealDisplayOpen").boundingBox();
      const add = await page.locator("#addDealOpen").boundingBox();
      assert.ok(tabs && owners && filter && display && add);
      const gap = owners.y - tabs.y - tabs.height;
      assert.ok(Math.abs(gap - 8) <= 0.5, `toolbar row gap is ${gap}px`);
      assert.ok(Math.abs(display.y - filter.y) <= 0.5, "Display and Filter share the second row");
      const rightOffset = display.x + display.width - add.x - add.width;
      assert.ok(Math.abs(rightOffset) <= 0.5, `Display is ${rightOffset}px from the Add deal right edge`);
      if (width === 390) {
        // Longer partner labels still keep Display inline with Filter on the second row.
        await page.evaluate(() => {
          const segments = [...document.querySelectorAll("#boardChips .v2-segment")];
          if (segments[1]) segments[1].textContent = "Partner A";
          if (segments[2]) segments[2].textContent = "Partner B";
        });
        const [longFilter, longDisplay] = await Promise.all([
          page.locator("#dealFilterOpen").boundingBox(),
          page.locator("#dealDisplayOpen").boundingBox(),
        ]);
        assert.ok(longFilter && longDisplay);
        assert.ok(
          Math.abs(longDisplay.y - longFilter.y) <= 0.5,
          `Display stays on Filter row with longer owner names: ${JSON.stringify({ longFilter, longDisplay })}`,
        );
      }
    });
});

test("on a phone the board jumps by phase and lists deals as full-size rows", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const theme of ["light", "dark"] as const)
    await t.test(theme, async (t) => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      });
      t.after(() => context.close());
      await context.addInitScript((theme) => localStorage.setItem("dealroom-theme", theme), theme);
      const page = await context.newPage();
      const server = await openBoard(page);
      t.after(() => server.close());
      await mkdir("out/test-artifacts/deals-board-fit", { recursive: true });
      await page.screenshot({ path: `out/test-artifacts/deals-board-fit/board-390-${theme}.png` });

      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(await page.locator(".deals-tabs").isVisible(), true, "Local and National accounts stay in reach");
      const strip = page.locator(".deals-phase-jump");
      assert.equal(await strip.isVisible(), true, "a phase strip jumps to each group");
      const counts = await strip
        .locator("[data-jump-phase]")
        .evaluateAll((tabs) =>
          Object.fromEntries(
            tabs.map((tab) => [
              tab.getAttribute("data-jump-phase"),
              tab.querySelector(".deals-jump-pill .v2-count")?.textContent,
            ]),
          ),
        );
      assert.equal(counts.research, String(deals.filter((deal) => deal.phase === "research").length));

      const short = await page.evaluate(() =>
        [...document.querySelectorAll(".kanban .kanban-card, .deals-phase-jump button, .v2-lane-heading button")]
          .filter((node) => node.checkVisibility() && node.getBoundingClientRect().height < 44)
          .map((node) => node.textContent?.trim().slice(0, 40)),
      );
      assert.deepEqual(short, [], "every row and control is a full touch target");

      await strip.locator('[data-jump-phase="legal"]').tap();
      await page.waitForFunction(() => {
        const heading = document.querySelector('.kanban-column[data-column="legal"] .v2-lane-heading');
        const box = heading?.getBoundingClientRect();
        return box && box.top >= 0 && box.bottom <= innerHeight;
      });

      const row = page.locator('.kanban-column[data-column="legal"] .kanban-card').first();
      const id = await row.getAttribute("data-id");
      await row.locator(".v2-card-title").tap();
      await page.locator("#recordPanel:not([hidden])").waitFor();
      assert.equal(new URL(page.url()).searchParams.get("deal"), id, "a tap opens the deal");
    });
});

test("the reading pane starts off, then selects a card on click and opens it on Enter", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage();
  const server = await openBoard(page);
  t.after(() => server.close());
  const toggle = page.locator("#paneToggle");
  const label = toggle.locator(".deals-pane-label");
  assert.equal(await label.textContent(), "Reading pane");
  assert.ok(((await label.boundingBox())?.width ?? 0) > 1);
  await page.setViewportSize({ width: 1024, height: 900 });
  assert.equal(await toggle.getAttribute("title"), null);
  assert.equal(await page.getByRole("button", { name: "Reading pane", exact: true }).isVisible(), true);
  assert.equal((await label.boundingBox())?.width, 1);
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.equal(await toggle.getAttribute("aria-pressed"), "false", "the pane starts off");
  assert.equal(await page.locator("#dealPane").isVisible(), false);

  await page.keyboard.press("Space");
  await page.locator("#dealPane").waitFor();
  assert.equal(await toggle.getAttribute("aria-pressed"), "true", "Space turns the pane on");
  assert.equal(Math.round((await page.locator("#dealPane").boundingBox())?.width ?? 0), 400);

  const card = page.locator('.kanban-column[data-column="research"] .kanban-card').first();
  const id = await card.getAttribute("data-id");
  const name = deals.find((deal) => deal.id === id)?.name ?? "";
  await card.locator(".v2-card-title").click();
  await page.locator('.kanban-card.is-selected[aria-current="true"]').waitFor();
  assert.equal(new URL(page.url()).searchParams.get("deal"), null, "a click selects without opening");
  const pane = page.locator("#dealPane");
  await pane.getByText(name).first().waitFor();
  for (const fact of ["Owner", "Market", "Next step", "Critical date", "Last contact"])
    assert.equal((await pane.getByText(fact, { exact: true }).count()) > 0, true, `the pane shows ${fact}`);
  for (const action of ["Open deal", "Move phase", "Add note"])
    assert.equal(await pane.getByRole("button", { name: action }).isVisible(), true, `the pane offers ${action}`);

  await page.reload();
  await page.locator("#dealPane").waitFor();
  assert.equal(await toggle.getAttribute("aria-pressed"), "true", "the pane setting is kept");

  const again = page.locator(`.kanban-card[data-id="${id}"] .card-open`);
  await again.focus();
  await page.keyboard.press("Enter");
  await page.locator("#recordPanel:not([hidden])").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("deal"), id, "Enter opens the deal page");
});

test("Ask Doc on the board follows the selected card and keeps the board in place", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const server = await openBoard(page);
  t.after(() => server.close());
  const url = page.url();
  await page.locator("#paneToggle").click();
  const pane = page.locator("#dealPane");
  const doc = page.locator("#docCompanion");
  const link = doc.getByRole("link", { name: "Open full Ask Doc" });
  const scope = async () => new URL((await link.getAttribute("href")) ?? "", url).searchParams.get("deal");
  await page.locator("#askDocLink").click();
  await link.waitFor();
  assert.equal(await scope(), null, "the automatic first card is not a choice of context");
  await doc.getByRole("button", { name: "Close", exact: true }).click();
  const card = page.locator('.kanban-column[data-column="research"] .kanban-card').first();
  const id = await card.getAttribute("data-id");
  await card.locator(".v2-card-title").click();
  await pane.getByRole("textbox", { name: "Ask Doc about this deal" }).waitFor();
  assert.equal(await pane.getByRole("button", { name: "Doc", exact: true }).count(), 0);
  await page.locator("#askDocLink").click();
  await doc.locator(".doc-chat__linked-record").waitFor();
  assert.equal(await scope(), id);
  await doc.getByRole("button", { name: "Close", exact: true }).click();
  const question = "What should I ask the owner next?";
  const requests: unknown[] = [];
  await page.route(/\/api\/engine\/doc\/turns(?:\?|$)/, async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ status: 503 });
  });
  const box = pane.getByRole("textbox", { name: "Ask Doc about this deal" });
  await box.fill(question);
  await box.press("Enter");
  await doc.getByText("The question couldn’t be sent.", { exact: false }).waitFor();
  assert.equal(requests.length, 1);
  assert.partialDeepStrictEqual(requests[0], { question, context: { kind: "deal", id } });
  assert.equal(page.url(), url);
  assert.equal(await pane.isVisible(), true);
  await doc.getByRole("button", { name: "Close", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await pane.waitFor({ state: "hidden" });
  await card.locator(".v2-card-title").click();
  await page.locator("#recordPanel:not([hidden])").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("deal"), id);
});

test("the board scrolls with no visible bar and a faint thumb shows only while a column scrolls", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const server = await openBoard(page);
  t.after(() => server.close());
  const column = page.locator("#prospectsLane");
  assert.deepEqual(
    await page.evaluate(() => {
      const scrollers = document.querySelectorAll("#kanban, .kanban-column[data-column]");
      return [...new Set(Array.from(scrollers, (scroller) => getComputedStyle(scroller).scrollbarWidth))];
    }),
    ["none"],
    "neither the board nor a column draws a scroll bar",
  );
  assert.equal(await page.locator(".scroll-thumb").count(), 0, "no thumb before scrolling");

  const box = await column.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 400);
  const thumb = page.locator(".scroll-thumb");
  await thumb.waitFor();
  assert.ok(await column.evaluate((c) => c.scrollTop > 0), "the wheel scrolls the column");
  const shown = await thumb.boundingBox();
  assert.ok(shown && shown.width <= 4, "the thumb is thin");
  assert.ok(
    shown.x >= box.x && shown.x + shown.width <= box.x + box.width + 0.5,
    "the thumb sits on its column within clientWidth rounding",
  );
  assert.ok(shown.y >= box.y && shown.y + shown.height <= box.y + box.height + 1, "the thumb stays inside its column");
  const alpha = await thumb.evaluate((t) =>
    Number(/[\d.]+(?=\)$)/.exec(getComputedStyle(t).backgroundColor)?.[0] ?? 1),
  );
  assert.ok(alpha <= 0.3, `the thumb is faint (${alpha})`);
  await thumb.waitFor({ state: "detached" });
});

test("a sideways board scroll shows no thumb", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  const server = await openBoard(page);
  t.after(() => server.close());
  const board = page.locator("#kanban");
  // A narrow window slides the board sideways; its columns still scroll up and down.
  await board.evaluate((k) => {
    k.style.width = "720px";
  });
  const scroll = (target: string, axis: "scrollLeft" | "scrollTop") =>
    page.locator(target).evaluate(
      (k, axis) =>
        new Promise<number>((resolve) => {
          k.addEventListener("scroll", () => resolve(k[axis]), { once: true });
          k[axis] = 60;
        }),
      axis,
    );
  assert.ok((await scroll("#kanban", "scrollLeft")) > 0, "the board moved sideways");
  assert.equal(await page.locator(".scroll-thumb").count(), 0, "no up-and-down thumb for a sideways scroll");
  assert.ok((await scroll('.kanban-column[data-column="research"]', "scrollTop")) > 0, "a column moved down");
  assert.equal(await page.locator(".scroll-thumb").count(), 1, "moving down still shows the thumb");
});

test("with reduced motion the thumb holds, then leaves without fading", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  t.after(() => context.close());
  await context.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: "light" })),
  );
  const page = await context.newPage();
  const server = await openBoard(page);
  t.after(() => server.close());
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  const box = await page.locator('.kanban-column[data-column="pending"]').boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 400);
  const thumb = page.locator(".scroll-thumb");
  await thumb.waitFor();
  await mkdir("out/test-artifacts/deals-board-fit", { recursive: true });
  await page.screenshot({ path: "out/test-artifacts/deals-board-fit/thumb-light-reduced.png" });
  const opacities = await thumb.evaluate((t) =>
    t
      .getAnimations()
      .flatMap(({ effect }) =>
        effect instanceof KeyframeEffect ? effect.getKeyframes().map((k) => Number(k.opacity ?? 1)) : [],
      ),
  );
  assert.ok(opacities.length > 0 && opacities.every((o) => o === 1), `the thumb never fades (${opacities})`);
  await thumb.waitFor({ state: "detached" });
});

test("the Deals list and the Prospects lane never cover each other", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const shots = "out/test-artifacts/deals-list-fit";
  await mkdir(shots, { recursive: true });

  for (const [width, height, today] of [
    [390, 844, "closed"],
    [1280, 800, "closed"],
    [1280, 800, "open"],
    [1440, 900, "closed"],
    [1440, 900, "open"],
  ] as const)
    await t.test(`${width} Today ${today}`, async (t) => {
      const context = await browser.newContext({ viewport: { width, height } });
      t.after(() => context.close());
      await context.addInitScript((today) => localStorage.setItem("doctorcre:today:/deals", today), today);
      const page = await context.newPage();
      const server = await openBoard(page, "list");
      t.after(() => server.close());
      await page.screenshot({ path: `${shots}/list-${width}-today-${today}.png` });

      const covered = await page.evaluate(() => {
        const lane = document.getElementById("prospectsLane")?.getBoundingClientRect();
        return [...document.querySelectorAll(".deal-list .kanban-card:not(#prospectsLane *)")].flatMap((row) => {
          const box = row.getBoundingClientRect();
          return lane && box.bottom > lane.top && box.top < lane.bottom ? [row.textContent?.trim().slice(0, 40)] : [];
        });
      });
      assert.deepEqual(covered, [], "no deal row sits under the Prospects lane");
      if (width > 760) {
        const row = page.locator(".deal-list .kanban-card").first();
        const size = (selector: string) =>
          row.locator(selector).evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize));
        assert.ok(
          (await size(".deal-list-next-step")) < (await size(".work-card-title")),
          "the next step is caption text under the deal's name size",
        );
        assert.ok(((await row.boundingBox())?.height ?? 99) <= 64, "a list row is at most 64px tall");
      }
      const lane = page.locator("#prospectsLane");
      await lane.scrollIntoViewIfNeeded();
      assert.equal(
        await lane.evaluate((lane) => lane.scrollHeight <= lane.clientHeight + 1),
        true,
        "the Prospects lane shows whole after the last deal",
      );
      assert.equal(await page.getByRole("button", { name: "Add prospect" }).isVisible(), true);
      await page.screenshot({ path: `${shots}/list-${width}-today-${today}-prospects.png` });
      if (width > 760)
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight),
          true,
          "the list fits the screen without page scrolling",
        );
    });
});

// Controls and the labels and stamps a partner taps, by name, when shorter than a 44px touch target.
const shortTargets = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("button, a, input, select, label, [tabindex='0']")].flatMap((node) => {
      const box = node.getBoundingClientRect();
      return node.checkVisibility() && box.height > 0 && box.height < 44 ? [node.textContent?.trim()] : [];
    }),
  );

test("a Deals board attention badge is part of the deal's click target", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  const server = await openBoard(page);
  t.after(() => server.close());
  const badge = page.locator(".deal-board-badge").filter({ hasText: "Reply due" }).first();
  const card = badge.locator("xpath=ancestor::article");
  const id = await card.getAttribute("data-id");
  assert.ok(id);
  await badge.click();
  await page.locator("#recordPanel:not([hidden])").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("deal"), id);
});

test("on a phone National Accounts names itself once and every tap target is full size", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  t.after(() => context.close());
  const page = await context.newPage();
  const server = await openBoard(page, "national");
  t.after(() => server.close());
  await page.locator("footer #nationalUpdated", { hasText: "Updated" }).waitFor({ state: "attached" });
  await page.screenshot({ path: "out/test-artifacts/deals-board-fit/national-390.png" });
  const names = await page.evaluate(
    () =>
      [...document.querySelectorAll("body *")].filter(
        (node) =>
          node.checkVisibility() &&
          node.getBoundingClientRect().width > 1 &&
          [...node.childNodes].some(
            (child) => child.nodeType === 3 && /^\s*National( Accounts)?\s*$/.test(child.textContent ?? ""),
          ),
      ).length,
  );
  assert.equal(names, 1, "the page names itself once");
  assert.deepEqual(await shortTargets(page), [], "account controls are full touch targets");
  await page.getByRole("button", { name: "Add national account" }).click();
  assert.deepEqual(await shortTargets(page), [], "the form's labels are full touch targets");
  await page.keyboard.press("Escape");
  await page.locator(".account-card").first().click();
  await page.locator("#dealFilter").waitFor();
  assert.deepEqual(await shortTargets(page), [], "the deal filter is a full touch target");
});

test("a phone or touch screen offers one add control on the Deals board", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height, touch] of [
    [390, 844, true],
    [740, 390, true],
    [844, 390, true],
    [700, 900, false],
  ] as const)
    await t.test(`${width}x${height}${touch ? " touch" : ""}`, async (t) => {
      const context = await browser.newContext({ viewport: { width, height }, isMobile: touch, hasTouch: touch });
      t.after(() => context.close());
      const page = await context.newPage();
      const server = await openBoard(page);
      t.after(() => server.close());
      const adds = () =>
        page
          .locator("#addDealOpen, .quick-add-trigger")
          .evaluateAll((nodes) => nodes.filter((node) => node.checkVisibility()).map((node) => node.id || "Quick add"));
      // The board's Add deal opens its form in one tap, so the shell's Quick add steps aside until a deal opens.
      assert.deepEqual(await adds(), ["addDealOpen"], "Add deal is the board's only add control");
      const paint = (selector: string) =>
        page.locator(selector).evaluate((node) => {
          const { backgroundColor, color } = getComputedStyle(node);
          const { left, width } = node.getBoundingClientRect();
          return { backgroundColor, color, left, width };
        });
      const boardAdd = await paint("#addDealOpen");
      await page.locator(".kanban-column[data-column] .kanban-card .card-open").first().click();
      await page.locator("#recordPanel:not([hidden])").waitFor();
      assert.deepEqual(await adds(), ["Quick add"], "an open deal offers the shell's Quick add alone");
      assert.deepEqual(await paint(".quick-add-trigger"), boardAdd);
    });
});

test("the Deals board's marks keep WCAG AA contrast in every theme", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [theme, assist] of [
    ["dark", false],
    ["light", false],
    ["dark", true],
    ["light", true],
  ] as const)
    await t.test(`${theme}${assist ? " Color Assist" : ""}`, async (t) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      t.after(() => context.close());
      await context.addInitScript(
        ([theme, assist]) => {
          localStorage.setItem("dealroom-theme", theme);
          if (assist) localStorage.setItem("dealroom-color-assist", "on");
        },
        [theme, assist] as const,
      );
      const page = await context.newPage();
      const server = await openBoard(page);
      t.after(() => server.close());
      await page.locator("footer #boardAsOf:not([hidden])").waitFor();
      const ratios = await page.evaluate(() => {
        const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
        if (!canvas) throw Error("No canvas");
        const rgba = (color: string) => {
          canvas.clearRect(0, 0, 1, 1);
          canvas.fillStyle = color;
          canvas.fillRect(0, 0, 1, 1);
          return [...canvas.getImageData(0, 0, 1, 1).data];
        };
        const luminance = (color: string) => {
          const [r = 0, g = 0, b = 0] = rgba(color).map((part) => {
            const c = part / 255;
            return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const contrast = (a: string, b: string) => {
          const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
          return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
        };
        // The first opaque fill behind a node.
        const fill = (node: Element | null): string => {
          for (let at = node; at; at = at.parentElement) {
            const color = getComputedStyle(at).backgroundColor;
            if (rgba(color)[3] === 255) return color;
          }
          return getComputedStyle(document.body).backgroundColor;
        };
        const worst = (selector: string, measure: (node: Element) => number) =>
          Math.min(...[...document.querySelectorAll(selector)].filter((node) => node.checkVisibility()).map(measure));
        const text = (node: Element) => contrast(getComputedStyle(node).color, fill(node));
        const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name);
        const lane = document.querySelector(".kanban > .kanban-column");
        if (!lane) throw Error("Missing the board lane");
        lane.setAttribute("data-drop", "true");
        const dropOutline = contrast(getComputedStyle(lane, "::after").borderTopColor, fill(lane));
        lane.removeAttribute("data-drop");
        return {
          // Non-text: 3:1 for the marks that carry meaning.
          cardFocus: worst(".kanban-column .kanban-card", (node) => contrast(token("--focus-ring"), fill(node))),
          // A lifted card's landing slot is a dashed outline in the lane's well.
          dropOutline,
          // Text: 4.5:1.
          ownerLetter: worst(".kanban-card .v2-avatar", text),
          attention: worst(".kanban-card .deal-board-badge", text),
          counts: worst(".v2-lane-heading .v2-count", text),
          laneNames: worst(".v2-lane-heading span:not(.v2-count)", text),
          addProspect: worst("#prospectsLane .column-add", text),
          freshness: worst("#boardAsOf", text),
        };
      });
      const short = Object.entries(ratios).filter(
        ([mark, ratio]) => ratio < (["cardFocus", "dropOutline"].includes(mark) ? 3 : 4.5),
      );
      assert.deepEqual(short, [], JSON.stringify(ratios));
    });
});
