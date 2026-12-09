import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import worker from "../src/worker.js";
import { chromium } from "./browser-harness.mjs";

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

async function openBoard(page: Page, view: "board" | "list" | "national" = "board") {
  const session = { actor: { slug: "joe" }, csrf_token: "synthetic-joe" };
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => "on" },
    PARTNER_APP: {
      async fetch(request: Request) {
        const path = new URL(request.url).pathname;
        if (path === "/auth/session") return Response.json(session);
        return path.endsWith("/prospects")
          ? Response.json({ count: prospects.length, prospects })
          : Response.json({
              schema_version: "local-deals-board.v2",
              actor: "joe",
              deals,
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

// Words in deal names and phase names that the browser split across two lines.
const splitWords = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".kanban-card .card-open, .kanban-column > h3 button > span")].flatMap((element) =>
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

const phaseLines = (page: Page) =>
  page
    .locator(".kanban-column > h3 button")
    .evaluateAll((buttons) =>
      buttons.map((button) => [
        button.getAttribute("aria-label"),
        [...button.children].every(
          (part) => part.getBoundingClientRect().height < 1.8 * Number.parseFloat(getComputedStyle(part).fontSize),
        ),
      ]),
    );

const todayState = (page: Page) => page.locator(".app-layout").getAttribute("data-today");
const sidewaysFit = (page: Page) =>
  page.evaluate(() => ({
    board:
      (document.getElementById("kanban")?.scrollWidth ?? 0) <= (document.getElementById("kanban")?.clientWidth ?? 0),
    page: document.documentElement.scrollWidth <= innerWidth,
  }));

test("a saved Today preference stays ignored on Deals and the board fits without sideways scroll", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  t.after(() => context.close());
  await context.addInitScript(() => localStorage.setItem("doctorcre:today:/deals", "open"));
  const page = await context.newPage();
  const server = await openBoard(page);
  t.after(() => server.close());
  assert.equal(await todayState(page), "closed", "saved generic Today preference is ignored on Deals");
  assert.equal(await page.locator("#appTodayToggle").count(), 0, "Deals omits the generic Today toggle");
  assert.equal((await sidewaysFit(page)).page, true, "the page itself never scrolls sideways");
});

test("the Deals board keeps deals in reach on a phone and fits one screen on laptops", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const shots = "out/test-artifacts/deals-board-fit";
  await mkdir(shots, { recursive: true });

  for (const [width, height] of [
    [390, 844],
    [1200, 800],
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

        assert.deepEqual(await splitWords(page), [], "no deal or phase name breaks inside a word");
        assert.equal(
          await page.locator(".kanban-column[data-column] .kanban-card time").count(),
          0,
          "a deal card shows no due date or late count",
        );
        if (width > 760) {
          const headers = await page
            .locator("#prospectsLane > h3, .kanban-column[data-column] > h3")
            .evaluateAll((headers) =>
              headers.map((header) => {
                const count = header.querySelector("small");
                const name = header.querySelector("button > span");
                const gap = count && name ? count.getBoundingClientRect().left - name.getBoundingClientRect().right : 0;
                return {
                  bottom: Math.round(header.getBoundingClientRect().bottom),
                  countFollowsName: gap >= 0 && gap <= 28,
                };
              }),
            );
          assert.equal(
            new Set(headers.map((h) => h.bottom)).size,
            1,
            "the Prospects header shares the phase headers' line",
          );
          if (width >= 1280)
            assert.deepEqual(
              await page.locator(".kanban-column[data-column] .kanban-card").evaluateAll((cards) =>
                cards.flatMap((card) => {
                  const badge = card.querySelector(".deal-board-badge")?.getBoundingClientRect();
                  const owner = card.querySelector(".owner")?.getBoundingClientRect();
                  return badge && owner && owner.top > badge.bottom ? [card.getAttribute("aria-label")] : [];
                }),
              ),
              [],
              "the badge and the owner share one row",
            );
          assert.ok(
            headers.every((h) => h.countFollowsName),
            "each count sits right after its name, Prospects as the phases",
          );
        }
        assert.ok(
          (await phaseLines(page)).every(([, oneLine]) => oneLine),
          "each phase name and count sit on one line",
        );
        if (width > 760) {
          assert.equal(await todayState(page), "closed", "Today starts collapsed on the Deals board");
          assert.deepEqual(await sidewaysFit(page), { board: true, page: true }, "nothing scrolls sideways");
          assert.equal(
            await page
              .locator('.kanban-column[data-column="pending"] > h3 button > span')
              .evaluate((name) => name.scrollWidth <= name.clientWidth),
            true,
            "Prospects shows in full",
          );
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight),
            true,
            "the board fits the screen without page scrolling",
          );
          const column = page.locator("#prospectsCards");
          const bottom = await column.evaluate((column) => {
            column.scrollTop = column.scrollHeight;
            return Math.round(column.getBoundingClientRect().bottom);
          });
          assert.ok(bottom <= height, "a full column ends on screen");
          assert.ok(
            await column.evaluate((column) => column.scrollHeight <= column.clientHeight || column.scrollTop > 0),
            "a full column scrolls inside itself",
          );
          assert.equal(await page.locator("#prospectsLane > h3").isVisible(), true, "its phase name stays in view");
          return;
        }

        const lanes = await page
          .locator(".kanban > .kanban-column")
          .evaluateAll((lanes) =>
            lanes.map((lane) => [lane.id || lane.dataset.column, lane.getBoundingClientRect().top]),
          );
        const sorted = [...lanes].sort((a, b) => Number(a[1]) - Number(b[1])).map(([name]) => name);
        assert.equal(sorted.at(-1), "prospectsLane", "the Prospects lane comes after the deal phases");
        const board = await page
          .locator("#kanban")
          .evaluate((board) => ({ scrolls: board.scrollHeight > board.clientHeight + 1 }));
        assert.equal(board.scrolls, false, "the board scrolls with the page, not in its own box");
        const card = await page.locator(".kanban-column:not(#prospectsLane) > .kanban-card").first().boundingBox();
        const nav = await page.locator("#appShell").boundingBox();
        assert.ok(card && nav && card.y + card.height <= nav.y, "the first deal is whole on the first screen");
      });
});

test("the Prospects status ring, label and count have room in both board states", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height] of [
    [390, 844],
    [1024, 768],
    [1440, 900],
    [1920, 1080],
  ] as const) {
    for (const theme of ["light", "dark"]) {
      await t.test(`${width}x${height} ${theme}`, async (t) => {
        const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
        t.after(() => page.context().close());
        await page.addInitScript((theme) => localStorage.setItem("dealroom-theme", theme), theme);
        const server = await openBoard(page);
        t.after(() => server.close());
        assert.equal(await page.locator("html").getAttribute("data-theme"), theme);

        const heading = "#prospectsLane > h3 button";
        const button = page.locator(heading);
        const cdp = await page.context().newCDPSession(page);
        for (const expanded of [true, false]) {
          if (!expanded) await button.click();
          assert.equal(await button.getAttribute("aria-expanded"), String(expanded));
          await t.test(expanded ? "expanded" : "collapsed", async () => {
            const { root } = await cdp.send("DOM.getDocument");
            const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: heading });
            const { node } = await cdp.send("DOM.describeNode", { nodeId, depth: 1 });
            const ring = node.pseudoElements?.find((element) => element.pseudoType === "before");
            const label = node.children?.find((element) => element.localName === "span");
            const count = node.children?.find((element) => element.localName === "small");
            assert.ok(ring && label && count, "the status ring, label and count are present");

            const vertical = width > 760 && !expanded;
            const bounds = async (backendNodeId: number) => {
              const { model } = await cdp.send("DOM.getBoxModel", { backendNodeId });
              const edges = model.border.filter((_, index) => index % 2 === Number(vertical));
              return { start: Math.min(...edges), end: Math.max(...edges) };
            };
            const [ringBounds, labelBounds, countBounds] = await Promise.all([
              bounds(ring.backendNodeId),
              bounds(label.backendNodeId),
              bounds(count.backendNodeId),
            ]);
            assert.ok(ringBounds.end < labelBounds.start, "the status ring has a gap before the Prospects label");
            assert.ok(labelBounds.end < countBounds.start, "the count has a gap after the Prospects label");
          });
        }
      });
    }
  }
});

test("narrow computer screens slide the board sideways before a phase heading or badge clips", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height] of [
    [1024, 768],
    [1280, 720],
    [1440, 900],
  ] as const)
    for (const closed of ["collapsed", "expanded"] as const)
      await t.test(`${width}x${height} Closed ${closed}`, async (t) => {
        const page = await browser.newPage({ viewport: { width, height } });
        t.after(() => page.close());
        const server = await openBoard(page);
        t.after(() => server.close());
        const closedHeading = '[data-collapse-stage="closed"]';
        if (closed === "expanded") {
          await page.locator(closedHeading).click();
          await page.locator('[data-column="closed"][data-collapsed="false"] .closed-cards').waitFor();
          await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished)));
        }
        await page.locator(closedHeading).waitFor();
        // Resolve and measure in one browser call because a live refresh can replace the heading.
        const countFollowsLabel = await page.evaluate(
          ({ selector, expanded }) => {
            const button = document.querySelector(selector);
            const label = button?.querySelector("span")?.getBoundingClientRect();
            const count = button?.querySelector("small")?.getBoundingClientRect();
            return label?.width && count?.width && (expanded ? label.right < count.left : label.bottom < count.top);
          },
          { selector: closedHeading, expanded: closed === "expanded" },
        );
        assert.ok(countFollowsLabel, "the count follows the Closed label");
        const fit = await page.evaluate(() => {
          const slot = document.getElementById("appMainSlot");
          return {
            clippedHeadings: [...document.querySelectorAll(".kanban-column > h3 button > span")]
              .filter((name) => name.scrollWidth > name.clientWidth)
              .map((name) => name.textContent),
            overflowingBadges: [...document.querySelectorAll(".kanban-column .deal-board-badge")].filter((badge) => {
              const column = badge.closest(".kanban-column")?.getBoundingClientRect();
              return column && badge.getBoundingClientRect().right > column.right + 0.5;
            }).length,
            page: document.documentElement.scrollHeight - innerHeight,
            main: slot ? slot.scrollHeight - slot.clientHeight : 0,
          };
        });
        assert.deepEqual(fit, { clippedHeadings: [], overflowingBadges: 0, page: 0, main: 0 }, JSON.stringify(fit));
      });
});

test("the board scrolls with no visible bar and a faint thumb shows only while a column scrolls", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const server = await openBoard(page);
  t.after(() => server.close());
  const column = page.locator("#prospectsCards");
  assert.deepEqual(
    await page.evaluate(() => {
      const scrollers = document.querySelectorAll("#kanban, .kanban-column[data-column], #prospectsCards");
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
      const quickAdd = page.locator(".quick-add-trigger").first();
      const adds = () =>
        page
          .locator("#addDealOpen, .quick-add-trigger")
          .evaluateAll((nodes) => nodes.filter((node) => node.checkVisibility()).map((node) => node.id || "Quick add"));
      await quickAdd.waitFor({ state: "hidden" });
      assert.deepEqual(await adds(), ["addDealOpen"], "the board's Add is the only add control");
      await page.locator(".kanban-column[data-column] .kanban-card .card-open").first().click();
      await page.locator("#recordPanel:not([hidden])").waitFor();
      await quickAdd.waitFor();
      assert.deepEqual(await adds(), ["Quick add"], "an open deal offers Quick add instead");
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
        return {
          // Non-text: 3:1 for the marks that carry meaning.
          ownerRing: worst(".kanban-card .owner", (node) =>
            contrast(getComputedStyle(node).borderTopColor, fill(node)),
          ),
          cardFocus: worst(".kanban-column .kanban-card", (node) =>
            contrast(token("--focus-ring"), fill(node.parentElement)),
          ),
          // The hairline fold under a column's last visible card marks more cards below.
          foldCue: worst(".kanban-column[data-column]", (node) =>
            contrast(getComputedStyle(node, "::after").borderTopColor, fill(node)),
          ),
          // A column under a dragged card fills with surface-2 inside its dashed outline.
          dropOutline: contrast(token("--fg-muted"), token("--surface-2")),
          // Text: 4.5:1.
          ownerLetter: worst(".kanban-card .owner", text),
          attention: worst(".kanban-card .deal-board-badge", text),
          counts: worst(":is(.kanban-column, .closed-column) > h3 small", text),
          phaseNames: worst(".kanban-column > h3 button > span", text),
          addProspect: worst("#prospectsLane .column-add", text),
          parkedDock: worst(".parked-lane > summary", text),
          freshness: worst("#boardAsOf", text),
        };
      });
      const short = Object.entries(ratios).filter(
        ([mark, ratio]) => ratio < (["ownerRing", "cardFocus", "dropOutline", "foldCue"].includes(mark) ? 3 : 4.5),
      );
      assert.deepEqual(short, [], JSON.stringify(ratios));
    });
});
