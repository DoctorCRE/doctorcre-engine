import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import test, { after, type TestContext } from "node:test";
import type { Locator, Page } from "playwright";
import provenance from "./fixtures/client-anniversary-panel/provenance.json" with { type: "json" };
import fixtures from "./fixtures/client-anniversary-panel/recordings.json" with { type: "json" };

test("Clients hosts the anniversary island and the old address opens its tab", async () => {
  assert.match(await readFile(new URL("../business.html", import.meta.url), "utf8"), /id="clientAnniversaries"/);
  assert.match(
    await readFile(new URL("../lease-anniversaries.html", import.meta.url), "utf8"),
    /url=\/clients\?tab=anniversaries/,
  );
});

import { readFileSync } from "node:fs";
import { stop, transformSync } from "esbuild";

type AnniversaryModule = typeof import("../src/ui/client-anniversaries.tsx");
declare const window: Window & {
  reads: number;
  pending: { resolve(value: unknown): void; reject(reason: unknown): void }[];
  panel: ReturnType<AnniversaryModule["mountClientAnniversaries"]>;
  signal: AbortSignal;
};
const ui: AnniversaryModule = await import(new URL("../js/ui-client-anniversaries.generated.js", import.meta.url).href);
after(() => stop());

import { createHash } from "node:crypto";
import { resolve, sep } from "node:path";
import { chromium } from "./browser-harness.mjs";

function renderedText(locator: Locator) {
  return locator.evaluate((element, property: "innerText") => {
    if (!(element instanceof HTMLElement)) throw Error("Expected an HTML element for rendered text");
    return element[property];
  }, "innerText");
}

const root = resolve(new URL("../", import.meta.url).pathname);
const source: Record<string, string> & {
  "calendar-date.ts": string;
  "client-anniversary-read.ts": string;
} = JSON.parse(readFileSync(new URL("./fixtures/client-anniversary-panel/producer.txt", import.meta.url), "utf8"));
const producerFiles: Readonly<Record<string, string>> = provenance.files;
const transformed = transformSync(
  source["calendar-date.ts"] + source["client-anniversary-read.ts"].replace(/^import .*$/gm, ""),
  { loader: "ts", format: "esm" },
);
const producerPromise: Promise<{
  readClientAnniversaries(options: {
    client: { query(): Promise<{ rows: unknown[] }> };
    actor: { slug: string };
    args: { horizon_days: number; limit?: number; offset?: number };
    now(): Date;
  }): Promise<unknown>;
  parseClientAnniversaryResponse(input: unknown): unknown;
}> = import("data:text/javascript;base64," + Buffer.from(transformed.code).toString("base64"));

test("pinned registered producer and parser replay every recording through app parser", async () => {
  const producer = await producerPromise;
  for (const [name, text] of Object.entries(source))
    assert.equal(createHash("sha256").update(text).digest("hex"), producerFiles[name]);
  for (const fixture of Object.values(fixtures)) {
    const output = await producer.readClientAnniversaries({
      client: {
        query: async () => {
          if (fixture.input === null) throw Error("synthetic");
          return { rows: fixture.input };
        },
      },
      actor: { slug: "joe" },
      args: ("args" in fixture ? fixture.args : undefined) ?? { horizon_days: 30, limit: 20, offset: 0 },
      now: () => new Date("2026-11-06T18:00:00Z"),
    });
    assert.deepEqual(output, fixture.output);
    producer.parseClientAnniversaryResponse(fixture.output);
    assert.equal(ui.parseClientAnniversaries(fixture.output).state, fixture.output.state);
  }
});
async function open(
  t: TestContext,
  {
    width = 1440,
    theme = "light",
    cutover = null,
  }: { width?: number; theme?: "light" | "dark"; cutover?: string | null } = {},
) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
  await page.route("http://localhost/**", async (route) => {
    let path: string;
    try {
      path = resolve(root, "." + decodeURIComponent(new URL(route.request().url()).pathname));
    } catch {
      return route.fulfill({ status: 400, body: "" });
    }
    if (!path.startsWith(root + sep)) return route.fulfill({ status: 403, body: "" });
    if (path === root + "/island")
      return route.fulfill({
        contentType: "text/html",
        body: `<html data-theme="${theme}"${cutover === null ? "" : ` data-deals-saves-from-engine="${cutover}"`}><head><link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/workspace.css"></head><body><div id="host"></div></body></html>`,
      });
    try {
      return route.fulfill({
        body: await readFile(path),
        contentType: path.endsWith(".css") ? "text/css" : "text/javascript",
      });
    } catch {
      return route.fulfill({ status: 404, body: "" });
    }
  });
  await page.goto("http://localhost/island");
  await page.evaluate(async () => {
    const { mountClientAnniversaries }: Pick<AnniversaryModule, "mountClientAnniversaries"> = await import(
      String("/js/ui-client-anniversaries.generated.js")
    );
    const { parseClientAnniversaries }: Pick<AnniversaryModule, "parseClientAnniversaries"> = await import(
      String("/js/ui-client-anniversaries.generated.js")
    );
    window.reads = 0;
    window.pending = [];
    const host = document.getElementById("host");
    if (!host) throw Error("Missing anniversary mount");
    window.panel = mountClientAnniversaries(host, {
      load: (signal) => {
        window.reads++;
        window.signal = signal;
        return new Promise((resolve, reject) =>
          window.pending.push({
            resolve: (value) => {
              try {
                resolve(parseClientAnniversaries(value));
              } catch (error) {
                reject(error);
              }
            },
            reject,
          }),
        );
      },
    });
  });
  return page;
}
const complete = (page: Page, payload: unknown) =>
  page.evaluate((payload) => {
    const request = window.pending.shift();
    if (!request) throw Error("Missing pending anniversary read");
    request.resolve(payload);
  }, payload);
for (const width of [390, 1440])
  for (const theme of ["light", "dark"] satisfies ("light" | "dark")[])
    test(`automatic bounded snapshot at ${width} ${theme}`, async (t) => {
      const page = await open(t, { width, theme });
      assert.equal(await page.evaluate(() => window.reads), 1);
      assert.equal(await page.getByRole("button").count(), 0, "the panel opens on its own, with no toggle");
      await page.locator('[aria-busy="true"] .skeleton-line').first().waitFor({ state: "attached" });
      assert.doesNotMatch(await renderedText(page.locator("section")), /Loading/, "a skeleton, not loading text");
      await complete(page, fixtures.more.output);
      await page.getByText("First 20 shown.", { exact: true }).waitFor();
      assert.equal(await page.locator("tbody tr").count(), 20);
      assert.deepEqual(
        await page
          .locator("tbody tr td:nth-child(2) a")
          .evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
        fixtures.more.output.rows.map((row) => `/deals?deal=${encodeURIComponent(row.deal_id)}`),
      );
      await page.clock.install();
      await page.clock.fastForward(120000);
      assert.equal(await page.evaluate(() => window.reads), 1);
      assert.equal(await page.locator("tbody tr a").first().getAttribute("href"), "/clients?record=synthetic-client");
      const first = await renderedText(page.locator("tbody tr").first());
      assert.ok(first.includes("November 12, 2026"), "the anniversary reads in words");
      assert.ok(first.includes("In 6 days"));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (process.env.ANNIVERSARY_SCREENSHOT_DIR) {
        await mkdir(process.env.ANNIVERSARY_SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({
          path: process.env.ANNIVERSARY_SCREENSHOT_DIR + "/" + width + "-" + theme + ".png",
          fullPage: true,
        });
      }
    });
for (const [value, text] of [
  [fixtures.unavailable.output, "Closing anniversaries are unavailable."],
  [fixtures.needs_input.output, "Closing anniversaries need input."],
  [{}, "Closing anniversaries unavailable."],
] satisfies [unknown, string][])
  test(`${text} retries explicitly`, async (t) => {
    const page = await open(t);
    await complete(page, value);
    await page.getByText(text, { exact: true }).waitFor();
    await page.getByRole("button", { name: "Retry closing anniversaries" }).click();
    await complete(page, fixtures.ready.output);
    await page.getByText("Skipped invalid 1.", { exact: false }).waitFor();
  });
for (const action of ["dispose", "pagehide", "doctorcre-session-invalidated"])
  for (const state of ["loading", "success", "empty", "refusal"])
    test(`${action} retires ${state} and ignores late completion`, async (t) => {
      const page = await open(t);
      if (["success", "empty", "refusal"].includes(state)) {
        await complete(
          page,
          state === "success" ? fixtures.ready.output : state === "empty" ? fixtures.empty.output : {},
        );
        await page.locator('[aria-busy="false"]').waitFor();
      }
      await page.evaluate(
        (action) => (action === "dispose" ? window.panel.dispose() : window.dispatchEvent(new Event(action))),
        action,
      );
      if (state === "loading") await complete(page, fixtures.ready.output);
      assert.equal(await renderedText(page.locator("#host")), "");
    });
test("read adapter preserves query and signal, refuses auth and malformed bodies", async () => {
  const { createClientAnniversariesClient } = ui;
  let count = 0;
  const client = createClientAnniversariesClient({
    fetchImpl: async (path, init) => {
      count++;
      assert.equal(path, "/api/v1/intelligence/client-anniversary-read?horizon_days=30&limit=20&offset=0");
      if (!init) throw Error("Missing anniversary request options");
      assert.equal(init.credentials, "same-origin");
      return new Response(JSON.stringify(fixtures.ready.output), { status: 200 });
    },
  });
  assert.deepEqual(await client.read(), fixtures.ready.output);
  assert.equal(count, 1);
  const unavailable = createClientAnniversariesClient({
    fetchImpl: async () => new Response(JSON.stringify(fixtures.unavailable.output), { status: 503 }),
  });
  assert.deepEqual(await unavailable.read(), fixtures.unavailable.output);
  for (const status of [401, 403, 503])
    await assert.rejects(
      createClientAnniversariesClient({ fetchImpl: async () => new Response("{}", { status }) }).read(),
    );
  await assert.rejects(createClientAnniversariesClient({ fetchImpl: async () => new Response("{}") }).read());
});
test("boundary refuses oversized slices, changed query, invalid coverage, dates, ordering and row types", () => {
  const ready = fixtures.ready.output,
    more = fixtures.more.output;
  for (const payload of [
    { ...more, rows: [...more.rows, more.rows[0]] },
    { ...ready, query: { ...ready.query, horizon_days: 31 } },
    { ...ready, query: { ...ready.query, limit: 21 } },
    { ...ready, query: { ...ready.query, offset: 20 } },
    { ...ready, coverage: { ...ready.coverage, complete: false } },
    { ...ready, coverage: { ...ready.coverage, scanned: 1002 } },
    { ...ready, timezone: "UTC" },
    { ...ready, rows: [{ ...ready.rows[0], closed_on: "2020-02-30" }] },
    { ...ready, rows: [{ ...ready.rows[0], years: "6" }] },
    { ...ready, rows: [ready.rows[0], ready.rows[0]] },
    { ...more, rows: [...more.rows].reverse() },
  ])
    assert.throws(() => ui.parseClientAnniversaries(payload));
});
for (const [value, text] of [
  [fixtures.empty.output, "None in the first 20."],
  [fixtures.unavailable.output, "Closing anniversaries are unavailable."],
  [fixtures.needs_input.output, "Closing anniversaries need input."],
  [{}, "Closing anniversaries unavailable."],
] satisfies [unknown, string][])
  test(`page opens directly into ${text}`, async (t) => {
    const page = await open(t);
    await complete(page, value);
    await page.getByText(text, { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.reads), 1);
  });

for (const [date, width, label] of [
  ["2025-06-12", 1440, "Jun 12, 2025"],
  ["", 390, "the switch"],
] satisfies [string, number, string][]) {
  test(`Closing anniversaries shows cutoff coverage inside its panel at ${width}px`, async (t) => {
    const page = await open(t, { width, cutover: date });
    const panel = page.getByRole("region", { name: "Closing anniversaries", exact: true });
    await panel.getByText(`Covers deals closed before ${label}.`, { exact: true }).waitFor({ timeout: 2500 });
    await complete(page, fixtures.ready.output);
    await panel.locator("tbody tr").first().waitFor();
    assert.doesNotMatch(await renderedText(panel), /scanned|skipped invalid/i);
  });
}
