import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Page } from "playwright";
import { chromium } from "./browser-harness.ts";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.ts";

const shots = process.env.NATIONAL_ACCOUNT_SHOTS ?? "out/test-artifacts/national-account-tiles";
const ACCOUNT = "0d9e3a4c-0000-4000-8000-00000000a001";
const QUIET = "0d9e3a4c-0000-4000-8000-00000000a002";

const mix = (total: number, open_deal: number, past_client: number) => ({
  total,
  open_deal,
  past_client,
  no_deal_yet: total - open_deal - past_client,
});
// Made-up counts: Demo Music Studios has six locations, Demo Quiet Brand none of Dell's.
const accountCounts = (account: string, owner: string | null) =>
  account === ACCOUNT
    ? mix(owner === "dell" ? 2 : 6, 1, owner === "dell" ? 0 : 2)
    : owner === "dell"
      ? mix(0, 0, 0)
      : mix(3, 0, 1);
const tilesFor = (owner: string | null) => {
  const locations = mix(owner === "dell" ? 2 : 9, 1, owner === "dell" ? 0 : 3);
  return {
    all: mix(120, 12, 30),
    national_accounts: { accounts: owner === "dell" ? 1 : 2, ...locations },
    practice_types: [{ practice_type: "Dental", ...mix(120, 12, 30) }],
    not_set: mix(0, 0, 0),
  };
};
const groupedAccountsFor = (owner: string | null) =>
  [
    { account_client_id: ACCOUNT, account_name: "Demo Music Studios", account_owner: "joe" },
    { account_client_id: QUIET, account_name: "Demo Quiet Brand", account_owner: "dell" },
  ].map((account) => {
    const counts = accountCounts(account.account_client_id, owner);
    return { ...account, counts: { accounts: Number(counts.total > 0), ...counts } };
  });

async function openClients(
  t: TestContext,
  path: string,
  width = 1440,
  height = 900,
  theme = "dark",
  initial: { accountsStatus?: number; emptyAccounts?: boolean } = {},
) {
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height } });
  await page.addInitScript((saved) => localStorage.setItem("dealroom-theme", saved), theme);
  const asked: URL[] = [];
  const accountCountRequests: URL[] = [];
  const dealsRequests: URL[] = [];
  const served = {
    accountsStatus: initial.accountsStatus ?? 200,
    emptyAccounts: Boolean(initial.emptyAccounts),
  };
  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/v1/business/**", async (r) => {
    const url = new URL(r.request().url());
    if (url.pathname === "/api/v1/business/clients") asked.push(url);
    // The fixture is declared as a loose record; the tiles ride beside its list answer.
    const payload = directoryFixture(url.href) as Record<string, unknown>;
    const isTileSummary = url.searchParams.get("tiles") === "true" && !url.searchParams.has("check_in");
    if (isTileSummary) {
      payload.tiles = tilesFor(url.searchParams.get("owner"));
    }
    return r.fulfill({ json: payload });
  });
  await page.route(
    (url) => url.pathname === "/api/engine/clients/account-counts",
    async (r) => {
      const url = new URL(r.request().url());
      accountCountRequests.push(url);
      if (served.accountsStatus !== 200)
        return r.fulfill({ status: served.accountsStatus, json: { error: "DEPENDENCY_UNAVAILABLE" } });
      return r.fulfill({
        json: { accounts: served.emptyAccounts ? [] : groupedAccountsFor(url.searchParams.get("owner")) },
      });
    },
  );
  await page.route(
    (url) => url.pathname === "/api/engine/deals",
    (r) => {
      dealsRequests.push(new URL(r.request().url()));
      return r.fulfill({ status: 500, json: { error: "UNEXPECTED_DEALS_BOARD_READ" } });
    },
  );
  await page.route("**/mcp", (r) => r.fulfill({ json: { jsonrpc: "2.0", id: 1, result: { content: [] } } }));
  await page.goto(`${server.url}${path}`);
  return { page, asked, accountCountRequests, dealsRequests };
}

const isTileSummaryRead = (url: URL) => url.searchParams.get("tiles") === "true" && !url.searchParams.has("check_in");

// The tiles' one read over every account location is not a read per account.
const perAccountTileReads = (asked: URL[]) =>
  asked.filter(
    (url) =>
      isTileSummaryRead(url) &&
      url.searchParams.has("national_account") &&
      url.searchParams.get("national_account") !== "any",
  );

// National accounts are Filter choices on Clients, counted by one grouped read per owner chip.
async function accountChoices(page: Page) {
  const menu = page.locator("#filterMenu");
  if (!(await menu.isVisible())) await page.getByRole("button", { name: "Filter", exact: true }).click();
  const group = menu.locator(".filter-group", { has: page.getByRole("heading", { name: "National accounts" }) });
  await group.getByRole("button").first().waitFor();
  return group.getByRole("button");
}
// Each choice names the account and then its count.
const choiceTexts = async (page: Page) =>
  (await accountChoices(page)).evaluateAll((choices) =>
    choices.map((choice) => [...choice.children].map((part) => part.textContent).join(" ")),
  );

test("National accounts are Filter choices counted by one grouped read without per-account fan-out", async (t) => {
  const { page, asked, accountCountRequests, dealsRequests } = await openClients(t, "/clients?all=true");
  await page.locator(".record-row").first().waitFor();
  assert.deepEqual(await choiceTexts(page), ["All locations 9", "Demo Music Studios 6", "Demo Quiet Brand 3"]);
  assert.deepEqual(dealsRequests, [], "does not read the deals board for account counts");
  assert.deepEqual(perAccountTileReads(asked), [], "no per-account fan-out count requests");
  assert.equal(accountCountRequests.length, 1, "one grouped account-counts request");
  assert.equal(accountCountRequests[0]?.searchParams.has("owner"), false);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Dell", exact: true }).click();
  await page.waitForURL(/owner=dell/);
  await page.waitForFunction(() => document.querySelectorAll("#filterMenu [data-account-filter]").length === 2);
  assert.equal(accountCountRequests.length, 2, "owner change issues one grouped request");
  assert.equal(accountCountRequests.at(-1)?.searchParams.get("owner"), "dell");
  assert.deepEqual(perAccountTileReads(asked), [], "owner change issues no per-account fan-out");
  assert.deepEqual(
    await choiceTexts(page),
    ["All locations 2", "Demo Music Studios 2"],
    "an account with none of Dell's locations is not offered",
  );

  await (await accountChoices(page)).filter({ hasText: "Demo Music Studios" }).click();
  await page.waitForURL(new RegExp(`national_account=${ACCOUNT}`));
  await page.locator(".record-row").first().waitFor();
  const list = asked.filter((url) => !isTileSummaryRead(url)).at(-1);
  assert.equal(list?.searchParams.get("national_account"), ACCOUNT);
  assert.equal(list?.searchParams.get("owner"), "dell");
  assert.equal(
    await (await accountChoices(page)).filter({ hasText: "Demo Music Studios" }).getAttribute("aria-pressed"),
    "true",
  );
  await page.getByRole("button", { name: "Remove Showing National account locations", exact: true }).waitFor();

  await (await accountChoices(page)).filter({ hasText: "All locations" }).click();
  await page.waitForURL(/national_account=any/);
  await page.locator(".record-row").first().waitFor();
  assert.equal(asked.at(-1)?.searchParams.get("national_account"), "any");
  assert.deepEqual(perAccountTileReads(asked), [], "entire navigation emits zero per-account tile count requests");
  assert.deepEqual(dealsRequests, [], "entire navigation never touches the deals board");
});

test("An account's link keeps its Filter choice pressed from the grouped read", async (t) => {
  const { page, asked, accountCountRequests, dealsRequests } = await openClients(
    t,
    `/clients?national_account=${ACCOUNT}`,
    1280,
    640,
  );
  await page.locator(".record-row").first().waitFor();
  const account = (await accountChoices(page)).filter({ hasText: "Demo Music Studios" });
  assert.equal(await account.getAttribute("aria-pressed"), "true");
  assert.equal(accountCountRequests.length, 1);
  assert.equal(
    asked
      .filter((url) => !isTileSummaryRead(url))
      .at(-1)
      ?.searchParams.get("national_account"),
    ACCOUNT,
  );
  assert.deepEqual(perAccountTileReads(asked), []);
  assert.deepEqual(dealsRequests, []);
});

test("Empty or failed account counts keep All locations, and an expired session signs out", async (t) => {
  for (const initial of [{ emptyAccounts: true }, { accountsStatus: 503 }]) {
    const { page } = await openClients(t, "/clients?all=true", 1440, 900, "dark", initial);
    await page.locator(".record-row").first().waitFor();
    assert.deepEqual(await choiceTexts(page), ["All locations 9"]);
  }

  const expired = await openClients(t, "/clients?all=true", 1440, 900, "dark", { accountsStatus: 401 });
  await expired.page.getByText("Your session has ended", { exact: true }).waitFor();
  assert.equal(await expired.page.locator("#filterMenu [data-account-filter]").count(), 0);
});

for (const [width, height] of [
  [1440, 900],
  [1280, 640],
  [390, 844],
] as const)
  for (const theme of ["dark", "light"])
    test(`National account choices at ${width} in ${theme}`, async (t) => {
      const { page } = await openClients(t, "/clients?all=true", width, height, theme);
      await page.locator(".record-row").first().waitFor();
      const account = (await accountChoices(page)).filter({ hasText: "Demo Music Studios" });
      const box = await account.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width, "the account choice stays in view");
      await page.screenshot({ path: `${shots}/choices-${width}-${theme}.png`, fullPage: width === 390 });
      await account.click();
      await page.waitForURL(new RegExp(`national_account=${ACCOUNT}`));
      await page.locator(".record-row").first().waitFor();
      await page.screenshot({ path: `${shots}/locations-${width}-${theme}.png`, fullPage: width === 390 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      const dell = await page.getByRole("button", { name: "Dell", exact: true }).boundingBox();
      assert.ok(dell && dell.x + dell.width <= width, "the owner chips stay in view");
    });

test("Deals restores the account tiles and add tile on return from the board", async (t) => {
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${server.url}/deals?view=national&mode=fixture`);
  const tiles = page.locator("#accountGrid");
  const account = tiles.locator("[data-account]").first();
  const add = tiles.getByRole("button", { name: "Add national account" });
  await add.waitFor();
  assert.equal(await page.getByRole("button", { name: "Add national account", exact: true }).count(), 1);
  const [addBox, accountBox] = await Promise.all([add.boundingBox(), account.boundingBox()]);
  assert.ok(addBox && accountBox && addBox.x > accountBox.x);
  await account.click();
  await page.locator("#accountKanban .account-stage").first().waitFor();
  assert.equal(await tiles.isVisible(), false);
  await page.getByRole("button", { name: "All national accounts" }).click();
  await tiles.waitFor();
  await add.click();
  await page.getByRole("heading", { name: "Add national account", exact: true }).waitFor();
});
