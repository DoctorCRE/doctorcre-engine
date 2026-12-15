import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import type { BrowserServer, LaunchOptions } from "playwright";
import { chromium } from "playwright";
import { buildArtifact } from "../scripts/artifact.mjs";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.mjs";
import { loadFixtureAssets } from "../scripts/fixture-assets.mjs";
import type { Descriptor } from "../scripts/fixture-http.mjs";
import { startFixture } from "../scripts/fixture-http.mjs";
import { proveLoadedSearch } from "../scripts/prove-deal-documents-loaded-search.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { required } from "./test-values.ts";

test("loaded search proof executes admitted assets, fails assertions and refuses missing evidence", async (t) => {
  const artifact = temporaryDirectory("loaded-search-proof-", t);
  const built = await buildArtifact({ root: process.cwd(), outDir: artifact, commit: "1".repeat(40) });
  const assets = await loadFixtureAssets({
    root: `${artifact}/site`,
    manifest: new Map(
      built.manifest.files.filter((row) => row.path.startsWith("js/")).map((row) => ["/" + row.path, row.path]),
    ),
  });
  async function snapshot(mode?: string) {
    const responses = new Map<string, Descriptor>(assets);
    responses.set("/app-release", {
      contentType: "application/json",
      body: JSON.stringify({ service: "doctorcre-app", environment: "production", source_commit: "1".repeat(40) }),
    });
    if (mode !== "pass")
      responses.set("/js/ui-deal-documents.generated.js", {
        contentType: "text/javascript",
        body:
          mode === "broken"
            ? 'export function mountDealDocuments(){throw Error("Synthetic assertion failure")}'
            : "await new Promise(()=>{});",
      });
    const fixture = await startFixture({ routes: responses });
    t.after(() => fixture.close());
    return fixture;
  }
  for (const [scenario, synthetic, expected] of [
    ["pass", true, 0],
    ["broken", true, 1],
    ["pass", false, 78],
  ] as const) {
    await t.test(`${scenario} synthetic=${synthetic} exit ${expected}`, async () => {
      const fixture = await snapshot(scenario),
        origin = fixture.origin;
      const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            "scripts/prove-deal-documents-loaded-search.mjs",
            "--origin",
            origin,
            ...(synthetic ? ["--synthetic-only"] : []),
          ],
          { stdio: ["ignore", "pipe", "pipe"], timeout: 40000 },
        );
        let stdout = "",
          stderr = "";
        child.stdout.on("data", (data) => {
          stdout += data;
        });
        child.stderr.on("data", (data) => {
          stderr += data;
        });
        child.on("error", reject);
        child.on("close", (code) => resolve({ code, stdout, stderr }));
      });
      assert.equal(result.code, expected, result.stderr);
      await fixture.close();
      if (scenario === "pass") {
        const receipt = JSON.parse(result.stdout);
        assert.equal(receipt.observed.list_calls, 2);
        assert.equal(receipt.natural.status, "insufficient_evidence");
        assert.equal(receipt.release_before.source_commit, receipt.release_after.source_commit);
        assert.ok(receipt.assets.length > 1);
      }
    });
  }
  for (const probe of ["stalled evaluation", "late launch"]) {
    await t.test(`${probe} exits 78 with zero owned survivors`, async () => {
      const fixture = await snapshot(probe === "stalled evaluation" ? "stalled" : "pass"),
        origin = fixture.origin;
      const owned: { server?: BrowserServer; pid?: number } = {};
      let acquired = false;
      const deadline = new AbortController();
      const engine = {
        async launch(options: LaunchOptions) {
          const server = await chromium.launchServer({
            ...options,
            args: [...CHROMIUM_SAFETY_ARGS, ...(options.args || [])],
            timeout: 10000,
          });
          owned.server = server;
          owned.pid = required(server.process().pid);
          acquired = true;
          const connected = await chromium.connect(server.wsEndpoint());
          if (probe === "late launch" && !deadline.signal.aborted) await once(deadline.signal, "abort");
          return new Proxy(connected, {
            get(target, key) {
              if (key === "close")
                return async () => {
                  await connected.close();
                  await server.close();
                };
              const value = Reflect.get(target, key);
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
        },
      };
      try {
        function controlledAbortController() {
          return deadline;
        }
        const controller = t.mock.method(globalThis, "AbortController", controlledAbortController, { times: 1 });
        const proof = proveLoadedSearch({ origin, engine, timeout: 3000 });
        assert.equal(controller.mock.callCount(), 1);
        const failure = await proof.then(
          () => null,
          (error) => error,
        );
        assert.equal(failure?.exitCode, 78, failure?.message);
        assert.ok(acquired, "probe acquired a real owned browser");
        assert.throws(() => process.kill(required(owned.pid), 0), { code: "ESRCH" });
      } finally {
        await owned.server?.close();
        await fixture.close();
      }
    });
  }
});
