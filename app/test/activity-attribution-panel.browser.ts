import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import type { TestContext } from "node:test";
import test from "node:test";
import type { Page } from "playwright";
import { chromium, componentDocument } from "./browser-harness.ts";
import { controlFloor } from "./control-floor.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import provenance from "./fixtures/activity-attribution-panel/provenance.json" with { type: "json" };
import recordings from "./fixtures/activity-attribution-panel/recordings.json" with { type: "json" };

type FixtureCase = (typeof recordings.cases)[number];
type AttributionResponse = FixtureCase["response"];
type AttributionModule = typeof import("../src/ui/activity-attribution.tsx");
type AttributionPanel = { dispose(): void };
type TimelineModule = {
  renderDealUpdates(detail: {
    entries: { id: string; kind: string; summary: string; when: string }[];
    activities: { id: string }[];
  }): string;
  mountActivityAttribution(
    host: HTMLElement,
    options: {
      read(activity: string, signal: AbortSignal): Promise<AttributionResponse>;
      load(): Promise<AttributionModule>;
      onDenied(): void;
    },
  ): AttributionPanel;
};

declare const window: Window & {
  activityId: string;
  initialAttribution: AttributionResponse;
  probe: {
    calls: number;
    payload: AttributionResponse;
    denied: number;
    args?: { activity: string; aborted: boolean };
    failure?: Error | { status: number } | null;
    pending?: Promise<AttributionResponse> | null;
    importPending?: Promise<void>;
    importStarted?: boolean;
    importFinished?: boolean;
  };
  makeView(): AttributionPanel;
  view: AttributionPanel;
  releaseAttribution?: (response: AttributionResponse) => void;
  finishImport?: () => void;
};

const {
  waitForAsync,
}: {
  waitForAsync(page: Page, predicate: () => Promise<boolean>): Promise<void>;
} = await import(new URL("./browser-harness.ts", import.meta.url).href);
const id = "11111111-1111-4111-8111-111111111111";
const first = recordings.cases[0];
if (!first) throw Error("Missing first attribution fixture");
const initialResponse = first.response;
const headings: Record<string, string> = {
  direct: "Direct deal attribution",
  source_linked: "Source-linked deal needs review",
  ambiguous: "Ambiguous deals need review",
  unresolved: "Deal attribution unresolved",
  unknown: "Activity attribution unknown",
  unavailable: "Activity attribution unavailable",
};
test("canonical activities alone expose attribution", async () => {
  const { renderDealUpdates }: Pick<TimelineModule, "renderDealUpdates"> = await import(
    new URL("../src/ui/js/deal-timeline.ts", import.meta.url).href
  );
  const entry = (id: string) => ({ id, kind: "note", summary: "Synthetic activity", when: "2026-11-01T12:00:00Z" });
  const html = renderDealUpdates({
    entries: [entry(id), entry("note-1"), entry("22222222-2222-4222-8222-222222222222")],
    activities: [{ id }],
  });
  assert.equal((html.match(/data-attribution-id=/g) || []).length, 1);
});
test("panel module is available", async () => {
  const { mountActivityAttribution }: { mountActivityAttribution: unknown } = await import(
    new URL("../src/ui/js/deal-timeline.ts", import.meta.url).href
  );
  assert.equal(typeof mountActivityAttribution, "function");
});
test("recorded registered producer and production parser agree", async (t) => {
  const page = await open(t);
  const bytes = await readFile(new URL("./fixtures/activity-attribution-panel/producer.txt", import.meta.url));
  const { createHash } = await import("node:crypto");
  assert.equal(createHash("sha256").update(bytes).digest("hex"), provenance.producer_sha256);
  assert.equal(
    createHash("sha256")
      .update(await readFile(new URL("./fixtures/activity-attribution-panel/recordings.json", import.meta.url)))
      .digest("hex"),
    provenance.recordings_sha256,
  );
  const {
    family,
    parseActivityDealAttribution,
  }: {
    family: {
      createTools(): {
        "read-activity-deal-attribution": {
          handler(
            client: {
              query(
                sql: string,
                args: unknown[],
              ): Promise<{ rows: { snapshot: NonNullable<FixtureCase["snapshot"]> }[] }>;
            },
            actor: { id: string; slug: string; human: boolean },
            input: { activity_id: string },
          ): Promise<unknown>;
        };
      };
    };
    parseActivityDealAttribution(input: unknown): unknown;
  } = await import(`data:text/javascript;base64,${bytes.toString("base64")}`);
  const appParser = (value: unknown) =>
    page.evaluate(
      async ({ value, id }) => {
        const { parseActivityDealAttribution }: AttributionModule = await import(
          String("/js/ui-activity-attribution.generated.js")
        );
        return parseActivityDealAttribution(value, id);
      },
      { value, id },
    );
  for (const row of recordings.cases) {
    let calls = 0;
    const actual = await family.createTools()["read-activity-deal-attribution"].handler(
      {
        query: async (_sql, args) => {
          calls++;
          assert.deepEqual(args, [id, "joe"]);
          return { rows: row.snapshot ? [{ snapshot: row.snapshot }] : [] };
        },
      },
      { id, slug: "joe", human: true },
      { activity_id: id },
    );
    assert.equal(calls, 1);
    assert.deepEqual(actual, row.response);
    assert.deepEqual(await appParser(parseActivityDealAttribution(actual)), actual);
  }
  const good = initialResponse;
  for (const bad of [
    { ...good, schema: undefined, schema_version: good.schema },
    { ...good, credited_activity_count: 0 },
    { ...good, candidates: [good.direct] },
    { ...good, activity: { ...good.activity, id: "bad" } },
    { ...good, direct: { ...good.direct, label: "" } },
    { ...good, direct: { ...good.direct, deal_version: 0 } },
  ]) {
    assert.throws(() => parseActivityDealAttribution(bad));
    await assert.rejects(appParser(bad));
  }
  await assert.rejects(
    page.evaluate(async (value) => {
      const { parseActivityDealAttribution }: AttributionModule = await import(
        String("/js/ui-activity-attribution.generated.js")
      );
      return parseActivityDealAttribution(value, "22222222-2222-4222-8222-222222222222");
    }, good),
  );
});
async function open(t: TestContext, { width = 1280, theme = "light" } = {}) {
  const fixture = await fixtureServer();
  t.after(() => fixture.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const documentOptions = {
    owner: "attribution explanation",
    html: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/system.css"><link rel="stylesheet" href="/css/deal-timeline.css">',
    dispose: (page: Page) => page.evaluate(() => window.view?.dispose()),
  };
  await componentDocument(page, fixture.origin, documentOptions);
  await page.evaluate(
    ({ initialResponse, id, theme }) => {
      document.documentElement.dataset.theme = theme;
      window.initialAttribution = initialResponse;
      window.activityId = id;
    },
    { initialResponse, id, theme },
  );
  await page.evaluate(async () => {
    const { renderDealUpdates, mountActivityAttribution }: TimelineModule = await import(
      String("/js/ui-deal-timeline.generated.js")
    );
    const host = document.createElement("main");
    host.id = "probe";
    document.body.append(host);
    host.innerHTML = renderDealUpdates({
      entries: [
        { id: window.activityId, kind: "note", summary: "Synthetic activity", when: "2026-11-01T12:00:00Z" },
        {
          id: "22222222-2222-4222-8222-222222222222",
          kind: "note",
          summary: "Second activity",
          when: "2026-11-01T12:00:00Z",
        },
        { id: "event", kind: "phase", summary: "Synthetic timeline", when: "2026-11-01T12:00:00Z" },
      ],
      activities: [{ id: window.activityId }, { id: "22222222-2222-4222-8222-222222222222" }],
    });
    const details = host.querySelector("details");
    if (!details) throw Error("Missing activity details");
    details.open = true;
    window.probe = { calls: 0, payload: window.initialAttribution, denied: 0 };
    window.makeView = () =>
      mountActivityAttribution(host, {
        read: async (activity, signal) => {
          window.probe.calls++;
          window.probe.args = { activity, aborted: signal.aborted };
          if (window.probe.failure) throw window.probe.failure;
          return window.probe.pending || window.probe.payload;
        },
        load: async () => {
          window.probe.importStarted = true;
          if (window.probe.importPending) await window.probe.importPending;
          const module: AttributionModule = await import(String("/js/ui-activity-attribution.generated.js"));
          window.probe.importFinished = true;
          return module;
        },
        onDenied: () => window.probe.denied++,
      });
    window.view = window.makeView();
  });
  return page;
}
for (const width of [390, 1280])
  for (const theme of ["light", "dark"])
    test(`recorded states, escaped labels and keyboard return at ${width} ${theme}`, async (t) => {
      const page = await open(t, { width, theme });
      assert.equal(await page.evaluate(() => window.probe.calls), 0);
      for (const row of recordings.cases) {
        await page.evaluate((response) => (window.probe.payload = response), row.response);
        await page.getByRole("button", { name: "Show deal attribution" }).first().focus();
        await page.keyboard.press("Enter");
        const heading = headings[row.name];
        if (heading === undefined) throw Error(`Unknown attribution fixture case: ${row.name}`);
        await page.getByRole("heading", { name: heading }).waitFor();
        assert.match(
          (await page.locator('[aria-label="Activity deal attribution"]').textContent()) ?? "",
          new RegExp(`${row.response.credited_activity_count} credited activities`),
        );
        const deals = row.response.direct ? [row.response.direct] : row.response.candidates;
        assert.deepEqual(
          await page
            .locator('[aria-label="Activity deal attribution"] a')
            .evaluateAll((a) => a.map((x) => ({ label: x.textContent, href: x.getAttribute("href") }))),
          deals.map((d) => ({ label: d.label, href: `/deals?deal=${d.deal_id}` })),
        );
        await page.getByText("Version evidence", { exact: true }).click();
        if (row.response.activity)
          assert.match(
            (await page.locator('[aria-label="Activity deal attribution"]').textContent()) ?? "",
            /version 3/,
          );
        assert.equal(await page.locator("main").evaluate((n) => n.scrollWidth <= n.clientWidth), true);
        if (row.name === "direct") {
          const box = await page.getByRole("button", { name: "Close attribution" }).boundingBox();
          assert.ok(box && box.height >= controlFloor(width));
          await mkdir("out/test-artifacts/activity-attribution", { recursive: true });
          await page.screenshot({ path: `out/test-artifacts/activity-attribution/${width}-${theme}.png` });
        }
        await page.getByRole("button", { name: "Close attribution" }).focus();
        await page.keyboard.press("Enter");
        assert.equal(
          await page
            .getByRole("button", { name: "Show deal attribution" })
            .first()
            .evaluate((n) => n === document.activeElement),
          true,
        );
      }
      assert.equal(await page.evaluate(() => window.probe.calls), 6);
    });
test("one in-flight read, explicit retry, malformed data and auth retirement", async (t) => {
  const page = await open(t);
  await page.evaluate(() => (window.probe.failure = new Error("synthetic read failure")));
  await page.getByRole("button", { name: "Show deal attribution" }).first().click();
  await page.getByRole("alert").waitFor();
  await page.evaluate(() => (window.probe.failure = null));
  await page.getByRole("button", { name: "Retry attribution" }).click();
  await page.getByRole("heading", { name: "Direct deal attribution" }).waitFor();
  assert.equal(await page.evaluate(() => window.probe.calls), 2);
  await page.getByRole("button", { name: "Close attribution" }).click();
  await page.evaluate(() => (window.probe.payload = { ...window.probe.payload, credited_activity_count: 0 }));
  await page.getByRole("button", { name: "Show deal attribution" }).first().click();
  await page.getByRole("alert").waitFor();
  assert.equal(await page.locator('[aria-label="Activity deal attribution"] a').count(), 0);
  await page.evaluate(() => {
    window.probe.payload = window.initialAttribution;
    window.probe.pending = new Promise<AttributionResponse>((r) => (window.releaseAttribution = r));
  });
  await page.getByRole("button", { name: "Retry attribution" }).click();
  await page.waitForFunction(() => window.probe.calls === 4);
  assert.equal(await page.getByRole("button", { name: "Show deal attribution" }).nth(1).isDisabled(), true);
  await page.getByRole("button", { name: "Show deal attribution" }).first().click();
  assert.equal(
    await page.evaluate(() => window.probe.calls),
    4,
    "repeated activation cannot start another in-flight read",
  );
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    if (!window.releaseAttribution) throw Error("Missing pending attribution read");
    window.releaseAttribution(window.probe.payload);
    window.probe.pending = null;
  });
  assert.equal(await page.locator('[aria-label="Activity deal attribution"]').count(), 0);
  await page.evaluate(() => (window.probe.failure = { status: 403 }));
  await page.getByRole("button", { name: "Show deal attribution" }).first().click();
  await page.waitForFunction(() => window.probe.denied === 1);
  assert.equal(await page.locator('[aria-label="Activity deal attribution"]').count(), 0);
});
for (const operation of ["dispose", "session", "late-import", "close"])
  test(`${operation} retires delayed work`, async (t) => {
    const page = await open(t);
    await page.evaluate((operation) => {
      if (operation === "late-import") {
        window.probe.importPending = new Promise<void>((r) => (window.finishImport = r));
        window.probe.importStarted = false;
      } else window.probe.pending = new Promise<AttributionResponse>((r) => (window.releaseAttribution = r));
    }, operation);
    await page.getByRole("button", { name: "Show deal attribution" }).first().click();
    if (operation === "late-import") await page.waitForFunction(() => window.probe.importStarted);
    else await page.waitForFunction(() => window.probe.calls === 1);
    if (operation === "close") await page.keyboard.press("Escape");
    else
      await page.evaluate((operation) => {
        if (operation === "session") window.dispatchEvent(new Event("doctorcre-session-invalidated"));
        else window.view.dispose();
      }, operation);
    await page.evaluate((operation) => {
      if (operation === "late-import") {
        if (!window.finishImport) throw Error("Missing pending import");
        window.finishImport();
      } else {
        if (!window.releaseAttribution) throw Error("Missing pending attribution read");
        window.releaseAttribution(window.probe.payload);
      }
    }, operation);
    if (operation === "late-import") await page.waitForFunction(() => window.probe.importFinished);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator('[aria-label="Activity deal attribution"]').count(), 0);
    if (operation === "late-import") assert.equal(await page.evaluate(() => window.probe.calls), 0);
  });
test("Deal Room integrates click-only reads and retires the panel on refresh, close and switch", async (t) => {
  const fixture = await fixtureServer();
  t.after(() => fixture.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  let calls = 0;
  let release: { promise: Promise<void> } | null = null;
  await page.route("**/mcp", async (route) => {
    const request: { id: unknown; params: { name: unknown; arguments: unknown } } = route.request().postDataJSON();
    assert.equal(request.params.name, "read-activity-deal-attribution");
    assert.deepEqual(request.params.arguments, { activity_id: id });
    calls++;
    if (release) await release.promise;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: request.id,
        result: { content: [{ type: "text", text: JSON.stringify(initialResponse) }] },
      }),
    });
  });
  await page.goto(`${fixture.origin}/deals`);
  await waitForAsync(page, async () => {
    const { state }: { state: { deals: ReadonlyMap<string, unknown> } } = await import(
      String("/js/ui-pipeline.generated.js")
    );
    return state.deals.size > 0;
  });
  await page.evaluate(async (id) => {
    const { state }: { state: { client: { getDeal(...args: unknown[]): Promise<object> } } } = await import(
      String("/js/ui-pipeline.generated.js")
    );
    const get = state.client.getDeal.bind(state.client);
    state.client.getDeal = async (...args) => {
      const detail = await get(...args);
      return {
        ...detail,
        activities: [
          { id, kind: "note", summary: "Synthetic canonical activity", occurred_at: "2026-11-01T12:00:00Z" },
        ],
      };
    };
  }, id);
  const open = async () => {
    await page.locator('.kanban-card[data-id="d14"] .card-open').click();
    await page.locator(".updates-history > summary").click();
  };
  await open();
  assert.equal(calls, 0);
  await page.getByRole("button", { name: "Show deal attribution" }).click();
  await page.getByRole("heading", { name: "Direct deal attribution" }).waitFor();
  assert.equal(calls, 1);
  await page.getByText("Version evidence", { exact: true }).click();
  await page.locator("[data-refresh-detail]").first().click();
  await page.getByRole("button", { name: "Show deal attribution" }).waitFor();
  await page.waitForFunction(() => !document.querySelector('[aria-label="Activity deal attribution"]'));
  await page.getByRole("button", { name: "Back to deals", exact: true }).click();
  await open();
  const held = Promise.withResolvers<void>();
  release = held;
  await page.getByRole("button", { name: "Show deal attribution" }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Activity deal attribution"]'));
  await page.getByRole("button", { name: "Back to deals", exact: true }).click();
  held.resolve();
  release = null;
  await page.locator(".kanban-card .card-open:visible").first().click();
  await page.locator("#detailUpdateForm").waitFor();
  assert.equal(await page.locator('[aria-label="Activity deal attribution"]').count(), 0);
});
test("every settled state clears on session retirement and a failed explanation closes", async (t) => {
  const page = await open(t);
  for (const row of recordings.cases) {
    await page.evaluate((response) => {
      window.view.dispose();
      window.probe.payload = response;
      window.probe.failure = null;
      window.view = window.makeView();
    }, row.response);
    await page.getByRole("button", { name: "Show deal attribution" }).first().click();
    await page.locator('[aria-label="Activity deal attribution"] h4').waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
    assert.equal(await page.locator('[aria-label="Activity deal attribution"]').count(), 0);
  }
  await page.evaluate(() => {
    window.view = window.makeView();
    window.probe.failure = new Error("synthetic unavailable");
  });
  await page.getByRole("button", { name: "Show deal attribution" }).first().click();
  await page.getByRole("alert").waitFor();
  await page.getByRole("button", { name: "Close attribution" }).click();
  assert.equal(await page.locator('[aria-label="Activity deal attribution"]').count(), 0);
  await page.evaluate(() => {
    window.probe.failure = null;
    window.probe.payload = window.initialAttribution;
  });
  await page.getByRole("button", { name: "Show deal attribution" }).first().click();
  await page.getByRole("heading", { name: "Direct deal attribution" }).waitFor();
  await page.getByRole("button", { name: "Show deal attribution" }).nth(1).click();
  await page.getByRole("alert").waitFor();
  assert.equal(
    await page.locator('[aria-label="Activity deal attribution"] a').count(),
    0,
    "selection cannot adopt the wrong activity response",
  );
});
