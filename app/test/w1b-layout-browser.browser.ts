import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import type { Page } from "playwright";
import { uiAssets } from "../scripts/ui-bundle.ts";
import { animationsSettled, chromium, returnToTab, WAIT_MS, waitForAsync } from "./browser-harness.ts";
import { detail, emptyQuietFollowUps, id, workspace } from "./leads-workspace-fixture.ts";
import { required } from "./test-values.ts";

type FixtureClient = {
  getBoard(): Promise<unknown>;
  getHomeAgenda(): Promise<unknown>;
  getDeal(deal: unknown): Promise<unknown>;
  getChanges(cursor: unknown): Promise<unknown>;
};
type PipelineModule = {
  state: {
    deals: ReadonlyMap<string, { phase: string }>;
    panelDetail: { deal: { id: string } };
    client: { addDealNote(request: Record<string, unknown>): Promise<unknown>; getChanges(): Promise<unknown> };
    boardSync: {
      pollChanges(options: { force: boolean }): Promise<unknown>;
      refreshBoard(options: { reason: string }): Promise<unknown>;
    };
  };
};
type OpenOptions = {
  holdPipelineBoot?: boolean;
  width?: number;
  height?: number;
  hasTouch?: boolean;
  motion?: "no-preference" | "reduce";
  clock?: boolean;
  deniedStorage?: boolean;
  events?: unknown[];
  timezoneId?: string;
  now?: string;
};
declare const window: Window &
  typeof globalThis & {
    __pipelineBoot: Promise<void>;
    __releasePipelineBoot(): void;
    __pipelineBootHeld: boolean;
  };

const { createFixtureClient }: { createFixtureClient(options: { seedUrl: string }): Promise<FixtureClient> } =
  await import(import.meta.resolve("../src/ui/js/fixture-client.ts"));

const root = new URL("../", import.meta.url);
// The held boot bundles every page script together so the edited Deals entry shares its chunks.
let heldAssets: ReturnType<typeof uiAssets> | undefined;
const heldPipelineAssets = () =>
  (heldAssets ??= (async () => {
    const source = await readFile(new URL("src/ui/js/pipeline.ts", root), "utf8");
    const assignment = "  state.client = dealsClient(";
    assert.equal(source.split(assignment).length, 2, "held boot targets exactly one pipeline client acquisition");
    const held = source.replace(
      assignment,
      '  Reflect.set(globalThis, "__pipelineBootHeld", true);\n  await Reflect.get(globalThis, "__pipelineBoot");\n' +
        assignment,
    );
    return uiAssets((path) =>
      path === "src/ui/js/pipeline.ts" ? Promise.resolve(held) : readFile(new URL(path, root)),
    );
  })());
const contract = (await import("../src/ui/js/routes.ts")).routeContract;
async function open(
  t: TestContext,
  {
    holdPipelineBoot = false,
    width = 1440,
    height = 960,
    hasTouch = false,
    motion = "no-preference",
    clock = false,
    deniedStorage = false,
    events = [],
    timezoneId = "America/Chicago",
    now = "2026-10-01T15:00:00Z",
  }: OpenOptions = {},
) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height },
    hasTouch,
    timezoneId,
    reducedMotion: clock ? "reduce" : motion,
  });
  if (holdPipelineBoot)
    await page.addInitScript(() => {
      window.__pipelineBoot = new Promise((resolve) => {
        window.__releasePipelineBoot = resolve;
      });
    });
  if (clock) await page.clock.install({ time: new Date(now) });
  if (deniedStorage)
    await page.addInitScript(() => {
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new DOMException("Unavailable", "SecurityError");
        },
      });
    });
  const fixture = await createFixtureClient({
    seedUrl: `data:application/json;base64,${Buffer.from(await readFile(new URL("data/board-seed.json", root))).toString("base64")}`,
  });
  const errors: string[] = [],
    writes: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const liveBoard = workspace();
  await page.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== "http://localhost") return route.abort();
    // These tests exercise layout and commands. Real WebGL/map rendering has
    // its own Leads browser suite; keep this fixture at the existing map seam.
    if (url.pathname === "/js/ui-leads-territory-map.generated.js")
      return route.fulfill({
        contentType: "text/javascript",
        body: "export async function mountTerritoryMap(){return {update(){},dispose(){}}} export async function renderLeadLocation(){} export function mountTerritoryCoverage(){return {open(){},close(){},dispose(){}}}",
      });
    if (["/api/system-work/session", "/auth/session"].includes(url.pathname))
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ csrf_token: "synthetic-session", actor: { slug: "joe" } }),
      });
    if (url.pathname === "/pipeline/changes")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          events: events.slice(Number(url.searchParams.get("cursor") || 0)),
          cursor: String(events.length),
          presence: [],
          capture_sessions: [],
        }),
      });
    if (url.pathname === "/mcp") {
      const { name, arguments: args } = request.postDataJSON().params;
      let body: unknown;
      if (name === "quiet-follow-ups") body = emptyQuietFollowUps();
      else if (name === "lead-board")
        body = {
          ...liveBoard,
          ...(args.lead_id ? { detail: detail(liveBoard.leads.find((l) => l.id === args.lead_id)) } : {}),
        };
      else if (name === "update-lead") {
        writes.push(name);
        const lead = required(liveBoard.leads.find((l) => l.registry_ref === args.lead));
        Object.assign(lead, args.fields, { base_version: Number(lead.base_version) + 1 });
        body = { ok: true };
      } else if (name === "deal-room-board") body = await fixture.getBoard();
      else if (name === "read-home-agenda") body = await fixture.getHomeAgenda();
      else if (name === "get-deal-room") body = await fixture.getDeal(args.deal || args.deal_id);
      else if (name === "deal-room-changes") body = await fixture.getChanges(args.cursor);
      else {
        if (!/^(morning-brief$|read-|list-|get-|notification-|correspondence-)/.test(name)) writes.push(name);
        body = { ok: true };
      }
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ result: { content: [{ type: "text", text: JSON.stringify(body) }] } }),
      });
    }
    if (url.pathname === "/api/engine/home/today")
      return route.fulfill({
        json: {
          ok: true,
          schema_version: "home-today.v1",
          today: "2026-10-01",
          viewer: "joe",
          meetings: { state: "empty", items: [], follow_up_reviews: [] },
          reminders: { state: "empty", late: [], upcoming: [] },
        },
      });
    if (url.pathname.startsWith("/api/") || url.pathname === "/app-release")
      return route.fulfill({ contentType: "application/json", body: "{}" });
    const held = holdPipelineBoot && (await heldPipelineAssets()).get(url.pathname.slice(1));
    if (held) return route.fulfill({ contentType: "text/javascript", body: held });
    const file =
      url.pathname === "/deals" && url.searchParams.get("view") === "board"
        ? "pipeline.html"
        : url.pathname === "/" && url.searchParams.get("view") === "charts"
          ? "charts.html"
          : contract.routes[url.pathname] || url.pathname.slice(1);
    try {
      return route.fulfill({
        body: await readFile(new URL(file, root)),
        contentType: /\.m?js$/.test(file)
          ? "text/javascript"
          : file.endsWith(".css")
            ? "text/css"
            : file.endsWith(".json")
              ? "application/json"
              : "text/html",
      });
    } catch {
      return route.fulfill({ status: 404, body: "" });
    }
  });
  const goto = async (path: string, { timeout = WAIT_MS } = {}) => {
    const deadline = performance.now() + timeout;
    const remaining = () => Math.max(1, deadline - performance.now());
    try {
      await page.goto("http://localhost" + path, { timeout: remaining() });
      const ready = path === "/" ? "#homeRoot[data-home-ready]" : "#appLayout";
      await page.locator(ready).waitFor({ state: "attached", timeout: remaining() });
      if (path.startsWith("/leads"))
        await page.locator("#leadBoard [data-lead-id]").first().waitFor({ timeout: remaining() });
      if (path.startsWith("/deals?view=board"))
        await page.locator('.kanban-card[data-id="d14"]').waitFor({ timeout: remaining() });
    } catch (error) {
      try {
        await browser.close();
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], "Navigation and cleanup failed");
      }
      throw error;
    }
  };
  return { page, goto, errors, writes, close: () => browser.close() };
}
const fits = async (page: Page, label: string) =>
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, label);

test("live Deals with an enabled change feed reads it on boot and return without an idle clock", async (t) => {
  const { page, goto } = await open(t, { clock: true });
  await page.addInitScript(() => {
    const fetchOriginal = window.fetch;
    window.fetch = (input, init) => {
      if (new URL(input instanceof Request ? input.url : input, location.href).pathname === "/pipeline/changes") {
        const data = document.documentElement.dataset;
        data.feedReads = String(Number(data.feedReads ?? "0") + 1);
      }
      return fetchOriginal(input, init);
    };
  });
  const initial = page.waitForResponse("**/pipeline/changes*");
  await goto("/deals?view=board&mode=live");
  assert.equal((await initial).ok(), true);

  await page.clock.runFor(61_000);
  assert.equal(
    await page.locator("html").getAttribute("data-feed-reads"),
    "1",
    "a quiet minute does not read the change feed",
  );

  const resumed = page.waitForResponse("**/pipeline/changes*");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  assert.equal((await resumed).ok(), true);
});

test("grouped sidebar destinations, Leads filters and one remembered sidebar mode", async (t) => {
  const { page, goto, errors } = await open(t);
  const mode = () => page.locator("html").getAttribute("data-sidebar-mode");
  await goto("/leads");
  assert.equal(await page.locator("#appShellCollapse").getAttribute("aria-expanded"), "true");
  assert.deepEqual(
    await page
      .locator("#appShellNavigation a[data-app-nav-item]")
      .evaluateAll((nodes: HTMLAnchorElement[]) => nodes.map((n) => n.title)),
    [
      "Home",
      "Calendar",
      "Ask Doc",
      "Deals",
      "Leads",
      "Invoices",
      "Clients",
      "Vendors",
      "Relationships",
      "Marketing",
      "Knowledge",
      "Reports",
      "Territory Radar",
    ],
  );
  assert.equal(await page.locator("#appToolsSlot #leadSearch").count(), 1);
  assert.equal(await page.locator("footer.app-freshness #boardUpdated").count(), 1);
  await page.locator("#appShellCollapse").click();
  assert.equal(await mode(), "rail");
  await page.locator("#leadSearch").fill("Example 3");
  assert.equal(await page.locator("#leadBoard [data-lead-id]").count(), 1);
  // One sidebar mode follows every page and a reload.
  await goto("/deals?view=board");
  assert.equal(await mode(), "rail");
  await page.reload();
  assert.equal(await mode(), "rail");
  await page.locator("#appShellCollapse").click();
  await goto("/");
  assert.equal(await mode(), "expanded");
  assert.deepEqual(errors, []);
});

test("Leads drag and keyboard moves review evidence before using the same stage command", async (t) => {
  const { page, goto, writes, errors } = await open(t, { motion: "reduce" });
  await goto("/leads");
  const card = () => page.locator(`#leadBoard [data-lead-id="${id(1)}"]`);
  assert.match(required(await card().locator(".v2-card-meta").textContent()), /Unclaimed|Claim/);
  await animationsSettled(page);
  const target = page.locator('.stage-column[data-stage="engaged"] .v2-lane-heading');
  await card().scrollIntoViewIfNeeded();
  const source = required(await card().boundingBox());
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  // Start the native drag before scrolling to a stage on another grid row.
  // dragTo scrolls its target before moving, which can start dragging another card.
  await page.mouse.move(source.x + source.width / 2 + 12, source.y + source.height / 2, { steps: 4 });
  await page.locator('.lead-card[aria-grabbed="true"]').waitFor();
  await target.scrollIntoViewIfNeeded();
  const destination = required(await target.boundingBox());
  await page.mouse.move(destination.x + destination.width / 2, destination.y + destination.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.locator("#stageDialog[open] .stage-proposal").waitFor();
  assert.deepEqual(writes, []);
  assert.equal(await page.locator("#stageTitle").textContent(), "Doc · Dr. Example 1");
  await page.locator("#saveStage").click();
  await page.locator(`#leadBoard [data-stage="engaged"] [data-lead-id="${id(1)}"]`).waitFor();
  await card().locator(".lead-open").focus();
  assert.equal(
    await card()
      .locator(".lead-open")
      .evaluate((node) => node === document.activeElement),
    true,
    "keyboard move starts on the lead control",
  );
  await page.keyboard.press("Alt+ArrowRight");
  await page.locator("#stageDialog[open] .stage-proposal").waitFor();
  assert.deepEqual(writes, ["update-lead"]);
  await page.locator("#stageQuestions textarea").fill("Synthetic preference for follow-up later");
  await page.locator("#saveStage").click();
  // The next board lane after Engaged is Opportunity; Nurture lives in List.
  await page.locator(`#leadBoard [data-stage="opportunity"] [data-lead-id="${id(1)}"]`).waitFor();
  assert.deepEqual(writes, ["update-lead", "update-lead"]);
  assert.deepEqual(errors, []);
});

test("phone navigation is a bottom bar; More opens a sheet that closes by Escape with focus restored", async (t) => {
  const { page, goto, errors } = await open(t, { width: 390, motion: "reduce" });
  await goto("/leads");
  const bar = required(await page.locator(".app-phone-navigation").boundingBox());
  assert.ok(bar.y >= 850, JSON.stringify(bar));
  assert.equal(await page.locator("#appShellCollapse").isVisible(), false);
  const more = page.locator("#appPhoneMore");
  await more.click();
  assert.equal(await more.getAttribute("aria-expanded"), "true");
  const sheet = page.getByRole("dialog", { name: "More destinations" });
  assert.equal(await sheet.getByRole("link", { name: "Relationships", exact: true }).isVisible(), true);
  await fits(page, "phone More sheet");
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "hidden" });
  await page.waitForFunction(() => {
    const more = document.querySelector("#appPhoneMore");
    if (!more) throw Error("Expected #appPhoneMore");
    return more.getAttribute("aria-expanded") === "false";
  });
  assert.equal(await more.evaluate((n) => n === document.activeElement), true);
  const reduced = await page.locator("#appPhoneMoreSheet,.app-shell-flow").evaluateAll((nodes) =>
    nodes.map((n) => ({
      transition: getComputedStyle(n).transitionDuration,
      animation: getComputedStyle(n).animationName,
    })),
  );
  assert.ok(
    reduced.every((s) => s.transition.split(", ").every((d) => d === "0s") && s.animation === "none"),
    JSON.stringify(reduced),
  );
  assert.deepEqual(errors, []);
});

test("Local Deals opens a wide popup and refreshes its original note", async (t) => {
  const { page, goto, errors } = await open(t, { clock: true });
  await goto("/deals?view=board");
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    await state.client.addDealNote({
      deal: "d14",
      text: "Synthetic original. ".repeat(30),
      idempotency_key: "demo-original-long",
    });
  });
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    await state.client.addDealNote({
      deal: "d14",
      text: "Latest synthetic short update",
      idempotency_key: "demo-latest-short",
    });
  });
  await page.locator('.kanban-card[data-id="d14"]').click({ position: { x: 8, y: 8 } });
  await page.waitForFunction(() => document.querySelector(".deal-note details"));
  assert.ok(required(await page.locator("#recordPanel").boundingBox()).width >= 900);
  const original = page.locator(".deal-note").filter({ hasText: "Synthetic original." }).locator("details");
  await page.locator(".updates-history > summary").click();
  await original.locator("summary").click();
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    await state.client.addDealNote({
      deal: "d14",
      text: "A synthetic update. Original detail continues here.",
      idempotency_key: "demo-w1b-note",
    });
  });
  await page.clock.fastForward(61_000);
  await page.waitForFunction(() => document.querySelector("#panelBody")?.textContent.includes("A synthetic update."));
  assert.equal(await original.evaluate((n: HTMLDialogElement | HTMLDetailsElement) => n.open), true);
  assert.equal(await page.locator("#recordPanel").evaluate((n: HTMLElement) => !n.hidden), true);
  await page.getByRole("button", { name: "Back to deals", exact: true }).click();
  await page.locator("#recordPanel").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#recordPanel").evaluate((n: HTMLElement) => !n.hidden), false);
  assert.deepEqual(errors, []);
});

test("blocked localStorage and wide item details stay usable", async (t) => {
  const { page, goto, errors } = await open(t, { deniedStorage: true, clock: true });
  await goto("/deals");
  // Without storage the sidebar still collapses for this page.
  await page.locator("#appShellCollapse").click();
  assert.equal(await page.locator("html").getAttribute("data-sidebar-mode"), "rail");
  await page.locator('.kanban-card[data-id="d14"] .card-open').click();
  await page.waitForFunction(() => !document.querySelector<HTMLElement>("#recordPanel")?.hidden);
  assert.equal(
    await page.locator("#recordPanel").evaluate((n: HTMLElement) => {
      const container = n.parentElement;
      if (!container) throw Error("Expected the record panel container");
      const parent = getComputedStyle(container);
      return n.offsetWidth === container.clientWidth - parseFloat(parent.paddingLeft) - parseFloat(parent.paddingRight);
    }),
    true,
  );
  assert.equal(await page.locator("#recordPanel").evaluate((n: HTMLElement) => !n.hidden), true);
  await page.getByRole("button", { name: "Back to deals", exact: true }).click();
  await goto("/leads");
  await page.locator(".lead-open").first().click();
  await page.locator("#detailStage").waitFor();
  assert.equal(await page.locator("#leadDetail").evaluate((n: HTMLDialogElement | HTMLDetailsElement) => n.open), true);
  await page.locator("#detailBody summary").first().click();
  assert.equal(
    await page
      .locator("#detailBody details")
      .first()
      .evaluate((n: HTMLDialogElement | HTMLDetailsElement) => n.open),
    true,
  );
  await page.locator("#detailBody summary").first().focus();
  await page.clock.fastForward(61_000);
  assert.equal(
    await page
      .locator("#detailBody summary")
      .first()
      .evaluate((n) => n === document.activeElement),
    true,
  );
  assert.equal(
    await page
      .locator("#detailBody details")
      .first()
      .evaluate((n: HTMLDialogElement | HTMLDetailsElement) => n.open),
    true,
  );
  await page.keyboard.press("Escape");
  assert.equal(
    await page.locator("#leadDetail").evaluate((n: HTMLDialogElement | HTMLDetailsElement) => n.open),
    false,
  );
  assert.deepEqual(errors, []);
});

test("Home, Leads and Local Deals fit desktop and phone; capture the six review renders", async (t) => {
  await mkdir(new URL("out/test-artifacts/w1b/", root), { recursive: true });
  const { page, goto, errors } = await open(t);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 960 });
    for (const [name, path] of [
      ["home", "/"],
      ["leads", "/leads"],
      ["local-deals", "/deals?view=board"],
    ] as const) {
      await goto(path);
      if (name === "leads") await page.waitForSelector("#leadBoard [data-lead-id]");
      if (name === "local-deals") await page.waitForSelector(".kanban-card");
      await fits(page, `${name} ${width}`);
      await page.screenshot({
        animations: "disabled",
        path: new URL(`out/test-artifacts/w1b/${name}-${width}.png`, root).pathname,
      });
    }
  }
  assert.deepEqual(errors, []);
});

for (const status of [401, 403])
  test(`R1 Lead detail is invalidated on ${status} and repaints after recovery`, async (t) => {
    const { page, goto } = await open(t, { clock: true });
    let denied = false;
    await page.route("**/mcp", (route) =>
      denied && route.request().postDataJSON().params.name === "lead-board"
        ? route.fulfill({ status, body: "Denied" })
        : route.fallback(),
    );
    await goto("/leads?mode=live");
    await page.locator(".lead-open").first().click();
    await page.locator("#detailStage").waitFor();
    denied = true;
    await returnToTab(page);
    await page.waitForURL("**/public-shell/session-ended.html");
    assert.equal(await page.locator("#leadDetail").count(), 0);
    assert.doesNotMatch(required(await page.locator("body").textContent()), /Original synthetic entry/);
    denied = false;
    await goto("/leads?mode=live");
    await page.locator(".lead-open").first().click();
    await page.locator("#detailStage").waitFor();
    assert.match(required(await page.locator("#detailBody").textContent()), /Original synthetic entry/);
  });
test("R1 Lead detail clears immediately while resume revalidation is delayed", async (t) => {
  const { page, goto } = await open(t);
  await goto("/leads");
  await page.locator(".lead-open").first().click();
  await page.locator("#detailStage").waitFor();
  const { promise: pending, resolve: release } = Promise.withResolvers<void>();
  t.after(() => release());
  const requested = page.waitForRequest((r) => r.url().endsWith("/auth/session"));
  await page.route("**/auth/session", async (route) => {
    await pending;
    await route.fulfill({ json: { actor: { slug: "dell" } } });
  });
  await returnToTab(page);
  await page.waitForFunction(() => document.querySelectorAll(".lead-card").length === 0);
  assert.equal(
    await page.locator("#leadDetail").evaluate((n: HTMLDialogElement | HTMLDetailsElement) => n.open),
    false,
  );
  assert.equal(await page.locator("#detailBody").textContent(), "");
  await requested;
  release();
});
test("R8 page feedback keeps refresh in the header and freshness in the footer", async (t) => {
  const { page, goto } = await open(t);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 960 });
    await goto("/deals?mode=fixture");
    await page.waitForFunction(() => {
      const badge = document.querySelector<HTMLElement>("#deploymentBadge");
      if (!badge) throw Error("Expected #deploymentBadge");
      return badge.dataset.mode === "fixture";
    });
    assert.equal(await page.locator("#deploymentBadge").isVisible(), width > 760);
    assert.equal(await page.getByRole("button", { name: "Refresh", exact: true }).isVisible(), true);
    await page.evaluate(() => {
      const n = document.querySelector<HTMLElement>("#captureStatus");
      if (!n) throw Error("Expected #captureStatus");
      n.hidden = false;
      n.textContent = "Capture active";
    });
    assert.equal(await page.locator("#captureStatus").isVisible(), true);
    const stamp = page.locator("footer #boardAsOf");
    await stamp.waitFor();
    assert.match(required(await stamp.textContent()), /^Updated /);
    await page.screenshot({
      animations: "disabled",
      path: new URL(`out/test-artifacts/w1b/environment-${width}.png`, root).pathname,
    });
  }
});
test("R9 Recent changes opens its Deal dialog on phone and restores focus on Escape", async (t) => {
  const { page, goto } = await open(t, { width: 390 });
  await goto("/deals?view=board");
  await page.locator("#receiptsOpen").click();
  assert.equal(
    await page.locator("#receiptsDialog").evaluate((n: HTMLDialogElement | HTMLDetailsElement) => n.open),
    true,
  );
  assert.equal(await page.locator("#appToday").isVisible(), false);
  await page.keyboard.press("Escape");
  assert.equal(
    await page.locator("#receiptsDialog").evaluate((n: HTMLDialogElement | HTMLDetailsElement) => n.open),
    false,
  );
  assert.equal(await page.locator("#receiptsOpen").evaluate((n) => n === document.activeElement), true);
});

test("PR129 #9 touch taps open the existing reviewed stage and phase commands", async (t) => {
  const { page, goto, writes } = await open(t, { width: 390, hasTouch: true });
  await goto("/leads");
  await page.locator("#leadBoard .lead-open").first().tap();
  await page.locator("#detailStage").selectOption("engaged");
  await page.locator("#stageDialog[open] .stage-proposal").waitFor();
  assert.deepEqual(writes, []);
  await page.locator("#saveStage").tap();
  await page.locator(`#leadBoard [data-stage="engaged"] [data-lead-id="${id(1)}"]`).waitFor();
  assert.deepEqual(writes, ["update-lead"]);
  await goto("/deals?view=board");
  await page.locator('.kanban-card[data-id="d14"] .card-open').tap();
  await page.locator('.deal-path button[data-path-phase="site_selection"]').tap();
  await page.locator(".deal-path-ask").waitFor();
  assert.equal(
    await page.evaluate(async () => {
      const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
      return state.deals.get("d14")?.phase;
    }),
    "Legal",
  );
  await page.locator('.deal-path-ask button[type="submit"]').tap();
  await waitForAsync(page, async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    return state.deals.get("d14")?.phase === "Site selection";
  });
  assert.equal(await page.locator('.deal-path [aria-current="step"]').getAttribute("data-phase"), "site_selection");
});
for (const width of [844, 1440])
  test(`PR129 #10 short sidebar destinations remain pointer actionable at ${width}x390`, async (t) => {
    const { page, goto } = await open(t, { width, height: 390 });
    await goto("/leads");
    const links = await page.locator("#appShellNavigation a[data-app-nav-item]").all();
    assert.ok(links.length >= 13);
    for (const link of links) await link.click({ trial: true });
  });
test("PR129 #11 light theme pairs record headings and filter text with light surfaces", async (t) => {
  const { page, goto } = await open(t);
  await goto("/leads");
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  const luminance = (rgb: string) => {
    const c = required(rgb.match(/[\d.]+/g))
      .slice(0, 3)
      .map((n) => {
        const x = Number(n) / 255;
        return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      });
    return 0.2126 * required(c[0]) + 0.7152 * required(c[1]) + 0.0722 * required(c[2]);
  };
  // The filters sit on the page surface without a box of their own, so pair the text with the nearest painted background.
  const colors = await page.locator(".leads-band").evaluate((n) => {
    const painted = (e: Element) => !/^rgba\(.*,\s*0\)$|^transparent$/.test(getComputedStyle(e).backgroundColor);
    let e = n;
    while (e.parentElement && !painted(e)) e = e.parentElement;
    return { background: getComputedStyle(e).backgroundColor, text: getComputedStyle(n).color };
  });
  assert.ok(
    (Math.max(luminance(colors.background), luminance(colors.text)) + 0.05) /
      (Math.min(luminance(colors.background), luminance(colors.text)) + 0.05) >=
      4.5,
    JSON.stringify(colors),
  );
  const labelColor = await page.locator(".leads-band #leadCount").evaluate((n) => getComputedStyle(n).color);
  assert.ok((luminance(colors.background) + 0.05) / (luminance(labelColor) + 0.05) >= 4.5, labelColor);
  await goto("/deals?view=board");
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await page.locator('.kanban-card[data-id="d14"] .card-open').click();
  await page.locator(".deal-path").waitFor();
  const pair = await page.locator("#panelTitle").evaluate((n) => {
    let ground = n;
    while (ground.parentElement && getComputedStyle(ground).backgroundColor === "rgba(0, 0, 0, 0)")
      ground = ground.parentElement;
    return { background: getComputedStyle(ground).backgroundColor, text: getComputedStyle(n).color };
  });
  assert.ok(
    (Math.max(luminance(pair.background), luminance(pair.text)) + 0.05) /
      (Math.min(luminance(pair.background), luminance(pair.text)) + 0.05) >=
      4.5,
    JSON.stringify(pair),
  );
  for (const scheme of await page
    .locator("#recordPanel textarea")
    .evaluateAll((ns) => ns.map((n) => getComputedStyle(n).colorScheme)))
    assert.equal(scheme, "light");
  const fields = await page
    .locator("#recordPanel input,#recordPanel select,#recordPanel textarea")
    .evaluateAll((ns) =>
      ns.map((n) => ({ background: getComputedStyle(n).backgroundColor, text: getComputedStyle(n).color })),
    );
  for (const field of fields)
    assert.ok(
      (Math.max(luminance(field.background), luminance(field.text)) + 0.05) /
        (Math.min(luminance(field.background), luminance(field.text)) + 0.05) >=
        4.5,
      JSON.stringify(field),
    );
  const summaryColor = await page
    .locator("#recordPanel summary")
    .first()
    .evaluate((n) => getComputedStyle(n).color);
  assert.ok((luminance(pair.background) + 0.05) / (luminance(summaryColor) + 0.05) >= 4.5, summaryColor);
  await page.screenshot({
    animations: "disabled",
    path: new URL("out/test-artifacts/w1b/light-detail.png", root).pathname,
  });
  await page.setViewportSize({ width: 390, height: 960 });
  await fits(page, "light detail phone");
  await page.screenshot({
    animations: "disabled",
    path: new URL("out/test-artifacts/w1b/light-detail-390.png", root).pathname,
  });
});

for (const width of [1440, 390])
  test(`PR129 #3 sync failure is visibly distinct from shared connection health at ${width}`, async (t) => {
    const { page, goto } = await open(t, { width });
    await goto("/deals?view=board");
    await page.evaluate(async () => {
      const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
      state.client.getChanges = async () => {
        throw new Error("Synthetic feed failure");
      };
      await state.boardSync.pollChanges({ force: true });
    });
    await page.waitForFunction(() => {
      const label = document.querySelector("#boardStatusLabel");
      if (!label) throw Error("Expected #boardStatusLabel");
      return label.textContent === "Reconnecting";
    });
    const visible = await page.locator("#boardStatus").evaluate((n) => {
      const r = n.getBoundingClientRect(),
        s = getComputedStyle(n);
      return r.width > 20 && r.height > 10 && s.clipPath === "none";
    });
    assert.equal(visible, true);
    assert.equal(await page.locator("#appConnection").isHidden(), true);
    await page.evaluate(() => {
      const n = document.querySelector<HTMLElement>("#captureStatus");
      if (!n) throw Error("Expected #captureStatus");
      n.hidden = false;
      n.textContent = "Capture: failed";
    });
    assert.equal(await page.locator("#captureStatus").isVisible(), true);
  });

for (const width of [1440, 390])
  test(`PR129 #3 Leads freshness shows in a quiet footer below the board at ${width}`, async (t) => {
    const { page, goto } = await open(t, { width });
    await goto("/leads");
    const freshness = page.locator("footer.app-freshness #boardUpdated");
    assert.equal(await freshness.isVisible(), true);
    assert.match(required(await freshness.textContent()), /^Updated /);
  });

for (const status of [401, 403, 503])
  test(`Deal detail refresh distinguishes HTTP ${status} from authorization refusal`, async (t) => {
    const { page, goto, errors } = await open(t, { clock: true });
    let failure = false,
      failedReads = 0;
    await page.route("**/api/v1/business/clients/demo-client", (route) =>
      route.fulfill({ json: { record: { id: "demo-client", name: "Synthetic client" } } }),
    );
    await page.route("**/mcp", (route) => {
      if (route.request().postDataJSON().params.name !== "get-deal-room") return route.fallback();
      if (failure) {
        failedReads++;
        return route.fulfill({ status, body: "Unavailable" });
      }
      return route.fulfill({
        json: {
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  deal_id: "d14",
                  name: "Synthetic authorized deal",
                  phase: "negotiation",
                  owner: "joe",
                  client_id: "demo-client",
                  client_name: "Synthetic client",
                  next_step: "Synthetic recorded next step",
                  thread: [
                    {
                      id: "synthetic-note",
                      kind: "note",
                      text: "Synthetic protected note",
                      actor: "joe",
                      recorded_at: "2026-10-01T12:00:00Z",
                    },
                  ],
                  events: [],
                  critical_dates: [],
                }),
              },
            ],
          },
        },
      });
    });
    await goto("/deals?view=board&mode=live");
    await page.locator('.kanban-card[data-id="d14"] .card-open').click();
    await page.waitForFunction(
      () =>
        document.querySelector(".deal-path") ||
        document.querySelector("#panelBody")?.textContent.includes("Updates temporarily unavailable"),
    );
    assert.equal(await page.locator(".deal-path").count(), 1, required(await page.locator("#panelBody").textContent()));
    const title = await page.locator("#panelTitle").textContent();
    await page.locator("#dealUpdate").fill("Synthetic unsaved draft");
    failure = true;
    await page.evaluate(async () => {
      const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
      await state.boardSync.refreshBoard({ reason: "authorization-regression" });
    });
    await returnToTab(page);
    if (status === 401 || status === 403) {
      await page.waitForURL("**/public-shell/session-ended.html");
      assert.equal(await page.locator("#recordPanel").count(), 0);
      assert.doesNotMatch(
        required(await page.locator("body").textContent()),
        /Synthetic unsaved draft|Synthetic protected note/,
      );
      assert.deepEqual(errors, []);
      return;
    }
    await page.waitForFunction(() =>
      /unavailable/i.test(String(document.querySelector('#panelBody [role="status"]')?.textContent)),
    );
    assert.ok(failedReads > 0, "the detail read returns the actual HTTP failure");
    assert.equal(await page.locator("#recordPanel").evaluate((n: HTMLElement) => !n.hidden), true);
    assert.equal(await page.locator("#panelTitle").textContent(), title);
    assert.equal(await page.locator("#dealUpdate").inputValue(), "Synthetic unsaved draft");
    assert.equal(await page.locator("#detailReadStatus").textContent(), "Updates temporarily unavailable");
    assert.equal(
      await page.evaluate(async () => {
        const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
        return state.panelDetail.deal.id;
      }),
      "d14",
    );
    assert.equal(await page.locator("[data-retry-detail]").count(), 0);
    failure = false;
    await returnToTab(page);
    await page.locator(".deal-path").waitFor();
    assert.equal(await page.locator("#panelTitle").textContent(), title);
    assert.equal((await page.locator("#dealUpdate").inputValue()) === "Synthetic unsaved draft", status === 503);
    assert.deepEqual(errors, []);
  });

test("pipeline acquisition refuses shell-only readiness and closes on deadline", async (t) => {
  const { page, goto } = await open(t, { holdPipelineBoot: true });
  await assert.rejects(goto("/deals?view=board", { timeout: 1500 }), /Timeout/);
  assert.equal(page.isClosed(), true);
});

test("pipeline acquisition waits for held boot before client use and drains after exercise", async (t) => {
  const { page, goto, close, errors } = await open(t, { holdPipelineBoot: true });
  const acquiring = goto("/deals?view=board");
  await page.locator("#appLayout").waitFor({ state: "attached" });
  await page.waitForFunction(() => window.__pipelineBootHeld);
  assert.equal(
    await page.evaluate(async () => {
      const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
      return state.client;
    }),
    null,
  );
  await page.evaluate(() => window.__releasePipelineBoot());
  await acquiring;
  assert.equal(await page.locator('.kanban-card[data-id="d14"]').isVisible(), true);
  await page.evaluate(async () => {
    const { state }: PipelineModule = await import(String("/js/ui-pipeline.generated.js"));
    await state.client.addDealNote({
      deal: "d14",
      text: "Synthetic held boot note",
      idempotency_key: "demo-held-boot",
    });
  });
  assert.deepEqual(errors, []);
  await close();
  assert.equal(page.isClosed(), true);
  await close();
});

test("closing during held pipeline acquisition rejects and leaves no late page", async (t) => {
  const { page, goto, close } = await open(t, { holdPipelineBoot: true });
  const acquiring = goto("/deals?view=board");
  const rejected = assert.rejects(acquiring, /closed/);
  await page.waitForFunction(() => window.__pipelineBootHeld);
  await close();
  await rejected;
  assert.equal(page.isClosed(), true);
  await close();
});

test("failed pipeline navigation closes its context and preserves the failure", async (t) => {
  const { page, goto } = await open(t);
  await page.route("**/deals?view=board", (route) => route.abort("failed"));
  await assert.rejects(goto("/deals?view=board"), /ERR_FAILED/);
  assert.equal(page.isClosed(), true);
});
