import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { z } from "zod";
import { type Descriptor, startFixture } from "../scripts/fixture-http.ts";
import { uiAssets } from "../scripts/ui-bundle.ts";
import worker from "../src/worker.ts";
import { proofAssetSnapshot } from "./proof-asset-snapshot.ts";
import { required } from "./test-values.ts";

type DeadlineOptions = { options(args: string[]): unknown };
function isDeadlineOptions(value: unknown): value is DeadlineOptions {
  return typeof value === "object" && value !== null && "options" in value && typeof value.options === "function";
}
const proof: unknown = await import(new URL("../scripts/prove-deal-deadline-central-day.ts", import.meta.url).href);
if (!isDeadlineOptions(proof)) throw new Error("Missing deadline proof options");
const { options } = proof;

const assertions = z.array(z.object({ passed: z.unknown() }));
const successReceipt = z.object({ assertions, assets: z.array(z.object({ sha256: z.string() })) });
const logReceipt = z.object({ assertions: assertions.optional(), error: z.string().optional() });
const timelineAsset = "/js/ui-deal-timeline.generated.js";
const timelineSource = await readFile(new URL("../src/ui/js/deal-timeline.ts", import.meta.url), "utf8");
const utcTodaySource = timelineSource.replace(
  "const today = (now: number) => businessDay(new Date(now));",
  "const today = (now: number) => new Date(now).toISOString().slice(0, 10);",
);
assert.notEqual(utcTodaySource, timelineSource, "Fixture must inject a UTC business day");
const utcTodayAsset = required(
  (
    await uiAssets((path) =>
      path === "src/ui/js/deal-timeline.ts"
        ? Promise.resolve(utcTodaySource)
        : readFile(new URL(`../${path}`, import.meta.url)),
    )
  ).get(timelineAsset.slice(1)),
);
const runner = "scripts/prove-deal-deadline-central-day.ts";
function cli(origin: string, timeout = "30000") {
  return new Promise<{ code: number | null; output: string; errors: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [runner, "--origin", origin, "--timeout-ms", timeout]);
    let output = "",
      errors = "";
    child.stdout.on("data", (b) => (output += b));
    child.stderr.on("data", (b) => (errors += b));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output, errors }));
  });
}
test("proof rejects unsafe origins and unbounded arguments", () => {
  for (const origin of ["http://example.com", "https://example.com/path", "https://user:pass@example.com"])
    assert.throws(() => options(["--origin", origin, "--timeout-ms", "30000"]));
  for (const timeout of ["0", "30001", "NaN"])
    assert.throws(() => options(["--origin", "https://example.com", "--timeout-ms", timeout]));
});

test("exact proof CLI passes deployed modules and refuses contradictions, unavailable identity and timeouts", {
  timeout: 180000,
}, async (t) => {
  const snapshot = await proofAssetSnapshot();
  let server: Awaited<ReturnType<typeof startFixture>> | undefined;
  t.after(() => server?.close());
  const scenarios: [string, number][] = [
    ["pass", 0],
    ["fail", 1],
    ["unavailable", 78],
    ["missing", 78],
    ["changed", 1],
    ["foreign", 1],
    ["cap", 1],
    ["bytes", 1],
    ["timeout", 78],
  ];
  for (const [scenario, code] of scenarios) {
    await server?.close();
    const routes = new Map<string, Descriptor | { sequence: Descriptor[] }>(snapshot);
    for (const [key, value] of snapshot) {
      let body: Buffer | string = value.body;
      if (scenario === "missing") {
        routes.set(key, { status: 404 });
        continue;
      }
      if (scenario === "bytes" && key === timelineAsset) body = Buffer.alloc(8 * 1024 * 1024 + 1, " ");
      if (key === timelineAsset) {
        if (scenario === "fail") body = utcTodayAsset;
        if (scenario === "cap") body = Array.from({ length: 21 }, (_, i) => `import './synthetic-${i}.js';`).join("\n");
        if (scenario === "foreign") body = "import 'https://foreign.invalid/module.js';";
      }
      routes.set(key, { ...value, body });
    }
    if (scenario === "cap")
      for (let i = 0; i < 21; i++)
        routes.set(`/js/synthetic-${i}.js`, { contentType: "text/javascript", body: "export const value = 1;" });
    const identity = async (sha: string) => ({
      status: scenario === "unavailable" ? 503 : 200,
      contentType: "application/json",
      body: await (
        await worker.fetch(new Request("https://fixture.invalid/app-release"), {
          APP_ENV: "production",
          GIT_SHA: sha.repeat(40),
        })
      ).text(),
      ...(scenario === "timeout" ? { hold: "timeout" } : {}),
    });
    routes.set("/app-release", { sequence: [await identity("a"), await identity(scenario === "changed" ? "b" : "a")] });
    server = await startFixture({ routes });
    const origin = server.origin;
    const result = await cli(origin, scenario === "timeout" ? "200" : "30000");
    assert.equal(result.code, code, JSON.stringify(result));
    const output: unknown = JSON.parse(result.output);
    const observation = logReceipt.parse(output);
    console.log(
      JSON.stringify({
        scenario,
        exit: result.code,
        assertions: observation.assertions?.length,
        error: observation.error,
      }),
    );
    if (code === 0) {
      const receipt = successReceipt.parse(output);
      assert.equal(receipt.assertions.length, 332);
      assert.ok(receipt.assertions.every((a) => a.passed));
      const assets = server.requests.filter((req) => req.path !== "/app-release").length;
      assert.equal(server.requests.length - assets, 2);
      assert.ok(assets <= 20);
      assert.equal(receipt.assets.length, assets);
      assert.ok(receipt.assets.every((a) => /^[a-f0-9]{64}$/.test(a.sha256)));
    }
  }
  if (!server) throw new Error("Missing deadline proof server");
  const traversal = await fetch(`${server.origin}/%2e%2e%2fpackage.json`);
  assert.equal(traversal.status, 400);
});
