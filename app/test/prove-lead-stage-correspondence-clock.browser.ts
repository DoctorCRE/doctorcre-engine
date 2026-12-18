import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { init, parse } from "es-module-lexer";
import type { Page } from "playwright";
import type { Descriptor } from "../scripts/fixture-http.ts";
import { startFixture } from "../scripts/fixture-http.ts";
import { uiAssets } from "../scripts/ui-bundle.ts";
import worker from "../src/worker.ts";
import { chromium } from "./browser-harness.ts";
import type { routeLeads as routeLeadsFixture } from "./leads-browser-fixture.ts";
import { moduleExports, required } from "./test-values.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
await init;
const builtAssets = await uiAssets((path) => readFile(resolve(root, path)));
async function fixture(t: TestContext, mode?: string) {
  const assets = new Map<string, Buffer>(),
    pending = ["/js/ui-leads-model.generated.js", "/js/ui-leads-client.generated.js"];
  while (pending.length) {
    const path = required(pending.shift());
    if (assets.has(path)) continue;
    const built = builtAssets.get(path.slice(1));
    let bytes: Buffer;
    if (built) {
      bytes = built;
    } else {
      const absolute = resolve(root, `.${decodeURIComponent(path)}`);
      assert.ok(absolute.startsWith(root.endsWith(sep) ? root : root + sep));
      bytes = await readFile(absolute);
    }
    assets.set(path, bytes);
    for (const dependency of parse(bytes.toString())[0]) {
      if (dependency.d !== -1) continue;
      assert.ok(dependency.n, "fixture graph has only resolved imports");
      const url = new URL(dependency.n, `http://localhost${path}`);
      assert.equal(url.origin, "http://localhost");
      pending.push(url.pathname);
    }
    assert.ok(assets.size <= 32);
  }
  if (mode === "assertion") {
    const broken = await uiAssets(async (path) => {
      const source = await readFile(resolve(root, path), "utf8");
      if (path !== "src/ui/js/leads-model.ts") return source;
      const faulty = source.replace("day <= monthDays", "day <= 31");
      assert.notEqual(faulty, source, "assertion fixture replaces timestamp admission");
      return faulty;
    });
    assets.set("/js/ui-leads-model.generated.js", required(broken.get("js/ui-leads-model.generated.js")));
  }
  if (mode === "foreign") {
    assets.set("/js/ui-leads-model.generated.js", Buffer.from('import "https://foreign.invalid/module.js";'));
  }
  const manifest = {
    schema: "doctorcre-static-artifact.v1",
    repository: "jbookout/doctorcre-app",
    source_commit: "1".repeat(40),
    files: [...assets].map(([path, bytes]) => ({ path: path.slice(1), bytes: bytes.length, sha256: hash(bytes) })),
  };
  if (mode === "canonical") manifest.repository = "DoctorCRE/doctorcre-app";
  if (mode === "unrelated") manifest.repository = "DoctorCRE/other";
  const routes = new Map<string, Descriptor | { sequence: Descriptor[] }>(
    [...assets].map(([path, body]) => [
      path,
      mode === "unavailable"
        ? { status: 404 }
        : mode === "auth"
          ? { status: 401 }
          : { contentType: "text/javascript", body: mode === "hash" ? "export const wrong=true" : body },
    ]),
  );
  routes.set("/artifact-manifest.json", { contentType: "application/json", body: JSON.stringify(manifest) });
  const identity = async (sha: string) => ({
    contentType: "application/json",
    body:
      mode === "identity"
        ? "{}"
        : await (
            await worker.fetch(new Request("http://localhost/app-release"), {
              APP_ENV: "production",
              GIT_SHA: sha.repeat(40),
            })
          ).text(),
  });
  routes.set("/app-release", {
    sequence: [await identity("1"), await identity(mode === "release-change" ? "2" : "1")],
  });
  if (mode === "timeout") routes.set("/app-release", { hold: "timeout" });
  const server = await startFixture({ routes });
  t.after(() => server.close());
  return {
    origin: server.origin,
    get seen() {
      return server.requests.map((req) => [req.method, req.target]);
    },
    assets,
  };
}
async function cli(origin: string, timeout = "30000") {
  const child = spawn(
    process.execPath,
    ["scripts/prove-lead-stage-correspondence-clock.ts", "--origin", origin, "--timeout-ms", timeout],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "",
    stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const [code]: unknown[] = await once(child, "close");
  return { code, receipt: JSON.parse(stdout.trim()), stderr };
}
test("lead clock CLI proves exact deployed modules and contract-checked fixtures", async (t) => {
  const f = await fixture(t);
  const { code, receipt } = await cli(f.origin);
  assert.equal(code, 0, JSON.stringify(receipt));
  assert.equal(receipt.release.service, "doctorcre-app");
  assert.equal(receipt.release.environment, "production");
  assert.equal(receipt.release.source_commit, "1".repeat(40));
  assert.ok(receipt.assertions.includes("fractional future evidence excluded 2026-03-10T12:00:00.000001Z"));
  assert.ok(receipt.assertions.includes("exact fractional ordering before three-entry limit"));
  assert.ok(receipt.assertions.length > 50);
  assert.equal(receipt.assets.length, f.assets.size);
  for (const asset of receipt.assets)
    assert.equal(asset.sha256, hash(required(f.assets.get(new URL(asset.url).pathname))));
  assert.ok(receipt.requests <= 35);
  assert.ok(f.seen.every(([method]) => method === "GET"));
});
for (const [mode, expected] of [
  ["assertion", 1],
  ["foreign", 1],
  ["hash", 1],
  ["identity", 78],
  ["unavailable", 78],
  ["auth", 78],
  ["timeout", 78],
  ["release-change", 1],
] as const)
  test(`lead clock CLI refuses ${mode}`, async (t) => {
    const f = await fixture(t, mode);
    const { code, receipt } = await cli(f.origin, mode === "timeout" ? "100" : "30000");
    assert.equal(code, expected, JSON.stringify(receipt));
    assert.notEqual(receipt.status, "passed");
    assert.ok(f.seen.length <= 35);
    if (mode === "assertion") assert.match(receipt.error, /invalid instant requires explanation 2026-02-31T12:00:00Z/);
  });

for (const width of [390, 1280])
  test(`lead clock UI rejects malformed detail and recovers with focused explanation at ${width}`, async (t) => {
    const { routeLeads } = moduleExports<{
      routeLeads(
        page: Page,
        options: NonNullable<Parameters<typeof routeLeadsFixture>[1]> & { onWrite(params: unknown): void },
      ): Promise<void>;
    }>(await import(new URL("./leads-browser-fixture.ts", import.meta.url).href), { routeLeads: "function" });
    const { detail } = await import("./leads-workspace-fixture.ts");
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    let mode = "malformed";
    const writes: unknown[] = [];
    await routeLeads(page, {
      onWrite: (p) => writes.push(p),
      getDetail: (row) => ({
        ...detail(row),
        correspondence:
          mode === "malformed"
            ? [{ id: "synthetic", kind: "email_in", occurred_at: "2026-02-31T12:00:00Z" }]
            : mode === "usable"
              ? detail(row).correspondence
              : [],
      }),
    });
    await page.goto("http://localhost/leads");
    await page.locator("#leadFilter").click();
    await page.locator("#stageFilter").selectOption("outreach_active");
    await page.keyboard.press("Escape");
    const open = page.locator(".lead-open").first();
    await open.focus();
    await page.keyboard.press("Alt+ArrowRight");
    await page.locator("#stageError:visible").waitFor();
    assert.equal(await page.locator("#saveStage").isDisabled(), true);
    assert.equal(await page.locator("#stageQuestions textarea").count(), 0);
    await page.locator("#closeStage").click();
    mode = "missing";
    await open.focus();
    await page.keyboard.press("Alt+ArrowRight");
    const answer = page.locator("#stageQuestions textarea");
    await answer.waitFor();
    assert.match(required(await page.locator("#stageQuestions").textContent()), /What contact has taken place/);
    assert.equal(await answer.evaluate((node) => node === document.activeElement), true);
    assert.equal(await page.locator("#saveStage").isDisabled(), false);
    await page.locator("#closeStage").click();
    mode = "usable";
    await open.focus();
    await page.keyboard.press("Alt+ArrowRight");
    await page.locator("#stageContext .stage-evidence b").first().waitFor();
    assert.equal(await page.locator("#stageQuestions textarea").count(), 0);
    assert.equal(await page.locator("#saveStage").isDisabled(), false);
    await page.locator("#closeStage").click();
    assert.deepEqual(writes, []);
  });

for (const [mode, expected] of [
  ["canonical", 0],
  ["unrelated", 78],
] as const)
  test(`manifest repository ${mode}`, async (t) => {
    const f = await fixture(t, mode),
      result = await cli(f.origin);
    assert.equal(result.code, expected, JSON.stringify(result));
  });
