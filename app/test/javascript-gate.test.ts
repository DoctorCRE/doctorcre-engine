import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { unexpectedJavaScript } from "../scripts/check-javascript.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";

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

test("repository configuration has no legacy JavaScript or frozen TypeScript left", () => {
  const value: unknown = JSON.parse(
    readFileSync(new URL("../scripts/typescript-migration.json", import.meta.url), "utf8"),
  );
  assert.ok(typeof value === "object" && value !== null && "legacyJavaScript" in value && "legacyTypeScript" in value);
  assert.deepEqual(value.legacyJavaScript, []);
  assert.deepEqual(value.legacyTypeScript, {});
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
  function run(checkout = root, baseSha = "", directory = join(checkout, "app")) {
    return spawnSync(process.execPath, [join(checkout, "app", script)], {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, BASE_SHA: baseSha },
    });
  }
  function shallow() {
    const checkout = temporaryDirectory("javascript-gate-shallow-", t);
    const baseSha = git("rev-parse", "HEAD^").toString().trim();
    const target = (...args: string[]) => execFileSync("git", args, { cwd: checkout });
    target("init", "-q");
    target("fetch", "-q", "--depth=1", root, "HEAD");
    target("checkout", "-q", "--detach", "FETCH_HEAD");
    return { checkout, baseSha, target };
  }
  function runLocalAndShallow() {
    commit();
    const { checkout, baseSha, target } = shallow();
    target("fetch", "-q", "--depth=1", root, baseSha);
    return [run(), run(checkout, baseSha), run(checkout, baseSha, checkout)];
  }
  return { cwd, git, write, manifest, base, commit, run, shallow, runLocalAndShallow };
}

test("adding JavaScript to the manifest cannot exempt a new file", (t) => {
  const { write, manifest, base, runLocalAndShallow } = repository(t);
  manifest([], {});
  base();
  write("new.mjs", "export {};");
  manifest(["new.mjs"], {});
  for (const result of runLocalAndShallow()) {
    assert.equal(result.status, 1);
    assert.match(result.stderr, /migration violations:\nnew\.mjs/);
  }
});

test("replacing a frozen hash cannot exempt a TypeScript edit", (t) => {
  const { write, manifest, base, runLocalAndShallow } = repository(t);
  manifest([], { "old.ts": write("old.ts", "export const value = 1;") });
  base();
  manifest([], { "old.ts": write("old.ts", "export const value = 2;") });
  for (const result of runLocalAndShallow()) {
    assert.equal(result.status, 1);
    assert.match(result.stderr, /old\.ts cannot add or replace a frozen TypeScript hash/);
  }
});

test("removing legacy JavaScript and admitting frozen TypeScript to strict coverage passes", (t) => {
  const { cwd, write, manifest, base, runLocalAndShallow } = repository(t);
  write("old.mjs", "export {};");
  manifest(["old.mjs"], { "old.ts": write("old.ts", "export {};") });
  base();
  unlinkSync(join(cwd, "old.mjs"));
  write("tsconfig.node.generated.json", JSON.stringify({ files: ["scripts/check-javascript.ts", "old.ts"] }));
  manifest([], {});
  for (const result of runLocalAndShallow()) assert.equal(result.status, 0, result.stderr);
});

test("a shallow checkout fails when the explicit base commit is missing", (t) => {
  const { write, manifest, base, commit, shallow, run } = repository(t);
  manifest([], {});
  base();
  write("README.md", "Fixture");
  commit();
  const { checkout, baseSha } = shallow();
  for (const sha of [baseSha, "invalid-base"]) {
    const result = run(checkout, sha);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(sha), result.stderr);
  }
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
