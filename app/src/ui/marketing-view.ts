import { postFocus } from "./marketing-calendar-model.ts";

type Owner = { id: string; slug: string | null; name: string };
type Partner = Owner & { is_self: boolean };
type Sync = {
  source: string;
  run_on: string;
  finished_at: string;
  outcome: string;
  owner: Owner | null;
};
type Post = Parameters<typeof postFocus>[0] & {
  social_account_id: string;
  owner: { id: string };
  scheduled_at: string;
};
type Account = { id: string; owner: { id: string } };
type Day7Post = { owner: { id: string }; day_7_complete: boolean; has_hand_entry: boolean };
type Day7Account = { id: string; best: { engagement_per_view: number } };

export type PartnerView =
  | { kind: "mine"; canonical: null }
  | { kind: "all"; canonical: "all" }
  | { kind: "owner"; id: string; canonical: string };
type ViewKind = { kind: "mine" } | { kind: "all" } | { kind: "owner"; id: string };
type SyncNotice = "needs_sign_in" | "page_changed" | "none";

const mine: PartnerView = { kind: "mine", canonical: null };
const isCompany = (partner: Owner) => partner.slug === null;

export function resolvePartnerView({
  selection,
  partners,
}: {
  selection: string | null;
  partners: Partner[];
}): PartnerView {
  if (selection === "all") return partners.length > 1 ? { kind: "all", canonical: "all" } : mine;
  const owner = selection ? partners.find(({ id, slug }) => selection === id || selection === slug) : undefined;
  return owner && !owner.is_self ? { kind: "owner", id: owner.id, canonical: owner.slug ?? owner.id } : mine;
}

/** Meta's sync belongs to the office, so it matches only an ownerless row; a null ownerId asks for an ownerless LinkedIn row. */
export function syncFor<T extends Sync>({
  syncs,
  source,
  ownerId,
}: {
  syncs: T[];
  source: string;
  ownerId: string | null;
}): T | null {
  const wanted = source === "meta_insights" ? null : ownerId;
  let newest: T | null = null;
  for (const sync of syncs) {
    if (sync.source !== source || (sync.owner?.id ?? null) !== wanted) continue;
    if (
      !newest ||
      sync.run_on > newest.run_on ||
      (sync.run_on === newest.run_on && Date.parse(sync.finished_at) > Date.parse(newest.finished_at))
    )
      newest = sync;
  }
  return newest;
}

export function syncNoticeFor({
  syncs,
  partners,
  view,
}: {
  syncs: Sync[];
  partners: Partner[];
  view: ViewKind;
}): SyncNotice {
  if (view.kind === "all") return "none";
  const ownerId = view.kind === "mine" ? partners.find((partner) => partner.is_self)?.id : view.id;
  if (!ownerId) return "none";
  const outcome = syncFor({ syncs, source: "linkedin_chrome", ownerId })?.outcome;
  return outcome === "needs_sign_in" ? "needs_sign_in" : outcome === "failed" ? "page_changed" : "none";
}

const active = (post: Post) => post.status !== "cancelled" && post.status !== "failed";
const isAfter = (instant: string, now: string) => Date.parse(instant) > Date.parse(now);

function nextAutoPublish<T extends Post>(posts: T[], now: string): T | null {
  let next: T | null = null;
  for (const post of posts)
    if (
      post.status === "scheduled" &&
      postFocus(post) !== "held" &&
      isAfter(post.scheduled_at, now) &&
      (!next || Date.parse(post.scheduled_at) < Date.parse(next.scheduled_at))
    )
      next = post;
  return next;
}

function coverage(posts: Post[], accounts: Account[]) {
  const posted = new Set(posts.filter(active).map((post) => post.social_account_id));
  return {
    accounts_total: accounts.length,
    accounts_with_posts: accounts.filter((account) => posted.has(account.id)).length,
  };
}

/** The Mine status strip: posts and accounts are already the Mine-filtered queue, shared company accounts included. */
export function mineStatus<T extends Post>({ posts, accounts, now }: { posts: T[]; accounts: Account[]; now: string }) {
  return {
    awaiting_approval: posts.filter((post) => postFocus(post) === "review").length,
    next_auto_publish: nextAutoPublish(posts, now),
    ...coverage(posts, accounts),
  };
}

export function teamSnapshot({
  partners,
  accounts,
  posts,
  linkedin_day_7,
  syncs,
  day_7_accounts,
  now,
}: {
  partners: Partner[];
  accounts: Account[];
  posts: Post[];
  linkedin_day_7: Day7Post[];
  syncs: Sync[];
  day_7_accounts: Day7Account[];
  now: string;
}) {
  return partners.map((partner) => {
    const owned = posts.filter((post) => post.owner.id === partner.id);
    const ownedAccounts = accounts.filter((account) => account.owner.id === partner.id);
    const accountIds = new Set(ownedAccounts.map(({ id }) => id));
    const day7 = linkedin_day_7.filter((post) => post.owner.id === partner.id);
    const measured = day7.filter((post) => post.day_7_complete || post.has_hand_entry).length;
    const best = day_7_accounts
      .filter((account) => accountIds.has(account.id))
      .reduce<number | null>(
        (top, { best }) => Math.max(top ?? best.engagement_per_view, best.engagement_per_view),
        null,
      );
    const count = (status: string) => owned.filter((post) => post.status === status).length;
    return {
      owner_id: partner.id,
      name: partner.name,
      is_self: partner.is_self,
      awaiting_approval: owned.filter((post) => postFocus(post) === "review").length,
      scheduled: owned.filter((post) => post.status === "scheduled" && postFocus(post) !== "held").length,
      published: count("published"),
      next_auto_publish_at: nextAutoPublish(owned, now)?.scheduled_at ?? null,
      ...coverage(owned, ownedAccounts),
      linkedin_sync: isCompany(partner)
        ? null
        : (syncFor({ syncs, source: "linkedin_chrome", ownerId: partner.id })?.outcome ?? "no_run"),
      day_7_measured: measured,
      day_7_missing: day7.length - measured,
      best_engagement_per_view: best,
    };
  });
}

export type SnapshotRow = ReturnType<typeof teamSnapshot>[number];
