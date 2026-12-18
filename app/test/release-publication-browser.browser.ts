import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { fixture } from "./release-publication-fixture.ts";
import { record } from "./test-values.ts";

test("real browser preparation preserves tracked source and both publishers accept its artifact", (t) => {
  const runnerOutput = join(temporaryDirectory("release-runner-", t), "runner-output");
  writeFileSync(runnerOutput, "");
  t.mock.property(process, "env", {
    ...process.env,
    APP_EXPECTED_VERSION: "00000000-0000-4000-8000-000000000000",
    GITHUB_OUTPUT: runnerOutput,
  });
  const f = fixture(t, { browser: true });
  const prepared = f.run("prepare-release");
  assert.equal(prepared.status, 0, prepared.stdout + prepared.stderr);
  assert.equal(f.git(["status", "--porcelain", "--untracked-files=all"]), "", "preparation leaves source clean");
  assert.ok(
    existsSync(join(f.root, "out/test-artifacts/w15/scrolled-1440-light.png")),
    "real browser capture was retained outside tracked paths",
  );
  for (const lane of ["production", "staging"]) {
    const result = f.run(`release-${lane}`);
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(
    f.rows().filter((row) => record(row) && Array.isArray(row.args) && row.args.includes("upload")).length,
    2,
  );
  assert.equal(readFileSync(runnerOutput, "utf8"), "", "publishers leave the test runner output alone");
});
