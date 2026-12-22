import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import type { Locator, Page, WebSocketRoute } from "playwright";
import type { NationalAccountRollup } from "../../shared/national-accounts.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { animationsSettled, chromium, componentDocument } from "./browser-harness.ts";
import { ownedFixtureServer } from "./fixture-probe.ts";

declare const window: Window & {
  reads: string[];
  copied: string[];
  failNext: boolean;
  held: Promise<void> | null;
  release: () => void;
};

const shots = "out/test-artifacts/national-accounts";
await mkdir(shots, { recursive: true });
const assets = await appAssetSnapshot();
const ACCOUNT = "00000000-0000-4000-8000-0000000000a1";
const step = (todo_key: string, label: string) => ({ todo_key, label });
const deal = (
  deal_id: string,
  name: string,
  owner: string,
  parts: Partial<NationalAccountRollup["locations"][number]["deals"][number]> = {},
) => ({
  deal_id,
  name,
  owner,
  referred_on: "2026-03-01",
  phase: null,
  phase_label: null,
  cohort: "open" as const,
  missing: [],
  files: [],
  ...parts,
});
const today: NationalAccountRollup = {
  on: "2026-12-14",
  name: "Example Bright Smiles Brand",
  locations: [
    {
      location_id: "l1",
      name: "Example Harbor Location with a Considerably Long Franchisee Name",
      member_since: "2024-06-01",
      deals: [
        deal("d1", "Example Harbor Lease", "dell", {
          phase: "site_selection",
          phase_label: "Site selection",
          missing: [
            step("representation", "Signed representation agreement"),
            step("tour_notes", "Tours and tour notes"),
          ],
          files: ["Example Harbor Private Plan.pdf"],
        }),
      ],
    },
    {
      location_id: "l2",
      name: "Example Bayline Location",
      member_since: "2022-01-01",
      deals: [
        deal("d2", "Example Bayline Lease", "joe", {
          missing: [step("requirements", "Completed intake and requirements")],
        }),
        deal("d3", "Example Bayline Old Lease", "joe", { cohort: "lost" }),
      ],
    },
    { location_id: "l3", name: "Example Quiet Location", member_since: "2023-01-01", deals: [] },
  ],
  territory_overlaps: [{ market_id: "m1", market: "Example Gulf Market", location_ids: ["l1", "l2"] }],
};
const earlier: NationalAccountRollup = {
  ...today,
  on: "2023-06-01",
  locations: [{ location_id: "l2", name: "Example Bayline Location", member_since: "2022-01-01", deals: [] }],
  territory_overlaps: [],
};

async function open(t: TestContext, width: number, { failFirst = false } = {}) {
  const server = await startWorkerFixture({ routes: assets });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  await componentDocument(page, server.origin, {
    html: `<!doctype html><html data-theme="light"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/primitives.css"><body style="margin:0;background:var(--ground);color:var(--fg);font-family:var(--font-text)"><main></main>`,
    dispose: () => mounted.evaluate((rollup: { dispose(): void }) => rollup.dispose()),
  });
  const mounted = await page.evaluateHandle(
    async ({ account, current, past, failFirst }) => {
      window.reads = [];
      window.failNext = failFirst;
      window.held = null;
      window.copied = [];
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: async (value: string) => void window.copied.push(value) },
      });
      const { mountNationalAccountRollup } = await import(String("/js/ui-client-deals.generated.js"));
      const host = document.querySelector("main");
      if (!host) throw new Error("No host to mount the rollup in");
      return mountNationalAccountRollup(host, {
        accountId: account,
        boardSnapshot: 1,
        boardReading: false,
        read: async (path: string) => {
          window.reads.push(path);
          await window.held;
          if (window.failNext) {
            window.failNext = false;
            throw new Error("synthetic read failure");
          }
          return new URL(path, location.origin).searchParams.get("on") === past.on ? past : current;
        },
      });
    },
    { account: ACCOUNT, current: today, past: earlier, failFirst },
  );
  if (!failFirst) await page.getByRole("heading", { name: /Locations/ }).waitFor();
  return page;
}

const pageScrolls = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
const cutoff = (day: string) => `Locations as of ${day}, with each deal's current status and open requirements.`;

test("an account's locations show each deal with its own owner, its program gaps and the duplicate territory", async (t) => {
  const page = await open(t, 1280);
  const [first] = await page.evaluate(() => window.reads);
  const query = new URL(first ?? "", "http://x").searchParams;
  assert.equal(new URL(first ?? "", "http://x").pathname, `/national-accounts/${ACCOUNT}/rollup`);
  assert.equal(query.get("on"), null);
  assert.ok(query.get("checks")?.split(",").includes("representation"));
  assert.ok(!query.get("checks")?.split(",").includes("commission_received"));

  assert.equal(
    await page.getByRole("list", { name: "Duplicate territory" }).textContent(),
    "Duplicate territory: Example Harbor Location with a Considerably Long Franchisee Name and Example Bayline Location each have an open deal in Example Gulf Market.",
  );
  const harbor = page.locator(".account-rollup-deal", { hasText: "Example Harbor Lease" });
  assert.equal(await harbor.locator(".account-rollup-owner").textContent(), "Dell");
  assert.match((await harbor.textContent()) ?? "", /Site selection/);
  assert.match(
    (await harbor.locator(".account-rollup-missing").textContent()) ?? "",
    /Still needed: Signed representation agreement, Tours and tour notes/,
  );
  const bayline = page.locator(".account-rollup-deal", { hasText: "Example Bayline Lease" });
  assert.equal(await bayline.locator(".account-rollup-owner").textContent(), "Joe");
  const lost = page.locator(".account-rollup-deal", { hasText: "Example Bayline Old Lease" });
  assert.match((await lost.textContent()) ?? "", /Did not move forward/);
  assert.equal(await lost.locator(".account-rollup-missing").count(), 0);
  assert.equal(await page.locator(".account-rollup-empty").textContent(), "No deals yet.");
  assert.equal(await page.locator(".account-rollup-cutoff").textContent(), cutoff("Dec 14, 2026"));
  await page.screenshot({ path: `${shots}/desktop.png`, fullPage: true });
});

test("the copied brand update holds only each location's deal states, never its files", async (t) => {
  const page = await open(t, 1280);
  await page.getByRole("button", { name: "Copy brand update" }).click();
  await page.getByRole("status").filter({ hasText: "Brand update copied." }).waitFor();
  const [draft] = await page.evaluate(() => window.copied);
  assert.ok(draft);
  assert.ok(draft.startsWith(`Example Bright Smiles Brand location update\n${cutoff("Dec 14, 2026")}\n\n`));
  assert.match(
    draft,
    /- Example Harbor Lease: Site selection\. Dell is leading it\. Still needed: Signed representation agreement, Tours and tour notes\./,
  );
  assert.match(draft, /Example Quiet Location\n- No deals yet\./);
  assert.ok(!draft.includes("Example Harbor Private Plan.pdf"));
  assert.ok(!draft.includes("Example Gulf Market"), "territory flags stay with the partners");
  await page.getByText("Preview brand update").click();
  assert.equal(await page.locator(".account-rollup-draft pre").textContent(), draft);
});

test("choosing an earlier day reads the account as it stood then", async (t) => {
  const page = await open(t, 1280);
  await page.getByLabel("Locations as of").fill("2023-06-01");
  await page.getByRole("heading", { name: "Example Bayline Location" }).waitFor();
  await page.getByText("Example Harbor Location", { exact: false }).waitFor({ state: "detached" });
  const reads = await page.evaluate(() => window.reads);
  assert.equal(new URL(reads.at(-1) ?? "", "http://x").searchParams.get("on"), "2023-06-01");
  assert.equal(await page.getByRole("list", { name: "Duplicate territory" }).count(), 0);
});

test("a copy belongs to the shown day, so a newer day still being read cannot be copied or show as copied", async (t) => {
  const page = await open(t, 1280);
  const copy = page.getByRole("button", { name: "Copy brand update" });
  await copy.click();
  await page.getByRole("status").filter({ hasText: "Brand update copied." }).waitFor();
  await page.evaluate(() => {
    window.held = new Promise((release) => {
      window.release = release;
    });
  });
  await page.getByLabel("Locations as of").fill("2023-06-01");
  assert.equal(await copy.isDisabled(), true, "the older draft is not copyable while the chosen day is read");
  assert.equal(await page.locator(".account-rollup-status").textContent(), "");
  assert.equal(await page.getByLabel("Locations as of").inputValue(), "2023-06-01");
  await page.evaluate(() => window.release());
  await page.getByRole("heading", { name: /Example Harbor Location/ }).waitFor({ state: "detached" });
  assert.equal(await copy.isEnabled(), true);
  assert.equal(
    await page.locator(".account-rollup-status").textContent(),
    "",
    "the earlier copy does not describe the new answer",
  );
  await copy.click();
  await page.getByRole("status").filter({ hasText: "Brand update copied." }).waitFor();
  const copied = await page.evaluate(() => window.copied);
  assert.equal(copied.length, 2);
  assert.ok(copied[1]?.includes(cutoff("Jun 1, 2023")));
  assert.ok(!copied[1]?.includes("Example Harbor"));
});

test("a failed read offers Try again, which reads the same day again", async (t) => {
  const page = await open(t, 1280, { failFirst: true });
  await page.getByText("Couldn't load locations.").waitFor();
  await page.getByRole("button", { name: "Try again" }).click();
  await page.getByRole("heading", { name: /Locations/ }).waitFor();
  const reads = await page.evaluate(() => window.reads);
  assert.equal(reads.length, 2);
  assert.equal(reads[0], reads[1]);
});

for (const width of [320, 390]) {
  test(`the locations fit a ${width}px phone without sideways scrolling`, async (t) => {
    const page = await open(t, width);
    await page.getByText("Preview brand update").click();
    assert.equal(await pageScrolls(page), false);
    for (const link of await page.locator(".account-rollup-deal a").all()) {
      const box = await link.boundingBox();
      assert.ok(box && box.height >= 44, `${await link.textContent()} is a ${box?.height}px tap target`);
    }
    await page.screenshot({ path: `${shots}/phone-${width}.png`, fullPage: true });
  });
}

type BoardDeal = { id: string; name: string; phase: string };
type ClosedDeal = BoardDeal & { account_client_id?: string };
const OTHER_ACCOUNT = "example-other";

function hold() {
  let release = () => {};
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { until, release };
}

async function dealsPage(
  t: TestContext,
  { width, height }: { width: number; height: number },
  answer: () => NationalAccountRollup,
  {
    deals = [],
    clock = false,
    closedDeals = [],
    accountName = today.name,
    theme,
  }: {
    deals?: (BoardDeal & { operating_state?: string })[];
    closedDeals?: ClosedDeal[];
    clock?: boolean;
    accountName?: string;
    theme?: "light" | "dark";
  } = {},
) {
  const server = await ownedFixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height },
    ...(theme ? { colorScheme: theme } : {}),
    ...(width < 760 ? { isMobile: true, hasTouch: true } : {}),
  });
  page.setDefaultTimeout(5_000);
  await page.addInitScript((theme) => {
    if (theme) localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
    window.copied = [];
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (value: string) => void window.copied.push(value) },
    });
  }, theme);
  const account = { account_client_id: ACCOUNT, account_name: accountName, account_owner: "joe" };
  const boardDeal = (deal: BoardDeal & { operating_state?: string }) => ({
    owner: "joe",
    operating_state: "active",
    account_client_id: ACCOUNT,
    market: "Example Gulf Market",
    next_step: "Send the lease comments",
    next_date: "2026-12-18",
    attention: null,
    ...deal,
  });
  const boardDeals = deals.map(boardDeal);
  const board = {
    actor: "joe",
    board_from_engine: true,
    next_deal_saves: true,
    accounts: [account, { ...account, account_client_id: OTHER_ACCOUNT, account_name: "Example Other Brand" }],
    deals: [
      ...boardDeals,
      { id: "example-other-deal", name: "Example Other Lease", phase: "Legal", account_client_id: OTHER_ACCOUNT },
    ],
  };
  const closed = { deals: closedDeals.map((deal) => ({ account_client_id: ACCOUNT, ...deal })) };
  const boardReads: Record<string, unknown>[] = [];
  const rollups: string[] = [];
  const held: { board?: Promise<void>; rollup?: Promise<void>; closed: Record<string, Promise<void>> } = {
    closed: {},
  };
  await page.route("https://**", (route) => route.abort());
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== `/api/engine/national-accounts/${ACCOUNT}/rollup`) return route.fulfill({ json: {} });
    rollups.push(url.search);
    await held.rollup;
    return route.fulfill({ json: answer() });
  });
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  const answerBoard = async (args: Record<string, unknown>) => {
    boardReads.push(args);
    if (args.include !== "closed") {
      await held.board;
      return board;
    }
    const account = String(args.account_client_id);
    const deals = closed.deals.filter((deal) => deal.account_client_id === account);
    await held.closed[account];
    return { actor: "joe", board_from_engine: true, deals: [], accounts: [], closed_deals: deals };
  };
  await page.route("**/mcp", async (route) => {
    const { name, arguments: args } = route.request().postDataJSON().params;
    const data = name === "deal-room-board" ? await answerBoard(args) : {};
    return route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(data) }] } } });
  });
  const live = Promise.withResolvers<WebSocketRoute>();
  await page.routeWebSocket(/\/api\/engine\/live(?:\?|$)/, (socket) => {
    socket.onMessage((message) => {
      if (message === "ping") socket.send("pong");
    });
    live.resolve(socket);
  });
  if (clock) await page.clock.install();
  await page.goto(`${server.origin}/deals?view=national&mode=live`);
  const socket = await live.promise;
  socket.send(JSON.stringify({ type: "hello", epoch: "synthetic", seq: 0 }));
  let seq = 0;
  const notice = (id: string, topic = "deal") =>
    socket.send(JSON.stringify({ type: "notice", topic, id, seq: ++seq, version: seq + 1, deal_id: id }));
  const openAccount = () => page.getByRole("button", { name: new RegExp(accountName) }).click();
  const locations = page.getByRole("button", { name: "Locations", exact: true });
  const openLocations = async () => {
    await openAccount();
    await locations.click();
  };
  return {
    page,
    addDeal: (deal: BoardDeal) => board.deals.push(boardDeal(deal)),
    board,
    closed,
    boardReads,
    notice,
    rollups,
    held,
    openAccount,
    openLocations,
    locations,
    rollup: page.locator("#accountRollup"),
  };
}

for (const [width, height, theme] of [
  [390, 844, "light"],
  [390, 844, "dark"],
  [1440, 900, "light"],
  [1440, 900, "dark"],
] as const) {
  test(`the account switches between deals and Locations at ${width}px in ${theme} mode`, async (t) => {
    const closedDeal = { id: "example-closed", name: "Example Completed Lease", phase: "Closed" };
    const openDeal = { id: "example-legal", name: "Example Legal Lease", phase: "Legal" };
    const { page, rollups, openAccount, rollup, locations } = await dealsPage(t, { width, height }, () => today, {
      deals: [openDeal],
      closedDeals: [closedDeal],
      theme,
    });
    const open = page.getByRole("button", { name: "Open deals", exact: true });
    const closed = page.getByRole("button", { name: "Closed deals", exact: true });
    const style = (tab: Locator) =>
      tab.evaluate((button) => {
        const { backgroundColor, color, boxShadow, fontWeight } = getComputedStyle(button);
        return { backgroundColor, color, boxShadow, fontWeight };
      });
    const assertSelected = async (selected: Locator) => {
      await selected.blur();
      await page.mouse.move(0, 0);
      await animationsSettled(page);
      assert.equal(await selected.getAttribute("aria-pressed"), "true");
      const active = await style(selected);
      for (const tab of [open, closed, locations].filter((tab) => tab !== selected)) {
        assert.equal(await tab.getAttribute("aria-pressed"), "false");
        const inactive = await style(tab);
        assert.equal(inactive.backgroundColor, "rgba(0, 0, 0, 0)", "unselected tabs have no fill");
        assert.notEqual(active.backgroundColor, inactive.backgroundColor, "the selected tab has a distinct fill");
        assert.notEqual(active.color, inactive.color, "the selected tab has a distinct text color");
        if (width === 1440) {
          assert.notEqual(active.boxShadow, "none", "the selected desktop tab has a ring");
          assert.equal(inactive.boxShadow, "none", "unselected desktop tabs have no ring");
        } else {
          assert.ok(
            Number(active.fontWeight) > Number(inactive.fontWeight),
            "the selected phone tab has stronger text",
          );
        }
      }
    };
    const board = page.locator("#accountKanban");
    await openAccount();
    await board.getByRole("button", { name: openDeal.name, exact: true }).waitFor();
    assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
    await assertSelected(open);
    assert.match((await open.textContent()) ?? "", /Open deals\s+1/);
    assert.equal(await rollup.isHidden(), true);
    assert.equal(await rollup.locator(".account-rollup").count(), 0);
    assert.deepEqual(rollups, []);
    assert.equal(await pageScrolls(page), false);
    const search = page.getByRole("searchbox", { name: "Search deals", exact: true });
    await search.fill("Example Other Lease");
    await page.getByText("No deals match", { exact: false }).waitFor();
    await search.clear();
    await board.getByRole("button", { name: openDeal.name, exact: true }).waitFor();

    await closed.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("region", { name: "Closed deals", exact: true }).getByText(closedDeal.name).waitFor();
    await assertSelected(closed);
    assert.match((await closed.textContent()) ?? "", /Closed deals\s+1/);
    assert.equal(await board.isHidden(), true);
    assert.equal(await rollup.isHidden(), true);
    await page.reload();
    await page.getByRole("region", { name: "Closed deals", exact: true }).getByText(closedDeal.name).waitFor();

    await locations.click();
    await rollup.getByRole("list", { name: "Duplicate territory" }).waitFor();
    await assertSelected(locations);
    assert.equal(await board.isHidden(), true);
    assert.equal(await rollup.locator(".account-rollup-owner").first().textContent(), "Dell");
    assert.ok(await rollup.getByLabel("Locations as of").isVisible());
    assert.ok(await rollup.getByRole("button", { name: "Copy brand update" }).isEnabled());
    assert.equal(rollups.length, 1);
    assert.equal(await pageScrolls(page), false);
    await page.screenshot({ path: `${shots}/deals-page-${width}-${theme}.png` });
    await page.reload();
    await rollup.getByRole("button", { name: "Copy brand update" }).waitFor();
    await open.click();
    await board.getByRole("button", { name: openDeal.name, exact: true }).waitFor();
    await rollup.getByRole("button", { name: "Copy brand update" }).waitFor({ state: "detached" });
    await assertSelected(open);
  });
}

test("a refreshed board and a reopened account copy the locations the engine holds now", async (t) => {
  let answer = today;
  const { page, openLocations, rollup } = await dealsPage(t, { width: 1440, height: 900 }, () => answer);
  const [harbor, bayline, quiet] = today.locations;
  assert.ok(harbor && bayline && quiet);
  await openLocations();
  await rollup.getByRole("heading", { name: harbor.name }).waitFor();

  answer = { ...today, locations: [bayline, quiet], territory_overlaps: [] };
  await page.locator("#nationalRefresh").click();
  await rollup.getByRole("heading", { name: harbor.name }).waitFor({ state: "detached" });
  await rollup.getByRole("button", { name: "Copy brand update" }).click();
  await rollup.getByRole("status").filter({ hasText: "Brand update copied." }).waitFor();

  answer = { ...today, locations: [bayline], territory_overlaps: [] };
  await page.locator("#accountBack").click();
  await rollup.waitFor({ state: "hidden" });
  await openLocations();
  await rollup.getByRole("heading", { name: quiet.name }).waitFor({ state: "detached" });
  await rollup.getByRole("button", { name: "Copy brand update" }).click();
  await rollup.getByRole("status").filter({ hasText: "Brand update copied." }).waitFor();

  const [afterTransfer, afterReopen] = await page.evaluate(() => window.copied);
  assert.ok(
    afterTransfer?.includes(quiet.name) && !afterTransfer.includes(harbor.name),
    "the transfer leaves the copy",
  );
  assert.ok(afterReopen?.includes(bayline.name) && !afterReopen.includes(quiet.name), "the removal leaves the copy");
});

test("a board refreshed while Locations as of has focus updates the copy once focus leaves", async (t) => {
  let answer = today;
  const { page, openLocations, rollup, notice } = await dealsPage(t, { width: 1440, height: 900 }, () => answer);
  const [harbor, bayline, quiet] = today.locations;
  assert.ok(harbor && bayline && quiet);
  await openLocations();
  await rollup.getByRole("heading", { name: harbor.name }).waitFor();

  answer = { ...today, locations: [bayline, quiet], territory_overlaps: [] };
  const day = rollup.getByLabel("Locations as of");
  await day.focus();
  notice("example-legal");
  await rollup.getByRole("heading", { name: harbor.name }).waitFor({ state: "detached" });
  assert.equal(await day.evaluate((input) => input === document.activeElement), true, "the date keeps its focus");
  await rollup.getByRole("button", { name: "Copy brand update" }).click();
  await rollup.getByRole("status").filter({ hasText: "Brand update copied." }).waitFor();
  const [draft] = await page.evaluate(() => window.copied);
  assert.ok(draft?.includes(quiet.name) && !draft.includes(harbor.name), "the live board's roster is copied");
});

const openBoardReads = (reads: Record<string, unknown>[]) => reads.filter((args) => args.include !== "closed");
const closedReads = (reads: Record<string, unknown>[]) => reads.filter((args) => args.include === "closed");

test("the board reads only open national-account deals until an account asks for its closed deals", async (t) => {
  const { page, boardReads, held, openAccount } = await dealsPage(t, { width: 1440, height: 900 }, () => today, {
    closedDeals: [{ id: "example-closed", name: "Example Completed Lease", phase: "Closed" }],
  });
  await page.getByRole("button", { name: /Example Other Brand/ }).waitFor();
  assert.deepEqual(boardReads, [{ workspace: "national_account", include: "open", defer_timeline: true }]);

  await openAccount();
  await expectText(page.getByRole("button", { name: "Open deals", exact: true }), /Open deals\s+0/);
  const closed = page.getByRole("button", { name: "Closed deals", exact: true });
  assert.equal((await closed.textContent())?.trim(), "Closed deals", "no closed count before the tab is chosen");
  assert.deepEqual(closedReads(boardReads), []);
  await closed.click();
  await expectText(closed, /Closed deals\s+1/);
  assert.deepEqual(closedReads(boardReads), [
    { workspace: "national_account", account_client_id: ACCOUNT, include: "closed" },
  ]);
  assert.equal(openBoardReads(boardReads).length, 1, "opening an account does not reread the board");

  const otherRead = hold();
  held.closed[OTHER_ACCOUNT] = otherRead.until;
  await page.locator("#accountBack").click();
  await page.getByRole("button", { name: /Example Other Brand/ }).click();
  await closed.click();
  const closedList = page.getByRole("region", { name: "Closed deals", exact: true });
  await expectText(closedList.locator("#closedCount"), /^Loading closed deals\.$/);
  otherRead.release();
  await expectText(closedList.locator("#closedCount"), /^0 closed deals$/);
});

test("switching accounts shows only the open account's closed deals, even when an earlier read answers last", async (t) => {
  const { page, held, openAccount } = await dealsPage(t, { width: 1440, height: 900 }, () => today, {
    closedDeals: [
      { id: "example-closed", name: "Example Completed Lease", phase: "Closed" },
      {
        id: "example-other-closed",
        name: "Example Other Completed Lease",
        phase: "Closed",
        account_client_id: OTHER_ACCOUNT,
      },
    ],
  });
  const closedList = page.getByRole("region", { name: "Closed deals", exact: true });
  const firstRead = hold();
  held.closed[ACCOUNT] = firstRead.until;
  await openAccount();
  await page.getByRole("button", { name: "Closed deals", exact: true }).click();
  await expectText(closedList.locator("#closedCount"), /^Loading closed deals\.$/);
  await page.locator("#accountBack").click();
  await page.getByRole("button", { name: /Example Other Brand/ }).click();
  await page.getByRole("button", { name: "Closed deals", exact: true }).click();
  await closedList.getByText("Example Other Completed Lease").waitFor();

  const stale = page.waitForResponse((response) => response.url().endsWith("/mcp"));
  firstRead.release();
  await stale;
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
  assert.ok(await closedList.getByText("Example Other Completed Lease").isVisible(), "the open account keeps its rows");
  assert.equal(await closedList.getByText("Example Completed Lease", { exact: true }).count(), 0);
  await expectText(page.getByRole("button", { name: "Closed deals", exact: true }), /Closed deals\s+1/);
});

test("closed deals that answer after the partner leaves the account never count for the next account", async (t) => {
  const { page, held, openAccount } = await dealsPage(t, { width: 1440, height: 900 }, () => today, {
    closedDeals: [{ id: "example-closed", name: "Example Completed Lease", phase: "Closed" }],
  });
  const firstRead = hold();
  held.closed[ACCOUNT] = firstRead.until;
  await openAccount();
  const closed = page.getByRole("button", { name: "Closed deals", exact: true });
  await closed.click();
  await expectText(page.locator("#closedCount"), /^Loading closed deals\.$/);
  await page.locator("#accountBack").click();
  await page.getByRole("button", { name: /Example Other Brand/ }).click();
  await expectText(page.getByRole("button", { name: "Open deals", exact: true }), /Open deals\s+1/);

  const stale = page.waitForResponse((response) => response.url().endsWith("/mcp"));
  firstRead.release();
  await stale;
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
  assert.equal((await closed.textContent())?.trim(), "Closed deals", "the earlier account's answer is not counted");
});

test("closed deals read on an earlier visit never count when the partner returns to the account", async (t) => {
  const { page, addDeal, boardReads, held, notice, openAccount } = await dealsPage(
    t,
    { width: 1440, height: 900 },
    () => today,
  );
  const firstRead = hold();
  held.closed[ACCOUNT] = firstRead.until;
  await openAccount();
  const closed = page.getByRole("button", { name: "Closed deals", exact: true });
  const open = page.getByRole("button", { name: "Open deals", exact: true });
  await closed.click();
  await expectText(page.locator("#closedCount"), /^Loading closed deals\.$/);
  await page.locator("#accountBack").click();
  await page.getByRole("button", { name: /Example Other Brand/ }).click();
  await expectText(open, /Open deals\s+1/);
  await page.locator("#accountBack").click();
  await openAccount();
  await expectText(open, /Open deals\s+0/);

  const stale = page.waitForResponse((response) => response.url().endsWith("/mcp"));
  firstRead.release();
  await stale;
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
  assert.equal((await closed.textContent())?.trim(), "Closed deals", "the earlier visit's answer is not counted");

  addDeal({ id: "example-second", name: "Example Second Lease", phase: "Legal" });
  notice("example-second");
  await expectText(open, /Open deals\s+1/);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
  assert.equal(
    closedReads(boardReads).length,
    1,
    "a refreshed board does not read closed deals the tab never asked for",
  );
  assert.equal((await closed.textContent())?.trim(), "Closed deals");
});

test("in live mode a minute passes without a board poll, and a live notice rereads the board and the closed count", async (t) => {
  const { page, addDeal, closed, boardReads, notice, openAccount } = await dealsPage(
    t,
    { width: 1440, height: 900 },
    () => today,
    {
      deals: [{ id: "example-legal", name: "Example Legal Lease", phase: "Legal" }],
      closedDeals: [{ id: "example-closed", name: "Example Completed Lease", phase: "Closed" }],
      clock: true,
    },
  );
  await openAccount();
  await page.getByRole("button", { name: "Closed deals", exact: true }).click();
  const closedList = page.getByRole("region", { name: "Closed deals", exact: true });
  await closedList.getByText("Example Completed Lease").waitFor();
  const readsBefore = openBoardReads(boardReads).length;

  addDeal({ id: "example-second", name: "Example Second Lease", phase: "Legal" });
  closed.deals.push({
    id: "example-new-closed",
    name: "Example Newly Closed Lease",
    phase: "Closed",
    account_client_id: ACCOUNT,
  });
  await page.clock.fastForward("01:05");
  await page.getByRole("button", { name: "Open deals", exact: true }).click();
  notice("example-second");
  await expectText(page.getByRole("button", { name: "Closed deals", exact: true }), /Closed deals\s+2/);
  await expectText(page.getByRole("button", { name: "Open deals", exact: true }), /Open deals\s+2/);
  assert.equal(openBoardReads(boardReads).length, readsBefore + 1, "only the live notice reads the board");
});

test("a deal that closes while the account's closed deals are still being read shows once the read settles", async (t) => {
  const { page, board, closed, boardReads, held, notice, openAccount } = await dealsPage(
    t,
    { width: 1440, height: 900 },
    () => today,
    { deals: [{ id: "example-legal", name: "Example Legal Lease", phase: "Legal" }] },
  );
  const firstRead = hold();
  held.closed[ACCOUNT] = firstRead.until;
  await openAccount();
  await page.getByRole("button", { name: "Closed deals", exact: true }).click();
  const closedList = page.getByRole("region", { name: "Closed deals", exact: true });
  await expectText(closedList.locator("#closedCount"), /^Loading closed deals\.$/);

  board.deals.shift();
  closed.deals.push({ id: "example-legal", name: "Example Legal Lease", phase: "Closed", account_client_id: ACCOUNT });
  notice("example-legal");
  await expectText(page.getByRole("button", { name: "Open deals", exact: true }), /Open deals\s+0/);
  firstRead.release();
  await closedList.getByText("Example Legal Lease").waitFor();
  await expectText(page.getByRole("button", { name: "Closed deals", exact: true }), /Closed deals\s+1/);
  assert.equal(closedReads(boardReads).length, 2, "the closed deals are read again after the held read");
});

test("a deal that closes after the partner returns to Open deals during the closed read still counts", async (t) => {
  const { page, board, closed, boardReads, held, notice, openAccount } = await dealsPage(
    t,
    { width: 1440, height: 900 },
    () => today,
    { deals: [{ id: "example-legal", name: "Example Legal Lease", phase: "Legal" }] },
  );
  const firstRead = hold();
  held.closed[ACCOUNT] = firstRead.until;
  await openAccount();
  const closedTab = page.getByRole("button", { name: "Closed deals", exact: true });
  const openTab = page.getByRole("button", { name: "Open deals", exact: true });
  await closedTab.click();
  await expectText(page.locator("#closedCount"), /^Loading closed deals\.$/);
  await openTab.click();

  board.deals.shift();
  closed.deals.push({ id: "example-legal", name: "Example Legal Lease", phase: "Closed", account_client_id: ACCOUNT });
  notice("example-legal");
  await expectText(openTab, /Open deals\s+0/);
  firstRead.release();
  await expectText(closedTab, /Closed deals\s+1/);
  assert.equal(closedReads(boardReads).length, 2, "the closed deals are read again after the held read");
});

test("an account owner changed by the other partner shows without a deal notice", async (t) => {
  const { page, board, boardReads, notice, openAccount } = await dealsPage(
    t,
    { width: 1440, height: 900 },
    () => today,
  );
  await openAccount();
  const owner = page.locator("#ownerButton");
  await expectText(owner, /^Owned by Joe$/);
  const readsBefore = openBoardReads(boardReads).length;
  const [account] = board.accounts;
  assert.ok(account);
  account.account_owner = "dell";
  notice(ACCOUNT, "national_account_owner");
  await expectText(owner, /^Owned by Dell$/);
  assert.equal(openBoardReads(boardReads).length, readsBefore + 1);
});

async function expectText(locator: Locator, pattern: RegExp) {
  await locator.filter({ hasText: pattern }).waitFor();
}

test("Copy waits from Refresh until the refreshed board's locations arrive", async (t) => {
  let answer = today;
  const { page, openLocations, rollup, held } = await dealsPage(t, { width: 1440, height: 900 }, () => answer);
  const [harbor, bayline, quiet] = today.locations;
  assert.ok(harbor && bayline && quiet);
  await openLocations();
  await rollup.getByRole("heading", { name: harbor.name }).waitFor();
  const copy = rollup.getByRole("button", { name: "Copy brand update" });
  const status = rollup.locator(".account-rollup-status");
  await copy.click();
  await rollup.getByRole("status").filter({ hasText: "Brand update copied." }).waitFor();

  answer = { ...today, locations: [bayline, quiet], territory_overlaps: [] };
  const board = hold();
  held.board = board.until;
  await page.locator("#nationalRefresh").click();
  await rollup.locator("button:disabled", { hasText: "Copy brand update" }).waitFor();
  assert.equal(await status.textContent(), "", "the earlier copy is not shown while the board is read");

  const locations = hold();
  held.rollup = locations.until;
  const reread = page.waitForRequest((request) => request.url().includes("/rollup"));
  board.release();
  await reread;
  assert.equal(await copy.isDisabled(), true, "the refreshed board's locations are still being read");
  assert.equal(await status.textContent(), "");
  assert.ok(await rollup.getByRole("heading", { name: harbor.name }).isVisible());

  locations.release();
  await rollup.getByRole("heading", { name: harbor.name }).waitFor({ state: "detached" });
  assert.equal(await copy.isEnabled(), true);
  assert.equal(await status.textContent(), "");
  await copy.click();
  await rollup.getByRole("status").filter({ hasText: "Brand update copied." }).waitFor();
  const [, draft] = await page.evaluate(() => window.copied);
  assert.ok(draft?.includes(quiet.name) && !draft.includes(harbor.name), "the refreshed roster is copied");
});

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
]) {
  test(`the account board fills ${viewport.width}×${viewport.height} and scrolls each lane`, async (t) => {
    const deals = Array.from({ length: 18 }, (_, index) => ({
      id: `example-legal-${index}`,
      name: `Example Legal Lease ${index + 1}`,
      phase: "Legal",
      next_date: "2020-01-02",
    }));
    const { page, openAccount } = await dealsPage(t, viewport, () => today, { deals });
    await openAccount();
    const board = page.locator("#accountKanban");
    await board.getByRole("button", { name: "Example Legal Lease 1", exact: true }).waitFor();
    const box = await board.boundingBox();
    assert.ok(box && box.height > viewport.height - 200, `the board is ${box?.height}px tall`);
    assert.ok(box.y + box.height <= viewport.height && box.y + box.height >= viewport.height - 55);
    const lane = board.locator('[data-column="legal"]');
    const scroll = await lane.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
      const main = document.querySelector("#appMainSlot");
      return {
        lane: node.scrollTop,
        main: main ? main.scrollHeight - main.clientHeight : -1,
        height: document.documentElement.scrollHeight - innerHeight,
        width: document.documentElement.scrollWidth - innerWidth,
      };
    });
    assert.ok(scroll.lane > 0, "the crowded lane scrolls");
    assert.equal(scroll.main, 0);
    assert.equal(scroll.height, 0);
    assert.equal(scroll.width, 0);
    for (const name of ["All national accounts", "+ Add market deal", "Owned by Joe"]) {
      assert.ok(await page.getByRole("button", { name, exact: true }).isVisible());
    }
    assert.ok(await page.getByRole("link", { name: "Monday review" }).isVisible());
    assert.ok(await page.getByRole("searchbox", { name: "Search deals", exact: true }).isVisible());
    assert.ok(await page.getByLabel("Deal filter", { exact: true }).isVisible());
    for (const slot of ["#appToolsSlot", "#appTabsSlot"]) {
      const overflow = await page.locator(slot).evaluate((node) => node.scrollWidth - node.clientWidth);
      assert.equal(overflow, 0, `${slot} fits at ${viewport.width}px`);
    }
  });
}

test("at 1280 by 640 with three parked deals and a two-line account name, Locations stays reachable", async (t) => {
  const parkedDeals = [
    { id: "parked-1", name: "Example Parked North", phase: "Legal", operating_state: "parked" },
    { id: "parked-2", name: "Example Parked Central", phase: "Legal", operating_state: "parked" },
    { id: "parked-3", name: "Example Parked South", phase: "Legal", operating_state: "parked" },
  ];
  const { page, openAccount, locations, rollup } = await dealsPage(t, { width: 1280, height: 640 }, () => today, {
    deals: parkedDeals,
    accountName: "Example Multi-Market Dental Partners Group",
  });
  await openAccount();
  await page.getByLabel("Deal filter", { exact: true }).selectOption("parked");
  await page.locator("#accountKanban .account-deal-card").nth(2).waitFor();
  await locations.click();
  await rollup.getByRole("button", { name: "Copy brand update" }).waitFor();
  assert.equal(await pageScrolls(page), false, "the page itself does not scroll");
  const box = await rollup.boundingBox();
  assert.ok(box && box.height >= 150, `Locations keeps ${box?.height}px of usable height`);
  const copy = rollup.getByRole("button", { name: "Copy brand update" });
  await copy.scrollIntoViewIfNeeded();
  await copy.click();
  await rollup.getByRole("status").filter({ hasText: "Brand update copied." }).waitFor();
});

test("the demo board keeps Locations hidden and never reads the engine rollup", async (t) => {
  const server = await ownedFixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const rollups: string[] = [];
  await page.route("**/api/**", (route) => {
    if (route.request().url().includes("/rollup")) rollups.push(route.request().url());
    return route.fulfill({ json: {} });
  });
  await page.goto(`${server.origin}/deals?view=national&mode=fixture`);
  await page.locator(".account-card").first().click();
  await page.locator("#accountKanban").waitFor({ state: "visible" });
  assert.equal(await page.locator("#accountRollup").getAttribute("hidden"), "");
  assert.deepEqual(rollups, []);
});
