import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Api, LinkedInPost, MarketingQueue, Sync } from "../src/ui/marketing.tsx";
import type { Ad } from "../src/ui/marketing-ads-model.ts";
import {
  feedFold,
  feedFolds,
  mineStatus,
  type PartnerView,
  reelSafeZones,
  resolvePartnerView,
  syncFor,
  syncNoticeFor,
  teamSnapshot,
} from "../src/ui/marketing-view.ts";

const state = JSON.parse(
  readFileSync(new URL("../../docs/marketing-ui-v2/replay-starting-state.json", import.meta.url), "utf8"),
);
const { partners, syncs } = state;
const id = (sequence: number) => `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;

test("an unknown, self or blank partner choice opens Mine with no address value", () => {
  for (const selection of [null, "", "mine", "partner_z", "partner_a", id(91)])
    assert.deepEqual(resolvePartnerView({ selection, partners }), { kind: "mine", canonical: null }, String(selection));
});

test("another partner resolves by slug or id and a company by id", () => {
  const partnerB = { kind: "owner", id: id(92), canonical: "partner_b" };
  assert.deepEqual(resolvePartnerView({ selection: "partner_b", partners }), partnerB);
  assert.deepEqual(resolvePartnerView({ selection: id(92), partners }), partnerB);
  assert.deepEqual(resolvePartnerView({ selection: id(94), partners }), {
    kind: "owner",
    id: id(94),
    canonical: id(94),
  });
});

test("All partners needs more than one partner", () => {
  assert.deepEqual(resolvePartnerView({ selection: "all", partners }), { kind: "all", canonical: "all" });
  assert.deepEqual(resolvePartnerView({ selection: "all", partners: partners.slice(0, 1) }), {
    kind: "mine",
    canonical: null,
  });
});

test("syncFor returns the owner's newest row and Meta's ownerless row", () => {
  const later = { ...syncs[1], run_on: "2026-12-02", finished_at: "2026-12-02T12:00:00+00:00", outcome: "ok" };
  assert.equal(syncFor({ syncs: [...syncs, later], source: "linkedin_chrome", ownerId: id(92) }), later);
  assert.equal(syncFor({ syncs, source: "linkedin_chrome", ownerId: id(91) })?.outcome, "ok");
  assert.equal(syncFor({ syncs, source: "meta_insights", ownerId: id(91) }), syncs[4]);
  assert.equal(syncFor({ syncs, source: "linkedin_chrome", ownerId: null }), syncs[3]);
  assert.equal(syncFor({ syncs, source: "linkedin_chrome", ownerId: id(94) }), null);
});

test("a sign-in notice reaches only its own partner", () => {
  assert.equal(syncNoticeFor({ syncs, partners, view: { kind: "mine" } }), "none");
  assert.equal(syncNoticeFor({ syncs, partners, view: { kind: "owner", id: id(92) } }), "needs_sign_in");
  assert.equal(syncNoticeFor({ syncs, partners, view: { kind: "owner", id: id(93) } }), "page_changed");
  assert.equal(syncNoticeFor({ syncs, partners, view: { kind: "all" } }), "none");
  const partnerBView = partners.map((partner: { id: string }) => ({ ...partner, is_self: partner.id === id(92) }));
  assert.equal(syncNoticeFor({ syncs, partners: partnerBView, view: { kind: "mine" } }), "needs_sign_in");
});

test("the team snapshot carries each failed LinkedIn sync error", () => {
  for (const error of ["chrome_js_disabled", "chrome_unavailable", "chrome_timeout", "page_changed"]) {
    const failed = { ...syncs[0], outcome: "failed", error };
    const [row] = teamSnapshot({ ...state, partners: [partners[0]], syncs: [failed] });
    assert.equal(row?.linkedin_sync, "failed");
    assert.equal(row?.linkedin_sync_error, error);
    assert.equal(syncNoticeFor({ syncs: [failed], partners, view: { kind: "mine" } }), "page_changed");
  }
});

test("an ownerless LinkedIn row never shows in Mine or an owner view", () => {
  const ownerless = syncs.filter((sync: { owner: unknown }) => sync.owner === null);
  assert.equal(syncNoticeFor({ syncs: ownerless, partners, view: { kind: "mine" } }), "none");
  assert.equal(syncNoticeFor({ syncs: ownerless, partners, view: { kind: "owner", id: id(92) } }), "none");
  assert.equal(syncNoticeFor({ syncs: ownerless, partners: [], view: { kind: "mine" } }), "none");
});

test("the team snapshot lists every owner in Engine order with drawn counts", () => {
  const row = (
    owner: number,
    name: string,
    is_self: boolean,
    counts: [number, number, number],
    next: string | null,
    accounts: [number, number],
    linkedin_sync: string | null,
    day7: [number, number],
    best: number | null,
  ) => ({
    owner_id: id(owner),
    name,
    is_self,
    awaiting_approval: counts[0],
    approved: counts[1],
    published: counts[2],
    next_auto_publish_at: next,
    accounts_total: accounts[0],
    accounts_with_posts: accounts[1],
    linkedin_sync,
    linkedin_sync_error: owner === 93 ? "selector_missing" : null,
    day_7_measured: day7[0],
    day_7_missing: day7[1],
    best_engagement_per_view: best,
  });
  assert.deepEqual(teamSnapshot({ ...state, day_7_accounts: state.day_7_accounts }), [
    row(91, "Example Partner A", true, [3, 0, 0], "2026-12-03T15:00:00+00:00", [2, 2], "ok", [1, 1], 0.0412),
    row(92, "Example Partner B", false, [1, 0, 0], "2026-12-03T18:00:00+00:00", [1, 1], "needs_sign_in", [0, 0], null),
    row(93, "Example Partner C", false, [0, 0, 1], null, [1, 1], "failed", [1, 0], 0.0275),
    row(94, "Example Company", false, [1, 0, 0], "2026-12-05T15:00:00+00:00", [1, 1], null, [0, 0], 0.0503),
  ]);
});

test("a partner with no LinkedIn run reads no_run and a cancelled post leaves its account uncovered", () => {
  const [snapshot] = teamSnapshot({
    ...state,
    partners: [partners[1]],
    posts: state.posts.filter((post: { id: string }) => post.id === id(206)),
    syncs: [],
  });
  assert.equal(snapshot?.linkedin_sync, "no_run");
  assert.equal(snapshot?.accounts_with_posts, 0);
  assert.equal(snapshot?.next_auto_publish_at, null);
});

test("the Mine strip counts shared company accounts with the partner's own", () => {
  const mineAccounts = state.accounts.filter((account: { owner: { id: string } }) =>
    [id(91), id(94)].includes(account.owner.id),
  );
  type Row = { id: string; social_account_id: string; owner: { id: string }; status: string; scheduled_at: string };
  const minePosts: Row[] = state.posts.filter((post: { can_review: boolean }) => post.can_review);
  const status = mineStatus({ posts: minePosts, accounts: mineAccounts, now: state.now });
  assert.equal(status.next_auto_publish?.id, id(201));
  assert.deepEqual([status.accounts_with_posts, status.accounts_total], [3, 3]);
  const flagged = mineStatus({
    posts: [
      {
        id: id(301),
        social_account_id: mineAccounts[0].id,
        owner: { id: id(91) },
        status: "drafted",
        approval_reasons: ["quality_warning"],
        scheduled_at: "2026-12-03T14:00:00+00:00",
      },
      {
        id: id(302),
        social_account_id: mineAccounts[0].id,
        owner: { id: id(91) },
        status: "drafted",
        approval_reasons: ["ai_detector_warning"],
        scheduled_at: "2026-12-03T14:30:00+00:00",
      },
      {
        id: id(303),
        social_account_id: mineAccounts[0].id,
        owner: { id: id(91) },
        status: "drafted",
        approval_reasons: ["new_template"],
        scheduled_at: "2026-12-03T15:30:00+00:00",
      },
    ],
    accounts: mineAccounts,
    now: state.now,
  });
  assert.equal(flagged.next_auto_publish?.id, id(303));
  const later = mineStatus({ posts: minePosts, accounts: mineAccounts, now: "2026-12-06T00:00:00Z" });
  assert.equal(later.next_auto_publish?.id, id(207));
  assert.equal(mineStatus({ posts: [], accounts: mineAccounts, now: state.now }).next_auto_publish, null);
});

const words = (count: number) => Array.from({ length: count }, (_, index) => `word${index}`).join(" ");

test("Facebook and Instagram fold at 125 characters and LinkedIn at 210", () => {
  for (const [platform, { chars }] of Object.entries(feedFolds)) {
    const body = "a".repeat(chars + 40);
    assert.deepEqual(feedFold(platform, body), { shown: "a".repeat(chars), hidden: 40, limit: chars }, platform);
  }
});

test("a caption that fits shows whole, and X or an unknown platform never folds", () => {
  for (const [platform, { chars }] of Object.entries(feedFolds)) {
    assert.equal(feedFold(platform, "Demo caption that fits."), null, platform);
    assert.equal(feedFold(platform, "a".repeat(chars)), null, platform);
  }
  assert.equal(feedFold("x", "a".repeat(400)), null);
  assert.equal(feedFold("threads", "a".repeat(400)), null);
  assert.equal(feedFold("toString", "a".repeat(400)), null);
});

test("LinkedIn folds at the end of the third line when that comes first", () => {
  const body = "Demo line one\nDemo line two\nDemo line three\nDemo line four";
  assert.deepEqual(feedFold("linkedin", body), {
    shown: "Demo line one\nDemo line two\nDemo line three",
    hidden: Array.from("\nDemo line four").length,
    limit: 210,
  });
  assert.equal(feedFold("linkedin", "Demo line one\nDemo line two\nDemo line three"), null);
  // Facebook counts characters only, so the same four short lines fit.
  assert.equal(feedFold("facebook", body), null);
});

test("a cut inside a word backs up to the space before it, within 20 characters", () => {
  const body = words(40);
  const fold = feedFold("facebook", body);
  assert.ok(fold);
  assert.ok(Array.from(fold.shown).length <= 125);
  assert.ok(body.startsWith(`${fold.shown} `), "ends on a whole word");
  assert.equal(fold.hidden, Array.from(body).length - Array.from(fold.shown).length);
  // A word longer than 20 characters is cut at the limit rather than backing up across it.
  const long = `Demo ${"x".repeat(200)}`;
  assert.equal(feedFold("instagram", long)?.shown, Array.from(long).slice(0, 125).join(""));
});

test("folds count characters, so emoji never split", () => {
  const body = "🦷".repeat(130);
  assert.deepEqual(feedFold("instagram", body), { shown: "🦷".repeat(125), hidden: 5, limit: 125 });
});

test("the Reel safe zones in marketing.css match reelSafeZones", () => {
  const css = readFileSync(new URL("../css/marketing.css", import.meta.url), "utf8");
  const rule = (zone: string) => {
    const body = new RegExp(`\\.marketing-safe-zones > \\[data-zone="${zone}"\\] \\{([^}]*)\\}`).exec(css)?.[1];
    assert.ok(body, `rule for ${zone}`);
    return (property: string) => {
      const value = new RegExp(`(?:^|[;\\s])${property}:\\s*([\\d.]+)%`).exec(body)?.[1];
      assert.ok(value, `${zone} ${property}`);
      return Number(value) / 100;
    };
  };
  const top = rule("top");
  const bottom = rule("bottom");
  const side = rule("side");
  assert.deepEqual({ top: top("block-size"), bottom: bottom("block-size"), side: side("width") }, { ...reelSafeZones });
  assert.deepEqual(
    { top: side("top"), bottom: side("bottom") },
    { top: reelSafeZones.top, bottom: reelSafeZones.bottom },
  );
});

type DisplayModule = typeof import("../src/ui/marketing-display.tsx");

/** Evaluates one module the way its importers do and lists every page, root and network touch it makes on load. */
async function loadWatched(entry: string) {
  const compiled = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    packages: "external",
    jsx: "automatic",
    logLevel: "silent",
  });
  const output = compiled.outputFiles[0];
  assert.ok(output);
  const touches: string[] = [];
  const nodeRequire = createRequire(import.meta.url);
  const watchedRequire = (name: string): unknown =>
    name === "react-dom/client" ? { createRoot: () => touches.push("createRoot") } : nodeRequire(name);
  const page = new Proxy(
    {},
    {
      get: (_, key) => {
        touches.push(`document.${String(key)}`);
        return () => null;
      },
    },
  );
  const fetchSpy = () => {
    touches.push("fetch");
    return new Promise<never>(() => {});
  };
  const saved = { document: Object.getOwnPropertyDescriptor(globalThis, "document"), fetch: globalThis.fetch };
  Object.defineProperty(globalThis, "document", { configurable: true, value: page });
  globalThis.fetch = fetchSpy;
  const loaded: { exports: unknown } = { exports: {} };
  try {
    new Function("require", "module", "exports", output.text)(watchedRequire, loaded, loaded.exports);
  } finally {
    if (saved.document) Object.defineProperty(globalThis, "document", saved.document);
    else Reflect.deleteProperty(globalThis, "document");
    globalThis.fetch = saved.fetch;
  }
  return { touches, exports: loaded.exports };
}

const marketingModules = [
  "marketing-accounts",
  "marketing-ads",
  "marketing-brain",
  "marketing-calendar",
  "marketing-header",
  "marketing-linkedin",
  "marketing-queue",
  "marketing-review",
  "marketing-scorecard",
  "marketing-templates",
  "marketing-display",
];

test("Marketing views and display helpers load without starting the page, mounting a root or fetching", async () => {
  for (const name of marketingModules) {
    const { touches } = await loadWatched(`src/ui/${name}.tsx`);
    assert.deepEqual(touches, [], name);
  }
});

test("display helpers write Central dates, Today and one-decimal percents", async () => {
  const { exports } = await loadWatched("src/ui/marketing-display.tsx");
  // The bundle comes directly from src/ui/marketing-display.tsx in this checkout.
  const { centralDay, centralMonthDay, centralTime, centralWeekday, dateLabel, percent } = exports as DisplayModule;
  assert.equal(centralDay("2026-12-12T03:00:00Z"), "Fri, Dec 11");
  assert.equal(centralTime("2026-12-12T15:30:00Z"), "9:30 AM");
  assert.equal(centralWeekday("2026-12-14T18:00:00Z"), "Mon");
  assert.equal(centralMonthDay("2026-12-14T18:00:00Z"), "Dec 14");
  assert.equal(dateLabel("2026-12-12", "2026-12-12"), "Today");
  assert.equal(dateLabel("2026-12-11", "2026-12-12"), "Fri, Dec 11");
  assert.equal(percent(0.1234), "12.3%");
});

async function load<M>(module: string) {
  const { exports } = await loadWatched(`src/ui/${module}.tsx`);
  // The bundle is built from the very module that M is the type of.
  return exports as M;
}

function render<P extends object>(component: FunctionComponent<P>, props: P) {
  const markup = renderToStaticMarkup(createElement(component, props));
  const { body } = new JSDOM(markup).window.document;
  const texts = (selector: string) => [...body.querySelectorAll(selector)].map((node) => node.textContent ?? "");
  return { body, text: body.textContent ?? "", texts };
}

const avery = { id: id(91), slug: "partner_a", name: "Avery" };
const blake = { id: id(92), slug: "partner_b", name: "Blake" };
const firm = { id: id(94), slug: null, name: "Example Dental Company" };
const team = [avery, blake, firm].map((owner) => ({ ...owner, is_self: owner.id === avery.id }));
const sync = (outcome: Sync["outcome"], owner: typeof avery | null, error: string | null = null): Sync => ({
  source: "linkedin_chrome",
  run_on: "2026-12-26",
  outcome,
  posts_read: 0,
  error,
  started_at: "2026-12-26T12:00:00Z",
  finished_at: "2026-12-26T12:01:00Z",
  owner,
});
const queue = {
  week_start: "2026-12-21",
  partners: team,
  accounts: [],
  posts: [],
  linkedin_day_7: [],
  detector_summary: { total_checked: 0, passed: 0, flagged: 0, not_scored_short: 0 },
};
const unused = async () => assert.fail("a server render saves and reloads nothing");
const api = (today: string): Api => ({
  today,
  save: unused,
  remove: unused,
  reloadQueue: unused,
  reloadWeek: unused,
  reloadBrain: unused,
});
const linkedInPost: LinkedInPost = {
  post_id: id(5),
  account_handle: "blake-example-000000",
  owner: blake,
  published_at: "2026-12-01T15:00:00Z",
  text_preview: "Example post",
  can_review: false,
  has_hand_entry: false,
  day_7_complete: false,
  readings: [],
};
type Header = typeof import("../src/ui/marketing-header.tsx");

test("the office sync line says what failed without naming a missing partner", async () => {
  const { TeamSnapshot, syncLine } = await load<Header>("marketing-header");
  const syncs = [sync("failed", null)];
  const view = render(TeamSnapshot, { queue, syncs, day7Accounts: [], today: "2026-12-27" });
  assert.ok(view.texts("p").includes("Office LinkedIn sync failed Sat, Dec 26"), view.text);
  assert.doesNotMatch(view.text, /no partner|Office Mac sync/);
  assert.equal(syncLine("Meta sync", sync("needs_sign_in", null), "2026-12-26"), "Meta sync needs sign in today");
  assert.equal(syncLine("Meta sync", sync("ok", null), "2026-12-27"), "Meta sync: Sat, Dec 26");
});

test("the team snapshot shows one-week numbers and leaves out counts that are both zero", async () => {
  const { TeamSnapshot } = await load<Header>("marketing-header");
  const account = { id: id(101), platform: "linkedin", handle: "blake-example", owner: blake };
  const best = { id: id(2), published_at: "2026-12-01T00:00:00Z", engagement_per_view: 0.042 };
  const view = render(TeamSnapshot, {
    queue: { ...queue, accounts: [account], linkedin_day_7: [{ ...linkedInPost, owner: avery }] },
    syncs: [],
    day7Accounts: [{ ...account, posts: 1, best, worst: best }],
    today: "2026-12-27",
  });
  assert.deepEqual(view.texts('td[data-label="One-week numbers"]'), ["0 measured · 1 missing", "best 4.2%", "—"]);
});

test("sync badges and notices never name the browser for a failed pull", async () => {
  const { syncBadge, SyncNotice } = await load<Header>("marketing-header");
  const labels = ["chrome_timeout", "chrome_unavailable", "chrome_js_disabled"].map(
    (error) => syncBadge("linkedin_chrome", "failed", error).label,
  );
  assert.deepEqual(labels, ["Sync failed", "Sync failed", "Office Mac setting off"]);
  for (const error of ["chrome_timeout", "chrome_unavailable"]) {
    const mine = render(SyncNotice, {
      syncs: [sync("failed", avery, error)],
      partners: team,
      view: { kind: "mine", canonical: null },
    });
    assert.equal(mine.text, "Your LinkedIn stats pull failed on the office Mac.");
  }
  const theirs = render(SyncNotice, {
    syncs: [sync("needs_sign_in", blake)],
    partners: team,
    view: { kind: "owner", id: blake.id, canonical: "partner_b" },
  });
  assert.equal(theirs.text, "Blake's LinkedIn sync needs a sign-in on the office Mac.");
});

const socialAccount = (
  sequence: number,
  owner: typeof avery | typeof firm,
  handle: string,
  state: "connected" | "expiring",
) => ({
  id: id(sequence),
  platform: "linkedin",
  handle,
  owner: { ...owner, kind: owner.slug === null ? ("company" as const) : ("person" as const) },
  publisher: { direct_from: null },
  connection: {
    state,
    signed_in_at: "2026-12-07T15:00:00Z",
    expires_at: "2027-02-01T15:00:00Z",
    signed_in_by: { slug: "partner_a", name: avery.name },
    scopes: [],
  },
  can_connect: false,
});

async function accountsTab() {
  const { Accounts } = await load<typeof import("../src/ui/marketing-accounts.tsx")>("marketing-accounts");
  return render(Accounts, {
    read: {
      state: "ready",
      data: [
        socialAccount(201, avery, "avery-example-000000", "connected"),
        socialAccount(202, blake, "blake-example-000000", "expiring"),
        socialAccount(203, firm, "example-company-page", "connected"),
      ],
    },
    syncs: { state: "ready", data: [] },
    stale: [],
    partners: team,
    view: { kind: "all", canonical: "all" },
    mine: false,
    now: "2026-12-27T12:00:00Z",
    notice: null,
    setNotice: () => {},
    api: api("2026-12-27"),
    reload: async () => {},
    openTool: () => {},
  });
}

test("Accounts names a partner's account by first name, once, and keeps a company's handle", async () => {
  const view = await accountsTab();
  assert.deepEqual(view.texts(".marketing-account h3"), [
    "LinkedIn · Avery",
    "LinkedIn · Blake",
    "LinkedIn · example-company-pageExample Dental Company",
  ]);
  assert.ok(view.texts(".marketing-row-title").includes("Blake's LinkedIn stats"), view.text);
  assert.doesNotMatch(view.text, /000000/);
});

test("Accounts drops the sign-in line once connected and the browser plumbing help", async () => {
  const view = await accountsTab();
  assert.equal(view.text.match(/Signed in by/g)?.length, 1);
  assert.match(view.text, /Signed in by Avery on Mon Dec 7/);
  assert.doesNotMatch(view.text, /Chrome|7-day views/);
  const help = view.texts('[aria-label="Syncs"] li').filter((row) => row.includes("Pulls "));
  assert.equal(help.length, 1);
  assert.match(help[0] ?? "", /^Meta statsPulls Instagram and Facebook reach, clicks and saves/);
});

test("the LinkedIn view says there are no numbers yet, without browser words or account slugs", async () => {
  const { LinkedInDay7 } = await load<typeof import("../src/ui/marketing-linkedin.tsx")>("marketing-linkedin");
  const props = (view: PartnerView, syncs: ReturnType<typeof sync>[]) => ({
    queue: { state: "ready" as const, data: { ...queue, linkedin_day_7: [linkedInPost] } },
    view,
    syncs: { state: "ready" as const, data: syncs },
    notice: null,
    api: api("2026-12-26"),
    reload: () => {},
  });
  const mine = render(LinkedInDay7, props({ kind: "mine", canonical: null }, []));
  assert.ok(mine.texts(".marketing-syncs p").includes("LinkedIn numbers: none yet"), mine.text);
  const all = render(LinkedInDay7, props({ kind: "all", canonical: "all" }, [sync("ok", avery)]));
  assert.deepEqual(all.texts(".marketing-syncs p").slice(0, 2), [
    "Avery's LinkedIn sync: Today",
    "Blake's LinkedIn numbers: none yet",
  ]);
  assert.deepEqual(all.texts(".marketing-linkedin-post .marketing-row-title"), [
    "LinkedIn · Blake · published Tue, Dec 1",
  ]);
  assert.match(all.text, /Waiting on Blake's numbers\./);
  assert.doesNotMatch(mine.text + all.text, /Chrome|000000/);
});

test("an editable LinkedIn post names its form for the partner, not the account handle", async () => {
  const { LinkedInDay7 } = await load<typeof import("../src/ui/marketing-linkedin.tsx")>("marketing-linkedin");
  const view = render(LinkedInDay7, {
    queue: { state: "ready", data: { ...queue, linkedin_day_7: [{ ...linkedInPost, can_review: true }] } },
    view: { kind: "mine", canonical: null },
    syncs: { state: "ready", data: [] },
    notice: null,
    api: api("2026-12-26"),
    reload: () => {},
  });
  const names = [...view.body.querySelectorAll("form")].map((form) => form.getAttribute("aria-label"));
  assert.deepEqual(names, ["One-week numbers for LinkedIn · Blake"]);
});

const noResults = {
  spend_cents: 0,
  impressions: 0,
  link_clicks: 0,
  human_clicks: 0,
  leads: 0,
  cost_per_lead_cents: null,
  spend_complete: true,
};
const outcomes = {
  unique_inquiries: 1,
  actual_responses: 2,
  qualified_conversations: 0,
  engagements: 0,
  executed_representation: 1,
  wins: 0,
  collected_revenue_cents: 0,
  first_touches: 0,
  subsequent_touches: 0,
};

async function scorecard(accounts: MarketingQueue["accounts"] = []) {
  const { Scorecard } = await load<typeof import("../src/ui/marketing-scorecard.tsx")>("marketing-scorecard");
  return render(Scorecard, {
    brief: {
      state: "ready",
      // Only the fields the Scorecard reads are filled in.
      data: {
        posts: [],
        day_7: { accounts: [] },
        cold: { practice_types: ["orthodontics"], practice_stages: [], markets: [] },
        demand: { links: [], attributions: [], inquiries: [] },
        stale_sources: [],
      } as never,
    },
    selectedWeek: "2026-11-30",
    // Only the fields the Scorecard reads are filled in.
    brain: { state: "ready", data: { channel_rankings: [], averages: { ideas: [], templates: [] } } as never },
    queue: { state: "ready", data: { ...queue, accounts } },
    view: { kind: "mine", canonical: null },
    paid: {
      state: "ready",
      data: {
        month: "2026-12",
        ceiling_cents: null,
        attribution: {
          totals: outcomes,
          sources: [{ ...outcomes, origin: "unknown", channel: null, campaign_id: null, ad_id: null, ad_name: null }],
        },
        paid: noResults,
        organic: { human_clicks: 0, leads: 0, page_views: 4 },
        ads: [],
      },
    },
    reloadPaid: async () => {},
    reload: () => {},
  });
}

test("the Scorecard names partners and the company on top and bottom posts", async () => {
  const view = await scorecard([
    { id: id(101), platform: "linkedin", handle: "avery-example", owner: avery },
    { id: id(102), platform: "facebook", handle: "example-dental-company", owner: firm },
  ]);
  assert.deepEqual(view.texts('[aria-label="Top and bottom posts"] .marketing-row-title'), [
    "LinkedIn · Avery",
    "Facebook · Example Dental Company",
  ]);
});

test("the Scorecard counts one-week numbers in plain words and drops the writing check", async () => {
  const view = await scorecard();
  assert.ok(view.texts("dt").includes("Posts with one-week numbers · Nov 23 – 29"), view.text);
  assert.ok(view.texts("dd").includes("Not enough numbers yet"), view.text);
  assert.doesNotMatch(view.text, /day-7|AI writing check/i);
  assert.match(view.text, /No budget set/);
  assert.doesNotMatch(view.text, /Stage estimates include/, "no ads, so no footnote");
});

test("the Scorecard lists no cold audiences", async () => {
  const view = await scorecard();
  assert.doesNotMatch(view.text, /Cold audiences|no post in the last four weeks/);
});

test("recorded outcomes use the partners' words", async () => {
  const view = await scorecard();
  assert.ok(view.texts("h2").includes("Results this month"), view.text);
  for (const term of ["Replies", "ETLs signed"]) assert.ok(view.texts("dt").includes(term), term);
  assert.doesNotMatch(view.text, /Verified|Executed representation|Actual responses/);
  const { MarketingAttributionResults } = await load<typeof import("../src/ui/marketing-scorecard-attribution.tsx")>(
    "marketing-scorecard-attribution",
  );
  const empty = render(MarketingAttributionResults, { attribution: { totals: outcomes, sources: [] } });
  assert.equal(empty.text, "No results yet.");
});

async function paidAds(ads: Ad[]) {
  const { PaidAdsTab } = await load<typeof import("../src/ui/marketing-ads.tsx")>("marketing-ads");
  return render(PaidAdsTab, {
    read: {
      state: "ready",
      data: {
        month: { month: "2026-12", ceiling_cents: null, committed_cents: 0, spent_cents: 0 },
        ads_connection: "ready",
        can_approve: true,
        ads,
        promotable_posts: [],
      },
    },
    api: api("2026-12-27"),
    reload: async () => {},
  });
}

test("Paid ads asks for a budget and footnotes stage estimates only once there is an ad", async () => {
  const empty = await paidAds([]);
  assert.ok(empty.texts("p").includes("Set a December budget to approve ads."), empty.text);
  assert.doesNotMatch(empty.text, /ceiling|Stage estimates include/i);
  const ad: Ad = {
    id: id(301),
    name: "Example ad",
    status: "ended",
    reason: null,
    post: { id: id(2), handle: "example-company-page" },
    tracked_link: "https://example.invalid/a",
    latest_version: 1,
    version: {
      headline: "Example suites",
      call_to_action: "LEARN_MORE",
      special_ad_category: "none",
      audience: { places: [], age_min: 30, age_max: 65, interests: [] },
      placements: ["facebook"],
      starts_at: "2026-12-01T14:00:00Z",
      ends_at: "2026-12-08T14:00:00Z",
      daily_cap_cents: 1000,
      lifetime_cap_cents: 10000,
      meta_daily_budget_cents: 571,
    },
    spend: { today_cents: 0, total_cents: 0, measure: { state: "not_running" } },
    pending_control: null,
  };
  assert.match((await paidAds([ad])).text, /Stage estimates include/);
});

test("Campaign Book cards say nothing about one-week numbers until there are some", async () => {
  const { Templates } = await load<typeof import("../src/ui/marketing-templates.tsx")>("marketing-templates");
  const template = (sequence: number, day_7: { posts: number; engagement_per_view: number } | null) => ({
    id: id(sequence),
    name: `Example design ${sequence}`,
    format: "photo",
    is_approved: true,
    introduced_on: "2026-12-01",
    retired_on: null,
    fresh: true,
    preview: false,
    uses: { total: 0, last_used_at: null },
    cooldowns: [],
    day_7,
  });
  const view = render(Templates, {
    read: {
      state: "ready",
      data: { templates: [template(1, null), template(2, { posts: 2, engagement_per_view: 0.039 })] },
    },
    queue: { state: "ready", data: queue },
    format: "all",
    approval: "all",
    setFilter: () => {},
    reload: () => {},
  });
  assert.deepEqual(view.texts(".marketing-template > p"), ["3.9% engagement per view · 2 posts"]);
  assert.doesNotMatch(view.text, /day-7|numbers yet/i);
});
