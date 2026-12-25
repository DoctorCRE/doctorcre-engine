import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { test } from "node:test";
import { animationsSettled, chromium } from "./browser-harness.ts";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";
import { lender, relationshipsAnswer } from "./fixtures/relationships.synthetic.ts";
import { required } from "./test-values.ts";

type QuickSwitcherModule = {
  openQuickSwitcher(options: {
    opener: Element | null;
    pages: { label: string; href: string }[];
    search: (query: string, options?: { signal?: AbortSignal }) => Promise<unknown>;
  }): void;
};
declare const axe: Pick<typeof import("axe-core"), "run">;
declare const window: Window & { finishSwitcherSearch(payload: unknown): void };

const server = await startFixtureServer();
test.after(() => server.stop());

const emptySearch = { schema_version: "search.v1", deals: [], parties: [], files: [], emails: [] };

// Ask Doc (/doc-chats) is a partner destination in v2; these builder pages never reach partner navigation.
const builderLinks = [
  "/ideas-events?tab=ideas",
  "/ideas-events",
  "/work-requests",
  "/all-work",
  "/incidents",
  "/status",
  "/design-lab",
  "/control-room",
  "/control-room/progress",
  "/control-room/progress/work",
  "/control-room/observatory",
];
const builderPages =
  /^(Ideas(?: Events)?|Doc Chats(?: Work)?|Work Requests|All Work|Incidents|Status|Design Lab|Control Room.*|System Job Board|Project activity|Observatory) Page$/i;

for (const width of [390, 1440])
  for (const theme of ["light", "dark"] as const) {
    test(`Partner navigation and switcher at ${width}px in ${theme}`, async (t) => {
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
      await page.addInitScript((theme) => {
        localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
        sessionStorage.setItem(
          "doctorcre.quick-switcher.recents.v1",
          JSON.stringify(["page:/status", "page:/ideas-events?tab=ideas", "page:/ideas-events?tab=events", "page:/"]),
        );
      }, theme);
      await page.route("https://fonts.googleapis.com/**", (route) =>
        route.fulfill({ contentType: "text/css", body: "" }),
      );
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(`${message.location().url}: ${message.text()}`);
      });
      await page.goto(server.url);
      // A computer lists every destination in the grouped sidebar; a phone keeps five tabs and puts the rest in the More sheet.
      const phone = width < 760;
      const tabs = page.getByRole("navigation", { name: phone ? "Phone navigation" : "Primary navigation" });
      await tabs.getByRole("link", { name: /^Home( \d+)?$/ }).waitFor();
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      let destinations = tabs;
      if (phone) {
        await tabs.getByRole("button", { name: "More", exact: true }).click();
        destinations = page
          .getByRole("dialog", { name: "More destinations" })
          .getByRole("navigation", { name: "All destinations" });
      }
      const clients = destinations
        .getByRole("region", { name: "People" })
        .getByRole("link", { name: "Clients", exact: true });
      assert.equal(await clients.isVisible(), true, "Clients is listed under People");
      assert.equal(await clients.getAttribute("href"), "/clients");
      const hrefs = await page
        .locator("#appShellNavigation a[href], #appPhoneMoreSheet a[href]")
        .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
      assert.deepEqual(
        hrefs.filter((href) => href !== null && builderLinks.includes(href)),
        [],
      );
      if (process.env.PARTNER_MENU_SCREENSHOT_DIR) {
        mkdirSync(process.env.PARTNER_MENU_SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({ path: `${process.env.PARTNER_MENU_SCREENSHOT_DIR}/menu-${width}-${theme}.png` });
      }
      if (phone)
        await page
          .getByRole("dialog", { name: "More destinations" })
          .getByRole("button", { name: "Close", exact: true })
          .click();
      await page.getByRole("button", { name: "Quick switcher" }).click();
      const switcher = page.getByRole("dialog", { name: "Quick switcher" });
      const options = switcher.getByRole("option");
      await switcher.getByRole("option", { name: "Calendar Page", exact: true }).waitFor();
      assert.equal(await switcher.getByRole("option", { name: "Clients Page", exact: true }).count(), 1);
      assert.equal(await switcher.getByRole("option", { name: builderPages }).count(), 0);
      const recent = switcher.getByRole("group", { name: "Recent", exact: true });
      assert.equal(await recent.getByRole("option", { name: "Home Page", exact: true }).count(), 1);
      assert.equal(await recent.getByRole("option", { name: "Calendar Page", exact: true }).count(), 0);
      assert.equal(
        await switcher
          .getByRole("group", { name: "Pages", exact: true })
          .getByRole("option", { name: "Calendar Page", exact: true })
          .count(),
        1,
      );
      assert.equal(
        await switcher
          .getByRole("group", { name: "Actions", exact: true })
          .getByRole("option", { name: "New deal", exact: true })
          .count(),
        1,
      );
      await switcher.getByRole("button", { name: "Pages", exact: true }).click();
      const input = switcher.getByRole("combobox", { name: "Jump to" });
      assert.equal(await input.evaluate((el) => el === document.activeElement), true);
      assert.equal(
        await switcher.getByRole("button", { name: "Pages", exact: true }).getAttribute("aria-pressed"),
        "true",
      );
      await page.keyboard.type("cal");
      assert.equal(await input.inputValue(), "cal");
      await page.keyboard.press("ArrowDown");
      assert.equal(
        await switcher.getByRole("option", { name: "Calendar Page", exact: true }).getAttribute("aria-selected"),
        "true",
      );

      assert.ok((await options.count()) > 0);
      assert.equal(await switcher.getByRole("option", { name: builderPages }).count(), 0);
      if (process.env.PARTNER_MENU_SCREENSHOT_DIR) {
        await page.screenshot({ path: `${process.env.PARTNER_MENU_SCREENSHOT_DIR}/switcher-${width}-${theme}.png` });
      }
      assert.deepEqual(errors, []);
    });
  }

for (const { platform, key, other, title, shortcut } of [
  { platform: "MacIntel", key: "Meta", other: "Control", title: "Search (⌘K)", shortcut: "Meta+K" },
  { platform: "Win32", key: "Control", other: "Meta", title: "Search (Ctrl+K)", shortcut: "Control+K" },
])
  test(`${key}-K opens search on ${platform} and ${other}-K is left to the page`, async () => {
    const browser = await chromium.launch();
    const page = await browser.newPage();
    try {
      await page.addInitScript(
        (platform) => Object.defineProperty(Navigator.prototype, "platform", { get: () => platform }),
        platform,
      );
      await page.goto(server.url);
      const opener = page.getByRole("button", { name: "Quick switcher" });
      await opener.waitFor();
      assert.equal(await opener.getAttribute("title"), title);
      assert.equal(await opener.getAttribute("aria-keyshortcuts"), shortcut);
      await page.evaluate(() => {
        const field = document.createElement("input");
        field.setAttribute("aria-label", "Note field");
        field.addEventListener("keydown", (event) => {
          field.dataset.reached = String(!event.defaultPrevented);
        });
        document.body.append(field);
      });
      const field = page.getByRole("textbox", { name: "Note field" });
      await field.press(`${other}+k`);
      assert.equal(await field.getAttribute("data-reached"), "true");
      await page.keyboard.press(`${key}+k`);
      const input = page.getByRole("combobox", { name: "Jump to" });
      await input.waitFor({ timeout: 2000 });
      await input.press("Escape");
    } finally {
      await browser.close();
    }
  });

test("opening live quick switcher makes zero bulk fetches, searches ranked /api/engine/find, cancels stale replies, and keeps instant recents", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const requests: { url: string; method: string; header: string | null }[] = [];
  const slowSeen = Promise.withResolvers<void>();
  const slowSettled = Promise.withResolvers<void>();
  const firstFind = Promise.withResolvers<void>();
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-session" } }),
  );
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    requests.push({
      url: url.pathname + url.search,
      method: request.method(),
      header: request.headers()["x-doctorcre-search"] ?? null,
    });
    if (url.pathname === "/api/engine/find") {
      const query = url.searchParams.get("query") ?? "";
      if (query === "slow") {
        slowSeen.resolve();
        await firstFind.promise;
        try {
          await route.fulfill({
            json: {
              schema_version: "search.v1",
              deals: [{ id: "stale-deal", name: "Stale Slow Result", phase: "research", owner: "joe" }],
              parties: [],
              files: [],
              emails: [],
            },
          });
        } catch {
          // Aborted by currentReads.invalidate() when the newer query superseded it.
        }
        slowSettled.resolve();
        return;
      }
      if (query === "oak" || query === "555-0199" || query === "counteroffer") {
        return route.fulfill({
          json: {
            schema_version: "search.v1",
            deals: [
              { id: "open-zeta", name: "Zeta Oak Street Lease", phase: "negotiation", owner: "joe" },
              { id: "closed-alpha", name: "Alpha Oak Street Closed", phase: "closed", owner: "dell" },
            ],
            parties: [
              {
                id: "party-oak",
                kind: "company",
                name: "Oakridge Dental",
                city: "Springfield",
                lead_id: null,
                roles: ["client"],
                deals: [],
              },
            ],
            files: [
              { id: "doc-oak", name: "Oak Street LOI.pdf", deal_id: "open-zeta", deal_name: "Zeta Oak Street Lease" },
            ],
            emails: [
              {
                id: "email-oak",
                subject: "Counteroffer on Oak Street",
                received_at: "2026-11-18T15:00:00.000Z",
                deal_id: "open-zeta",
                deal_name: "Zeta Oak Street Lease",
              },
            ],
          },
        });
      }
      return route.fulfill({ json: emptySearch });
    }
    return route.fulfill({ status: 503, json: { error: "unexpected_bulk_read" } });
  });
  await page.route("**/mcp", (route) => {
    requests.push({ url: "/mcp", method: route.request().method(), header: null });
    return route.fulfill({ status: 503, json: { error: "unexpected_mcp_read" } });
  });

  await page.goto(`${server.url}/search?mode=live`);
  await page.getByRole("button", { name: "Quick switcher" }).waitFor();
  requests.splice(0);

  await page.getByRole("button", { name: "Quick switcher" }).click();
  const switcher = page.getByRole("dialog", { name: "Quick switcher" });
  const input = switcher.getByRole("combobox", { name: "Jump to" });
  await switcher.getByRole("group", { name: "Pages", exact: true }).waitFor();
  await switcher.getByRole("group", { name: "Actions", exact: true }).waitFor();
  await switcher.getByText("Type to search deals, contacts, addresses, phones, files, or emails.").waitFor();
  assert.deepEqual([...requests], [], "Opening Quick Switcher makes zero bulk fetches");

  await input.fill("slow");
  await switcher.getByRole("status").filter({ hasText: "Loading…" }).waitFor();
  await slowSeen.promise;
  await input.fill("oak");
  await switcher.getByRole("option", { name: /Zeta Oak Street Lease.*Deal/ }).waitFor();
  await switcher.getByRole("status").filter({ hasText: "5 results" }).waitFor();
  firstFind.resolve();
  await slowSettled.promise;
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await switcher.getByRole("option", { name: /Stale Slow Result/ }).count(), 0);
  assert.equal(await switcher.getByRole("option", { name: /Zeta Oak Street Lease.*Deal/ }).count(), 1);
  assert.equal(await switcher.getByRole("status").textContent(), "5 results");

  const dealLabels = await switcher
    .getByRole("group", { name: "Deals", exact: true })
    .getByRole("option")
    .locator(".quick-switcher-label")
    .allTextContents();
  assert.deepEqual(dealLabels, ["Zeta Oak Street Lease", "Alpha Oak Street Closed"]);

  const findRequests = requests.filter((req) => req.url.startsWith("/api/engine/find"));
  assert.ok(findRequests.some((req) => req.url === "/api/engine/find?query=slow" && req.header === "search.v1"));
  assert.ok(findRequests.some((req) => req.url === "/api/engine/find?query=oak" && req.header === "search.v1"));
  assert.equal(
    requests.some(
      (req) =>
        req.url.includes("deals") ||
        req.url.includes("relationships") ||
        req.url.includes("inbox") ||
        req.url === "/mcp",
    ),
    false,
  );

  await switcher.getByRole("option", { name: /Counteroffer on Oak Street/ }).click();
  await page.waitForURL("**/deals?deal=open-zeta&tab=activity&email=email-oak");

  requests.splice(0);
  await page.goto(`${server.url}/search?mode=live`);
  await page.getByRole("button", { name: "Quick switcher" }).waitFor();
  requests.splice(0);
  await page.keyboard.press("ControlOrMeta+k");
  const recent = page
    .getByRole("dialog", { name: "Quick switcher" })
    .getByRole("group", { name: "Recent", exact: true });
  await recent.getByRole("option", { name: /Counteroffer on Oak Street.*Email/ }).waitFor();
  assert.deepEqual([...requests], [], "Recent email destination renders immediately with zero fetches");
});

test("Cmd-K finds secondary pages and records their destination in Recent", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const rememberedTop = (id: string) =>
    page.waitForFunction((expected) => {
      const entries: unknown = JSON.parse(sessionStorage.getItem("doctorcre.quick-switcher.recents.v1") || "[]");
      const first = Array.isArray(entries) ? entries[0] : undefined;
      return (
        first === expected || (typeof first === "object" && first !== null && Reflect.get(first, "id") === expected)
      );
    }, id);

  await page.goto(`${server.url}/reports`);
  await rememberedTop("page:/reports");
  await page.keyboard.press("ControlOrMeta+k");
  const switcher = page.getByRole("dialog", { name: "Quick switcher" });
  const recent = switcher.getByRole("group", { name: "Recent", exact: true });
  await recent.getByRole("option", { name: "Reports Page", exact: true }).waitFor();
  await page.keyboard.press("Escape");

  for (const [label, path, recentId] of [
    ["Relationships", "/relationships", "page:/relationships"],
    ["Territory Radar", "/territory-radar", "page:/territory-radar"],
    ["Knowledge", "/knowledge", "page:/knowledge"],
    ["Reports", "/?view=charts", "page:/reports"],
    ["Settings", "/settings", "page:/settings"],
    ["System", "/status", "page:/status"],
  ] as const) {
    await page.keyboard.press("ControlOrMeta+k");
    await switcher.getByRole("combobox", { name: "Jump to" }).fill(label);
    await switcher.getByRole("option", { name: `${label} Page`, exact: true }).click();
    await page.waitForURL(`${server.url}${path}`);
    await rememberedTop(recentId);

    await page.keyboard.press("ControlOrMeta+k");
    await recent.getByRole("option", { name: `${label} Page`, exact: true }).waitFor();
    await page.keyboard.press("Escape");
  }
});

test("contacts opened on Relationships appear in Recent with labels and reopen cleanly", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();

  // A page shows its record before the shell remembers it.
  const remembered = (id: string) =>
    page.waitForFunction(
      (entry) => sessionStorage.getItem("doctorcre.quick-switcher.recents.v1")?.includes(entry),
      `"id":"${id}"`,
    );

  await page.goto(`${server.url}/deals?deal=d01`);
  await page.locator("#panelTitle").filter({ hasText: "Demo Dental North" }).waitFor();
  await remembered("deal:d01");

  await page.route("**/api/engine/relationships/**", (route) =>
    route.fulfill(relationshipsAnswer(route.request().url()) ?? { status: 404 }),
  );
  await page.goto(`${server.url}/relationships?node=party:${lender.id}&view=ref&context=vendor`);
  await page.getByRole("heading", { name: `Nothing to follow up with ${lender.name}.` }).waitFor();
  await remembered(`party:${lender.id}`);

  await page.goto(`${server.url}/deals?deal=d03`);
  await page.locator("#panelTitle").filter({ hasText: "Demo Therapy Group" }).waitFor();
  await remembered("deal:d03");

  await page.keyboard.press("ControlOrMeta+k");
  const switcher = page.getByRole("dialog", { name: "Quick switcher" });
  const recent = switcher.getByRole("group", { name: "Recent", exact: true });
  await recent.getByRole("option", { name: /Demo Therapy Group.*Deal/ }).waitFor();
  await recent.getByRole("option", { name: new RegExp(`${lender.name}.*Contact`) }).waitFor();
  await recent.getByRole("option", { name: /Demo Dental North.*Deal/ }).waitFor();

  const stored = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("doctorcre.quick-switcher.recents.v1") || "[]"),
  );
  assert.equal(
    Array.isArray(stored) && stored.some((item: unknown) => typeof item === "string" && item.startsWith("party:")),
    false,
  );

  await recent.getByRole("option", { name: new RegExp(`${lender.name}.*Contact`) }).click();
  await page.waitForURL(`**/relationships?node=party%3A${lender.id}&view=ref&context=vendor`);
});

test("switcher keyboard, recents, navigation and phone control", async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(server.url);
    const opener = page.getByRole("button", { name: "Quick switcher" });
    await opener.click();
    const input = page.getByRole("combobox", { name: "Jump to" });
    await input.fill("demo");
    await page.getByRole("option").filter({ hasText: "Contact" }).first().waitFor();
    await page.getByRole("option").filter({ hasText: "Deal" }).first().waitFor();
    await page.getByRole("option").filter({ hasText: "File" }).first().waitFor();
    await page.getByRole("option").filter({ hasText: "Email" }).first().waitFor();
    await input.fill("zzzz-no-match");
    await page.getByText("No matches. Try a deal, contact, address, phone, file, or email.").waitFor();
    await input.fill("calendar");
    await input.press("ArrowDown");
    assert.ok(await input.getAttribute("aria-activedescendant"));
    await input.press("Escape");
    assert.equal(await opener.evaluate((el) => el === document.activeElement), true);
    await page.keyboard.press("ControlOrMeta+k");
    await input.fill("calendar");
    await input.press("Enter");
    await page.waitForURL("**/calendar");
    await page.goto(`${server.url}/calendar?day=2026-11-03`);
    await page.getByRole("button", { name: "Quick switcher" }).waitFor();
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("group", { name: "Recent", exact: true }).waitFor();
    await page.getByRole("option", { name: "Calendar Page" }).click();
    await page.waitForURL("**/calendar");
    await page.evaluate(() => {
      const dialog = document.createElement("dialog");
      dialog.id = "fixtureParent";
      const input = document.createElement("input");
      input.setAttribute("aria-label", "Parent field");
      dialog.append(input);
      document.body.append(dialog);
      dialog.showModal();
      input.focus();
    });
    await page.keyboard.press("Control+Alt+k");
    assert.equal(await input.count(), 0);
    await page.keyboard.press("ControlOrMeta+k");
    await input.waitFor();
    await input.press("Escape");
    assert.equal(
      await page.getByRole("textbox", { name: "Parent field" }).evaluate((el) => el === document.activeElement),
      true,
    );
    await page.evaluate(() => {
      const parent = document.getElementById("fixtureParent");
      if (!parent) throw Error("Expected the fixture parent");
      parent.remove();
    });
  } finally {
    await browser.close();
  }
});

test("switcher matrix is accessible in both themes", async () => {
  const browser = await chromium.launch();
  mkdirSync("out/test-artifacts/quick-switcher", { recursive: true });
  try {
    for (const width of [390, 1024, 1440])
      for (const theme of ["light", "dark"]) {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        await page.addInitScript(
          (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
          theme,
        );
        await page.addInitScript(
          (platform) => Object.defineProperty(navigator, "platform", { get: () => platform }),
          theme === "light" ? "Linux x86_64" : "MacIntel",
        );
        await page.goto(server.url);
        await page.locator("#homeRoot[data-home-ready]").waitFor();
        await page.addScriptTag({ path: "node_modules/axe-core/axe.min.js" });
        await animationsSettled(page);
        const homeViolations = await page.evaluate(async () =>
          (await axe.run(document)).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
        );
        assert.deepEqual(homeViolations, [], `closed Home ${width} ${theme}`);
        await page.screenshot({
          path: `out/test-artifacts/quick-switcher/${width}-${theme}-closed.png`,
          fullPage: true,
        });
        await page.getByRole("button", { name: "Quick switcher" }).click();
        await page.getByRole("combobox", { name: "Jump to" }).fill("demo");
        await page.getByRole("option").filter({ hasText: "Contact" }).first().waitFor();
        await animationsSettled(page);
        const violations = await page.evaluate(async () =>
          (await axe.run(document)).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
        );
        assert.deepEqual(violations, [], `${width} ${theme}`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        assert.ok(
          await page.locator("[data-quick-switcher]").evaluate((dialog) => dialog.getBoundingClientRect().width <= 580),
        );
        await page.screenshot({ path: `out/test-artifacts/quick-switcher/${width}-${theme}.png`, fullPage: true });
        await page.close();
      }
  } finally {
    await browser.close();
  }
});

test("loading, retry, access narrowing, outside close and session retirement", async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await page.goto(server.url);
    await page.getByRole("button", { name: "Quick switcher" }).waitFor();
    await page.evaluate(async () => {
      const { openQuickSwitcher }: QuickSwitcherModule = await import(String("/js/ui-quick-switcher.generated.js"));
      sessionStorage.setItem(
        "doctorcre.quick-switcher.recents.v1",
        JSON.stringify(["deal:forbidden", "page:/calendar"]),
      );
      let attempt = 0;
      openQuickSwitcher({
        opener: document.querySelector(".quick-switcher-toggle"),
        pages: [{ label: "Calendar", href: "/calendar" }],
        search: async (query) => {
          attempt++;
          if (attempt === 1) throw Error("Unavailable");
          return {
            schema_version: "search.v1",
            deals:
              query === "Closed deal"
                ? [{ id: "closed", name: "Closed deal", phase: "closed", owner: "joe" }]
                : query === "Allowed"
                  ? [{ id: "allowed", name: "Allowed deal", phase: "research", owner: "joe" }]
                  : [],
            parties: [],
            files: [],
            emails: [],
          };
        },
      });
    });
    const input = page.getByRole("combobox");
    await page
      .getByRole("group", { name: "Recent", exact: true })
      .getByRole("option", { name: "Calendar Page" })
      .waitFor();
    assert.equal(await page.getByRole("option", { name: /forbidden/ }).count(), 0);
    await input.fill("Allowed");
    await page.getByText("Search unavailable.").waitFor();
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await page.getByRole("option", { name: /Allowed deal.*Deal/ }).waitFor();
    await input.fill("forbidden");
    await page.getByText("No matches. Try a deal, contact, address, phone, file, or email.").waitFor();
    await input.fill("Closed deal");
    await page.getByRole("option", { name: /Closed deal.*Deal/ }).waitFor();
    assert.equal(await page.getByRole("option").count(), 1);
    await input.fill("");
    await page.getByRole("group", { name: "Recent", exact: true }).waitFor();
    await page.mouse.click(5, 5);
    await page.getByRole("combobox").waitFor({ state: "detached" });
    await page.evaluate(async () => {
      const { openQuickSwitcher }: QuickSwitcherModule = await import(String("/js/ui-quick-switcher.generated.js"));
      openQuickSwitcher({
        opener: document.querySelector(".quick-switcher-toggle"),
        pages: [],
        search: () =>
          new Promise((resolve) => {
            window.finishSwitcherSearch = resolve;
          }),
      });
    });
    await input.fill("needle");
    await page.locator("[data-quick-switcher]").getByText("Loading…").waitFor();
    await input.press("Escape");
    await page.evaluate((payload) => window.finishSwitcherSearch?.(payload), emptySearch);
    assert.equal(await page.getByRole("combobox").count(), 0);
    await page.getByRole("button", { name: "Quick switcher" }).click();
    await input.waitFor();
    await page.evaluate(() => dispatchEvent(new Event("doctorcre-session-invalidated")));
    await input.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => sessionStorage.getItem("doctorcre.quick-switcher.recents.v1")), null);
    assert.equal(await page.getByRole("button", { name: "Quick switcher" }).isDisabled(), true);
  } finally {
    await browser.close();
  }
});

test("deal, contact, file, and email choices navigate to the exact fixture records", async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await page.goto(server.url);
    await page.getByRole("button", { name: "Quick switcher" }).click();
    await page.getByRole("combobox").fill("100 Demo Plaza");
    const deal = page.getByRole("option").filter({ hasText: "Deal" }).first();
    await deal.waitFor();
    const title = await deal.locator(".quick-switcher-label").textContent();
    await deal.click();
    await page.waitForURL("**/deals?deal=*");
    await page
      .locator("#panelTitle")
      .filter({ hasText: required(title) })
      .waitFor();
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("group", { name: "Recent", exact: true }).waitFor();
    await page.getByRole("combobox", { name: "Jump to" }).fill("555-0101");
    await page.getByRole("option", { name: /Demo Coastal Dental.*Contact/ }).click();
    await page.waitForURL("**/clients?record=demo-client");
    await page.getByRole("button", { name: "Quick switcher" }).waitFor();
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("combobox", { name: "Jump to" }).fill("Demo Lease LOI");
    await page.getByRole("option", { name: /Demo Lease LOI\.pdf.*File/ }).click();
    await page.waitForURL("**/deals?deal=d01&document=demo-file-loi");
  } finally {
    await browser.close();
  }
});

test("quick switcher disambiguates same-name parties without reordering", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url);
  await page.evaluate(async () => {
    const { openQuickSwitcher }: QuickSwitcherModule = await import(String("/js/ui-quick-switcher.generated.js"));
    openQuickSwitcher({
      opener: document.querySelector(".quick-switcher-toggle"),
      pages: [],
      search: async (query) => ({
        schema_version: "search.v1",
        deals: [],
        parties:
          query === "Sam Example"
            ? [
                {
                  id: "sample-one",
                  kind: "person",
                  name: "Sam Example",
                  city: "Springfield",
                  lead_id: null,
                  roles: [],
                  deals: [],
                },
                {
                  id: "sample-two",
                  kind: "person",
                  name: "Sam Example",
                  city: "Capital City",
                  lead_id: null,
                  roles: ["client"],
                  deals: [],
                },
              ]
            : [
                {
                  id: "sample-a",
                  kind: "person",
                  name: "Alex Example",
                  city: "Capital City",
                  lead_id: null,
                  roles: [],
                  deals: [],
                },
                {
                  id: "sample-b",
                  kind: "person",
                  name: "Alex Example",
                  city: "Capital City",
                  lead_id: null,
                  roles: [],
                  deals: [],
                },
              ],
        files: [],
        emails: [],
      }),
    });
  });
  const dialog = page.getByRole("dialog", { name: "Quick switcher" });
  const options = dialog.getByRole("option");
  await dialog.getByRole("combobox").fill("Sam Example");
  await dialog
    .getByRole("option", { name: /Sam Example/ })
    .first()
    .waitFor();
  assert.deepEqual(await options.locator(".quick-switcher-meta").allTextContents(), [
    "Springfield",
    "Client · Capital City",
  ]);
  await dialog.getByRole("combobox").fill("Capital City");
  await dialog
    .getByRole("option", { name: /Alex Example/ })
    .first()
    .waitFor();
  assert.deepEqual(await options.locator(".quick-switcher-meta").allTextContents(), [
    "Capital City · 1 of 2",
    "Capital City · 2 of 2",
  ]);
});

for (const variant of [
  "AltGraph",
  "printable input",
  "printable textarea",
  "printable contenteditable",
  "composing",
  "229",
])
  test(`global switcher preserves ${variant} text entry`, async () => {
    const browser = await chromium.launch();
    const page = await browser.newPage();
    try {
      await page.goto(server.url);
      await page.getByRole("button", { name: "Quick switcher" }).waitFor();
      const result = await page.evaluate((variant) => {
        const field = document.createElement(
          variant.includes("textarea") ? "textarea" : variant.includes("contenteditable") ? "div" : "input",
        );
        if (variant.includes("contenteditable")) field.contentEditable = "true";
        document.body.append(field);
        field.focus();
        const event = new KeyboardEvent("keydown", {
          key: variant.startsWith("printable") || variant === "AltGraph" ? "ĸ" : "k",
          code: "KeyK",
          ctrlKey: true,
          altKey: variant.startsWith("printable") || variant === "AltGraph",
          modifierAltGraph: variant === "AltGraph",
          isComposing: variant === "composing",
          keyCode: variant === "229" ? 229 : 0,
          bubbles: true,
          cancelable: true,
        });
        field.dispatchEvent(event);
        return { prevented: event.defaultPrevented, focused: document.activeElement === field };
      }, variant);
      assert.deepEqual(result, { prevented: false, focused: true });
      assert.equal(await page.locator("[data-quick-switcher]").count(), 0);
    } finally {
      await browser.close();
    }
  });

for (const fallback of [false, true])
  test(`composing Enter preserves switcher before normal Enter, keyCode fallback ${fallback}`, async () => {
    const browser = await chromium.launch();
    const page = await browser.newPage();
    try {
      await page.goto(server.url);
      await page.getByRole("button", { name: "Quick switcher" }).waitFor();
      await page.evaluate(async (emptySearch) => {
        const { openQuickSwitcher }: QuickSwitcherModule = await import(String("/js/ui-quick-switcher.generated.js"));
        openQuickSwitcher({
          opener: document.querySelector(".quick-switcher-toggle"),
          pages: [{ label: "Calendar", href: "/calendar" }],
          search: async () => emptySearch,
        });
      }, emptySearch);
      const input = page.getByRole("combobox");
      await input.waitFor();
      const result = await input.evaluate((field, fallback) => {
        const event = new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          isComposing: !fallback,
          keyCode: fallback ? 229 : 13,
          bubbles: true,
          cancelable: true,
        });
        field.dispatchEvent(event);
        return {
          prevented: event.defaultPrevented,
          open: !!document.querySelector("[data-quick-switcher]"),
          pathname: location.pathname,
        };
      }, fallback);
      assert.deepEqual(result, { prevented: false, open: true, pathname: "/" });
      await input.press("Enter");
      await page.waitForURL("**/calendar");
    } finally {
      await browser.close();
    }
  });

for (const variant of ["composing", "229", "AltGraph", "printable"])
  test(`global walkthrough preserves ${variant} text entry`, async () => {
    const browser = await chromium.launch();
    const page = await browser.newPage();
    try {
      await page.goto(server.url);
      await page.getByRole("button", { name: "Quick switcher" }).waitFor();
      const result = await page.evaluate(async (variant) => {
        const { openWalkthrough }: { openWalkthrough(root: Document): void } = await import(
          String("/js/ui-app-walkthrough.generated.js")
        );
        openWalkthrough(document);
        const field = document.createElement("input");
        document.body.append(field);
        field.focus();
        const event = new KeyboardEvent("keydown", {
          key: "k",
          code: "KeyK",
          ctrlKey: true,
          altKey: variant === "AltGraph" || variant === "printable",
          modifierAltGraph: variant === "AltGraph",
          isComposing: variant === "composing",
          keyCode: variant === "229" ? 229 : 0,
          bubbles: true,
          cancelable: true,
        });
        field.dispatchEvent(event);
        return { open: !!document.querySelector("[data-walkthrough]"), prevented: event.defaultPrevented };
      }, variant);
      assert.deepEqual(result, { open: true, prevented: false });
      await page.keyboard.press("Escape");
      assert.equal(await page.locator("[data-walkthrough]").count(), 0);
    } finally {
      await browser.close();
    }
  });

for (const fallback of [false, true])
  test(`global slash search preserves composition, keyCode fallback ${fallback}`, async () => {
    const browser = await chromium.launch();
    const page = await browser.newPage();
    try {
      await page.goto(`${server.url}/deals?view=national`);
      await page.locator("#accountGrid [data-account]").first().waitFor();
      assert.equal(
        await page.evaluate((fallback) => {
          const event = new KeyboardEvent("keydown", {
            key: "/",
            isComposing: !fallback,
            keyCode: fallback ? 229 : 0,
            bubbles: true,
            cancelable: true,
          });
          document.body.dispatchEvent(event);
          return event.defaultPrevented;
        }, fallback),
        false,
      );
      await page.keyboard.press("/");
      assert.equal(await page.locator("#search").evaluate((el) => el === document.activeElement), true);
    } finally {
      await browser.close();
    }
  });

for (const query of ["needle", "absent"])
  test(`held search completes with ${query} query and clears to pages`, async () => {
    const browser = await chromium.launch();
    const page = await browser.newPage();
    try {
      await page.goto(server.url);
      await page.getByRole("button", { name: "Quick switcher" }).waitFor();
      await page.evaluate(async () => {
        const { openQuickSwitcher }: QuickSwitcherModule = await import(String("/js/ui-quick-switcher.generated.js"));
        openQuickSwitcher({
          opener: document.querySelector(".quick-switcher-toggle"),
          pages: [{ label: "Calendar", href: "/calendar" }],
          search: () =>
            new Promise((resolve) => {
              window.finishSwitcherSearch = resolve;
            }),
        });
      });
      const input = page.getByRole("combobox");
      await input.fill(query);
      await page.locator("[data-quick-switcher]").getByText("Loading…").waitFor();
      await page.waitForFunction(() => typeof window.finishSwitcherSearch === "function");
      await page.evaluate(
        (query) =>
          window.finishSwitcherSearch({
            schema_version: "search.v1",
            deals: query === "needle" ? [{ id: "needle", name: "Needle deal", phase: "research", owner: "joe" }] : [],
            parties: [],
            files: [],
            emails: [],
          }),
        query,
      );
      if (query === "needle") await page.getByRole("option", { name: /Needle deal.*Deal/ }).waitFor();
      else await page.getByText("No matches. Try a deal, contact, address, phone, file, or email.").waitFor();
      await input.fill("");
      await page.getByRole("option", { name: "Calendar Page" }).waitFor();
      await input.press("Escape");
      assert.equal(
        await page.getByRole("button", { name: "Quick switcher" }).evaluate((el) => el === document.activeElement),
        true,
      );
    } finally {
      await browser.close();
    }
  });

for (const phase of ["loading", "error", "open_empty", "typing", "no_results"])
  for (const close of ["Escape", "outside"])
    test(`${phase} closes with ${close} and restores focus`, async () => {
      const browser = await chromium.launch();
      const page = await browser.newPage();
      try {
        await page.goto(server.url);
        const opener = page.getByRole("button", { name: "Quick switcher" });
        await opener.waitFor();
        await page.evaluate(
          async ({ phase, emptySearch }) => {
            const { openQuickSwitcher }: QuickSwitcherModule = await import(
              String("/js/ui-quick-switcher.generated.js")
            );
            openQuickSwitcher({
              opener: document.querySelector(".quick-switcher-toggle"),
              pages: [{ label: "Calendar", href: "/calendar" }],
              search: () =>
                phase === "loading"
                  ? new Promise(() => {})
                  : phase === "error"
                    ? Promise.reject(Error("Unavailable"))
                    : Promise.resolve(emptySearch),
            });
          },
          { phase, emptySearch },
        );
        const input = page.getByRole("combobox");
        await input.waitFor();
        if (phase === "loading") {
          await input.fill("search");
          await page.locator("[data-quick-switcher]").getByText("Loading…").waitFor();
        } else if (phase === "error") {
          await input.fill("search");
          await page.getByText("Search unavailable.").waitFor();
        } else {
          await page.getByText("Type to search deals, contacts, addresses, phones, files, or emails.").waitFor();
          if (phase === "typing") await input.fill("calendar");
          if (phase === "no_results") {
            await input.fill("absent");
            await page.getByText("No matches. Try a deal, contact, address, phone, file, or email.").waitFor();
          }
        }
        if (close === "Escape") await input.press("Escape");
        else await page.mouse.click(5, 5);
        await input.waitFor({ state: "detached" });
        assert.equal(await opener.evaluate((el) => el === document.activeElement), true);
      } finally {
        await browser.close();
      }
    });

for (const phase of ["loading", "error"])
  test(`${phase} page result navigates with Enter`, async () => {
    const browser = await chromium.launch();
    const page = await browser.newPage();
    try {
      await page.goto(server.url);
      await page.getByRole("button", { name: "Quick switcher" }).waitFor();
      await page.evaluate(async (phase) => {
        const { openQuickSwitcher }: QuickSwitcherModule = await import(String("/js/ui-quick-switcher.generated.js"));
        openQuickSwitcher({
          opener: document.querySelector(".quick-switcher-toggle"),
          pages: [{ label: "Calendar", href: "/calendar" }],
          search: () => (phase === "loading" ? new Promise(() => {}) : Promise.reject(Error("Unavailable"))),
        });
      }, phase);
      const input = page.getByRole("combobox");
      await input.fill("Calendar");
      await page
        .locator("[data-quick-switcher]")
        .getByText(phase === "loading" ? "Loading…" : "Search unavailable.")
        .waitFor();
      await input.press("Enter");
      await page.waitForURL("**/calendar");
    } finally {
      await browser.close();
    }
  });

test("arrow selection wraps exactly and Tab excludes background controls", async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await page.goto(server.url);
    await page.getByRole("button", { name: "Quick switcher" }).waitFor();
    await page.evaluate(async (emptySearch) => {
      const { openQuickSwitcher }: QuickSwitcherModule = await import(String("/js/ui-quick-switcher.generated.js"));
      openQuickSwitcher({
        opener: document.querySelector(".quick-switcher-toggle"),
        pages: [
          { label: "Calendar", href: "/calendar" },
          { label: "Deals", href: "/deals" },
        ],
        search: async () => emptySearch,
      });
    }, emptySearch);
    const input = page.getByRole("combobox");
    await input.waitFor();
    const count = await page.getByRole("option").count();
    assert.ok(count >= 2);
    const last = `quick-option-${count - 1}`;
    await input.press("ArrowUp");
    assert.equal(await input.getAttribute("aria-activedescendant"), last);
    await input.press("ArrowDown");
    assert.equal(await input.getAttribute("aria-activedescendant"), "quick-option-0");
    await input.press("ArrowDown");
    assert.equal(await input.getAttribute("aria-activedescendant"), "quick-option-1");
    for (const key of ["Tab", "Tab", "Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab"]) {
      await page.keyboard.press(key);
      assert.equal(
        await page.evaluate(() => {
          const active = document.activeElement;
          if (!active) throw Error("Expected a focused element");
          return active === document.body || !!active.closest("[data-quick-switcher]");
        }),
        true,
      );
    }
  } finally {
    await browser.close();
  }
});
