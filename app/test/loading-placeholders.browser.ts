import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Page, Route } from "@playwright/test";
import { buildArtifact } from "../scripts/artifact.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer } from "./fixture-probe.ts";

const reply = (route: Route, value: unknown) =>
  route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(value) }] } } });

const step = "00000000-0000-0000-0000-000000000010";
const task = {
  item_id: `next_action:${step}`,
  source_type: "next_action",
  source_id: step,
  source_version: "7",
  source_state: "needs_attention",
  base_version: "legacy:7",
  title: "Send the sample floor plan",
  activity_at: "2026-11-02T12:00:00.000Z",
  completed_at: null,
  due_on: null,
  hold_until: null,
  snoozed_until: null,
  disposition: "inbox",
  section: "inbox",
  unseen: false,
  explicit_unsettle: false,
  auto_settled: false,
  context_label: "Example Dental",
  open_url: "/deals?deal=00000000-0000-0000-0000-000000000001&focus=next-step",
  kind_label: "Task",
  action_id: step,
  action_version: 7,
  deal_id: "00000000-0000-0000-0000-000000000001",
  merged_source_ids: [step],
  waiting_version: 0,
  waiting_on: null,
};
const inbox = {
  ok: true,
  schema_version: "home-inbox.v5",
  truncated: false,
  limit: 1000,
  working_collapsed: true,
  auto_settle_enabled: true,
  items: [task],
};
const empty = { count: 0, items: [] };
const dashboard = {
  ok: true,
  schema_version: "home-inbox.v6",
  home_mark_drop: true,
  home_proposal_drop: true,
  reminders: {
    count: 1,
    items: [
      {
        ...task,
        card_id: task.item_id,
        base_version: "7:0:inbox",
        why: "The practice asked for it",
        primary_action: "Mark done",
        source_activity: null,
        undo_completion: false,
        returns_at: null,
        waiting_reason: null,
        days_late: null,
        late_label: null,
      },
    ],
  },
  inbox: empty,
  waiting: empty,
};
const deal = {
  id: "demo-deal",
  name: "Demo Placeholder Practice",
  phase: "Research",
  owner: "joe",
  operating_state: "active",
};
const board = { actor: "joe", workspace_kind: "team", deals: [deal] };
const dealRoom = {
  ...deal,
  deal_id: deal.id,
  thread: [],
  critical_dates: [],
  next_actions: [],
  activities: [],
  events: [],
};

type Screen = {
  name: string;
  path: string;
  held: string;
  answers: Record<string, unknown>;
  shape: string;
  status: string;
  content: (page: Page) => ReturnType<Page["locator"]>;
};
const screens: Screen[] = [
  {
    name: "Deals board",
    path: "/deals?mode=live",
    held: "deal-room-board",
    answers: { "deal-room-board": board },
    shape: ".board-placeholder-card",
    status: "Updating…",
    content: (page) => page.locator('.kanban-card[data-id="demo-deal"]'),
  },
  {
    name: "Deals list",
    path: "/deals?mode=live&view=list",
    held: "deal-room-board",
    answers: { "deal-room-board": board },
    shape: ".board-placeholder-row",
    status: "Updating…",
    content: (page) => page.locator('.deal-row[data-id="demo-deal"]'),
  },
  {
    name: "Deal page",
    path: "/deals?mode=live&deal=demo-deal",
    held: "get-deal-room",
    answers: { "deal-room-board": board, "get-deal-room": dealRoom },
    shape: ".deal-placeholder .panel-section",
    status: "Updating…",
    content: (page) => page.getByRole("region", { name: "Deal snapshot" }),
  },
];

let outDir: string;
let origin: string;
let browser: Awaited<ReturnType<typeof chromium.launch>>;
let closeServer: () => Promise<unknown>;
before(async () => {
  outDir = await temporaryDirectory("loading-placeholders-");
  await buildArtifact({ root: process.cwd(), outDir });
  const server = await ownedFixtureServer({ root: join(outDir, "site") });
  origin = server.origin;
  closeServer = server.close;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await closeServer?.();
  if (outDir) await rm(outDir, { recursive: true, force: true });
});

test("Deals and Clients keep the rail steady and show controls only after the page mounts", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(join(outDir, "site")),
    env: {
      APP_ENV: "production",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: { fetch: async () => new Response(null) },
      ENGINE_ROUTING: { get: async (key: string) => (key === "deals-from-engine" ? "on" : null) },
    },
  });
  t.after(() => server.close());
  const pages = [
    { name: "Deals", path: "/deals?mode=live", title: "Deals" },
    { name: "Clients", path: "/clients?mode=live", title: "Clients" },
    { name: "Direct deal", path: "/deals?mode=live&deal=demo-deal", title: "Deal", back: "Back to deals" },
    {
      name: "Deal from Monday review",
      path: "/deals?mode=live&deal=demo-deal",
      title: "Deal",
      referrer: "/deals?view=review&mode=live",
      back: "Back to Monday review",
    },
  ];
  for (const screen of pages) {
    for (const width of [390, 1440]) {
      for (const today of ["open", "closed"]) {
        await t.test(`${screen.name} at ${width}px with Today saved as ${today}`, async (t) => {
          const page = await browser.newPage({ viewport: { width, height: 900 } });
          const shellModule = Promise.withResolvers<void>();
          const pageModule = Promise.withResolvers<void>();
          const reads = Promise.withResolvers<void>();
          t.after(async () => {
            shellModule.resolve();
            pageModule.resolve();
            reads.resolve();
            await page.close();
          });
          await page.addInitScript((today) => {
            localStorage.setItem(`doctorcre:today:${location.pathname}`, today);
            localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } }));
          }, today);
          await page.route("**/js/ui-app-shell.generated.js{,?v=*}", async (route) => {
            await shellModule.promise;
            await route.continue();
          });
          await page.route(/\/js\/ui-(pipeline|workspace-business)\.generated\.js(?:\?|$)/, async (route) => {
            await pageModule.promise;
            await route.continue();
          });
          await page.route("**/auth/session", (route) =>
            route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-placeholders" } }),
          );
          await page.route("**/mcp", async (route) => {
            await reads.promise;
            await reply(route, { ok: true, deals: [], items: [] });
          });
          await page.route("**/api/v1/business/clients?*", async (route) => {
            await reads.promise;
            await route.fulfill({ json: { ok: true, items: [] } });
          });

          const rail = page.getByRole("navigation", {
            name: width === 390 ? "Phone navigation" : "Primary navigation",
          });
          // A phone keeps Clients under More.
          const active =
            screen.title === "Clients" && width === 390
              ? rail.getByRole("button", { name: "More", exact: true })
              : rail.getByRole("link", { name: screen.title === "Clients" ? "Clients" : "Deals", exact: true });
          const loading = page.getByRole("status").filter({ hasText: /^Loading…$/ });
          const pageControls = page.locator(
            "body :is(h1, h2, a, button, input, select, textarea, summary):visible:not(#appShell *)",
          );
          const expectLoadingFrame = async () => {
            assert.equal(await page.title(), `${screen.title} · DoctorCRE`);
            assert.ok(await loading.isVisible(), "The page shows a single loading status");
          };
          // Before the shell mounts, only the rail and the loading status show.
          const expectFirstPaint = async () => {
            await expectLoadingFrame();
            assert.deepEqual(
              await pageControls.allTextContents(),
              [],
              "Page headings and controls wait for the page module",
            );
            assert.deepEqual(await page.locator("body > :visible:not(#appShell)").allTextContents(), ["Loading…"]);
          };

          await page.goto(server.origin + screen.path, {
            waitUntil: "commit",
            ...(screen.referrer && { referer: server.origin + screen.referrer }),
          });
          await page.waitForFunction(() => performance.getEntriesByName("first-contentful-paint").length > 0);
          await expectFirstPaint();
          const first = await Promise.all([rail.boundingBox(), active.boundingBox()]);
          assert.ok(first[0] && first[1], "The styled rail and current destination are visible");

          // The shell then draws the page's skeleton while the page module still loads.
          shellModule.resolve();
          await page.locator("#appLayout").waitFor({ state: "attached" });
          await expectLoadingFrame();

          pageModule.resolve();
          const topbar = page.getByRole("region", { name: "App controls" });
          await topbar.waitFor();
          await loading.waitFor({ state: "hidden" });
          if (screen.title === "Clients") {
            const search = page.getByPlaceholder("Find a client", { exact: true });
            await search.fill("Sample");
            await page.waitForURL((url) => url.searchParams.get("q") === "Sample");
            assert.equal(await search.inputValue(), "Sample");
          } else if (screen.back) {
            await topbar.getByRole("button", { name: screen.back, exact: true }).waitFor();
          } else {
            await page.getByRole("link", { name: "Local", exact: true }).waitFor();
          }
          assert.equal(await loading.isVisible(), false);
          assert.equal(await page.getByText("This page couldn’t load.", { exact: false }).count(), 0);
          assert.equal(await page.title(), `${screen.title} · DoctorCRE`);
          const navigation = await rail.boundingBox();
          const content = await topbar.boundingBox();
          assert.ok(navigation && content);
          if (width === 390) assert.ok(navigation.y > content.y + content.height, "The rail sits below content");
          else {
            assert.ok(navigation.x + navigation.width <= content.x, "The rail sits beside content");
            assert.equal(await page.getByRole("button", { name: "Today sidebar" }).count(), 0);
            assert.equal(await page.locator("#appToday").isVisible(), false);
          }
          assert.deepEqual([navigation, await active.boundingBox()], first);
        });
      }
    }
  }
});

test("Deals and Clients offer Reload when their page entry script fails", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(join(outDir, "site")),
    env: { WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true", PARTNER_APP: { fetch: async () => new Response(null) } },
  });
  t.after(() => server.close());
  const failures = {
    "request aborted": (route: Route) => route.abort(),
    "HTTP error": (route: Route) => route.fulfill({ status: 500, contentType: "text/javascript", body: "" }),
    "invalid JavaScript": (route: Route) =>
      route.fulfill({ contentType: "text/javascript", body: "export const = 1;" }),
  };
  for (const screen of [
    { name: "Deals", path: "/deals?view=list", entry: "/js/ui-pipeline.generated.js" },
    { name: "Clients", path: "/clients", entry: "/js/ui-workspace-business.generated.js" },
  ]) {
    for (const [failure, fail] of Object.entries(failures)) {
      await t.test(`${screen.name}, ${failure}`, async (t) => {
        const page = await browser.newPage();
        t.after(() => page.close());
        const entryPattern = `**${screen.entry}{,?v=*}`;
        await page.route(entryPattern, fail);

        const destination = server.origin + screen.path;
        const response = await page.goto(destination);
        assert.match(
          (await response?.headerValue("content-security-policy")) ?? "",
          /; script-src 'self'(?: 'nonce-[A-Za-z0-9+/=]+')?;/,
        );
        const reload = page.getByRole("button", { name: "Reload", exact: true });
        const message = page.getByRole("status").filter({ hasText: "This page couldn’t load." });
        const loading = page.getByRole("status").filter({ hasText: /^Loading…$/ });
        assert.equal(await message.isVisible(), true);
        assert.equal(await loading.count(), 0);

        await page.unroute(entryPattern, fail);
        await Promise.all([page.waitForEvent("load"), reload.click()]);
        assert.equal(page.url(), destination);
        assert.equal(await message.count(), 0);
        await page.getByRole("region", { name: "App controls" }).waitFor();
      });
    }
  }
});

test("A startup error offers Reload until the page mounts", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(join(outDir, "site")),
    env: {
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: { fetch: async () => new Response(null) },
      ENGINE_ROUTING: { get: async (key: string) => (key === "clients-vendors-from-engine" ? "on" : null) },
    },
  });
  t.after(() => server.close());

  for (const { name, path, element } of [
    { name: "Deals", path: "/deals?view=list", element: "deploymentBadge" },
    { name: "Clients", path: "/clients", element: "filterButton" },
  ]) {
    await t.test(`${name} offers Reload when startup throws`, async (t) => {
      const page = await browser.newPage();
      t.after(() => page.close());
      const destination = server.origin + path;
      await page.route(
        destination,
        async (route) => {
          const response = await route.fetch();
          const html = await response.text();
          const id = `id="${element}"`;
          assert.ok(html.includes(id));
          await route.fulfill({ response, body: html.replace(id, "") });
        },
        { times: 1 },
      );

      const [response, error] = await Promise.all([page.goto(destination), page.waitForEvent("pageerror")]);
      assert.match(
        (await response?.headerValue("content-security-policy")) ?? "",
        /; script-src 'self'(?: 'nonce-[A-Za-z0-9+/=]+')?;/,
      );
      assert.equal(error.name, "TypeError");
      const message = page.getByRole("status").filter({ hasText: "This page couldn’t load." });
      const loading = page.getByRole("status").filter({ hasText: /^Loading…$/ });
      assert.equal(await message.isVisible(), true);
      assert.equal(await loading.count(), 0);
      await Promise.all([
        page.waitForEvent("load"),
        message.getByRole("button", { name: "Reload", exact: true }).click(),
      ]);
      assert.equal(page.url(), destination);
      await page.getByRole("region", { name: "App controls" }).waitFor();
    });
  }

  await t.test("Deals keeps its controls when boot throws after mount", async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    const message = "Synthetic Deals error after mount";
    await page.addInitScript((message) => {
      const removeAttribute = Element.prototype.removeAttribute;
      Element.prototype.removeAttribute = function (name) {
        removeAttribute.call(this, name);
        if (this === document.documentElement && name === "data-first-paint") throw new Error(message);
      };
    }, message);

    await Promise.all([
      page.goto(`${server.origin}/deals?view=list`),
      page.waitForEvent("pageerror", (error) => error.message === message),
    ]);
    await page.getByRole("region", { name: "App controls" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Reload", exact: true }).count(), 0);
  });

  await t.test("Clients mounts even if its editor import rejects", async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    await page.route("**/js/ui-party-editor.generated.js{,?v=*}", (route) => route.abort());
    await Promise.all([
      page.goto(`${server.origin}/clients?mode=live&all=true`),
      page.waitForEvent("pageerror", (error) => error.message.includes("ui-party-editor.generated.js")),
    ]);
    await page.getByRole("region", { name: "App controls" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Reload", exact: true }).count(), 0);
  });
});

test("A Plan deep link waits for the engine deal before showing optional tabs", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(join(outDir, "site")),
    env: {
      PARTNER_APP: { fetch: async () => new Response(null) },
      ENGINE_ROUTING: { get: async (key: string) => (key === "deals-from-engine" ? "on" : null) },
    },
  });
  t.after(() => server.close());
  for (const [requested, hasPlan, selected] of [
    ["plan", false, "Plan"],
    ["plan", true, "Plan"],
    ["activity", true, "Overview"],
  ] as const) {
    await t.test(`${requested}, ${hasPlan ? "with a plan" : "without a plan"}`, async (t) => {
      const page = await browser.newPage();
      const modules = Promise.withResolvers<void>();
      const details = Promise.withResolvers<void>();
      t.after(async () => {
        modules.resolve();
        details.resolve();
        await page.close();
      });
      await page.route(/\/js\/ui-(app-shell|pipeline)\.generated\.js(?:\?|$)/, async (route) => {
        await modules.promise;
        await route.continue();
      });
      await page.route("**/auth/session", (route) =>
        route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-placeholders" } }),
      );
      await page.route("**/mcp", async (route) => {
        const name = route.request().postDataJSON().params.name;
        if (name !== "get-deal-room") return reply(route, name === "deal-room-board" ? board : { ok: true });
        await details.promise;
        const plan = hasPlan ? { today: "2026-11-25", rows: [], arrows: [] } : null;
        await reply(route, { ...dealRoom, email_follow_ups: [], plan });
      });
      const tabs = page.getByRole("tablist", { name: "Deal workspace tabs" });
      const tabLabels = () => tabs.getByRole("tab").allTextContents();
      const selection = () => tabs.getByRole("tab", { selected: true }).allTextContents();
      const always = ["Overview", "Documents"];
      await page.goto(`${server.origin}/deals?mode=live&deal=${deal.id}&tab=${requested}`, { waitUntil: "commit" });
      await page.waitForFunction(() => performance.getEntriesByName("first-contentful-paint").length > 0);
      assert.deepEqual(await tabLabels(), []);
      const reading = page.waitForRequest(
        (request) => request.url().endsWith("/mcp") && request.postDataJSON()?.params.name === "get-deal-room",
      );
      modules.resolve();
      await reading;
      assert.deepEqual(await tabLabels(), always);
      assert.deepEqual(await selection(), ["Overview"]);
      details.resolve();
      await tabs.getByRole("tab", { name: "Client portal" }).waitFor();
      assert.deepEqual(await tabLabels(), ["Overview", "Plan", "Documents", "Client portal", "Deal Analysis"]);
      if (requested === "activity") await page.getByRole("dialog", { name: "Activity" }).waitFor();
      else {
        await page.getByRole("tabpanel", { name: selected }).waitFor();
        if (!hasPlan) await page.getByText("No plan has been recorded.").waitFor();
      }
      assert.deepEqual(await selection(), [selected]);
    });
  }
});

type Answer = (route: Route, name: string) => Promise<void>;
async function open(
  t: { after: (fn: () => unknown) => void },
  path: string,
  options: Parameters<typeof browser.newPage>[0],
  answer: Answer,
  theme = "light",
  prepare = async (_page: Page) => {},
) {
  const page = await browser.newPage(options);
  t.after(() => page.close());
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
    localStorage.setItem("doctorcre:today:/deals", "closed");
  }, theme);
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-placeholders" } }),
  );
  if (path.startsWith("/?")) {
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
      answer(route, "home-dashboard"),
    );
  }
  await page.route("**/mcp", (route) => answer(route, route.request().postDataJSON().params.name));
  await prepare(page);
  await page.goto(`${origin}${path}`);
  return { page, errors };
}

for (const screen of screens)
  for (const width of [1440, 390])
    for (const theme of ["light", "dark"] as const)
      test(`${screen.name} shows grey placeholders during a slow read, then content, at ${width}px ${theme}`, async (t) => {
        // Dark runs with reduced motion so both settings are covered.
        const reducedMotion = theme === "dark" ? "reduce" : "no-preference";
        let release = () => {};
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        t.after(release);
        const viewport = { width, height: 900 };
        const { page, errors } = await open(
          t,
          screen.path,
          { viewport, colorScheme: theme, reducedMotion },
          async (route, name) => {
            if (name === screen.held) await held;
            const payload = screen.answers[name] ?? { ok: true, items: [], deals: [] };
            if (name === "home-dashboard") await route.fulfill({ json: payload });
            else await reply(route, payload);
          },
          theme,
        );

        const shapes = page.locator(screen.shape);
        await shapes.first().waitFor();
        assert.ok((await shapes.count()) >= 2, "Several shapes stand in for the content");
        assert.equal((await page.getByRole("status").filter({ hasText: screen.status }).count()) > 0, true);
        assert.equal(await page.locator("text=/\\b0 open deals/").count(), 0, "No count is claimed before the read");
        const look = await page
          .locator(`${screen.shape} .skeleton-line`)
          .first()
          .evaluate((line) => {
            const style = getComputedStyle(line);
            const box = line.getBoundingClientRect();
            return {
              fill: style.backgroundColor,
              ground: getComputedStyle(document.body).backgroundColor,
              animation: style.animationName,
              width: box.width,
              height: box.height,
            };
          });
        assert.notEqual(look.fill, look.ground, "The grey shape stands out from the page");
        assert.ok(look.width > 20 && look.height > 0, "The shape has a visible size");
        assert.equal(
          look.animation === "none",
          reducedMotion === "reduce",
          "The shapes fade only when motion is allowed",
        );
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "No sideways scroll");

        release();
        await screen.content(page).first().waitFor();
        assert.equal(await shapes.count(), 0, "The placeholders leave once the content arrives");
        assert.deepEqual(errors, []);
      });

for (const width of [1440, 390]) {
  for (const theme of ["light", "dark"] as const) {
    test(`Home shows work is loading before the dashboard read returns at ${width}px ${theme}`, async (t) => {
      const held = Promise.withResolvers<void>();
      t.after(() => held.resolve());
      const { page } = await open(
        t,
        "/?mode=live",
        {
          viewport: { width, height: 900 },
          colorScheme: theme,
          reducedMotion: theme === "dark" ? "reduce" : "no-preference",
        },
        (route) => reply(route, { items: [] }),
        theme,
        async (page) => {
          await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", async (route) => {
            await held.promise;
            await route.fulfill({ json: dashboard });
          });
        },
      );
      const moves = page.getByRole("region", { name: "Your Moves", exact: true });
      const loading = page.getByRole("status").filter({ hasText: /^Loading your inbox…$/ });
      await loading.waitFor();
      await moves.waitFor();
      assert.equal(await moves.getByRole("button", { name: task.title }).count(), 0);
      assert.equal(await moves.getByText("No open moves", { exact: true }).count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      held.resolve();
      await moves.getByRole("button", { name: task.title }).waitFor();
      assert.equal(await loading.count(), 0);
    });
  }
}

test("Engine Home keeps Today's Schedule in place while the calendar reads, then lists the meeting", async (t) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  t.after(release);
  const { page, errors } = await open(
    t,
    "/?mode=live",
    { viewport: { width: 1440, height: 900 }, timezoneId: "America/Chicago" },
    (route, name) => reply(route, name === "read-home-inbox-v5" ? inbox : { ok: true, items: [], deals: [] }),
    "light",
    async (page) => {
      await page.clock.install({ time: new Date("2026-11-03T15:00:00Z") });
      await page.route(/\/\?mode=live$/, async (route) => {
        const response = await route.fetch();
        const html = (await response.text()).replace("<html ", "<html data-home-today-from-engine ");
        await route.fulfill({ response, body: html });
      });
      await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
        route.fulfill({ json: dashboard }),
      );
      await page.route("**/api/engine/home/today", async (route) => {
        await held;
        await route.fulfill({
          json: {
            ok: true,
            schema_version: "home-today.v1",
            today: "2026-11-03",
            viewer: "joe",
            meetings: {
              state: "ready",
              items: [{ title: "Sample site walk", start: "2026-11-03T18:00:00Z", end: "2026-11-03T19:00:00Z" }],
            },
          },
        });
      });
    },
  );
  await page.getByRole("region", { name: "Your Moves" }).getByRole("button", { name: task.title }).waitFor();
  const schedule = page.getByRole("region", { name: "Today's Schedule" });
  const meeting = schedule.getByText("Sample site walk").first();
  assert.equal(await meeting.count(), 0);
  const before = await schedule.boundingBox();
  release();
  await meeting.waitFor();
  assert.deepEqual(
    await schedule.boundingBox().then((box) => box && { x: box.x, y: box.y }),
    before && { x: before.x, y: before.y },
  );
  assert.deepEqual(errors, []);
});

test("A failed first board read leaves the board empty, not grey", async (t) => {
  let reads = 0;
  const { page } = await open(
    t,
    "/deals?mode=live",
    { viewport: { width: 1440, height: 900 } },
    (route, name) => {
      if (name !== "deal-room-board") return reply(route, { ok: true, items: [], deals: [] });
      reads += 1;
      return route.fulfill({ status: 500, json: { error: "synthetic" } });
    },
    "light",
    (page) =>
      page.routeWebSocket(
        (url) => url.pathname === "/api/engine/live",
        () => {},
      ),
  );
  await page
    .getByRole("status")
    .filter({ hasText: /The board could not be read/ })
    .waitFor();
  assert.equal(await page.locator(".board-placeholder").count(), 0);
  assert.equal(await page.locator("#kanban").getAttribute("aria-busy"), "false");
  assert.equal(reads, 1);
});

async function heldBoard(t: { after: (fn: () => unknown) => void }, path: string, width: number) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  t.after(release);
  const { page, errors } = await open(t, path, { viewport: { width, height: 900 } }, async (route, name) => {
    if (name === "deal-room-board") await held;
    await reply(route, name === "deal-room-board" ? board : { ok: true, items: [], deals: [] });
  });
  return { page, errors, release };
}

for (const path of ["/deals?mode=live", "/deals?mode=live&view=list"])
  test(`${path} says Updating… once while the first read is held`, async (t) => {
    const { page, errors } = await heldBoard(t, path, 1440);
    await page.locator(".board-placeholder").first().waitFor();
    assert.equal(await page.locator('text="Updating…"').filter({ visible: true }).count(), 1);
    assert.deepEqual(errors, []);
  });

test("The first board column holds still at 390px when the read lands", async (t) => {
  const { page, errors, release } = await heldBoard(t, "/deals?mode=live", 390);
  const top = (selector: string) =>
    page
      .locator(selector)
      .filter({ visible: true })
      .first()
      .evaluate((node) => node.getBoundingClientRect().top + scrollY);
  await page.locator(".board-placeholder").first().waitFor();
  const before = await top("#kanban > .kanban-column");
  release();
  await page.locator('.kanban-card[data-id="demo-deal"]').waitFor();
  assert.equal(await top("#kanban > .kanban-column"), before);
  assert.deepEqual(errors, []);
});
