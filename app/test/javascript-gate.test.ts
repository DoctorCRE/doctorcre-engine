import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { unexpectedJavaScript } from "../scripts/check-javascript.ts";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";

const vendorExceptions = ["maplibre-gl", "maplibre-gl-shared", "maplibre-gl-worker"].map(
  (name) => `tours/vendor/maplibre-gl-6.4.1/${name}.mjs`,
);
const allowed = { vendorExceptions, legacyJavaScript: ["scripts/legacy.mjs"] };

test("repository configuration names exactly the three vendor exceptions", () => {
  const value: unknown = JSON.parse(
    readFileSync(new URL("../scripts/typescript-migration.json", import.meta.url), "utf8"),
  );
  assert.ok(typeof value === "object" && value !== null && "vendorExceptions" in value);
  assert.deepEqual(value.vendorExceptions, vendorExceptions);
});

test("only the three named MapLibre paths and inventoried legacy JavaScript pass", () => {
  assert.deepEqual(unexpectedJavaScript([...vendorExceptions, "scripts/legacy.mjs", "src/new.ts"], allowed), []);
});

for (const path of [
  "src/new.js",
  "scripts/new.mjs",
  "test/new.cjs",
  "src/new.jsx",
  "tours/vendor/maplibre-gl-6.4.1/lookalike.mjs",
  "tours/vendor/tour-map-route-state.js",
  "other/vendor/maplibre-gl-6.4.1/maplibre-gl.mjs",
]) {
  test(`rejects ${path}`, () => assert.deepEqual(unexpectedJavaScript([path], allowed), [path]));
}

function repository(t: TestContext) {
  const root = temporaryDirectory("javascript-gate-", t);
  const cwd = join(root, "app");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
  git("init", "-q");
  mkdirSync(join(cwd, "scripts"), { recursive: true });
  const script = "scripts/check-javascript.ts";
  copyFileSync(new URL("../scripts/check-javascript.ts", import.meta.url), join(cwd, script));
  function write(path: string, source: string) {
    writeFileSync(join(cwd, path), source);
    return createHash("sha256").update(source).digest("hex");
  }
  for (const config of ["node.generated", "browser.generated", "worker"]) {
    write(`tsconfig.${config}.json`, JSON.stringify({ files: [script] }));
  }
  function manifest(legacyJavaScript: string[], legacyTypeScript: Record<string, string>) {
    write(
      "scripts/typescript-migration.json",
      JSON.stringify({ vendorExceptions, legacyJavaScript, legacyTypeScript }),
    );
  }
  function commit() {
    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", "Fixture");
  }
  function base() {
    commit();
    git("update-ref", "refs/remotes/origin/main", "HEAD");
  }
  const run = () => spawnSync(process.execPath, [script], { cwd, encoding: "utf8" });
  return { cwd, git, write, manifest, base, commit, run };
}

test("adding JavaScript to the manifest cannot exempt a new file", (t) => {
  const { write, manifest, base, commit, run } = repository(t);
  manifest([], {});
  base();
  write("new.mjs", "export {};");
  manifest(["new.mjs"], {});
  commit();
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /new\.mjs/);
});

test("replacing a frozen hash cannot exempt a TypeScript edit", (t) => {
  const { write, manifest, base, commit, run } = repository(t);
  manifest([], { "old.ts": write("old.ts", "export const value = 1;") });
  base();
  manifest([], { "old.ts": write("old.ts", "export const value = 2;") });
  commit();
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /old\.ts/);
});

test("removing legacy JavaScript and admitting frozen TypeScript to strict coverage passes", (t) => {
  const { cwd, write, manifest, base, run } = repository(t);
  write("old.mjs", "export {};");
  manifest(["old.mjs"], { "old.ts": write("old.ts", "export {};") });
  base();
  unlinkSync(join(cwd, "old.mjs"));
  write("tsconfig.node.generated.json", JSON.stringify({ files: ["scripts/check-javascript.ts", "old.ts"] }));
  manifest([], {});
  const result = run();
  assert.equal(result.status, 0, result.stderr);
});

test("CLI catches untracked and tracked JavaScript without historical git objects", (t) => {
  const { git, write, manifest, run } = repository(t);
  write("old.mjs", "export {};");
  manifest(["old.mjs"], { "old.ts": write("old.ts", "export {};") });
  assert.equal(run().status, 0);
  write("new.mjs", "export {};");
  for (const tracked of [false, true]) {
    if (tracked) git("add", "app/new.mjs");
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /new\.mjs/);
  }
  write("new.ts", "export const value = 1;");
  const typed = run();
  assert.equal(typed.status, 1);
  assert.match(typed.stderr, /new\.ts must join a strict tsconfig/);
});
