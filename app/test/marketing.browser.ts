import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import type { Locator, Page, Request, Route } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import type { ChannelRanking, QueuePost, VisualRevision } from "../src/ui/marketing.tsx";
import type { Ad, AdVersion, PaidAds, PaidScorecard } from "../src/ui/marketing-ads-model.ts";
import { marketingSlideSvg } from "../tests/fixtures/marketing-spatial.ts";
import { chromium } from "./browser-harness.ts";
import { docCompanionReads } from "./doc-companion-fixture.ts";
import { ownedServer } from "./fixture-probe.ts";

const id = (sequence: number) => `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
const week = "2026-11-30";
const now = new Date("2026-12-02T15:00:00Z");
const metrics = ["clicks", "comments", "follows", "reactions", "shares", "views"];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const previewPath = `/api/engine/marketing/media/${id(11)}`;
const previewPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAPAAAAEsCAAAAADYtWGuAAABQElEQVR42u3bgQAAAAjEwPyFEgsgjq+bwQGs+lkFDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAx8BDzPAgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGvgL2PAADAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA2eCPQ/AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMCZYM8DMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDBwJtjzAAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMHNkCFNiclx3BoOMAAAAASUVORK5CYII=",
  "base64",
);
const pdfPath = `/api/engine/marketing/media/${id(12)}`;
const previewPdf = Buffer.from(
  "JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA3MiA3Ml0gPj4KZW5kb2JqCnhyZWYKMCA0CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAwOSAwMDAwMCBuIAowMDAwMDAwMDU4IDAwMDAwIG4gCjAwMDAwMDAxMTUgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6ZSA0IC9Sb290IDEgMCBSID4+CnN0YXJ0eHJlZgoxODQKJSVFT0YK",
  "base64",
);

const check = (check_kind: string, result: string, score: number | null = null) => ({
  check_kind,
  provider: "example-provider",
  attempt: 1,
  result,
  score,
  threshold: score === null ? null : 0.5,
  word_count: 60,
  findings: [],
});
const ownerA = { id: id(91), slug: "partner_a", name: "Avery Example" };
const ownerB = { id: id(92), slug: "partner_b", name: "Blake Example" };
const ownerC = { id: id(93), slug: "partner_c", name: "Casey Example" };
const company = { id: id(94), slug: null, name: "Example Company" };
/** What the screen calls an owner: a partner's first name, a company's whole name. */
const shown = ({ slug, name }: { slug: string | null; name: string }) =>
  slug === null ? name : name.replace(/ .*/, "");
const surnamed = /(Avery|Blake|Casey) Example/;
const accounts = [
  { id: id(90), platform: "linkedin", handle: "example-dental-co", owner: ownerA },
  { id: id(97), platform: "facebook", handle: "example-partner-b", owner: ownerB },
  { id: id(98), platform: "linkedin", handle: "example-partner-c", owner: ownerC },
  { id: id(99), platform: "linkedin", handle: "example-company", owner: company },
  { id: id(100), platform: "instagram", handle: "example-instagram-a", owner: ownerA },
];
const person = (owner: typeof ownerA) => ({ ...owner, kind: "person" });
const connection = (state: string, parts: Record<string, unknown> = {}) => ({
  state,
  signed_in_at: state === "not_connected" ? null : "2026-10-09T16:00:00+00:00",
  expires_at: null,
  signed_in_by: state === "not_connected" ? null : { slug: ownerA.slug, name: ownerA.name },
  scopes: state === "not_connected" ? [] : ["openid", "profile", "w_member_social"],
  ...parts,
});
const socialAccount = (
  sequence: number,
  platform: string,
  handle: string,
  owner: Record<string, unknown>,
  direct_from: string | null,
  linked: ReturnType<typeof connection>,
  can_connect: boolean,
) => ({ id: id(sequence), platform, handle, owner, publisher: { direct_from }, connection: linked, can_connect });
const socialAccounts = [
  socialAccount(
    201,
    "linkedin",
    "example-partner-a",
    person(ownerA),
    "2026-12-07T06:00:00+00:00",
    connection("expiring", { expires_at: "2026-12-08T00:30:00+00:00" }),
    true,
  ),
  socialAccount(202, "linkedin", "example-partner-b", person(ownerB), null, connection("connected"), false),
  socialAccount(
    203,
    "facebook",
    "example-company-page",
    { ...company, kind: "company" },
    "2026-11-30T06:00:00+00:00",
    connection("connected"),
    true,
  ),
  socialAccount(
    204,
    "instagram",
    "example-company-photos",
    { ...company, kind: "company" },
    null,
    connection("not_connected"),
    true,
  ),
  socialAccount(
    205,
    "x",
    "example-partner-a-x",
    person(ownerA),
    null,
    connection("expired", { expires_at: "2026-11-28T16:00:00+00:00" }),
    true,
  ),
];
const media = (sequence: number, position = 1): QueuePost["media"][number] => ({
  position,
  document_id: id(sequence),
  media_type: "image/png",
  filename: `example-slide-${position}.png`,
});
const post = (sequence: number, parts: Record<string, unknown>) => {
  const media: QueuePost["media"] = [];
  return {
    id: id(sequence),
    social_account_id: id(90),
    account_handle: "example-dental-co",
    owner: ownerA,
    platform: "linkedin",
    format: "photo_set",
    scheduled_at: "2026-12-03T15:00:00+00:00",
    published_at: null,
    status: "scheduled",
    reason: null,
    approval_mode: "auto_window",
    approval_reasons: [],
    rotation_override_note: null,
    external_publisher: "blotato",
    can_review: true,
    text: { version: 1, body: `Example post ${sequence} for Example Metro practices.` },
    media,
    template: null,
    idea: null,
    quality_checks: [check("compliance_firewall", "passed"), check("ai_writing_detector", "passed", 0.2)],
    ...parts,
  };
};
const readings = (value: (metric: string) => number | null, source: string | null, reason: string | null = null) =>
  metrics.map((metric) => ({
    metric,
    value: value(metric),
    not_measured_reason: reason,
    source,
    taken_at: source ? "2026-11-27T15:00:00+00:00" : null,
  }));
const linkedInPost = (sequence: number, parts: Record<string, unknown>) => ({
  post_id: id(sequence),
  account_handle: "example-dental-co",
  owner: ownerA,
  published_at: "2026-11-20T15:00:00+00:00",
  text_preview: `Example LinkedIn post ${sequence} for Harbor City.`,
  can_review: true,
  has_hand_entry: false,
  day_7_complete: true,
  readings: readings(() => 40, "linkedin_chrome"),
  ...parts,
});
const measured = linkedInPost(60, {});
const handEntered = linkedInPost(61, {
  has_hand_entry: true,
  day_7_complete: false,
  readings: readings(() => null, "entered_by_hand", "not_shown"),
});
const missing = [
  linkedInPost(62, { day_7_complete: false, readings: readings(() => null, null) }),
  linkedInPost(63, { day_7_complete: false, readings: readings(() => null, "linkedin_chrome", "needs_sign_in") }),
];
const sync = (
  source: string,
  outcome: string,
  run_on = "2026-12-02",
  owner: typeof ownerA | null = source === "linkedin_chrome" ? ownerA : null,
) => ({
  source,
  owner,
  run_on,
  outcome,
  posts_read: outcome === "ok" ? 2 : 0,
  error: outcome === "failed" ? "page_changed" : null,
  started_at: `${run_on}T12:30:00+00:00`,
  finished_at: `${run_on}T12:35:00+00:00`,
});
const lesson = {
  item_id: id(70),
  kind: "lesson",
  private_to_user_id: null,
  version: 1,
  title: "Open with the practice owner's question",
  notes: "Example edits moved the question to the first line.",
  status: "proposed",
  changed_at: "2026-12-01T15:00:00+00:00",
};
const brief = {
  posts: [
    {
      id: id(80),
      social_account_id: id(90),
      platform: "linkedin",
      format: "photo_set",
      status: "published",
      design_template_id: id(8),
      idea_id: id(10),
      day_7: Object.fromEntries(metrics.map((metric) => [metric, { value: 20, not_measured_reason: null }])),
    },
    {
      id: id(81),
      social_account_id: id(100),
      platform: "instagram",
      format: "photo",
      status: "published",
      design_template_id: null,
      idea_id: null,
      day_7: null,
    },
  ],
  day_7: {
    accounts: [
      {
        id: id(90),
        platform: "linkedin",
        handle: "example-dental-co",
        posts: 1,
        best: {
          id: id(80),
          published_at: "2026-11-24T15:00:00+00:00",
          idea_id: id(10),
          design_template_id: id(8),
          engagement_per_view: 0.042,
          reading_age_hours: 168,
        },
        worst: {
          id: id(80),
          published_at: "2026-11-24T15:00:00+00:00",
          idea_id: id(10),
          design_template_id: id(8),
          engagement_per_view: 0.042,
          reading_age_hours: 168,
        },
      },
    ],
    ideas: [{ idea_id: id(10), posts: 1, engagement_per_view: 0.042, platform_post_counts: { linkedin: 1 } }],
    templates: [
      { design_template_id: id(8), posts: 1, engagement_per_view: 0.042, platform_post_counts: { linkedin: 1 } },
    ],
  },
  rotation: { locks: [], fatigued_templates: [], targets: [] },
  cold: {
    practice_types: ["orthodontics"],
    practice_stages: ["startup"],
    markets: [{ id: id(95), name: "Harbor City" }],
  },
  fuel: [],
  lessons: { revisions: [lesson], edits: [], cancellations: [], recurring_detector_findings: [] },
  demand: {
    links: [{ code: "abc1234", post_id: id(80), destination: "https://example.com/guide", human_clicks: 7 }],
    attributions: [{ party_id: id(96), post_id: id(80), how: "tracked_link", link_code: "abc1234" }],
  },
  // Widened from the empty literal so a test can name stale sources.
  stale_sources: [] as string[],
};

const partners = [ownerA, ownerB, ownerC, company].map((owner) => ({ ...owner, is_self: owner.id === ownerA.id }));
const emptyQueue = (posts: ReturnType<typeof post>[] = [], linkedin_day_7: ReturnType<typeof linkedInPost>[] = []) => ({
  week_start: week,
  partners,
  accounts,
  posts,
  linkedin_day_7,
  detector_summary: { total_checked: 4, passed: 2, flagged: 1, not_scored_short: 1 },
});
const emptyBrief = () => ({
  ...structuredClone(brief),
  posts: [],
  day_7: { accounts: [], ideas: [], templates: [] },
  lessons: { ...brief.lessons, revisions: [] },
  demand: { ...brief.demand, inquiries: [] },
});
const knowledgeRow = (sequence: number, topic: string, title: string, is_private = false, kind = "playbook") => ({
  item_id: id(sequence),
  version: 2,
  title,
  notes: `Example notes for ${title.toLowerCase()}.`,
  topic,
  effective_on: "2026-11-02",
  is_private,
  kind,
});
const voiceTitle = "Example Partner A writes short sentences";
const brainPath = "/api/engine/marketing/brain";
const pendingRow = (
  sequence: number,
  topic: string,
  title: string,
  status: "draft" | "proposed" = "draft",
  is_private = false,
) => ({
  item_id: id(sequence),
  version: 1,
  title,
  notes: `Example notes for ${title}.`,
  topic,
  status,
  is_private,
  kind: "playbook",
});
const claimDraft = pendingRow(71, "marketing_claims", "Example waiting claim");
const voiceDraft = pendingRow(72, "marketing_voice", "Example private voice draft", "draft", true);
const visualDraft = pendingRow(73, "marketing_visuals", "Example waiting visual rule", "proposed");
const brain = {
  week_start: week,
  // Widened from the empty literal so a test can add rankings.
  channel_rankings: [] as ChannelRanking[],
  averages: {
    ideas: [
      {
        idea_id: id(13),
        angle: "Harbor City second offices",
        hook: null,
        pillar: "Growth",
        posts: 2,
        engagement_per_view: 0.051,
        platform_post_counts: { linkedin: 2 },
      },
      {
        idea_id: id(10),
        angle: "Example Metro startup costs",
        hook: "What does a first office cost?",
        pillar: "Planning",
        posts: 1,
        engagement_per_view: 0.042,
        platform_post_counts: { linkedin: 1 },
      },
    ],
    templates: [
      {
        design_template_id: id(14),
        name: "Example older carousel",
        format: "document",
        posts: 3,
        engagement_per_view: 0.039,
        platform_post_counts: { linkedin: 2, instagram: 1 },
      },
    ],
  },
  knowledge: [
    knowledgeRow(31, "marketing_claims", "Quote lease counts only from closed deals"),
    knowledgeRow(32, "marketing_playbook", "Lead with the market, then the practice"),
    knowledgeRow(33, "marketing_visuals", "One headline per slide"),
    knowledgeRow(34, "marketing_voice", voiceTitle, true),
  ],
  pending: [
    claimDraft,
    voiceDraft,
    visualDraft,
    { ...pendingRow(70, "marketing_learning", lesson.title, "proposed"), kind: "lesson" },
  ],
};
const cooldown = (account: (typeof accounts)[number]) => ({
  social_account_id: account.id,
  platform: account.platform,
  handle: account.handle,
  owner: account.owner,
  last_used_at: "2026-11-26T15:00:00+00:00",
  free_after: "2026-12-17T15:00:00+00:00",
});
type TemplateRow = {
  id: string;
  name: string;
  format: string;
  is_approved: boolean;
  introduced_on: string;
  retired_on: string | null;
  fresh: boolean;
  preview: boolean;
  uses: { total: number; last_used_at: string | null };
  cooldowns: ReturnType<typeof cooldown>[];
  day_7: { posts: number; engagement_per_view: number } | null;
};
const template = (sequence: number, parts: Partial<TemplateRow>): TemplateRow => ({
  id: id(sequence),
  name: `Example template ${sequence}`,
  format: "document",
  is_approved: true,
  introduced_on: "2026-11-20",
  retired_on: null,
  fresh: true,
  preview: true,
  uses: { total: 0, last_used_at: null },
  cooldowns: [],
  day_7: null,
  ...parts,
});
const templates = [
  template(501, {
    name: "Harbor City quarterly carousel",
    cooldowns: accounts.slice(0, 2).map(cooldown),
    day_7: { posts: 2, engagement_per_view: 0.0391 },
    uses: { total: 3, last_used_at: "2026-11-26T15:00:00+00:00" },
  }),
  template(502, { name: "Example Dental opening story", is_approved: false }),
  template(503, { name: "Practice tour photo set", format: "photo_set", preview: false, fresh: false }),
  template(504, { name: "Single listing photo", format: "photo", is_approved: false, preview: false }),
];
const previewHeaders = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
  "x-content-type-options": "nosniff",
  "cache-control": "private, no-store",
};
const templatePreview = /^\/api\/engine\/marketing\/templates\/[^/]+\/preview$/;
const templateHtml =
  '<!doctype html><style>body{margin:0;background:#f6f2ea;font:96px sans-serif}</style><h1>Example slide</h1><img src="https://example.com/pixel.png" alt=""><script>fetch("https://example.com/beacon")</script>';

const adsPath = "/api/engine/marketing/ads";
const featuredPost = {
  id: id(201),
  handle: "Example Brokerage Page",
  format: "photo",
  published_at: "2026-12-01T15:00:00Z",
  text: "Example workspace post.",
} as const;
const featuredOffer = { slug: "lease_timeline_audit", label: "Lease timeline audit" };
const adVersion: AdVersion = {
  headline: "Workspace near Example City",
  call_to_action: "LEARN_MORE",
  special_ad_category: "none",
  audience: {
    places: [{ kind: "city", key: "2400001", name: "Example City", radius_miles: 25 }],
    age_min: 30,
    age_max: 65,
    interests: [{ id: "6003000000001", name: "Architecture" }],
  },
  placements: ["facebook", "instagram"],
  starts_at: "2026-12-07T14:00:00Z",
  ends_at: "2026-12-21T14:00:00Z",
  daily_cap_cents: 5000,
  lifetime_cap_cents: 50000,
  meta_daily_budget_cents: 2857,
};
const sampleAd = (sequence: number, name: string, status: Ad["status"]): Ad => ({
  id: id(sequence),
  name,
  status,
  reason: null,
  post: { id: featuredPost.id, handle: featuredPost.handle },
  tracked_link: `https://engine.example.test/go/example-${sequence}`,
  latest_version: 1,
  version: structuredClone(adVersion),
  spend: { today_cents: 1210, total_cents: 4210, measure: { state: "measured", read_at: "2026-12-02T14:45:00Z" } },
  pending_control: null,
});
const paidResults = {
  spend_cents: 15000,
  impressions: 18200,
  link_clicks: 240,
  human_clicks: 190,
  leads: 4,
  cost_per_lead_cents: 3750,
  page_views: 135,
  qualified_conversations: 2,
  cost_per_qualified_conversation_cents: 7500,
  spend_complete: true,
};

type Engine = {
  posts: (ReturnType<typeof post> & Partial<Pick<QueuePost, "paused_at" | "approved_latest" | "visual_revisions">>)[];
  linkedin: ReturnType<typeof linkedInPost>[];
  syncs: ReturnType<typeof sync>[];
  brief: typeof brief & { demand: { inquiries?: Inquiry[] } };
  brain: typeof brain;
  templates: typeof templates;
  socialAccounts: typeof socialAccounts;
  paidAds: PaidAds;
  paidScorecard: PaidScorecard;
  paidReads: string[];
  nextWeek: Promise<void>;
  /** Holds a GET until the returned promise settles. */
  gate: (pathname: string) => Promise<void>;
  failQueue?: boolean;
  failAds?: boolean;
  legacyBrain?: boolean;
  writes: { path: string; body: Record<string, unknown>; csrf: string | undefined }[];
};

type Inquiry = {
  link_code: string;
  post_id: string;
  ad_id: string | null;
  received_at: string;
  outcome: "new_lead" | "known_contact" | "needs_review";
};

function freshEngine(): Engine {
  return {
    posts: [
      post(1, {
        status: "drafted",
        approval_mode: "explicit_required",
        approval_reasons: ["new_template"],
        template: { id: id(8), name: "Example card", format: "photo_set", is_approved: false },
        media: [{ position: 1, document_id: id(11), media_type: "image/png", filename: "example-slide-1.png" }],
        idea: {
          id: id(10),
          angle: "Example Metro startup costs",
          hook: "What does a first office cost?",
          pillar: "Planning",
          is_exploration: false,
          builds_on_idea_id: id(9),
          what_changed: "Shorter hook",
          sources: [{ item_id: id(12), spike_key: null, title: "Example Metro growth playbook" }],
        },
        quality_checks: [
          check("compliance_firewall", "passed"),
          check("ai_writing_detector", "passed", 0.2),
          check("visual_layout", "passed"),
        ],
      }),
      post(2, {
        platform: "instagram",
        social_account_id: id(100),
        account_handle: "example-instagram-a",
        format: "video",
        scheduled_at: "2026-12-04T18:00:00+00:00",
        approval_mode: "explicit_required",
        approval_reasons: ["video"],
        approved_latest: true,
        text: { version: 2, body: "Example approved video caption." },
      }),
      post(3, {
        platform: "facebook",
        social_account_id: id(97),
        owner: ownerB,
        format: "photo",
        account_handle: "example-partner-b",
        scheduled_at: "2026-12-05T16:00:00+00:00",
        can_review: false,
      }),
    ],
    linkedin: [measured, handEntered],
    syncs: [sync("linkedin_chrome", "ok"), sync("meta_insights", "ok")],
    brief: structuredClone(brief),
    brain: structuredClone(brain),
    templates: structuredClone(templates),
    socialAccounts: structuredClone(socialAccounts),
    paidAds: {
      month: { month: "2026-12", ceiling_cents: 100000, committed_cents: 50000, spent_cents: 4210 },
      ads_connection: "ready",
      can_approve: true,
      ads: [],
      promotable_posts: [featuredPost],
    },
    paidScorecard: {
      month: "2026-12",
      ceiling_cents: null,
      paid: {
        spend_cents: 0,
        impressions: 0,
        link_clicks: 0,
        human_clicks: 0,
        leads: 0,
        cost_per_lead_cents: null,
        spend_complete: true,
      },
      organic: { human_clicks: 210, leads: 3 },
      ads: [],
    },
    paidReads: [],
    nextWeek: Promise.resolve(),
    gate: () => Promise.resolve(),
    writes: [],
  };
}

function answerAds(engine: Engine, route: Route, pathname: string, body: Record<string, unknown>) {
  const { paidAds } = engine;
  if (pathname === `${adsPath}/stop-all`) {
    const active = paidAds.ads.filter(({ status }) => ["approved", "launching", "live", "paused"].includes(status));
    for (const ad of active) {
      ad.status = "stopped";
      ad.reason = "partner_stop_all";
    }
    return route.fulfill({ status: 202, json: { stopped: active.length, pending: 0 } });
  }
  const [adId, endpoint] = pathname.slice(adsPath.length + 1).split("/");
  const ad = paidAds.ads.find(({ id }) => id === adId);
  if (pathname === adsPath && typeof body.version === "object" && body.version) {
    const draft = sampleAd(310, String(body.name), "draft");
    draft.version = { ...draft.version, ...body.version };
    paidAds.ads.unshift(draft);
    return route.fulfill({ status: 201, json: { ad_id: draft.id, version: 1, tracked_link: draft.tracked_link } });
  }
  if (!ad) return route.fulfill({ status: 404, json: { error: "not_found" } });
  if (endpoint === "versions" && typeof body.version === "object" && body.version) {
    ad.version = { ...ad.version, ...body.version };
    ad.latest_version++;
    return route.fulfill({ status: 201, json: { ad_id: ad.id, version: ad.latest_version } });
  }
  if (endpoint === "approval") {
    if (body.version !== ad.latest_version) return route.fulfill({ status: 409, json: { error: "stale_version" } });
    ad.status = "approved";
    return route.fulfill({ json: { ad_id: ad.id, status: ad.status, version: ad.latest_version } });
  }
  if (endpoint === "discard") {
    paidAds.ads = paidAds.ads.filter((row) => row !== ad);
    return route.fulfill({ json: { ad_id: ad.id, status: "discarded" } });
  }
  if (endpoint === "control" && body.action === "pause") {
    ad.status = "paused";
    ad.pending_control = { action: "pause" };
    return route.fulfill({ status: 202, json: { ad_id: ad.id, status: ad.status, control: "pending" } });
  }
  if (endpoint === "control" && body.action === "resume") {
    ad.status = "live";
    return route.fulfill({ json: { ad_id: ad.id, status: ad.status } });
  }
  if (endpoint === "control" && body.action === "stop") {
    ad.status = "stopped";
    ad.reason = "partner_stop";
    ad.pending_control = { action: "stop" };
    return route.fulfill({ status: 202, json: { ad_id: ad.id, status: ad.status, control: "pending" } });
  }
  return route.fulfill({ status: 400, json: { error: "invalid_ad" } });
}

function answerBrain(engine: Engine, route: Route, pathname: string, body: Record<string, unknown>) {
  const [, itemId, action] = pathname.slice(brainPath.length).split("/");
  if (itemId === "rules") {
    const saved = {
      ...knowledgeRow(
        600 + engine.writes.length,
        String(body.topic),
        String(body.title),
        body.topic === "marketing_voice",
      ),
      version: 1,
      notes: String(body.notes),
      effective_on: "2026-12-02",
    };
    engine.brain.knowledge.push(saved);
    return route.fulfill({ status: 201, json: saved });
  }
  const active = engine.brain.knowledge.find((row) => row.item_id === itemId);
  const pending = engine.brain.pending.find((row) => row.item_id === itemId);
  const proposedLesson = engine.brief.lessons.revisions.find((row) => row.item_id === itemId);
  const revision = pending ?? active ?? proposedLesson;
  if (!revision) return route.fulfill({ status: 404, json: { error: "not_found" } });
  if (action === "edit") {
    if (body.base_version !== revision.version)
      return route.fulfill({ status: 409, json: { error: "version_conflict" } });
    revision.version++;
    revision.title = String(body.title);
    revision.notes = String(body.notes);
    return route.fulfill({ json: revision });
  }
  if (Number(action) !== revision.version) return route.fulfill({ status: 409, json: { error: "version_conflict" } });
  if (body.decision === "retire") {
    engine.brain.knowledge = engine.brain.knowledge.filter((row) => row !== active);
    return route.fulfill({ json: { item_id: itemId, version: revision.version + 1, status: "retired" } });
  }
  if (body.decision === "approve" && pending && pending.topic !== "marketing_learning") {
    engine.brain.knowledge.push({ ...pending, effective_on: "2026-12-02" });
  }
  engine.brain.pending = engine.brain.pending.filter((row) => row !== pending);
  engine.brief.lessons.revisions = engine.brief.lessons.revisions.filter((row) => row !== proposedLesson);
  return route.fulfill({
    json: {
      item_id: itemId,
      version: revision.version,
      status: body.decision === "approve" ? "approved" : "declined",
    },
  });
}

async function answer(engine: Engine, route: Route) {
  const request = route.request();
  const url = new URL(request.url());
  if (request.method() === "GET") {
    // A held read answers with what the Engine had when it arrived.
    const scorecard = engine.paidScorecard;
    await engine.gate(url.pathname);
    if (url.pathname === adsPath) {
      engine.paidReads.push(url.pathname);
      if (engine.failAds) return route.fulfill({ status: 500, json: { error: "database_unavailable" } });
      return route.fulfill({ json: engine.paidAds });
    }
    if (url.pathname === `${adsPath}/scorecard`) {
      engine.paidReads.push(url.pathname + url.search);
      return route.fulfill({ json: scorecard });
    }
    if (url.pathname === pdfPath) return route.fulfill({ contentType: "application/pdf", body: previewPdf });
    if (url.pathname.startsWith("/api/engine/marketing/media/"))
      return route.fulfill({ contentType: "image/png", body: previewPng });
    if (templatePreview.test(url.pathname)) return route.fulfill({ headers: previewHeaders, body: templateHtml });
    if (url.pathname === "/api/engine/marketing/templates")
      return route.fulfill({ json: { as_of: "2026-12-02", templates: engine.templates } });
    if (url.pathname === brainPath) {
      if (engine.legacyBrain) {
        const { pending: _pending, ...legacy } = engine.brain;
        return route.fulfill({ json: legacy });
      }
      return route.fulfill({ json: engine.brain });
    }
    if (url.pathname === "/api/engine/marketing/syncs") return route.fulfill({ json: { syncs: engine.syncs } });
    if (url.pathname === "/api/engine/marketing/accounts")
      return route.fulfill({ json: { accounts: engine.socialAccounts } });
    if (url.pathname === "/api/engine/marketing/week")
      return route.fulfill({ json: url.searchParams.get("week") === week ? engine.brief : emptyBrief() });
    if (url.pathname === "/api/engine/marketing/queue") {
      if (engine.failQueue) return route.fulfill({ status: 500, json: { error: "database_unavailable" } });
      if (url.searchParams.get("week") !== week) {
        await engine.nextWeek;
        return route.fulfill({ json: { ...emptyQueue(), week_start: url.searchParams.get("week") } });
      }
      return route.fulfill({
        json: emptyQueue(engine.posts, engine.linkedin),
      });
    }
    return route.fulfill({ status: 404, json: { error: "not_found" } });
  }
  const body: Record<string, unknown> = request.postData() ? request.postDataJSON() : {};
  engine.writes.push({ path: url.pathname, body, csrf: request.headers()["x-carr-csrf"] });
  if (url.pathname === adsPath || url.pathname.startsWith(`${adsPath}/`))
    return answerAds(engine, route, url.pathname, body);
  if (url.pathname.startsWith(`${brainPath}/`)) return answerBrain(engine, route, url.pathname, body);
  const disconnected = engine.socialAccounts.find(
    (account) => url.pathname === `/api/engine/marketing/accounts/${account.id}/disconnect`,
  );
  if (disconnected) {
    disconnected.connection = connection("not_connected");
    return route.fulfill({ json: { disconnected: true } });
  }
  const [, action, position] = /\/posts\/[^/]+\/([a-z0-9-]+)(?:\/(\d+))?$/.exec(url.pathname) ?? [];
  const target = engine.posts.find((row) => url.pathname.includes(row.id));
  if (target && (action === "approval" || (action === "text" && body.approve))) {
    const refused = target.paused_at
      ? "post_paused"
      : target.visual_revisions?.some(({ status }) => status === "open")
        ? "visual_revision_open"
        : null;
    if (refused) return route.fulfill({ status: 409, json: { error: refused } });
  }
  if (target && action === "approval") {
    assert.equal(body.text_version, target.text.version);
    target.status = "scheduled";
    target.approved_latest = true;
    return route.fulfill({ json: { id: target.id, status: "scheduled", text_version: body.text_version } });
  }
  if (target && action === "text") {
    if (body.base_version !== target.text.version)
      return route.fulfill({ status: 409, json: { error: "version_conflict" } });
    target.text = { version: target.text.version + 1, body: String(body.body) };
    target.approved_latest = body.approve === true;
    if (target.approved_latest) target.status = "scheduled";
    else if (target.approval_mode === "explicit_required") target.status = "drafted";
    return route.fulfill({
      status: 201,
      json: { id: target.id, status: target.status, text_version: target.text.version, body: body.body },
    });
  }
  if (target && action === "pause") {
    assert.equal(typeof body.paused, "boolean");
    target.paused_at = body.paused ? now.toISOString() : null;
    if (body.paused) {
      target.status = "drafted";
      target.approved_latest = false;
    }
    return route.fulfill({ json: { id: target.id, status: target.status, paused_at: target.paused_at } });
  }
  if (target && action === "schedule") {
    const scheduled = new Date(String(body.scheduled_at));
    if (scheduled <= now) return route.fulfill({ status: 422, json: { error: "past_schedule" } });
    target.scheduled_at = scheduled.toISOString();
    return route.fulfill({ json: { scheduled_at: target.scheduled_at } });
  }
  if (target && action === "visual-revision") {
    if (!uuid.test(String(body.idempotency_key)))
      return route.fulfill({ status: 400, json: { error: "invalid_review" } });
    if (request.method() === "DELETE") {
      target.visual_revisions =
        target.visual_revisions?.filter((revision) => revision.position !== Number(position)) ?? [];
      return route.fulfill({ json: { id: target.id, position: Number(position), dismissed: true } });
    }
    const image = target.media.find(({ position }) => position === body.position);
    assert.ok(image);
    assert.ok(Array.isArray(body.annotations));
    target.visual_revisions = [
      {
        id: id(500),
        position: image.position,
        document_id: image.document_id,
        status: "open",
        note: typeof body.note === "string" ? body.note : null,
        annotations: body.annotations,
        requested_at: now.toISOString(),
        replaced_document_id: null,
        resolved_at: null,
      },
    ];
    target.status = "drafted";
    target.approved_latest = false;
    return route.fulfill({ json: { id: target.id, status: target.status, revision: target.visual_revisions[0] } });
  }
  if (action === "day-7-readings") {
    engine.linkedin = engine.linkedin.filter((row) => !url.pathname.includes(row.post_id));
    return route.fulfill({
      status: 201,
      json: {
        post_id: id(62),
        source: "entered_by_hand",
        taken_at: "2026-11-27T15:00:00+00:00",
        readings: body.readings,
      },
    });
  }
  return route.fulfill({ status: 404, json: { error: "not_found" } });
}

const viewports = [
  { name: "desktop", viewport: { width: 1280, height: 900 }, hasTouch: false },
  { name: "phone", viewport: { width: 390, height: 844 }, hasTouch: true },
] as const;

type Layout = { name: string; viewport: { width: number; height: number }; hasTouch: boolean };

async function marketingWorker() {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(undefined, fileURLToPath(new URL("../", import.meta.url))),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: { fetch: () => Promise.resolve(new Response()) },
    },
  });
  return { url: server.origin, stop: () => server.close() };
}

async function openMarketing(
  t: TestContext,
  layout: Layout,
  engine: Engine,
  query = "view=list",
  refusals: string[] = [],
  theme: "light" | "dark" = "light",
  worker = false,
) {
  const server = worker ? await marketingWorker() : await ownedServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: layout.viewport, hasTouch: layout.hasTouch, reducedMotion: "reduce" });
  page.setDefaultTimeout(4500);
  const problems: string[] = [];
  const apiPaths: string[] = [];
  page.on("console", (message) => {
    // The browser logs every refused request; the response listener below checks those against `refusals`.
    // A template preview logs its own blocked scripts and images, which is the sandbox working.
    if (
      message.type() === "error" &&
      !message.text().startsWith("Failed to load resource") &&
      !templatePreview.test(new URL(message.location().url || "about:blank").pathname)
    )
      problems.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("response", (response) => {
    const refusal = `${response.status()} ${new URL(response.url()).pathname}`;
    if (response.status() >= 400 && !refusals.includes(refusal)) problems.push(`response ${refusal}`);
  });
  page.on("request", (request: Request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/")) apiPaths.push(pathname);
  });
  if (worker) {
    await page.exposeFunction("reportMarketingCsp", (directive: string) => problems.push(`CSP: ${directive}`));
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (event) => {
        Reflect.get(window, "reportMarketingCsp")(event.effectiveDirective);
      });
    });
  }
  await page.clock.setFixedTime(now);
  await page.addInitScript((theme) => {
    // Playwright runs init scripts in every frame, including sandboxed previews that have no storage.
    if (window.top !== window) return;
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
  }, theme);
  await page.route("https://**", (route) => route.abort());
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/api/**", (route) => answer(engine, route));
  t.after(() => {
    assert.deepEqual(problems, [], "no console or page errors");
    assert.deepEqual(
      apiPaths.filter(
        (path) =>
          !/^\/api\/engine\/(marketing|knowledge)\//.test(path) &&
          !/^\/api\/engine\/doc\/(link|workflows|shares|conversations|watches)$/.test(path),
      ),
      [],
      "only Marketing and Knowledge Engine requests",
    );
  });
  const response = await page.goto(`${server.url}/marketing?mode=live&${query}`);
  if (worker) {
    assert.equal(response?.status(), 200);
    const csp = response?.headers()["content-security-policy"] ?? "";
    assert.match(csp, /script-src 'self'/);
    assert.doesNotMatch(csp, /'unsafe-eval'|'unsafe-inline'/);
    assert.match(response?.headers()["permissions-policy"] ?? "", /microphone=\(self\)/);
  }
  return page;
}

const noOverflow = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth && document.body.scrollWidth <= window.innerWidth,
  );
const queueRow = (page: Page, text: RegExp) =>
  page.getByRole("navigation", { name: "Posts" }).getByRole("button", { name: text });
const detail = (page: Page) => page.getByRole("article", { name: "Post detail" });
const paneButtons = (page: Page) =>
  detail(page)
    .getByRole("button")
    .evaluateAll((buttons) => buttons.map((button) => button.textContent?.trim() || button.getAttribute("aria-label")));
const band = (page: Page) => page.getByRole("group", { name: "Marketing controls" });
const reviewFilter = (page: Page) => band(page).getByRole("button", { name: /^\d+ needs? approval$/ });
const toast = (page: Page) => page.locator("#toast");
async function filterBy(page: Page, name: string) {
  await band(page).getByRole("button", { name: "Filter", exact: true }).click();
  await page
    .getByRole("group", { name: /^(Channel|Status)$/ })
    .getByRole("menuitemradio", { name, exact: true })
    .click();
}

for (const layout of viewports) {
  test(`approving a drafted post marks it approved on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    const page = await openMarketing(t, layout, engine);
    await queueRow(page, /Example post 1 for/).click();
    await detail(page).getByText("Needs approval", { exact: true }).waitFor();
    const preview = detail(page).getByRole("img", { name: "Slide 1", exact: true });
    await preview.waitFor();
    assert.equal(await preview.getAttribute("src"), previewPath);
    await preview.evaluate((image) => {
      if (!(image instanceof HTMLImageElement)) throw new Error("Expected an image");
      return image.decode();
    });
    await detail(page).getByText("All checks passed", { exact: true }).click();
    await detail(page).getByText("Firewall: passed", { exact: true }).waitFor();
    await detail(page).getByText("AI writing: passed 20", { exact: true }).waitFor();
    await detail(page).getByText("Visual check: passed", { exact: true }).waitFor();
    await detail(page).getByText("An earlier idea: Shorter hook", { exact: true }).waitFor();
    await detail(page).getByRole("button", { name: "Approve", exact: true }).click();
    await toast(page).getByText("Approved.", { exact: true }).waitFor();
    await queueRow(page, /Example post 1 for/)
      .getByText("Approved", { exact: true })
      .waitFor();
    // Nothing else waits, so the pane gives way to the week.
    await detail(page).waitFor({ state: "detached" });
    assert.equal(param(page, "post"), null);
    assert.equal(engine.writes.length, 1);
    assert.equal(engine.writes[0]?.path, `/api/engine/marketing/posts/${id(1)}/approval`);
    assert.equal(engine.writes[0]?.body.text_version, 1);
    assert.match(String(engine.writes[0]?.body.idempotency_key), uuid);
    assert.ok(await noOverflow(page), "no horizontal overflow");

    // Undo saves the same words as a new, unapproved version and brings the post back.
    await toast(page).getByRole("button", { name: "Undo", exact: true }).click();
    await detail(page).getByText("Needs approval", { exact: true }).waitFor();
    assert.equal(param(page, "post"), id(1));
    assert.equal(engine.writes[1]?.path, `/api/engine/marketing/posts/${id(1)}/text`);
    assert.deepEqual(
      { ...engine.writes[1]?.body, idempotency_key: "key" },
      { idempotency_key: "key", base_version: 1, body: "Example post 1 for Example Metro practices." },
    );
  });

  test(`a document post embeds the PDF and links to it on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    engine.posts.push(
      post(4, {
        format: "document",
        media: [{ position: 1, document_id: id(12), media_type: "application/pdf", filename: "example-slides.pdf" }],
      }),
    );
    const page = await openMarketing(t, layout, engine);
    const response = page.waitForResponse((response) => new URL(response.url()).pathname === pdfPath);
    await queueRow(page, /Example post 4 for/).click();
    assert.equal((await response).status(), 200);
    const preview = detail(page).locator('iframe[title="example-slides.pdf"]');
    await preview.waitFor();
    assert.equal(await preview.getAttribute("src"), pdfPath);
    const fallback = detail(page).getByRole("link", { name: "Open example-slides.pdf" });
    await fallback.waitFor();
    assert.equal(await fallback.getAttribute("href"), pdfPath);
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });

  test(`cancelled posts show readable reasons on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    const reasons = [
      ["approval_missing", "not approved in time"],
      ["handoff_missing", "not handed to the scheduler"],
      ["Replace with next week's post.", "Replace with next week's post."],
    ] as const;
    engine.posts = reasons.map(([reason], index) => post(index + 1, { status: "cancelled", reason }));
    const page = await openMarketing(t, layout, engine);
    for (const [index, [, label]] of reasons.entries()) {
      const row = queueRow(page, new RegExp(`Example post ${index + 1} for`));
      await row.getByText(`Cancelled: ${label}`, { exact: true }).waitFor();
      await row.click();
      await detail(page).getByText(`Cancelled: ${label}`, { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await detail(page).waitFor({ state: "detached" });
    }
    assert.equal(await page.getByText(/approval_missing|handoff_missing/).count(), 0);
  });

  test(`editing an approved explicit post needs approval again on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    const page = await openMarketing(t, layout, engine);
    await queueRow(page, /Instagram/).click();
    await detail(page).getByText("Approved", { exact: true }).waitFor();
    await detail(page).getByRole("button", { name: "Edit", exact: true }).click();
    await detail(page).getByLabel("Caption").fill("Example approved video caption, shorter.");
    await detail(page).getByRole("button", { name: "Save draft", exact: true }).click();
    await detail(page).getByText("Needs approval", { exact: true }).waitFor();
    assert.deepEqual(
      { ...engine.writes[0]?.body, idempotency_key: "key" },
      { idempotency_key: "key", base_version: 2, body: "Example approved video caption, shorter." },
    );
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });

  test(`flagged caption edits show wording cues and survive a scheduled edit refusal on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    const path = `/api/engine/marketing/posts/${id(2)}/text`;
    const page = await openMarketing(t, layout, engine, "view=list", [`422 ${path}`]);
    await page.route(`**${path}`, async (route) => {
      const body = route.request().postDataJSON();
      if (body.body === "Unlock new opportunities.")
        return route.fulfill({ status: 422, json: { error: "writing_flagged" } });
      return route.fallback();
    });
    await queueRow(page, /Instagram/).click();
    const pane = detail(page);
    await pane.getByRole("button", { name: "Edit", exact: true }).click();
    const field = pane.getByLabel("Caption");
    const cues = pane.getByRole("complementary", { name: "Wording suggestions" });
    await field.fill("Unlock new opportunities.");
    await expect(cues).toContainText("Name the concrete benefit");
    await pane.getByRole("button", { name: "Save draft", exact: true }).click();
    await pane.getByText(/Revise the wording before/).waitFor();
    await expect(field).toHaveValue("Unlock new opportunities.");
    if (process.env.VOICE_SCREENSHOTS)
      await page.screenshot({ path: `${process.env.VOICE_SCREENSHOTS}/marketing-${layout.name}.png` });
    await field.fill("Check the lease before Friday.");
    await expect(cues).toHaveCount(0);
    await pane.getByRole("button", { name: "Save draft", exact: true }).click();
    await pane.getByText("Text saved.", { exact: true }).waitFor();
  });

  test(`a version conflict reloads the post and keeps typed text on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    const page = await openMarketing(t, layout, engine, "view=list", [`409 /api/engine/marketing/posts/${id(2)}/text`]);
    await queueRow(page, /Instagram/).click();
    await detail(page).getByRole("button", { name: "Edit", exact: true }).click();
    const typed = "Example caption typed while the other partner edited.";
    await detail(page).getByLabel("Caption").fill(typed);
    const changed = engine.posts[1];
    assert.ok(changed);
    changed.text = { version: 3, body: "Example caption from the other partner." };
    await detail(page).getByRole("button", { name: "Save draft", exact: true }).click();
    await detail(page)
      .getByText(/This post changed while you were editing/)
      .waitFor();
    assert.equal(await detail(page).getByLabel("Caption").inputValue(), typed);
    await detail(page).getByRole("button", { name: "Save draft", exact: true }).click();
    await detail(page).getByText("Text saved.", { exact: true }).waitFor();
    assert.deepEqual(
      engine.writes.map(({ body }) => body.base_version),
      [2, 3],
    );
    assert.equal(changed.text.body, typed);
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });

  test(`Marketing starts with Mine and switches across three partners on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    engine.posts.push(
      post(4, { social_account_id: id(98), account_handle: "example-partner-c", owner: ownerC, can_review: false }),
      post(5, { social_account_id: id(99), account_handle: "example-company", owner: company }),
    );
    for (const [index, owner] of [ownerB, ownerC, company].entries()) {
      engine.linkedin.push(
        linkedInPost(64 + index, {
          owner,
          account_handle: `example-day-7-${index}`,
          can_review: owner === company,
          day_7_complete: false,
          readings: readings(() => null, null),
        }),
      );
    }
    for (const [index, account] of accounts.slice(1, 4).entries()) {
      const prior = brief.posts[0];
      const measured = brief.day_7.accounts[0];
      assert.ok(prior && measured);
      const idOfPost = id(110 + index);
      engine.brief.posts.push({ ...prior, id: idOfPost, social_account_id: account.id });
      engine.brief.day_7.accounts.push({
        ...measured,
        ...account,
        best: { ...measured.best, id: idOfPost },
        worst: { ...measured.worst, id: idOfPost },
      });
    }
    const page = await openMarketing(t, layout, engine);
    const choose = (name: string) => choosePartner(page, name);
    const tab = (name: string) => openView(page, name);
    await queueRow(page, /Example post 1 for/).click();
    await detail(page).getByRole("button", { name: "Approve", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await assertSelectedPartner(page, "Mine");
    await queueRow(page, /Example post 5 for/).waitFor();
    assert.equal(await queueRow(page, /Example post [34] for/).count(), 0);

    await tab("LinkedIn numbers");
    await page.getByRole("form", { name: "One-week numbers for LinkedIn · Example Company" }).waitFor();
    assert.equal(await page.getByText(/Example LinkedIn post 6[45] for/).count(), 0);
    await tab("Scorecard");
    await page.getByText("2 of 3 published posts", { exact: true }).waitFor();
    const topAndBottom = page.getByRole("region", { name: "Top and bottom posts" });
    assert.equal(await topAndBottom.getByText(/example-partner-[bc]/).count(), 0);

    const reads: string[] = [];
    page.on("request", (request) => {
      const pathname = new URL(request.url()).pathname;
      if (/\/marketing\/(queue|week)$/.test(pathname)) reads.push(pathname);
    });

    await tab("Queue");
    await choose("All");
    assert.equal(new URL(page.url()).searchParams.get("partner"), "all");
    for (const [owner, hint] of [
      [ownerA, "Example post 1"],
      [ownerB, "Example post 3"],
      [ownerC, "Example post 4"],
      [company, "Example post 5"],
    ] as const)
      await queueRow(page, new RegExp(hint)).getByText(shown(owner), { exact: true }).waitFor();
    assert.equal(await detail(page).getByRole("button", { name: "Approve", exact: true }).count(), 0);
    await queueRow(page, /Example post 3 for/).click();
    await detail(page).getByText("Blake", { exact: true }).waitFor();
    await detail(page).getByText("Read only. Owned by Blake.", { exact: true }).waitFor();
    assert.equal(await page.getByText(surnamed).count(), 0, "Queue and review show no surname");
    // A read-only post has no editing or approval controls.
    assert.deepEqual(await paneButtons(page), ["Ask Doc", "Close", "Full", "Feed"]);
    await page.keyboard.press("Escape");
    await tab("LinkedIn numbers");
    const missingNumbers = page.getByRole("list", { name: "Missing one-week numbers" });
    for (const name of [/^LinkedIn · Blake · published/, /^LinkedIn · Casey · published/])
      await missingNumbers.getByText(name).waitFor();
    await missingNumbers.getByText(/^LinkedIn · Example Company · published/).waitFor();
    assert.equal(await page.getByRole("form", { name: /One-week numbers for/ }).count(), 0);
    await tab("Scorecard");
    await page.getByText("4 of 5 published posts", { exact: true }).waitFor();
    assert.deepEqual(await topAndBottom.locator(".marketing-row-title").allTextContents(), [
      "LinkedIn · Avery",
      "Facebook · Blake",
      "LinkedIn · Casey",
      "LinkedIn · Example Company",
      "Instagram · Avery",
    ]);
    assert.equal(await page.getByText(surnamed).count(), 0, "Scorecard shows no surname");
    await tab("Brain & voice");
    await page.getByRole("listitem", { name: lesson.title }).waitFor();
    assert.equal(await page.getByRole("listitem", { name: lesson.title }).getByRole("button").count(), 0);
    await tab("Scorecard");
    assert.ok(await noOverflow(page), "no horizontal overflow in All partners");

    await choose("Casey");
    assert.equal(new URL(page.url()).searchParams.get("partner"), ownerC.slug);
    await page.getByText("1 of 1 published posts", { exact: true }).waitFor();
    await topAndBottom.getByText("LinkedIn · Casey", { exact: true }).waitFor();
    assert.equal(await topAndBottom.getByRole("listitem").count(), 1);
    await tab("LinkedIn numbers");
    await page.getByText("Waiting on Casey's numbers.", { exact: true }).waitFor();
    assert.equal(await page.getByRole("list", { name: "Missing one-week numbers" }).getByRole("listitem").count(), 1);
    await tab("Queue");
    await queueRow(page, /Example post 4 for/).waitFor();
    assert.equal(await page.getByRole("navigation", { name: "Posts" }).getByRole("button").count(), 1);
    assert.deepEqual(reads, [], "switching tabs and partner views reuses the initial reads");
    assert.ok(await noOverflow(page), "no horizontal overflow");

    const direct = new URL(page.url());
    direct.searchParams.set("partner", ownerB.id);
    await page.goto(direct.href);
    await queueRow(page, /Example post 3 for/).waitFor();
    await assertSelectedPartner(page, "Blake");
    await choose(company.name);
    assert.equal(new URL(page.url()).searchParams.get("partner"), company.id);
    await queueRow(page, /Example post 5 for/).waitFor();
    assert.equal(await page.getByRole("navigation", { name: "Posts" }).getByRole("button").count(), 1);
    await choose("Mine");
    assert.equal(new URL(page.url()).searchParams.has("partner"), false);
    await queueRow(page, /Example post 1 for/).waitFor();
    assert.equal(await queueRow(page, /Example post [34] for/).count(), 0);
  });

  test(`a current LinkedIn sync with nothing missing shows one quiet line on ${layout.name}`, async (t) => {
    const page = await openMarketing(t, layout, freshEngine(), "tab=linkedin");
    await page.getByText("LinkedIn sync: Today", { exact: true }).waitFor();
    await page.getByText("Meta sync: Today", { exact: true }).waitFor();
    assert.equal(await page.locator("#marketing").locator("input, select, textarea").count(), 0);
    assert.equal(await page.getByText(/Sign in to LinkedIn/).count(), 0);
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });

  test(`a LinkedIn sign-in stop shows the notice and a form per missing post on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    engine.syncs = [sync("linkedin_chrome", "needs_sign_in"), sync("meta_insights", "ok", "2026-12-01")];
    engine.linkedin = [...missing, measured, handEntered];
    const page = await openMarketing(t, layout, engine, "tab=linkedin");
    await page
      .getByText("Sign in to LinkedIn in Chrome on the office Mac so your LinkedIn numbers keep syncing.")
      .waitFor();
    const forms = page.getByRole("form", { name: /One-week numbers for/ });
    await forms.first().waitFor();
    assert.equal(await forms.count(), missing.length);
    assert.equal(
      await page.getByRole("form", { name: "One-week numbers for LinkedIn · Avery", exact: true }).count(),
      missing.length,
      "a partner's form is named for the partner, not the handle",
    );
    const form = forms.first();
    for (const metric of ["Views", "Reactions", "Comments", "Shares", "Follows"])
      await form.getByLabel(`${metric} number`).fill("12");
    await form.getByRole("button", { name: "Save numbers", exact: true }).click();
    await form.getByRole("alert").getByText("Enter a whole number or choose a reason for clicks.").waitFor();
    assert.equal(engine.writes.length, 0, "a blank metric sends nothing");
    await form.getByLabel("Clicks not measured reason").selectOption("not_shown");
    await form.getByRole("button", { name: "Save numbers", exact: true }).click();
    await page.getByText("One-week numbers saved.", { exact: true }).waitFor();
    assert.equal(engine.writes.length, 1);
    assert.equal(engine.writes[0]?.path, `/api/engine/marketing/posts/${id(62)}/day-7-readings`);
    assert.deepEqual(engine.writes[0]?.body.readings, {
      views: 12,
      reactions: 12,
      comments: 12,
      shares: 12,
      clicks: { not_measured_reason: "not_shown" },
      follows: 12,
    });
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });

  test(`a changed LinkedIn page shows its notice on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    engine.syncs = [sync("linkedin_chrome", "failed"), sync("meta_insights", "ok")];
    engine.socialAccounts = engine.socialAccounts.filter(({ connection }) => connection.state !== "expired");
    const page = await openMarketing(t, layout, engine);
    await band(page).getByText("LinkedIn sync stopped", { exact: true }).waitFor();
    await openView(page, "LinkedIn numbers");
    await page
      .getByText("LinkedIn changed its layout, so the LinkedIn stats pull stopped (page changed).", { exact: true })
      .waitFor();
  });

  test(`approving a proposed lesson settles it inside Marketing on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    engine.brain.pending = engine.brain.pending.filter((item) => item.item_id !== lesson.item_id);
    const page = await openMarketing(t, layout, engine, "tab=scorecard");
    await page.getByText("1 of 2 published posts", { exact: true }).waitFor();
    await page.getByText("Photo set", { exact: true }).waitFor();
    assert.equal(await page.getByRole("region", { name: "Cold audiences" }).count(), 0);
    assert.equal(await page.getByRole("region", { name: "Proposed lessons" }).count(), 0, "lessons left Scorecard");
    await openView(page, "Brain & voice");
    const proposal = page.getByRole("listitem", { name: lesson.title });
    await proposal.getByRole("button", { name: "Approve", exact: true }).click();
    await page.getByText("Approved.", { exact: true }).waitFor();
    await proposal.waitFor({ state: "detached" });
    assert.equal(engine.writes[0]?.path, `${brainPath}/${lesson.item_id}/1/decision`);
    assert.deepEqual(
      { ...engine.writes[0]?.body, idempotency_key: "key" },
      { idempotency_key: "key", decision: "approve" },
    );
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });
}

const summary = (page: Page) => page.getByRole("complementary", { name: "Week summary" });
const calendar = (page: Page) => page.getByRole("region", { name: "Week calendar" });
const card = (page: Page, text: RegExp) => calendar(page).getByRole("button", { name: text });
const workspace = (page: Page) => page.locator('[aria-label="Review workspace"]');
const partnerButton = (page: Page, name: string) =>
  page.getByRole("group", { name: "Partner view" }).getByRole("button", { name, exact: true });
const phoneLayout = (page: Page) =>
  page.evaluate(
    () => matchMedia("(max-width: 760px), (hover: none) and (pointer: coarse) and (max-width: 1023px)").matches,
  );
async function partnerMenuItem(page: Page, name: string) {
  await band(page).getByRole("button", { name: "Filter", exact: true }).click();
  return page.getByRole("group", { name: "Partner", exact: true }).getByRole("menuitemradio", { name, exact: true });
}
const isScope = (name: string) => name === "All" || name === "Mine";
async function choosePartner(page: Page, name: string) {
  const control =
    (await phoneLayout(page)) || !isScope(name) ? await partnerMenuItem(page, name) : partnerButton(page, name);
  await control.click();
}
async function assertSelectedPartner(page: Page, name: string) {
  if (await phoneLayout(page)) {
    const selected = await partnerMenuItem(page, name);
    await selected.waitFor();
    assert.equal(await selected.getAttribute("aria-checked"), "true");
    await page.keyboard.press("Escape");
  } else if (isScope(name)) {
    assert.equal(await partnerButton(page, name).getAttribute("aria-pressed"), "true");
  } else {
    await band(page)
      .getByRole("button", { name: `Remove ${name} filter`, exact: true })
      .waitFor();
  }
}
const param = (page: Page, key: string) => new URL(page.url()).searchParams.get(key);

/** Text nodes inside Marketing whose color, composited over the backgrounds beneath it, falls below 4.5:1. */
const lowContrast = (page: Page) =>
  page.evaluate(() => {
    type Rgba = [number, number, number, number];
    const parse = (value: string): Rgba | null => {
      const rgb = /^rgba?\(([^)]+)\)$/.exec(value)?.[1];
      const srgb = /^color\(srgb ([^)]+)\)$/.exec(value)?.[1];
      const parts = (rgb ?? srgb)
        ?.split(/[\s,/]+/)
        .filter(Boolean)
        .map(Number);
      if (!parts || parts.length < 3) return null;
      const scale = rgb ? 255 : 1;
      return [(parts[0] ?? 0) / scale, (parts[1] ?? 0) / scale, (parts[2] ?? 0) / scale, parts[3] ?? 1];
    };
    const over = (top: Rgba, bottom: Rgba): Rgba => [
      top[0] * top[3] + bottom[0] * (1 - top[3]),
      top[1] * top[3] + bottom[1] * (1 - top[3]),
      top[2] * top[3] + bottom[2] * (1 - top[3]),
      1,
    ];
    const background = (element: Element) => {
      const layers: Rgba[] = [];
      for (let node: Element | null = element; node; node = node.parentElement) {
        const color = parse(getComputedStyle(node).backgroundColor);
        if (color && color[3] > 0) layers.push(color);
        if (color && color[3] >= 1) break;
      }
      return layers.reduceRight<Rgba>((below, layer) => over(layer, below), [1, 1, 1, 1]);
    };
    const channel = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    const luminance = ([r, g, b]: Rgba) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    const failures: string[] = [];
    const measure = (element: Element, text: string) => {
      if (element.closest(":disabled")) return;
      const box = element.getBoundingClientRect();
      if (!box.width || !box.height || !element.checkVisibility()) return;
      const color = parse(getComputedStyle(element).color);
      if (!color) return;
      const below = luminance(background(element));
      const ink = luminance(over(color, background(element)));
      const ratio = (Math.max(ink, below) + 0.05) / (Math.min(ink, below) + 0.05);
      if (ratio < 4.5) failures.push(`${text.slice(0, 48)} ${ratio.toFixed(2)}`);
    };
    for (const root of ["marketing", "marketingHeader", "marketingTabs", "marketingBand"].map((id) =>
      document.getElementById(id),
    )) {
      if (!root) continue;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const element = node.parentElement;
        const text = node.textContent?.trim();
        if (element && text) measure(element, text);
      }
      for (const input of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
        ":is(.marketing-brain-form, .marketing-ad-form, .marketing-editor, .marketing-annotator) :is(input, select, textarea)",
      ))
        if (input.value) measure(input, input.value);
    }
    return failures;
  });

function controlRoomEngine() {
  const engine = freshEngine();
  engine.posts.push(
    post(5, { social_account_id: id(99), account_handle: "example-company", owner: company, approved_latest: true }),
    post(6, {
      status: "drafted",
      approval_mode: "explicit_required",
      approval_reasons: ["quality_warning"],
      scheduled_at: "2026-12-02T20:00:00+00:00",
      format: "document",
      media: [21, 22, 23].map((sequence, index) => ({
        position: index + 1,
        document_id: id(sequence),
        media_type: "image/png",
        filename: `example-slide-${index + 1}.png`,
      })),
      quality_checks: [
        { ...check("ai_writing_detector", "flagged", 0.62), word_count: 64, findings: ["Combined text tokens 12-48"] },
        { ...check("visual_layout", "passed"), findings: [{ pattern: "Text stays inside the safe margins" }] },
        check("writing_lint", "not_scored_short"),
      ],
      idea: {
        id: id(13),
        angle: "Harbor City second offices",
        hook: null,
        pillar: null,
        is_exploration: true,
        builds_on_idea_id: null,
        what_changed: null,
        sources: [
          { item_id: id(12), spike_key: null, title: "Example Metro growth playbook" },
          { item_id: id(15), spike_key: null, title: null },
          { item_id: null, spike_key: "example-spike", title: null },
        ],
      },
    }),
    post(7, {
      platform: "instagram",
      social_account_id: id(100),
      account_handle: "example-instagram-a",
      scheduled_at: "2026-12-05T15:00:00+00:00",
      approved_latest: true,
      media: [{ position: 1, document_id: id(12), media_type: "application/pdf", filename: "example-guide.pdf" }],
    }),
  );
  engine.syncs = [
    sync("linkedin_chrome", "ok"),
    sync("linkedin_chrome", "needs_sign_in", "2026-12-02", ownerB),
    sync("linkedin_chrome", "failed", "2026-12-01", ownerC),
    sync("linkedin_chrome", "needs_sign_in", "2026-11-20", null),
    sync("meta_insights", "ok"),
  ];
  return engine;
}

for (const layout of viewports) {
  test(`Mine opens on the first post waiting for review, with the week in the pane once closed, on ${layout.name}`, async (t) => {
    const engine = controlRoomEngine();
    const page = await openMarketing(t, layout, engine, "");
    const docked = layout.viewport.width >= 1024;
    await reviewFilter(page).getByText("2 need approval", { exact: true }).waitFor();
    await band(page).getByText("1 account needs sign-in", { exact: true }).waitFor();
    assert.equal(await page.getByRole("region", { name: "Your status" }).count(), 0, "no KPI band");
    if (docked) {
      await workspace(page).getByText("LinkedIn · example-dental-co", { exact: true }).waitFor();
      assert.equal(param(page, "post"), id(6));
      const selected = card(page, /Example post 6 for/);
      assert.match(String(await selected.getAttribute("class")), /\bis-selected\b/);
      assert.equal(
        await workspace(page).evaluate((pane) => Math.round(pane.getBoundingClientRect().width)),
        layout.viewport.width >= 1600 ? 432 : 400,
        "the Marketing pane fits beside the week",
      );
      await page.keyboard.press("Escape");
      await workspace(page).waitFor({ state: "detached" });
    } else {
      assert.equal(param(page, "post"), null, "a phone opens on the agenda");
      const rows = await page.evaluate(() => {
        const selectors = [
          ".marketing-tabs",
          ".marketing-stepper",
          ".marketing-strip",
          ".marketing-warning",
          ".marketing-day-heading",
        ];
        return selectors.map((selector) => document.querySelector(selector)?.getBoundingClientRect());
      });
      const [tabs, week, strip, warning, monday] = rows;
      assert.ok(tabs && week && strip && warning && monday);
      const tabStrip = await page.locator(".marketing-tabs").evaluate((node) => {
        const boxes = [...node.querySelectorAll(".v2-tab")].map((tab) => tab.getBoundingClientRect());
        return {
          scrolls: getComputedStyle(node).overflowX === "auto",
          gaps: boxes.slice(1).map((box, index) => box.left - (boxes[index]?.right ?? 0)),
        };
      });
      assert.ok(tabStrip.scrolls, "the tab strip scrolls sideways");
      assert.ok(
        tabStrip.gaps.every((gap) => gap >= 12 && gap <= 16),
        `tabs keep 12-16px apart: ${tabStrip.gaps.join(", ")}`,
      );
      const targets = await page.locator(".marketing-tabs .v2-tab").evaluateAll((nodes) =>
        nodes.map((node) => {
          const { width, height } = node.getBoundingClientRect();
          return { width, height };
        }),
      );
      assert.ok(targets.length === 5 && targets.every(({ width, height }) => width >= 44 && height >= 44));
      assert.ok(tabs.top < week.top && week.top < strip.top);
      assert.ok(Math.abs(warning.top - strip.top) <= 4);
      assert.ok(Math.abs(warning.right - strip.right) <= 0.5);
      assert.ok(warning.width >= 44 && warning.height >= 44, "the glyph keeps a full tap target");
      assert.ok(strip.height <= 44, "review, Filter and the warning share one control row");
      assert.ok(monday.top <= 232, `Monday starts at ${monday.top}px`);
    }
    const week = docked ? summary(page) : page.getByRole("region", { name: "Week summary" });
    await week.getByText("2 posts need approval", { exact: true }).waitFor();
    await week.getByText("3 of 3", { exact: true }).waitFor();
    await week.getByText("Current", { exact: true }).waitFor();
    await week.getByRole("button", { name: "Thu 9:00 AM · LinkedIn · Avery", exact: true }).click();
    await workspace(page).getByText("LinkedIn · example-dental-co").waitFor();
    assert.equal(param(page, "post"), id(1));
    await page.keyboard.press("Escape");
    await workspace(page).waitFor({ state: "detached" });

    await reviewFilter(page).click();
    await band(page).getByRole("button", { name: "2 need approval", exact: true, pressed: true }).waitFor();
    await card(page, /Example post 6 for/).waitFor();
    assert.equal(await card(page, /Example post [257] for/).count(), 0);
    await reviewFilter(page).click();
    await card(page, /Example post 5 for/).waitFor();

    await choosePartner(page, shown(ownerB));
    await band(page).getByText("Sign in to LinkedIn", { exact: true }).waitFor();
    await openView(page, "LinkedIn numbers");
    await page.getByText("Blake's LinkedIn sync needs a sign-in on the office Mac.", { exact: true }).waitFor();
    await page.getByText("Blake's LinkedIn sync needs sign in today", { exact: true }).waitFor();
    await choosePartner(page, shown(ownerC));
    await band(page).getByText("LinkedIn sync stopped", { exact: true }).waitFor();
    await page
      .getByText("LinkedIn changed its layout, so Casey's LinkedIn stats pull stopped (page changed).", {
        exact: true,
      })
      .waitFor();
    await choosePartner(page, "Mine");
    await page.getByText("LinkedIn sync: Today", { exact: true }).waitFor();
    assert.equal(
      await page
        .getByRole("status")
        .filter({ hasText: /sign-in on the office Mac|changed its layout/ })
        .count(),
      0,
    );
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });

  test(`All partners opens on a team snapshot named from the partner list on ${layout.name}`, async (t) => {
    const engine = controlRoomEngine();
    const page = await openMarketing(t, layout, engine, "partner=all");
    const snapshot = page.getByRole("region", { name: "Team snapshot" });
    await snapshot.waitFor();
    const rows = snapshot.locator("tbody tr");
    await rows.nth(partners.length - 1).waitFor();
    assert.equal(await rows.count(), partners.length, "one row per partner");
    for (const [index, partner] of partners.entries())
      assert.match(
        String(await rows.nth(index).locator("th").textContent()),
        new RegExp(`^${partner.slug === null ? partner.name : partner.name.split(" ")[0]}( \\(you\\))?$`),
      );
    const row = (owner: { name: string }) => rows.filter({ hasText: owner.name.replace(/ .*/, "") });
    await row(ownerA).getByText("(you)").waitFor();
    await row(ownerA).getByText("Current", { exact: true }).waitFor();
    await row(ownerA).getByText("2 measured · 0 missing · best 4.2%", { exact: true }).waitFor();
    await row(ownerB).getByText("Needs sign-in on office Mac", { exact: true }).waitFor();
    await row(ownerC).getByText("LinkedIn layout changed", { exact: true }).waitFor();
    await row(company).getByText("Shared account", { exact: true }).waitFor();
    await row(company).getByText("Thu 9:00 AM", { exact: true }).waitFor();
    await snapshot.getByText("Meta sync: Today", { exact: true }).waitFor();
    await snapshot.getByText("Office LinkedIn sync needs sign in Fri, Nov 20", { exact: true }).waitFor();
    assert.equal(await page.getByRole("region", { name: "Your status" }).count(), 0);
    assert.equal(await page.getByText(/needs a sign-in on the office Mac|Sign in to LinkedIn/).count(), 0);
    await card(page, /Example post 3 for/)
      .getByText("Blake", { exact: true })
      .waitFor();
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });

  test(`a calendar card opens the review workspace with slides, checks, sources and edits on ${layout.name}`, async (t) => {
    const engine = controlRoomEngine();
    const page = await openMarketing(t, layout, engine, "");
    const days = calendar(page).getByRole("region");
    await days.nth(6).waitFor();
    assert.equal(await days.count(), 7);
    await calendar(page).getByRole("region", { name: "Mon, Nov 30" }).getByText("No posts", { exact: true }).waitFor();
    const today = calendar(page).locator('[aria-current="date"]');
    assert.equal(await today.getAttribute("aria-label"), "Wed, Dec 2");
    const carousel = card(page, /Example post 6 for/);
    const thumbnail = carousel.locator("img.marketing-thumb");
    assert.equal(await thumbnail.getAttribute("loading"), "lazy");
    await card(page, /Example post 7 for/)
      .getByText("PDF", { exact: true })
      .waitFor();

    await carousel.click();
    assert.equal(param(page, "post"), id(6));
    const panel = workspace(page);
    await panel.getByText("Slide 1 of 3", { exact: true }).waitFor();
    assert.equal(
      await panel.evaluate((element) => element.tagName),
      layout.viewport.width >= 1024 ? "ASIDE" : "DIALOG",
    );
    await panel.getByRole("button", { name: "Next slide", exact: true }).click();
    await panel.getByRole("img", { name: "Slide 2 of 3", exact: true }).waitFor();
    await page.keyboard.press("ArrowRight");
    await panel.getByText("Slide 3 of 3", { exact: true }).waitFor();
    await page.keyboard.press("ArrowRight");
    await panel.getByText("Slide 1 of 3", { exact: true }).waitFor();
    await page.keyboard.press("ArrowLeft");
    await panel.getByText("Slide 3 of 3", { exact: true }).waitFor();
    await panel.getByRole("button", { name: "Show slide 2", exact: true }).click();
    await panel.getByText("Slide 2 of 3", { exact: true }).waitFor();
    await panel.getByRole("button", { name: "Previous slide", exact: true }).click();
    await panel.getByText("Slide 1 of 3", { exact: true }).waitFor();

    const findings = panel.getByText("Combined text tokens 12-48", { exact: true });
    assert.equal(await findings.isVisible(), false);
    await panel.getByText(/checks? flagged/).click();
    await panel.getByText("AI writing: flagged 62", { exact: true }).click();
    await findings.waitFor();
    await panel.getByText("Score 62% · Threshold 50% · 64 words", { exact: true }).waitFor();
    await panel.getByText("Visual check: passed", { exact: true }).click();
    await panel.getByText("Text stays inside the safe margins", { exact: true }).waitFor();
    await panel.getByText("Writing: too short to score", { exact: true }).waitFor();

    const sources = panel.getByRole("region", { name: "Why this angle" });
    const playbook = sources.getByRole("link", { name: "Example Metro growth playbook", exact: true });
    assert.equal(await playbook.getAttribute("href"), `/knowledge?item=${id(12)}`);
    await sources.getByText(/Approved knowledge/).waitFor();
    await sources.getByText(/Recent activity pattern/).waitFor();
    assert.equal(await sources.getByRole("link").count(), 1);

    await panel.getByRole("button", { name: "Edit", exact: true }).click();
    await panel.getByLabel("Caption").fill("Example post six for Example Metro practices.");
    const changes = panel.getByRole("region", { name: "Changes" });
    assert.deepEqual(await changes.locator("del").allTextContents(), ["6"]);
    assert.deepEqual(await changes.locator("ins").allTextContents(), ["six"]);
    await panel.getByRole("button", { name: "Discard edits", exact: true }).click();

    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    assert.equal(param(page, "post"), null);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-post-card")), id(6));
    await page.keyboard.press("Enter");
    await workspace(page).waitFor();
    await page.keyboard.press("Escape");
    await workspace(page).waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-post-card")), id(6));

    await filterBy(page, "Instagram");
    await band(page).getByRole("button", { name: "Remove Instagram filter", exact: true }).waitFor();
    await card(page, /Example post 7 for/).waitFor();
    assert.equal(await calendar(page).getByRole("button").count(), 2);
    await page.getByRole("button", { name: "List", exact: true }).click();
    assert.equal(param(page, "view"), "list");
    assert.equal(await page.getByRole("navigation", { name: "Posts" }).getByRole("button").count(), 2);
    await queueRow(page, /Example post 7 for/).click();
    assert.equal(param(page, "post"), id(7));
    await workspace(page).getByText("Instagram · example-instagram-a").waitFor();
    await page.keyboard.press("Escape");
    await workspace(page).waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-post-card")), id(7));
    await page.getByRole("button", { name: "Calendar", exact: true }).click();
    assert.equal(param(page, "view"), null);
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });

  test(`Templates shows sandboxed previews and only the view's resting accounts on ${layout.name}`, async (t) => {
    const engine = controlRoomEngine();
    const page = await openMarketing(t, layout, engine, "");
    const offOrigin: string[] = [];
    await page.route("https://**", (route) => {
      offOrigin.push(route.request().url());
      return route.abort();
    });
    const preview = page.waitForResponse((response) => response.url().endsWith(`/templates/${id(501)}/preview`));
    await page.getByRole("tab", { name: "Campaign Book", exact: true }).click();
    const gallery = page.getByRole("list", { name: "Campaign Book designs" });
    const design = (name: string) => gallery.getByRole("listitem", { name });
    await design("Harbor City quarterly carousel").waitFor();
    assert.equal(await gallery.getByRole("listitem").count(), templates.length);
    assert.equal((await preview).headers()["content-security-policy"], previewHeaders["content-security-policy"]);
    const frames = gallery.locator("iframe");
    assert.equal(await frames.count(), 2);
    for (const frame of await frames.all()) {
      assert.equal(await frame.getAttribute("sandbox"), "");
      assert.equal(await frame.getAttribute("referrerpolicy"), "no-referrer");
      assert.equal(await frame.getAttribute("loading"), "lazy");
    }
    const first = design("Harbor City quarterly carousel");
    assert.equal(
      await first.locator("iframe").getAttribute("src"),
      `/api/engine/marketing/templates/${id(501)}/preview`,
    );
    assert.equal(await first.locator("iframe").getAttribute("title"), "Harbor City quarterly carousel preview");
    for (const label of ["Document", "Approved", "New in the last 60 days", "3.9% engagement per view · 2 posts"])
      await first.getByText(label, { exact: true }).waitFor();
    await first.getByText("Resting on LinkedIn · example-dental-co until Dec 17", { exact: true }).waitFor();
    assert.equal(await gallery.getByText(/example-partner-b/).count(), 0, "Mine hides another partner's rest");
    await design("Practice tour photo set").getByText("Photo set · no preview", { exact: true }).waitFor();
    await design("Practice tour photo set").getByText("Older than 60 days", { exact: true }).waitFor();
    await design("Example Dental opening story").getByText("Needs first approval", { exact: true }).waitFor();
    assert.equal(await gallery.getByText(/numbers yet/).count(), 0);

    await page.getByRole("toolbar", { name: "Format" }).getByRole("button", { name: "Document" }).click();
    await page.getByRole("toolbar", { name: "Approval" }).getByRole("button", { name: "Needs first approval" }).click();
    assert.equal(param(page, "format"), "document");
    assert.equal(param(page, "approval"), "needs_first_approval");
    await page.getByText("1 design", { exact: true }).waitFor();
    await design("Example Dental opening story").waitFor();
    await page.getByRole("toolbar", { name: "Approval" }).getByRole("button", { name: "All" }).click();
    assert.equal(param(page, "approval"), null);

    await choosePartner(page, shown(ownerB));
    await first.getByText("Resting on Facebook · example-partner-b until Dec 17", { exact: true }).waitFor();
    assert.equal(await gallery.getByText(/example-dental-co/).count(), 0);
    await choosePartner(page, "All");
    await first.getByText(/example-dental-co/).waitFor();
    await first.getByText(/example-partner-b/).waitFor();
    await page.waitForLoadState("networkidle");
    assert.deepEqual(offOrigin, [], "no request leaves the App origin");
    assert.equal(engine.writes.length, 0, "the gallery is read only");
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });

  test(`Scorecard names every average and Brain & voice keeps the voice guide in Mine on ${layout.name}`, async (t) => {
    const engine = controlRoomEngine();
    const page = await openMarketing(t, layout, engine, "tab=scorecard");
    const averages = page.getByRole("region", { name: "Averages" });
    for (const name of ["Harbor City second offices", "Example Metro startup costs", "Example older carousel"])
      await averages.getByText(name, { exact: true }).waitFor();
    await averages.getByText("Template · 3.9% · LinkedIn 2 · Instagram 1", { exact: true }).waitFor();
    assert.equal(await page.getByText(/Earlier idea|Earlier template/).count(), 0);

    await openView(page, "Brain & voice");
    for (const [section, row] of [
      ["Claims we can make", brain.knowledge[0]],
      ["Playbook", brain.knowledge[1]],
      ["Visual rules", brain.knowledge[2]],
      ["Your voice", brain.knowledge[3]],
    ] as const) {
      assert.ok(row);
      const item = page.getByRole("region", { name: section }).getByRole("listitem", { name: row.title });
      await item.getByText(/^Since /).waitFor();
      assert.equal(await item.getByRole("link").count(), 0);
    }
    const lessons = page.getByRole("listitem", { name: lesson.title });
    await lessons.getByRole("button", { name: "Decline", exact: true }).waitFor();

    for (const view of [shown(ownerB), "All", company.name]) {
      await choosePartner(page, view);
      const voice = page.getByRole("region", { name: "Your voice" });
      await voice.getByText("Each partner's voice guide is private.", { exact: true }).waitFor();
      assert.equal(await page.getByText(voiceTitle).count(), 0, `${view} renders no voice rows`);
      assert.equal(await page.getByText(voiceDraft.title).count(), 0, `${view} renders no private drafts`);
      await page.getByRole("listitem", { name: claimDraft.title }).waitFor();
      assert.equal(
        await page
          .getByRole("button", { name: /^(Add rule|Edit|Approve|Decline|Retire|Approve all \(\d+\))$/ })
          .count(),
        0,
      );
    }
    await choosePartner(page, "Mine");
    await lessons.getByRole("button", { name: "Decline", exact: true }).click();
    await page.getByText("Declined.", { exact: true }).waitFor();
    await lessons.waitFor({ state: "detached" });
    assert.equal(engine.writes[0]?.path, `${brainPath}/${lesson.item_id}/1/decision`);
    assert.equal(engine.writes[0]?.body.decision, "decline");
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });
}

test("a phone checks the partner from the address inside Filter", async (t) => {
  const page = await openMarketing(t, viewports[1], controlRoomEngine(), `partner=${ownerC.slug}`);
  await band(page).getByRole("button", { name: "LinkedIn sync stopped", exact: true }).waitFor();
  assert.equal(await page.getByRole("group", { name: "Partner view" }).count(), 0);
  const selected = await partnerMenuItem(page, shown(ownerC));
  await selected.waitFor();
  assert.equal(await selected.getAttribute("aria-checked"), "true");
  assert.ok((await selected.boundingBox())?.height === 44, "the partner item has a full tap target");
  assert.ok(await noOverflow(page));
  const axe = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
  await page.route("**/__axe.js{,?v=*}", (route) => route.fulfill({ path: axe, contentType: "text/javascript" }));
  await page.addScriptTag({ url: `${new URL(page.url()).origin}/__axe.js` });
  const violations = await page.evaluate<string[]>(
    'axe.run(".marketing-filter-menu").then((result) => result.violations.map(({ id }) => id))',
  );
  assert.deepEqual(violations, []);
});

test("a phone agenda shows one opening line with or without an image", async (t) => {
  const engine = controlRoomEngine();
  const page = await openMarketing(t, viewports[1], engine, "");
  const tile = calendar(page).locator(`[data-post-card="${id(7)}"]`);
  const words = tile.locator(".marketing-tile-words");
  await tile.waitFor();
  assert.equal(await words.isVisible(), true);
  assert.match((await words.textContent()) ?? "", /^Example post 7/);
  assert.equal(
    await words.evaluate((node) => node.clientHeight <= parseFloat(getComputedStyle(node).lineHeight) + 1),
    true,
  );
  const image = calendar(page).locator(`[data-post-card="${id(6)}"]`);
  await image.locator("img.marketing-thumb").waitFor();
  await image.waitFor();
  const imageWords = image.locator(".marketing-tile-words");
  assert.equal(await imageWords.count(), 1);
  assert.equal(await imageWords.isVisible(), true);
  assert.match((await imageWords.textContent()) ?? "", /^Example post 6/);
  assert.equal(
    await imageWords.evaluate((node) => node.clientHeight <= parseFloat(getComputedStyle(node).lineHeight) + 1),
    true,
  );
  const imageCaption = image.locator(".marketing-image-caption");
  assert.match((await imageCaption.textContent()) ?? "", /^Example post 6/);
  assert.equal(await imageCaption.evaluate((node) => getComputedStyle(node).clipPath === "inset(50%)"), true);
});

test("unusable address values are rewritten once and the partner switcher stays while a week loads", async (t) => {
  const engine = controlRoomEngine();
  let release = () => {};
  engine.nextWeek = new Promise((resolve) => {
    release = resolve;
  });
  const page = await openMarketing(
    t,
    viewports[0],
    engine,
    `partner=partner_z&tab=calendar&view=grid&format=carousel&approval=maybe&post=${id(999)}`,
  );
  await calendar(page).waitFor();
  await page.waitForFunction(() => new URL(location.href).searchParams.size === 1);
  assert.equal(new URL(page.url()).search, "?mode=live");
  const depth = await page.evaluate(() => history.length);
  await partnerButton(page, "Mine").waitFor();

  await page.getByRole("button", { name: "Next week", exact: true }).click();
  await page.getByText("Reading the queue…", { exact: true }).waitFor();
  await partnerButton(page, "All").waitFor();
  await choosePartner(page, shown(ownerB));
  assert.equal(param(page, "partner"), ownerB.slug);
  release();
  await calendar(page).getByText("No posts").first().waitFor();
  await band(page)
    .getByRole("button", { name: `Remove ${shown(ownerB)} filter`, exact: true })
    .waitFor();
  assert.equal(await page.evaluate(() => history.length), depth, "no history entries added");
});

for (const width of [1440, 1280, 390])
  for (const theme of ["light", "dark"] as const)
    test(`the control room holds at ${width}px in ${theme} with readable text`, async (t) => {
      const layout: Layout = { name: `${width}`, viewport: { width, height: 900 }, hasTouch: width < 760 };
      const engine = controlRoomEngine();
      const page = await openMarketing(t, layout, engine, "", [], theme);
      const checkpoint = async (label: string) => {
        assert.ok(await noOverflow(page), `${label}: no horizontal overflow`);
        assert.deepEqual(await lowContrast(page), [], `${label}: text contrast at least 4.5:1`);
      };
      await card(page, /Example post 6 for/).waitFor();
      await reviewFilter(page).waitFor();
      await checkpoint("Mine calendar");
      await card(page, /Example post 6 for/).click();
      await workspace(page)
        .getByText(/checks? flagged/)
        .click();
      await workspace(page).getByText("AI writing: flagged 62").click();
      await checkpoint("review workspace");
      await page.keyboard.press("Escape");
      await choosePartner(page, "All");
      await page.getByRole("region", { name: "Team snapshot" }).waitFor();
      await checkpoint("team snapshot");
      await page.getByRole("tab", { name: "Campaign Book", exact: true }).click();
      await page.getByRole("list", { name: "Campaign Book designs" }).waitFor();
      await checkpoint("templates");
      await openView(page, "Brain & voice");
      await page.getByRole("region", { name: "Your voice" }).waitFor();
      await checkpoint("shared brain");
      await choosePartner(page, "Mine");
      await page.getByRole("button", { name: "Approve all (4)", exact: true }).waitFor();
      await checkpoint("Mine brain");
      await page.getByRole("button", { name: "Add rule", exact: true }).click();
      await page.getByRole("form", { name: "Add rule" }).getByLabel("Title").fill("Example new claim");
      await page.getByRole("form", { name: "Add rule" }).getByLabel("Rule text").fill("Example claim text");
      await checkpoint("Add rule");
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.getByRole("listitem", { name: claimDraft.title }).getByRole("button", { name: "Edit" }).click();
      await page.getByRole("form", { name: "Edit rule" }).getByLabel("Title").waitFor();
      await checkpoint("Edit rule");
      await page.getByRole("tab", { name: "Scorecard", exact: true }).click();
      await page.getByRole("region", { name: "Averages" }).waitFor();
      await checkpoint("scorecard");
      await page.getByRole("tab", { name: "Accounts", exact: true }).click();
      await accountCard(page, "Facebook · example-company-page").getByRole("button", { name: "Disconnect" }).click();
      await accountCard(page, "Facebook · example-company-page")
        .getByRole("button", { name: "Yes, disconnect" })
        .waitFor();
      await checkpoint("Mine accounts");
      await choosePartner(page, "All");
      await accountCard(page, "LinkedIn · Blake").waitFor();
      await checkpoint("All partners accounts");
    });

const nextFrames = (page: Page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
const hold = () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
};

test("a late answer for another week never replaces the week on screen", async (t) => {
  const engine = controlRoomEngine();
  const next = hold();
  engine.nextWeek = next.held;
  const page = await openMarketing(t, viewports[0], engine, "");
  await card(page, /Example post 6 for/).waitFor();
  const isStale = (request: Request) => request.url().includes("/queue?week=2026-12-07");
  const stale = page.waitForRequest(isStale);
  const settled = new Promise<void>((resolve) => {
    const done = (request: Request) => isStale(request) && resolve();
    page.on("requestfinished", done);
    page.on("requestfailed", done);
  });
  await page.getByRole("button", { name: "Next week", exact: true }).click();
  await stale;
  await page.getByRole("button", { name: "Previous week", exact: true }).click();
  await card(page, /Example post 6 for/).waitFor();
  next.release();
  await settled;
  await nextFrames(page);
  await band(page).getByText("Nov 30 – Dec 6", { exact: true }).waitFor();
  await card(page, /Example post 6 for/).waitFor();
  await reviewFilter(page).getByText("2 need approval", { exact: true }).waitFor();
});

for (const layout of viewports)
  test(`a List row opens the review workspace and the address picks the post on ${layout.name}`, async (t) => {
    const engine = controlRoomEngine();
    const page = await openMarketing(t, layout, engine, "view=list");
    await queueRow(page, /Example post 1 for/).waitFor();
    if (layout.viewport.width >= 1024) {
      await workspace(page).getByText("Needs approval", { exact: true }).waitFor();
      assert.equal(param(page, "post"), id(6), "the first post waiting for review is selected on arrival");
      await page.keyboard.press("Escape");
      await workspace(page).waitFor({ state: "detached" });
    } else assert.equal(await workspace(page).count(), 0, "a phone opens nothing until a row is chosen");

    await reviewFilter(page).click();
    await band(page).getByRole("button", { name: "2 need approval", exact: true, pressed: true }).waitFor();
    assert.equal(await queueRow(page, /Example post 5 for/).count(), 0);
    await reviewFilter(page).click();
    await queueRow(page, /Example post 5 for/).click();
    assert.equal(param(page, "post"), id(5));
    await workspace(page).getByText("LinkedIn · example-company").waitFor();
    await page.keyboard.press("Escape");
    await workspace(page).waitFor({ state: "detached" });

    await queueRow(page, /Example post 1 for/).click();
    assert.equal(param(page, "post"), id(1));
    const panel = workspace(page);
    await panel.getByText("Needs approval", { exact: true }).waitFor();
    assert.equal(
      await panel.evaluate((element) => element.tagName),
      layout.viewport.width >= 1024 ? "ASIDE" : "DIALOG",
    );
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    assert.equal(param(page, "post"), null);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-post-card")), id(1));
    await page.keyboard.press("Enter");
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    assert.equal(param(page, "post"), null);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-post-card")), id(1));
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });

test("at 1280x640 the docked pane keeps the page still and the whole week in view", async (t) => {
  const layout: Layout = { name: "short desktop", viewport: { width: 1280, height: 640 }, hasTouch: false };
  const engine = controlRoomEngine();
  const carousel = engine.posts.find((entry) => entry.id === id(6));
  if (!carousel) throw Error("Missing fixture carousel");
  carousel.quality_checks.push(check("compliance_firewall", "flagged"));
  const page = await openMarketing(t, layout, engine, "");
  await workspace(page).getByRole("button", { name: "Approve", exact: true }).waitFor();
  const quality = page.locator(".marketing-quality > summary");
  const body = page.locator(".marketing-detail > .v2-pane-body");
  assert.match((await quality.textContent()) ?? "", /checks flagged/);
  await body.getByRole("img", { name: "Slide 1 of 3", exact: true }).evaluate(async (img) => {
    if (!(img instanceof HTMLImageElement)) throw Error("Expected a slide image");
    await img.decode();
    await document.fonts.ready;
  });
  const approveButton = workspace(page).getByRole("button", { name: "Approve", exact: true });
  const actionsBar = workspace(page).locator(".v2-pane-actions");
  const [approveBox, actionsBefore] = await Promise.all([approveButton.boundingBox(), actionsBar.boundingBox()]);
  assert.ok(approveBox && actionsBefore);
  assert.ok(approveBox.y >= 0 && approveBox.y + approveBox.height <= layout.viewport.height);
  await body.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  const [summaryBox, bodyBox, actionsAfter] = await Promise.all([
    quality.boundingBox(),
    body.boundingBox(),
    actionsBar.boundingBox(),
  ]);
  assert.ok(summaryBox && bodyBox && actionsAfter);
  assert.ok(
    summaryBox.y >= bodyBox.y + bodyBox.height - 1 && summaryBox.y + summaryBox.height <= actionsAfter.y,
    JSON.stringify({ summaryBox, bodyBox }),
  );
  assert.ok(
    Math.abs(actionsAfter.y - actionsBefore.y) <= 0.5 && Math.abs(actionsAfter.height - actionsBefore.height) <= 0.5,
    JSON.stringify({ actionsBefore, actionsAfter }),
  );
  const fit = await page.evaluate(() => {
    const frame = document.querySelector(".marketing-week-scroll");
    const root = document.documentElement;
    return {
      still: root.scrollWidth <= innerWidth && root.scrollHeight <= innerHeight,
      sideways: frame ? frame.scrollWidth > frame.clientWidth : false,
      columns: [...document.querySelectorAll(".marketing-day-column")].map((day) => day.getBoundingClientRect().width),
    };
  });
  assert.ok(fit.still, "the page never scrolls");
  assert.ok(!fit.sideways, "every day shows without scrolling the week");
  assert.equal(fit.columns.length, 7);
  assert.ok(
    fit.columns.every((width) => width >= 88),
    "each day keeps 88px",
  );
  assert.equal(await page.locator(".v2-btn--primary:visible").count(), 1, "one orange decision");
});

async function captionClamp(body: Locator) {
  const caption = body.locator(".marketing-caption");
  await caption.waitFor();
  return caption.evaluate((node) => ({
    clamp: getComputedStyle(node).webkitLineClamp,
    overflowing: node.scrollHeight > node.clientHeight + 1,
    bottom: node.getBoundingClientRect().bottom,
  }));
}

test("a carousel's count and arrows show before Approve at 1280×640", async (t) => {
  const viewport = { width: 1280, height: 640 };
  for (const theme of ["light", "dark"] as const) {
    await t.test(theme, async (t) => {
      const engine = controlRoomEngine();
      const carousel = engine.posts.find((entry) => entry.id === id(6));
      if (!carousel) throw Error("Missing fixture carousel");
      carousel.text.body = "Example practice teams tour the new office before deciding on a move. ".repeat(5).trim();
      const page = await openMarketing(
        t,
        { name: "short desktop", viewport, hasTouch: false },
        engine,
        `post=${id(6)}`,
        [],
        theme,
      );
      const panel = workspace(page);
      await panel.getByRole("button", { name: "Approve", exact: true }).waitFor();
      const body = panel.locator(".v2-pane-body");
      const count = body.getByText("Slide 1 of 3", { exact: true });
      await count.waitFor();
      const paneBody = await body.boundingBox();
      const actions = await panel.locator(".v2-pane-actions").boundingBox();
      assert.ok(paneBody && actions);
      assert.equal(await body.evaluate((node) => node.scrollTop), 0);
      for (const control of [
        count,
        body.getByRole("button", { name: "Previous slide", exact: true }),
        body.getByRole("button", { name: "Next slide", exact: true }),
      ]) {
        const bounds = await control.boundingBox({ timeout: 1000 });
        assert.ok(bounds && bounds.y >= paneBody.y && bounds.y + bounds.height <= actions.y);
      }

      const slide = body.getByRole("img", { name: "Slide 1 of 3", exact: true });
      await slide.evaluate(async (img) => {
        if (!(img instanceof HTMLImageElement)) throw Error("Expected a slide image");
        await img.decode();
        await document.fonts.ready;
      });
      const bar = await body.locator(".marketing-preview-bar").boundingBox();
      const image = await slide.boundingBox();
      assert.ok(bar && image && bar.y < image.y);
      assert.ok(await noOverflow(page));
      const captionFit = await captionClamp(body);
      assert.equal(captionFit.clamp, "3");
      assert.equal(captionFit.overflowing, true);
      await body.getByRole("button", { name: "Show more", exact: true }).waitFor();
      assert.ok(image.height >= 200 && image.height <= 240.5, JSON.stringify(image));
      const artwork = await slide.evaluate((img) => {
        if (!(img instanceof HTMLImageElement)) throw Error("Expected a slide image");
        return {
          ratio: img.clientWidth / img.clientHeight,
          naturalRatio: img.naturalWidth / img.naturalHeight,
          objectFit: getComputedStyle(img).objectFit,
        };
      });
      assert.ok(Math.abs(artwork.ratio - artwork.naturalRatio) < 0.02);
      assert.equal(artwork.objectFit, "contain");
      const thumbnail = await body.getByRole("button", { name: "Show slide 1", exact: true }).boundingBox();
      assert.ok(thumbnail && thumbnail.y >= image.y + image.height - 0.5);
      assert.equal(
        await body.locator("ol.marketing-thumbs").evaluate((thumbs) => getComputedStyle(thumbs).flexDirection),
        "row",
      );

      await body.getByRole("button", { name: "Next slide", exact: true }).press("ArrowRight");
      await body.getByText("Slide 2 of 3", { exact: true }).waitFor();
    });
  }
});

test("a docked carousel keeps a whole caption window above Approve at 1440×900", async (t) => {
  const engine = controlRoomEngine();
  const carousel = engine.posts.find((entry) => entry.id === id(6));
  if (!carousel) throw Error("Missing fixture carousel");
  carousel.text.body = "Example practice teams tour the new office before deciding on a move. ".repeat(5).trim();
  const viewport = { width: 1440, height: 900 };
  const page = await openMarketing(t, { name: "desktop", viewport, hasTouch: false }, engine, `post=${id(6)}`);
  await page.route("**/api/engine/marketing/media/**", (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: marketingSlideSvg }),
  );
  await page.reload();
  const panel = workspace(page);
  await panel.getByRole("button", { name: "Approve", exact: true }).waitFor();
  const body = panel.locator(".v2-pane-body");
  await body.getByRole("img", { name: "Slide 1 of 3", exact: true }).evaluate(async (img) => {
    if (!(img instanceof HTMLImageElement)) throw Error("Expected a slide image");
    await img.decode();
    await document.fonts.ready;
  });
  const caption = await captionClamp(body);
  const actions = await panel.locator(".v2-pane-actions").boundingBox();
  assert.equal(await body.evaluate((node) => node.scrollTop), 0);
  assert.equal(caption.clamp, "3");
  assert.equal(caption.overflowing, true);
  await body.getByRole("button", { name: "Show more", exact: true }).waitFor();
  assert.ok(actions && caption.bottom + 18.5 <= actions.y, JSON.stringify({ caption, actions }));
});

test("carousel thumbnails stay below the slide at 1280×900", async (t) => {
  const page = await openMarketing(t, viewports[0], controlRoomEngine(), `post=${id(6)}`);
  const thumbnails = workspace(page).locator("ol.marketing-thumbs");
  assert.equal(await thumbnails.evaluate((thumbs) => getComputedStyle(thumbs).flexDirection), "row");
  const fits = await thumbnails
    .locator("img")
    .evaluateAll((images) => images.map((image) => getComputedStyle(image).objectFit));
  assert.ok(fits.length > 0 && fits.every((fit) => fit === "contain"));
});

test("at 1280×640 the preview keeps full slide width, whole horizontal thumbnails and pinned actions", async (t) => {
  const landscapeSlideSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#3d5a73"/></svg>';
  const viewport = { width: 1280, height: 640 };
  for (const theme of ["light", "dark"] as const) {
    await t.test(theme, async (t) => {
      const engine = controlRoomEngine();
      const carousel = engine.posts.find((entry) => entry.id === id(6));
      if (!carousel) throw Error("Missing fixture carousel");
      carousel.media = [21, 22, 23, 24, 25].map((sequence, index) => media(sequence, index + 1));
      const page = await openMarketing(
        t,
        { name: "short desktop", viewport, hasTouch: false },
        engine,
        `post=${id(6)}`,
        [],
        theme,
      );
      await page.route("**/api/engine/marketing/media/**", (route) =>
        route.fulfill({ contentType: "image/svg+xml", body: landscapeSlideSvg }),
      );
      await page.reload();
      const panel = workspace(page);
      const body = panel.locator(".v2-pane-body");
      const slide = body.getByRole("img", { name: "Slide 1 of 5", exact: true });
      await slide.waitFor();
      await slide.evaluate(async (img) => {
        if (!(img instanceof HTMLImageElement)) throw Error("Expected a slide image");
        await img.decode();
        await document.fonts.ready;
      });
      const metrics = await panel.evaluate(() => {
        const preview = document.querySelector(".marketing-preview");
        const img = document.querySelector(".marketing-slide img");
        const thumbs = document.querySelector("ol.marketing-thumbs");
        if (!preview || !img || !thumbs) throw Error("Missing preview elements");
        const pStyle = getComputedStyle(preview);
        const previewContentWidth =
          preview.clientWidth - parseFloat(pStyle.paddingLeft) - parseFloat(pStyle.paddingRight);
        const imgBox = img.getBoundingClientRect();
        const thumbsBox = thumbs.getBoundingClientRect();
        const rightEnd = thumbsBox.left + thumbs.clientWidth;
        const straddles = [...thumbs.querySelectorAll("button")].some((button) => {
          const rect = button.getBoundingClientRect();
          return (
            (rect.left < rightEnd && rect.right > rightEnd) ||
            (rect.left < thumbsBox.left && rect.right > thumbsBox.left)
          );
        });
        return {
          previewContentWidth,
          imgWidth: imgBox.width,
          imgHeight: imgBox.height,
          imgBottom: imgBox.bottom,
          thumbsTop: thumbsBox.top,
          thumbsWidth: Math.round(thumbsBox.width),
          flexDirection: getComputedStyle(thumbs).flexDirection,
          straddles,
          afterContent: getComputedStyle(thumbs, "::after").content,
        };
      });
      assert.ok(metrics.imgWidth >= 0.85 * metrics.previewContentWidth, JSON.stringify(metrics));
      assert.ok(metrics.imgHeight >= 200 && metrics.imgHeight <= 240.5, JSON.stringify(metrics));
      assert.equal(metrics.flexDirection, "row");
      assert.ok(metrics.thumbsTop >= metrics.imgBottom - 0.5, JSON.stringify(metrics));
      assert.equal(metrics.thumbsWidth % 52, 0, JSON.stringify(metrics));
      assert.equal(metrics.straddles, false, JSON.stringify(metrics));
      assert.equal(metrics.afterContent, "none");

      for (const name of ["Approve", "Edit", "Skip this week"]) {
        const box = await panel.getByRole("button", { name, exact: true }).boundingBox();
        assert.ok(box && box.y >= 0 && box.y + box.height <= viewport.height, `${name} in view`);
      }
      const actionsBar = panel.locator(".v2-pane-actions");
      const actionsBefore = await actionsBar.boundingBox();
      await body.evaluate((node) => {
        node.scrollTop = node.scrollHeight;
      });
      const [qualityBox, bodyBox, actionsAfter] = await Promise.all([
        panel.locator(".marketing-quality > summary").boundingBox(),
        body.boundingBox(),
        actionsBar.boundingBox(),
      ]);
      assert.ok(qualityBox && bodyBox && actionsBefore && actionsAfter);
      assert.ok(qualityBox.y >= bodyBox.y + bodyBox.height - 1 && qualityBox.y + qualityBox.height <= actionsAfter.y);
      assert.ok(Math.abs(actionsAfter.y - actionsBefore.y) <= 0.5);
    });
  }
});

async function pixelAt(page: Page, x: number, y: number) {
  const png = await page.screenshot({
    clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 },
    animations: "disabled",
    caret: "hide",
  });
  return page.evaluate(
    async (bytes) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
      const context = new OffscreenCanvas(1, 1).getContext("2d");
      if (!context) throw Error("Expected a canvas context");
      context.drawImage(bitmap, 0, 0);
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    },
    [...png],
  );
}

const tokenRgb = (page: Page, token: string) =>
  page.evaluate((token) => {
    const probe = document.createElement("i");
    probe.style.color = `var(${token})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return (color.match(/\d+/g) ?? []).slice(0, 3).map(Number);
  }, token);

const near = (a: number[], b: number[], tolerance = 4) =>
  a.every((value, i) => Math.abs(value - (b[i] ?? Infinity)) <= tolerance);

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1280, height: 640 },
])
  for (const theme of ["light", "dark"] as const)
    test(`the chosen thumbnail is ringed above its artwork at ${viewport.width}×${viewport.height} ${theme}`, async (t) => {
      const page = await openMarketing(
        t,
        { name: "desktop", viewport, hasTouch: false },
        controlRoomEngine(),
        `post=${id(6)}`,
        [],
        theme,
      );
      const thumb = workspace(page).getByRole("button", { name: "Show slide 1", exact: true });
      await thumb.locator("img").evaluate(async (img) => {
        if (!(img instanceof HTMLImageElement)) throw Error("Expected a thumbnail image");
        await img.decode();
        await document.fonts.ready;
      });
      assert.equal(await thumb.getAttribute("aria-current"), "true");
      await thumb.scrollIntoViewIfNeeded();
      const box = await thumb.boundingBox();
      assert.ok(box);
      const ring = await tokenRgb(page, "--ring");
      const edgePixels: [number, number][] = [
        [box.x, box.y + box.height / 2],
        [box.x + box.width - 1, box.y + box.height / 2],
        [box.x + box.width / 2, box.y],
      ];
      for (const [x, y] of edgePixels) assert.ok(near(await pixelAt(page, x, y), ring), `ring pixel at ${x},${y}`);
      const other = await workspace(page)
        .getByRole("button", { name: "Show slide 2", exact: true })
        .evaluate((button) => getComputedStyle(button, "::after").content);
      assert.equal(other, "none", "only the chosen thumbnail is ringed");
    });

test("phone day headings line up with their first post tile", async (t) => {
  const page = await openMarketing(t, viewports[1], controlRoomEngine(), "");
  const day = calendar(page)
    .getByRole("region")
    .filter({ has: page.locator(".marketing-tile") })
    .first();
  const heading = day.locator(".marketing-day-heading > span").first();
  const [text, tile] = await Promise.all([heading.boundingBox(), day.locator(".marketing-tile").first().boundingBox()]);
  assert.ok(text && tile && Math.abs(text.x - tile.x) <= 0.5, "the weekday starts at the tile's left edge");
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1280, height: 640 },
]) {
  test(`week status shapes and labels fit beside a docked review at ${viewport.width}px`, async (t) => {
    const page = await openMarketing(t, { name: "desktop", viewport, hasTouch: false }, controlRoomEngine(), "");
    await workspace(page).getByRole("button", { name: "Approve", exact: true }).waitFor();
    const glyphs = page.locator(".marketing-tile .v2-tag > .v2-status-glyph");
    await glyphs.first().waitFor({ state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    const tags = await glyphs.evaluateAll((nodes) =>
      nodes.map((glyph) => {
        const tag = glyph.parentElement;
        const artwork = tag?.closest(".marketing-tile")?.querySelector(".marketing-thumb");
        return {
          label: tag?.textContent,
          glyph: glyph.getBoundingClientRect().width,
          height: tag?.getBoundingClientRect().height,
          fits: !!tag && tag.scrollWidth <= tag.clientWidth,
          inTile:
            !!tag && !!artwork && tag.getBoundingClientRect().right <= artwork.getBoundingClientRect().right + 0.5,
        };
      }),
    );
    assert.deepEqual(
      tags.filter(({ glyph, height, fits, inTile }) => !glyph || (height ?? 0) > 20 || !fits || !inTile),
      [],
    );
  });
}

test("a company post is read only in its owner view and reviewable in Mine", async (t) => {
  const engine = controlRoomEngine();
  engine.posts.push(
    post(8, {
      social_account_id: id(99),
      account_handle: "example-company",
      owner: company,
      status: "drafted",
      approval_mode: "explicit_required",
      approval_reasons: ["video"],
    }),
  );
  const page = await openMarketing(t, viewports[0], engine, `partner=${company.id}&post=${id(8)}`);
  const panel = workspace(page);
  await panel.getByText("Needs approval", { exact: true }).waitFor();
  assert.deepEqual(await paneButtons(page), ["Ask Doc", "Close", "Full", "Feed"]);
  await docCompanionReads(page);
  await detail(page).getByRole("button", { name: "Ask Doc" }).click();
  const companion = page.locator("#docCompanion");
  await expect(companion.getByLabel("Question for Doc")).toHaveValue(/Review this .+ caption/);
  await page.keyboard.press("Escape");
  await expect(companion).toBeHidden();
  assert.equal(engine.writes.length, 0);
  await queueRow(page, /Example post 5 for/)
    .or(card(page, /Example post 5 for/))
    .click();
  await panel.getByText("Approved", { exact: true }).waitFor();
  assert.deepEqual(await paneButtons(page), ["Ask Doc", "Close", "Full", "Feed"]);

  await choosePartner(page, "Mine");
  await panel.getByRole("button", { name: "Edit", exact: true }).waitFor();
  await panel.getByRole("button", { name: "Cancel post", exact: true }).waitFor();
  assert.equal(engine.writes.length, 0);
});

test("a short AI writing check keeps its threshold and word count", async (t) => {
  const engine = controlRoomEngine();
  engine.posts.push(
    post(9, {
      quality_checks: [{ ...check("ai_writing_detector", "not_scored_short"), threshold: 0.5, word_count: 32 }],
    }),
  );
  const page = await openMarketing(t, viewports[0], engine, `post=${id(9)}`);
  await workspace(page).getByText("All checks passed", { exact: true }).click();
  const row = workspace(page).getByRole("listitem").filter({ hasText: "AI writing: too short to score" });
  await row.getByText("AI writing: too short to score", { exact: true }).click();
  await row.getByText("Threshold 50% · 32 words", { exact: true }).waitFor();
  assert.equal(await row.getByText("No findings", { exact: true }).count(), 0);
});

test("shared Brain sections leave out the reader's private revisions", async (t) => {
  const engine = controlRoomEngine();
  const privateTitles = ["Example private claim", "Example private playbook", "Example private visual rule"];
  engine.brain.knowledge.push(
    knowledgeRow(41, "marketing_claims", privateTitles[0] ?? "", true),
    knowledgeRow(42, "marketing_playbook", privateTitles[1] ?? "", true),
    knowledgeRow(43, "marketing_visuals", privateTitles[2] ?? "", true),
  );
  const page = await openMarketing(t, viewports[0], engine, "tab=brain");
  for (const [section, row] of [
    ["Claims we can make", brain.knowledge[0]],
    ["Playbook", brain.knowledge[1]],
    ["Visual rules", brain.knowledge[2]],
  ] as const) {
    assert.ok(row);
    await page.getByRole("region", { name: section }).getByRole("listitem", { name: row.title }).waitFor();
  }
  await page.getByRole("region", { name: "Your voice" }).getByText(voiceTitle, { exact: true }).waitFor();
  for (const title of privateTitles) assert.equal(await page.getByText(title).count(), 0, `${title} stays out`);
});

test("an owner Brain link shows no Mine content while the partner list loads", async (t) => {
  const engine = controlRoomEngine();
  const queue = hold();
  const reads = hold();
  const brainReads = /\/marketing\/(brain|week)$/;
  engine.gate = (pathname) =>
    pathname.endsWith("/marketing/queue") ? queue.held : brainReads.test(pathname) ? reads.held : Promise.resolve();
  const page = await openMarketing(t, viewports[0], engine, "tab=brain&partner=partner_b");
  const finished = new Set<string>();
  const bothRead = new Promise<void>((resolve) =>
    page.on("requestfinished", (request) => {
      const { pathname } = new URL(request.url());
      if (brainReads.test(pathname)) finished.add(pathname);
      if (finished.size === 2) resolve();
    }),
  );
  reads.release();
  await bothRead;
  await nextFrames(page);
  await page.getByText("Each partner's voice guide is private.", { exact: true }).waitFor();
  assert.equal(await page.getByText(voiceTitle).count(), 0);
  assert.equal(await page.getByRole("button", { name: /^(Approve|Decline)$/ }).count(), 0);

  queue.release();
  await nextFrames(page);
  await page.getByText("Each partner's voice guide is private.", { exact: true }).waitFor();
  await page.getByRole("listitem", { name: lesson.title }).waitFor();
  assert.equal(await page.getByRole("listitem", { name: lesson.title }).getByRole("button").count(), 0);
  assert.equal(await page.getByText(voiceTitle).count(), 0);
});

test("an explicit Mine Brain link stays available when the queue read fails", async (t) => {
  const engine = controlRoomEngine();
  engine.failQueue = true;
  engine.legacyBrain = true;
  const page = await openMarketing(t, viewports[0], engine, "tab=brain&partner=mine", [
    "500 /api/engine/marketing/queue",
  ]);
  await page.getByRole("region", { name: "Your voice" }).getByText(voiceTitle, { exact: true }).waitFor();
  await page.getByRole("listitem", { name: lesson.title }).getByRole("button", { name: "Approve" }).waitFor();
});

test("Brain reviews drafts and deduplicated lessons with one-click decisions and bulk approval", async (t) => {
  const engine = controlRoomEngine();
  const page = await openMarketing(t, viewports[0], engine, "tab=brain");
  const review = page.getByRole("region", { name: "Needs your review" });
  const claim = review.getByRole("listitem", { name: claimDraft.title });
  await claim.getByText("Draft", { exact: true }).waitFor();
  await claim.getByText("Claims", { exact: true }).waitFor();
  await review.getByRole("button", { name: "Approve all (4)", exact: true }).waitFor();
  assert.equal(await review.getByRole("listitem", { name: lesson.title }).count(), 1);
  await claim.getByRole("button", { name: "Approve", exact: true }).click();
  await claim.waitFor({ state: "detached" });
  await page
    .getByRole("region", { name: "Claims we can make" })
    .getByRole("listitem", { name: claimDraft.title })
    .waitFor();

  const voice = review.getByRole("listitem", { name: voiceDraft.title });
  await voice.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = voice.getByRole("form", { name: "Edit rule" });
  await editor.getByLabel("Title").fill("Example updated voice draft");
  await editor.getByLabel("Rule text").fill("Example shorter voice guidance.");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  const edited = review.getByRole("listitem", { name: "Example updated voice draft" });
  await edited.getByText("Example shorter voice guidance.", { exact: true }).waitFor();
  await edited.getByRole("button", { name: "Decline", exact: true }).click();
  await edited.waitFor({ state: "detached" });

  await review.getByRole("button", { name: "Approve all (2)", exact: true }).click();
  await review.getByText("Nothing waiting for review.", { exact: true }).waitFor();
  assert.deepEqual(
    engine.writes.map(({ path, body }) => [path, body.decision ?? body.base_version]),
    [
      [`${brainPath}/${claimDraft.item_id}/1/decision`, "approve"],
      [`${brainPath}/${voiceDraft.item_id}/edit`, 1],
      [`${brainPath}/${voiceDraft.item_id}/2/decision`, "decline"],
      [`${brainPath}/${visualDraft.item_id}/1/decision`, "approve"],
      [`${brainPath}/${lesson.item_id}/1/decision`, "approve"],
    ],
  );
  for (const { body } of engine.writes) assert.match(String(body.idempotency_key), /^[0-9a-f-]{36}$/);
});

test("Brain adds a shared claim and a private voice guide in Mine", async (t) => {
  const engine = controlRoomEngine();
  const page = await openMarketing(t, viewports[1], engine, "tab=brain");
  for (const [section, title] of [
    ["Claims we can make", "Example new claim"],
    ["Your voice", "Example new voice"],
  ]) {
    assert.ok(section && title);
    await page.getByRole("button", { name: "Add rule", exact: true }).click();
    const form = page.getByRole("form", { name: "Add rule" });
    await form.getByLabel("Section").selectOption({ label: section });
    await form.getByLabel("Title").fill(title);
    await form.getByLabel("Rule text").fill(`Example rule text for ${title}.`);
    await form.getByRole("button", { name: "Save rule", exact: true }).click();
    await page.getByRole("region", { name: section }).getByRole("listitem", { name: title }).waitFor();
  }
  assert.deepEqual(
    engine.writes.map(({ path, body }) => [path, body.topic]),
    [
      [`${brainPath}/rules`, "marketing_claims"],
      [`${brainPath}/rules`, "marketing_voice"],
    ],
  );
  await choosePartner(page, "All");
  assert.equal(await page.getByText("Example new voice", { exact: true }).count(), 0);
  await page.getByRole("listitem", { name: "Example new claim" }).waitFor();
});

test("an active rule edit keeps typed text through a version conflict and can then be retired", async (t) => {
  const engine = controlRoomEngine();
  const item = engine.brain.knowledge[0];
  assert.ok(item);
  const editPath = `${brainPath}/${item.item_id}/edit`;
  const page = await openMarketing(t, viewports[0], engine, "tab=brain", [`409 ${editPath}`]);
  await page.getByRole("listitem", { name: item.title }).getByRole("button", { name: "Edit", exact: true }).click();
  const form = page.getByRole("form", { name: "Edit rule" });
  const title = "Example claim typed by Partner A";
  const notes = "Example text typed by Partner A.";
  await form.getByLabel("Title").fill(title);
  await form.getByLabel("Rule text").fill(notes);
  item.version++;
  item.title = "Example claim saved by Partner B";
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await form.getByText(/Your text is still here/).waitFor();
  assert.equal(await form.getByLabel("Title").inputValue(), title);
  assert.equal(await form.getByLabel("Rule text").inputValue(), notes);
  await form.getByRole("button", { name: "Save", exact: true }).click();
  const updated = page.getByRole("listitem", { name: title });
  await updated.getByText(notes, { exact: true }).waitFor();
  await updated.getByRole("button", { name: "Retire", exact: true }).click();
  await updated.waitFor({ state: "detached" });
  assert.deepEqual(
    engine.writes.map(({ path, body }) => [path, body.base_version ?? body.decision]),
    [
      [editPath, 2],
      [editPath, 3],
      [`${brainPath}/${item.item_id}/4/decision`, "retire"],
    ],
  );
});

test("generated lessons hide Edit and Retire in both Needs your review and Your voice", async (t) => {
  const engine = controlRoomEngine();
  const approvedLesson = knowledgeRow(39, "marketing_voice", "Example approved voice lesson", true, "lesson");
  engine.brain.knowledge.push(approvedLesson);
  const page = await openMarketing(t, viewports[0], engine, "tab=brain");
  const pendingLessonRow = page.getByRole("region", { name: "Needs your review" }).getByRole("listitem", {
    name: lesson.title,
  });
  await pendingLessonRow.getByRole("button", { name: "Approve", exact: true }).waitFor();
  assert.deepEqual(await pendingLessonRow.getByRole("button").allInnerTexts(), ["Approve", "Decline"]);
  const activeLessonRow = page.getByRole("region", { name: "Your voice" }).getByRole("listitem", {
    name: approvedLesson.title,
  });
  await activeLessonRow.waitFor();
  assert.equal(await activeLessonRow.getByRole("button").count(), 0);
});

const accountList = (page: Page) => page.getByRole("list", { name: "Social accounts" });
const accountCard = (page: Page, name: string) => accountList(page).getByRole("listitem", { name, exact: true });
const accountHandles = (page: Page) =>
  accountList(page)
    .getByRole("listitem")
    .evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")));
const connectPath = (sequence: number) => `/api/engine/marketing/accounts/${id(sequence)}/connect`;

for (const layout of viewports)
  test(`Accounts lists Mine's own and company accounts with connect and an inline disconnect on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    const page = await openMarketing(t, layout, engine, "tab=accounts");
    let dialogs = 0;
    page.on("dialog", (dialog) => {
      dialogs++;
      void dialog.dismiss();
    });
    await accountCard(page, "LinkedIn · Avery").waitFor();
    assert.deepEqual(await accountHandles(page), [
      "LinkedIn · Avery",
      "Facebook · example-company-page",
      "Instagram · example-company-photos",
      "X · Avery",
    ]);

    const expiring = accountCard(page, "LinkedIn · Avery");
    await expiring.getByText("Sign in again by Mon Dec 7", { exact: true }).waitFor();
    await expiring.getByText("Blotato until Mon Dec 7, then posts directly", { exact: true }).waitFor();
    await expiring.getByText("Signed in by Avery on Fri Oct 9", { exact: true }).waitFor();
    assert.equal(await expiring.getByRole("link", { name: "Sign in again" }).getAttribute("href"), connectPath(201));
    assert.ok(await expiring.getByRole("button", { name: "Disconnect", exact: true }).isVisible());
    assert.equal(await expiring.getByText(shown(ownerA), { exact: true }).count(), 0, "Mine names no owner");

    const unconnected = accountCard(page, "Instagram · example-company-photos");
    await unconnected.getByText("Not connected", { exact: true }).waitFor();
    await unconnected.getByText("Posts through Blotato", { exact: true }).waitFor();
    assert.equal(await unconnected.getByRole("link", { name: "Connect" }).getAttribute("href"), connectPath(204));
    assert.equal(await unconnected.getByRole("button", { name: "Disconnect" }).count(), 0);

    const expired = accountCard(page, "X · Avery");
    await expired.getByText("Sign-in expired", { exact: true }).waitFor();
    assert.equal(await expired.getByRole("link", { name: "Sign in again" }).getAttribute("href"), connectPath(205));
    assert.ok(await expired.getByRole("button", { name: "Disconnect", exact: true }).isVisible());

    const page203 = accountCard(page, "Facebook · example-company-page");
    await page203.getByText("Connected", { exact: true }).waitFor();
    assert.equal(await page203.getByText(/Signed in/).count(), 0, "Connected says it once");
    await page203.getByText("Posts directly since Mon Nov 30", { exact: true }).waitFor();
    assert.equal(await page203.getByText("Sign in again", { exact: true }).count(), 0);
    await page203.getByRole("button", { name: "Disconnect" }).click();
    await page203
      .getByText("Direct posts from this account stop until it is connected again.", { exact: true })
      .waitFor();
    await page203.getByRole("button", { name: "Keep connected" }).click();
    await page203.getByRole("button", { name: "Yes, disconnect" }).waitFor({ state: "detached" });
    assert.equal(engine.writes.length, 0, "keeping the account sends nothing");

    await page203.getByRole("button", { name: "Disconnect" }).click();
    await page203.getByRole("button", { name: "Yes, disconnect" }).click();
    await page.getByText("Account disconnected.", { exact: true }).waitFor();
    await page203.getByText("Not connected", { exact: true }).waitFor();
    assert.equal(await page203.getByRole("link", { name: "Connect" }).getAttribute("href"), connectPath(203));
    assert.deepEqual(
      engine.writes.map(({ path, csrf }) => ({ path, csrf })),
      [{ path: `/api/engine/marketing/accounts/${id(203)}/disconnect`, csrf: "synthetic" }],
    );
    assert.equal(dialogs, 0, "no browser dialog");
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });

test("an owner view and All partners list accounts read only with their owners", async (t) => {
  const engine = freshEngine();
  const page = await openMarketing(t, viewports[0], engine, "tab=accounts&partner=partner_b");
  const own = accountCard(page, "LinkedIn · Blake");
  await own.getByText("Connected", { exact: true }).waitFor();
  assert.equal(await own.getByText(shown(ownerB), { exact: true }).count(), 0, "the title already names the partner");
  assert.deepEqual(await accountHandles(page), ["LinkedIn · Blake"]);
  const noActions = async (label: string) => {
    for (const name of ["Connect", "Sign in again"])
      assert.equal(await accountList(page).getByRole("link", { name }).count(), 0, `${label}: no ${name}`);
    assert.equal(await accountList(page).getByRole("button").count(), 0, `${label}: no buttons`);
  };
  await noActions("owner view");

  await choosePartner(page, "All");
  await accountCard(page, "X · Avery").waitFor();
  assert.equal((await accountHandles(page)).length, socialAccounts.length);
  await accountCard(page, "Instagram · example-company-photos").getByText("Example Company", { exact: true }).waitFor();
  await noActions("All partners");
});

test("a sign_in result shows once, leaves the address and keeps the Accounts tab", async (t) => {
  const engine = freshEngine();
  const page = await openMarketing(t, viewports[0], engine, "tab=accounts&sign_in=connected");
  await page.getByRole("status").getByText("Account connected.", { exact: true }).waitFor();
  await page.waitForFunction(() => !new URL(location.href).searchParams.has("sign_in"));
  assert.equal(param(page, "tab"), "accounts");
  const depth = await page.evaluate(() => history.length);
  await page.getByRole("tab", { name: "Accounts", exact: true }).waitFor();
  assert.equal(await page.getByRole("tab", { name: "Accounts", exact: true }).getAttribute("aria-selected"), "true");

  await page.reload();
  await accountCard(page, "LinkedIn · Avery").waitFor();
  assert.equal(await page.getByText("Account connected.", { exact: true }).count(), 0, "shown only once");
  assert.equal(new URL(page.url()).search, "?mode=live&tab=accounts");
  assert.ok((await page.evaluate(() => history.length)) >= depth);

  await page.goto(`${new URL(page.url()).origin}/marketing?mode=live&tab=accounts&sign_in=denied`);
  await accountCard(page, "LinkedIn · Avery").waitFor();
  await page.waitForFunction(() => !new URL(location.href).searchParams.has("sign_in"));
  assert.equal(param(page, "tab"), "accounts");
  assert.equal(
    await page.getByText(/^Account connected\.|Sign-in cancelled/).count(),
    0,
    "an unknown value shows nothing",
  );
});

test("failed posts say why in plain words", async (t) => {
  const engine = freshEngine();
  const reasons = [
    ["needs_sign_in", "Failed: the account needed a new sign-in"],
    ["delivery_unconfirmed", "Failed: we could not confirm it went out. Check the platform before posting again."],
    ["brand_firewall", "Failed: it crossed the brand firewall"],
    ["media_not_ready", "Failed: the video was still processing"],
    ["media_refused", "Failed: the platform refused the media"],
    ["x_refused_403", "Failed: X refused it"],
    ["linkedin_refused_422", "Failed: LinkedIn refused it"],
    ["too_many_images", "Failed: too many images"],
  ] as const;
  engine.posts = reasons.map(([reason], index) => post(index + 1, { status: "failed", reason }));
  const page = await openMarketing(t, viewports[0], engine);
  for (const [index, [, label]] of reasons.entries()) {
    const row = queueRow(page, new RegExp(`Example post ${index + 1} for`));
    await row.getByText(label, { exact: true }).waitFor();
  }
  await queueRow(page, /Example post 6 for/).click();
  await detail(page).getByText("Failed: X refused it", { exact: true }).waitFor();
  assert.equal(await page.getByText(/_refused_|needs_sign_in|delivery_unconfirmed/).count(), 0);
});

const reelPath = `/api/engine/marketing/media/${id(13)}`;
const reelPost = (sequence: number) =>
  post(sequence, {
    platform: "instagram",
    social_account_id: id(100),
    account_handle: "example-instagram-a",
    format: "video",
    text: { version: 1, body: `Example Reel ${sequence} caption.` },
    media: [{ position: 1, document_id: id(13), media_type: "video/mp4", filename: "example-reel.mp4" }],
  });
/** The fixture serves no real video, so a test gives the element its shape and announces the metadata. */
const loadVideo = (page: Page, width: number, height: number) =>
  detail(page)
    .locator("video")
    .evaluate(
      (video, [width, height]) => {
        Object.defineProperty(video, "videoWidth", { configurable: true, value: width });
        Object.defineProperty(video, "videoHeight", { configurable: true, value: height });
        video.dispatchEvent(new Event("loadedmetadata"));
      },
      [width, height],
    );

for (const layout of viewports)
  test(`a video post plays inline and only a vertical Reel offers Safe zones on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    engine.posts = [reelPost(4)];
    const page = await openMarketing(t, layout, engine);
    await queueRow(page, /Example Reel 4/)
      .locator(".marketing-thumb.is-video svg")
      .waitFor();
    await queueRow(page, /Example Reel 4/).click();
    const video = detail(page).locator("video[controls][playsinline]");
    await video.waitFor({ state: "attached" });
    assert.equal(await video.getAttribute("src"), reelPath);
    assert.equal(await video.getAttribute("preload"), "metadata");
    assert.equal(await video.getAttribute("aria-label"), "Slide 1");
    assert.equal(await detail(page).locator("iframe").count(), 0);
    const safeZones = detail(page).getByRole("button", { name: "Safe zones", exact: true });
    const zones = detail(page).locator(".marketing-safe-zones > span");
    assert.equal(await safeZones.count(), 0, "no Safe zones before the video's shape is known");

    await loadVideo(page, 1080, 1920);
    await safeZones.click();
    assert.equal(await safeZones.getAttribute("aria-pressed"), "true");
    assert.deepEqual(await zones.evaluateAll((spans) => spans.map((span) => span.getAttribute("data-zone"))), [
      "top",
      "bottom",
      "side",
    ]);
    assert.deepEqual(await zones.allTextContents(), ["Top bar", "Caption and buttons", "Like · Comment · Share"]);
    assert.equal(await detail(page).locator(".marketing-safe-zones").getAttribute("aria-hidden"), "true");
    // Each ghost covers its share of the frame: top and bottom bands by height, the side column by width.
    const shares = await detail(page)
      .locator(".marketing-safe-zones")
      .evaluate((frame) => {
        const box = frame.getBoundingClientRect();
        const zone = (name: string) => {
          const rect = frame.querySelector(`[data-zone="${name}"]`)?.getBoundingClientRect();
          return rect
            ? { top: rect.top - box.top, right: box.right - rect.right, width: rect.width, height: rect.height }
            : null;
        };
        const [top, bottom, side] = [zone("top"), zone("bottom"), zone("side")];
        const share = (value: number | undefined, of: number) => Math.round(((value ?? 0) / of) * 100);
        return {
          top: share(top?.height, box.height),
          bottom: share(bottom?.height, box.height),
          side: share(side?.width, box.width),
          sideTop: share(side?.top, box.height),
          sideRight: share(side?.right, box.width),
          sideHeight: share(side?.height, box.height),
        };
      });
    assert.deepEqual(shares, { top: 14, bottom: 20, side: 15, sideTop: 14, sideRight: 0, sideHeight: 66 });
    assert.ok(await noOverflow(page), "no horizontal overflow with the zones on");
    await safeZones.click();
    assert.equal(await safeZones.getAttribute("aria-pressed"), "false");
    assert.equal(await zones.count(), 0);

    await safeZones.click();
    await zones.first().waitFor();
    await loadVideo(page, 1920, 1080);
    await safeZones.waitFor({ state: "detached" });
    assert.equal(await zones.count(), 0, "the zones leave with the button when the video turns out landscape");
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });

test("Feed folds a long Facebook caption behind more, and editing shows it whole", async (t) => {
  const engine = freshEngine();
  const body = `Example Facebook caption. ${"Demo practices weigh a second office. ".repeat(5)}`.trim();
  assert.ok(Array.from(body).length >= 200);
  engine.posts = [post(4, { platform: "facebook", text: { version: 1, body } })];
  const page = await openMarketing(t, viewports[0], engine);
  await queueRow(page, /Example Facebook caption/).click();
  const previewMode = detail(page).getByRole("group", { name: "Preview" });
  const caption = detail(page).locator(".marketing-caption");
  assert.equal(
    await previewMode.getByRole("button", { name: "Full", exact: true }).getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(await caption.textContent(), body);

  await previewMode.getByRole("button", { name: "Feed", exact: true }).click();
  assert.equal(
    await previewMode.getByRole("button", { name: "Feed", exact: true }).getAttribute("aria-pressed"),
    "true",
  );
  await caption.getByText("… more", { exact: true }).waitFor();
  const shown = (await caption.textContent())?.replace(/… more$/, "") ?? "";
  assert.ok(Array.from(shown).length <= 125 && body.startsWith(`${shown} `), shown);
  await detail(page)
    .getByText(`Facebook folds at 125 characters · ${Array.from(body).length - Array.from(shown).length} hidden`, {
      exact: true,
    })
    .waitFor();

  await detail(page).getByRole("button", { name: "Edit", exact: true }).click();
  assert.equal(await detail(page).getByLabel("Caption").inputValue(), body);
  assert.equal(await detail(page).getByText("… more").count(), 0);
  await detail(page)
    .getByText(`${Array.from(body).length} characters`, { exact: true })
    .waitFor();
  await detail(page).getByRole("button", { name: "Discard edits", exact: true }).click();
  await caption.getByText("… more", { exact: true }).waitFor();
  await previewMode.getByRole("button", { name: "Full", exact: true }).click();
  assert.equal(await caption.textContent(), body);
});

test("an Instagram carousel in Feed shows where a reshow opens, and X has no feed preview", async (t) => {
  const engine = freshEngine();
  engine.posts = [
    post(4, {
      platform: "instagram",
      social_account_id: id(100),
      account_handle: "example-instagram-a",
      text: { version: 1, body: "Example carousel caption." },
      media: [media(21, 1), media(22, 2), media(23, 3)],
    }),
    post(5, { platform: "x", text: { version: 1, body: `Example X post. ${"Demo words. ".repeat(20)}`.trim() } }),
  ];
  const page = await openMarketing(t, viewports[0], engine);
  await queueRow(page, /Example carousel caption/).click();
  await detail(page).getByText("Slide 1 of 3", { exact: true }).waitFor();
  const reshow = detail(page).getByText("Reshow opens on slide 2", { exact: true });
  const showSlide2 = detail(page).locator(".marketing-actions").getByRole("button", { name: "Show slide 2" });
  assert.equal(await reshow.count(), 0, "Full mode never shows the reshow hint");
  await detail(page).getByRole("group", { name: "Preview" }).getByRole("button", { name: "Feed" }).click();
  await reshow.waitFor();
  await showSlide2.click();
  await detail(page).getByText("Slide 2 of 3", { exact: true }).waitFor();
  await page.keyboard.press("Escape");

  await queueRow(page, /Example X post/).click();
  await detail(page)
    .getByText(/Example X post/)
    .waitFor();
  assert.equal(await detail(page).getByRole("group", { name: "Preview" }).count(), 0);
  assert.equal(await detail(page).getByText("… more").count(), 0);
});

/** Visible Marketing controls and links narrower or shorter than a 44px tap target. */
const smallTargets = (page: Page) =>
  page.evaluate(() =>
    ["marketing", "marketingHeader", "marketingTabs", "marketingBand"]
      .map((id) => document.getElementById(id))
      .flatMap((root) => [...(root?.querySelectorAll("button, a, input, select, textarea, summary") ?? [])])
      .filter((node) => {
        const { width, height } = node.getBoundingClientRect();
        return node.checkVisibility() && (width < 44 || height < 44);
      })
      .map((node) => node.textContent?.trim() || node.getAttribute("aria-label") || node.tagName),
  );

for (const viewport of [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 700, height: 900 },
  { width: 740, height: 390 },
  { width: 844, height: 390 },
])
  test(`every Marketing control is a 44px touch target at ${viewport.width}x${viewport.height}`, async (t) => {
    const engine = controlRoomEngine();
    engine.linkedin = [...missing, measured];
    const layout: Layout = { name: "touch", viewport, hasTouch: true };
    const page = await openMarketing(t, layout, engine, "");
    assert.ok(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), "a touch screen");
    const expectTargets = async (state: string) => assert.deepEqual(await smallTargets(page), [], state);
    await card(page, /Example post 6 for/).waitFor();
    await expectTargets("Mine calendar");
    await card(page, /Example post 6 for/).click();
    await workspace(page).getByText("Slide 1 of 3", { exact: true }).waitFor();
    await workspace(page)
      .getByText(/checks? flagged/)
      .click();
    await workspace(page).getByText("AI writing: flagged 62").click();
    await expectTargets("open carousel post");
    await workspace(page).getByRole("button", { name: "Edit", exact: true }).click();
    await expectTargets("edit form");
    await workspace(page).getByRole("button", { name: "Close", exact: true }).click();
    await openView(page, "LinkedIn numbers");
    await page
      .getByRole("form", { name: /One-week numbers/ })
      .first()
      .waitFor();
    await page.getByText(/Measured posts/).click();
    await expectTargets("LinkedIn numbers");
    await page.getByRole("tab", { name: "Campaign Book", exact: true }).click();
    await page.getByRole("list", { name: "Campaign Book designs" }).waitFor();
    await expectTargets("Templates");
    await openView(page, "Brain & voice");
    await page.getByRole("button", { name: "Add rule", exact: true }).click();
    await page.getByRole("form", { name: "Add rule" }).waitFor();
    await expectTargets("Add rule");
    await choosePartner(page, "All");
    await page.getByRole("tab", { name: "Queue", exact: true }).click();
    await page.getByRole("region", { name: "Team snapshot" }).waitFor();
    await expectTargets("team snapshot");
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });

const paidTab = (page: Page) => page.getByRole("tab", { name: "Paid ads", exact: true });
const adCard = (page: Page, name: string) => page.getByRole("article", { name, exact: true });
/** Brain & voice and LinkedIn numbers open from Accounts; every other view is a tab. */
async function openView(page: Page, name: string) {
  const tool = new Map([
    ["LinkedIn numbers", "LinkedIn numbers"],
    ["Brain & voice", "Brain & voice"],
  ]).get(name);
  if (!tool) return page.getByRole("tab", { name, exact: true }).click();
  await page.getByRole("tab", { name: "Accounts", exact: true }).click();
  await page.getByRole("region", { name: "Tools and voice" }).getByRole("button", { name: tool, exact: true }).click();
}

const button = (scope: Pick<Page, "getByRole">, name: string) => scope.getByRole("button", { name, exact: true });
const adTable = (page: Page) => page.getByRole("table", { name: "Ads", exact: true });
const adRow = (page: Page, name: string) =>
  adTable(page)
    .getByRole("row")
    .filter({ has: page.getByText(name, { exact: true }) })
    .first();
/** Opens the ad's inspector under its row unless it is already open. */
async function inspect(page: Page, name: string) {
  const card = adCard(page, name);
  if (!(await card.isVisible())) await button(page, `Inspect ${name}`).click();
  await card.waitFor();
  return card;
}

function adWrite(engine: Engine, index: number, path: string, expected: object) {
  const write = engine.writes.at(index);
  assert.ok(write);
  assert.equal(write.path, path);
  assert.equal(write.csrf, "synthetic");
  const { idempotency_key, ...body } = write.body;
  assert.match(String(idempotency_key), uuid);
  assert.deepEqual(body, expected);
}

test("Paid ads reads on first open, keeps its address and shares the same list across partner views", async (t) => {
  const engine = controlRoomEngine();
  engine.paidAds.ads = [sampleAd(301, "Example workspace campaign", "live")];
  const page = await openMarketing(t, viewports[0], engine, "tab=accounts");
  await page.getByRole("list", { name: "Social accounts" }).waitFor();
  assert.deepEqual(engine.paidReads, []);
  const tabs = await page.getByRole("tablist", { name: "Marketing views" }).getByRole("tab").allTextContents();
  assert.deepEqual(tabs, ["Queue", "Scorecard", "Paid ads", "Campaign Book", "Accounts"]);
  await paidTab(page).click();
  const card = await inspect(page, "Example workspace campaign");
  await card.getByText("Running", { exact: true }).waitFor();
  await card.getByText(featuredPost.handle, { exact: true }).waitFor();
  assert.equal(await card.getByRole("link").getAttribute("href"), "https://engine.example.test/go/example-301");
  await card.getByText("$12.10 of $50.00", { exact: true }).waitFor();
  await card.getByText("$42.10 of $500.00", { exact: true }).waitFor();
  const monthly = page.getByRole("region", { name: "Monthly ad spending" });
  await monthly.getByText("$42.10 of $1,000.00", { exact: true }).waitFor();
  await monthly.getByText("$500.00 of $1,000.00", { exact: true }).waitFor();
  await choosePartner(page, "All");
  await card.waitFor();
  await choosePartner(page, shown(ownerB));
  await card.waitFor();
  assert.equal(param(page, "tab"), "ads");
  assert.deepEqual(engine.paidReads, [adsPath, `${adsPath}/scorecard?month=2026-12`]);
  await page.getByRole("tab", { name: "Accounts", exact: true }).click();
  await paidTab(page).click();
  await inspect(page, "Example workspace campaign");
  assert.deepEqual(
    engine.paidReads.filter((path) => path === adsPath),
    [adsPath],
    "the first list read is reused",
  );

  engine.paidAds.month.ceiling_cents = null;
  engine.paidAds.ads_connection = "missing";
  await page.reload();
  await monthly.getByText("Set a December budget to approve ads.", { exact: true }).waitFor();
  await monthly
    .getByText("The ads connection is not set up yet. Approved ads wait until it is.", { exact: true })
    .waitFor();
  assert.equal(await paidTab(page).getAttribute("aria-selected"), "true");
  assert.equal(param(page, "partner"), ownerB.slug);
  assert.equal(param(page, "tab"), "ads");
});

test("Paid ads says the list is unavailable when its first read fails and recovers on Try again", async (t) => {
  const engine = freshEngine();
  engine.failAds = true;
  engine.paidAds.ads = [sampleAd(301, "Example live ad", "live")];
  const page = await openMarketing(t, viewports[0], engine, "tab=ads", [`500 ${adsPath}`]);
  await page.getByText("Paid ads are unavailable.").waitFor();
  assert.equal(await page.getByText("Reading paid ads…", { exact: true }).count(), 0);
  engine.failAds = false;
  await button(page, "Try again").click();
  await adRow(page, "Example live ad").waitFor();
  await page.getByRole("region", { name: "Monthly ad spending" }).waitFor();
});

test("New ad saves the selected inquiry offer as its only destination", async (t) => {
  const engine = freshEngine();
  engine.paidAds.inquiry_offers = [featuredOffer];
  const page = await openMarketing(t, viewports[0], engine, "tab=ads");
  await button(page, "New ad").click();
  const form = page.getByRole("form", { name: "New ad" });
  const destination = form.getByRole("combobox", { name: "Destination", exact: true });
  await destination.selectOption({ label: "External URL" });
  await form.getByLabel("Destination URL").fill("https://www.example.test/workspace");
  await destination.selectOption({ label: "Lease timeline audit" });
  assert.equal(await form.getByLabel("Destination URL").count(), 0);

  await form.getByLabel("Published Facebook post").selectOption(featuredPost.id);
  await form.getByLabel("Ad name").fill("Example inquiry ad");
  await form.getByLabel("Headline").fill("Example lease review");
  await form.getByLabel("Start (Central)").fill("2026-12-07T08:00");
  await form.getByLabel("End (Central)").fill("2026-12-21T08:00");
  await form.getByLabel("Daily cap ($)").fill("50.00");
  await form.getByLabel("Total cap ($)").fill("500.00");
  await form.getByLabel("Place name").fill("Example City");
  await form.getByLabel("Meta place key").fill("2400001");
  await button(form, "Save draft").click();
  await adCard(page, "Example inquiry ad").waitFor();
  const write = engine.writes.at(0);
  assert.ok(write);
  assert.equal(write.path, adsPath);
  const { idempotency_key: _key, version: _version, ...draft } = write.body;
  assert.deepEqual(draft, { post_id: featuredPost.id, name: "Example inquiry ad", offer: "lease_timeline_audit" });
});

test("Paid ads drafts Housing by default, edits targeting, and confirms the exact saved version", async (t) => {
  const engine = freshEngine();
  engine.paidAds.inquiry_offers = [featuredOffer];
  engine.paidAds.promotable_posts.push({ ...featuredPost, id: id(202), format: "video", text: "Example video post" });
  const page = await openMarketing(t, viewports[1], engine, "tab=ads");
  await button(page, "New ad").click();
  const form = page.getByRole("form", { name: "New ad" });
  const category = form.getByLabel("Housing special ad category");
  const minAge = form.getByLabel("Minimum age");
  const maxAge = form.getByLabel("Maximum age");
  const radius = form.getByLabel("Radius (miles)");
  assert.equal(await category.isChecked(), true);
  assert.equal(await minAge.inputValue(), "18");
  assert.equal(await maxAge.inputValue(), "65");
  assert.ok(await minAge.isDisabled());
  assert.ok(await maxAge.isDisabled());
  assert.ok(await button(form, "Add interest").isDisabled());
  assert.ok(await form.locator("option[value=zip]").evaluate((option: HTMLOptionElement) => option.disabled));
  assert.equal(await form.getByRole("option", { name: /Example video post/ }).count(), 0);
  assert.equal(await radius.getAttribute("min"), "15");

  await form.getByLabel("Published Facebook post").selectOption(featuredPost.id);
  await form.getByLabel("Ad name").fill("Example workspace campaign");
  await form.getByRole("combobox", { name: "Destination", exact: true }).selectOption({ label: "External URL" });
  await form.getByLabel("Destination URL").fill("https://www.example.test/workspace");
  await form.getByLabel("Headline").fill(adVersion.headline);
  await form.getByLabel("Start (Central)").fill("2026-12-07T08:00");
  await form.getByLabel("End (Central)").fill("2026-12-21T08:00");
  await form.getByLabel("Daily cap ($)").fill("14");
  await form.getByText("Meta daily budget $8.00", { exact: true }).waitFor();
  await form.getByLabel("Daily cap ($)").fill("50.00");
  await form.getByText("Meta daily budget $28.57", { exact: true }).waitFor();
  await form.getByLabel("Total cap ($)").fill("$500.00");
  await form.getByLabel("Instagram", { exact: true }).check();
  await form.getByLabel("Place name").fill("Example City");
  await form.getByLabel("Meta place key").fill("2400001");
  await radius.fill("14");
  assert.equal(await radius.evaluate((element: HTMLInputElement) => element.validity.rangeUnderflow), true);

  await category.uncheck();
  assert.equal(await radius.getAttribute("min"), "10");
  await minAge.fill("30");
  await maxAge.fill("55");
  await button(form, "Add place").click();
  const zip = form.getByRole("group", { name: "Place 2", exact: true });
  await zip.getByLabel("Place type").selectOption("zip");
  await zip.getByLabel("Place name").fill("Example ZIP");
  await zip.getByLabel("Meta place key").fill("US:00001");
  await button(form, "Add interest").click();
  await form.getByLabel("Interest name").fill("Architecture");
  await form.getByLabel("Meta interest ID").fill("6003000000001");

  await category.check();
  assert.equal(await minAge.inputValue(), "18");
  assert.equal(await maxAge.inputValue(), "65");
  assert.equal(await radius.inputValue(), "15");
  assert.equal(await zip.count(), 0);
  assert.equal(await form.getByLabel("Interest name").count(), 0);
  assert.ok(await button(form, "Add interest").isDisabled());
  await button(form, "Save draft").click();

  const card = adCard(page, "Example workspace campaign");
  await card.getByText("Housing special ad category", { exact: true }).waitFor();
  const { meta_daily_budget_cents: _budget, ...base } = adVersion;
  const housing = {
    ...base,
    starts_at: "2026-12-07T14:00:00.000Z",
    ends_at: "2026-12-21T14:00:00.000Z",
    special_ad_category: "housing",
    audience: {
      age_min: 18,
      age_max: 65,
      places: [{ kind: "city", key: "2400001", name: "Example City", radius_miles: 15 }],
      interests: [],
    },
  };
  adWrite(engine, 0, adsPath, {
    post_id: featuredPost.id,
    name: "Example workspace campaign",
    destination: "https://www.example.test/workspace",
    version: housing,
  });
  await button(card, "Approve this version").click();
  const housingApproval = card.getByRole("group", { name: "Approve version 1" });
  await housingApproval.getByText("Housing special ad category", { exact: true }).waitFor();
  await housingApproval.getByText("People aged 18–65+ within 15 miles of Example City", { exact: true }).waitFor();
  await button(housingApproval, "Cancel").click();

  await button(card, "Edit").click();
  const edit = card.getByRole("form", { name: "Edit ad" });
  const editCategory = edit.getByLabel("Housing special ad category");
  assert.ok(await editCategory.isChecked());
  assert.equal(await edit.getByLabel("Start (Central)").inputValue(), "2026-12-07T08:00");
  await editCategory.uncheck();
  await edit.getByLabel("Minimum age").fill("30");
  await edit.getByLabel("Maximum age").fill("55");
  await edit.getByLabel("Radius (miles)").fill("10");
  await button(edit, "Add place").click();
  const editZip = edit.getByRole("group", { name: "Place 2", exact: true });
  await editZip.getByLabel("Place type").selectOption("zip");
  await editZip.getByLabel("Place name").fill("Example ZIP");
  await editZip.getByLabel("Meta place key").fill("US:00001");
  await button(edit, "Add interest").click();
  await edit.getByLabel("Interest name").fill("Architecture");
  await edit.getByLabel("Meta interest ID").fill("6003000000001");
  await button(edit, "Save new version").click();
  await card
    .getByText("People aged 30–55 within 10 miles of Example City or in Example ZIP, interested in Architecture", {
      exact: true,
    })
    .waitFor();
  const path = `${adsPath}/${id(310)}`;
  adWrite(engine, 1, `${path}/versions`, {
    version: {
      ...housing,
      special_ad_category: "none",
      audience: {
        age_min: 30,
        age_max: 55,
        places: [
          { kind: "city", key: "2400001", name: "Example City", radius_miles: 10 },
          { kind: "zip", key: "US:00001", name: "Example ZIP" },
        ],
        interests: [{ id: "6003000000001", name: "Architecture" }],
      },
    },
  });
  const disclosed = await card.getByRole("listitem").allTextContents();
  await button(card, "Approve this version").click();
  const approval = card.getByRole("group", { name: "Approve version 2" });
  await approval.getByText("Approve version 2?", { exact: true }).waitFor();
  assert.deepEqual(await approval.getByRole("listitem").allTextContents(), disclosed);
  await button(approval, "Cancel").click();
  assert.equal(engine.writes.length, 2);
  await button(card, "Approve this version").click();
  await button(approval, "Approve version 2").click();
  await card.getByText("Building at Meta", { exact: true }).waitFor();
  adWrite(engine, 2, `${path}/approval`, { version: 2 });
});

test("Paid ads preserves the reviewed version through a concurrent draft edit", async (t) => {
  const engine = freshEngine();
  const draft = sampleAd(301, "Example draft", "draft");
  engine.paidAds.ads = [draft];
  const path = `${adsPath}/${draft.id}`;
  const page = await openMarketing(t, viewports[0], engine, "tab=ads", [`409 ${path}/approval`]);
  const card = await inspect(page, draft.name);
  await button(card, "Approve this version").click();
  draft.latest_version = 2;
  draft.version.headline = "Example revised headline";
  await button(card, "Approve version 1").click();
  adWrite(engine, 0, `${path}/approval`, { version: 1 });
  await card.getByText("Example revised headline", { exact: true }).waitFor();
  await page.getByText("A newer version was saved. Review it before approving.", { exact: true }).waitFor();
  await button(card, "Discard").click();
  await card.waitFor({ state: "detached" });
  adWrite(engine, 1, `${path}/discard`, {});
});

test("Paid ads applies access and pending-control rules, and confirms each stop inline", async (t) => {
  const engine = controlRoomEngine();
  const live = sampleAd(301, "Example live ad", "live");
  const paused = sampleAd(302, "Example paused ad", "paused");
  const draft = sampleAd(303, "Example draft", "draft");
  const approved = sampleAd(304, "Example approved ad", "approved");
  const building = sampleAd(305, "Example building ad", "launching");
  engine.paidAds.ads = [live, paused, draft, approved, building];
  engine.paidAds.can_approve = false;
  const page = await openMarketing(t, viewports[0], engine, "tab=ads&partner=all");
  const liveCard = adCard(page, live.name);
  const pausedCard = adCard(page, paused.name);
  const draftCard = await inspect(page, draft.name);
  assert.equal(await button(draftCard, "Approve this version").count(), 0);
  await button(draftCard, "Edit").waitFor();
  await inspect(page, paused.name);
  assert.equal(await draftCard.count(), 0, "one ad is inspected at a time");
  assert.equal(await button(pausedCard, "Resume").count(), 0);
  await button(page, "Stop every ad").waitFor();
  await button(await inspect(page, approved.name), "Stop").waitFor();
  await button(await inspect(page, building.name), "Stop").waitFor();
  await inspect(page, live.name);
  await button(liveCard, "Pause").click();
  await liveCard.getByText("Pause asked, waiting for Meta to confirm", { exact: true }).waitFor();
  adWrite(engine, 0, `${adsPath}/${live.id}/control`, { action: "pause" });

  engine.paidAds.can_approve = true;
  await page.reload();
  await inspect(page, live.name);
  await liveCard.getByText("Pause asked, waiting for Meta to confirm", { exact: true }).waitFor();
  assert.equal(await button(liveCard, "Resume").count(), 0);
  await inspect(page, paused.name);
  await button(pausedCard, "Resume").click();
  await pausedCard.getByText("Running", { exact: true }).waitFor();
  adWrite(engine, 1, `${adsPath}/${paused.id}/control`, { action: "resume" });

  await inspect(page, live.name);
  await button(liveCard, "Stop").click();
  await liveCard
    .getByText("Stopping is final. Meta stops delivering, and a new ad is needed to run again.", { exact: true })
    .waitFor();
  assert.equal(engine.writes.length, 2);
  await button(liveCard, "Stop this ad").click();
  await liveCard.getByText("Stop asked, waiting for Meta to confirm", { exact: true }).waitFor();
  await liveCard.getByText("Stopped by a partner", { exact: true }).waitFor();
  adWrite(engine, 2, `${adsPath}/${live.id}/control`, { action: "stop" });
  assert.equal(await button(liveCard, "Stop").count(), 0);

  await button(page, "Stop every ad").click();
  const stopAll = page.getByRole("group", { name: "Stop every ad", exact: true });
  await stopAll.getByText("Stop every approved, building, running and paused ad now? Stopping is final.").waitFor();
  assert.equal(engine.writes.length, 3);
  await button(stopAll, "Stop every ad").click();
  await adRow(page, paused.name).getByText("Stopped", { exact: true }).waitFor();
  adWrite(engine, 3, `${adsPath}/stop-all`, {});
  for (const row of [paused, approved, building])
    await (await inspect(page, row.name)).getByText("Stopped with every ad", { exact: true }).waitFor();
  await adRow(page, draft.name).getByText("Draft", { exact: true }).waitFor();
});

test("Paid ads summarizes the month, filters by status and lists each ad's results in a table", async (t) => {
  const engine = freshEngine();
  const live = sampleAd(301, "Example live ad", "live");
  const draft = sampleAd(302, "Example draft", "draft");
  const paused = sampleAd(303, "Example paused ad", "paused");
  draft.version.special_ad_category = "housing";
  engine.paidAds.ads = [live, draft, paused];
  engine.paidScorecard.paid = { ...paidResults };
  engine.paidScorecard.ads = [
    {
      ...paidResults,
      ad_id: live.id,
      name: live.name,
      status: "live",
      diagnosis: { primary_flag: "fix_landing_page", action: "Change only the landing page." },
    },
  ];
  const page = await openMarketing(t, viewports[0], engine, "tab=ads");
  const summary = page.getByRole("region", { name: "Monthly ad spending" });
  const facts = summary.getByRole("definition");
  await summary.getByText("$37.50", { exact: true }).waitFor();
  assert.deepEqual(await summary.getByRole("term").allTextContents(), [
    "Spend",
    "Impressions",
    "Link clicks",
    "CTR",
    "Leads",
    "Cost per lead",
    "Page views",
    "People by stage (estimate)",
    "Cost per person (estimate)",
  ]);
  assert.deepEqual(await facts.allTextContents(), [
    "$150.00",
    "18,200",
    "240",
    "1.32%",
    "4",
    "$37.50",
    "135",
    "2",
    "$75.00",
  ]);
  await summary.getByText("December 2026 ad spending", { exact: true }).waitFor();
  await summary.getByText("$42.10 of $1,000.00", { exact: true }).waitFor();

  const table = adTable(page);
  assert.deepEqual(await table.getByRole("columnheader").allTextContents(), [
    "Status",
    "Campaign / ad",
    "Budget",
    "Spend",
    "Impressions",
    "Clicks · CTR",
    "Leads · CPL",
    "Action",
  ]);
  const cells = (name: string) =>
    adRow(page, name)
      .getByRole("cell")
      .allInnerTexts()
      .then((texts) => texts.map((text) => text.replaceAll("\n", " ")));
  assert.deepEqual(await cells(live.name), [
    "Running",
    `Example live ad ${adVersion.headline} · ${featuredPost.handle}`,
    "$50.00/day $500.00 total",
    "$150.00",
    "18,200",
    "240 1.32%",
    "4 $37.50",
    "Inspect",
  ]);
  assert.deepEqual((await cells(draft.name)).slice(1, 7), [
    `Example draft ${adVersion.headline} · ${featuredPost.handle} Housing`,
    "$50.00/day $500.00 total",
    "—",
    "—",
    "— —",
    "— —",
  ]);
  const boxes = await adRow(page, live.name)
    .getByRole("cell")
    .evaluateAll((list) => list.map((cell) => cell.getBoundingClientRect().top));
  assert.equal(new Set(boxes).size, 1, "a computer reads each ad on one row");
  assert.ok(await noOverflow(page), "no horizontal page overflow");

  const rowNames = () => table.locator("tbody > tr:not(.marketing-ad-detail) .marketing-row-title").allTextContents();
  const filter = (name: string) => page.getByRole("group", { name: "Ad status" }).getByRole("button", { name });
  assert.equal(await filter("All").getAttribute("aria-pressed"), "true");
  await filter("Live").click();
  assert.deepEqual(await rowNames(), [live.name]);
  const liveCard = await inspect(page, live.name);
  await liveCard.getByText("Change only the landing page.", { exact: true }).waitFor();
  await liveCard.getByRole("term").filter({ hasText: "People by stage (estimate)" }).waitFor();
  await liveCard.getByText(/existing clients and leads past New/).waitFor();
  await liveCard.getByText("$75.00", { exact: true }).waitFor();
  await page.getByRole("button", { name: `Close ${live.name}` }).click();
  await filter("Needs approval").click();
  assert.deepEqual(await rowNames(), [draft.name]);
  await filter("Paused / Stopped").click();
  assert.deepEqual(await rowNames(), [paused.name]);
  await filter("Draft").click();
  const draftCard = await inspect(page, draft.name);
  await draftCard.getByRole("figure", { name: "Ad preview" }).getByText("Learn more", { exact: true }).waitFor();
  await draftCard.getByText("Housing special ad category", { exact: true }).waitFor();
  await filter("Live").click();
  assert.deepEqual(await rowNames(), [live.name, draft.name], "the inspected ad stays listed");
  await button(draftCard, "Approve this version").click();
  await button(draftCard, "Approve version 1").click();
  await adRow(page, draft.name).getByText("Building at Meta", { exact: true }).waitFor();
  adWrite(engine, 0, `${adsPath}/${draft.id}/approval`, { version: 1 });

  engine.paidScorecard.paid = {
    ...paidResults,
    spend_cents: 0,
    impressions: 0,
    link_clicks: 0,
    leads: 0,
    page_views: 0,
    qualified_conversations: 0,
    cost_per_qualified_conversation_cents: null,
  };
  engine.paidScorecard.ads = [];
  await page.getByLabel("Month", { exact: true }).selectOption("2026-11");
  await summary.getByText("November 2026 ad spending", { exact: true }).waitFor();
  await summary.getByText("No budget was set for November.", { exact: true }).waitFor();
  assert.deepEqual(await facts.allTextContents(), ["$0.00", "0", "0", "—", "0", "—", "0", "0", "—"]);
  assert.ok(engine.paidReads.includes(`${adsPath}/scorecard?month=2026-11`));
});

test("Scorecard counts submissions for the selected week across partner views", async (t) => {
  const engine = freshEngine();
  const outcomes = ["new_lead", "known_contact", "known_contact", "needs_review"] as const;
  engine.brief.demand.inquiries = outcomes.map((outcome, index) => ({
    link_code: "abc1234",
    post_id: id(80),
    ad_id: index === 2 ? id(301) : null,
    received_at: `2026-12-01T17:0${index}:00Z`,
    outcome,
  }));
  const page = await openMarketing(t, viewports[0], engine, "tab=scorecard");
  const summary = page.getByRole("region", { name: "Results", exact: true });
  const expected = "4 submissions · 1 new · 2 known · 1 needs review";
  await summary.getByText(expected, { exact: true }).waitFor();
  for (const label of [
    "Team inquiries · Nov 30 – Dec 6",
    "Posts with one-week numbers · Nov 23 – 29",
    "Best format · Nov 23 – 29",
    "Attributed leads · all time",
    "Link clicks · past 30 days",
  ])
    await summary.getByRole("term").filter({ hasText: label }).waitFor();
  await summary.getByText("1 of 2 published posts", { exact: true }).waitFor();
  await choosePartner(page, shown(ownerB));
  await summary.getByText("0 of 0 published posts", { exact: true }).waitFor();
  await summary.getByText(expected, { exact: true }).waitFor();

  await page.getByRole("button", { name: "Next week" }).click();
  await summary.getByText("Team inquiries · Dec 7 – 13", { exact: true }).waitFor();
  await summary.getByText("No submissions", { exact: true }).waitFor();
  await summary.getByText("Posts with one-week numbers · Nov 30 – Dec 6", { exact: true }).waitFor();

  delete engine.brief.demand.inquiries;
  await page.getByRole("button", { name: "Previous week" }).click();
  await summary.getByText("Team inquiries · Nov 30 – Dec 6", { exact: true }).waitFor();
  await summary.getByText("Submission counts unavailable", { exact: true }).waitFor();
});

test("Scorecard shows paid spend with readings missing as Unavailable in totals and rows", async (t) => {
  const engine = freshEngine();
  const unread = {
    ...paidResults,
    spend_cents: 0,
    leads: 1,
    cost_per_lead_cents: 0,
    qualified_conversations: 1,
    cost_per_qualified_conversation_cents: 0,
    spend_complete: false,
  };
  engine.paidScorecard = {
    ...engine.paidScorecard,
    ceiling_cents: 100000,
    paid: unread,
    ads: [{ ...unread, ad_id: id(308), name: "Example unread ad", status: "live" }],
  };
  const page = await openMarketing(t, viewports[0], engine, "tab=accounts");
  await page.getByRole("tab", { name: "Scorecard", exact: true }).click();
  const results = page.getByRole("region", { name: "Paid ads this month" });
  const paid = results.getByLabel("Paid results");
  await paid.getByText("Unavailable of $1,000.00", { exact: true }).waitFor();
  const row = results.getByRole("list", { name: "Ad results" }).getByRole("listitem");
  for (const scope of [paid, row]) {
    const facts = Object.fromEntries(
      await scope
        .locator("dt")
        .evaluateAll((terms) => terms.map((term) => [term.textContent, term.nextElementSibling?.textContent])),
    );
    assert.equal(facts["Cost per lead"], "Unavailable");
    assert.equal(facts["Cost per person (estimate)"], "Unavailable");
  }
  await row.getByText("Unavailable", { exact: true }).first().waitFor();
  assert.equal(await results.getByText(/\$0\.00/).count(), 0, "no spend or cost shows a false $0.00");
});

test("Scorecard shows paid and organic results for the current Central month below Results", async (t) => {
  const engine = freshEngine();
  const page = await openMarketing(t, viewports[0], engine, "tab=accounts");
  await page.getByRole("list", { name: "Social accounts" }).waitFor();
  assert.deepEqual(engine.paidReads, []);
  await page.clock.setFixedTime(new Date("2027-01-01T03:00:00Z"));
  const openScorecard = () => page.getByRole("tab", { name: "Scorecard", exact: true }).click();
  const results = page.getByRole("region", { name: "Paid ads this month" });
  const paid = results.getByLabel("Paid results");
  const organic = results.getByLabel("Organic results");
  const summary = page.getByRole("region", { name: "Results", exact: true });
  await Promise.all([
    page.waitForResponse((response) => response.url().includes(`${adsPath}/scorecard`)),
    openScorecard(),
  ]);
  await summary.waitFor();
  assert.deepEqual(engine.paidReads, [`${adsPath}/scorecard?month=2026-12`]);
  assert.equal(await results.count(), 0, "no ads and no ceiling");

  await page.clock.setFixedTime(now);
  engine.paidScorecard.hub_views = 184;
  await page.reload();
  await organic.getByText("184", { exact: true }).waitFor();
  assert.deepEqual((await organic.locator("dt").allTextContents()).slice(0, 2), ["Hub views", "Human clicks"]);
  assert.equal(await paid.getByText("Hub views", { exact: true }).count(), 0);

  engine.paidScorecard.ceiling_cents = 100000;
  await page.reload();
  await results.getByText("No leads yet", { exact: true }).waitFor();
  await results.getByText("$0.00 of $1,000.00", { exact: true }).waitFor();
  assert.equal(await results.getByText(/^Inquiries:/).count(), 0);

  engine.paidScorecard.paid = { ...paidResults, inquiries: { new_lead: 4, known_contact: 1, needs_review: 0 } };
  Object.assign(engine.paidScorecard.organic, {
    inquiries: { new_lead: 3, known_contact: 2, needs_review: 1 },
    page_views: 162,
    qualified_conversations: 1,
    cost_per_qualified_conversation_cents: null,
  });
  engine.paidScorecard.ads = [
    { ...paidResults, ad_id: id(301), name: "Example workspace ad", status: "live" },
    {
      ...paidResults,
      spend_cents: 0,
      leads: 0,
      cost_per_lead_cents: null,
      qualified_conversations: 0,
      cost_per_qualified_conversation_cents: null,
      ad_id: id(302),
      name: "Example second ad",
      status: "discarded",
    },
  ];
  await page.reload();
  await results.getByText("$150.00 of $1,000.00", { exact: true }).waitFor();
  await results.getByText("Inquiries: 4 new leads, 1 already known, 0 to review", { exact: true }).waitFor();
  await results.getByText("Inquiries: 3 new leads, 2 already known, 1 to review", { exact: true }).waitFor();
  await results.getByText(/existing clients and leads past New/).waitFor();
  assert.equal(await results.getByRole("term").filter({ hasText: "People by stage (estimate)" }).count(), 4);
  for (const number of ["18,200", "240", "190", "4", "$37.50", "210", "3", "135", "$75.00", "162"]) {
    await results.getByText(number, { exact: true }).first().waitFor();
  }
  await organic.getByText("—", { exact: true }).waitFor();
  assert.equal(await organic.evaluate((dl) => getComputedStyle(dl).display), "grid");
  const [paidBox, organicBox] = await Promise.all([paid.boundingBox(), organic.boundingBox()]);
  assert.ok(paidBox && organicBox && organicBox.x > paidBox.x);
  const rows = results.getByRole("list", { name: "Ad results" }).getByRole("listitem");
  assert.equal(await rows.count(), 2);
  await rows.filter({ hasText: "Example workspace ad" }).getByText("$37.50", { exact: true }).waitFor();
  await rows.filter({ hasText: "Example second ad" }).getByText("No leads yet", { exact: true }).waitFor();
  const left = await summary.boundingBox();
  const right = await results.boundingBox();
  assert.ok(left && right && right.y >= left.y + left.height && left.width >= right.width);

  engine.paidScorecard.ceiling_cents = null;
  await page.reload();
  await results.getByText("$150.00 · No budget set", { exact: true }).waitFor();
  assert.equal(await rows.count(), 2);

  engine.paidScorecard.ads = [];
  engine.paidScorecard.paid.inquiries = { new_lead: 0, known_contact: 0, needs_review: 0 };
  await page.reload();
  await results.getByText("Inquiries: 3 new leads, 2 already known, 1 to review", { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await nextFrames(page);
  assert.ok(await noOverflow(page));
  assert.equal(await organic.evaluate((dl) => getComputedStyle(dl).display), "grid");
});

for (const width of [320, 390])
  test(`Paid ads keeps every status visible and tappable at ${width}px`, async (t) => {
    const engine = freshEngine();
    engine.paidAds.ads = [sampleAd(301, "Example running ad", "live"), sampleAd(302, "Example stopped ad", "stopped")];
    engine.paidScorecard.paid = { ...paidResults, spend_cents: 100000 };
    const phone = viewports[1];
    const page = await openMarketing(t, { ...phone, viewport: { ...phone.viewport, width } }, engine, "tab=ads");
    const filters = page.getByRole("group", { name: "Ad status" });
    const targets = filters.getByRole("button");
    await targets.first().waitFor();
    const clipped = await targets.evaluateAll((buttons) =>
      buttons.flatMap((target) => {
        const bounds = target.getBoundingClientRect();
        const group = target.parentElement?.getBoundingClientRect();
        const label = document.createRange();
        label.selectNodeContents(target);
        const text = label.getBoundingClientRect();
        return group &&
          bounds.width >= 44 &&
          bounds.height >= 44 &&
          bounds.left >= group.left &&
          bounds.right <= Math.min(group.right, window.innerWidth) &&
          text.left >= bounds.left &&
          text.right <= bounds.right
          ? []
          : [target.textContent];
      }),
    );
    assert.deepEqual(clipped, [], "every status label fits inside a visible 44px touch target");
    const summary = page.getByRole("region", { name: "Monthly ad spending" });
    await summary.getByText("$1,000.00", { exact: true }).waitFor();
    const wrappedValues = await summary.getByRole("definition").evaluateAll((values) =>
      values.flatMap((value) => {
        const text = document.createRange();
        text.selectNodeContents(value);
        return text.getClientRects().length > 1 ? [value.textContent] : [];
      }),
    );
    assert.deepEqual(wrappedValues, [], "month figures fit on one line");
    const stopped = filters.getByRole("button", { name: "Paused / Stopped" });
    await stopped.tap();
    assert.equal(await stopped.getAttribute("aria-pressed"), "true");
    assert.equal(await filters.getByRole("button", { pressed: true }).count(), 1);
    await adRow(page, "Example stopped ad").waitFor();
    assert.equal(await adRow(page, "Example running ad").count(), 0);
  });

for (const [width, layout] of [
  [320, viewports[1]],
  [390, viewports[1]],
  [1440, viewports[0]],
] as const)
  test(`Paid ads names what is blocked and drafts pause advice without acting at ${width}px`, async (t) => {
    const engine = freshEngine();
    const unread = sampleAd(301, "Example unread ad", "live");
    unread.spend = {
      today_cents: 0,
      total_cents: 4210,
      measure: { state: "unavailable", since: "2026-12-02T13:30:00Z" },
    };
    const expired = sampleAd(302, "Example expired draft", "draft");
    expired.version.starts_at = "2026-12-01T14:00:00Z";
    engine.paidAds.ads = [unread, expired];
    engine.paidAds.month.spent_cents = 92000;
    engine.paidScorecard.ceiling_cents = 100000;
    engine.paidScorecard.paid = { ...paidResults, spend_cents: 92000 };
    const page = await openMarketing(t, { ...layout, viewport: { ...layout.viewport, width } }, engine, "tab=ads");
    const blocked = page.getByRole("region", { name: "Needs attention" });
    for (const line of [
      "92% spent ($920.00 of $1,000.00). Running ads stop automatically at the budget.",
      "1 running ad has no recent spend reading, so the month has spent at least $920.00. Caps and the budget still apply.",
      "Spend not read since Wed Dec 2, 7:30 AM. Meta still holds its caps, and resuming waits for a fresh reading.",
      "Its start time has passed, so this version cannot be approved. Save a new version with a later start.",
    ])
      await blocked.getByText(line, { exact: true }).waitFor();
    await blocked.getByText("Example unread ad · version 1", { exact: true }).waitFor();
    const review = page.getByRole("region", { name: "Drafted for partner review" });
    await review.getByText("Pause Example unread ad until spend readings return.", { exact: true }).waitFor();
    await review.getByText("Nothing changes until a partner acts.", { exact: true }).waitFor();
    await page
      .getByRole("region", { name: "Monthly ad spending" })
      .getByText("at least $920.00", { exact: true })
      .waitFor();
    assert.equal(await adRow(page, unread.name).getByText("Unavailable", { exact: true }).count(), 1);
    const card = await inspect(page, unread.name);
    await card.getByText("Spend not read since Wed Dec 2, 7:30 AM", { exact: true }).waitFor();
    assert.equal(await card.getByRole("meter").count(), 0, "unread spend never shows as a $0 meter");
    assert.ok(await noOverflow(page), "no horizontal overflow");
    const pause = button(review, `Pause ${unread.name}`);
    if (layout.hasTouch) {
      const bounds = await pause.boundingBox();
      assert.ok(bounds && bounds.height >= 44, "the pause advice keeps a full tap target");
    }
    assert.deepEqual(engine.writes, [], "advice never acts on its own");
    await pause.click();
    await review.waitFor({ state: "detached" });
    adWrite(engine, 0, `${adsPath}/${unread.id}/control`, { action: "pause" });
    assert.equal(engine.writes.length, 1);
  });

test("Paid ads shows spend with no reading behind it as Unavailable, never $0.00 or at least $0.00", async (t) => {
  const engine = freshEngine();
  const due = sampleAd(303, "Example starting ad", "live");
  due.spend = {
    today_cents: 0,
    total_cents: 0,
    measure: { state: "first_read_due", activated_at: "2026-12-02T14:50:00Z" },
  };
  engine.paidAds.ads = [due];
  engine.paidAds.month.spent_cents = 0;
  const unread = { spend_cents: 0, leads: 1, cost_per_lead_cents: 0, cost_per_qualified_conversation_cents: 0 };
  engine.paidScorecard.ceiling_cents = 100000;
  engine.paidScorecard.paid = { ...paidResults, ...unread, spend_complete: false };
  engine.paidScorecard.ads = [
    { ...paidResults, ...unread, spend_complete: false, ad_id: due.id, name: due.name, status: "live" },
  ];
  const scorecard = hold();
  engine.gate = (pathname) => (pathname === `${adsPath}/scorecard` ? scorecard.held : Promise.resolve());
  t.after(scorecard.release);
  const page = await openMarketing(t, viewports[0], engine, "tab=ads");
  const summary = page.getByRole("region", { name: "Monthly ad spending" });
  await summary.getByText("Unavailable of $1,000.00", { exact: true }).waitFor();
  const delivery = summary.getByLabel("Delivery totals", { exact: true });
  await delivery.getByText("—", { exact: true }).first().waitFor();
  scorecard.release();
  await delivery.getByText("Unavailable", { exact: true }).waitFor();
  const kpis = Object.fromEntries(
    await summary
      .locator("dl.marketing-ad-kpis > div")
      .evaluateAll((rows) =>
        rows.map((row) => [row.querySelector("dt")?.textContent, row.querySelector("dd")?.textContent]),
      ),
  );
  assert.deepEqual(
    [kpis.Spend, kpis["Cost per lead"], kpis["Cost per person (estimate)"]],
    ["Unavailable", "Unavailable", "Unavailable"],
  );
  for (const misleading of [/\$0\.00 of/, /at least \$0\.00/])
    assert.equal(await page.getByText(misleading).count(), 0);
  const row = adRow(page, due.name);
  await row.getByText("Not read yet", { exact: true }).waitFor();
  assert.equal(await row.getByText("Unavailable", { exact: true }).count(), 1, "its cost per lead is unknown too");
});

test("applying another ad's recommended Pause keeps an unsaved New ad draft open", async (t) => {
  const engine = freshEngine();
  const unread = sampleAd(304, "Example unread ad", "live");
  unread.spend = { ...unread.spend, measure: { state: "unavailable", since: "2026-12-02T13:30:00Z" } };
  engine.paidAds.ads = [unread];
  const page = await openMarketing(t, viewports[0], engine, "tab=ads");
  await button(page, "New ad").click();
  const form = page.getByRole("form", { name: "New ad" });
  await form.getByLabel("Ad name").fill("Example unsaved draft");
  const review = page.getByRole("region", { name: "Drafted for partner review" });
  await button(review, `Pause ${unread.name}`).click();
  await page.getByText("Pause requested.", { exact: true }).waitFor();
  adWrite(engine, 0, `${adsPath}/${unread.id}/control`, { action: "pause" });
  assert.equal(await form.getByLabel("Ad name").inputValue(), "Example unsaved draft");
});

test("applying another ad's recommended Pause keeps an open Edit ad form and its input", async (t) => {
  const engine = freshEngine();
  const draft = sampleAd(306, "Example draft ad", "draft");
  const unread = sampleAd(307, "Example unread ad", "live");
  unread.spend = { ...unread.spend, measure: { state: "unavailable", since: "2026-12-02T13:30:00Z" } };
  engine.paidAds.ads = [draft, unread];
  const page = await openMarketing(t, viewports[0], engine, "tab=ads");
  const card = await inspect(page, draft.name);
  await button(card, "Edit").click();
  const form = page.getByRole("form", { name: "Edit ad" });
  await form.getByLabel("Headline").fill("Example unsaved headline");
  const review = page.getByRole("region", { name: "Drafted for partner review" });
  await button(review, `Pause ${unread.name}`).click();
  await page.getByText("Pause requested.", { exact: true }).waitFor();
  adWrite(engine, 0, `${adsPath}/${unread.id}/control`, { action: "pause" });
  assert.equal(await form.getByLabel("Headline").inputValue(), "Example unsaved headline");
});

test("a held month read that answers after a newer one never replaces the newer spend", async (t) => {
  const engine = freshEngine();
  const running = sampleAd(305, "Example running ad", "live");
  engine.paidAds.ads = [running];
  engine.paidScorecard = {
    ...engine.paidScorecard,
    paid: { ...paidResults, spend_cents: 0, leads: 0, cost_per_lead_cents: null },
  };
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first = true;
  engine.gate = (pathname) => {
    if (pathname !== `${adsPath}/scorecard` || !first) return Promise.resolve();
    first = false;
    return held;
  };
  const page = await openMarketing(t, viewports[0], engine, "tab=ads");
  const card = await inspect(page, running.name);
  engine.paidScorecard = {
    ...engine.paidScorecard,
    paid: { ...paidResults, spend_cents: 13300, leads: 0, cost_per_lead_cents: null },
  };
  await button(card, "Pause").click();
  const kpis = page.getByLabel("Delivery totals", { exact: true });
  await kpis.getByText("$133.00", { exact: true }).waitFor();
  const late = page.waitForResponse((response) => new URL(response.url()).pathname === `${adsPath}/scorecard`);
  release();
  await late;
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await kpis.getByText("$133.00", { exact: true }).count(), 1);
  assert.equal(await kpis.getByText("$0.00", { exact: true }).count(), 0);
});

for (const theme of ["light", "dark"] as const)
  test(`Paid ads fits 390px in ${theme} with at least 4.5:1 text contrast`, async (t) => {
    const engine = freshEngine();
    engine.paidAds.ads_connection = "missing";
    engine.paidAds.ads = [
      sampleAd(301, "Example draft", "draft"),
      sampleAd(302, "Example building ad", "launching"),
      sampleAd(303, "Example running ad", "live"),
      {
        ...sampleAd(304, "Example stopped ad", "stopped"),
        tracked_link: `https://engine.example.test/go/${"long".repeat(20)}`,
        pending_control: { action: "stop" },
      },
      sampleAd(305, "Example failed ad", "failed"),
    ];
    engine.paidScorecard.ceiling_cents = 100000;
    engine.paidScorecard.paid.inquiries = { new_lead: 1_000, known_contact: 0, needs_review: 0 };
    engine.paidScorecard.organic.inquiries = { new_lead: 0, known_contact: 1, needs_review: 0 };
    const page = await openMarketing(t, viewports[1], engine, "tab=ads", [], theme);
    const checkLayout = async () => {
      assert.ok(await noOverflow(page), "no horizontal page overflow");
      assert.deepEqual(await lowContrast(page), [], "text contrast at least 4.5:1");
    };
    await adTable(page).waitFor();
    await checkLayout();
    for (const height of await adTable(page)
      .getByRole("button")
      .evaluateAll((list) => list.map((target) => target.getBoundingClientRect().height)))
      assert.ok(height >= 44, `touch target ${height}px`);
    const draft = await inspect(page, "Example draft");
    await button(draft, "Approve this version").click();
    await button(draft, "Approve version 1").waitFor();
    await checkLayout();
    await button(draft, "Cancel").click();
    await button(page, "New ad").click();
    const form = page.getByRole("form", { name: "New ad" });
    await form.getByLabel("Published Facebook post").selectOption(featuredPost.id);
    await form.getByLabel("Daily cap ($)").fill("50");
    await form.getByText("Meta daily budget $28.57", { exact: true }).waitFor();
    await checkLayout();
    await page.getByRole("tab", { name: "Scorecard", exact: true }).click();
    await page.getByText("Inquiries: 1,000 new leads, 0 already known, 0 to review", { exact: true }).waitFor();
    await checkLayout();
  });

function imageRevision(): VisualRevision {
  return {
    id: id(499),
    position: 1,
    document_id: id(11),
    status: "open",
    note: "Move the headline away from the edge.",
    annotations: [{ kind: "pin", id: id(498), x: 0.3, y: 0.4, comment: "More space here." }],
    replaced_document_id: null,
    requested_at: now.toISOString(),
    resolved_at: null,
  };
}

test("the queue refuses unreadable findings and inconsistent image revisions, then accepts corrected evidence", async (t) => {
  const engine = freshEngine();
  const revision = imageRevision();
  const pin = { kind: "pin", id: "pin", comment: "At the edge", x: 0, y: 1 };
  const box = { ...pin, kind: "box", id: "box", x: 0, y: 0, width: 1, height: 1 };
  const path = (length: number) => ({
    kind: "path",
    id: String(length),
    comment: "Trace",
    points: Array.from({ length }, (_, index) => ({ x: index % 2, y: 1 })),
  });
  const pins = (count: number) => Array.from({ length: count }, (_, i) => ({ ...pin, id: `pin-${i}` }));
  const marked = (...annotations: unknown[]) => ({ visual_revisions: [{ ...revision, annotations }] });
  const quality = (findings: unknown) => ({ quality_checks: [{ ...check("writing_lint", "flagged"), findings }] });
  const invalid = {
    object: quality({ pattern: "Long setup" }),
    element: quality(["Long setup", { pattern: 1 }]),
    unresolved: { visual_revisions: [{ ...revision, status: "resolved" }] },
    dated: { visual_revisions: [{ ...revision, resolved_at: now.toISOString() }] },
    replaced: { visual_revisions: [{ ...revision, replaced_document_id: id(22) }] },
    slide: { visual_revisions: [{ ...revision, position: 21 }] },
    id: marked({ ...pin, id: "a".repeat(65) }),
    comment: marked({ ...pin, comment: " " }),
    pin: marked({ ...pin, x: -0.01 }),
    boxWidth: marked({ ...box, width: 0 }),
    boxHeight: marked({ ...box, height: 1.01 }),
    short: marked(path(1)),
    long: marked(path(201)),
    tooMany: marked(...pins(31)),
    outside: marked({
      ...path(2),
      points: [
        { x: 0, y: 0 },
        { x: 1, y: 1.01 },
      ],
    }),
  };
  const query = `view=list&post=${id(1)}`;
  const row = (parts: object) => post(1, { media: [media(11)], ...parts });
  const valid = row({
    visual_revisions: [
      { ...revision, annotations: [...pins(27), box, path(2), path(200)] },
      { ...revision, id: id(500), status: "resolved", resolved_at: now.toISOString() },
    ],
    ...quality(["Long setup", { pattern: "Generic opener", span: "An example." }]),
  });
  engine.posts = [valid];
  const page = await openMarketing(t, viewports[0], engine, query);
  await detail(page).waitFor();
  const unavailable = page.getByText("The marketing queue is unavailable.");
  for (const [name, parts] of Object.entries(invalid)) {
    engine.posts = [row(parts)];
    await page.reload();
    await unavailable.or(page.getByRole("navigation", { name: "Posts" })).waitFor();
    assert.ok(await unavailable.isVisible(), name);
  }
  engine.posts = [valid];
  await button(page, "Try again").click();
  await detail(page)
    .getByText(/checks? flagged/)
    .click();
  await detail(page).getByText("Writing: flagged", { exact: true }).click();
  await detail(page).getByText("Long setup", { exact: true }).waitFor();
  await detail(page).getByText("Generic opener", { exact: true }).waitFor();
});

test("Save & Approve writes the edited X caption once and opens the next pending post", async (t) => {
  const engine = freshEngine();
  engine.posts = [
    post(1, { status: "drafted", platform: "x", scheduled_at: "2026-12-03T15:00:00Z" }),
    post(2, { status: "drafted", scheduled_at: "2026-12-03T16:00:00Z" }),
  ];
  const page = await openMarketing(t, viewports[0], engine);
  await reviewFilter(page).click();
  await queueRow(page, /Example post 1 for/).click();
  await detail(page).getByRole("button", { name: "Edit", exact: true }).click();
  const caption = detail(page).getByLabel("Caption", { exact: true });
  const save = detail(page).getByRole("button", { name: "Save & Approve", exact: true });
  await caption.fill("x".repeat(281));
  await detail(page).getByText("281 / 280 characters").waitFor();
  assert.ok(await save.isDisabled());
  await caption.fill("Updated synthetic caption for X.");
  await page.keyboard.press("End");
  await page.keyboard.type(" japk");
  assert.equal(await caption.inputValue(), "Updated synthetic caption for X. japk");
  assert.equal(param(page, "post"), id(1));
  assert.equal(engine.writes.length, 0);
  await save.click();
  await toast(page).getByText("Saved and approved.", { exact: true }).waitFor();
  assert.equal(param(page, "post"), id(2));
  assert.equal(engine.writes.length, 1);
  assert.equal(engine.writes[0]?.path, `/api/engine/marketing/posts/${id(1)}/text`);
  assert.deepEqual(
    { ...engine.writes[0]?.body, idempotency_key: "key" },
    { idempotency_key: "key", base_version: 1, body: "Updated synthetic caption for X. japk", approve: true },
  );
  await filterBy(page, "Approved");
  const approved = queueRow(page, /Updated synthetic caption/).getByText("Approved", { exact: true });
  await approved.waitFor();
  assert.equal(await approved.getAttribute("data-status"), "info");
});

test("pause and resume use the selected post, and schedule presets save in Central time", async (t) => {
  const engine = freshEngine();
  engine.posts = [
    post(1, { approved_latest: true, scheduled_at: "2026-12-02T17:00:00Z" }),
    post(2, { status: "drafted", scheduled_at: "2026-12-02T18:00:00Z" }),
    post(3, { scheduled_at: "2026-12-03T14:30:00Z" }),
  ];
  const page = await openMarketing(t, viewports[0], engine);
  await reviewFilter(page).getByText("2 need approval", { exact: true }).waitFor();
  await detail(page)
    .getByText(/Example post 2 for/)
    .waitFor();
  await page.keyboard.press("Escape");
  await detail(page).waitFor({ state: "detached" });
  await page.keyboard.press("j");
  await detail(page)
    .getByText(/Example post 1 for/)
    .waitFor();
  await page.keyboard.press("j");
  await detail(page)
    .getByText(/Example post 2 for/)
    .waitFor();
  await page.keyboard.press("k");
  await detail(page)
    .getByText(/Example post 1 for/)
    .waitFor();
  await page.keyboard.press("p");
  await toast(page).getByText("Skipped this week.", { exact: true }).waitFor();
  assert.equal(param(page, "post"), id(2));
  assert.equal(engine.writes[0]?.body.paused, true);
  assert.equal(engine.posts[0]?.status, "drafted");
  await filterBy(page, "Needs approval");
  await queueRow(page, /Example post 1 for/).click();
  assert.ok(await detail(page).getByRole("button", { name: "Approve", exact: true }).isDisabled());
  await detail(page).getByRole("button", { name: "Edit", exact: true }).click();
  assert.ok(await detail(page).getByRole("button", { name: "Save & Approve", exact: true }).isDisabled());
  await detail(page).getByText("Resume this post before approving.").waitFor();
  await detail(page).getByRole("button", { name: "Discard edits", exact: true }).click();
  await detail(page).getByRole("button", { name: "Resume", exact: true }).click();
  await detail(page).getByText("Post resumed.").waitFor();
  assert.equal(engine.writes[1]?.body.paused, false);
  await detail(page).getByRole("button", { name: "Change time", exact: true }).click();
  await detail(page).getByRole("button", { name: "Next open slot", exact: true }).click();
  await detail(page).getByText("Time changed to Fri, Dec 4 at 8:30 AM Central.").waitFor();
  await detail(page).getByRole("button", { name: "Change time", exact: true }).click();
  await detail(page).getByRole("button", { name: "In 90 min", exact: true }).click();
  await detail(page).getByText("Time changed to Wed, Dec 2 at 10:30 AM Central.").waitFor();
  await detail(page).getByRole("button", { name: "Change time", exact: true }).click();
  await detail(page).getByRole("button", { name: "Tomorrow 8:30 AM", exact: true }).click();
  await detail(page).getByText("Time changed to Thu, Dec 3 at 8:30 AM Central.").waitFor();
  assert.deepEqual(
    engine.writes.slice(2).map(({ body }) => body.scheduled_at),
    ["2026-12-04T14:30:00.000Z", "2026-12-02T16:30:00.000Z", "2026-12-03T14:30:00.000Z"],
  );
  await detail(page).getByRole("button", { name: "Change time", exact: true }).click();
  const manual = detail(page).getByLabel("Publish time (Central)");
  await manual.fill("2026-12-01T08:30");
  await detail(page).getByRole("button", { name: "Save time", exact: true }).click();
  await detail(page).getByText("Pick a future date and time.").waitFor();
  assert.equal(engine.writes.length, 5);
  await manual.fill("2026-12-05T13:05");
  await detail(page).getByRole("button", { name: "Save time", exact: true }).click();
  await detail(page).getByText("Time changed to Sat, Dec 5 at 1:05 PM Central.").waitFor();
  assert.equal(engine.writes[5]?.body.scheduled_at, "2026-12-05T19:05:00.000Z");
  await page.keyboard.press("a");
  await toast(page).getByText("Approved.", { exact: true }).waitFor();
  assert.equal(param(page, "post"), id(2));
  await filterBy(page, "Approved");
  await queueRow(page, /Example post 1 for/).click();
  await detail(page).getByRole("button", { name: "Change time", exact: true }).click();
  await detail(page).getByRole("button", { name: "Next run (+15 min)", exact: true }).click();
  await detail(page).getByText("Time changed to Wed, Dec 2 at 9:15 AM Central.").waitFor();
  assert.equal(engine.writes.at(-1)?.body.scheduled_at, "2026-12-02T15:15:00.000Z");
});

test("an approval refusal refreshes a post paused by another reviewer", async (t) => {
  const engine = freshEngine();
  const path = `/api/engine/marketing/posts/${id(1)}/approval`;
  const page = await openMarketing(t, viewports[0], engine, `view=list&post=${id(1)}`, [`409 ${path}`], "light", true);
  const approval = detail(page).getByRole("button", { name: "Approve", exact: true });
  await approval.waitFor();
  const first = engine.posts[0];
  assert.ok(first);
  first.paused_at = now.toISOString();
  await approval.click();
  await detail(page).getByRole("status").getByText("Resume this post before approving.").waitFor();
  assert.ok(await approval.isDisabled());
});

test("the image annotator saves normalized pins, boxes and paths, then dismisses the revision", async (t) => {
  const engine = freshEngine();
  engine.posts = [
    post(1, { status: "drafted", media: [media(11, 2)] }),
    post(2, { status: "drafted", scheduled_at: "2026-12-03T16:00:00Z" }),
  ];
  const page = await openMarketing(t, viewports[0], engine);
  await page.evaluate(() => {
    Reflect.deleteProperty(window, "SpeechRecognition");
    Reflect.deleteProperty(window, "webkitSpeechRecognition");
  });
  await queueRow(page, /Example post 1 for/).click();
  await detail(page).getByRole("button", { name: "Annotate this image", exact: true }).click();
  const annotator = page.getByRole("dialog", { name: "Annotate image" });
  const surface = annotator.getByRole("img", { name: "Annotation surface" });
  await annotator.getByRole("img", { name: "Image to revise" }).evaluate(async (image) => {
    if (image instanceof HTMLImageElement) await image.decode();
  });
  await surface.scrollIntoViewIfNeeded();
  const bounds = await surface.boundingBox();
  assert.ok(bounds);
  const move = (x: number, y: number, steps = 1) =>
    page.mouse.move(bounds.x + bounds.width * x, bounds.y + bounds.height * y, { steps });
  await move(0.25, 0.3);
  await page.mouse.down();
  await page.mouse.up();
  await annotator.getByText("Add a comment for each mark.").waitFor();
  assert.ok(await annotator.getByRole("button", { name: "Submit visual revision" }).isDisabled());
  await annotator.getByLabel("1. Pin comment").fill("Raise the headline.");
  assert.deepEqual(await annotator.locator(".marketing-mark-number").allTextContents(), ["1"]);
  assert.equal(await annotator.getByRole("button", { name: /Dictate/ }).count(), 0);
  await annotator.getByRole("button", { name: "Box", exact: true }).click();
  await move(0.7, 0.8);
  await page.mouse.down();
  await move(0.4, 0.45, 4);
  await page.mouse.up();
  await annotator.getByLabel("2. Box comment").fill("Use the same background here.");
  await annotator.getByRole("button", { name: "Draw", exact: true }).click();
  await move(0.15, 0.2);
  await page.mouse.down();
  await move(0.3, 0.45, 5);
  await move(0.6, 0.55, 5);
  await page.mouse.up();
  await annotator.getByLabel("3. Draw comment").fill("Follow this margin.");
  await annotator.getByLabel("Revision note").fill("Match the slide spacing.");
  await annotator.getByRole("button", { name: "Submit visual revision" }).click();
  await toast(page).getByText("Image revision requested.", { exact: true }).waitFor();
  assert.equal(param(page, "post"), id(2));
  assert.equal(engine.writes[0]?.body.position, 2);
  assert.equal(engine.writes[0]?.body.note, "Match the slide spacing.");
  const [pin, box, path] = engine.posts[0]?.visual_revisions?.[0]?.annotations ?? [];
  assert.ok(pin?.kind === "pin" && box?.kind === "box" && path?.kind === "path");
  const near = (actual: number, expected: number) =>
    assert.ok(Math.abs(actual - expected) < 0.015, `${actual} ≈ ${expected}`);
  near(pin.x, 0.25);
  near(pin.y, 0.3);
  near(box.x, 0.4);
  near(box.y, 0.45);
  near(box.width, 0.3);
  near(box.height, 0.35);
  assert.ok(path.points.length >= 3);
  assert.equal(path.comment, "Follow this margin.");
  await filterBy(page, "Needs approval");
  const row = queueRow(page, /Example post 1 for/);
  await row.getByText("Image revision", { exact: true }).waitFor();
  await row.click();
  assert.ok(await detail(page).getByRole("button", { name: "Approve", exact: true }).isDisabled());
  await detail(page).getByRole("button", { name: "Edit", exact: true }).click();
  assert.ok(await detail(page).getByRole("button", { name: "Save & Approve", exact: true }).isDisabled());
  await detail(page).getByText("Finish or dismiss the open image revision before approving.").waitFor();
  await detail(page).getByRole("button", { name: "View revision", exact: true }).click();
  assert.equal(await annotator.getByLabel("1. Pin comment").inputValue(), "Raise the headline.");
  await annotator.getByRole("button", { name: "Delete mark 2" }).click();
  await annotator.getByLabel("2. Draw comment").waitFor();
  await annotator.getByRole("button", { name: "Dismiss revision" }).click();
  await detail(page).getByText("Image revision dismissed.", { exact: true }).waitFor();
  assert.equal(engine.writes[1]?.path, `/api/engine/marketing/posts/${id(1)}/visual-revision/2`);
  assert.equal(engine.writes[1]?.csrf, "synthetic");
  assert.match(String(engine.writes[1]?.body.idempotency_key), uuid);
  assert.ok(await detail(page).getByRole("button", { name: "Save & Approve", exact: true }).isEnabled());
});

test("dictation and annotation work under the Worker CSP, and Escape only closes the annotator", async (t) => {
  const engine = freshEngine();
  const page = await openMarketing(t, viewports[0], engine, `view=list&post=${id(1)}`, [], "light", true);
  await page.evaluate(() => {
    class SyntheticSpeechRecognition {
      onresult: ((event: { results: { transcript: string }[][] }) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        queueMicrotask(() => {
          this.onresult?.({ results: [[{ transcript: "Increase the margin." }]] });
          this.onend?.();
        });
      }
      abort() {}
    }
    Reflect.defineProperty(window, "SpeechRecognition", { value: SyntheticSpeechRecognition });
  });
  await detail(page).getByRole("button", { name: "Annotate image", exact: true }).click();
  const annotator = page.getByRole("dialog", { name: "Annotate image" });
  await annotator.getByRole("img", { name: "Annotation surface" }).click();
  const mark = annotator.getByLabel("1. Pin comment");
  await mark.fill("Layout note.");
  await annotator.getByRole("button", { name: "Dictate comment for mark 1" }).click();
  assert.equal(await mark.inputValue(), "Layout note. Increase the margin.");
  await page.keyboard.press("Escape");
  await annotator.waitFor({ state: "detached" });
  assert.equal(param(page, "post"), id(1));
  assert.equal(engine.writes.length, 0);
});

test("compare shows v1 and its pins beside the current revision controls", async (t) => {
  const engine = freshEngine();
  engine.posts = [
    post(1, {
      media: [media(22), media(33, 2)],
      visual_revisions: [
        { ...imageRevision(), status: "resolved", replaced_document_id: id(22), resolved_at: now.toISOString() },
      ],
    }),
  ];
  const page = await openMarketing(t, viewports[0], engine, `view=list&post=${id(1)}`);
  const button = (name: string) => detail(page).getByRole("button", { name, exact: true });
  await button("Compare v1 / v2").click();
  const after = detail(page).getByRole("img", { name: "Slide 1 of 2, after", exact: true });
  assert.match((await after.getAttribute("src")) ?? "", new RegExp(id(22)));
  await button("Before (v1)").click();
  const before = detail(page).getByRole("img", { name: "Slide 1 of 2, before", exact: true });
  assert.equal(await before.getAttribute("src"), previewPath);
  assert.equal(await detail(page).locator(".marketing-mark-number").count(), 0);
  await button("Show v1 pins").click();
  await detail(page)
    .getByRole("list", { name: "Original annotations" })
    .getByText(/More space here/)
    .waitFor();
  assert.deepEqual(await detail(page).locator(".marketing-mark-number").allTextContents(), ["1"]);
  await button("After (v2)").click();
  await after.waitFor();
  assert.equal(await detail(page).locator(".marketing-mark-number").count(), 0);
  await button("Next slide").click();
  await detail(page).getByRole("img", { name: "Slide 2 of 2", exact: true }).waitFor();
  assert.equal(await button("Compare v1 / v2").count(), 0);
});

for (const theme of ["light", "dark"] as const)
  for (const layout of [{ ...viewports[0], viewport: { width: 1440, height: 900 } }, viewports[1]])
    test(`editorial Queue and annotator fit ${layout.viewport.width}px in ${theme} at 4.5:1 contrast`, async (t) => {
      const engine = freshEngine();
      engine.posts = [
        post(1, { status: "drafted", media: [media(11)] }),
        post(2, { status: "scheduled", approved_latest: true, media: [media(22)] }),
        post(4, { status: "drafted", paused_at: now.toISOString(), platform: "instagram" }),
        post(5, { status: "scheduled", visual_revisions: [imageRevision()], media: [media(11)] }),
        post(6, { status: "scheduled" }),
      ];
      const page = await openMarketing(t, layout, engine, "view=list", [], theme);
      await reviewFilter(page).waitFor();
      if (layout.hasTouch) {
        await page.getByRole("link", { name: "New post" }).waitFor();
        assert.equal(await page.locator(".app-shell-tools .quick-add-trigger:visible").count(), 0);
      }
      const list = page.getByRole("navigation", { name: "Posts" });
      // A drafted post and a scheduled post whose latest text nobody approved both need approval.
      const needsApproval = list.getByText("Needs approval", { exact: true });
      await needsApproval.nth(1).waitFor();
      assert.deepEqual(await needsApproval.evaluateAll((tags) => tags.map((tag) => tag.getAttribute("data-status"))), [
        "warn",
        "warn",
      ]);
      await list.getByText("Paused", { exact: true }).waitFor();
      await list.getByText("Image revision", { exact: true }).waitFor();
      const approved = list.getByText("Approved", { exact: true });
      await approved.waitFor();
      assert.equal(await approved.getAttribute("data-status"), "info");
      const thumb = await queueRow(page, /Example post 1 for/)
        .locator(".marketing-thumb")
        .boundingBox();
      assert.equal(thumb?.width, 48);
      assert.equal(Math.round((thumb?.height ?? 0) * 10) / 10, 38.4);
      assert.ok(await noOverflow(page));
      assert.deepEqual(await lowContrast(page), []);

      await filterBy(page, "Instagram");
      await filterBy(page, "Needs approval");
      await queueRow(page, /Example post 4 for/).waitFor();
      assert.equal(await list.getByRole("button").count(), 1);
      await band(page).getByRole("button", { name: "Remove Instagram filter", exact: true }).click();
      await list.getByRole("button").nth(3).waitFor();
      assert.equal(await list.getByRole("button").count(), 4);
      await filterBy(page, "Approved");
      assert.equal(await list.getByRole("button").count(), 1);
      await reviewFilter(page).click();
      assert.equal(await list.getByRole("button").count(), 4);

      await page.getByRole("button", { name: "Calendar", exact: true }).click();
      await reviewFilter(page).click();
      await calendar(page).getByText("Approved", { exact: true }).waitFor();
      await calendar(page).getByText("Paused", { exact: true }).waitFor();
      await calendar(page).getByText("Image revision", { exact: true }).waitFor();
      await card(page, /Example post 5 for/).click();
      await detail(page).getByText("Image revision", { exact: true }).waitFor();
      assert.ok(
        await workspace(page).evaluate((element) => {
          const pane = element.getBoundingClientRect();
          const bar = element.querySelector(".v2-pane-actions")?.getBoundingClientRect();
          return bar && bar.bottom <= pane.bottom + 1 && bar.top >= pane.top;
        }),
        "review actions are in view before scrolling",
      );

      assert.ok(await noOverflow(page));
      assert.deepEqual(await lowContrast(page), []);
      await detail(page).getByRole("button", { name: "View revision", exact: true }).click();
      const annotator = page.getByRole("dialog", { name: "Annotate image" });
      await annotator.getByLabel("1. Pin comment").waitFor();
      assert.ok(await annotator.evaluate((element) => element.scrollWidth <= element.clientWidth));
      assert.ok(await noOverflow(page));
      assert.deepEqual(await lowContrast(page), []);
    });

const rankedPost = (
  sequence: number,
  platform: string,
  account: { id: string; handle: string },
  published_at: string,
  rate: number,
): ChannelRanking["posts"][number] => ({
  post_id: id(sequence),
  published_at,
  impressions: 1200,
  rate,
  rpi_vs_median: rate / 0.025,
  wilson_lb_90: rate * 0.75,
  social_account_id: account.id,
  account_handle: account.handle,
  text_preview: `Demo ${platform} caption ${sequence}`,
});
const mineLinkedIn = { id: id(90), handle: "demo-dental-co" };
const partnerBFacebook = { id: id(97), handle: "demo-partner-b" };
const partnerCLinkedIn = { id: id(98), handle: "demo-partner-c" };
const channelRankings = (): ChannelRanking[] => [
  {
    platform: "facebook",
    basis: "engagement",
    median_rate: 0.03,
    mature_posts: 2,
    impressions: 2400,
    sample_sufficient: false,
    posts: [
      rankedPost(901, "Facebook", partnerBFacebook, "2026-11-23T15:00:00+00:00", 0.04),
      rankedPost(902, "Facebook", partnerBFacebook, "2026-11-24T15:00:00+00:00", 0.02),
    ],
  },
  {
    platform: "linkedin",
    basis: "native",
    median_rate: 0.025,
    mature_posts: 6,
    impressions: 7200,
    sample_sufficient: true,
    posts: [
      rankedPost(911, "LinkedIn", mineLinkedIn, "2026-11-23T15:00:00+00:00", 0.04),
      rankedPost(912, "LinkedIn", partnerCLinkedIn, "2026-11-20T15:00:00+00:00", 0.035),
      rankedPost(913, "LinkedIn", mineLinkedIn, "2026-11-19T15:00:00+00:00", 0.03),
      rankedPost(914, "LinkedIn", mineLinkedIn, "2026-11-18T15:00:00+00:00", 0.025),
      rankedPost(915, "LinkedIn", mineLinkedIn, "2026-11-17T15:00:00+00:00", 0.02),
      rankedPost(916, "LinkedIn", mineLinkedIn, "2026-11-16T15:00:00+00:00", 0.01),
    ],
  },
];
const channelBlock = (page: Page, name: string) =>
  page.getByRole("region", { name: "Channel rankings" }).getByRole("article", { name, exact: true });
const rankedCaptions = (page: Page, name: string) =>
  channelBlock(page, name)
    .locator(".marketing-row-title")
    .evaluateAll((titles) => titles.map((title) => title.textContent));

for (const layout of viewports)
  test(`Scorecard ranks each channel on its own, busiest first, for Mine and All partners on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    engine.brain.channel_rankings = channelRankings();
    const page = await openMarketing(t, layout, engine, "tab=scorecard");
    const rankings = page.getByRole("region", { name: "Channel rankings" });
    await channelBlock(page, "LinkedIn · 30 days").waitFor();
    assert.deepEqual(await rankings.getByRole("heading", { level: 3 }).allTextContents(), [
      "LinkedIn · 30 days",
      "Facebook · 30 days",
    ]);
    await rankings.getByText("Whole-team median and counts.", { exact: true }).waitFor();
    const linkedIn = channelBlock(page, "LinkedIn · 30 days");
    await linkedIn.getByText("6 posts · 7,200 views", { exact: true }).waitFor();
    assert.equal(await linkedIn.getByText("Too few posts to rank").count(), 0);
    await linkedIn.getByText("2.5% high-intent actions per view", { exact: true }).waitFor();
    assert.deepEqual(await rankedCaptions(page, "LinkedIn · 30 days"), [
      "Demo LinkedIn caption 911",
      "Demo LinkedIn caption 913",
      "Demo LinkedIn caption 914",
      "Demo LinkedIn caption 916",
    ]);
    await linkedIn
      .getByText("Mon, Nov 23 · Avery · 4.0% · 1.6× median · at least 3.0% (90% sure)", {
        exact: true,
      })
      .waitFor();
    const facebook = channelBlock(page, "Facebook · 30 days");
    await facebook.getByText("2 posts · 2,400 views", { exact: true }).waitFor();
    await facebook.getByText("Too few posts to rank", { exact: true }).waitFor();
    await facebook.getByText("3.0% engagement per view", { exact: true }).waitFor();
    await facebook.getByText("None of your posts in this channel are old enough to rank.", { exact: true }).waitFor();
    assert.deepEqual(await rankedCaptions(page, "Facebook · 30 days"), []);
    assert.equal(await page.getByRole("region", { name: "How they heard about us" }).count(), 0, "an older Engine");
    assert.ok(await noOverflow(page), "no horizontal overflow");

    await choosePartner(page, "All");
    await facebook.getByText("Demo Facebook caption 901", { exact: true }).waitFor();
    assert.deepEqual(await rankedCaptions(page, "LinkedIn · 30 days"), [
      "Demo LinkedIn caption 911",
      "Demo LinkedIn caption 912",
      "Demo LinkedIn caption 913",
      "Demo LinkedIn caption 916",
    ]);
    assert.deepEqual(await rankedCaptions(page, "Facebook · 30 days"), [
      "Demo Facebook caption 901",
      "Demo Facebook caption 902",
    ]);
    assert.equal(await rankings.getByText("Whole-team median and counts.").count(), 0);
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });

test("Scorecard says when no post is old enough to rank", async (t) => {
  const page = await openMarketing(t, viewports[0], freshEngine(), "tab=scorecard");
  await page
    .getByRole("region", { name: "Channel rankings" })
    .getByText("No posts 7–30 days old yet.", { exact: true })
    .waitFor();
});

for (const layout of viewports)
  test(`Scorecard shows how this month's inquiries heard about us on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    engine.paidScorecard.heard_about = {
      answers: [
        { answer: "Podcast", inquiries: 3 },
        { answer: "Saw a Reel", inquiries: 1 },
      ],
      other: 2,
      unanswered: 1,
    };
    const page = await openMarketing(t, layout, engine, "tab=scorecard");
    const heard = page.getByRole("region", { name: "How they heard about us" });
    await heard.getByText("Podcast · 3 inquiries", { exact: true }).waitFor();
    await heard.getByText("Saw a Reel · 1 inquiry", { exact: true }).waitFor();
    await heard.getByText("Other answers 2 · No answer 1", { exact: true }).waitFor();
    const shares = await heard
      .locator(".marketing-share")
      .evaluateAll((bars) =>
        bars.map((bar) => Math.round((100 * (bar.firstElementChild?.clientWidth ?? 0)) / bar.clientWidth)),
      );
    assert.deepEqual(shares, [43, 14], "each bar is its share of the month's inquiries");
    assert.ok(await noOverflow(page), "no horizontal overflow");

    engine.paidScorecard.heard_about = { answers: [], other: 0, unanswered: 0 };
    await page.reload();
    await heard.getByText("No inquiries this month", { exact: true }).waitFor();
    assert.equal(await heard.getByRole("listitem").count(), 0);
  });

const reachRead = (page: Page) => page.getByText("Reach 20 last week", { exact: true }).waitFor();
const bandWarning = (page: Page) => band(page).locator(".marketing-warning");
const syncsRegion = (page: Page) => page.getByRole("region", { name: "Syncs" });

for (const layout of viewports)
  test(`the band warns only when a sync or sign-in is unhealthy and opens Accounts on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    const expired = engine.socialAccounts.filter(({ connection }) => connection.state === "expired");
    engine.socialAccounts = engine.socialAccounts.filter((account) => !expired.includes(account));
    const page = await openMarketing(t, layout, engine, "");
    await reachRead(page);
    await page.getByRole("tab", { name: "Accounts", exact: true }).click();
    await accountList(page).waitFor();
    await syncsRegion(page).getByText("Your LinkedIn stats", { exact: true }).waitFor();
    assert.equal(await bandWarning(page).count(), 0, "healthy shows nothing");
    assert.equal(await syncsRegion(page).getByText("No stats pulled in 48 hours").count(), 0);

    engine.brief.stale_sources = ["linkedin_chrome"];
    await page.goto(page.url().replace("tab=accounts", "tab=queue"));
    await reachRead(page);
    const stale = band(page).getByRole("button", { name: "Numbers stopped syncing", exact: true });
    await stale.waitFor();
    assert.equal(await bandWarning(page).count(), 1, "one warning at most");
    assert.ok(await noOverflow(page), "no horizontal overflow");
    await stale.click();
    assert.equal(param(page, "tab"), "accounts");
    const rows = syncsRegion(page).getByRole("listitem");
    const row = (name: string) => rows.filter({ has: page.getByText(name, { exact: true }) });
    await row("Meta stats").getByText("Current", { exact: true }).waitFor();
    assert.equal(await row("Meta stats").getByText("No stats pulled in 48 hours").count(), 0);
    await row("Office LinkedIn stats").getByText("No stats pulled yet", { exact: true }).waitFor();
    await row("Office LinkedIn stats").getByText("No stats pulled in 48 hours", { exact: true }).waitFor();
    await row("Your LinkedIn stats").getByText("Current", { exact: true }).waitFor();
    await row("Your LinkedIn stats").getByText("Last pulled today", { exact: true }).waitFor();
    await row("Your LinkedIn stats").getByText("No stats pulled in 48 hours", { exact: true }).waitFor();
    assert.equal(await rows.count(), 3, "Mine lists the office syncs and the partner's own");
    const scroll = page.locator("#marketing-panel .marketing-scroll");
    assert.equal(await scroll.count(), 1, "Syncs and the accounts share one scroll box, not a split");
    await scroll.getByRole("region", { name: "Syncs" }).waitFor();
    await scroll.getByRole("list", { name: "Social accounts" }).waitFor();
    assert.ok(await noOverflow(page), "no horizontal overflow");

    engine.socialAccounts.push(...expired);
    await page.reload();
    await reachRead(page);
    await band(page).getByRole("button", { name: "1 account needs sign-in", exact: true }).waitFor();
    assert.equal(await bandWarning(page).count(), 1, "a broken account outranks a stale source");
  });

for (const [error, label, notice] of [
  [
    "chrome_js_disabled",
    "Office Mac setting off",
    "Turn on View → Developer → Allow JavaScript from Apple Events in Chrome on the office Mac so your LinkedIn numbers keep syncing.",
  ],
  ["chrome_unavailable", "Sync failed", "Your LinkedIn stats pull failed on the office Mac."],
  ["chrome_timeout", "Sync failed", "Your LinkedIn stats pull failed on the office Mac."],
  [
    "page_changed",
    "LinkedIn layout changed",
    "LinkedIn changed its layout, so the LinkedIn stats pull stopped (page changed).",
  ],
] as const) {
  test(`LinkedIn ${error} is described in the summary, Accounts and day 7`, async (t) => {
    const engine = controlRoomEngine();
    engine.syncs = [{ ...sync("linkedin_chrome", "failed"), error }];
    const page = await openMarketing(t, viewports[0], engine, "");
    await workspace(page).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("region", { name: "This week" }).getByText(label, { exact: true }).waitFor();
    await page.getByRole("tab", { name: "Accounts", exact: true }).click();
    await syncsRegion(page).getByText(label, { exact: true }).waitFor();
    await openView(page, "LinkedIn numbers");
    await page.getByText(notice, { exact: true }).waitFor();
    await page.getByRole("tab", { name: "Queue", exact: true }).click();
    await choosePartner(page, "All");
    await page.keyboard.press("Escape");
    await page
      .getByRole("region", { name: "Team snapshot" })
      .locator("tbody tr")
      .filter({ hasText: "Avery" })
      .getByText(label, { exact: true })
      .waitFor();
  });
}

test("Accounts lists every partner's LinkedIn sync for All partners", async (t) => {
  const engine = freshEngine();
  engine.syncs = [
    ...engine.syncs,
    sync("linkedin_chrome", "needs_sign_in", "2026-12-01", ownerB),
    sync("linkedin_chrome", "failed", "2026-12-02", ownerC),
  ];
  const page = await openMarketing(t, viewports[0], engine, "tab=accounts&partner=all");
  const rows = syncsRegion(page).getByRole("listitem");
  await rows.nth(4).waitFor();
  assert.deepEqual(await rows.locator(".marketing-row-title").allTextContents(), [
    "Meta stats",
    "Office LinkedIn stats",
    "Your LinkedIn stats",
    "Blake's LinkedIn stats",
    "Casey's LinkedIn stats",
  ]);
  await rows.nth(0).getByText("Pulls Instagram and Facebook reach, clicks and saves", { exact: true }).waitFor();
  await rows.nth(3).getByText("Needs sign-in on office Mac", { exact: true }).waitFor();
  await rows.nth(3).getByText("Last attempted Tue, Dec 1", { exact: true }).waitFor();
  await rows.nth(4).getByText("LinkedIn layout changed", { exact: true }).waitFor();
  assert.match((await rows.nth(4).textContent()) ?? "", /Last attempted /);
});

const tokenColor = (page: Page, token: string) =>
  page.evaluate((token) => {
    const probe = document.createElement("i");
    probe.style.color = `var(${token})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);

test("tiles carry one caption line on image and video faces and hide it on text faces", async (t) => {
  const engine = controlRoomEngine();
  engine.posts.push(reelPost(12));
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1280, height: 640 },
  ]) {
    await t.test(`${viewport.width}×${viewport.height}`, async (t) => {
      const page = await openMarketing(t, { name: "desktop", viewport, hasTouch: false }, engine, "");
      await calendar(page)
        .locator(`[data-post-card="${id(12)}"]`)
        .waitFor();
      // The caption is the post's subject, so it reads in the primary ink above the quieter channel and time.
      const fg1 = await tokenColor(page, "--fg-1");
      const tiles = await calendar(page)
        .locator(".marketing-tile")
        .evaluateAll((nodes) =>
          nodes.map((tile) => {
            const words = tile.querySelector(".marketing-tile-words");
            const isText = Boolean(tile.querySelector(":scope > .marketing-thumb.is-text"));
            const style = words ? getComputedStyle(words) : null;
            return {
              id: tile.getAttribute("data-post-card"),
              isText,
              count: tile.querySelectorAll(".marketing-tile-words").length,
              visible: Boolean(words?.checkVisibility()),
              oneLine: words ? words.clientHeight <= parseFloat(style?.lineHeight ?? "0") + 1 : false,
              textOverflow: style?.textOverflow ?? null,
              color: style?.color ?? null,
            };
          }),
        );
      assert.ok(tiles.some((tile) => tile.isText));
      assert.ok(tiles.some((tile) => !tile.isText));
      for (const tile of tiles) {
        assert.equal(tile.count, 1, JSON.stringify(tile));
        if (tile.isText) {
          assert.equal(tile.visible, false, JSON.stringify(tile));
        } else {
          assert.equal(tile.visible, true, JSON.stringify(tile));
          assert.equal(tile.oneLine, true, JSON.stringify(tile));
          assert.equal(tile.textOverflow, "ellipsis", JSON.stringify(tile));
          assert.equal(tile.color, fg1, JSON.stringify(tile));
        }
      }
    });
  }
  await t.test("phone agenda", async (t) => {
    const page = await openMarketing(t, viewports[1], engine, "");
    await calendar(page)
      .locator(`[data-post-card="${id(12)}"]`)
      .waitFor();
    const tiles = await calendar(page)
      .locator(".marketing-tile")
      .evaluateAll((nodes) =>
        nodes.map((tile) => {
          const visibleWords = [...tile.querySelectorAll(".marketing-tile-words, .marketing-image-caption")].filter(
            (node) => node.checkVisibility() && getComputedStyle(node).clipPath !== "inset(50%)",
          );
          return {
            id: tile.getAttribute("data-post-card"),
            visibleCount: visibleWords.length,
            oneLine: visibleWords.every(
              (node) => node.clientHeight <= parseFloat(getComputedStyle(node).lineHeight) + 1,
            ),
          };
        }),
      );
    assert.ok(tiles.length > 0);
    for (const tile of tiles) {
      assert.equal(tile.visibleCount, 1, JSON.stringify(tile));
      assert.equal(tile.oneLine, true, JSON.stringify(tile));
    }
  });
});

test("week day columns use a 1px grid gap divider with no uneven borders or offset shadows", async (t) => {
  const page = await openMarketing(t, viewports[0], controlRoomEngine(), "");
  await calendar(page).waitFor();
  const [cardEdge, bgApp] = await Promise.all([tokenColor(page, "--card-edge"), tokenColor(page, "--bg-app")]);
  const report = await page.evaluate(() => {
    const week = document.querySelector(".marketing-week");
    if (!week) throw Error("Missing week calendar");
    const weekStyle = getComputedStyle(week);
    const weekHeight = Math.round(week.getBoundingClientRect().height);
    const columns = [...week.querySelectorAll(".marketing-day-column")].map((column) => ({
      bg: getComputedStyle(column).backgroundColor,
      height: Math.round(column.getBoundingClientRect().height),
    }));
    const checked = [...week.querySelectorAll(".marketing-day-column, .marketing-day-heading, .marketing-tile")];
    const unevenBorders = checked.filter((node) => {
      const style = getComputedStyle(node);
      return (
        new Set([style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth]).size > 1
      );
    }).length;
    const offsetShadows = checked.filter((node) => {
      const shadow = getComputedStyle(node).boxShadow;
      if (!shadow || shadow === "none") return false;
      // Strip color functions so only numeric lengths remain per shadow layer.
      const stripped = shadow.replace(/(?:rgba?|oklab|oklch|color)\([^)]*\)/g, "");
      return stripped.split(",").some((layer) => {
        const lengths = layer.match(/-?\d+(?:\.\d+)?px/g) ?? [];
        const [x, y] = lengths.slice(0, 2).map(parseFloat);
        return Boolean(x || y);
      });
    }).length;
    return {
      columnGap: weekStyle.columnGap,
      weekBg: weekStyle.backgroundColor,
      weekHeight,
      columns,
      unevenBorders,
      offsetShadows,
    };
  });
  assert.equal(report.columnGap, "1px");
  assert.equal(report.weekBg, cardEdge);
  assert.equal(report.columns.length, 7);
  for (const column of report.columns) {
    assert.equal(column.bg, bgApp);
    assert.ok(
      Math.abs(column.height - report.weekHeight) <= 1,
      JSON.stringify({ column, weekHeight: report.weekHeight }),
    );
  }
  assert.equal(report.unevenBorders, 0);
  assert.equal(report.offsetShadows, 0);
});

test("pressing a light tile keeps its raised surface and adds a soft wash over hover", async (t) => {
  const page = await openMarketing(t, viewports[0], controlRoomEngine(), "", [], "light");
  const tile = card(page, /Example post 5 for/);
  await tile.hover();
  const box = await tile.boundingBox();
  assert.ok(box);
  const sample = () => pixelAt(page, box.x + 4, box.y + box.height / 2);
  const hover = await sample();
  await page.mouse.down();
  const pressed = await sample();
  assert.ok(near(hover, pressed, 14) && !near(hover, pressed, 0), JSON.stringify({ hover, pressed }));
});

test("selected tile ring differs from hovered tile and shows focus ring on keyboard focus", async (t) => {
  const page = await openMarketing(t, viewports[0], controlRoomEngine(), "");
  const selected = card(page, /Example post 6 for/);
  const other = card(page, /Example post 5 for/);
  await selected.waitFor();
  await other.waitFor();
  await page.mouse.move(0, 0);
  const [fg2, focusColor] = await Promise.all([tokenColor(page, "--fg-2"), tokenColor(page, "--focus")]);
  const selectedShadow = await selected.evaluate((node) => getComputedStyle(node).boxShadow);
  assert.ok(
    selectedShadow.startsWith(`${fg2} 0px 0px 0px 1px inset`),
    `expected 1px ${fg2} inset shadow, got: ${selectedShadow}`,
  );
  await other.hover();
  const hoveredShadow = await other.evaluate((node) => getComputedStyle(node).boxShadow);
  assert.notEqual(hoveredShadow, selectedShadow);
  assert.match(hoveredShadow, /0px 0px 0px 1px inset/);

  await page.keyboard.press("Shift");
  await selected.focus();
  await selected.evaluate((node) => {
    for (const animation of node.getAnimations()) animation.finish();
  });
  const focusedShadow = await selected.evaluate((node) => getComputedStyle(node).boxShadow);
  assert.ok(
    focusedShadow.includes(focusColor) && focusedShadow.includes("0px 0px 0px 2px inset"),
    `expected focus ring in ${focusColor}, got: ${focusedShadow}`,
  );
});

test("at 1440×900 an 8-slide thumbnail strip ends on a whole thumbnail with no overlay cue", async (t) => {
  const engine = controlRoomEngine();
  const carousel = engine.posts.find((entry) => entry.id === id(6));
  if (!carousel) throw Error("Missing fixture carousel");
  carousel.media = [21, 22, 23, 24, 25, 26, 27, 28].map((sequence, index) => media(sequence, index + 1));
  const page = await openMarketing(
    t,
    { name: "desktop", viewport: { width: 1440, height: 900 }, hasTouch: false },
    engine,
    `post=${id(6)}`,
  );
  const strip = workspace(page).locator("ol.marketing-thumbs");
  await strip.getByRole("button", { name: "Show slide 8", exact: true }).waitFor();
  const report = await strip.evaluate((thumbs) => {
    const box = thumbs.getBoundingClientRect();
    const style = getComputedStyle(thumbs);
    const contentRight = box.left + thumbs.clientWidth - parseFloat(style.paddingRight);
    const buttons = [...thumbs.querySelectorAll("button")].map((button) => button.getBoundingClientRect());
    const visible = buttons.filter((rect) => rect.left < box.left + thumbs.clientWidth - 0.5);
    const lastVisible = visible.at(-1);
    const straddles = buttons.some(
      (rect) =>
        (rect.left < box.left + thumbs.clientWidth && rect.right > box.left + thumbs.clientWidth) ||
        (rect.left < box.left && rect.right > box.left),
    );
    return {
      width: Math.round(box.width),
      visibleCount: visible.length,
      lastRight: lastVisible?.right ?? null,
      contentRight,
      straddles,
      afterContent: getComputedStyle(thumbs, "::after").content,
    };
  });
  assert.equal(report.width % 52, 0, JSON.stringify(report));
  assert.ok(
    report.visibleCount > 0 && report.lastRight !== null && report.lastRight <= report.contentRight + 0.5,
    JSON.stringify(report),
  );
  assert.equal(report.straddles, false, JSON.stringify(report));
  assert.equal(report.afterContent, "none");
});

test("docked captions clamp to 3 lines with Show more/less, while short, Feed and phone captions stay unclamped", async (t) => {
  const longText = "Example practice teams tour the new office before deciding on a move. ".repeat(6).trim();
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1280, height: 640 },
  ]) {
    await t.test(`long caption at ${viewport.width}×${viewport.height}`, async (t) => {
      const engine = controlRoomEngine();
      const carousel = engine.posts.find((entry) => entry.id === id(6));
      if (!carousel) throw Error("Missing fixture carousel");
      carousel.text.body = longText;
      const page = await openMarketing(t, { name: "desktop", viewport, hasTouch: false }, engine, `post=${id(6)}`);
      const body = workspace(page).locator(".v2-pane-body");
      const clamped = await captionClamp(body);
      assert.equal(clamped.clamp, "3");
      assert.equal(clamped.overflowing, true);
      const toggle = body.getByRole("button", { name: "Show more", exact: true });
      await toggle.waitFor();
      assert.equal(await toggle.getAttribute("aria-expanded"), "false");
      assert.equal(await toggle.getAttribute("aria-controls"), "marketing-caption-text");
      const closedHeight = await body.locator(".marketing-caption").evaluate((node) => node.clientHeight);

      await toggle.click();
      const less = body.getByRole("button", { name: "Show less", exact: true });
      await less.waitFor();
      assert.equal(await less.getAttribute("aria-expanded"), "true");
      const opened = await body.locator(".marketing-caption").evaluate((node) => ({
        isOpen: node.classList.contains("is-open"),
        height: node.clientHeight,
        overflowing: node.scrollHeight > node.clientHeight + 1,
      }));
      assert.equal(opened.isOpen, true);
      assert.ok(opened.height > closedHeight);
      assert.equal(opened.overflowing, false);

      await body.getByRole("button", { name: "Feed", exact: true }).click();
      await body.locator(".marketing-fold-more").waitFor();
      const feedCaption = await captionClamp(body);
      assert.equal(feedCaption.clamp, "none");
      assert.equal(await body.getByRole("button", { name: /^Show (more|less)$/ }).count(), 0);
    });
  }
  await t.test("short caption has no toggle", async (t) => {
    const page = await openMarketing(t, viewports[0], controlRoomEngine(), `post=${id(6)}`);
    const body = workspace(page).locator(".v2-pane-body");
    await body.locator(".marketing-caption").waitFor();
    assert.equal(await body.getByRole("button", { name: /^Show (more|less)$/ }).count(), 0);
  });
  await t.test("phone sheet has no clamp", async (t) => {
    const engine = controlRoomEngine();
    const carousel = engine.posts.find((entry) => entry.id === id(6));
    if (!carousel) throw Error("Missing fixture carousel");
    carousel.text.body = longText;
    const page = await openMarketing(t, viewports[1], engine, `post=${id(6)}`);
    const body = workspace(page).locator(".v2-pane-body");
    const state = await captionClamp(body);
    assert.equal(state.clamp, "none");
    assert.equal(await body.getByRole("button", { name: /^Show (more|less)$/ }).count(), 0);
  });
});

test("desktop owner filter keeps All and Mine in the band and named owners in Filter with a removable chip", async (t) => {
  const page = await openMarketing(t, viewports[0], controlRoomEngine(), "");
  const scopeButtons = page.getByRole("group", { name: "Partner view" }).getByRole("button");
  await scopeButtons.first().waitFor();
  assert.deepEqual(await scopeButtons.allInnerTexts(), ["All", "Mine"]);
  assert.equal(await page.locator(".marketing-scope").evaluate((node) => node.scrollWidth - node.clientWidth), 0);

  await choosePartner(page, shown(ownerB));
  assert.equal(param(page, "partner"), ownerB.slug);
  const removeChip = band(page).getByRole("button", { name: `Remove ${shown(ownerB)} filter`, exact: true });
  await removeChip.waitFor();
  assert.equal(await partnerButton(page, "All").getAttribute("aria-pressed"), "false");
  assert.equal(await partnerButton(page, "Mine").getAttribute("aria-pressed"), "false");

  await removeChip.click();
  assert.equal(param(page, "partner"), null);
  assert.equal(await partnerButton(page, "Mine").getAttribute("aria-pressed"), "true");
  await removeChip.waitFor({ state: "detached" });

  await page.getByRole("tab", { name: "Scorecard", exact: true }).click();
  await band(page).getByRole("button", { name: "Filter", exact: true }).click();
  await page
    .getByRole("group", { name: "Partner", exact: true })
    .getByRole("menuitemradio", { name: shown(ownerB), exact: true })
    .waitFor();
  await page.keyboard.press("Escape");
});

test("mobile warning shows the sign-in action beside Filter without wrapping or overflow", async (t) => {
  const engine = controlRoomEngine();
  engine.socialAccounts = engine.socialAccounts.filter(({ connection }) => connection.state !== "expired");
  engine.syncs = [sync("linkedin_chrome", "needs_sign_in"), sync("meta_insights", "ok")];
  const page = await openMarketing(t, viewports[1], engine, "");
  const warning = band(page).locator(".marketing-warning");
  await warning.waitFor();
  const report = await page.evaluate(() => {
    const button = document.querySelector("#marketingBand .marketing-warning");
    const full = button?.querySelector(".marketing-band-label");
    const strip = document.querySelector("#marketingBand .marketing-strip");
    if (!button || !full || !strip) throw Error("Missing mobile warning elements");
    const box = button.getBoundingClientRect();
    const bandRows = [...(document.getElementById("marketingBand")?.children ?? [])]
      .filter((node) => node.checkVisibility())
      .map((node) => node.getBoundingClientRect())
      .sort((a, b) => a.top - b.top)
      .reduce((rows, rect) => (rect.top >= rows.bottom - 1 ? { count: rows.count + 1, bottom: rect.bottom } : rows), {
        count: 0,
        bottom: Number.NEGATIVE_INFINITY,
      }).count;
    return {
      label: full.textContent,
      fullClipPath: getComputedStyle(full).clipPath,
      title: button.getAttribute("title"),
      width: box.width,
      height: box.height,
      stripOverflow: strip.scrollWidth - strip.clientWidth,
      bandRows,
    };
  });
  assert.equal(report.label, "Sign in to LinkedIn");
  assert.equal(report.fullClipPath, "none");
  assert.equal(report.title, "Sign in to LinkedIn");
  assert.ok(report.width >= 44 && report.height >= 44, JSON.stringify(report));
  assert.ok(report.stripOverflow <= 0, JSON.stringify(report));
  assert.ok(report.bandRows <= 3, JSON.stringify(report));
});

test("tile status tag is transparent with zero inline padding when color-assist is off", async (t) => {
  const page = await openMarketing(t, viewports[0], controlRoomEngine(), "");
  const tag = calendar(page).locator(".marketing-tile .v2-tag[data-status]").first();
  await tag.waitFor();
  const style = await tag.evaluate((node) => {
    const s = getComputedStyle(node);
    return { bg: s.backgroundColor, padStart: s.paddingInlineStart, padEnd: s.paddingInlineEnd };
  });
  assert.equal(style.bg, "rgba(0, 0, 0, 0)");
  assert.equal(style.padStart, "0px");
  assert.equal(style.padEnd, "0px");
});

test("review quick filter uses secondary styling and shows a warn glyph only when posts wait", async (t) => {
  await t.test("waiting > 0", async (t) => {
    const page = await openMarketing(t, viewports[0], controlRoomEngine(), "");
    const button = band(page).getByRole("button", { name: "2 need approval", exact: true });
    await button.waitFor();
    assert.match(String(await button.getAttribute("class")), /\bv2-btn--secondary\b/);
    const glyph = button.locator(".v2-status-glyph");
    assert.equal(await glyph.count(), 1);
    assert.equal(await glyph.getAttribute("data-status"), "warn");
  });
  await t.test("waiting === 0", async (t) => {
    const engine = controlRoomEngine();
    engine.posts = engine.posts.map((entry) => ({
      ...entry,
      status: "scheduled",
      approved_latest: true,
      paused_at: null,
      visual_revisions: [],
    }));
    const page = await openMarketing(t, viewports[0], engine, "");
    const button = band(page).getByRole("button", { name: "0 need approval", exact: true });
    await button.waitFor();
    assert.match(String(await button.getAttribute("class")), /\bv2-btn--secondary\b/);
    assert.equal(await button.locator(".v2-status-glyph").count(), 0);
  });
});

test("Queue passes axe with zero violations and no overflow across 1440, 1280×640 and 390 in light and dark", async (t) => {
  const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1280, height: 640 },
    { width: 390, height: 844 },
  ]) {
    for (const theme of ["light", "dark"] as const) {
      await t.test(`${viewport.width}×${viewport.height} ${theme}`, async (t) => {
        const engine = controlRoomEngine();
        const carousel = engine.posts.find((entry) => entry.id === id(6));
        if (carousel)
          carousel.text.body = "Example practice teams tour the new office before deciding. ".repeat(5).trim();
        const page = await openMarketing(
          t,
          { name: `${viewport.width}`, viewport, hasTouch: viewport.width < 760 },
          engine,
          "",
          [],
          theme,
        );
        await calendar(page).waitFor();
        assert.ok(await noOverflow(page), "no horizontal overflow");
        await page.route("**/__axe.js{,?v=*}", (route) =>
          route.fulfill({ path: axePath, contentType: "text/javascript" }),
        );
        await page.addScriptTag({ url: `${new URL(page.url()).origin}/__axe.js` });
        const violations = await page.evaluate<string[]>(
          "axe.run().then((result) => result.violations.map(({ id }) => id))",
        );
        assert.deepEqual(violations, []);
      });
    }
  }
});

test("the last day stays reachable beside a docked review at 1024px", async (t) => {
  const layout = { name: "desktop", viewport: { width: 1024, height: 768 }, hasTouch: false };
  const page = await openMarketing(t, layout, controlRoomEngine(), "");
  await workspace(page).getByRole("button", { name: "Approve", exact: true }).waitFor();
  const sunday = page.locator(".marketing-day-column").last();
  await sunday.scrollIntoViewIfNeeded();
  const visible = await sunday.evaluate((day) => {
    const scroll = day.closest(".marketing-week-scroll");
    if (!scroll) throw Error("Missing week scroll area");
    return day.getBoundingClientRect().right <= scroll.getBoundingClientRect().right + 1;
  });
  assert.ok(visible);
});

test("phone owner chip follows Filter and restores focus on removal", async (t) => {
  const page = await openMarketing(t, viewports[1], controlRoomEngine(), "");
  await choosePartner(page, shown(ownerB));
  const filter = band(page).getByRole("button", { name: "Filter", exact: true });
  const remove = band(page).getByRole("button", { name: `Remove ${shown(ownerB)} filter`, exact: true });
  await remove.waitFor();
  assert.ok(
    await remove.evaluate((button) => {
      const filter = button.closest(".marketing-strip")?.querySelector('button[aria-haspopup="menu"]');
      return filter && (filter.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    }),
  );
  await remove.focus();
  await page.keyboard.press("Enter");
  await remove.waitFor({ state: "detached" });
  assert.ok(await filter.evaluate((button) => button === document.activeElement));
});

test("phone Accounts tab stays fully inside the 390px viewport and unobscured", async (t) => {
  const page = await openMarketing(t, viewports[1], controlRoomEngine(), "tab=accounts");
  const accountsTab = page.locator("#marketing-tab-accounts");
  await accountsTab.waitFor();
  const box = await accountsTab.evaluate((node) => {
    const tab = node.getBoundingClientRect();
    const strip = node.closest(".marketing-tabs")?.getBoundingClientRect();
    if (!strip) throw Error("Missing marketing tabs strip");
    return {
      tabLeft: tab.left,
      tabRight: tab.right,
      stripLeft: strip.left,
      stripRight: strip.right,
      viewportWidth: window.innerWidth,
    };
  });
  assert.ok(
    box.tabLeft >= box.stripLeft - 1 && box.tabRight <= box.stripRight + 1 && box.tabRight <= box.viewportWidth,
    `Accounts tab stays fully in view at 390px: ${JSON.stringify(box)}`,
  );
});

for (const width of [320, 390, 1280]) {
  test(`day-seven lessons can be checked and reviewed at ${width}px`, async (t) => {
    const engine = controlRoomEngine();
    const page = await openMarketing(
      t,
      { name: "lesson", viewport: { width, height: 900 }, hasTouch: true },
      engine,
      "tab=brain",
    );
    const title = "LinkedIn format test for Dental";
    const notes = [
      "Try photo posts for Dental and compare their next day-seven results with text posts.",
      "Day-7 evidence\n5 photo posts compared with 5 text posts.",
      "Counterexamples\n1 of 5 photo posts fell short.",
      "Expires 2027-03-02",
    ].join("\n\n");
    await page.route(`**${brainPath}/performance-lessons`, async (route) => {
      assert.equal(route.request().postDataJSON().week, week);
      engine.brain.pending.push({ ...pendingRow(450, "marketing_learning", title, "proposed"), kind: "lesson", notes });
      await route.fulfill({ json: { result: "proposed" } });
    });
    const check = button(page, "Check one-week results");
    await check.click();
    const revision = page.getByRole("listitem", { name: title });
    await revision.getByText(/Try photo posts/).waitFor();
    assert.equal(await revision.getByText(/1 of 5 photo posts/).isVisible(), false);
    const evidence = revision.getByText("Day-7 evidence", { exact: true });
    await evidence.click();
    await revision.getByText(/1 of 5 photo posts/).waitFor();
    assert.ok(await revision.getByText(/Expires/).isVisible());
    const reviewTargets = [check, evidence, button(revision, "Approve"), button(revision, "Decline")];
    for (const target of reviewTargets) {
      const bounds = await target.boundingBox();
      assert.ok(bounds && bounds.width >= 44 && bounds.height >= 44);
    }
    assert.ok(await noOverflow(page));
    await button(revision, "Decline").click();
    await revision.waitFor({ state: "hidden" });
    await page.getByText(voiceTitle, { exact: true }).waitFor();
  });
}

test("unapproved posts show publish-unless-objected copy while quality-flagged posts hide publish time and show rewriting status", async (t) => {
  const engine = freshEngine();
  engine.posts.push(
    post(11, {
      status: "drafted",
      approval_mode: "explicit_required",
      approval_reasons: ["quality_warning"],
      scheduled_at: "2026-12-03T15:00:00+00:00",
    }),
    post(12, {
      status: "drafted",
      approval_mode: "explicit_required",
      approval_reasons: ["ai_detector_warning"],
      scheduled_at: "2026-12-03T16:00:00+00:00",
    }),
    post(13, {
      status: "scheduled",
      approval_mode: "auto_window",
      approval_reasons: [],
      approved_latest: false,
      scheduled_at: "2026-12-03T17:00:00+00:00",
    }),
  );
  const page = await openMarketing(t, viewports[0], engine, `post=${id(1)}`);
  const panel = workspace(page);
  await panel
    .getByText("Publishes Thursday 9:00 AM unless you object. Flagged: new template.", { exact: true })
    .waitFor();
  assert.equal(await panel.getByText(/requires approval/i).count(), 0);

  await card(page, /Example post 13 for/).click();
  await panel.getByText("Publishes Thursday 11:00 AM unless you object.", { exact: true }).waitFor();

  await card(page, /Example post 11 for/).click();
  await panel.getByText("Being rewritten: quality warning.", { exact: true }).first().waitFor();
  assert.equal(await panel.getByText(/Publishes .+ unless you object/).count(), 0);
  assert.equal(await panel.getByText(/9:00 AM/).count(), 0);
  assert.equal(await panel.getByRole("button", { name: "Approve", exact: true }).isDisabled(), true);

  await card(page, /Example post 12 for/).click();
  await panel.getByText("Being rewritten: AI writing check.", { exact: true }).first().waitFor();
  assert.equal(await panel.getByText(/10:00 AM/).count(), 0);
  assert.equal(await panel.getByRole("button", { name: "Approve", exact: true }).isDisabled(), true);

  await card(page, /Example approved video caption/).click();
  await panel.getByText("Approved", { exact: true }).waitFor();
  assert.equal(await panel.getByText(/unless you object/).count(), 0);
});
