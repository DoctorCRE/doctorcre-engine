import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Page, Request, Route } from "playwright";
import { chromium } from "./browser-harness.mjs";
import { ownedServer } from "./fixture-probe.ts";

const id = (sequence: number) => `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
const week = "2026-11-30";
const now = new Date("2026-12-02T15:00:00Z");
const metrics = ["clicks", "comments", "follows", "reactions", "shares", "views"];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const previewPath = `/api/engine/marketing/media/${id(11)}`;
const previewPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1sAAAAASUVORK5CYII=",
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
const ownerA = { id: id(91), slug: "partner_a", name: "Example Partner A" };
const ownerB = { id: id(92), slug: "partner_b", name: "Example Partner B" };
const ownerC = { id: id(93), slug: "partner_c", name: "Example Partner C" };
const company = { id: id(94), slug: null, name: "Example Company" };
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
const post = (sequence: number, parts: Record<string, unknown>) => ({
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
  media: [],
  template: null,
  idea: null,
  quality_checks: [check("compliance_firewall", "passed"), check("ai_writing_detector", "passed", 0.2)],
  ...parts,
});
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
  stale_sources: [],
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

type Engine = {
  posts: ReturnType<typeof post>[];
  linkedin: ReturnType<typeof linkedInPost>[];
  syncs: ReturnType<typeof sync>[];
  brief: typeof brief;
  brain: typeof brain;
  templates: typeof templates;
  socialAccounts: typeof socialAccounts;
  nextWeek: Promise<void>;
  /** Holds a GET until the returned promise settles. */
  gate: (pathname: string) => Promise<void>;
  failQueue?: boolean;
  legacyBrain?: boolean;
  writes: { path: string; body: Record<string, unknown>; csrf: string | undefined }[];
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
    nextWeek: Promise.resolve(),
    gate: () => Promise.resolve(),
    writes: [],
  };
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
    await engine.gate(url.pathname);
    if (url.pathname === pdfPath) return route.fulfill({ contentType: "application/pdf", body: previewPdf });
    if (url.pathname.startsWith("/api/engine/marketing/media/"))
      return route.fulfill({ contentType: "image/png", body: previewPng });
    if (templatePreview.test(url.pathname)) return route.fulfill({ headers: previewHeaders, body: templateHtml });
    if (url.pathname === "/api/engine/marketing/templates")
      return route.fulfill({ json: { as_of: "2026-12-02", templates: engine.templates } });
    if (url.pathname === brainPath) {
      assert.equal(url.searchParams.get("week"), week);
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
  const body: Record<string, unknown> = request.postDataJSON();
  engine.writes.push({ path: url.pathname, body, csrf: request.headers()["x-carr-csrf"] });
  if (url.pathname.startsWith(`${brainPath}/`)) return answerBrain(engine, route, url.pathname, body);
  const disconnected = engine.socialAccounts.find(
    (account) => url.pathname === `/api/engine/marketing/accounts/${account.id}/disconnect`,
  );
  if (disconnected) {
    disconnected.connection = connection("not_connected");
    return route.fulfill({ json: { disconnected: true } });
  }
  const [, action] = /\/posts\/[^/]+\/([a-z0-9-]+)$/.exec(url.pathname) ?? [];
  const target = engine.posts.find((row) => url.pathname.includes(row.id));
  if (target && action === "approval") {
    target.status = "scheduled";
    return route.fulfill({ json: { id: target.id, status: "scheduled", text_version: body.text_version } });
  }
  if (target && action === "text") {
    if (body.base_version !== target.text.version)
      return route.fulfill({ status: 409, json: { error: "version_conflict" } });
    target.text = { version: target.text.version + 1, body: String(body.body) };
    if (target.approval_mode === "explicit_required") target.status = "drafted";
    return route.fulfill({
      status: 201,
      json: { id: target.id, status: target.status, text_version: target.text.version, body: body.body },
    });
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

async function openMarketing(
  t: TestContext,
  layout: Layout,
  engine: Engine,
  query = "view=list",
  refusals: string[] = [],
  theme: "light" | "dark" = "light",
) {
  const server = await ownedServer();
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
      apiPaths.filter((path) => !/^\/api\/engine\/(marketing|knowledge)\//.test(path)),
      [],
      "only Marketing and Knowledge Engine requests",
    );
  });
  await page.goto(`${server.url}/marketing?mode=live&${query}`);
  return page;
}

const noOverflow = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth && document.body.scrollWidth <= window.innerWidth,
  );
const queueRow = (page: Page, text: RegExp) =>
  page.getByRole("navigation", { name: "Posts" }).getByRole("button", { name: text });
const detail = (page: Page) => page.getByRole("article", { name: "Post detail" });

for (const layout of viewports) {
  test(`approving a drafted post moves it to auto-publish on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    const page = await openMarketing(t, layout, engine);
    await queueRow(page, /Example post 1 for/).click();
    await detail(page).getByText("Needs approval: new template", { exact: true }).waitFor();
    const preview = detail(page).getByRole("img", { name: "Slide 1", exact: true });
    await preview.waitFor();
    assert.equal(await preview.getAttribute("src"), previewPath);
    await preview.evaluate((image) => {
      if (!(image instanceof HTMLImageElement)) throw new Error("Expected an image");
      return image.decode();
    });
    await detail(page).getByText("Firewall: passed", { exact: true }).waitFor();
    await detail(page).getByText("AI writing: passed 20", { exact: true }).waitFor();
    await detail(page).getByText("Visual check: passed", { exact: true }).waitFor();
    await detail(page).getByText("An earlier idea: Shorter hook", { exact: true }).waitFor();
    await detail(page).getByRole("button", { name: "Approve", exact: true }).click();
    await detail(page).getByText("Auto-publishes in 24h", { exact: true }).waitFor();
    assert.equal(engine.writes.length, 1);
    assert.equal(engine.writes[0]?.path, `/api/engine/marketing/posts/${id(1)}/approval`);
    assert.equal(engine.writes[0]?.body.text_version, 1);
    assert.match(String(engine.writes[0]?.body.idempotency_key), uuid);
    assert.ok(await noOverflow(page), "no horizontal overflow");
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
    await detail(page).getByText("Auto-publishes in 51h", { exact: true }).waitFor();
    await detail(page).getByRole("button", { name: "Edit text", exact: true }).click();
    await detail(page).getByLabel("Caption").fill("Example approved video caption, shorter.");
    await detail(page).getByRole("button", { name: "Save text", exact: true }).click();
    await detail(page).getByText("Needs approval: video", { exact: true }).waitFor();
    assert.deepEqual(
      { ...engine.writes[0]?.body, idempotency_key: "key" },
      { idempotency_key: "key", base_version: 2, body: "Example approved video caption, shorter." },
    );
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });

  test(`a version conflict reloads the post and keeps typed text on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    const page = await openMarketing(t, layout, engine, "view=list", [`409 /api/engine/marketing/posts/${id(2)}/text`]);
    await queueRow(page, /Instagram/).click();
    await detail(page).getByRole("button", { name: "Edit text", exact: true }).click();
    const typed = "Example caption typed while the other partner edited.";
    await detail(page).getByLabel("Caption").fill(typed);
    const changed = engine.posts[1];
    assert.ok(changed);
    changed.text = { version: 3, body: "Example caption from the other partner." };
    await detail(page).getByRole("button", { name: "Save text", exact: true }).click();
    await detail(page)
      .getByText(/This post changed while you were editing/)
      .waitFor();
    assert.equal(await detail(page).getByLabel("Caption").inputValue(), typed);
    await detail(page).getByRole("button", { name: "Save text", exact: true }).click();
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
    const switcher = page.getByRole("group", { name: "Partner view" });
    const choose = (name: string) => switcher.getByRole("button", { name, exact: true }).click();
    const tab = (name: string) => page.getByRole("tab", { name, exact: true }).click();
    await queueRow(page, /Example post 1 for/).click();
    await detail(page).getByRole("button", { name: "Approve", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(
      await switcher.getByRole("button", { name: "Mine", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    await queueRow(page, /Example post 5 for/).waitFor();
    assert.equal(await queueRow(page, /Example post [34] for/).count(), 0);

    await tab("LinkedIn day 7");
    await page.getByRole("form", { name: "Day-7 numbers for example-day-7-2" }).waitFor();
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
    await choose("All partners");
    assert.equal(new URL(page.url()).searchParams.get("partner"), "all");
    for (const [owner, hint] of [
      [ownerA, "Example post 1"],
      [ownerB, "Example post 3"],
      [ownerC, "Example post 4"],
      [company, "Example post 5"],
    ] as const)
      await queueRow(page, new RegExp(hint)).getByText(owner.name, { exact: true }).waitFor();
    assert.equal(await detail(page).getByRole("button", { name: "Approve", exact: true }).count(), 0);
    await queueRow(page, /Example post 3 for/).click();
    await detail(page).getByText(ownerB.name, { exact: true }).waitFor();
    await detail(page).getByText(`Read only. Owned by ${ownerB.name}.`, { exact: true }).waitFor();
    assert.deepEqual(await detail(page).getByRole("button").allTextContents(), ["Close"]);
    await page.keyboard.press("Escape");
    await tab("LinkedIn day 7");
    const missingNumbers = page.getByRole("list", { name: "Missing day-7 numbers" });
    for (const owner of [ownerB, ownerC, company])
      await missingNumbers.getByText(owner.name, { exact: true }).waitFor();
    assert.equal(await page.getByRole("form", { name: /Day-7 numbers for/ }).count(), 0);
    await tab("Scorecard");
    await page.getByText("4 of 5 published posts", { exact: true }).waitFor();
    for (const account of accounts) {
      const row = topAndBottom.getByRole("listitem").filter({ hasText: account.handle });
      await row.getByText(account.owner.name, { exact: true }).waitFor();
    }
    await tab("Brain & voice");
    await page.getByRole("listitem", { name: lesson.title }).waitFor();
    assert.equal(await page.getByRole("listitem", { name: lesson.title }).getByRole("button").count(), 0);
    await tab("Scorecard");
    assert.ok(await noOverflow(page), "no horizontal overflow in All partners");

    await choose(ownerC.name);
    assert.equal(new URL(page.url()).searchParams.get("partner"), ownerC.slug);
    await page.getByText("1 of 1 published posts", { exact: true }).waitFor();
    await topAndBottom.getByText(/example-partner-c/).waitFor();
    assert.equal(await topAndBottom.getByRole("listitem").count(), 1);
    await tab("LinkedIn day 7");
    await page.getByText(`Waiting on ${ownerC.name}'s numbers.`, { exact: true }).waitFor();
    assert.equal(await page.getByRole("list", { name: "Missing day-7 numbers" }).getByRole("listitem").count(), 1);
    await tab("Queue");
    await queueRow(page, /Example post 4 for/).waitFor();
    assert.equal(await page.getByRole("navigation", { name: "Posts" }).getByRole("button").count(), 1);
    assert.deepEqual(reads, [], "switching tabs and partner views reuses the initial reads");
    assert.ok(await noOverflow(page), "no horizontal overflow");

    const direct = new URL(page.url());
    direct.searchParams.set("partner", ownerB.id);
    await page.goto(direct.href);
    await queueRow(page, /Example post 3 for/).waitFor();
    assert.equal(
      await switcher.getByRole("button", { name: ownerB.name, exact: true }).getAttribute("aria-pressed"),
      "true",
    );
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
    await page.getByText("LinkedIn Chrome sync: Today", { exact: true }).waitFor();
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
      .getByText("Sign in to LinkedIn in Chrome on the office Mac so your day-7 numbers keep syncing.")
      .waitFor();
    const forms = page.getByRole("form", { name: /Day-7 numbers for/ });
    await forms.first().waitFor();
    assert.equal(await forms.count(), missing.length);
    const form = forms.first();
    for (const metric of ["Views", "Reactions", "Comments", "Shares", "Follows"])
      await form.getByLabel(`${metric} number`).fill("12");
    await form.getByRole("button", { name: "Save numbers", exact: true }).click();
    await form.getByRole("alert").getByText("Enter a whole number or choose a reason for clicks.").waitFor();
    assert.equal(engine.writes.length, 0, "a blank metric sends nothing");
    await form.getByLabel("Clicks not measured reason").selectOption("not_shown");
    await form.getByRole("button", { name: "Save numbers", exact: true }).click();
    await page.getByText("Day-7 numbers saved.", { exact: true }).waitFor();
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
    const page = await openMarketing(t, layout, engine);
    await page
      .getByText("LinkedIn's page changed, so the Chrome sync stopped (page changed).", { exact: true })
      .waitFor();
  });

  test(`approving a proposed lesson settles it inside Marketing on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    engine.brain.pending = engine.brain.pending.filter((item) => item.item_id !== lesson.item_id);
    const page = await openMarketing(t, layout, engine, "tab=scorecard");
    await page.getByText("1 of 2 published posts", { exact: true }).waitFor();
    await page.getByText("Photo set", { exact: true }).waitFor();
    await page.getByText("Orthodontics, Startup, Harbor City", { exact: true }).waitFor();
    assert.equal(await page.getByRole("region", { name: "Proposed lessons" }).count(), 0, "lessons left Scorecard");
    await page.getByRole("tab", { name: "Brain & voice", exact: true }).click();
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

const strip = (page: Page) => page.getByRole("region", { name: "Your status" });
const cell = (page: Page, label: string) => strip(page).getByRole("button", { name: new RegExp(`^${label}`) });
const calendar = (page: Page) => page.getByRole("region", { name: "Week calendar" });
const card = (page: Page, text: RegExp) => calendar(page).getByRole("button", { name: text });
const workspace = (page: Page) => page.getByRole("complementary", { name: "Review workspace" });
const partnerButton = (page: Page, name: string) =>
  page.getByRole("group", { name: "Partner view" }).getByRole("button", { name, exact: true });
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
    for (const root of [document.getElementById("marketing"), document.getElementById("marketingTabs")]) {
      if (!root) continue;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const element = node.parentElement;
        const text = node.textContent?.trim();
        if (element && text) measure(element, text);
      }
      for (const input of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
        ".marketing-brain-form :is(input, select, textarea)",
      ))
        if (input.value) measure(input, input.value);
    }
    return failures;
  });

function controlRoomEngine() {
  const engine = freshEngine();
  engine.posts.push(
    post(5, { social_account_id: id(99), account_handle: "example-company", owner: company }),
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
  test(`Mine opens on a status strip that counts shared company accounts on ${layout.name}`, async (t) => {
    const engine = controlRoomEngine();
    const page = await openMarketing(t, layout, engine, "");
    await cell(page, "Awaiting your approval 2").waitFor();
    await cell(page, "Next auto-publish Thu 9:00 AM LinkedIn · example-company").waitFor();
    await cell(page, "Your LinkedIn sync Current Ran today").waitFor();
    await cell(page, "Posting coverage 3 of 3 accounts have a post this week").waitFor();
    assert.equal(await page.getByText(/Sign in to LinkedIn|needs a sign-in|page changed/).count(), 0);
    assert.equal(await page.getByRole("region", { name: "Team snapshot" }).count(), 0);

    await cell(page, "Awaiting your approval").click();
    await page.getByRole("button", { name: "Needs approval", exact: true, pressed: true }).waitFor();
    await card(page, /Example post 6 for/).waitFor();
    assert.equal(await card(page, /Example post [257] for/).count(), 0);

    await cell(page, "Next auto-publish").click();
    await workspace(page).getByText("LinkedIn · example-company").waitFor();
    assert.equal(param(page, "post"), id(5));
    await page.keyboard.press("Escape");
    await workspace(page).waitFor({ state: "detached" });
    assert.equal(param(page, "post"), null);

    await cell(page, "Your LinkedIn sync").click();
    await page.getByRole("tab", { name: "LinkedIn day 7", selected: true }).waitFor();
    await page.getByText("LinkedIn Chrome sync: Today", { exact: true }).waitFor();
    assert.equal(param(page, "tab"), "linkedin");

    await partnerButton(page, ownerB.name).click();
    await page
      .getByText(`${ownerB.name}'s LinkedIn sync needs a sign-in on the office Mac.`, { exact: true })
      .waitFor();
    await page.getByText(`${ownerB.name}'s LinkedIn Chrome sync: needs sign in today`, { exact: true }).waitFor();
    await partnerButton(page, ownerC.name).click();
    await page
      .getByText(`LinkedIn's page changed, so ${ownerC.name}'s Chrome sync stopped (page changed).`, { exact: true })
      .waitFor();
    await partnerButton(page, "Mine").click();
    await page.getByText("LinkedIn Chrome sync: Today", { exact: true }).waitFor();
    assert.equal(
      await page
        .getByRole("status")
        .filter({ hasText: /sign-in|page changed/ })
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
      assert.match(String(await rows.nth(index).textContent()), new RegExp(`^${partner.name}`));
    const row = (owner: { name: string }) => rows.filter({ hasText: owner.name });
    await row(ownerA).getByText("(you)").waitFor();
    await row(ownerA).getByText("Current", { exact: true }).waitFor();
    await row(ownerA).getByText("2 measured · 0 missing · best 4.2%", { exact: true }).waitFor();
    await row(ownerB).getByText("Needs sign-in", { exact: true }).waitFor();
    await row(ownerC).getByText("Page changed", { exact: true }).waitFor();
    await row(company).getByText("Shared account", { exact: true }).waitFor();
    await row(company).getByText("Thu 9:00 AM", { exact: true }).waitFor();
    await snapshot.getByText("Meta sync: Today", { exact: true }).waitFor();
    await snapshot.getByText("Office Mac sync (no partner): needs sign in on Fri, Nov 20", { exact: true }).waitFor();
    assert.equal(await page.getByRole("region", { name: "Your status" }).count(), 0);
    assert.equal(await page.getByText(/needs a sign-in on the office Mac|Sign in to LinkedIn/).count(), 0);
    await card(page, /Example post 3 for/)
      .getByText(ownerB.name, { exact: true })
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
    const thumbnail = carousel.getByRole("img", { name: "Slide 1 of 3", exact: true });
    assert.equal(await thumbnail.getAttribute("loading"), "lazy");
    await card(page, /Example post 7 for/)
      .getByText("PDF", { exact: true })
      .waitFor();

    await carousel.click();
    assert.equal(param(page, "post"), id(6));
    const panel = workspace(page);
    await panel.getByText("Slide 1 of 3", { exact: true }).waitFor();
    assert.equal(
      await panel.evaluate((element) => getComputedStyle(element).position),
      layout.viewport.width >= 1024 ? "relative" : "fixed",
    );
    await panel.getByRole("button", { name: "Next", exact: true }).click();
    await panel.getByRole("img", { name: "Slide 2 of 3", exact: true }).waitFor();
    await page.keyboard.press("ArrowRight");
    await panel.getByText("Slide 3 of 3", { exact: true }).waitFor();
    await page.keyboard.press("ArrowRight");
    await panel.getByText("Slide 1 of 3", { exact: true }).waitFor();
    await page.keyboard.press("ArrowLeft");
    await panel.getByText("Slide 3 of 3", { exact: true }).waitFor();
    await panel.getByRole("button", { name: "Show slide 2", exact: true }).click();
    await panel.getByText("Slide 2 of 3", { exact: true }).waitFor();
    await panel.getByRole("button", { name: "Previous", exact: true }).click();
    await panel.getByText("Slide 1 of 3", { exact: true }).waitFor();

    const findings = panel.getByText("Combined text tokens 12-48", { exact: true });
    assert.equal(await findings.isVisible(), false);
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

    await panel.getByRole("button", { name: "Edit text", exact: true }).click();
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

    await page.getByRole("button", { name: "Instagram", exact: true }).click();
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
    await page.getByRole("tab", { name: "Templates", exact: true }).click();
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
    await design("Example Dental opening story").getByText("No day-7 numbers yet", { exact: true }).waitFor();

    await page.getByRole("toolbar", { name: "Format" }).getByRole("button", { name: "Document" }).click();
    await page.getByRole("toolbar", { name: "Approval" }).getByRole("button", { name: "Needs first approval" }).click();
    assert.equal(param(page, "format"), "document");
    assert.equal(param(page, "approval"), "needs_first_approval");
    await page.getByText("1 design", { exact: true }).waitFor();
    await design("Example Dental opening story").waitFor();
    await page.getByRole("toolbar", { name: "Approval" }).getByRole("button", { name: "All" }).click();
    assert.equal(param(page, "approval"), null);

    await partnerButton(page, ownerB.name).click();
    await first.getByText("Resting on Facebook · example-partner-b until Dec 17", { exact: true }).waitFor();
    assert.equal(await gallery.getByText(/example-dental-co/).count(), 0);
    await partnerButton(page, "All partners").click();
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

    await page.getByRole("tab", { name: "Brain & voice", exact: true }).click();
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

    for (const view of [ownerB.name, "All partners", company.name]) {
      await partnerButton(page, view).click();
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
    await partnerButton(page, "Mine").click();
    await lessons.getByRole("button", { name: "Decline", exact: true }).click();
    await page.getByText("Declined.", { exact: true }).waitFor();
    await lessons.waitFor({ state: "detached" });
    assert.equal(engine.writes[0]?.path, `${brainPath}/${lesson.item_id}/1/decision`);
    assert.equal(engine.writes[0]?.body.decision, "decline");
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });
}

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
  await partnerButton(page, "All partners").waitFor();
  await partnerButton(page, ownerB.name).click();
  assert.equal(param(page, "partner"), ownerB.slug);
  release();
  await calendar(page).getByText("No posts").first().waitFor();
  await partnerButton(page, ownerB.name).waitFor();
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
      await strip(page).waitFor();
      await checkpoint("Mine calendar");
      await card(page, /Example post 6 for/).click();
      await workspace(page).getByText("AI writing: flagged 62").click();
      await checkpoint("review workspace");
      await page.keyboard.press("Escape");
      await partnerButton(page, "All partners").click();
      await page.getByRole("region", { name: "Team snapshot" }).waitFor();
      await checkpoint("team snapshot");
      await page.getByRole("tab", { name: "Templates", exact: true }).click();
      await page.getByRole("list", { name: "Campaign Book designs" }).waitFor();
      await checkpoint("templates");
      await page.getByRole("tab", { name: "Brain & voice", exact: true }).click();
      await page.getByRole("region", { name: "Your voice" }).waitFor();
      await checkpoint("shared brain");
      await partnerButton(page, "Mine").click();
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
      await accountCard(page, "example-company-page").getByRole("button", { name: "Disconnect" }).click();
      await accountCard(page, "example-company-page").getByRole("button", { name: "Yes, disconnect" }).waitFor();
      await checkpoint("Mine accounts");
      await partnerButton(page, "All partners").click();
      await accountCard(page, "example-partner-b").waitFor();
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
  await page.getByText("This week", { exact: true }).waitFor();
  await card(page, /Example post 6 for/).waitFor();
  await cell(page, "Awaiting your approval 2").waitFor();
});

for (const layout of viewports)
  test(`a List row opens the review workspace and the address picks the post on ${layout.name}`, async (t) => {
    const engine = controlRoomEngine();
    const page = await openMarketing(t, layout, engine, "view=list");
    await queueRow(page, /Example post 1 for/).waitFor();
    assert.equal(await workspace(page).count(), 0, "List opens nothing until a row is chosen");

    await cell(page, "Awaiting your approval").click();
    await page.getByRole("button", { name: "Needs approval", exact: true, pressed: true }).waitFor();
    assert.equal(await queueRow(page, /Example post 5 for/).count(), 0);
    await cell(page, "Next auto-publish").click();
    assert.equal(param(page, "post"), id(5));
    await workspace(page).getByText("LinkedIn · example-company").waitFor();
    await page.keyboard.press("Escape");
    await workspace(page).waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Needs approval", exact: true }).click();

    await queueRow(page, /Example post 1 for/).click();
    assert.equal(param(page, "post"), id(1));
    const panel = workspace(page);
    await panel.getByText("Needs approval: new template", { exact: true }).waitFor();
    assert.equal(
      await panel.evaluate((element) => getComputedStyle(element).position),
      layout.viewport.width >= 1024 ? "relative" : "fixed",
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
  await panel.getByText("Needs approval: video", { exact: true }).waitFor();
  assert.deepEqual(await panel.getByRole("button").allTextContents(), ["Close"]);
  await queueRow(page, /Example post 5 for/)
    .or(card(page, /Example post 5 for/))
    .click();
  await panel.getByText(/Auto-publishes in/).waitFor();
  assert.deepEqual(await panel.getByRole("button").allTextContents(), ["Close"]);

  await partnerButton(page, "Mine").click();
  await panel.getByRole("button", { name: "Edit text", exact: true }).waitFor();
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
  await partnerButton(page, "All partners").click();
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
const accountCard = (page: Page, handle: string) =>
  accountList(page).getByRole("listitem", { name: new RegExp(`· ${handle}$`) });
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
    await accountCard(page, "example-partner-a").waitFor();
    assert.deepEqual(await accountHandles(page), [
      "LinkedIn · example-partner-a",
      "Facebook · example-company-page",
      "Instagram · example-company-photos",
      "X · example-partner-a-x",
    ]);

    const expiring = accountCard(page, "example-partner-a");
    await expiring.getByText("Sign in again by Mon Dec 7", { exact: true }).waitFor();
    await expiring.getByText("Blotato until Mon Dec 7, then posts directly", { exact: true }).waitFor();
    await expiring.getByText("Signed in by Example Partner A on Fri Oct 9", { exact: true }).waitFor();
    assert.equal(await expiring.getByRole("link", { name: "Sign in again" }).getAttribute("href"), connectPath(201));
    assert.equal(await expiring.getByText("Example Partner A", { exact: true }).count(), 0, "Mine names no owner");

    const unconnected = accountCard(page, "example-company-photos");
    await unconnected.getByText("Not connected", { exact: true }).waitFor();
    await unconnected.getByText("Posts through Blotato", { exact: true }).waitFor();
    assert.equal(await unconnected.getByRole("link", { name: "Connect" }).getAttribute("href"), connectPath(204));
    assert.equal(await unconnected.getByRole("button", { name: "Disconnect" }).count(), 0);

    const expired = accountCard(page, "example-partner-a-x");
    await expired.getByText("Sign-in expired", { exact: true }).waitFor();
    assert.equal(await expired.getByRole("link", { name: "Sign in again" }).getAttribute("href"), connectPath(205));

    const page203 = accountCard(page, "example-company-page");
    await page203.getByText("Connected", { exact: true }).waitFor();
    await page203.getByText("Posts directly since Mon Nov 30", { exact: true }).waitFor();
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
  const own = accountCard(page, "example-partner-b");
  await own.getByText("Connected", { exact: true }).waitFor();
  await own.getByText("Example Partner B", { exact: true }).waitFor();
  assert.deepEqual(await accountHandles(page), ["LinkedIn · example-partner-b"]);
  const noActions = async (label: string) => {
    for (const name of ["Connect", "Sign in again"])
      assert.equal(await accountList(page).getByRole("link", { name }).count(), 0, `${label}: no ${name}`);
    assert.equal(await accountList(page).getByRole("button").count(), 0, `${label}: no buttons`);
  };
  await noActions("owner view");

  await partnerButton(page, "All partners").click();
  await accountCard(page, "example-partner-a-x").waitFor();
  assert.equal((await accountHandles(page)).length, socialAccounts.length);
  await accountCard(page, "example-company-photos").getByText("Example Company", { exact: true }).waitFor();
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
  await accountCard(page, "example-partner-a").waitFor();
  assert.equal(await page.getByText("Account connected.", { exact: true }).count(), 0, "shown only once");
  assert.equal(new URL(page.url()).search, "?mode=live&tab=accounts");
  assert.ok((await page.evaluate(() => history.length)) >= depth);

  await page.goto(`${new URL(page.url()).origin}/marketing?mode=live&tab=accounts&sign_in=denied`);
  await accountCard(page, "example-partner-a").waitFor();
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

/** Visible Marketing controls and links narrower or shorter than a 44px tap target. */
const smallTargets = (page: Page) =>
  page.evaluate(() =>
    [document.getElementById("marketing"), document.getElementById("marketingTabs")]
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
    await workspace(page).getByText("AI writing: flagged 62").click();
    await expectTargets("open carousel post");
    await workspace(page).getByRole("button", { name: "Edit text", exact: true }).click();
    await expectTargets("edit form");
    await workspace(page).getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("tab", { name: "LinkedIn day 7", exact: true }).click();
    await page
      .getByRole("form", { name: /Day-7 numbers/ })
      .first()
      .waitFor();
    await page.getByText(/Measured posts/).click();
    await expectTargets("LinkedIn day 7");
    await page.getByRole("tab", { name: "Templates", exact: true }).click();
    await page.getByRole("list", { name: "Campaign Book designs" }).waitFor();
    await expectTargets("Templates");
    await page.getByRole("tab", { name: "Brain & voice", exact: true }).click();
    await page.getByRole("button", { name: "Add rule", exact: true }).click();
    await page.getByRole("form", { name: "Add rule" }).waitFor();
    await expectTargets("Add rule");
    await partnerButton(page, "All partners").click();
    await page.getByRole("tab", { name: "Queue", exact: true }).click();
    await page.getByRole("region", { name: "Team snapshot" }).waitFor();
    await expectTargets("team snapshot");
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });
