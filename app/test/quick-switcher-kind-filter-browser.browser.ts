import assert from "node:assert/strict";
import { test } from "node:test";
import { contractFixture, observeKindFilter } from "../scripts/prove-quick-switcher-kind-filter.ts";
import { chromium } from "./browser-harness.ts";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";
import { required } from "./test-values.ts";

type QuickSwitcherModule = {
  openQuickSwitcher(options: {
    opener: Element | null;
    pages: { label: string; href: string }[];
    read: () => Promise<unknown>;
  }): void;
};
type Board = ReturnType<typeof contractFixture>["board"];
type Action = Board["deals"][number]["open_actions"][number];
type LiveClientModule = {
  createLiveClient(options: { fetchImpl: () => Promise<Response> }): { getBoard(): Promise<Board> };
};
type InboxModule = {
  fixtureInboxRpc(): (name: string, args: unknown) => Promise<unknown>;
  parseSnapshot(value: unknown): { items: Record<string, unknown>[] };
};
declare const window: Window &
  typeof globalThis & {
    payload: unknown;
    reads: number;
    held: boolean;
    openFixture(): void;
    resolveRead(value: unknown): void;
  };

const server = await startFixtureServer();
test.after(server.stop);
for (const theme of ["light", "dark"] as const)
  for (const width of [390, 1440])
    test(`kind filtering, query and keyboard at ${width} ${theme}`, async () => {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
        await page.goto(server.url);
        await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
        await observeKindFilter(page, contractFixture());
        const bounds = required(await page.locator("[data-quick-switcher]").boundingBox());
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
        const input = page.getByRole("combobox", { name: "Jump to", exact: true });
        await page
          .getByRole("group", { name: "Destination kind" })
          .getByRole("button", { name: "Contacts", exact: true })
          .click();
        await input.fill("Fixture Contact");
        await input.press("ArrowUp");
        await input.press("Enter");
        await page.waitForURL("**/relationships?node=party%3A22222222-2222-4222-8222-222222222222");
      } finally {
        await browser.close();
      }
    });
test("partial retry, removal, close, recents and late session disposal", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(server.url);
    const fixture = contractFixture();
    await page.evaluate(async (fixture) => {
      const { openQuickSwitcher }: QuickSwitcherModule = await import(String("/js/ui-quick-switcher.generated.js"));
      window.payload = { ...fixture, network: null };
      window.reads = 0;
      window.openFixture = () =>
        openQuickSwitcher({
          opener: document.querySelector(".quick-switcher-toggle"),
          pages: [{ label: "Fixture Page", href: "/calendar" }],
          read: () => {
            window.reads++;
            return window.held
              ? new Promise((resolve) => (window.resolveRead = resolve))
              : Promise.resolve(window.payload);
          },
        });
      window.openFixture();
    }, fixture);
    const kind = page.getByRole("group", { name: "Destination kind" });
    const input = page.getByRole("combobox", { name: "Jump to", exact: true });
    await kind.getByRole("button", { name: "Deals", exact: true }).click();
    await page.getByRole("option").first().waitFor();
    await input.fill(" Fixture ");
    await input.press("ArrowDown");
    await page.evaluate(() => (window.payload = { board: null, network: null }));
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "Deals unavailable." }).waitFor();
    assert.equal(await input.getAttribute("aria-activedescendant"), null);
    assert.equal(await input.inputValue(), " Fixture ");
    await page.evaluate((fixture) => (window.payload = fixture), fixture);
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await page.getByRole("option").first().waitFor();
    assert.equal(await input.getAttribute("aria-activedescendant"), "quick-option-0");
    await input.press("Escape");
    assert.equal(await page.locator(".quick-switcher-toggle").evaluate((el) => el === document.activeElement), true);
    await page.evaluate(() => {
      window.held = true;
      window.openFixture();
    });
    assert.equal(await kind.getByRole("button", { name: "All", exact: true }).getAttribute("aria-pressed"), "true");
    await kind.getByRole("button", { name: "Tasks", exact: true }).click();
    await page.evaluate(() => dispatchEvent(new Event("doctorcre-session-invalidated")));
    await page.evaluate((fixture) => window.resolveRead(fixture), fixture);
    assert.equal(await page.locator("[data-quick-switcher]").count(), 0);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("doctorcre.quick-switcher.recents.v1")), null);
  } finally {
    await browser.close();
  }
});
for (const mode of ["empty", "contacts only", "reject"])
  test(`${mode} keeps local filtering and reports counts`, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(server.url);
      const fixture = contractFixture();
      if (mode === "empty") {
        fixture.board.deals = [];
        fixture.network.nodes = [];
      }
      const payload = mode === "contacts only" ? { ...fixture, board: null } : fixture;
      await page.evaluate(
        async ({ payload, mode }) => {
          const { openQuickSwitcher }: QuickSwitcherModule = await import(String("/js/ui-quick-switcher.generated.js"));
          openQuickSwitcher({
            opener: document.querySelector(".quick-switcher-toggle"),
            pages: [],
            read: () => (mode === "reject" ? Promise.reject(Error("Unavailable")) : Promise.resolve(payload)),
          });
        },
        { payload, mode },
      );
      const group = page.getByRole("group", { name: "Destination kind" });
      await group.getByRole("button", { name: "Contacts", exact: true }).click();
      if (mode === "contacts only") {
        await page.getByRole("option", { name: "Fixture Contact Contact" }).waitFor();
        await page.getByText("1 result", { exact: true }).waitFor();
      } else
        await page
          .getByRole("status")
          .filter({ hasText: mode === "reject" ? "Contacts unavailable." : "No matches." })
          .waitFor();
      await page.getByRole("combobox").press("Escape");
    } finally {
      await browser.close();
    }
  });

for (const theme of ["light", "dark"] as const)
  for (const width of [390, 1440])
    test(`tasks sharing a deal open their own canonical cards with pointer and Enter at ${width} ${theme}`, async () => {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
        const payload = contractFixture();
        const deal = required(payload.board.deals[0]);
        deal.open_actions.push({
          ...required(deal.open_actions[0]),
          id: "44444444-4444-4444-8444-444444444444",
          item_id: "next_action:44444444-4444-4444-8444-444444444444",
          description: "Second Fixture Task",
        });
        const observed: string[] = [];
        for (const [index, action] of deal.open_actions.entries()) {
          await page.goto(server.url);
          await page.getByRole("button", { name: "Quick switcher" }).waitFor();
          await page.evaluate(async (payload) => {
            const { openQuickSwitcher }: QuickSwitcherModule = await import(
              String("/js/ui-quick-switcher.generated.js")
            );
            openQuickSwitcher({
              opener: document.querySelector(".quick-switcher-toggle"),
              pages: [],
              read: async () => payload,
            });
          }, payload);
          await page
            .getByRole("group", { name: "Destination kind" })
            .getByRole("button", { name: "Tasks", exact: true })
            .click();
          const input = page.getByRole("combobox", { name: "Jump to", exact: true });
          await input.fill(action.description);
          const choice = page.getByRole("option", { name: `${action.description} · ${deal.name} Task`, exact: true });
          await choice.waitFor();
          if (index === 0) await choice.click();
          else await input.press("Enter");
          await page.waitForURL((url) => url.pathname !== "/");
          observed.push(new URL(page.url()).pathname + new URL(page.url()).search);
        }
        const recents: string[] = await page.evaluate(() =>
          JSON.parse(String(sessionStorage.getItem("doctorcre.quick-switcher.recents.v1"))),
        );
        assert.deepEqual(
          recents.filter((id) => id.startsWith("task:")).slice(0, 2),
          deal.open_actions.map((action) => `task:${action.item_id}`).reverse(),
        );
        console.log(
          JSON.stringify({ task_ids: deal.open_actions.map((action) => action.id), observed_destinations: observed }),
        );
        assert.deepEqual(
          observed,
          deal.open_actions.map((action) => `/inbox/card/${encodeURIComponent(action.item_id)}`),
        );
      } finally {
        await browser.close();
      }
    });

for (const theme of ["light", "dark"] as const)
  for (const width of [390, 1440])
    for (const present of [true, false])
      test(`distinct task identities and ${present ? "exact Home cards" : "outside-snapshot disclosure"} at ${width} ${theme}`, async () => {
        const { readFileSync } = await import("node:fs");
        const { createLiveClient }: LiveClientModule = await import(import.meta.resolve("../src/ui/js/live-client.ts"));
        const { build } = await import("esbuild");
        const actions: Action[] = JSON.parse(
          readFileSync(new URL("./fixtures/deal-board-actions.v2.json", import.meta.url), "utf8"),
        );
        assert.equal(required(actions[0]).id, required(actions[1]).id);
        const payload = contractFixture();
        required(payload.board.deals[0]).open_actions = actions;
        const live = createLiveClient({
          fetchImpl: async () =>
            Response.json({ result: { content: [{ type: "text", text: JSON.stringify(payload.board) }] } }),
        });
        payload.board = await live.getBoard();
        assert.deepEqual(required(payload.board.deals[0]).open_actions, actions);
        const compiled = await build({
          stdin: {
            contents:
              "export {fixtureInboxRpc} from './src/ui/home/fixture'; export {parseSnapshot} from './src/ui/home/inbox';",
            resolveDir: process.cwd(),
          },
          bundle: true,
          write: false,
          platform: "node",
          format: "esm",
        });
        const { fixtureInboxRpc, parseSnapshot }: InboxModule = await import(
          `data:text/javascript;base64,${Buffer.from(required(compiled.outputFiles[0]).contents).toString("base64")}`
        );
        const snapshot = parseSnapshot(await fixtureInboxRpc()("read-home-inbox-v5", {}));
        snapshot.items = present
          ? actions.map((action) => ({
              ...snapshot.items[0],
              item_id: action.item_id,
              source_id: action.id,
              source_type: action.item_id.split(":")[0],
              title: action.description,
              action_id: action.id,
              deal_id: required(payload.board.deals[0]).id,
            }))
          : [];
        parseSnapshot(snapshot);
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
          await page.route("**/auth/session", (route) =>
            route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
          );
          await page.route("**/mcp", async (route) => {
            const { name } = route.request().postDataJSON().params;
            await route.fulfill({
              json: {
                result: {
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify(name === "read-home-inbox-v5" ? snapshot : { error: "unknown_tool" }),
                    },
                  ],
                },
              },
            });
          });
          for (const [index, action] of actions.entries()) {
            await page.goto(server.url);
            await page.evaluate(async (payload) => {
              const { openQuickSwitcher }: QuickSwitcherModule = await import(
                String("/js/ui-quick-switcher.generated.js")
              );
              openQuickSwitcher({
                opener: document.querySelector(".quick-switcher-toggle"),
                pages: [],
                read: async () => payload,
              });
            }, payload);
            await page.getByRole("combobox", { name: "Jump to", exact: true }).fill(action.description);
            const choice = page.getByRole("option", { name: `${action.description} · Fixture Deal Task`, exact: true });
            await choice.waitFor();
            if (index === 0) await choice.click();
            else await page.getByRole("combobox").press("Enter");
            await page.waitForURL(`**/inbox/card/${encodeURIComponent(action.item_id)}`);
            const homePage = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
            await homePage.route("**/auth/session", (route) =>
              route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
            );
            await homePage.route("**/mcp", async (route) => {
              const { name } = route.request().postDataJSON().params;
              await route.fulfill({
                json: {
                  result: {
                    content: [
                      {
                        type: "text",
                        text: JSON.stringify(name === "read-home-inbox-v5" ? snapshot : { error: "unknown_tool" }),
                      },
                    ],
                  },
                },
              });
            });
            await homePage.goto(`${page.url()}?mode=live`);
            if (present) {
              const row = homePage
                .locator("[data-inbox-row]")
                .filter({ has: homePage.getByRole("link", { name: action.description, exact: true }) });
              await row.waitFor();
              assert.equal(await row.getAttribute("data-inbox-row"), action.item_id);
            } else
              await homePage.getByText("This card is not in your current inbox snapshot.", { exact: true }).waitFor();
            await homePage.close();
          }
          const recents: string[] = await page.evaluate(() =>
            JSON.parse(String(sessionStorage.getItem("doctorcre.quick-switcher.recents.v1"))),
          );
          assert.deepEqual(
            recents.filter((id) => id.startsWith("task:")).slice(0, 2),
            actions.map((action) => `task:${action.item_id}`).reverse(),
          );
        } finally {
          await browser.close();
        }
      });
