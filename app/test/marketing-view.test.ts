import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import {
  feedFold,
  feedFolds,
  mineStatus,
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
