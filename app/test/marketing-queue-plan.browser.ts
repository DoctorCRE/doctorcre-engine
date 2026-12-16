import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { marketingBrief, marketingPaths, marketingQueue, marketingSyncs } from "../tests/fixtures/marketing-spatial.ts";
import { chromium } from "./browser-harness.mjs";

test("only a social plan draft can queue for approval and refresh the week", async (t) => {
  const planUrl = `${marketingPaths.queue}/plan`;
  const [account] = marketingQueue.accounts;
  const [examplePost] = marketingQueue.posts;
  assert.ok(account && examplePost);
  const draft = {
    audience: "Practice owners approaching renewal",
    angle: "Check your renewal dates early",
    format: "post",
    voice: "Joe",
    approval_mode: "explicit_required",
    recipient_scope: "public",
    social_account_id: account.id,
    claim: "Find the notice deadline.",
    offer: { label: "Read the guide", copy: "Bring the lease to your next review." },
    body: "Check your renewal dates early. Find the notice deadline.",
    sources: [{ title: "Example renewal guide", url: "https://records.example.test/renewal" }],
  };
  const queued = {
    ...examplePost,
    status: "drafted",
    published_at: null,
    approval_mode: "explicit_required",
    approval_reasons: ["quality_warning"],
    approved_latest: false,
    format: "text",
    media: [],
    text: { version: 1, body: draft.body },
  };
  const payloads = new Map<string, object>(
    Object.entries({
      "/auth/session": { actor: { slug: "joe" }, csrf_token: "synthetic" },
      [marketingPaths.queue]: { ...marketingQueue, posts: [] },
      [marketingPaths.week]: marketingBrief,
      [marketingPaths.syncs]: marketingSyncs,
      "/api/engine/marketing/accounts": { accounts: [] },
      [planUrl]: {
        week_start: marketingQueue.week_start,
        company_voice_available: true,
        deferred_client_stories: 0,
        drafts: [
          draft,
          {
            ...draft,
            audience: "Event organizers",
            format: "speaking_outreach",
            recipient_scope: "event_organizer",
            social_account_id: null,
          },
          {
            ...draft,
            audience: "Opted-in practice owners",
            format: "reader_brief",
            recipient_scope: "opted_in",
            social_account_id: null,
          },
          { ...draft, audience: "Practice owners without an account", social_account_id: null },
        ],
      },
    }),
  );
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(undefined, fileURLToPath(new URL("../", import.meta.url))),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: { fetch: async () => new Response() },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(new Date("2026-12-02T15:00:00Z"));
  await page.addInitScript(() => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } }));
  });
  await page.route("https://**", (route) => route.abort());
  let planReads = 0;
  let planSaves = 0;
  await page.route("**/*", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === planUrl && request.method() === "POST") {
      const { idempotency_key, week, draft: sent } = request.postDataJSON();
      assert.match(idempotency_key, /^[0-9a-f-]{36}$/i);
      assert.equal(week, marketingQueue.week_start);
      assert.equal(request.headers()["x-carr-csrf"], "synthetic");
      const { audience, angle, format, social_account_id, body, sources } = draft;
      assert.deepEqual(sent, { audience, angle, format, social_account_id, body, sources });
      planSaves++;
      if (planSaves === 1) return route.fulfill({ status: 422, json: { error: "identifier_found" } });
      if (planSaves > 2) return route.fulfill({ status: 409, json: { error: "post_exists" } });
      payloads.set(marketingPaths.queue, { ...marketingQueue, posts: [queued] });
      return route.fulfill({ status: 201, json: { post_id: queued.id } });
    }
    if (path === planUrl) planReads++;
    const body = payloads.get(path);
    return body ? route.fulfill({ json: body }) : route.fallback();
  });

  const response = await page.goto(`${server.origin}/marketing?mode=live&view=list`);
  assert.equal(response?.status(), 200);
  const summary = page.locator("summary").filter({ hasText: "Weekly content plan" });
  await summary.waitFor();
  assert.equal(planReads, 0);
  assert.equal(await page.getByText("The marketing queue is unavailable.").count(), 0);
  await summary.tap();
  const voice = page.getByRole("combobox", { name: "Voice" });
  await voice.waitFor();

  const summaryHeight = (await summary.boundingBox())?.height;
  const voiceHeight = (await voice.boundingBox())?.height;
  t.diagnostic(`390px viewport: summary ${summaryHeight}px, voice ${voiceHeight}px`);
  assert.ok(summaryHeight !== undefined && summaryHeight >= 44, "weekly plan summary is at least 44px tall");
  assert.ok(voiceHeight !== undefined && voiceHeight >= 44, "voice select is at least 44px tall");
  assert.equal(planReads, 1);
  const buttons = page.getByRole("button", { name: "Queue this" });
  await buttons.first().waitFor();
  assert.equal(await buttons.count(), 1);
  assert.equal(await page.getByRole("button", { name: "Revise in Ask Doc" }).count(), 4);
  assert.ok(((await buttons.boundingBox())?.height ?? 0) >= 44);

  await buttons.tap();
  await page.getByText("This draft contains a private identifier. Revise it in Ask Doc before queuing.").waitFor();
  await buttons.tap();
  await page.getByText("Queued for approval", { exact: true }).waitFor();
  const tile = page.locator(`[data-post-card="${queued.id}"]`);
  await tile.getByText("Needs approval", { exact: true }).waitFor();
  assert.ok((await tile.textContent())?.includes(draft.angle));
  await buttons.tap();
  await page.getByText("This draft is already queued.", { exact: true }).waitFor();
  assert.equal(await tile.count(), 1);
});
