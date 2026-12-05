import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Locator, Page } from "playwright";
import type { PartnerView } from "../src/ui/marketing-view.ts";
import { chromium } from "./browser-harness.mjs";
import { ownedServer } from "./fixture-probe.ts";

const accountsPath = "/api/engine/marketing/accounts";
const id = (sequence: number) => `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
const ownerA = { id: id(91), slug: "partner_a", name: "Example Partner A", kind: "person" } as const;
const ownerB = { id: id(92), slug: "partner_b", name: "Example Partner B", kind: "person" } as const;
const company = { id: id(94), slug: null, name: "Example Company", kind: "company" } as const;
const partners = [ownerA, ownerB, company].map((owner) => ({ ...owner, is_self: owner.id === ownerA.id }));

const cutover = "2027-01-05T00:15:00+00:00";
const renewBy = "2027-02-23T00:15:00+00:00";
const now = new Date("2027-02-15T15:00:00Z");
const week = "2027-02-15";
const disconnected = {
  state: "not_connected",
  signed_in_at: null,
  expires_at: null,
  signed_in_by: null,
  scopes: [],
} as const;
const linkedin = {
  id: id(101),
  platform: "linkedin",
  handle: "example-partner-a",
  owner: ownerA,
  publisher: { direct_from: cutover },
  connection: {
    state: "connected",
    signed_in_at: "2026-12-28T16:00:00+00:00",
    expires_at: "2027-02-26T16:00:00+00:00",
    signed_in_by: { slug: ownerA.slug, name: ownerA.name },
    scopes: ["openid", "profile", "w_member_social"],
  },
  can_connect: true,
} as const;
const other = {
  ...linkedin,
  id: id(102),
  handle: "example-partner-b",
  owner: ownerB,
  publisher: { direct_from: null },
  connection: disconnected,
  can_connect: false,
} as const;
const facebook = {
  ...linkedin,
  id: id(104),
  platform: "facebook",
  handle: "example-company",
  owner: company,
  publisher: { direct_from: null },
  connection: disconnected,
} as const;
const instagram = {
  ...linkedin,
  id: id(103),
  platform: "instagram",
  handle: "example-office-photos",
  owner: company,
  publisher: { direct_from: renewBy },
  connection: {
    state: "expiring",
    signed_in_at: linkedin.connection.signed_in_at,
    expires_at: renewBy,
    signed_in_by: { slug: ownerB.slug, name: ownerB.name },
    scopes: ["instagram_basic", "instagram_content_publish"],
  },
} as const;
const x = {
  ...linkedin,
  id: id(105),
  platform: "x",
  handle: "example-a-x",
  connection: {
    ...linkedin.connection,
    state: "expired",
    expires_at: "2027-02-14T15:00:00+00:00",
    scopes: ["tweet.read", "tweet.write", "users.read", "offline.access"],
  },
} as const;
const accounts = [linkedin, other, facebook, instagram, x];
type Account = (typeof accounts)[number];
type AccountsModel = {
  accountsFor(input: { accounts: Account[]; view: PartnerView }): Account[];
  connectionBadge(input: { connection: Account["connection"]; now: Date }): { tone: string; label: string };
  publisherLine(input: { direct_from: string | null; now: Date }): string;
  signInNotice(value: string | null): string | null;
};

test("Accounts helpers preserve view order and show Central dates and sign-in notices", async () => {
  const modelUrl = new URL("../src/ui/marketing-accounts-model.ts", import.meta.url);
  // The drawn signatures let TypeScript check the calls before the model module exists.
  const { accountsFor, connectionBadge, publisherLine, signInNotice } = (await import(modelUrl.href)) as AccountsModel;

  assert.deepEqual(accountsFor({ accounts: [...accounts], view: { kind: "mine", canonical: null } }), [
    linkedin,
    facebook,
    instagram,
    x,
  ]);
  assert.deepEqual(accountsFor({ accounts: [...accounts], view: { kind: "all", canonical: "all" } }), accounts);
  assert.deepEqual(
    accountsFor({ accounts: [...accounts], view: { kind: "owner", id: ownerB.id, canonical: ownerB.slug } }),
    [other],
  );
  assert.deepEqual(
    accountsFor({ accounts: [...accounts], view: { kind: "owner", id: company.id, canonical: company.id } }),
    [facebook, instagram],
  );

  assert.deepEqual(connectionBadge({ connection: linkedin.connection, now }), { tone: "ok", label: "Connected" });
  assert.deepEqual(connectionBadge({ connection: instagram.connection, now }), {
    tone: "warn",
    label: "Sign in again by Mon Feb 22",
  });
  assert.deepEqual(connectionBadge({ connection: x.connection, now }), { tone: "danger", label: "Sign-in expired" });
  assert.deepEqual(connectionBadge({ connection: disconnected, now }), { tone: "quiet", label: "Not connected" });

  assert.equal(publisherLine({ direct_from: null, now }), "Posts through Blotato");
  assert.equal(
    publisherLine({ direct_from: cutover, now: new Date("2027-01-05T00:14:59Z") }),
    "Blotato until Mon Jan 4, then posts directly",
  );
  for (const instant of [new Date(cutover), now]) {
    assert.equal(publisherLine({ direct_from: cutover, now: instant }), "Posts directly since Mon Jan 4");
  }

  assert.equal(signInNotice("connected"), "Account connected.");
  assert.equal(signInNotice("cancelled"), "Sign-in cancelled. Nothing changed.");
  assert.equal(signInNotice("failed"), "The sign-in did not finish. Try again.");
  assert.equal(
    signInNotice("missing_permission"),
    "Posting permission was not granted. Connect again and allow posting.",
  );
  assert.equal(
    signInNotice("wrong_account"),
    "That sign-in belongs to a different profile or Page. Sign in as the account shown here.",
  );
  assert.equal(signInNotice("unknown"), null);
  assert.equal(signInNotice(null), null);
});

const failedReasons = [
  ["needs_sign_in", "Failed: the account needed a new sign-in"],
  ["delivery_unconfirmed", "Failed: we could not confirm it went out. Check the platform before posting again."],
  ["brand_firewall", "Failed: it crossed the brand firewall"],
  ["media_not_ready", "Failed: the video was still processing"],
  ["media_refused", "Failed: the platform refused the media"],
  ["x_refused_403", "Failed: X refused it"],
] as const;
const failedPosts = failedReasons.map(([reason], index) => {
  const account =
    reason === "brand_firewall" || reason === "x_refused_403" ? x : reason.startsWith("media_") ? instagram : linkedin;
  return {
    id: id(150 + index),
    social_account_id: account.id,
    account_handle: account.handle,
    owner: account.owner,
    platform: account.platform,
    format: reason.startsWith("media_") ? "video" : "text",
    scheduled_at: `${week}T14:00:00Z`,
    published_at: null,
    status: "failed",
    reason,
    approval_mode: "auto_window",
    approval_reasons: [],
    rotation_override_note: null,
    external_publisher: null,
    can_review: true,
    text: { version: 1, body: `Example failed post ${index + 1}` },
    media: [],
    template: null,
    idea: null,
    quality_checks: [],
  };
});

async function openMarketing(
  t: TestContext,
  {
    query = "",
    width = 1280,
    theme = "light",
    recordHistory = false,
  }: { query?: string; width?: number; theme?: "light" | "dark"; recordHistory?: boolean } = {},
) {
  const server = await ownedServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(4500);
  await page.clock.setFixedTime(now);
  await page.addInitScript((theme) => {
    if (window.top !== window) return;
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
  }, theme);
  if (recordHistory) {
    await page.addInitScript(() => {
      const replace = history.replaceState.bind(history);
      history.replaceState = (...args) => {
        const hadNotice = new URL(location.href).searchParams.get("sign_in") === "connected";
        replace(...args);
        if (hadNotice && !new URL(location.href).searchParams.has("sign_in")) {
          document.documentElement.dataset.accountNoticeReplaced = location.search;
        }
      };
    });
  }

  const requests: string[] = [];
  let linkedInConnected = true;
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    requests.push(`${request.method()} ${url.pathname}`);
    if (request.method() === "POST" && url.pathname === `${accountsPath}/${linkedin.id}/disconnect`) {
      linkedInConnected = false;
      return route.fulfill({ json: { disconnected: true } });
    }
    if (request.method() === "GET") {
      switch (url.pathname) {
        case accountsPath:
          return route.fulfill({
            json: {
              accounts: linkedInConnected
                ? accounts
                : [{ ...linkedin, connection: disconnected }, ...accounts.slice(1)],
            },
          });
        case "/api/engine/marketing/queue":
          return route.fulfill({
            json: {
              week_start: week,
              partners,
              accounts,
              posts: failedPosts,
              linkedin_day_7: [],
              detector_summary: { total_checked: 0, passed: 0, flagged: 0, not_scored_short: 0 },
            },
          });
        case "/api/engine/marketing/syncs":
          return route.fulfill({ json: { syncs: [] } });
        case "/api/engine/marketing/week":
          return route.fulfill({
            json: {
              posts: [],
              day_7: { accounts: [], ideas: [], templates: [] },
              cold: { practice_types: [], practice_stages: [], markets: [] },
              lessons: { revisions: [] },
              demand: { links: [], attributions: [] },
              stale_sources: [],
            },
          });
      }
    }
    return route.fulfill({ status: 404, json: { error: "not_found" } });
  });
  await page.goto(`${server.url}/marketing?mode=live&${query}`);
  return { page, requests };
}

const accountsTab = (page: Page) => page.getByRole("tab", { name: "Accounts", exact: true });
const accountsPanel = (page: Page) => page.getByRole("tabpanel", { name: "Accounts" });
const viewButton = (page: Page, name: string) =>
  page.getByRole("group", { name: "Partner view" }).getByRole("button", { name, exact: true });
const handleText = (panel: Locator, account: Account) => panel.getByText(account.handle, { exact: false });
const connectPath = (account: Account) => `${accountsPath}/${account.id}/connect`;
const connectLink = (panel: Locator, account: Account, name: string) =>
  panel.getByRole("link", { name, exact: true }).and(panel.locator(`[href="${connectPath(account)}"]`));
const confirmationText = /(?=.*\bdirect posts\b)(?=.*\bstop\b)(?=.*\b(?:reconnect|connect|connected|sign in)\b)/i;
const disconnectButton = (panel: Locator) => panel.getByRole("button", { name: "Disconnect", exact: true });
const cardFor = (panel: Locator, account: Account) =>
  handleText(panel, account).locator(`xpath=ancestor-or-self::*[.//a[@href='${connectPath(account)}']][1]`);

test("Mine shows account details and permits connect and confirmed disconnect while other views are read only", async (t) => {
  const { page, requests } = await openMarketing(t);
  const reads = () => requests.filter((request) => request === `GET ${accountsPath}`).length;
  const writes = () => requests.filter((request) => request.startsWith("POST "));
  await viewButton(page, "Mine").waitFor();
  assert.equal(reads(), 0, "the accounts list is fetched when the tab opens");
  await accountsTab(page).click();
  const panel = accountsPanel(page);

  for (const [account, platform, badge, publisher, action] of [
    [linkedin, "LinkedIn", "Connected", "Posts directly since Mon Jan 4", "Sign in again"],
    [facebook, "Facebook", "Not connected", "Posts through Blotato", "Connect"],
    [
      instagram,
      "Instagram",
      "Sign in again by Mon Feb 22",
      "Blotato until Mon Feb 22, then posts directly",
      "Sign in again",
    ],
    [x, "X", "Sign-in expired", "Posts directly since Mon Jan 4", "Sign in again"],
  ] as const) {
    await connectLink(panel, account, action).waitFor();
    const card = cardFor(panel, account);
    await card
      .getByText(new RegExp(String.raw`\b${platform}\b`))
      .first()
      .waitFor();
    await card.getByText(badge, { exact: true }).waitFor();
    await card.getByText(publisher, { exact: true }).waitFor();
  }
  assert.equal(await handleText(panel, other).count(), 0);
  await cardFor(panel, instagram)
    .getByText(/Example Partner B/)
    .waitFor();
  await cardFor(panel, instagram)
    .getByText(/\bDec(?:ember)?[\s,]+28\b|\b12\/28\b|\b2026-12-28\b/i)
    .waitFor();
  assert.equal(reads(), 1);

  for (const [view, visible, hidden] of [
    [company.name, [facebook, instagram], [linkedin, other, x]],
    [ownerB.name, [other], [linkedin, facebook, instagram, x]],
    ["All partners", accounts, []],
  ] as const) {
    await viewButton(page, view).click();
    for (const account of visible) await handleText(panel, account).waitFor();
    for (const account of hidden) assert.equal(await handleText(panel, account).count(), 0);
    assert.equal(await panel.getByRole("link", { name: /^(Connect|Sign in again)$/ }).count(), 0, view);
    assert.equal(await panel.getByRole("button", { name: /^(Connect|Sign in again|Disconnect)$/ }).count(), 0, view);
  }

  await viewButton(page, "Mine").click();
  const readsBeforeDisconnect = reads();
  await disconnectButton(cardFor(panel, linkedin)).click();
  const confirmation = panel.getByText(confirmationText);
  await confirmation.waitFor();
  assert.deepEqual(writes(), [], "opening confirmation makes no write");
  await confirmation
    .locator("xpath=ancestor::*[.//button][1]")
    .getByRole("button", { name: /\bdisconnect(?: (?:this )?account)?$/i })
    .last()
    .click();
  await page.getByText("Account disconnected.", { exact: true }).waitFor();
  await connectLink(panel, linkedin, "Connect").waitFor();
  assert.deepEqual(writes(), [`POST ${accountsPath}/${linkedin.id}/disconnect`]);
  assert.ok(reads() > readsBeforeDisconnect, "disconnect reloads the list");
});

test("the OAuth return shows Account connected once and replaces the address while preserving the Accounts tab", async (t) => {
  const { page } = await openMarketing(t, {
    query: "tab=accounts&sign_in=connected&format=unknown",
    recordHistory: true,
  });
  const notice = page.getByText("Account connected.", { exact: true });
  await notice.waitFor();
  assert.equal(await notice.count(), 1);
  await handleText(accountsPanel(page), linkedin).waitFor();
  await page.locator("html[data-account-notice-replaced]").waitFor({ state: "attached" });
  const replaced = await page.locator("html").getAttribute("data-account-notice-replaced");
  assert.equal(new URLSearchParams(replaced ?? "").get("tab"), "accounts");
  await page.waitForURL((url) => url.search === "?mode=live&tab=accounts");
  assert.equal(await accountsTab(page).getAttribute("aria-selected"), "true");

  await page.reload();
  await handleText(accountsPanel(page), linkedin).waitFor();
  assert.equal(await notice.count(), 0, "the consumed return notice does not recur on reload");
});

test("failed posts show the six direct-publishing reasons in the review workspace", async (t) => {
  const { page } = await openMarketing(t, { query: "view=list" });
  const rows = page.getByRole("navigation", { name: "Posts" });
  const detail = page.getByRole("article", { name: "Post detail" });
  for (const [index, [, label]] of failedReasons.entries()) {
    await rows.getByRole("button", { name: new RegExp(`Example failed post ${index + 1}\\b`) }).click();
    await detail.getByText(label, { exact: true }).waitFor();
    await detail.getByRole("button", { name: "Close", exact: true }).click();
  }
});

function lowContrast(panel: Locator) {
  return panel.evaluate((root) => {
    // A one-pixel canvas resolves computed CSS colors to sRGB before we composite the background layers.
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw Error("No canvas context for measuring the Accounts colors");
    const color = (css: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = css;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data, (channel) => channel / 255);
    };
    const over = ([r = 0, g = 0, b = 0, a = 0]: number[], [red = 1, green = 1, blue = 1]: number[]) => [
      r * a + red * (1 - a),
      g * a + green * (1 - a),
      b * a + blue * (1 - a),
    ];
    const linear = (channel: number) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    const luminance = ([r = 0, g = 0, b = 0]: number[]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    const failures: string[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node.parentElement;
      const text = node.textContent?.trim();
      if (!element || !text || !element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const layers = [];
      for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
        const background = color(getComputedStyle(ancestor).backgroundColor);
        layers.push(background);
        if (background[3] === 1) break;
      }
      const background = layers.reduceRight((below, layer) => over(layer, below), [1, 1, 1]);
      const backdrop = luminance(background);
      const ink = luminance(over(color(getComputedStyle(element).color), background));
      const ratio = (Math.max(ink, backdrop) + 0.05) / (Math.min(ink, backdrop) + 0.05);
      if (ratio < 4.5) failures.push(`${text}: ${ratio.toFixed(2)}:1`);
    }
    return failures;
  });
}

test("Accounts text reaches 4.5 to 1 contrast in both themes and fits a 390 px phone", async (t) => {
  for (const theme of ["light", "dark"] as const) {
    const { page } = await openMarketing(t, { query: "tab=accounts&sign_in=connected", width: 390, theme });
    const panel = accountsPanel(page);
    await page.locator(`html[data-theme="${theme}"]`).waitFor({ state: "attached" });
    await panel.getByText("Sign-in expired", { exact: true }).waitFor();

    const check = async (view: string, extra?: Locator) => {
      const locations = extra ? [panel, accountsTab(page), extra] : [panel, accountsTab(page)];
      const failures = (await Promise.all(locations.map(lowContrast))).flat();
      assert.deepEqual(failures, [], `${theme}, ${view}: Accounts text contrast at least 4.5:1`);
      assert.ok(
        await page.evaluate(
          () =>
            window.innerWidth === 390 &&
            document.documentElement.scrollWidth <= 390 &&
            document.body.scrollWidth <= 390,
        ),
        `${theme}, ${view}: no horizontal scroll at 390 px`,
      );
    };
    const notice = page.getByText("Account connected.", { exact: true });
    await notice.waitFor();
    await check("Mine", notice);
    await disconnectButton(cardFor(panel, linkedin)).click();
    await panel.getByText(confirmationText).waitFor();
    await check("disconnect confirmation");
    await viewButton(page, "All partners").click();
    await handleText(panel, other).waitFor();
    await check("All partners");
  }
});
