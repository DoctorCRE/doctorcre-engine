import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Locator, Page } from "playwright";
import type { LeadTargetSuggestion } from "../../shared/leads.ts";
import { recordInsightExamples, recordInsightRadarHref } from "../../shared/record-insight.ts";
import { animationsSettled, chromium, quietLiveSocket } from "./browser-harness.ts";
import { answeredTurn } from "./doc-chat-fixture.ts";
import { dashboard, group, openHome, prepareHomeColumnsArtifact } from "./home-columns-fixture.ts";
import { chooseFilter, routeLeads } from "./leads-browser-fixture.ts";
import { id, lead, workspace } from "./leads-workspace-fixture.ts";

const { cases } = JSON.parse(
  await readFile(new URL("./fixtures/lead-reachability/producer.json", import.meta.url), "utf8"),
);
const { reachability } = cases.reachable;
const reason = "Example clinic permit reported this week";
const source = "https://example.test/clinic-permit";

function dailyBoard() {
  const leads = Array.from({ length: 12 }, (_, i) => lead(i + 1, { owner: i < 10 ? null : "joe" }));
  leads[0] = lead(1, {
    reachability: {
      ...reachability,
      source_inputs: { ...reachability.source_inputs, cell: "+12025550101" },
    },
  });
  const suggested_targets = leads.map(
    (row, i): LeadTargetSuggestion => ({
      lead_id: row.id,
      party_id: row.party_id,
      name: row.doctor_name,
      practice_name: null,
      specialty: row.specialty,
      city: row.city,
      market: null,
      stage: row.stage,
      stage_label: "New",
      owner: row.owner,
      reason_kind: "territory_radar_signal",
      reason_summary: i ? "Example reason to call" : reason,
      radar_signal: {
        item_id: id(90),
        title: "Example clinic permit",
        category: "medical",
        corridor: "Example corridor",
        source_url: i ? "http://example.test/unsafe-source" : source,
        published_at: null,
      },
    }),
  );
  return { ...workspace(), leads, suggested_targets };
}

for (const width of [1440, 1280, 700, 390]) {
  test(`Call list opens at ${width}px and fits with the lead reader open`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    await routeLeads(page, { getBoard: dailyBoard });
    await page.goto("http://localhost/leads");
    const phone = width <= 760;
    const filter = page.getByRole("button", { name: "Filter", exact: true });
    if (phone) await filter.click();
    const layout = page.getByRole("group", { name: "Layout" });
    const board = layout.getByRole("button", { name: "Board", exact: true, includeHidden: true });
    const list = layout.getByRole("button", { name: "List", exact: true });
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (phone) {
      await expect(board).toBeHidden();
      await expect(list).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("#leadBoard")).toHaveAttribute("data-view", "list");
      assert.equal(await overflow(), 0);
    } else {
      await expect(board).toBeVisible();
      await expect(board).toHaveAttribute("aria-pressed", "true");
    }
    const calls = page.locator('#leadView [data-lead-view="calls"]');
    await calls.click();
    await expect(page).toHaveURL(/\?view=calls$/);
    await expect(calls).toHaveAttribute("aria-pressed", "true");
    const listControl = page.locator('#leadView [data-lead-view="list"]');
    await expect(listControl).toHaveAttribute("aria-pressed", "false");
    if (phone) {
      assert.equal(await overflow(), 0);
      await filter.click();
      await list.click();
      await expect(listControl).toHaveAttribute("aria-pressed", "true");
      await expect(calls).toHaveAttribute("aria-pressed", "false");
      await expect(page.locator("#leadBoard")).toHaveAttribute("data-view", "list");
      assert.equal(await overflow(), 0);
      await filter.click();
      await calls.click();
    }
    const rows = page.locator("#leadBoard .lead-call-row");
    await expect(rows).toHaveCount(10);
    await expect(page.locator("#leadCount")).toHaveText("10 leads");
    await expect(rows.first()).toContainText(reason);
    assert.equal(await overflow(), 0);
    assert.equal(await rows.evaluateAll((items) => items.every((row) => row.scrollWidth <= row.clientWidth)), true);

    await rows.first().getByRole("button", { name: "Dr. Example 1", exact: true }).click();
    const pane = page.locator("#leadDetail");
    await expect(pane).toBeVisible();
    await expect(page.locator("#detailTitle")).toHaveText("Dr. Example 1");
    await expect(rows.first().locator("[data-open]")).toHaveAttribute("aria-current", "true");
    assert.equal(await pane.evaluate((dialog) => dialog.matches(":modal")), phone);
    assert.equal(await overflow(), 0);
  });
}

test("the phone reader's contact link stays in place while the sheet opens", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    document.addEventListener("animationstart", ({ target }) => {
      if (target instanceof HTMLDialogElement && target.id === "leadDetail")
        for (const animation of target.getAnimations()) animation.pause();
    });
  });
  await routeLeads(page, { getBoard: dailyBoard });
  await page.goto("http://localhost/leads");
  await page.getByRole("button", { name: "Dr. Example 1", exact: true }).click();
  const phone = page.locator('#leadDetail a[href^="tel:"]').first();
  const [opening, open] = await phone.evaluate((link) => {
    const animations = link.closest("dialog")?.getAnimations() ?? [];
    for (const animation of animations) animation.currentTime = 0;
    const opening = link.getBoundingClientRect().top;
    for (const animation of animations) animation.finish();
    return [opening, link.getBoundingClientRect().top];
  });
  assert.equal(opening, open, "opening the sheet keeps the phone link at its final position");
});

test("Call list filters and restores the ranked queue and provides contact links", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const board = dailyBoard();
  const claims: string[] = [];
  await routeLeads(page, {
    getBoard: () => board,
    saveLead(leadId) {
      const row = board.leads.find(({ id }) => id === leadId);
      assert.ok(row);
      row.owner = "example-partner";
      claims.push(leadId);
      return Response.json({ ok: true, lead_id: leadId });
    },
  });
  await page.goto("http://localhost/leads?view=calls");
  const rows = page.locator(".lead-call-row");
  await expect(rows).toHaveCount(10);
  await chooseFilter(page, "owner", "joe");
  await expect(rows).toHaveCount(2);
  await page.locator("#leadSearch").fill("example 12");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Dr. Example 12");
  await page.locator("#leadSearch").fill("no matching practice");
  await expect(page.getByText("No leads to call match these filters.")).toBeVisible();
  await page.getByRole("button", { name: "Reset filters" }).click();
  await expect(rows).toHaveCount(10);

  const first = rows.first();
  await expect(first.getByRole("link", { name: "Source", exact: true })).toHaveAttribute("href", source);
  await expect(rows.nth(1).getByRole("link", { name: "Source", exact: true })).toHaveCount(0);
  for (const [name, scheme] of [
    ["Call", "tel:"],
    ["Email", "mailto:"],
  ] as const) {
    const link = first.getByRole("link", { name, exact: true });
    await expect(link).toHaveAttribute("href", new RegExp(`^${scheme}`));
    await link.evaluate((node) => node.addEventListener("click", (event) => event.preventDefault(), { once: true }));
    await link.click();
    await expect(page.locator("#leadDetail")).toBeHidden();
  }
  await first.getByRole("button", { name: "Claim", exact: true }).click();
  await expect(page.locator("#moveAnnouncement")).toHaveText("Lead claimed");
  assert.deepEqual(claims, [id(1)]);
  await expect(first.getByRole("button", { name: "Claim", exact: true })).toHaveCount(0);
  await expect(page.locator("#leadDetail")).toBeHidden();
});

for (const width of [1440, 390]) {
  test(`a lead not yet reached still offers one-tap Call and Email at ${width}px`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const board = dailyBoard();
    const research = cases.unknown.reachability;
    board.leads[1] = lead(2, {
      reachability: {
        ...research,
        source_inputs: { ...research.source_inputs, email: "research@example.test", phone: "+12025550102" },
      },
    });
    await routeLeads(page, { getBoard: () => board });
    await page.goto("http://localhost/leads?view=calls");
    const row = page.locator(".lead-call-row").nth(1);
    const call = row.getByRole("link", { name: "Call", exact: true });
    const email = row.getByRole("link", { name: "Email", exact: true });
    await expect(call).toHaveAttribute("href", "tel:+12025550102");
    await expect(email).toHaveAttribute("href", "mailto:research@example.test");
    await expect(page.locator(".lead-call-row").nth(2).getByRole("link", { name: "Call", exact: true })).toHaveCount(0);
    if (width === 390)
      for (const link of [call, email]) {
        const box = await link.boundingBox();
        assert.ok(box && box.height >= 44, "a contact link is a 44px touch target on a phone");
      }
  });
}

test("Draft opener opens Ask Doc and sends the lead's exact evidence on one click in live mode", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const board = dailyBoard();
  await routeLeads(page, { getBoard: () => board, engineSignIn: true, actor: "joe" });
  await page.route("**/api/engine/doc/conversations", (route) =>
    route.fulfill({ json: { conversations: [], next_before: null } }),
  );
  const turns = /\/api\/engine\/doc\/turns\?/;
  const accept = Promise.withResolvers<void>();
  await page.route(turns, async (route) => {
    await accept.promise;
    const { question, context, idempotency_key } = route.request().postDataJSON();
    await route.fulfill({
      json: {
        conversation_id: id(200),
        turn: {
          ...answeredTurn,
          question,
          context,
          idempotency_key,
          answer: { ...answeredTurn.answer, text: "Example call opener and first email." },
        },
      },
    });
  });
  await page.goto("http://localhost/leads?mode=live&view=calls");
  const doc = page.getByRole("dialog", { name: "Ask Doc" });
  try {
    const [request] = await Promise.all([
      page.waitForRequest(turns, { timeout: 5_000 }),
      page.locator(".lead-call-row").first().getByRole("button", { name: "Draft opener" }).click(),
    ]);
    await expect(doc.getByRole("heading", { name: "Ask Doc" })).toContainText("Dr. Example 1");
    assert.equal(request.method(), "POST");
    const sent = request.postDataJSON();
    assert.deepEqual(sent.context, { kind: "lead", id: board.leads[0]?.party_id });
    assert.ok(sent.question.includes("Draft a brief call opener and a short first email for Dr. Example 1"));
    assert.ok(sent.question.includes(`Why now: ${reason}\n`));
    assert.ok(sent.question.includes(`Territory Radar source: Example clinic permit · ${source}\n`));
  } finally {
    accept.resolve();
  }
  await expect(doc.getByText("Example call opener and first email.")).toBeVisible();
  await expect(doc.getByRole("link", { name: "Open full Ask Doc" })).toHaveAttribute("href", /[?&]mode=live(?:&|$)/);
  await expect(page.locator("#leadDetail")).toBeHidden();
});

test("a read-only Call list disables writes and older workspaces offer the Board from an empty Call list", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  let board: ReturnType<typeof workspace> = dailyBoard();
  await routeLeads(page, { engineSignIn: true, readOnly: true, getBoard: () => board });
  await page.goto("http://localhost/leads?mode=live&view=calls");
  await expect(page.locator(".lead-call-row").first().getByRole("button", { name: "Claim" })).toBeDisabled();
  await expect(page.locator(".lead-call-row").first().getByRole("button", { name: "Draft opener" })).toBeDisabled();
  board = workspace();
  await page.reload();
  await expect(page.getByText("No leads to call today.")).toBeVisible();
  await page.getByRole("button", { name: "Show board" }).click();
  await expect(page).toHaveURL("http://localhost/leads?mode=live");
  await expect(page.locator("#leadBoard")).toHaveAttribute("data-view", "board");
});

prepareHomeColumnsArtifact();

const { inquiry, local_context: local, warm_reply: warmReply } = recordInsightExamples;
const longSource = `Example permits ${"longsource".repeat(24)}`;
const radarTitle = "Dental permit filed https://go.example.test/go/abc1234";
const permit = { ...local, evidence: { ...local.evidence, radar_item_title: radarTitle, source_label: longSource } };
const now = "2026-12-28T18:00:00Z";
type CallSurface = "Home" | "Leads";
type Theme = "light" | "dark";

function callFixtures() {
  const board = dailyBoard();
  const proofs = [
    permit,
    inquiry,
    { ...permit, evidence: { ...permit.evidence, source_url: "javascript:invalid()" } },
    undefined,
    permit,
    warmReply,
    { ...permit, evidence: { ...permit.evidence, source_url: "https://permits.example.test/go/tracking-canary" } },
    {
      ...permit,
      evidence: {
        ...permit.evidence,
        source_label: "Example permits https://go.example.test/go/tracking-canary",
      },
    },
  ];
  const reasons = [
    {
      reason_kind: "territory_radar_signal" as const,
      reason_summary: `Territory Radar (medical): ${radarTitle}`,
    },
    {
      reason_kind: "new_inquiry" as const,
      reason_summary: "Unseen inquiry: Lease timeline audit",
    },
    undefined,
    undefined,
    {
      reason_kind: "overdue_next_step" as const,
      reason_summary: "Next step due 2026-12-28",
    },
    {
      reason_kind: "quiet_active_lead" as const,
      reason_summary: "No recorded touch in 20 days",
    },
  ];
  const suggested_targets = board.suggested_targets.map((target, i) => ({
    ...target,
    owner: "joe",
    reason_kind: reasons[i]?.reason_kind ?? "overdue_next_step",
    reason_summary: reasons[i]?.reason_summary ?? "Next step due 2026-12-28",
    radar_signal: i === 1 ? { ...target.radar_signal, title: "Secondary Radar", source_url: source } : null,
    insight: proofs[i],
    raw_payload: "raw-canary",
    mailbox_body: "mailbox-canary",
  }));
  const leads = board.leads.map((row, i) => ({
    ...row,
    owner: "joe",
    insight_source_id: proofs[i]?.source_id,
    reachability: {
      ...reachability,
      source_inputs: { ...reachability.source_inputs, email: `lead${i}@example.test`, cell: `+120255501${10 + i}` },
    },
  }));
  const items = suggested_targets.map((target, i) => ({
    ...target,
    market_name: null,
    state: "FL",
    phone: `+120255501${10 + i}`,
    email: `lead${i}@example.test`,
    owner_slug: "joe",
    href: `/leads?view=calls&lead=${target.lead_id}`,
  }));
  return { board: { ...board, leads, suggested_targets }, list: { schema_version: "lead-call-list.v1", items } };
}

async function openCalls(
  t: TestContext,
  cleanup: AsyncDisposableStack,
  surface: CallSurface,
  width: number,
  theme: Theme,
  readOnly: boolean,
) {
  const { board, list } = callFixtures();
  const height = width === 390 ? 844 : 900;
  const errors: string[] = [];
  const requests: string[] = [];
  async function monitor(page: Page) {
    await quietLiveSocket(page);
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(`${message.text()} ${message.location().url}`);
    });
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => requests.push(`${request.method()} ${request.url()}`));
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
  }
  if (surface === "Home") {
    const home = { ...dashboard, reminders: group([]), inbox: group([]), waiting: group([]) };
    const page = await openHome(t, width, height, [], [], home, {
      theme,
      now,
      configure: async (page) => {
        cleanup.defer(() => page.close());
        await monitor(page);
        await page.route("**/auth/session", (route) =>
          route.fulfill({
            headers: { "x-doctorcre-partner-sign-in": "engine" },
            json: { actor: { slug: "joe" }, csrf_token: "synthetic", read_only: readOnly },
          }),
        );
        await page.route("**/api/engine/leads/call-list", (route) => route.fulfill({ json: list }));
      },
    });
    await page.getByRole("button", { name: "Leads 10", exact: true }).click();
    return { page, rows: page.locator(".home-call-row"), errors, requests };
  }
  const browser = await chromium.launch();
  cleanup.defer(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height },
    timezoneId: "America/Chicago",
    hasTouch: width <= 728,
  });
  await page.clock.setFixedTime(new Date(now));
  await monitor(page);
  await page.addInitScript(
    (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
    theme,
  );
  await routeLeads(page, { engineSignIn: true, readOnly, actor: "joe", getBoard: () => board });
  await page.route("**/api/engine/home/inbox*", (route) => route.fulfill({ json: { inquiry_count: 0 } }));
  await page.goto("http://localhost/leads?mode=live&view=calls");
  return { page, rows: page.locator(".lead-call-row"), errors, requests };
}

async function touchSize(target: Locator) {
  const box = await target.boundingBox();
  assert.ok(box && box.width >= 44 && box.height >= 44, JSON.stringify(box));
}

const evidence = (row: Locator) => row.getByText("Evidence", { exact: true });
async function visitSource(row: Locator) {
  const page = row.page();
  await evidence(row).click();
  const url = permit.evidence.source_url;
  const link = row.locator(`a[href="${url}"]`);
  const fixture = { contentType: "text/html", body: "<title>Example permit</title>" };
  await page.context().route(url, (route) => route.fulfill(fixture));
  await page.route(url, (route) => route.fulfill(fixture));
  await link.scrollIntoViewIfNeeded();
  await animationsSettled(page);
  const selection = page.url();
  const position = () => link.evaluate((node) => Math.round(node.getBoundingClientRect().top));
  const before = await position();
  if ((await link.getAttribute("target")) === "_blank") {
    const [opened] = await Promise.all([page.context().waitForEvent("page"), link.click()]);
    await expect(opened).toHaveTitle("Example permit");
    await opened.close();
  } else {
    await link.click();
    await expect(page).toHaveTitle("Example permit");
    await page.goBack();
  }
  await expect(page).toHaveURL(selection);
  await expect(link).toBeVisible();
  await expect.poll(position).toBe(before);
}

async function inspectWinner(row: Locator, winner: typeof permit | typeof inquiry, requests: string[]) {
  const page = row.page();
  const phone = (page.viewportSize()?.width ?? 0) <= 728;
  await expect(
    row.getByText(winner.kind === "local_context" ? "Dental permit filed ·" : winner.headline, { exact: false }),
  ).toBeVisible();
  await expect(row).not.toContainText("Local context · ");
  await expect(row.getByText(winner.opener_prompt, { exact: false })).toBeVisible();
  await expect(row).toContainText(
    winner.kind === "inquiry" ? /Dec(?:ember)? 23|12[/-]23/ : /Dec(?:ember)? 27|12[/-]27/,
  );
  const toggle = evidence(row);
  await expect(toggle).toHaveCount(1);
  await toggle.scrollIntoViewIfNeeded();
  await animationsSettled(page);
  if (phone) await touchSize(toggle);
  const start = requests.length;
  const panel = toggle.locator("..");
  await expect(panel).toHaveJSProperty("open", false);
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(panel).toHaveJSProperty("open", true);
  await expect(panel).not.toContainText(winner.source_id);
  await expect(panel).toContainText(winner.link_reason);
  if (winner.kind === "local_context") {
    const original = panel.locator(`a[href="${winner.evidence.source_url}"]`);
    const signals = panel.locator(`a[href="${recordInsightRadarHref(winner.evidence)}"]`);
    for (const link of [original, signals]) {
      await expect(link).toBeVisible();
      if (phone) await touchSize(link);
    }
    await expect(original).toContainText(longSource);
    assert.ok(
      await original.evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const lines = [...range.getClientRects()];
        return (
          lines.length > 1 &&
          lines.every((line) => line.left >= 0 && line.right <= innerWidth + 1) &&
          (!node.clientHeight || node.scrollHeight <= node.clientHeight + 1)
        );
      }),
    );
  } else {
    await expect(panel).toContainText(/Whole post\s*·\s*12 reactions/i);
    await expect(panel).toContainText(/paid/i);
    await expect(panel).toContainText(/Facebook/i);
  }
  await animationsSettled(page);
  assert.ok(
    await row.evaluate(
      (node) =>
        document.documentElement.scrollWidth <= innerWidth &&
        [node, ...node.querySelectorAll("*")].every((el) => !el.clientWidth || el.scrollWidth <= el.clientWidth + 1),
    ),
  );
  await page.keyboard.press("Space");
  await expect(toggle).toBeFocused();
  await expect(panel).toHaveJSProperty("open", false);
  await animationsSettled(page);
  assert.deepEqual(requests.slice(start), []);
}

for (const surface of ["Leads", "Home"] as const) {
  for (const width of [1440, 728, 390]) {
    for (const theme of ["light", "dark"] as const) {
      test(`S06/S10 ${surface} read-only call evidence at ${width}px ${theme}`, async (t) => {
        await using cleanup = new AsyncDisposableStack();
        const { page, rows, errors, requests } = await openCalls(t, cleanup, surface, width, theme, true);
        await expect(rows).toHaveCount(10);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        for (const row of [rows.nth(2), rows.nth(3), rows.nth(6), rows.nth(7)]) {
          await expect(row).toContainText("Next step due");
          await expect(evidence(row)).toHaveCount(0);
          await expect(row).not.toContainText(permit.headline);
          await expect(row.locator('a[href*="/go/"]')).toHaveCount(0);
        }
        await expect(rows.first().getByRole("button", { name: "Draft opener" })).toBeDisabled();
        await animationsSettled(page);
        assert.deepEqual(errors, []);
        await inspectWinner(rows.first(), permit, requests);
        await inspectWinner(rows.nth(1), inquiry, requests);
        assert.deepEqual(
          requests.filter((request) => /^(POST|PUT|DELETE|PATCH) .*\/api\/engine\//.test(request)),
          [],
        );
        await visitSource(rows.first());
        assert.deepEqual(errors, []);
      });
    }
  }
  for (const [index, winner, expectedReason] of [
    [0, permit, `${permit.headline} · ${permit.event_date}`],
    [1, inquiry, "Unseen inquiry: Lease timeline audit"],
  ] as const) {
    test(`S06 ${surface} Draft opener gives private Doc only the eligible ${winner.kind} fact`, async (t) => {
      await using cleanup = new AsyncDisposableStack();
      const { page, rows } = await openCalls(t, cleanup, surface, 1440, "light", false);
      const turns = /\/api\/engine\/doc\/turns\?/;
      await page.route("**/api/engine/doc/conversations", (route) =>
        route.fulfill({ json: { conversations: [], next_before: null } }),
      );
      await page.route(turns, (route) => route.fulfill({ json: { conversation_id: id(200), turn: answeredTurn } }));
      const [request] = await Promise.all([
        page.waitForRequest(turns),
        rows.nth(index).getByRole("button", { name: "Draft opener" }).click(),
      ]);
      const input = request.postDataJSON();
      assert.equal(request.method(), "POST");
      assert.deepEqual(input.context, { kind: "lead", id: id(101 + index) });
      const question: string = input.question;
      assert.ok(question.includes(`Why now: ${expectedReason}\n`), question);
      for (const field of [winner.headline, winner.source_id, winner.opener_prompt]) {
        assert.ok(question.includes(field), question);
      }
      assert.match(question, winner.kind === "inquiry" ? /2026-12-23|Dec(?:ember)? 23/ : /2026-12-27|Dec(?:ember)? 27/);
      if (winner.kind === "local_context") {
        assert.ok(question.includes(permit.evidence.source_url));
        assert.ok(!question.includes(longSource), question);
        assert.ok(!question.includes(radarTitle), question);
        assert.doesNotMatch(JSON.stringify(input), /abc1234|go\.example\.test|\/go\/|Territory Radar \(medical\)/i);
      } else
        assert.doesNotMatch(
          JSON.stringify(input),
          /Secondary Radar|clinic-permit|permits\.example|local context|000000000005/i,
        );
      assert.doesNotMatch(
        JSON.stringify(input),
        /whole.post|reactions|comments|tracking-canary|raw-canary|mailbox-canary|window_days|measured_on|2026-12-22|000000000006/i,
      );
    });
  }
  for (const [label, index, expectedReason] of [
    ["due-step with secondary local context", 4, "Next step due 2026-12-28"],
    ["warm reply without opener prompt", 5, "No recorded touch in 20 days"],
    ["tracking /go/ source_name rejected", 7, "Next step due 2026-12-28"],
  ] as const) {
    test(`S06 ${surface} Draft opener preserves call reason and omits secondary Radar for ${label}`, async (t) => {
      await using cleanup = new AsyncDisposableStack();
      const { page, rows } = await openCalls(t, cleanup, surface, 1440, "light", false);
      const turns = /\/api\/engine\/doc\/turns\?/;
      await page.route("**/api/engine/doc/conversations", (route) =>
        route.fulfill({ json: { conversations: [], next_before: null } }),
      );
      await page.route(turns, (route) => route.fulfill({ json: { conversation_id: id(200), turn: answeredTurn } }));
      if (index === 4) await expect(evidence(rows.nth(index))).toHaveCount(1);
      const [request] = await Promise.all([
        page.waitForRequest(turns),
        rows.nth(index).getByRole("button", { name: "Draft opener" }).click(),
      ]);
      const input = request.postDataJSON();
      assert.equal(request.method(), "POST");
      assert.deepEqual(input.context, { kind: "lead", id: id(101 + index) });
      const question: string = input.question;
      assert.ok(question.includes(`Why now: ${expectedReason}\n`), question);
      assert.doesNotMatch(
        JSON.stringify(input),
        /Local context|00000000-0000-4000-8000-000000000005|permits\.example|Would this area fit|tracking-canary|longsource/i,
      );
    });
  }
}
