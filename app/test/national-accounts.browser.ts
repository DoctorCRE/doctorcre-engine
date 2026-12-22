import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import type { Locator } from "playwright";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";

test("S1 returning to national accounts restores the selected card for keyboard users", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const artifacts = new URL("../out/test-artifacts/s1-verification/", import.meta.url);
  await mkdir(artifacts, { recursive: true });
  for (const width of [1440, 390])
    for (const theme of ["dark", "light"] satisfies ("light" | "dark")[]) {
      await t.test(`${width} ${theme}`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 960 }, reducedMotion: "reduce" });
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.addInitScript((theme) => {
          localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
        }, theme);
        await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
        await page.goto(`${server.origin}/deals?view=national&mode=fixture`);
        const card = page.locator(".account-card").first();
        await card.waitFor({ state: "visible" });
        const account = await card.getAttribute("data-account");
        await card.focus();
        await page.keyboard.press("Enter");
        await page.locator("#accountKanban").waitFor({ state: "visible" });
        const back = page.locator("#accountBack");
        assert.equal(await back.isVisible(), true, "account return is reachable without opening a modal sidebar");
        await back.focus();
        await page.keyboard.press("Enter");
        await page.locator("#accountKanban").waitFor({ state: "hidden" });
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-account")), account);
        await page.screenshot({ path: new URL(`account-${width}-${theme}.png`, artifacts).pathname });
        await page.keyboard.press("Enter");
        await page.locator("#accountKanban").waitFor({ state: "visible" });
        assert.deepEqual(errors, []);
        await page.close();
      });
    }
});

test("Undo on an account's closed deals sends the versioned Engine write", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5_000);
  const account = { account_client_id: "demo-account", account_name: "Demo National Practice", account_owner: "joe" };
  const closed = (id: string, source: string) => ({
    id,
    name: `Demo ${source} close`,
    owner: "joe",
    phase: "closed",
    seen: 7,
    account_client_id: account.account_client_id,
    phase_change: {
      source,
      undoable: true,
      automatic: true,
      event_id: `${id}-event`,
      phase: "closed",
      prior_phase: "legal",
      evidence_date: "2026-11-17",
    },
  });
  const board = { actor: "joe", board_from_engine: true, accounts: [account], deals: [] };
  const closedDeals = [closed("demo-copied-deal", "copied"), closed("demo-invoice-deal", "invoice")];
  await page.route("https://**", (route) => route.abort());
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/mcp", (route) => {
    const { name, arguments: args } = route.request().postDataJSON().params;
    const data =
      name === "deal-room-board" ? (args.include === "closed" ? { ...board, closed_deals: closedDeals } : board) : {};
    return route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(data) }] } } });
  });
  await page.goto(`${server.origin}/deals?view=national&mode=live`);
  await page.getByRole("button", { name: new RegExp(account.account_name) }).click();
  await page.getByRole("button", { name: "Closed deals", exact: true }).click();
  const card = (id: string) => page.locator(`#closedDealsView article[data-id="${id}"]`);
  const sent = async (verb: string, undo: Locator) => {
    const [request] = await Promise.all([
      page.waitForRequest((request) => request.url().endsWith("/mcp") && request.postDataJSON()?.params?.name === verb),
      undo.click(),
    ]);
    const { idempotency_key: key, ...args } = request.postDataJSON().params.arguments;
    return { ...args, idempotency_key: typeof key };
  };
  assert.deepEqual(
    await sent(
      "undo-automatic-phase-move",
      card("demo-copied-deal").getByRole("button", { name: "Undo", exact: true }),
    ),
    { deal: "demo-copied-deal", event_id: "demo-copied-deal-event", seen_change_id: 7, idempotency_key: "string" },
  );
  assert.deepEqual(
    await sent("undo-invoice-close", card("demo-invoice-deal").getByRole("button", { name: "Undo invoice close" })),
    { deal: "demo-invoice-deal", invoice_id: "demo-invoice-deal-event", seen_change_id: 7, idempotency_key: "string" },
  );
});
