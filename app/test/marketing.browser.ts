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
const sync = (source: string, outcome: string, run_on = "2026-12-02") => ({
  source,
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

type Engine = {
  posts: ReturnType<typeof post>[];
  linkedin: ReturnType<typeof linkedInPost>[];
  syncs: ReturnType<typeof sync>[];
  brief: typeof brief;
  writes: { path: string; body: Record<string, unknown> }[];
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
          sources: [{ item_id: id(12), spike_key: null }],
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
    writes: [],
  };
}

async function answer(engine: Engine, route: Route) {
  const request = route.request();
  const url = new URL(request.url());
  if (request.method() === "GET") {
    if (url.pathname === previewPath) return route.fulfill({ contentType: "image/png", body: previewPng });
    if (url.pathname === pdfPath) return route.fulfill({ contentType: "application/pdf", body: previewPdf });
    if (url.pathname === "/api/engine/marketing/syncs") return route.fulfill({ json: { syncs: engine.syncs } });
    if (url.pathname === "/api/engine/marketing/week") return route.fulfill({ json: engine.brief });
    if (url.pathname === "/api/engine/marketing/queue") {
      assert.equal(url.searchParams.get("week"), week);
      return route.fulfill({
        json: {
          week_start: week,
          partners: [ownerA, ownerB, ownerC, company].map((owner) => ({ ...owner, is_self: owner.id === ownerA.id })),
          accounts,
          posts: engine.posts,
          linkedin_day_7: engine.linkedin,
          detector_summary: { total_checked: 4, passed: 2, flagged: 1, not_scored_short: 1 },
        },
      });
    }
    return route.fulfill({ status: 404, json: { error: "not_found" } });
  }
  const body: Record<string, unknown> = request.postDataJSON();
  engine.writes.push({ path: url.pathname, body });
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
  if (url.pathname.endsWith("/decision"))
    return route.fulfill({ json: { item_id: lesson.item_id, version: 1, status: "approved" } });
  return route.fulfill({ status: 404, json: { error: "not_found" } });
}

const viewports = [
  { name: "desktop", viewport: { width: 1280, height: 900 }, hasTouch: false },
  { name: "phone", viewport: { width: 390, height: 844 }, hasTouch: true },
] as const;

async function openMarketing(
  t: TestContext,
  layout: (typeof viewports)[number],
  engine: Engine,
  tab = "queue",
  refusals: string[] = [],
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
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource"))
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
  await page.addInitScript(() => {
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({ theme: "light", walkthroughSeen: { joe: true } }),
    );
  });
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
  await page.goto(`${server.url}/marketing?mode=live&tab=${tab}`);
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
    const page = await openMarketing(t, layout, engine, "queue", [`409 /api/engine/marketing/posts/${id(2)}/text`]);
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
    await detail(page).getByRole("button", { name: "Approve", exact: true }).waitFor();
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
    assert.equal(await detail(page).getByRole("button").count(), 0);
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
    assert.equal(await page.getByRole("listitem", { name: lesson.title }).getByRole("button").count(), 0);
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
    const page = await openMarketing(t, layout, freshEngine(), "linkedin");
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
    const page = await openMarketing(t, layout, engine, "linkedin");
    await page.getByText("Sign in to LinkedIn in Chrome on the office Mac so day-7 numbers keep syncing.").waitFor();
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

  test(`approving a proposed lesson calls the knowledge decision on ${layout.name}`, async (t) => {
    const engine = freshEngine();
    const page = await openMarketing(t, layout, engine, "scorecard");
    await page.getByText("1 of 2 published posts", { exact: true }).waitFor();
    await page.getByText("Photo set", { exact: true }).waitFor();
    await page.getByText("Orthodontics, Startup, Harbor City", { exact: true }).waitFor();
    const proposal = page.getByRole("listitem", { name: lesson.title });
    await proposal.getByRole("button", { name: "Approve", exact: true }).click();
    await proposal.getByText("Approved.", { exact: true }).waitFor();
    assert.equal(engine.writes[0]?.path, `/api/engine/knowledge/${lesson.item_id}/1/decision`);
    assert.deepEqual(
      { ...engine.writes[0]?.body, idempotency_key: "key" },
      { idempotency_key: "key", decision: "approve", effective_on: "2026-12-02", last_checked_on: "2026-12-02" },
    );
    assert.ok(await noOverflow(page), "no horizontal overflow");
  });
}
