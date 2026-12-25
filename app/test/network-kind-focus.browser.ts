import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { chromium } from "./browser-harness.ts";

type NetworkNode = { id: string; kind: string; record_id: string; name: string };
type Link = { id: string; from: string; to: string; via?: string | null; kind: string };
type Recording = {
  observed_at: string;
  valid_until: string;
  nodes: NetworkNode[];
  edges: Link[];
  suggestions: Link[];
  referrals: { node_id: string }[];
};
type Kind = "vendor" | "client" | "lead" | "deal" | "contact";
type NetworkParser = { validNetwork(value: unknown): boolean };

const {
  filterNetwork,
  validNetwork,
}: NetworkParser & {
  filterNetwork(
    value: Recording,
    filters: { kind: Kind; q?: string; territory?: string; vertical?: string },
  ): Recording;
} = await import(new URL("../src/ui/js/relationship-network-model.ts", import.meta.url).href);

declare const window: Window &
  typeof globalThis & {
    __network: { dispose(): void };
  };

const root = new URL("../", import.meta.url);
const recording: Recording = JSON.parse(
  readFileSync(new URL("test/fixtures/network-kind-focus/recordings.json", root), "utf8"),
);
const provenance: { parser_sha256: string; recordings_sha256: string } = JSON.parse(
  readFileSync(new URL("test/fixtures/network-kind-focus/provenance.json", root), "utf8"),
);
const parserBytes = readFileSync(new URL("test/fixtures/network-kind-focus/producer.txt", root));
const parser: Promise<NetworkParser> = import(`data:text/javascript;base64,${parserBytes.toString("base64")}`);
assert.equal(createHash("sha256").update(parserBytes).digest("hex"), provenance.parser_sha256);
test("fixture passes pinned exact production parser", async () => assert.ok((await parser).validNetwork(recording)));
assert.ok(validNetwork(recording));
assert.equal(
  createHash("sha256")
    .update(readFileSync(new URL("test/fixtures/network-kind-focus/recordings.json", root)))
    .digest("hex"),
  provenance.recordings_sha256,
);

const expectedIds = {
  vendor: ["party:demo-lender", "party:demo-build"],
  client: ["party:demo-client", "party:demo-therapy"],
  lead: ["party:demo-lead"],
  deal: ["deal:demo-won", "deal:demo-open", "deal:demo-lost"],
  contact: [],
};
const expectedCoastIds = {
  vendor: ["party:demo-lender", "party:demo-build"],
  client: ["party:demo-client"],
  lead: ["party:demo-lead"],
  deal: ["deal:demo-won", "deal:demo-open"],
  contact: [],
};
for (const kind of ["vendor", "client", "lead", "deal", "contact"] satisfies Kind[])
  test(`kind ${kind} intersects before pruning complete paths`, () => {
    const view = filterNetwork(recording, { kind });
    assert.deepEqual(
      view.nodes.map((n) => n.id),
      expectedIds[kind],
    );
    const ids = new Set(view.nodes.map((n) => n.id));
    const keep = (e: Link) => ids.has(e.from) && ids.has(e.to) && (!e.via || ids.has(e.via));
    assert.deepEqual(view.edges, recording.edges.filter(keep));
    assert.deepEqual(view.suggestions, recording.suggestions.filter(keep));
    assert.deepEqual(
      view.referrals,
      recording.referrals.filter((r) => ids.has(r.node_id)),
    );
    assert.equal(filterNetwork(recording, { kind, q: "no matching subject" }).nodes.length, 0);
    assert.deepEqual(
      filterNetwork(recording, { kind, territory: "Demo Coast", vertical: "dental", q: "Demo" }).nodes.map((n) => n.id),
      expectedCoastIds[kind],
    );
  });

test("kind removes introductions through a filtered intermediary without shortening the path", async () => {
  const data = structuredClone(recording);
  const intro = data.suggestions[0];
  if (!intro) throw Error("Missing network introduction");
  const from = data.nodes.find((n) => n.id === intro.from);
  const to = data.nodes.find((n) => n.id === intro.to);
  const via = data.nodes.find((n) => n.kind === "client");
  const edge = data.edges.find((e) => e.id === intro.id);
  if (!from || !to || !via || !edge) throw Error("Incomplete introduction path");
  from.kind = "vendor";
  to.kind = "vendor";
  intro.via = via.id;
  edge.via = intro.via;
  assert.ok((await parser).validNetwork(data));
  const view = filterNetwork(data, { kind: "vendor" });
  assert.ok(view.nodes.some((n) => n.id === intro.from));
  assert.ok(view.nodes.some((n) => n.id === intro.to));
  assert.ok(!view.edges.some((e) => e.id === intro.id));
  assert.deepEqual(view.suggestions, []);
});

type Assets = Map<string, { body: Buffer; contentType?: string; type?: string }>;
let cachedAssets: Assets | undefined;

async function open(t: TestContext, width = 1440, theme = "light") {
  cachedAssets ||= await appAssetSnapshot();
  const assets: Assets = cachedAssets;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.clock.install({ time: new Date() });
  await page.addInitScript(
    (theme) =>
      localStorage.setItem(
        "doctorcre.visual-preferences",
        JSON.stringify({ theme, walkthroughSeen: { joe: true, dell: true } }),
      ),
    theme,
  );
  let reads = 0;
  let mode: "ok" | "fail" | "auth" | "many" | "malformed" | "empty" = "ok";
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://localhost") return route.abort();
    if (url.pathname === "/api/v1/business/relationships") {
      reads++;
      if (mode === "fail" || mode === "auth")
        return route.fulfill({ status: mode === "auth" ? 403 : 503, json: { error: "unavailable" } });
      const data = structuredClone(recording);
      data.observed_at = await page.evaluate(() => new Date().toISOString());
      data.valid_until = new Date(Date.parse(data.observed_at) + 120000).toISOString();
      if (mode === "many") {
        const lender = data.nodes[0];
        if (!lender) throw Error("Missing demo lender");
        for (let i = 0; i < 20; i++) {
          const id = `party:extra-${i}`;
          data.nodes.push({ ...lender, id, record_id: id, name: `Demo Extra ${i}` });
          data.edges.push({ id: `example-link-${i}`, from: lender.id, to: id, via: null, kind: "works_with" });
        }
      }
      if (mode === "malformed") {
        const first = data.nodes[0];
        if (!first) throw Error("Missing node to corrupt");
        first.kind = "invented";
      }
      if (mode === "empty") Object.assign(data, { nodes: [], edges: [], suggestions: [], referrals: [] });
      return route.fulfill({ json: data });
    }
    if (["/auth/session", "/api/system-work/session"].includes(url.pathname))
      return route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } });
    if (url.pathname.startsWith("/api/") || url.pathname === "/mcp")
      return route.fulfill({ status: 503, json: { error: "unavailable" } });
    const asset = assets.get(url.pathname === "/relationships" ? "/relationships.html" : url.pathname);
    const contentType = asset?.contentType || asset?.type;
    return asset
      ? route.fulfill({
          body:
            url.pathname === "/js/ui-relationship-network.generated.js"
              ? asset.body.toString().replace(/\b\w+\(\{document,window,client:\w+\}\)/, "window.__network = $&")
              : asset.body,
          ...(contentType ? { contentType } : {}),
        })
      : route.fulfill({ status: 404, body: "" });
  });
  return { page, errors, reads: () => reads, mode: (v: typeof mode) => (mode = v) };
}
const rows = "#networkNodes [data-node]";
/** Filter opens a menu; the kind control exists only while it is open. */
const filters = async (page: Page) => {
  if (!(await page.locator("#networkKind").count())) await page.locator("#networkFilter").click();
  await page.locator("#networkKind").waitFor();
};
/** Escape in the search field clears it first, so the menu closes from its trigger. */
const closeMenu = async (page: Page) => {
  await page.locator("#networkFilter").focus();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".v2-popover:popover-open"));
};
for (const width of [390, 1440])
  for (const theme of ["light", "dark"] satisfies ("light" | "dark")[])
    test(`kind restore select reset views refresh keyboard ${width} ${theme}`, async (t) => {
      const h = await open(t, width, theme),
        { page } = h;
      await page.goto("http://localhost/relationships?mode=live&earlier=1&kind=vendor");
      await page.locator(rows).first().waitFor({ state: "attached" });
      await filters(page);
      const select = page.getByLabel("Relationship kind", { exact: true });
      assert.equal(await select.inputValue(), "vendor");
      assert.equal(await page.locator(rows).count(), 2);
      assert.equal(await page.locator("#networkFilterCount").textContent(), "1");
      const before = h.reads();
      await select.focus();
      await page.keyboard.press("c");
      await page.keyboard.press("Tab");
      assert.equal(await select.inputValue(), "client", "native keyboard selection changes kind");
      await select.selectOption("client");
      assert.deepEqual(
        await page.locator(rows).evaluateAll((ns) => ns.map((n) => n.dataset.node)),
        recording.nodes.filter((n) => n.kind === "client").map((n) => n.id),
      );
      await page.locator("#networkSearch").fill("no matching subject");
      assert.equal(await page.locator(rows).count(), 0);
      await page.locator("#networkSearch").fill("");
      await closeMenu(page);
      await page.locator("#referralsTab").click();
      assert.equal(new URL(page.url()).searchParams.get("kind"), "client");
      assert.equal(h.reads(), before);
      await page.locator("#networkRefresh").click();
      await page.waitForFunction(
        () => document.querySelector("#networkRefresh")?.getAttribute("aria-busy") === "false",
      );
      await filters(page);
      assert.equal(await select.inputValue(), "client");
      await page.reload();
      await page.locator(rows).first().waitFor({ state: "attached" });
      await filters(page);
      assert.equal(await select.inputValue(), "client");
      await page.locator("#networkReset").click();
      assert.equal(await select.inputValue(), "");
      assert.equal(new URL(page.url()).searchParams.has("kind"), false);
      assert.equal(await page.locator(rows).count(), recording.nodes.length);
      await closeMenu(page);
      await page.locator("#mapTab").click();
      assert.equal(await page.getByRole("tab", { name: "Network" }).getAttribute("aria-selected"), "true");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await mkdir(new URL("out/test-artifacts/network-kind-focus/", root), { recursive: true });
      await page.screenshot({ path: `out/test-artifacts/network-kind-focus/${width}-${theme}.png`, fullPage: true });
      assert.deepEqual(h.errors, []);
    });
test("invalid kind normalizes to All; malformed and empty recover; expiry and auth clear data", async (t) => {
  const h = await open(t),
    { page } = h;
  h.mode("malformed");
  const refresh = async () => {
    await page.locator("#networkRefresh").click();
    await page.waitForFunction(() => document.querySelector("#networkRefresh")?.getAttribute("aria-busy") === "false");
  };
  await page.goto("http://localhost/relationships?mode=live&earlier=1&kind=invented");
  await page.waitForFunction(() => document.querySelector<HTMLElement>("#networkNotice")?.hidden === false);
  await filters(page);
  assert.equal(await page.locator("#networkKind").inputValue(), "");
  assert.equal(new URL(page.url()).searchParams.has("kind"), false);
  assert.equal(await page.locator(rows).count(), 0);
  h.mode("empty");
  await refresh();
  assert.equal(await page.locator(rows).count(), 0);
  h.mode("ok");
  await page.locator("#networkRefresh").click();
  await page.locator(rows).first().waitFor({ state: "attached" });
  await filters(page);
  await page.locator("#networkKind").selectOption("vendor");
  h.mode("fail");
  await page.locator("#networkRefresh").click();
  await page.waitForFunction(() => document.querySelector<HTMLElement>("#networkNotice")?.hidden === false);
  assert.equal(await page.locator(rows).count(), 2);
  await page.clock.fastForward(121000);
  await page.waitForFunction((rows) => document.querySelectorAll(rows).length === 0, rows);
  h.mode("ok");
  await page.locator("#networkRefresh").click();
  await page.locator(rows).first().waitFor({ state: "attached" });
  await filters(page);
  assert.equal(await page.locator("#networkKind").inputValue(), "vendor");
  h.mode("auth");
  await page.locator("#networkRefresh").click();
  await page.waitForURL("**/public-shell/session-ended.html");
  assert.equal(await page.locator(rows).count(), 0);
  assert.deepEqual(h.errors, []);
});

test("kind clears an excluded center and resets Show more", async (t) => {
  const h = await open(t),
    { page } = h;
  h.mode("many");
  await page.goto("http://localhost/relationships?mode=live&earlier=1&node=party:demo-lender");
  const side = page.locator('[data-side="out"]');
  const cards = side.locator(".rel-node");
  await side.getByRole("button", { name: /Show .* more/ }).click();
  assert.equal(await cards.count(), 21);
  await filters(page);
  await page.locator("#networkKind").selectOption("client");
  assert.equal(await page.locator("#networkDetail").count(), 0);
  assert.equal(new URL(page.url()).searchParams.has("node"), false);
  assert.equal(await page.locator("#networkKind").evaluate((n) => n === document.activeElement), true);
  assert.equal(await page.locator(".rel-lens-focus").count(), 0);
  await page.getByRole("button", { name: /^Clients / }).waitFor();
  await page.locator("#networkKind").selectOption("vendor");
  await closeMenu(page);
  await page.getByRole("button", { name: /^Other vendors / }).click();
  await page.getByRole("button", { name: /^Demo Healthcare Lending/ }).click();
  await side.getByRole("button", { name: "Show 14 more" }).waitFor();
  assert.equal(await cards.count(), 6);
});
for (const phase of ["initial load", "ready", "refresh"])
  test(`disposal during ${phase} ignores late completion and retires local control`, async (t) => {
    const h = await open(t),
      { page } = h;
    if (phase !== "initial load") {
      await page.goto("http://localhost/relationships?mode=live&earlier=1");
      await page.locator("#networkNodes [data-node]").first().waitFor({ state: "attached" });
    }
    const { promise: gate, resolve: release } = Promise.withResolvers<void>();
    t.after(() => release());
    const { promise: pending, resolve: requested } = Promise.withResolvers<void>();
    await page.route("**/api/v1/business/relationships*", async (route) => {
      requested();
      await gate;
      await route.fallback().catch(() => {});
    });
    if (phase === "initial load") await page.goto("http://localhost/relationships?mode=live&earlier=1");
    else if (phase === "refresh") await page.locator("#networkRefresh").click();
    else requested();
    await pending;
    await page
      .evaluate(() => window.__network.dispose())
      .catch((error) => {
        release();
        throw error;
      });
    const before = await page.locator("#networkNodes").textContent();
    release();
    await page.waitForTimeout(100);
    assert.equal(await page.locator("#networkKind").count(), 0);
    assert.equal(await page.locator("#networkNodes").textContent(), before);
    assert.deepEqual(h.errors, []);
  });
