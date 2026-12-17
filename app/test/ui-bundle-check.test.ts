import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { init, parse } from "es-module-lexer";
import { ClientLint } from "../scripts/client-lint-rules.mjs";
import { isUiAsset, uiAssets, uiBundle } from "../scripts/ui-bundle.mjs";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

const readSource = (path: string) => readFile(new URL(`../${path}`, import.meta.url));

test("UI source probing reports unexpected reads while preserving successful extension fallback", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const entry = "src/ui/synthetic-bundle";
  const bundled = await uiBundle(async (path) => {
    if (path === `${entry}.tsx`) throw Error(`Missing generated module input ${path}`);
    if (path === `${entry}.ts`) return 'export { value } from "./synthetic-value";';
    if (path === "src/ui/synthetic-value.tsx") throw Object.assign(Error("synthetic read detail"), { code: "EIO" });
    if (path === "src/ui/synthetic-value.ts") return "export const value = 123;";
    assert.fail("Unexpected source probe");
  }, entry);
  assert.match(bundled.toString(), /123/);
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [["UI source read failed", "EIO"]],
  );
});

test("lead guidance loads without unrelated page UI and shares the React runtime with deal forms", async () => {
  const assets = await uiAssets(readSource);
  await init;
  function dependencies(entry: string, found = new Set<string>()): Set<string> {
    if (found.has(entry)) return found;
    found.add(entry);
    assert.ok(assets.has(entry), `emitted module ${entry}`);
    const [imports] = parse(required(assets.get(entry)).toString());
    for (const reference of imports.filter((row) => row.d === -1 && row.n?.startsWith("."))) {
      dependencies(new URL(required(reference.n), `https://fixture.invalid/${entry}`).pathname.slice(1), found);
    }
    return found;
  }
  const leads = dependencies("js/ui-lead.generated.js");
  const forms = dependencies("js/ui-deal-room-forms.generated.js");
  const source = [...leads].map((path) => required(assets.get(path)).toString()).join("\n");
  assert.ok(!source.includes("Research for the new organization or sub-client"));
  assert.ok(!source.includes("Inbox unavailable."));
  const shared = [...leads].filter((path) => forms.has(path));
  assert.ok(shared.length > 0, "one shared React runtime");
});

test("generated UI files bypass source checks even after their entry is retired", async () => {
  const assets = await uiAssets(readSource);
  assert.ok(assets.has("js/ui-checklist.generated.js"));
  assert.ok(assets.has("js/ui-activity-attribution.generated.js"));
  assert.ok(assets.has("js/ui-relationship-kind-filter.generated.js"));
  assert.ok(assets.has("js/ui-ideal-client-profile.generated.js"));
  assert.ok(assets.has("js/ui-presentation-builder.generated.js"));
  assert.ok(assets.has("js/ui-presentation-pdf-worker.generated.js"));
  assert.ok(!assets.has("js/ui-workspace.js"));
  const lint = new ClientLint();
  const retired = "js/ui-retired-screen.generated.js";
  assert.ok(!assets.has(retired));
  const paths = [
    ...assets.keys(),
    retired,
    "js/ui-handwritten.js",
    "js/other.generated.js",
    "js/ui.generated.js",
    "js/ui-workspace.js",
  ];
  const ignored = spawnSync("git", ["check-ignore", "--no-index", "--stdin"], {
    input: paths.join("\n"),
    encoding: "utf8",
  });
  assert.ok(
    [0, 1].some((status) => status === ignored.status),
    ignored.stderr,
  );
  const gitIgnored = new Set(ignored.stdout.trim().split("\n"));
  for (const path of paths) {
    const generated = assets.has(path) || path === retired;
    assert.equal(isUiAsset(path), generated, `artifact classification ${path}`);
    assert.equal(await lint.isPathIgnored(path), generated, `lint classification ${path}`);
    assert.equal(gitIgnored.has(path), generated, `git classification ${path}`);
  }
});

test("Home critical imports keep other panels behind the lazy boundary", async () => {
  const assets = await uiAssets(readSource);
  await init;
  const found = new Set<string>();
  async function visit(path: string): Promise<void> {
    if (found.has(path)) return;
    found.add(path);
    const source = (assets.get(path) ?? (await readSource(path))).toString();
    const [imports] = parse(source);
    for (const reference of imports.filter((row) => row.d === -1 && row.n?.startsWith("."))) {
      await visit(new URL(required(reference.n), `https://fixture.invalid/${path}`).pathname.slice(1));
    }
  }
  await visit("js/app-shell.js");
  await visit("js/ui-inbox.generated.js");
  for (const path of [
    "js/home-dashboard-model.js",
    "js/home-call-tasks.js",
    "js/ui-presentation-builder.generated.js",
    "js/ui-presentation-pdf-worker.generated.js",
  ]) {
    assert.ok(!found.has(path), `${path} must load only when its UI is requested`);
  }
});
