import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { mineStatus, resolvePartnerView, syncFor, syncNoticeFor, teamSnapshot } from "../src/ui/marketing-view.ts";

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
    scheduled: counts[1],
    published: counts[2],
    next_auto_publish_at: next,
    accounts_total: accounts[0],
    accounts_with_posts: accounts[1],
    linkedin_sync,
    day_7_measured: day7[0],
    day_7_missing: day7[1],
    best_engagement_per_view: best,
  });
  assert.deepEqual(teamSnapshot({ ...state, day_7_accounts: state.day_7_accounts }), [
    row(91, "Example Partner A", true, [1, 2, 0], "2026-12-04T16:00:00+00:00", [2, 2], "ok", [1, 1], 0.0412),
    row(92, "Example Partner B", false, [0, 1, 0], "2026-12-03T18:00:00+00:00", [1, 1], "needs_sign_in", [0, 0], null),
    row(93, "Example Partner C", false, [0, 0, 1], null, [1, 1], "failed", [1, 0], 0.0275),
    row(94, "Example Company", false, [0, 1, 0], "2026-12-05T15:00:00+00:00", [1, 1], null, [0, 0], 0.0503),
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
  assert.equal(status.awaiting_approval, 1);
  assert.equal(status.next_auto_publish?.id, id(202));
  assert.deepEqual([status.accounts_with_posts, status.accounts_total], [3, 3]);
  const later = mineStatus({ posts: minePosts, accounts: mineAccounts, now: "2026-12-06T00:00:00Z" });
  assert.equal(later.next_auto_publish?.id, id(207));
  assert.equal(mineStatus({ posts: [], accounts: mineAccounts, now: state.now }).next_auto_publish, null);
});
