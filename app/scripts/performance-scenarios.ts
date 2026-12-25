import type { BrowserContext, Page, Request as PageRequest, Response as PageResponse } from "playwright";
import { homeReminder, homeReminderDashboard } from "../test/fixtures/home-reminder.ts";
import { relationshipsAnswer } from "../test/fixtures/relationships.synthetic.ts";

type ScenarioTask = {
  route: string;
  fixture: string;
  ready: string;
  conditions?: string;
  verify(page: Page): Promise<void>;
};

const toursRoute = "/deals?deal=d23&tab=tours";
const toursPath = "/api/engine/deals/d23/tours";
const tourId = "11111111-1111-4111-8111-111111111111";
const plannedOn = "2026-11-26";
const tourStop = "Demo waterfront office, 100 Example Way";
const tourSummary = ".tour-plan > summary";
const tourStopList = '.tour-plan[open] [aria-label="Tour stops"]';

export async function seedPerformanceScreen(page: Page, screen: string): Promise<void> {
  if (screen === "home") {
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
      route.fulfill({
        json: { ...homeReminderDashboard, reminders: { count: 1, items: [{ ...homeReminder, due_on: null }] } },
      }),
    );
  }
  if (screen === "relationships") {
    await page.route("**/api/engine/relationships/**", (route) =>
      route.fulfill(relationshipsAnswer(route.request().url()) ?? { status: 404 }),
    );
  }
  if (screen === "tours") {
    await page.route(`**${toursRoute}`, async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        body: (await response.text()).replace("<html", "<html data-deal-tours-from-engine"),
      });
    });
    await page.route(`**${toursPath}`, (route) =>
      route.fulfill({
        json: {
          tours: Array.from({ length: 40 }, (_, index) => ({
            id: index ? `33333333-3333-4333-8333-${String(index).padStart(12, "0")}` : tourId,
            planned_on: plannedOn,
          })),
          past_tours: [],
        },
      }),
    );
    await page.route(`**${toursPath}/${tourId}`, (route) =>
      route.fulfill({
        json: {
          id: tourId,
          revision: 1,
          planned_on: plannedOn,
          notes: null,
          completed_activity_id: null,
          cancelled_at: null,
          stops: [
            {
              property_id: "22222222-2222-4222-8222-222222222222",
              name: "Demo waterfront office",
              address: "100 Example Way",
            },
          ],
        },
      }),
    );
  }
}

// Representative interactions from the deterministic V1 journeys. All data is synthetic.
export const profile = Object.freeze({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1,
  cpuSlowdown: 4,
  latencyMs: 150,
  downloadBytesPerSecond: 200000,
  uploadBytesPerSecond: 93750,
  samples: 3,
  aggregation: "median",
  interaction: "pointerdown timestamp to verified state plus two animation frames",
});

export async function applyPhoneProfile(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: profile.cpuSlowdown });
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: profile.latencyMs,
    downloadThroughput: profile.downloadBytesPerSecond,
    uploadThroughput: profile.uploadBytesPerSecond,
  });
  return cdp;
}

export const screens = [
  {
    id: "home",
    route: "/",
    ready: "[data-inbox-row] > .home-move-row:visible",
    tap: "[data-inbox-row] > .home-move-row:visible",
    complete: () => document.querySelector(".home-focus dialog.v2-sheet[open] .home-inline-review") !== null,
  },
  {
    id: "deals",
    route: "/deals",
    ready: '.kanban-card[data-id="d23"] .card-open',
    tap: '.kanban-card[data-id="d23"] .card-open',
    complete: () => (document.querySelector("#detailUpdateForm")?.getClientRects().length ?? 0) > 0,
  },
  {
    id: "vendors",
    route: "/vendors?all=true",
    ready: ".record-row",
    tap: ".record-row",
    complete: () => (document.querySelector("#recordPanel")?.getClientRects().length ?? 0) > 0,
  },
  {
    id: "tours",
    route: toursRoute,
    ready: tourSummary,
    tap: tourSummary,
    complete: () => Boolean(document.querySelector('.tour-plan[open] [aria-label="Tour stops"] li')),
  },
  {
    id: "relationships",
    route: "/relationships",
    ready: "#rmapRail .rmap-seat",
    tap: "#rmapRail .rmap-seat",
    complete: () => (document.querySelector("#rmapDecision #rmapHeadline")?.getClientRects().length ?? 0) > 0,
  },
  {
    id: "invoices",
    route: "/invoices",
    ready: "[data-invoice]",
    tap: '#invoiceAging [data-age="2"]',
    complete: () => document.querySelectorAll("[data-invoice]").length === 1,
  },
];

export const tasks: (ScenarioTask & { id: string; conditions: string })[] = [
  {
    id: "task-leads",
    route: "/leads",
    fixture: "leads",
    conditions:
      "375 synthetic leads; board and detail reads delayed 75ms; intercepted telephone link and return to the visible tab",
    ready: "#leadBoard .lead-open",
    async verify(page) {
      const button = page.locator("#leadBoard .lead-open").first();
      const title = await button.textContent();
      await button.tap();
      await page.locator('#leadDetail a[href^="tel:"]').waitFor();
      const selected = await page.locator("#detailTitle").textContent();
      if (!selected || !title?.includes(selected)) throw Error("Lead detail does not match selected lead");
      await page.evaluate(() => {
        const link = document.querySelector('#leadDetail a[href^="tel:"]');
        if (!link) throw Error("Lead detail has no telephone link");
        link.addEventListener("click", (event) => event.preventDefault(), { once: true });
      });
      await page.locator('#leadDetail a[href^="tel:"]').tap();
      const reread = page.waitForResponse(
        (response) => response.url().endsWith("/mcp") && response.request().postDataJSON()?.params?.arguments?.lead_id,
      );
      await page.evaluate(() => {
        for (const value of ["hidden", "visible"]) {
          Object.defineProperty(document, "visibilityState", { configurable: true, value });
          document.dispatchEvent(new Event("visibilitychange"));
        }
      });
      await reread;
      await page.waitForFunction(
        (title) =>
          document.querySelector<HTMLDialogElement>("#leadDetail")?.open &&
          document.querySelector("#detailTitle")?.textContent === title &&
          document.querySelector('#detailBody a[href^="tel:"]'),
        selected,
      );
    },
  },
  {
    id: "task-deal-link",
    route: "/deals?deal=d23",
    fixture: "deals",
    conditions: "exact fixture deal URL; detail reads delayed 75ms",
    ready: "#recordPanel:not([hidden]) #detailUpdateForm",
    async verify(page) {
      if (
        new URL(page.url()).searchParams.get("deal") !== "d23" ||
        (await page.locator("#panelTitle").textContent()) !== "Demo Specialty Clinic"
      )
        throw Error("Exact deal link opened the wrong record");
    },
  },
  {
    id: "task-deal-draft",
    route: "/deals",
    fixture: "deals",
    conditions: "fixture deal; unsent draft across browser Back and reopen; detail reads delayed 75ms",
    ready: '.kanban-card[data-id="d23"] .card-open',
    async verify(page) {
      await page.locator('.kanban-card[data-id="d23"] .card-open').tap();
      await page.locator("#dealUpdate").fill("Synthetic unsent phone update");
      await page.goBack();
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLElement>("#recordPanel")?.hidden &&
          !new URL(location.href).searchParams.has("deal"),
      );
      await page.locator('.kanban-card[data-id="d23"] .card-open').tap();
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLElement>("#recordPanel")?.hidden === false &&
          document.querySelector<HTMLTextAreaElement>("#dealUpdate")?.value === "Synthetic unsent phone update",
      );
      if (
        !(await page
          .locator("#detailUpdateStatus")
          .textContent()
          .then((text) => text?.includes("Unsent")))
      )
        throw Error("Restored draft is not labeled unsent");
    },
  },
  {
    id: "task-tour-library",
    route: toursRoute,
    fixture: "tours",
    conditions: "40 synthetic planned tours on one deal; open the saved stop list",
    ready: tourSummary,
    async verify(page) {
      await page.locator(tourSummary).first().tap();
      await page.locator(tourStopList).getByText(tourStop, { exact: true }).waitFor();
    },
  },
];

export async function runTaskScenario({
  page,
  context,
  origin,
  task,
}: {
  page: Page;
  context: BrowserContext;
  origin: string;
  task: ScenarioTask;
}) {
  const reads: string[] = [],
    bodies: Promise<number>[] = [],
    resources: { path: string; bytes: number; serviceWorker: boolean }[] = [],
    errors: string[] = [];
  const visitBodies = new WeakMap<PageRequest, Buffer>();
  page.on("pageerror", (error) => errors.push(error.message));
  const onRequest = (request: PageRequest) => {
    const url = new URL(request.url());
    if (
      url.origin === origin &&
      (url.pathname.startsWith("/api/") || ["/mcp", "/auth/session", "/pipeline/changes"].includes(url.pathname))
    ) {
      reads.push(url.pathname === "/mcp" ? request.postDataJSON()?.params?.name || "/mcp" : url.pathname);
    }
  };
  const onResponse = (response: PageResponse) => {
    if (new URL(response.url()).origin !== origin) return;
    if (!response.ok()) {
      if (["document", "script", "stylesheet", "font", "fetch", "xhr"].includes(response.request().resourceType())) {
        errors.push(`Failed resource ${new URL(response.url()).pathname}: ${response.status()}`);
      }
      return;
    }
    const payload = visitBodies.get(response.request()) ?? response.body();
    bodies.push(
      Promise.resolve(payload).then(
        (body) => {
          resources.push({
            path: new URL(response.url()).pathname,
            bytes: body.length,
            serviceWorker: response.request().serviceWorker() !== null,
          });
          return body.length;
        },
        (error: Error) => {
          errors.push(`Cannot measure ${new URL(response.url()).pathname}: ${error.message}`);
          return 0;
        },
      ),
    );
  };
  page.on("request", onRequest);
  context.on("response", onResponse);
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  await page.addInitScript(() => {
    Reflect.set(window, "__taskLcp", null);
    new PerformanceObserver((list) => {
      Reflect.set(window, "__taskLcp", list.getEntries().at(-1)?.startTime);
    }).observe({ type: "largest-contentful-paint", buffered: true });
  });
  await page.exposeFunction("__recordTaskCall", (name: string) => reads.push(name));
  await page.route("**/js/ui-fixture-client.generated.js{,?v=*}", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("original")) {
      await route.continue();
      return;
    }
    const source = `import { createFixtureClient as originalFixtureClient } from "/js/ui-fixture-client.generated.js?original";
export * from "/js/ui-fixture-client.generated.js?original";
export async function createFixtureClient(options) {
      const client = await originalFixtureClient(options);
      const wrap = (name, read) => {
        if (typeof read !== 'function') return read;
        return async function(...args) {
          await window.__recordTaskCall(name);
          if (name === 'getDeal') await new Promise(resolve => setTimeout(resolve, 75));
          const result = await read.apply(this, args);
          return result;
        };
      };
      for (const name of Object.keys(client)) client[name] = wrap(name, client[name]);
      return new Proxy(client, {
        set(target, name, value) {
          return Reflect.set(target, name, wrap(name, value));
        },
      });
    }`;
    await route.fulfill({ contentType: "application/javascript; charset=utf-8", body: source });
  });
  await seedPerformanceScreen(page, task.fixture);
  if (task.fixture === "leads") {
    const {
      workspace,
      lead,
      detail: leadDetail,
      emptyQuietFollowUps,
    } = await import("../test/leads-workspace-fixture.ts");
    const board = { ...workspace(), leads: Array.from({ length: 375 }, (_, index) => lead(index + 1)) };
    await page.route("**/mcp", async (route) => {
      const params = route.request().postDataJSON().params;
      let value: unknown = { ok: true, suggestions: [] };
      if (params.name === "quiet-follow-ups") value = emptyQuietFollowUps();
      else if (params.name === "lead-board") {
        await new Promise((resolve) => setTimeout(resolve, 75));
        value = {
          ...board,
          ...(params.arguments.lead_id
            ? { detail: leadDetail(board.leads.find((row) => row.id === params.arguments.lead_id)) }
            : {}),
        };
      }
      await route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(value) }] } } });
    });
    await page.route("**/api/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/session"))
        return route.fulfill({
          json: { actor: { slug: "example-partner" }, csrf_token: "synthetic-performance-session" },
        });
      const body = Buffer.from(JSON.stringify({ items: [], counts: {} }));
      // Hiding the tab can abort a visits read after headers and discard Chromium's copy.
      if (url.pathname.endsWith("/visits")) visitBodies.set(route.request(), body);
      return route.fulfill({ contentType: "application/json", body });
    });
    await page.route("**/auth/session", (route) =>
      route.fulfill({
        headers: { "x-doctorcre-partner-sign-in": "engine" },
        json: { actor: { slug: "example-partner" }, csrf_token: "synthetic-performance-session" },
      }),
    );
  }
  const started = performance.now();
  await page.goto(origin + task.route, { waitUntil: "domcontentloaded" });
  await page.locator(task.ready).first().waitFor({ state: "visible" });
  await task.verify(page);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const usefulMs = Math.ceil(performance.now() - started);
  await page.waitForFunction(() => {
    const lcp: unknown = Reflect.get(window, "__taskLcp");
    return typeof lcp === "number" && lcp > 0;
  });
  const lcpMs = Math.ceil(await page.evaluate((): number => Reflect.get(window, "__taskLcp")));
  page.off("request", onRequest);
  context.off("response", onResponse);
  const completedReads = reads.slice();
  const criticalBytes = (await Promise.all(bodies)).reduce((total, bytes) => total + bytes, 0);
  if (errors.length) throw Error(`Task errors: ${errors.join("; ")}`);
  return {
    lcpMs,
    usefulMs,
    requestCount: completedReads.length,
    criticalBytes,
    reads: completedReads,
    resources,
    errors,
    conditions: task.conditions,
  };
}
