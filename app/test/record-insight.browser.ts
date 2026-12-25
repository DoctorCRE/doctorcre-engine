import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import type { Locator, Page } from "playwright";
import type { LeadProfileV2 } from "../../shared/lead-management-wire.ts";
import type { OpportunityPractice } from "../../shared/opportunities.ts";
import { recordInsightExamples } from "../../shared/record-insight.ts";
import { animationsSettled, chromium, quietLiveSocket } from "./browser-harness.ts";
import { ownedServer } from "./fixture-probe.ts";
import { routeLeads } from "./leads-browser-fixture.ts";
import { detail, lead, workspace } from "./leads-workspace-fixture.ts";

const { inquiry, public_research: registry } = recordInsightExamples;
const longLabel = `Example registry ${"longsource".repeat(26)}`;
const longSource = { ...registry, evidence: { ...registry.evidence, source_label: longLabel } };
const malformed = {
  ...inquiry,
  evidence: {
    ...inquiry.evidence,
    post: {
      ...inquiry.evidence.post,
      whole_post_metrics: { window_days: 7, reactions: -1, measured_on: "2026-12-22" },
    },
  },
};
const selected = lead(1, { stage: "opportunity", owner: "example-partner" });
const neighbor = lead(2, { stage: "opportunity", owner: "example-partner" });
const board = () => ({ ...workspace(), leads: [selected, neighbor] });
type Surface = "pane" | "profile";

async function routeProfile(page: Page, proof: () => unknown) {
  await page.route("**/auth/session", (r) =>
    r.fulfill({ json: { actor: { slug: "example-partner" }, csrf_token: "synthetic", read_only: true } }),
  );
  await page.route("**/api/engine/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    const row = path.endsWith(neighbor.party_id) ? neighbor : selected;
    const party = row.party_id;
    const name = row.doctor_name;
    if (path === `/api/engine/lead-management/profile/${party}`) {
      const profile: LeadProfileV2 = {
        schema_version: "lead-profile.v2",
        id: party,
        party_id: party,
        candidate_id: null,
        name,
        practice_name: name,
        play_category: "lease_renewal",
        vertical: "dental",
        county: null,
        city: row.city,
        state: "FL",
        license: null,
        npi: null,
        specialty: "Dental",
        estimated_lease_on: null,
        lease_estimate_source: null,
        action_channel: "email",
        emails: [],
        phones: [],
        address: null,
        do_not_contact: false,
        provenance: { source: null, first_seen_at: null, promotion: null, signals: [] },
        territory_radar: [],
        timeline: [],
        enrolled_by: null,
      };
      return r.fulfill({ json: profile });
    }
    if (path === `/api/engine/opportunities/profile/${party}`) {
      const practice: OpportunityPractice = {
        id: party,
        name,
        href: `/leads/${party}`,
        city: row.city,
        county: null,
        specialty: "Dental",
        timing: { band: "unknown", window: null, evidence: [] },
        contact: "reachable",
        changes: [],
        review: null,
        suggestion: null,
        research: [],
      };
      return r.fulfill({
        json: {
          practice,
          warm_paths: [],
          referral_gaps: [],
          review_sources: [],
          outreach_restriction: null,
          brief: { name, why_now: "Review lease timing", support: [], unknowns: [], next_step: "Verify timing" },
          insight: row === selected ? proof() : undefined,
        },
      });
    }
    return r.fulfill({ json: { deals: [] } });
  });
}

async function routePane(page: Page, proof: () => unknown) {
  await routeLeads(page, {
    readOnly: true,
    getBoard: board,
    getDetail: async (row) => ({ ...detail(row), insight: row?.id === selected.id ? await proof() : undefined }),
    onVisitRequest: () => Response.json({ baseline: false, unseen_count: 0, changes: [] }),
  });
  await page.route("**/api/engine/home/inbox*", (r) => r.fulfill({ json: { inquiry_count: 0 } }));
}

function monitor(page: Page) {
  const errors: string[] = [];
  const requests: string[] = [];
  const mutations: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    requests.push(path);
    if (request.method() === "GET" || request.method() === "HEAD") return;
    if (path === "/mcp") {
      const name = request.postDataJSON()?.params?.name;
      if (["lead-board", "quiet-follow-ups", "reasons-to-reach-out"].includes(name)) return;
      mutations.push(name ?? path);
    } else mutations.push(path);
  });
  return { errors, requests, mutations };
}

async function open(page: Page, origin: string, surface: Surface, row = selected) {
  if (surface === "pane") {
    await page.goto(`http://localhost/leads?lead=${row.id}`);
    const pane = page.locator("#leadDetail");
    await expect(pane.getByRole("heading", { name: row.doctor_name })).toBeVisible();
    await expect(pane).toContainText("Planning a dental relocation");
    // Settle the lazy location read before measuring requests from Evidence.
    const location = pane.locator(".lead-location-body");
    await location.scrollIntoViewIfNeeded();
    await expect(location.locator("p")).toBeVisible();
    return pane;
  }
  await page.goto(`${origin}/leads/${row.party_id}?mode=live`);
  const profile = page.locator(".lead-opportunity");
  await profile.getByText("Opportunity", { exact: true }).click();
  await expect(profile.getByRole("heading", { name: "Timing evidence and changes" })).toBeVisible();
  return profile;
}

const evidence = (host: Locator) => host.locator("details > summary").filter({ hasText: /^\s*Evidence\s*$/ });
async function noInsight(host: Locator) {
  await expect(evidence(host)).toHaveCount(0);
  await expect(host).not.toContainText(inquiry.headline);
  await expect(host).not.toContainText(inquiry.opener_prompt);
}

async function inspect(page: Page, host: Locator, requests: string[], winner: typeof inquiry | typeof longSource) {
  await expect(host.getByText(winner.headline, { exact: false })).toBeVisible();
  const summary = evidence(host);
  await expect(summary).toHaveCount(1);
  await expect(summary).toBeVisible();
  const panel = summary.locator("..");
  await expect(panel).toHaveJSProperty("open", false);
  await summary.scrollIntoViewIfNeeded();
  await animationsSettled(page);
  const box = await summary.boundingBox();
  const phone = (page.viewportSize()?.width ?? 0) <= 728;
  if (phone) assert.ok(box && box.width >= 44 && box.height >= 44, JSON.stringify(box));
  const start = requests.length;
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(panel).toHaveJSProperty("open", true);
  await expect(panel).toContainText(winner.link_reason);
  await expect(panel).toContainText(winner.source_id);
  if (winner.kind === "inquiry") {
    await expect(host.getByText(inquiry.opener_prompt, { exact: false })).toBeVisible();
    await expect(panel).toContainText(/Whole post\s*·\s*12 reactions/i);
    await expect(panel).toContainText(/Facebook/i);
    await expect(panel).toContainText(/paid/i);
    await expect(panel).toContainText(/(?:7|seven)[\s‑-]day/i);
    await expect(panel).toContainText(/Dec(?:ember)? 22|12[/-]22/);
  } else {
    const link = panel.locator(`a[href="${registry.evidence.source_url}"]`);
    await expect(link).toBeVisible();
    if (phone) {
      const target = await link.boundingBox();
      assert.ok(target && target.width >= 44 && target.height >= 44, JSON.stringify(target));
    }
    await expect(panel).toContainText(longLabel);
    const source = panel.getByText(longLabel, { exact: false }).first();
    assert.ok(
      await source.evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const lines = [...range.getClientRects()];
        return (
          new Set(lines.map((rect) => rect.top)).size > 1 &&
          lines.every((rect) => rect.left >= 0 && rect.right <= innerWidth + 1) &&
          (!node.clientHeight || node.scrollHeight <= node.clientHeight + 1)
        );
      }),
    );
  }
  await animationsSettled(page);
  assert.equal(
    await panel.evaluate(
      (node) =>
        document.documentElement.scrollWidth <= innerWidth &&
        [node, ...node.querySelectorAll("*")].every((el) => !el.clientWidth || el.scrollWidth <= el.clientWidth + 1),
    ),
    true,
  );
  await page.keyboard.press("Space");
  await expect(panel).toHaveJSProperty("open", false);
  await expect(summary).toBeFocused();
  await animationsSettled(page);
  assert.deepEqual(requests.slice(start), []);
}

async function returnFromSource(page: Page, host: Locator) {
  const summary = evidence(host);
  await summary.click();
  const url = registry.evidence.source_url;
  const link = host.locator(`a[href="${url}"]`);
  await link.scrollIntoViewIfNeeded();
  await animationsSettled(page);
  const selection = page.url();
  const position = () => link.evaluate((node) => Math.round(node.getBoundingClientRect().top));
  const before = await position();
  const document = { contentType: "text/html", body: "<title>Example registry</title>" };
  await page.context().route(url, (route) => route.fulfill(document));
  await page.route(url, (route) => route.fulfill(document));
  if ((await link.getAttribute("target")) === "_blank") {
    const [source] = await Promise.all([page.context().waitForEvent("page"), link.click()]);
    await expect(source).toHaveTitle("Example registry");
    await source.close();
  } else {
    await link.click();
    await expect(page).toHaveTitle("Example registry");
    await page.goBack();
  }
  await expect(page).toHaveURL(selection);
  await expect(link).toBeVisible();
  await expect.poll(position).toBe(before);
}

test("record evidence on the reading pane and Opportunity profile", async (t) => {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const server = await ownedServer();
  cleanup.defer(() => server.stop());
  const browser = await chromium.launch();
  cleanup.defer(() => browser.close());
  for (const width of [1440, 728, 390]) {
    for (const theme of ["light", "dark"] as const) {
      for (const surface of ["pane", "profile"] as const) {
        await t.test(`${surface} ${width}px ${theme}`, async (t) => {
          const page = await browser.newPage({
            viewport: { width, height: width === 390 ? 844 : 900 },
            colorScheme: theme,
            hasTouch: width <= 728,
            reducedMotion: "reduce",
            timezoneId: "America/Chicago",
          });
          t.after(() => page.close());
          const { errors, requests, mutations } = monitor(page);
          await quietLiveSocket(page);
          await page.addInitScript(
            (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
            theme,
          );
          let proof: unknown;
          if (surface === "profile") await routeProfile(page, () => proof);
          else await routePane(page, () => proof);
          const show = (row = selected) => open(page, server.url, surface, row);
          await noInsight(await show());
          proof = malformed;
          await noInsight(await show());
          proof = inquiry;
          await noInsight(await show(neighbor));
          assert.deepEqual(errors, []);
          assert.deepEqual(mutations, []);
          const host = await show();
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
          await inspect(page, host, requests, inquiry);
          proof = longSource;
          const research = await show();
          await inspect(page, research, requests, longSource);
          await returnFromSource(page, research);
          assert.deepEqual(errors, []);
          assert.deepEqual(mutations, []);
        });
      }
    }
  }
});

test("S10 a late detail response cannot put the first lead’s evidence on the second", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const { errors, mutations } = monitor(page);
  await quietLiveSocket(page);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await routePane(page, async () => {
    started.resolve();
    await release.promise;
    return inquiry;
  });
  // Model an in-flight read whose transport cannot be cancelled.
  await page.addInitScript(() => {
    const send = window.fetch.bind(window);
    window.fetch = (input, init) => send(input, { ...init, signal: null });
  });
  await page.goto("http://localhost/leads");
  const select = (name: string) => page.locator("#leadBoard").getByRole("button", { name, exact: true }).click();
  const pane = page.locator("#leadDetail");
  try {
    await select(selected.doctor_name);
    await started.promise;
    await select(neighbor.doctor_name);
    await expect(page.locator("#detailTitle")).toHaveText(neighbor.doctor_name);
    await expect(pane).toContainText("Planning a dental relocation");
    const returned = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/mcp" &&
        response.request().postDataJSON()?.params?.arguments?.lead_id === selected.id,
    );
    release.resolve();
    const response = await returned;
    assert.match(await response.text(), new RegExp(inquiry.source_id));
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    await expect(page.locator("#detailTitle")).toHaveText(neighbor.doctor_name);
    await noInsight(pane);
    assert.deepEqual(errors, []);
    assert.deepEqual(mutations, []);
  } finally {
    release.resolve();
  }
});

test("confirming Mark DNC while Opportunity is open removes insight and opener immediately", async (t) => {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const server = await ownedServer();
  cleanup.defer(() => server.stop());
  const browser = await chromium.launch();
  cleanup.defer(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
    timezoneId: "America/Chicago",
  });
  const { errors } = monitor(page);
  await quietLiveSocket(page);
  let held = false;
  let opportunityLoads = 0;
  await page.route("**/auth/session", (r) =>
    r.fulfill({ json: { actor: { slug: "example-partner" }, csrf_token: "synthetic", read_only: false } }),
  );
  await page.route("**/api/engine/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    const party = selected.party_id;
    const name = selected.doctor_name;
    if (path === `/api/engine/lead-management/profile/${party}/dnc` && r.request().method() === "POST") {
      held = true;
      return r.fulfill({ json: { ok: true } });
    }
    if (path === `/api/engine/lead-management/profile/${party}`) {
      const profile: LeadProfileV2 = {
        schema_version: "lead-profile.v2",
        id: party,
        party_id: party,
        candidate_id: null,
        name,
        practice_name: name,
        play_category: "lease_renewal",
        vertical: "dental",
        county: null,
        city: selected.city,
        state: "FL",
        license: null,
        npi: null,
        specialty: "Dental",
        estimated_lease_on: null,
        lease_estimate_source: null,
        action_channel: "email",
        emails: [],
        phones: [],
        address: null,
        do_not_contact: held,
        provenance: { source: null, first_seen_at: null, promotion: null, signals: [] },
        territory_radar: [],
        timeline: [],
        enrolled_by: null,
      };
      return r.fulfill({ json: profile });
    }
    if (path === `/api/engine/opportunities/profile/${party}`) {
      opportunityLoads++;
      const practice: OpportunityPractice = {
        id: party,
        name,
        href: `/leads/${party}`,
        city: selected.city,
        county: null,
        specialty: "Dental",
        timing: { band: "unknown", window: null, evidence: [] },
        contact: "reachable",
        changes: [],
        review: null,
        suggestion: null,
        research: [],
      };
      return r.fulfill({
        json: {
          practice,
          warm_paths: [],
          referral_gaps: [],
          review_sources: [],
          outreach_restriction: null,
          brief: { name, why_now: "Review lease timing", support: [], unknowns: [], next_step: "Verify timing" },
          insight: inquiry,
        },
      });
    }
    return r.fulfill({ json: { deals: [] } });
  });

  const host = await open(page, server.url, "profile");
  await expect(host.getByText(inquiry.headline, { exact: false })).toBeVisible();
  await expect(host.getByText(inquiry.opener_prompt, { exact: false })).toBeVisible();
  assert.equal(opportunityLoads, 1);

  await page.getByRole("button", { name: "Mark DNC" }).click();
  await page.getByLabel("Reason").fill("Requested no further contact");
  await page.getByRole("button", { name: "Confirm" }).click();

  await expect(page.getByText("Do not contact")).toBeVisible();
  await expect(host.getByText("Research only.")).toBeVisible();
  await noInsight(host);
  assert.equal(opportunityLoads, 1);
  assert.deepEqual(errors, []);
});

test("whole-post metrics with different measurement dates show each metric's own date on both surfaces", async (t) => {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const server = await ownedServer();
  cleanup.defer(() => server.stop());
  const browser = await chromium.launch();
  cleanup.defer(() => browser.close());
  const splitDatesInsight = {
    ...inquiry,
    evidence: {
      ...inquiry.evidence,
      post: {
        ...inquiry.evidence.post,
        whole_post_metrics: {
          measured_on: "2026-12-22",
          window_days: 7 as const,
          reactions: 12,
          reactions_measured_on: "2026-12-22",
          comments: 3,
          comments_measured_on: "2026-12-20",
        },
      },
    },
  };
  for (const surface of ["pane", "profile"] as const) {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      reducedMotion: "reduce",
      timezoneId: "America/Chicago",
    });
    t.after(() => page.close());
    const { errors, mutations } = monitor(page);
    await quietLiveSocket(page);
    if (surface === "profile") await routeProfile(page, () => splitDatesInsight);
    else await routePane(page, () => splitDatesInsight);
    const host = await open(page, server.url, surface);
    const summary = evidence(host);
    await summary.click();
    const panel = summary.locator("..");
    await expect(panel).toContainText(
      "Whole post · 12 reactions (measured Dec 22) · 3 comments (measured Dec 20) · 7-day window",
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(mutations, []);
  }
});
