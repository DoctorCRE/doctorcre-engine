import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { z } from "zod";
import { type Descriptor, startFixture } from "../scripts/fixture-http.mjs";
import { uiAssets } from "../scripts/ui-bundle.mjs";

type HistoricalFitProof = {
  options(args: string[]): unknown;
  responseFixture(): Promise<{ profiles: unknown[] }>;
};
function isHistoricalFitProof(value: unknown): value is HistoricalFitProof {
  return (
    typeof value === "object" &&
    value !== null &&
    "options" in value &&
    typeof value.options === "function" &&
    "responseFixture" in value &&
    typeof value.responseFixture === "function"
  );
}
const proof: unknown = await import(
  new URL("../scripts/prove-historical-fit-session-retirement.mjs", import.meta.url).href
);
if (!isHistoricalFitProof(proof)) throw new Error("Missing historical fit proof exports");
const { options, responseFixture } = proof;
const declarationSchema = z.object({
  assertions: z.tuple([z.object({ predicate: z.string() })], z.unknown()),
  safety: z.object({ max_requests: z.number(), max_runtime_seconds: z.number(), max_records: z.number() }),
});
const receiptSchema = z.object({
  release: z.object({ service: z.string() }),
  assertions: z.array(z.string()),
  assets: z.array(z.object({ path: z.string(), sha256: z.string() })),
  bytes: z.number(),
});
const runner = "scripts/prove-historical-fit-session-retirement.mjs";
const declaration = declarationSchema.parse(
  JSON.parse(await readFile("proofs/requirements/historical-fit-session-retirement.json", "utf8")),
);
const root = resolve(".");
function cli(args: string[]) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [runner, ...args]);
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stdout, stderr }));
  });
}
test("declared command and assertions match CLI and registered response contract", async () => {
  const command = `node ${runner} --origin https://app.doctorcre.com --timeout-ms 30000`;
  assert.ok(declaration.assertions[0].predicate.includes(command));
  assert.deepEqual(options(command.split(" ").slice(2)), { origin: "https://app.doctorcre.com", timeout: 30000 });
  assert.equal(declaration.safety.max_requests, 31);
  assert.equal(declaration.safety.max_runtime_seconds, 30);
  assert.equal((await responseFixture()).profiles.length, declaration.safety.max_records);
  const help = await cli(["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /78/);
  for (const args of [
    [],
    ["--origin", "http://example.com"],
    ["--origin", "https://example.com/path"],
    ["--origin", "https://example.com", "--timeout-ms", "30001"],
    ["--origin", "https://example.com", "--unknown", "1"],
  ])
    assert.throws(() => options(args));
});
test("exact CLI flags prove fetched head and reject recoverable invalidation; unavailable and timeout exit 78", async (t) => {
  const source = await readFile("src/ui/ideal-client-profile.tsx", "utf8");
  const listener = 'addEventListener("doctorcre-session-invalidated", retire)';
  assert.ok(source.includes(listener), "mutation must replace the session retirement listener");
  const recoverableInvalidation = source.replace(listener, 'addEventListener("doctorcre-session-invalidated", clear)');
  const bundled = await build({
    stdin: { contents: recoverableInvalidation, loader: "tsx", resolveDir: root },
    bundle: true,
    write: false,
    format: "esm",
    jsx: "automatic",
  });
  const assets = await uiAssets((path) => readFile(path));
  async function snapshot(mode: string) {
    const responses = new Map<string, Descriptor>(
      [...assets].map(([path, body]) => [
        "/" + path,
        mode === "missing-asset" ? { status: 404 } : { body, contentType: "text/javascript" },
      ]),
    );
    if (mode === "contradiction") {
      const [entry] = bundled.outputFiles;
      if (!entry) throw new Error("Missing historical fit mutation bundle");
      responses.set("/js/ui-ideal-client-profile.generated.js", { body: entry.text, contentType: "text/javascript" });
    }
    responses.set(
      "/app-release",
      mode === "unavailable"
        ? { status: 503 }
        : {
            contentType: "application/json",
            body: JSON.stringify({
              service: "doctorcre-app",
              source_commit: "1".repeat(40),
              environment: mode === "staging" ? "staging" : "production",
            }),
            ...(mode === "timeout" ? { hold: "timeout" } : {}),
          },
    );
    const server = await startFixture({ routes: responses });
    t.after(() => server.close());
    return server;
  }
  const scenarios: [string, number][] = [
    ["staging", 78],
    ["pass", 0],
    ["contradiction", 1],
    ["unavailable", 78],
    ["missing-asset", 78],
    ["timeout", 78],
  ];
  for (const [scenario, expected] of scenarios) {
    const server = await snapshot(scenario);
    const args = ["--origin", server.origin, "--timeout-ms", scenario === "timeout" ? "200" : "30000"];
    const result = await cli(args);
    const requests = server.requests.map((req) => req.target);
    await server.close();
    assert.equal(result.code, expected, `${scenario}: ${result.stderr}`);
    if (scenario === "staging")
      assert.deepEqual(requests, ["/app-release"], "refuse nonproduction release before acquiring assets");
    if (scenario === "contradiction") assert.match(result.stderr, /idle removes private rows and controls/);
    if (scenario === "pass") {
      const receipt = receiptSchema.parse(JSON.parse(result.stdout));
      assert.equal(receipt.assertions.length, 8);
      assert.equal(receipt.release.service, "doctorcre-app");
      assert.ok(receipt.assets.some((asset) => asset.path === "/js/ui-ideal-client-profile.generated.js"));
      assert.ok(receipt.assets.every((asset) => /^[a-f0-9]{64}$/.test(asset.sha256)));
      assert.ok(receipt.assets.length <= 30);
      assert.ok(receipt.bytes <= 10 * 1024 * 1024);
      for (const state of ["idle", "loading", "ready", "error", "clear", "pagehide", "dispose"])
        assert.ok(
          receipt.assertions.some((value) => value.startsWith(state + ":")),
          state,
        );
    }
    console.log(
      JSON.stringify({ scenario, exit: result.code, output: result.stdout.trim(), error: result.stderr.trim() }),
    );
  }
});
