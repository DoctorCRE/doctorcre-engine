import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import type { RadarFeed, RadarLiveMatches } from "../../shared/territory-radar-wire.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";
import { DEAL, LEAD, edition as editionFixture, snapshot as editionSnapshot } from "./territory-radar-edition.fixture.ts";

const signal = "00000000-0000-4000-8000-000000000201";
const deal = "00000000-0000-4000-8000-000000000401";
const lead = "00000000-0000-4000-8000-000000000501";

const liveMatches: RadarLiveMatches = {
  targets: [
    {
      kind: "space_need",
      id: deal,
      name: "Example Dental Search",
      segment: null,
      next_move: "research",
      constraints: [
        { kind: "place", text: "Example Market" },
        { kind: "use", text: "Dental" },
        { kind: "timing", text: "Reported delivery 2027-05-01 by move-in target 2027-08-01" },
        { kind: "stage", text: "Permitted" },
      ],
    },
    {
      kind: "lead",
      id: lead,
      name: "Example Dental Lead",
      segment: "expansion",
      next_move: "visit",
      constraints: [{ kind: "use", text: "Dental" }],
    },
  ],
  conflicts: ["area", "delivery", "use"],
  sources: [
    {
      name: "Example County",
      url: "https://records.example.test/permit",
      at: "2026-12-04T18:00:00Z",
      date_kind: "published",
      stage: "permitted",
      area: "4,000 sf",
      delivery: "2027-05-01",
      use: "Dental",
    },
    {
      name: "Example Journal",
      url: "https://journal.example.test/project",
      at: "2026-12-05T18:00:00Z",
      date_kind: "detected",
      stage: "permitted",
      area: "5,000 sf",
      delivery: "2027-06-01",
      use: "Office",
    },
  ],
};

const feed: RadarFeed = {
  schema_version: "territory-radar-feed.v1",
  sources: { enabled: 2, ok_last_run: 2, failed_last_run: 0, last_run_finished_at: "2026-12-06T18:00:00Z" },
  items: [
    {
      id: signal,
      story_key: "a".repeat(64),
      source_id: "example",
      source_name: "Example County",
      source_url: "https://records.example.test/permit",
      title: "Example dental development, permit DEV-762",
      summary: "Example development report.",
      stage: "permitted",
      previous_stage: null,
      stage_changed_at: null,
      category: "medical",
      corridor: "pensacola",
      market_id: null,
      jurisdiction: "Example County",
      location_text: "Example Town",
      relevance: 80,
      signal_tier: 1,
      confidence: "official",
      my_state: null,
      detected_at: "2026-12-06T18:00:00Z",
      published_at: "2026-12-04T18:00:00Z",
      live_matches: liveMatches,
    },
  ],
  next_before: null,
};

test("Radar matches fit the feed and reading pane in Chromium", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        async fetch(request: Request) {
          const path = new URL(request.url).pathname;
          if (path === "/auth/session") {
            return Response.json({ ok: true, actor: { slug: "joe", display: "Joe" }, csrf_token: "synthetic-csrf" });
          }
          if (path === "/api/engine/territory-radar") return Response.json(feed);
          return Response.json({ error: "not_found" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const { width, touch } of [
    { width: 320, touch: true },
    { width: 390, touch: true },
    { width: 1440, touch: false },
    { width: 1440, touch: true },
  ]) {
    await t.test(`${width}px with ${touch ? "touch" : "mouse"}`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 920 }, hasTouch: touch });
      t.after(() => page.close());
      const pageResponse = await page.goto(`${server.origin}/territory-radar?mode=live&view=all`);
      assert.equal(pageResponse?.status(), 200);
      const row = page.locator(".radar-rows > li").first();
      await row.getByText("2 possible matches").click();
      const regions = [row];
      for (const region of regions) {
        await expect(region.getByRole("link", { name: "Example Dental Search" })).toHaveAttribute(
          "href",
          `/deals?deal=${deal}`,
        );
        await expect(region.getByRole("link", { name: "Example Dental Lead" })).toHaveAttribute(
          "href",
          `/leads/${lead}`,
        );
        await expect(region.getByText(/Competing reports/)).toBeVisible();
        await expect(region.getByText(/4,000 sf/)).toBeVisible();
        await expect(region.getByText(/5,000 sf/)).toBeVisible();
        await expect(region.getByText(/Published Dec 4, 2026/)).toBeVisible();
        await expect(region.getByText(/Detected Dec 5, 2026/)).toBeVisible();
        await expect(region.getByText(/Research the reported plans/)).toBeVisible();
        await expect(region.getByText(/Visit the site/)).toBeVisible();
        assert.equal(await region.locator("[style]").count(), 0);
        assert.equal(await region.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
        if (touch) {
          assert.deepEqual(
            await region.locator("summary, a, button").evaluateAll((controls) =>
              controls.flatMap((control) => {
                const box = control.getBoundingClientRect();
                return box.width >= 44 && box.height >= 44 ? [] : [control.textContent?.trim(), box.width, box.height];
              }),
            ),
            [],
          );
        }
        if (region === row) {
          await row.getByRole("button", { name: /Example dental development/ }).click();
          regions.push(
            page
              .locator(width < 1024 ? ".radar-sheet" : ".radar-pane")
              .locator('[aria-label="Possible matches"]')
              .first(),
          );
        }
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    });
  }
});

test("the Weekly Edition reads as an unclipped newspaper in Chromium, light and dark", async (t) => {
  const saves: unknown[] = [];
  const [first] = feed.items;
  assert.ok(first);
  const archive: RadarFeed = {
    ...feed,
    items: Array.from({ length: 40 }, (_, index) => ({
      ...first,
      id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      title: `Example Corridor signal ${index}`,
      live_matches: undefined,
    })),
  };
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        async fetch(request: Request) {
          const path = new URL(request.url).pathname;
          if (path === "/auth/session") {
            return Response.json({ ok: true, actor: { slug: "joe", display: "Joe" }, csrf_token: "synthetic-csrf" });
          }
          if (path === "/api/engine/territory-radar/snapshot") return Response.json(editionSnapshot);
          if (path === "/api/engine/territory-radar") return Response.json(archive);
          if (path.endsWith("/state")) {
            const { state } = await request.json<{ state: string | null }>();
            saves.push([path.split("/").at(-2), state]);
            return Response.json({ item_id: path.split("/").at(-2), state, updated_at: "2026-12-14T13:00:00Z" });
          }
          return Response.json({ error: "not_found" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const { width, touch, theme } of [
    { width: 320, touch: true, theme: "light" },
    { width: 390, touch: true, theme: "dark" },
    { width: 1440, touch: false, theme: "dark" },
    { width: 1440, touch: true, theme: "light" },
  ]) {
    await t.test(`${width}px ${theme} with ${touch ? "touch" : "mouse"}`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch });
      t.after(() => page.close());
      await page.addInitScript((value) => {
        localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: value }));
      }, theme);
      await page.goto(`${server.origin}/territory-radar?mode=live`);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
      const masthead = page.locator(".radar-masthead h2");
      await expect(masthead).toHaveText("Week of Dec 14");
      const unclipped = () =>
        masthead.evaluate((heading) => {
          const box = heading.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + 2);
          return box.top >= 0 && hit !== null && heading.contains(hit);
        });
      assert.equal(await unclipped(), true, "the masthead's first line is on screen and uncovered");
      await expect(page.getByRole("tab", { name: "Weekly Edition" })).toHaveAttribute("aria-selected", "true");
      for (const name of ["Editor's Note", "Lead Story", "Front-Page Briefs", "Corridor Dispatches", "Rumor Mill"])
        await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
      const lead = page.locator(".radar-lead");
      await expect(lead.getByRole("heading", { name: editionFixture.lead_story?.headline ?? "" })).toBeVisible();
      await expect(lead.getByText("Why it matters")).toBeVisible();
      await expect(lead.getByText("Space need · Example Surgery Suite Search")).toBeVisible();
      await expect(page.locator(".radar-rumor").getByText("Unconfirmed rumor")).toBeVisible();
      assert.equal(await page.locator(".radar-rumors").evaluate((node) => getComputedStyle(node).borderTopStyle), "dashed");
      const briefTops = await page
        .locator(".radar-briefs .radar-story")
        .evaluateAll((stories) => stories.slice(0, 2).map((story) => Math.round(story.getBoundingClientRect().top)));
      assert.equal(briefTops[0] === briefTops[1], width >= 1024, "two brief columns on a computer, one on a phone");
      const paper = page.locator(".radar-paper");
      assert.equal(await page.locator("[style]").count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (touch) {
        assert.deepEqual(
          await paper.locator("a, button").evaluateAll((controls) =>
            controls.flatMap((control) => {
              const box = control.getBoundingClientRect();
              return box.width >= 44 && box.height >= 44 ? [] : [control.textContent?.trim(), box.width, box.height];
            }),
          ),
          [],
        );
      }

      saves.length = 0;
      await lead.getByRole("button", { name: "Watch", exact: true }).click();
      await expect(lead.getByRole("button", { name: "Watching" })).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => saves).toEqual([[LEAD, "watching"]]);
      await lead.getByRole("button", { name: "Watching" }).click();
      await expect(lead.getByRole("button", { name: "Watch", exact: true })).toHaveAttribute("aria-pressed", "false");
      await expect.poll(() => saves).toEqual([
        [LEAD, "watching"],
        [LEAD, null],
      ]);

      await lead.getByRole("button", { name: "Read source & matches" }).click();
      const pane = page.locator(width < 1024 ? ".radar-sheet" : ".radar-pane");
      await expect(pane.getByRole("link", { name: "Example Surgery Suite Search" })).toHaveAttribute(
        "href",
        `/deals?deal=${DEAL}`,
      );
      await pane.getByRole("button", { name: "Close signal" }).click();
      await expect(pane).toHaveCount(0);

      if (width < 1024) {
        await page.getByRole("tab", { name: "All Signals" }).click();
        await expect(page.locator(".radar-rows > li")).toHaveCount(40);
        await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
        await page.getByRole("tab", { name: "Weekly Edition" }).click();
        await expect(masthead).toBeVisible();
        assert.equal(await unclipped(), true, "returning from a scrolled archive starts at the masthead");
      }
    });
  }
});
