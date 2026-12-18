import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { z } from "zod";
import { readAppRelease } from "../scripts/app-release-reader.ts";
import { type Descriptor, startFixture } from "../scripts/fixture-http.ts";
import { uiAssets } from "../scripts/ui-bundle.ts";
import worker from "../src/worker.ts";

const root = resolve(".");
const generated = await uiAssets((path) => readFile(resolve(root, path)));
const builtSource = generated.get("js/ui-email-source-line.generated.js");
if (!builtSource) throw new Error("Missing built js/ui-email-source-line.generated.js");
const source: Buffer = builtSource;
const builtBusiness = generated.get("js/ui-business-date.generated.js");
if (!builtBusiness) throw new Error("Missing built js/ui-business-date.generated.js");
const business: Buffer = builtBusiness;
async function fixture(t: TestContext, mode?: string) {
  const assets = new Map([
    [resolve(root, "js/ui-email-source-line.generated.js"), source],
    [resolve(root, "js/ui-business-date.generated.js"), business],
  ]);
  if (mode === "contradiction")
    assets.set(
      resolve(root, "js/ui-business-date.generated.js"),
      Buffer.from(business.toString().replace("America/Chicago", "UTC")),
    );
  if (mode === "foreign")
    assets.set(
      resolve(root, "js/ui-email-source-line.generated.js"),
      Buffer.from('import "https://foreign.invalid/module.js";'),
    );
  if (mode === "cap")
    assets.set(
      resolve(root, "js/ui-email-source-line.generated.js"),
      Buffer.from(Array.from({ length: 20 }, (_, i) => `import "./extra-${i}.js";`).join("\n")),
    );
  let releaseReads = 0;
  const identity = async () => {
    const response = await worker.fetch(new Request("https://synthetic.invalid/app-release"), {
      APP_ENV: "production",
      GIT_SHA: (mode === "changed" && ++releaseReads > 1 ? "2" : "1").repeat(40),
    });
    return response.json();
  };
  await readAppRelease("http://localhost", async () => ({
    type: "application/json",
    body: Buffer.from(JSON.stringify(await identity())),
  }));
  releaseReads = 0;
  const responses = new Map<string, Descriptor | { sequence: Descriptor[] }>(
    [...assets].map(([path, body]) => [
      "/" + path.slice(root.length + 1),
      mode === "unavailable" || mode === "auth"
        ? { status: mode === "auth" ? 401 : 404 }
        : { body, contentType: mode === "html" ? "text/html" : "text/javascript" },
    ]),
  );
  const first = { contentType: "application/json", body: JSON.stringify(mode === "identity" ? {} : await identity()) };
  const second = { contentType: "application/json", body: JSON.stringify(mode === "identity" ? {} : await identity()) };
  responses.set("/app-release", { sequence: [first, second] });
  if (mode === "timeout") {
    for (const [path, response] of responses)
      if (path !== "/app-release") responses.set(path, { ...response, hold: "timeout" });
    responses.set("/app-release", { ...first, hold: "timeout" });
  }
  const server = await startFixture({ routes: responses });
  t.after(() => server.close());
  return {
    origin: server.origin,
    get seen() {
      return server.requests.map((req): [string | undefined, string] => [req.method, req.target]);
    },
  };
}

const receiptSchema = z.looseObject({
  service: z.string().nullable(),
  environment: z.string().nullable(),
  source_commit: z.string().nullable(),
  status: z.string(),
  requests: z.number(),
  assets: z.array(z.object({ sha256: z.string() })),
  assertions: z.array(z.looseObject({ passed: z.boolean(), name: z.string() })),
  error: z.string().optional(),
});
async function cli(origin: string, flags: string[] = [], timeout = "30000") {
  const child = spawn(
    process.execPath,
    ["scripts/prove-email-source-clock-validation.ts", "--origin", origin, "--timeout-ms", timeout, ...flags],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "",
    stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const [code]: unknown[] = await once(child, "close");
  const receipt: unknown = JSON.parse(stdout.trim());
  return { code, receipt, stderr };
}
test("CLI executes exact deployed graph and emits identity hashes and named assertions", async (t) => {
  const f = await fixture(t);
  const { code, receipt: output } = await cli(f.origin);
  const receipt = receiptSchema.parse(output);
  assert.equal(code, 0, JSON.stringify(receipt));
  assert.equal(receipt.service, "doctorcre-app");
  assert.equal(receipt.environment, "production");
  assert.equal(receipt.source_commit, "1".repeat(40));
  assert.equal(receipt.status, "passed");
  assert.ok(receipt.assertions.length > 50 && receipt.assertions.every((row) => row.passed));
  assert.deepEqual(
    receipt.assets.map((row) => row.sha256),
    [source, business].map((bytes) => createHash("sha256").update(bytes).digest("hex")),
  );
  assert.equal(receipt.requests, 4);
  assert.ok(
    f.seen.every(
      ([method, path]) =>
        method === "GET" &&
        ["/app-release", "/js/ui-email-source-line.generated.js", "/js/ui-business-date.generated.js"].includes(path),
    ),
  );
  console.log(JSON.stringify({ mode: "pass", code, assertions: receipt.assertions.length, assets: receipt.assets }));
});
const failures: [string, number][] = [
  ["contradiction", 1],
  ["identity", 78],
  ["unavailable", 78],
  ["auth", 78],
  ["html", 78],
  ["foreign", 78],
  ["cap", 78],
  ["changed", 1],
  ["timeout", 78],
];
for (const [mode, expected] of failures) {
  test(`CLI refuses ${mode} with identical production flags`, async (t) => {
    const f = await fixture(t, mode);
    const { code, receipt: output } = await cli(f.origin, [], mode === "timeout" ? "200" : "30000");
    const receipt = receiptSchema.parse(output);
    assert.equal(code, expected, JSON.stringify(receipt));
    assert.notEqual(receipt.status, "passed");
    assert.ok(f.seen.length <= 22);
    if (mode === "contradiction")
      assert.ok(receipt.assertions.some((row) => !row.passed && row.name.includes("absolute")));
    console.log(
      JSON.stringify({ mode, code, error: receipt.error, failed: receipt.assertions.filter((row) => !row.passed) }),
    );
  });
}
test("CLI rejects unsupported flags and invalid deadline", async (t) => {
  const f = await fixture(t);
  for (const flags of [["--unknown"], ["--timeout-ms", "30001"]]) assert.equal((await cli(f.origin, flags)).code, 1);
  assert.equal(f.seen.length, 0);
});
