import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import type { Page } from "playwright";
import type { NationalAccountRollup } from "../../shared/national-accounts.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium, componentDocument } from "./browser-harness.mjs";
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
    accountName = today.name,
  }: { deals?: (BoardDeal & { operating_state?: string })[]; clock?: boolean; accountName?: string } = {},
) {
  const server = await ownedFixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height } });
  await page.addInitScript(() => {
    window.copied = [];
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (value: string) => void window.copied.push(value) },
    });
  });
  const account = { account_client_id: ACCOUNT, account_name: accountName, account_owner: "joe" };
  const boardDeals = deals.map((deal) => ({
    owner: "joe",
    operating_state: "active",
    account_client_id: ACCOUNT,
    market: "Example Gulf Market",
    next_step: "Send the lease comments",
    next_date: "2026-12-18",
    attention: null,
    ...deal,
  }));
  const board = { actor: "joe", board_from_engine: true, accounts: [account], deals: boardDeals, closed_deals: [] };
  const rollups: string[] = [];
  const held: { board?: Promise<void>; rollup?: Promise<void> } = {};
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
  await page.route("**/mcp", async (route) => {
    const { name } = route.request().postDataJSON().params;
    if (name === "deal-room-board") await held.board;
    const data = name === "deal-room-board" ? board : {};
    return route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(data) }] } } });
  });
  if (clock) await page.clock.install();
  await page.goto(`${server.origin}/deals?view=national&mode=live`);
  const openAccount = () => page.getByRole("button", { name: new RegExp(accountName) }).click();
  return { page, rollups, held, openAccount, rollup: page.locator("#accountRollup") };
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
]) {
  test(`the Deals page account view reads its locations from the engine at ${viewport.width}px`, async (t) => {
    const { page, rollups, openAccount, rollup } = await dealsPage(t, viewport, () => today);
    assert.equal(await rollup.isHidden(), true);
    await openAccount();
    await rollup.getByRole("list", { name: "Duplicate territory" }).waitFor();
    assert.equal(await rollup.locator(".account-rollup-owner").first().textContent(), "Dell");
    assert.equal(rollups.length, 1, "one read per opened account, not one per board render");
    assert.equal(await pageScrolls(page), false);
    await page.screenshot({ path: `${shots}/deals-page-${viewport.width}.png` });
    await page.getByRole("searchbox", { name: "Search deals" }).fill("Example");
    await rollup.waitFor({ state: "hidden" });
    await page.getByRole("searchbox", { name: "Search deals" }).fill("");
    await rollup.getByRole("list", { name: "Duplicate territory" }).waitFor();
    await page.locator("#accountBack").click();
    await rollup.waitFor({ state: "hidden" });
  });
}

test("a refreshed board and a reopened account copy the locations the engine holds now", async (t) => {
  let answer = today;
  const { page, openAccount, rollup } = await dealsPage(t, { width: 1440, height: 900 }, () => answer);
  const [harbor, bayline, quiet] = today.locations;
  assert.ok(harbor && bayline && quiet);
  await openAccount();
  await rollup.getByRole("heading", { name: harbor.name }).waitFor();

  answer = { ...today, locations: [bayline, quiet], territory_overlaps: [] };
  await page.locator("#nationalRefresh").click();
  await rollup.getByRole("heading", { name: harbor.name }).waitFor({ state: "detached" });
  await rollup.getByRole("button", { name: "Copy brand update" }).click();
  await rollup.getByRole("status").filter({ hasText: "Brand update copied." }).waitFor();

  answer = { ...today, locations: [bayline], territory_overlaps: [] };
  await page.locator("#accountBack").click();
  await rollup.waitFor({ state: "hidden" });
  await openAccount();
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
  const { page, openAccount, rollup } = await dealsPage(t, { width: 1440, height: 900 }, () => answer, { clock: true });
  const [harbor, bayline, quiet] = today.locations;
  assert.ok(harbor && bayline && quiet);
  await openAccount();
  await rollup.getByRole("heading", { name: harbor.name }).waitFor();

  answer = { ...today, locations: [bayline, quiet], territory_overlaps: [] };
  const day = rollup.getByLabel("Locations as of");
  await day.focus();
  await page.clock.fastForward("01:05");
  await rollup.getByRole("heading", { name: harbor.name }).waitFor({ state: "detached" });
  assert.equal(await day.evaluate((input) => input === document.activeElement), true, "the date keeps its focus");
  await rollup.getByRole("button", { name: "Copy brand update" }).click();
  await rollup.getByRole("status").filter({ hasText: "Brand update copied." }).waitFor();
  const [draft] = await page.evaluate(() => window.copied);
  assert.ok(draft?.includes(quiet.name) && !draft.includes(harbor.name), "the periodic board's roster is copied");
});

test("Copy waits from Refresh until the refreshed board's locations arrive", async (t) => {
  let answer = today;
  const { page, openAccount, rollup, held } = await dealsPage(t, { width: 1440, height: 900 }, () => answer);
  const [harbor, bayline, quiet] = today.locations;
  assert.ok(harbor && bayline && quiet);
  await openAccount();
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

test("at 1440 by 900 an account with 12 locations keeps its open deal card visible on the phase board", async (t) => {
  const [harbor] = today.locations;
  assert.ok(harbor);
  const twelve = {
    ...today,
    locations: Array.from({ length: 12 }, (_, i) => ({
      ...harbor,
      location_id: `l${i}`,
      name: `Example Location ${i + 1}`,
    })),
    territory_overlaps: [],
  };
  const deal = { id: "example-legal", name: "Example Legal Lease", phase: "Legal" };
  const { page, openAccount, rollup } = await dealsPage(t, { width: 1440, height: 900 }, () => twelve, {
    deals: [deal],
  });
  await openAccount();
  await rollup.getByRole("heading", { name: "Example Location 12" }).waitFor({ state: "attached" });
  const card = page.locator("#accountKanban .account-deal-card", { hasText: deal.name });
  const box = await card.boundingBox();
  const board = await page.locator("#accountKanban").evaluate((node) => node.getBoundingClientRect());
  await page.screenshot({ path: `${shots}/deals-page-twelve-locations.png` });
  assert.ok(box && box.height > 0, `the deal card has ${box?.height}px of height`);
  assert.ok(box.y >= board.top && box.y + box.height <= board.bottom, "the deal card sits inside the phase board");
  assert.ok(box.y + box.height <= 900, "the deal card is on screen");
  assert.equal(await card.isVisible(), true);
  await rollup.getByRole("heading", { name: "Example Location 12" }).scrollIntoViewIfNeeded();
  const locations = await rollup.boundingBox();
  assert.ok(locations && locations.height >= 200, `Locations keeps ${locations?.height}px to scroll through`);
});

test("at 1280 by 640 with three parked deals and a two-line account name, Locations stays reachable", async (t) => {
  const parkedDeals = [
    { id: "parked-1", name: "Example Parked North", phase: "Legal", operating_state: "parked" },
    { id: "parked-2", name: "Example Parked Central", phase: "Legal", operating_state: "parked" },
    { id: "parked-3", name: "Example Parked South", phase: "Legal", operating_state: "parked" },
  ];
  const { page, openAccount, rollup } = await dealsPage(t, { width: 1280, height: 640 }, () => today, {
    deals: parkedDeals,
    accountName: "Example Multi-Market Dental Partners Group",
  });
  await openAccount();
  await page.getByLabel("Deal filter", { exact: true }).selectOption("parked");
  await page.locator("#accountKanban .account-deal-card").nth(2).waitFor();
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
