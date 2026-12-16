import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { canary, fixture, versionId } from "./release-publication-fixture.ts";
import { record } from "./test-values.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const status = ["deployments", "status"];
const view = ["versions", "view", versionId];
const upload = ["versions", "upload"];
const promote = ["versions", "deploy", `${versionId}@100%`];

function assertProviderCalls(rows: unknown[], environment: string, commands: string[][]) {
  const calls = rows.map((row) => {
    if (!record(row) || !Array.isArray(row.args)) throw Error("Expected provider arguments");
    const { args, deploy, account, unrelated, color } = row;
    return { args, deploy, account, unrelated, color };
  });
  assert.deepEqual(
    calls.map(({ args }) => args.slice(0, args.indexOf("--env"))),
    commands,
  );
  for (const { args, deploy, account, unrelated, color } of calls) {
    assert.equal(args[args.indexOf("--env") + 1], environment, args.join(" "));
    assert.deepEqual(
      { deploy, account, unrelated, color },
      {
        deploy: true,
        account: true,
        unrelated: false,
        color: "1",
      },
      args.join(" "),
    );
  }
}

test("provider runner owns credential routing across status, upload, promotion and staging bootstrap", (t) => {
  for (const lane of ["production", "staging"]) {
    const source = readFileSync(join(ROOT, `scripts/release-${lane}.mjs`), "utf8");
    assert.doesNotMatch(source, /env:\s*.*CLOUDFLARE_API_TOKEN|command === "npx"/);
    const f = fixture(t);
    assert.equal(f.run("prepare-release").status, 0);
    const result = f.run(`release-${lane}`);
    assert.equal(result.status, 0, result.stderr);
    const rows = f.rows();
    if (lane === "production") {
      assertProviderCalls(rows, "", [status, view, upload, status, view, promote, status]);
    } else {
      assertProviderCalls(rows, "staging", [status, upload, promote, status]);
      writeFileSync(join(f.parent, "bootstrap"), "synthetic missing Worker");
      const bootstrap = f.run("release-staging");
      assert.equal(bootstrap.status, 0, bootstrap.stderr);
      assertProviderCalls(f.rows().slice(rows.length), "staging", [status, ["deploy"], status]);
    }
    assert.equal(readFileSync(f.trace, "utf8").includes(canary), false);
  }
});
