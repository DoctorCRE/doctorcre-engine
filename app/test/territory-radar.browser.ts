import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import type { RadarFeed, RadarLiveMatches } from "../../shared/territory-radar-wire.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { chromium } from "./browser-harness.ts";
import {
  DEAL,
  edition as editionFixture,
  snapshot as editionSnapshot,
  LEAD,
} from "./territory-radar-edition.fixture.ts";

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
  sources: { enabled: 4, ok_last_run: 2, failed_last_run: 1, last_run_finished_at: "2026-12-06T18:00:00Z" },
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
  for (const { width, touch, colorScheme } of [
    { width: 320, touch: true, colorScheme: "light" },
    { width: 390, touch: true, colorScheme: "dark" },
    { width: 820, touch: true, colorScheme: "light" },
    { width: 1440, touch: false, colorScheme: "light" },
    { width: 1440, touch: true, colorScheme: "dark" },
  ] as const) {
    await t.test(`${width}px ${colorScheme} with ${touch ? "touch" : "mouse"}`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 920 }, hasTouch: touch, colorScheme });
      t.after(() => page.close());
      const pageResponse = await page.goto(`${server.origin}/territory-radar?mode=live&view=all`);
      assert.equal(pageResponse?.status(), 200);
      const row = page.locator(".radar-rows > li").first();
      const matches = row.locator("summary").filter({ hasText: "2 possible matches" });
      await matches.waitFor();
      const disclosure = await matches.evaluate((node) => ({
        display: getComputedStyle(node).display,
        marker: getComputedStyle(node).listStyleType,
        height: node.getBoundingClientRect().height,
      }));
      assert.equal(disclosure.display, "list-item");
      assert.equal(disclosure.marker, "disclosure-closed");
      if (touch) assert.ok(disclosure.height >= 44);
      await matches.click();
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

const SECOND = "00000000-0000-4000-8000-00000000e005";
const leadStory = editionFixture.lead_story;
assert.ok(leadStory);
const [leadCard] = leadStory.sources;
assert.ok(leadCard);
const multiSource = {
  ...editionSnapshot,
  edition: {
    ...editionFixture,
    lead_story: {
      ...leadStory,
      sources: [
        ...leadStory.sources,
        {
          ...leadCard,
          item_id: SECOND,
          title: "Harbor Regional Hospital tower rezoning notice",
          source_name: "Example County Gazette",
          stage: "filed" as const,
          live_matches: undefined,
        },
      ],
    },
  },
};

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
          if (path === "/api/engine/territory-radar/snapshot") return Response.json(multiSource);
          if (path === "/api/engine/territory-radar") return Response.json(archive);
          if (path.endsWith("/state")) {
            const { state } = await request.json();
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
      await expect(page.locator(".radar-freshness-pill")).toContainText("2/4 sources healthy · 1 failed · 1 not run");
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
      assert.equal(
        await page.locator(".radar-rumors").evaluate((node) => getComputedStyle(node).borderTopStyle),
        "dashed",
      );
      const briefTops = await page
        .locator(".radar-briefs .radar-story")
        .evaluateAll((stories) => stories.slice(0, 2).map((story) => Math.round(story.getBoundingClientRect().top)));
      assert.equal(briefTops[0] === briefTops[1], width >= 1024, "two brief columns on a computer, one on a phone");
      const paper = page.locator(".radar-paper");
      assert.equal(await page.locator("[style]").count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (width === 390) {
        const toolbar = await page.evaluate(() => {
          const tabs = document.querySelector(".radar-tabs");
          const buttons = [...document.querySelectorAll(".radar-tabs .v2-tab")].map((el) => ({
            label: el.textContent?.trim(),
            rect: el.getBoundingClientRect(),
            clipped: el.scrollWidth > el.clientWidth,
          }));
          const refresh = document.querySelector(".radar-refresh")?.getBoundingClientRect();
          const last = buttons.at(-1)?.rect;
          return {
            tabsOverflow: Boolean(tabs && tabs.scrollWidth > tabs.clientWidth),
            clippedTabs: buttons.filter((entry) => entry.clipped).map((entry) => entry.label),
            overlapsRefresh: Boolean(last && refresh && last.right > refresh.left),
          };
        });
        assert.deepEqual(
          toolbar,
          { tabsOverflow: false, clippedTabs: [], overlapsRefresh: false },
          "390px phone toolbar fits all three tabs and Refresh without clipping or overlap",
        );
      }
      if (touch) {
        assert.deepEqual(
          await paper.locator("a:visible, button:visible, summary").evaluateAll((controls) =>
            controls.flatMap((control) => {
              const box = control.getBoundingClientRect();
              return box.width >= 44 && box.height >= 44 ? [] : [control.textContent?.trim(), box.width, box.height];
            }),
          ),
          [],
        );
      }

      saves.length = 0;
      assert.deepEqual(await lead.locator(".radar-story-actions").getByRole("button").allTextContents(), [
        "Read source & matches",
      ]);
      await expect(page.locator(".radar-dispatch summary")).toHaveText("1 signal in this dispatch");
      await expect(page.locator(".radar-dispatch .radar-story-source")).toBeHidden();
      await lead.getByRole("button", { name: "Read source & matches" }).click();
      const pane = page.locator(width < 1024 ? ".radar-sheet" : ".radar-pane");
      await expect(pane.getByRole("link", { name: "Example Surgery Suite Search" })).toHaveAttribute(
        "href",
        `/deals?deal=${DEAL}`,
      );
      await pane.getByRole("button", { name: "Watch", exact: true }).click();
      await expect(pane.getByRole("button", { name: "Watch", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => saves).toEqual([[LEAD, "watching"]]);
      await expect(lead.locator(".radar-mine")).toHaveText("Watching");
      await expect(pane.getByRole("link", { name: "Ask Doc about this signal" })).toBeVisible();
      await pane.getByRole("button", { name: "Example County Gazette · Filed" }).click();
      await expect(pane.getByRole("heading", { name: "Harbor Regional Hospital tower rezoning notice" })).toBeFocused();
      assert.equal(new URL(page.url()).searchParams.get("item"), SECOND);
      await pane.getByRole("button", { name: "Example County Development Review · Hearing set" }).click();
      await expect(
        pane.getByRole("heading", { name: "Harbor Regional Hospital patient tower site plan" }),
      ).toBeVisible();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await pane.getByRole("button", { name: "Close signal" }).click();
      await expect(pane).toHaveCount(0);

      await page.getByRole("button", { name: "View all in All Signals" }).click();
      await expect(page.locator(".radar-rows > li")).toHaveCount(40);
      assert.equal(
        await page.evaluate(() => scrollY),
        0,
        "All Signals opens at its filters, not the dispatch's offset",
      );
    });
  }
});

test("Past weeks and a missing dated issue keep their place through the keyboard and browser history in Chromium", async (t) => {
  const mondays = Array.from({ length: 106 }, (_, index) => ({
    week_of: new Date(Date.UTC(2026, 11, 14) - index * 7 * 86_400_000).toISOString().slice(0, 10),
    stories: index === 0 ? 4 : index % 3,
  }));
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        async fetch(request: Request) {
          const url = new URL(request.url);
          if (url.pathname === "/auth/session") {
            return Response.json({ ok: true, actor: { slug: "joe", display: "Joe" }, csrf_token: "synthetic-csrf" });
          }
          if (url.pathname === "/api/engine/territory-radar/weeks") return Response.json({ weeks: mondays });
          if (url.pathname === "/api/engine/territory-radar/snapshot") {
            const week = url.searchParams.get("week_of");
            if (week === "2026-12-21") return Response.json({ error: "not_found" }, { status: 404 });
            return Response.json({ ...editionSnapshot, week_of: week ?? editionSnapshot.week_of });
          }
          if (url.pathname === "/api/engine/territory-radar") return Response.json(feed);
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
    { width: 1440, touch: false },
  ]) {
    await t.test(`${width}px with ${touch ? "touch" : "mouse"}`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch });
      t.after(() => page.close());
      await page.goto(`${server.origin}/territory-radar?mode=live&view=weeks`);
      await expect(page.locator(".radar-week-list a")).toHaveCount(106);
      for (const year of ["2026", "2025", "2024"])
        await expect(page.getByRole("heading", { name: year, exact: true })).toBeVisible();
      const row = page.getByRole("link", { name: "Week of Dec 7, 2026, 1 story" });
      await row.focus();
      await page.keyboard.press("Enter");
      const archive = page.getByRole("tabpanel", { name: "Past weeks" });
      await expect(archive.getByRole("heading", { name: "Week of Dec 7, 2026" })).toBeVisible();
      await expect(archive.getByRole("button", { name: "Latest edition" })).toBeVisible();
      await expect(page.getByRole("tab", { name: "Past weeks" })).toHaveAttribute("aria-selected", "true");
      assert.equal(new URL(page.url()).searchParams.get("week"), "2026-12-07");
      await page.goBack();
      await expect(page.getByRole("tab", { name: "Past weeks" })).toHaveAttribute("aria-selected", "true");
      await page.goForward();
      await expect(archive.getByRole("heading", { name: "Week of Dec 7, 2026" })).toBeVisible();
      await page.getByRole("tab", { name: "Weekly Edition" }).click();
      await expect(page.getByRole("tab", { name: "Weekly Edition" })).toHaveAttribute("aria-selected", "true");
      assert.equal(new URL(page.url()).searchParams.has("week"), false);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

      await page.goto(`${server.origin}/territory-radar?mode=live&week=2026-12-21`);
      const missing = page.locator(".radar-missing");
      await expect(missing.getByRole("heading", { name: "Week of Dec 21, 2026" })).toBeVisible();
      for (const name of ["Try again", "Latest edition", "Past weeks"])
        await expect(missing.getByRole("button", { name, exact: true })).toBeVisible();
      if (touch) {
        assert.deepEqual(
          await missing.locator("button").evaluateAll((controls) =>
            controls.flatMap((control) => {
              const box = control.getBoundingClientRect();
              return box.width >= 44 && box.height >= 44 ? [] : [control.textContent?.trim(), box.width, box.height];
            }),
          ),
          [],
        );
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await missing.getByRole("button", { name: "Past weeks", exact: true }).click();
      await expect(page.getByRole("tab", { name: "Past weeks" })).toHaveAttribute("aria-selected", "true");
      await page.goBack();
      await page.locator(".radar-missing").getByRole("button", { name: "Latest edition" }).click();
      await expect(page.locator(".radar-masthead h2")).toHaveText("Week of Dec 14");
      assert.equal(new URL(page.url()).searchParams.has("week"), false);

      await page.goto(`${server.origin}/territory-radar?mode=live&week=2026-12-14`);
      await expect(page.locator(".radar-masthead h2")).toHaveText("Week of Dec 14");
      await expect(page.getByRole("tab", { name: "Weekly Edition" })).toHaveAttribute("aria-selected", "true");
      await expect(page.getByRole("button", { name: "Latest edition" })).toHaveCount(0);
      assert.equal(new URL(page.url()).searchParams.get("week"), "2026-12-14");

      await page.goto(`${server.origin}/territory-radar?mode=live&week=2026-12-07`);
      await expect(archive.getByRole("heading", { name: "Week of Dec 7, 2026" })).toBeVisible();
      await archive.getByRole("button", { name: "Latest edition" }).click();
      await expect(page.getByRole("tab", { name: "Weekly Edition" })).toHaveAttribute("aria-selected", "true");
      assert.equal(new URL(page.url()).searchParams.has("week"), false);
    });
  }
});

test("a brief sharing lead citations keeps its own citations, restores focus on Escape, and restores a dismissed citation on Undo in Chromium", async (t) => {
  const SHARED_SECOND = "00000000-0000-4000-8000-00000000e007";
  const BRIEF_EXTRA = "00000000-0000-4000-8000-00000000e006";
  const [firstBrief, ...restBriefs] = editionFixture.briefs;
  assert.ok(firstBrief);
  const sharedSecondaryCard = {
    ...leadCard,
    item_id: SHARED_SECOND,
    title: "Harbor Regional Hospital county agenda memo",
    source_name: "Example County Clerk",
    stage: "announced" as const,
    live_matches: undefined,
  };
  const briefExtraCard = {
    ...leadCard,
    item_id: BRIEF_EXTRA,
    title: "Harbor Regional Hospital utility easement approval",
    source_name: "Example Zoning Board",
    stage: "approved" as const,
    live_matches: undefined,
  };
  let briefExtraState: "watching" | "pinned" | "dismissed" | null = null;
  const currentEdition = () => ({
    ...multiSource,
    edition: {
      ...multiSource.edition,
      lead_story: {
        ...multiSource.edition.lead_story,
        sources: [...multiSource.edition.lead_story.sources, sharedSecondaryCard],
      },
      briefs: [
        {
          ...firstBrief,
          sources:
            briefExtraState === "dismissed"
              ? [leadCard, sharedSecondaryCard]
              : [leadCard, sharedSecondaryCard, { ...briefExtraCard, my_state: briefExtraState }],
        },
        ...restBriefs,
      ],
    },
  });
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
          if (path === "/api/engine/territory-radar/snapshot") return Response.json(currentEdition());
          if (path === "/api/engine/territory-radar") return Response.json(feed);
          if (path.endsWith("/state")) {
            const itemId = path.split("/").at(-2);
            const { state } = await request.json();
            if (itemId === BRIEF_EXTRA) briefExtraState = state;
            return Response.json({ item_id: itemId, state, updated_at: "2026-12-14T13:00:00Z" });
          }
          return Response.json({ error: "not_found" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  t.after(() => page.close());

  await page.goto(`${server.origin}/territory-radar?mode=live`);
  const leadButton = page.locator(".radar-lead").getByRole("button", { name: "Read source & matches" });
  const briefButton = page
    .locator('[aria-labelledby="radar-briefs-heading"] .radar-story')
    .first()
    .getByRole("button", { name: "Read source & matches" });
  const pane = page.locator(".radar-pane");

  await leadButton.focus();
  await page.keyboard.press("Enter");
  await expect(pane.getByRole("button", { name: "Example County Gazette · Filed" })).toBeVisible();
  await expect(pane.getByRole("button", { name: "Example County Clerk · Announced" })).toBeVisible();
  await expect(pane.getByRole("button", { name: "Example Zoning Board · Approved" })).toHaveCount(0);
  await pane.getByRole("button", { name: "Example County Gazette · Filed" }).click();
  await expect(pane.getByRole("heading", { name: "Harbor Regional Hospital tower rezoning notice" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(pane).toHaveCount(0);
  await expect(leadButton).toBeFocused();

  await briefButton.focus();
  await page.keyboard.press("Enter");
  await expect(pane.getByRole("button", { name: "Example County Clerk · Announced" })).toBeVisible();
  await expect(pane.getByRole("button", { name: "Example Zoning Board · Approved" })).toBeVisible();
  await expect(pane.getByRole("button", { name: "Example County Gazette · Filed" })).toHaveCount(0);
  await pane.getByRole("button", { name: "Example County Clerk · Announced" }).click();
  await expect(pane.getByRole("heading", { name: "Harbor Regional Hospital county agenda memo" })).toBeFocused();
  await expect(pane.getByRole("button", { name: "Example Zoning Board · Approved" })).toBeVisible();
  await expect(pane.getByRole("button", { name: "Example County Gazette · Filed" })).toHaveCount(0);

  await pane.getByRole("button", { name: "Example Zoning Board · Approved" }).click();
  await expect(pane.getByRole("heading", { name: "Harbor Regional Hospital utility easement approval" })).toBeFocused();
  await expect(pane.getByRole("button", { name: "Example County Development Review · Hearing set" })).toBeVisible();
  await pane.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(page.locator(".radar-live")).toHaveText("Signal dismissed.");

  await page.keyboard.press("Escape");
  await expect(pane).toHaveCount(0);
  await expect(briefButton).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(pane.getByRole("button", { name: "Example County Clerk · Announced" })).toBeVisible();
  await expect(pane.getByRole("button", { name: "Example Zoning Board · Approved" })).toHaveCount(0);

  await page.locator(".radar-notice").getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".radar-live")).toHaveText("Signal cleared.");
  await expect(pane.getByRole("button", { name: "Example Zoning Board · Approved" })).toBeVisible();
  await expect(pane.getByRole("button", { name: "Example County Gazette · Filed" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(pane).toHaveCount(0);
  await expect(briefButton).toBeFocused();
});

test("the closed freshness pill shows unrun counts without clipping across narrow desktop, phone, and wide desktop", async (t) => {
  const crowdedFeed: RadarFeed = {
    ...feed,
    sources: { enabled: 61, ok_last_run: 49, failed_last_run: 10, last_run_finished_at: "2026-12-06T18:00:00Z" },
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
          if (path === "/api/engine/territory-radar") return Response.json(crowdedFeed);
          return Response.json({ error: "not_found" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const { width, touch, expectSingleLine } of [
    { width: 390, touch: true, expectSingleLine: false },
    { width: 761, touch: false, expectSingleLine: false },
    { width: 820, touch: false, expectSingleLine: false },
    { width: 1440, touch: false, expectSingleLine: true },
  ]) {
    await t.test(`${width}px with ${touch ? "touch" : "mouse"}`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch });
      t.after(() => page.close());
      if (width === 820) {
        const pendingFeed = Promise.withResolvers<void>();
        await page.route("**/api/engine/territory-radar?*", async (route) => {
          await pendingFeed.promise;
          await route.continue();
        });
        try {
          await page.goto(`${server.origin}/territory-radar?mode=live`);
          await expect(page.locator(".radar-masthead h2")).toBeVisible();
          await expect(page.locator('.radar-freshness-pill[data-status="ok"]')).toHaveCount(0);
        } finally {
          pendingFeed.resolve();
        }
      } else {
        await page.goto(`${server.origin}/territory-radar?mode=live`);
      }
      const pill = page.locator(".radar-freshness-pill");
      await expect(pill).toHaveAttribute("aria-expanded", "false");
      await expect(pill).toContainText("49/61 sources healthy · 10 failed · 2 not run");
      const geometry = await pill.evaluate((button) => {
        const container = button.closest(".radar-freshness");
        const topbar = button.closest("#appTopbar");
        const pillRect = button.getBoundingClientRect();
        const textNode = [...button.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent);
        const text = textNode?.textContent ?? "";
        const unrunIndex = text.indexOf("2 not run");
        const fullRange = document.createRange();
        const unrunRange = document.createRange();
        if (textNode) {
          fullRange.selectNodeContents(textNode);
          if (unrunIndex >= 0) {
            unrunRange.setStart(textNode, unrunIndex);
            unrunRange.setEnd(textNode, unrunIndex + "2 not run".length);
          }
        }
        const fullRect = fullRange.getBoundingClientRect();
        const unrunRect = unrunRange.getBoundingClientRect();
        const lineCount = fullRange.getClientRects().length;
        const containerRect = container?.getBoundingClientRect();
        const topbarRect = topbar?.getBoundingClientRect();
        const headerSiblings = [
          document.querySelector(".radar-tabs")?.getBoundingClientRect(),
          document.querySelector(".radar-refresh")?.getBoundingClientRect(),
          document.querySelector(".radar-masthead")?.getBoundingClientRect(),
        ].filter((rect): rect is DOMRect => Boolean(rect));
        const overlapsSibling = headerSiblings.some(
          (rect) =>
            pillRect.left < rect.right - 0.5 &&
            pillRect.right > rect.left + 0.5 &&
            pillRect.top < rect.bottom - 0.5 &&
            pillRect.bottom > rect.top + 0.5,
        );
        return {
          pillOverflowX: button.scrollWidth > button.clientWidth,
          pillOverflowY: button.scrollHeight > button.clientHeight + 1,
          containerOverflowX: Boolean(container && container.scrollWidth > container.clientWidth),
          fullTextInsidePill:
            fullRect.width > 0 &&
            fullRect.left >= pillRect.left - 0.5 &&
            fullRect.right <= pillRect.right + 0.5 &&
            fullRect.top >= pillRect.top - 0.5 &&
            fullRect.bottom <= pillRect.bottom + 0.5,
          unrunVisibleInsidePill:
            unrunRect.width > 0 &&
            unrunRect.left >= pillRect.left - 0.5 &&
            unrunRect.right <= pillRect.right + 0.5 &&
            unrunRect.top >= pillRect.top - 0.5 &&
            unrunRect.bottom <= pillRect.bottom + 0.5,
          insideContainer: Boolean(
            containerRect && pillRect.left >= containerRect.left - 0.5 && pillRect.right <= containerRect.right + 0.5,
          ),
          insideTopbar:
            !topbarRect || (pillRect.top >= topbarRect.top - 0.5 && pillRect.bottom <= topbarRect.bottom + 0.5),
          insideViewport: pillRect.left >= 0 && pillRect.right <= innerWidth + 0.5,
          overlapsSibling,
          lineCount,
          pageOverflowX: document.documentElement.scrollWidth > innerWidth,
        };
      });
      assert.deepEqual(
        geometry,
        {
          pillOverflowX: false,
          pillOverflowY: false,
          containerOverflowX: false,
          fullTextInsidePill: true,
          unrunVisibleInsidePill: true,
          insideContainer: true,
          insideTopbar: true,
          insideViewport: true,
          overlapsSibling: false,
          lineCount: expectSingleLine ? 1 : geometry.lineCount,
          pageOverflowX: false,
        },
        `closed freshness pill geometry at ${width}px`,
      );
      if (expectSingleLine) assert.equal(geometry.lineCount, 1, "wide desktop keeps the freshness pill on one line");
    });
  }
});

test("the open freshness popover lists sources without coverage on screen and closes when the view changes", async (t) => {
  const issues = [
    {
      name: "Example County Agendas",
      jurisdiction: "Example County",
      last_status: "failed",
      last_error_kind: "timeout",
      last_ok_at: "2026-11-30T02:40:00Z",
    },
    {
      name: "Sample City Permits",
      jurisdiction: "Sample City",
      last_status: "not_run",
      last_error_kind: null,
      last_ok_at: null,
    },
  ];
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
          if (path === "/api/engine/territory-radar/snapshot")
            return Response.json({ ...editionSnapshot, source_issues: issues });
          if (path === "/api/engine/territory-radar/weeks") return Response.json({ weeks: [] });
          if (path === "/api/engine/territory-radar") return Response.json(feed);
          return Response.json({ error: "not_found" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const { width, height, touch } of [
    { width: 1440, height: 900, touch: false },
    { width: 820, height: 900, touch: false },
    { width: 390, height: 844, touch: true },
  ]) {
    await t.test(`${width}px`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: touch });
      t.after(() => page.close());
      await page.goto(`${server.origin}/territory-radar?mode=live`);
      const pill = page.locator(".radar-freshness-pill");
      await pill.click();
      const note = page.locator("#radar-freshness-note");
      await expect(note.getByRole("listitem")).toHaveText([
        "Example County Agendas (Example County): the site timed out; last good read Nov 29, 2026",
        "Sample City Permits (Sample City): not run in the last harvest; no good read yet",
      ]);
      const box = await note.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width + 0.5, `the popover stays on screen at ${width}px`);
      for (const name of ["Past weeks", "All Signals"]) {
        await page.getByRole("tab", { name }).click();
        await expect(note).toHaveCount(0);
        await expect(pill).toHaveAttribute("aria-expanded", "false");
        await pill.click();
        await expect(note).toBeVisible();
      }
    });
  }
});
