import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import test from "node:test";
import { z } from "zod";
import { type Descriptor, startFixture } from "../scripts/fixture-http.mjs";

import { proofAssetSnapshot } from "./proof-asset-snapshot.mjs";

const snapshot = await proofAssetSnapshot();
const entry = snapshot.get("/js/ui-answers.generated.js")?.body.toString();
if (entry === undefined) throw new Error("Missing answer fixture entry");
const receiptSchema = z.looseObject({
  assertions: z.array(z.object({ passed: z.unknown() })),
  assets: z.array(z.object({ sha256: z.string() })),
  release: z.object({ source_commit: z.string() }).nullable(),
  error: z.string().optional(),
});
const run = (origin: string, timeout = "30000") =>
  new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [
      "scripts/prove-answer-source-safe-version.mjs",
      "--origin",
      origin,
      "--timeout-ms",
      timeout,
    ]);
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (data) => {
      stdout += data;
    });
    child.stderr.on("data", (data) => {
      stderr += data;
    });
    child.on("error", reject);
    child.on("exit", (code) => resolve({ code, stdout, stderr }));
  });

test("proof CLI executes fetched modules and refuses contradictions, unavailable assets and timeouts", async (t) => {
  const scenarios: [string, number][] = [
    ["pass", 0],
    ["fail", 1],
    ["release", 78],
    ["identity", 78],
    ["missing", 78],
    ["chunk", 78],
    ["external", 78],
    ["cap", 78],
    ["timeout", 78],
  ];
  for (const [scenario, expected] of scenarios)
    await t.test(scenario, async () => {
      const assets = [...snapshot].filter(
        ([path]) => path === "/js/ui-answers.generated.js" || /^\/js\/[a-zA-Z0-9_-]+\.generated\.js$/.test(path),
      );
      const routes = new Map<string, Descriptor>(assets);
      for (const [path, value] of assets) {
        if (scenario === "missing" || (scenario === "chunk" && path !== "/js/ui-answers.generated.js")) {
          routes.set(path, { status: 404 });
          continue;
        }
        let body = value.body.toString();
        if (path === "/js/ui-answers.generated.js") {
          if (scenario === "fail") body = body.replace("Number.isSafeInteger", "Number.isInteger");
          if (scenario === "external") body += '\nimport "https://example.invalid/evil.js";';
          if (scenario === "cap")
            body += Array.from({ length: 20 }, (_, i) => `\nimport "./cap${i}.generated.js";`).join("");
        }
        routes.set(path, { body, contentType: "text/javascript" });
      }
      routes.set("/app-release", {
        contentType: "application/json",
        status: scenario === "release" ? 404 : 200,
        body: JSON.stringify(
          scenario === "identity"
            ? {}
            : { service: "doctorcre-app", environment: "production", source_commit: "a".repeat(40) },
        ),
      });
      if (scenario === "timeout") routes.set("/app-release", { hold: "timeout" });
      const server = await startFixture({ routes });
      t.after(() => server.close());
      const origin = server.origin;
      const { code, stdout } = await run(origin, scenario === "timeout" ? "50" : "30000");
      const receipt = receiptSchema.parse(JSON.parse(stdout));
      assert.equal(code, expected, JSON.stringify(receipt));
      const requests = server.requests.map((req) => req.target);
      assert.ok(requests.length <= 20);
      assert.equal(new Set(requests).size, requests.length, "no retries");
      if (scenario === "pass") {
        assert.ok(receipt.assertions.length > 20);
        assert.ok(receipt.assertions.every((result) => result.passed));
        assert.equal(receipt.assets[0]?.sha256, createHash("sha256").update(entry).digest("hex"));
        assert.equal(receipt.release?.source_commit, "a".repeat(40));
        assert.ok(receipt.assets.length > 1, "referenced generated modules fetched");
      }
      if (scenario === "fail") assert.match(z.string().parse(receipt.error), /refuse 9007199254740992/);
      if (scenario === "timeout") assert.match(z.string().parse(receipt.error), /deadline/);
    });
});
