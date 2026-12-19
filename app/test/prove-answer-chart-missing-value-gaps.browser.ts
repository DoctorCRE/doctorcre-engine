import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import { z } from "zod";
import { type Descriptor, startFixture } from "../scripts/fixture-http.ts";
import { uiAssets } from "../scripts/ui-bundle.ts";

const execute = promisify(execFile);
const release = {
  service: "doctorcre-app",
  source_commit: "46bea5d02a9618952c48434a534af8d339de93e9",
  environment: "production",
};
const assets = await uiAssets((path) => readFile(path));
const renderer = await readFile("src/ui/answer-blocks.tsx", "utf8");
const before = renderer.replace(
  /\{chart\.kind === ['"]line['"] &&\s*segments\.map\([\s\S]*?\)\)\}/,
  `{chart.kind === "line" && <polyline fill="none" stroke="currentColor" points={points.map((p) => \`\${x(p.index)},\${y(p.value)}\`).join(" ")} />}`,
);
assert.notEqual(before, renderer, "broken fixture restores the pre-fix joined line");
const broken = await uiAssets(async (path) => (path === "src/ui/answer-blocks.tsx" ? before : readFile(path)));

async function fixture(t: TestContext, mode: string) {
  const responses = new Map<string, Descriptor>();
  const fixtureAssets = mode === "broken" ? broken : assets;
  for (const [path, original] of fixtureAssets) {
    let body: Buffer | string = original;
    if (mode === "no-entry" || (mode === "no-chunk" && path !== "js/ui-answers.generated.js")) continue;
    if (mode === "foreign") body = 'import "https://example.invalid/foreign.js";';
    responses.set("/" + path, { body, contentType: "text/javascript" });
  }
  if (mode === "cap") {
    responses.set("/js/ui-answers.generated.js", {
      body: 'import "./ui-shared-1.generated.js";',
      contentType: "text/javascript",
    });
    for (let i = 1; i <= 20; i++)
      responses.set(`/js/ui-shared-${i}.generated.js`, {
        body: `import "./ui-shared-${i + 1}.generated.js";`,
        contentType: "text/javascript",
      });
  }
  responses.set("/app-release", {
    status: mode === "no-release" ? 404 : 200,
    contentType: "application/json",
    body: JSON.stringify(mode === "invalid-release" ? {} : release),
  });
  if (mode === "timeout")
    for (const [path, response] of responses) responses.set(path, { ...response, hold: "timeout" });
  const server = await startFixture({ routes: responses });
  t.after(() => server.close());
  return {
    origin: server.origin,
    get requests() {
      return server.requests.map((req) => req.target);
    },
  };
}

const successReceipt = z.looseObject({
  release: z.unknown(),
  assertions: z.array(z.object({ passed: z.unknown() })),
  assets: z.array(z.object({ path: z.string(), sha256: z.string() })),
});
const failureReceipt = z.object({ error: z.string() });
const scenarios: [string, number][] = [
  ["success", 0],
  ["broken", 1],
  ["no-release", 78],
  ["invalid-release", 78],
  ["no-entry", 78],
  ["no-chunk", 78],
  ["foreign", 78],
  ["cap", 78],
  ["timeout", 78],
];
for (const [mode, code] of scenarios) {
  // The fixture drops a held response after 30s, so the deadline under test must end well before that.
  test(`proof CLI ${mode} with declared flags`, { timeout: 40000 }, async (t) => {
    const fixtureServer = await fixture(t, mode),
      origin = fixtureServer.origin;
    let result: { code: unknown; stdout: string; message?: string };
    try {
      result = {
        code: 0,
        ...(await execute(
          process.execPath,
          [
            "scripts/prove-answer-chart-missing-value-gaps.ts",
            "--origin",
            origin,
            "--timeout-ms",
            mode === "timeout" ? "50" : "30000",
          ],
          { timeout: 35000 },
        )),
      };
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || !("stdout" in error) || typeof error.stdout !== "string")
        throw error;
      result = { code: error.code, stdout: error.stdout, message: error.message };
    }
    const requests = fixtureServer.requests;
    assert.equal(result.code, code, result.stdout || result.message || "Proof returned no output");
    assert.equal(new Set(requests).size, requests.length, "no retries");
    assert.ok(requests.length <= 20, "finite fetch cap");
    const receipt: unknown = JSON.parse(result.stdout);
    if (mode === "success") {
      const output = successReceipt.parse(receipt);
      assert.deepEqual(output.release, release);
      assert.ok(output.assertions.every((item) => item.passed));
      assert.equal(output.assertions.length, 11);
      assert.deepEqual(
        output.assets.map((item) => item.path),
        requests,
      );
      for (const asset of output.assets) {
        const bytes =
          asset.path === "/app-release" ? Buffer.from(JSON.stringify(release)) : assets.get(asset.path.slice(1));
        if (!bytes) throw new Error("Missing observed chart asset");
        assert.equal(asset.sha256, createHash("sha256").update(bytes).digest("hex"));
      }
    } else {
      const output = failureReceipt.parse(receipt);
      assert.ok(output.error);
      if (mode === "broken") assert.match(output.error, /interior/);
      if (mode === "timeout") assert.match(output.error, /deadline/);
    }
  });
}
