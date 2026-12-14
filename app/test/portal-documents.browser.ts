import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";
import type { Page } from "playwright";
import type { DocumentsTransport } from "../src/ui/portal/documents.tsx";
import { chromium, settles } from "./browser-harness.mjs";

const renderedText = "innerText";

type Material = { title: string; content: string; download_url?: string };
type Fixture = { portal: { slug: string; internal_note?: string; materials: Material[] } };
type Result = Awaited<ReturnType<DocumentsTransport>>;
type MaterialsRequest = { signal: AbortSignal; resolve(result: Result): void; reject(error: Error): void };

declare const window: Window &
  typeof globalThis & {
    requests: MaterialsRequest[];
    mount(portalSlug?: string, sessionScope?: string): void;
    unmount(): void;
  };

const fixture: Fixture = JSON.parse(readFileSync("test/fixtures/portal-documents/authorized.json", "utf8"));
const bundle = await build({
  stdin: {
    contents: `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Documents } from './src/ui/portal/documents';
const root = createRoot(document.getElementById('root'));
window.requests = [];
const transport = ({slug, signal}) => new Promise((resolve, reject) => window.requests.push({slug, signal, resolve, reject}));
window.mount = (portalSlug = 'example-health', sessionScope = 'session-one') => root.render(React.createElement(Documents, {portalSlug, sessionScope, transport}));
window.unmount = () => root.unmount();
window.mount();`,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  bundle: true,
  write: false,
  format: "iife",
  define: { "process.env.NODE_ENV": '"production"' },
});

const [script] = bundle.outputFiles;
if (!script) throw Error("Missing portal documents bundle");
const scriptText = script.text;

async function setup(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  { width = 390, theme = "light" }: { width?: number; theme?: "light" | "dark" } = {},
) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
  await page.route("http://localhost/documents", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html style="color-scheme:${theme}"><meta name="viewport" content="width=device-width"><style>body{font:16px system-ui;margin:24px}button{min-height:44px}h3{margin-bottom:8px}</style><div id="root"></div></html>`,
    }),
  );
  await page.goto("http://localhost/documents");
  await page.addScriptTag({ content: scriptText });
  await page.waitForFunction(() => window.requests.length === 1);
  return page;
}
async function resolve(page: Page, result: Result) {
  await page.evaluate((result) => {
    const request = window.requests.at(-1);
    if (!request) throw Error("Missing materials request");
    request.resolve(result);
  }, result);
}
const received = (payload: Fixture): Result => ({ kind: "received", payload });
const empty = { ...fixture, portal: { ...fixture.portal, materials: [] } };

test("Documents renders safe shared text at phone and desktop widths in both themes", async () => {
  const browser = await chromium.launch();
  try {
    for (const width of [390, 1280])
      for (const theme of ["light", "dark"] satisfies ("light" | "dark")[]) {
        const page = await setup(browser, { width, theme });
        const input = structuredClone(fixture);
        const material = input.portal.materials[0];
        if (!material) throw Error("Missing first portal material");
        input.portal.internal_note = "Never visible internal note";
        material.content = "<img src=x onerror=alert(1)>\nhttps://example.test/private";
        material.download_url = "https://example.test/cached";
        await resolve(page, received(input));
        await page.getByRole("heading", { name: "Example floor plan" }).waitFor();
        assert.equal(await page.getByRole("article").count(), 3);
        assert.equal(await page.getByText("Document", { exact: true }).count(), 1);
        assert.equal(await page.getByText("Generated deliverable · Report", { exact: true }).count(), 1);
        assert.equal(await page.locator("a,img,input,form").count(), 0);
        assert.equal(await page.getByText("File unavailable.", { exact: true }).count(), 3);
        assert.ok(!(await page.locator("body")[renderedText]()).includes("Never visible"));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
        mkdirSync("out/test-artifacts/portal-documents", { recursive: true });
        await page.screenshot({ path: `out/test-artifacts/portal-documents/${width}-${theme}.png`, fullPage: true });
        await page.close();
      }
  } finally {
    await browser.close();
  }
});

test("every refusal replaces stale material and refresh returns to loading without fan-out", async () => {
  const browser = await chromium.launch();
  try {
    const page = await setup(browser);
    const cases: [Result, string][] = [
      [received(empty), "No materials are shared"],
      [{ kind: "refused" }, "not available to this portal session"],
      [{ kind: "expired" }, "session has expired"],
      [{ kind: "withdrawn" }, "have been withdrawn"],
      [{ kind: "unavailable" }, "temporarily unavailable"],
      [
        received({ ...fixture, portal: { ...fixture.portal, slug: "second-portal" } }),
        "not available to this portal session",
      ],
    ];
    for (const [result, message] of cases) {
      await resolve(page, received(fixture));
      await page.getByRole("heading", { name: "Example floor plan" }).waitFor();
      const before = await page.evaluate(() => window.requests.length);
      await page.getByRole("button", { name: "Refresh materials" }).click();
      await page.waitForFunction((count) => window.requests.length === count + 1, before);
      assert.equal(await page.getByRole("article").count(), 0);
      assert.equal(await page.getByRole("button").isDisabled(), true);
      assert.equal(await page.evaluate(() => window.requests.length), before + 1);
      await resolve(page, result);
      await settles(async () => assert.match(await page.getByRole("status")[renderedText](), new RegExp(message)));
      assert.equal(await page.locator("a,article").count(), 0);
      await page.getByRole("button").click();
      await page.waitForFunction((count) => window.requests.length === count + 2, before);
    }
    await page.evaluate(() => {
      const request = window.requests.at(-1);
      if (!request) throw Error("Missing materials request");
      request.reject(Error("Synthetic failure"));
    });
    await settles(async () => assert.match(await page.getByRole("status")[renderedText](), /temporarily unavailable/));
  } finally {
    await browser.close();
  }
});

test("withdrawn item disappears and another portal session cannot restore late text or a cached link", async () => {
  const browser = await chromium.launch();
  try {
    const page = await setup(browser);
    await resolve(page, received(fixture));
    await page.getByRole("heading", { name: "Example floor plan" }).waitFor();
    await page.getByRole("button").click();
    await page.waitForFunction(() => window.requests.length === 2);
    await resolve(
      page,
      received({ ...fixture, portal: { ...fixture.portal, materials: fixture.portal.materials.slice(1) } }),
    );
    await page.getByRole("heading", { name: "Example report" }).waitFor();
    assert.equal(await page.getByRole("heading", { name: "Example floor plan" }).count(), 0);
    await page.getByRole("button").click();
    await page.waitForFunction(() => window.requests.length === 3);
    await page.evaluate(() => window.mount("second-portal", "session-two"));
    await page.waitForFunction(() => window.requests.length === 4);
    assert.equal(await page.evaluate(() => window.requests[2]?.signal.aborted), true);
    await page.evaluate((payload) => {
      const request = window.requests[2];
      if (!request) throw Error("Missing prior materials request");
      request.resolve({ kind: "received", payload });
    }, fixture);
    await resolve(page, received(fixture));
    await settles(async () => assert.match(await page.getByRole("status")[renderedText](), /not available/));
    assert.equal(await page.locator("article,a").count(), 0);
    await page.evaluate(() => window.mount("example-health", "new-session"));
    await page.waitForFunction(() => window.requests.length === 5);
    assert.equal(await page.getByRole("article").count(), 0);
    await page.evaluate(() => window.unmount());
    assert.equal(await page.evaluate(() => window.requests[4]?.signal.aborted), true);
  } finally {
    await browser.close();
  }
});

test("hidden pages clear text and timeout aborts without automatic retry", async () => {
  const browser = await chromium.launch();
  try {
    const page = await setup(browser);
    await resolve(page, received(fixture));
    await page.getByRole("heading", { name: "Example floor plan" }).waitFor();
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await settles(async () => assert.equal(await page.getByRole("article").count(), 0));
    assert.equal(await page.evaluate(() => window.requests[0]?.signal.aborted), true);
    await page.clock.install();
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForFunction(() => window.requests.length === 2);
    await page.clock.fastForward(10001);
    await settles(async () => assert.match(await page.getByRole("status")[renderedText](), /temporarily unavailable/));
    assert.equal(await page.evaluate(() => window.requests[1]?.signal.aborted), true);
    await resolve(page, received(fixture));
    await page.clock.fastForward(20000);
    assert.equal(await page.evaluate(() => window.requests.length), 2);
    assert.equal(await page.locator("article,a").count(), 0);
  } finally {
    await browser.close();
  }
});

test("padded contract-limit titles and content keep unrelated authorized entries visible", async () => {
  const browser = await chromium.launch();
  try {
    for (const width of [390, 1280])
      for (const theme of ["light", "dark"] satisfies ("light" | "dark")[]) {
        const page = await setup(browser, { width, theme });
        const input = structuredClone(fixture);
        const [first, second] = input.portal.materials;
        if (!first || !second) throw Error("Missing portal materials");
        first.title = ` ${"🩺".repeat(200)} `;
        second.content = ` ${"a".repeat(10000)} `;
        await resolve(page, received(input));
        await settles(async () => assert.equal(await page.getByRole("article").count(), 3));
        assert.equal(await page.getByRole("heading", { level: 3 }).first().textContent(), first.title);
        assert.equal(await page.getByRole("article").nth(1).locator("p").nth(1).textContent(), second.content);
        assert.equal(await page.getByRole("heading", { name: "Example tour" }).count(), 1);
        assert.equal(await page.locator("a,img,input,form").count(), 0);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.close();
      }
  } finally {
    await browser.close();
  }
});

test("hiding a loading page aborts and discards its late response before a fresh visible read", async () => {
  const browser = await chromium.launch();
  try {
    const page = await setup(browser);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await settles(async () => assert.match(await page.getByRole("status")[renderedText](), /Return to this page/));
    assert.equal(await page.evaluate(() => window.requests[0]?.signal.aborted), true);
    await resolve(page, received(fixture));
    assert.equal(await page.getByRole("article").count(), 0);
    assert.equal(await page.getByRole("button").isDisabled(), true);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForFunction(() => window.requests.length === 2);
    assert.equal(await page.getByRole("article").count(), 0);
    await resolve(page, received(fixture));
    await page.getByRole("heading", { name: "Example floor plan" }).waitFor();
    assert.equal(await page.getByRole("article").count(), 3);
  } finally {
    await browser.close();
  }
});
