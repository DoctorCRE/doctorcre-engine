import { randomUUID } from "node:crypto";
import { type Browser, test as base, type Cookie, type WebRoute } from "@e2e-dev/web";
import { type App, expect } from "e2e";

export async function openSearch(app: Pick<App, "open">, browser: Browser) {
  await app.open("/search?q=Demo");
  await expect(browser.locator(".search-row").first()).toBeVisible();
}

export async function refuseReads(app: Pick<App, "baseUrl">, browser: Browser, status = 503) {
  const origin = new URL(String(app.baseUrl)).origin;
  const code = status === 401 ? "unauthorized" : "temporarily_unavailable";
  const reject = (route: WebRoute) =>
    route.fulfill({
      status,
      json: { ok: false, error: code, code },
    });
  await browser.route(`${origin}/api/**`, reject);
  await browser.route(`${origin}/mcp`, reject);
}

export async function paintedText(browser: Browser, selector: string) {
  return browser.evaluate((selector) => {
    const node = document.querySelector<HTMLElement>(selector);
    if (!node) return { found: false, full: false };
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    const clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    for (let p: HTMLElement | null = node; p; p = p.parentElement) {
      const s = getComputedStyle(p),
        b = p.getBoundingClientRect();
      if (s.display === "none" || s.visibility === "hidden") return { found: true, full: false };
      if (["hidden", "clip", "scroll", "auto"].includes(s.overflowX)) {
        clip.left = Math.max(clip.left, b.left);
        clip.right = Math.min(clip.right, b.right);
      }
      if (["hidden", "clip", "scroll", "auto"].includes(s.overflowY)) {
        clip.top = Math.max(clip.top, b.top);
        clip.bottom = Math.min(clip.bottom, b.bottom);
      }
    }
    const full =
      rects.length > 0 &&
      rects.every(
        (r) =>
          r.left >= clip.left - 1 && r.top >= clip.top - 1 && r.right <= clip.right + 1 && r.bottom <= clip.bottom + 1,
      );
    const renderedText = "innerText";
    return {
      found: true,
      full,
      text: node[renderedText],
      clip,
      rects: rects.map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height })),
    };
  }, selector);
}

export async function textContrast(browser: Browser, selector: string) {
  return browser.evaluate((selector) => {
    const node = document.querySelector<HTMLElement>(selector);
    if (!node) return { found: false, ratio: 0 };
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    // The regression runner uses Chromium with a fresh canvas and no competing context.
    const context = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
    type RGB = [number, number, number];
    const rgba = (value: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
      return { r, g, b, alpha: a / 255 };
    };
    const chain = [];
    for (let p: HTMLElement | null = node; p; p = p.parentElement) chain.push(p);
    let bg: RGB = [255, 255, 255];
    const backgrounds = [];
    for (const p of chain.reverse()) {
      const { backgroundColor, backgroundImage } = getComputedStyle(p);
      const { r, g, b, alpha } = rgba(backgroundColor);
      backgrounds.push({ tag: p.tagName, id: p.id, color: backgroundColor, image: backgroundImage });
      const blend = (channel: number, under: number) => channel * alpha + under * (1 - alpha);
      bg = [blend(r, bg[0]), blend(g, bg[1]), blend(b, bg[2])];
    }
    const linear = (channel: number) => {
      const v = channel / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    const luminance = ([r, g, b]: RGB) => linear(r) * 0.2126 + linear(g) * 0.7152 + linear(b) * 0.0722;
    const foreground = getComputedStyle(node).color;
    const { r, g, b } = rgba(foreground);
    const foregroundLuminance = luminance([r, g, b]);
    const backgroundLuminance = luminance(bg);
    const renderedText = "innerText";
    return {
      found: true,
      text: node[renderedText],
      foreground,
      background: bg,
      backgrounds,
      ratio:
        (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
        (Math.min(foregroundLuminance, backgroundLuminance) + 0.05),
    };
  }, selector);
}

export async function proveVisibleFailure(browser: Browser, selector: string) {
  const painted = await paintedText(browser, selector);
  expect(painted.found, "the failure feedback exists").toBe(true);
  expect(painted.full, JSON.stringify(painted)).toBe(true);
  expect(
    painted.rects?.some((r) => r.width > 80 && r.height > 10),
    "failure feedback occupies a readable rendered area",
  ).toBe(true);
}

export function reproTest() {
  base.beforeEach(async ({ app, browser }) => {
    const origin = new URL(String(app.baseUrl)).origin;
    await browser.route("**/*", async (route) => {
      const url = new URL(route.request.url);
      if (url.origin === origin) return route.continue();
      if (url.href === "http://127.0.0.1:4682/api/state" && route.request.method === "GET") {
        return route.fulfill({ json: { state: "idle" } });
      }
      if (["fonts.googleapis.com", "fonts.gstatic.com"].includes(url.hostname)) return route.abort();
      await route.abort();
      throw new Error(`Unexpected regression request outside fixture origin: ${url.href}`);
    });
    const response = await fetch(new URL("/api/test/seed", app.baseUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ namespace: `fix-${randomUUID()}`, viewer: "joe", variant: "realistic" }),
    });
    if (!response.ok) throw new Error(`Fixture seed failed: ${response.status}`);
    const seeded: { cookie: Cookie } = await response.json();
    await browser.setCookies([seeded.cookie]);
  });
  base.afterEach(async ({ app }) => {
    await app.screenshot("verification-state");
  });
  return base;
}
