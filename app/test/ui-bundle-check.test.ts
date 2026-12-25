import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { init, parse } from "es-module-lexer";
import { JSDOM } from "jsdom";
import { ClientLint } from "../scripts/client-lint-rules.ts";
import { isUiAsset, uiAssets, uiBundle } from "../scripts/ui-bundle.ts";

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

test("the public shell bootstrap registers the app service worker as a classic script", async () => {
  const source = required((await uiAssets(readSource)).get("public-shell/bootstrap.js")).toString();
  assert.ok(isUiAsset("public-shell/bootstrap.js"));
  const registered: string[] = [];
  vm.runInNewContext(source, {
    navigator: { serviceWorker: { register: async (url: string) => registered.push(url) } },
  });
  assert.deepEqual(registered, ["/sw.js"]);
  assert.doesNotThrow(() => vm.runInNewContext(source, { navigator: {} }));
});

test("the theme bootstrap paints the saved theme as a classic script at its fixed URL", async () => {
  const source = required((await uiAssets(readSource)).get("js/theme-boot.js")).toString();
  assert.ok(isUiAsset("js/theme-boot.js"));
  await init;
  assert.equal(parse(source)[0].length, 0, "a classic script has no imports");
  for (const [saved, legacy, theme, palette] of [
    ['{"theme":"light"}', "night", "light", "daylight"],
    ['{"theme":"dark"}', "light", "dark", "warm-graphite"],
    ['{"theme":"dark","palettes":{"dark":"midnight-slate","light":"matte-paper"}}', "night", "dark", "midnight-slate"],
    ['{"theme":"light","palettes":{"light":"matte-paper"}}', "night", "light", "matte-paper"],
    ['{"theme":"light","palettes":{"light":"midnight-slate"}}', "night", "light", "daylight"],
    ['"light"', "night", "light", "daylight"],
    ["dark", "light", "dark", "warm-graphite"],
    ["{invalid", "light", "light", "daylight"],
    ["{invalid", "dark", "dark", "warm-graphite"],
  ] as const) {
    const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
      url: "https://app.test/deals",
      runScripts: "outside-only",
    });
    const { document, localStorage } = dom.window;
    localStorage.setItem("doctorcre.visual-preferences", saved);
    localStorage.setItem("dealroom-theme", legacy);
    localStorage.setItem("dealroom-color-assist", "on");
    localStorage.setItem("doctorcre:sidebar-mode", "rail");
    dom.window.eval(source);
    assert.deepEqual(
      { ...document.documentElement.dataset },
      { theme, palette, colorAssist: "on", sidebarMode: "rail" },
      saved,
    );
    dom.window.close();
  }
});

test("generated UI files bypass source checks even after their entry is retired", async () => {
  const assets = await uiAssets(readSource);
  assert.ok(assets.has("js/ui-checklist.generated.js"));
  assert.ok(assets.has("js/ui-activity-attribution.generated.js"));
  assert.ok(assets.has("js/ui-ideal-client-profile.generated.js"));
  assert.ok(assets.has("js/ui-presentation-builder.generated.js"));
  assert.ok(assets.has("js/ui-presentation-pdf-worker.generated.js"));
  assert.ok(!assets.has("js/ui-workspace.js"));
  assert.ok(!assets.has("js/ui-tour-day.generated.js"));
  assert.ok(!assets.has("js/ui-tour-planner.generated.js"));
  assert.ok(assets.has("js/ui-tour-planner-client.generated.js"));
  assert.ok(assets.has("js/ui-tour-day-store.generated.js"));
  assert.ok(assets.has("js/ui-tour-day-recorder.generated.js"));
  assert.ok(assets.has("tours/day-sw.js"));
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
  await visit("js/ui-app-shell.generated.js");
  await visit("js/ui-inbox.generated.js");
  for (const path of [
    "js/ui-home-dashboard-model.generated.js",
    "js/ui-home-call-tasks.generated.js",
    "js/ui-presentation-builder.generated.js",
    "js/ui-presentation-pdf-worker.generated.js",
  ]) {
    assert.ok(!found.has(path), `${path} must load only when its UI is requested`);
  }
});

test("shared UI js helpers emit 1-to-1 without pulling split chunks into lightweight pages", async () => {
  const assets = await uiAssets(readSource);
  await init;
  async function staticDependencies(entry: string, found = new Set<string>()): Promise<Set<string>> {
    if (found.has(entry)) return found;
    found.add(entry);
    const source = (assets.get(entry) ?? (await readSource(entry))).toString();
    const [imports] = parse(source);
    for (const reference of imports.filter((row) => row.d === -1 && row.n?.startsWith("."))) {
      await staticDependencies(
        new URL(required(reference.n), `https://fixture.invalid/${entry}`).pathname.slice(1),
        found,
      );
    }
    return found;
  }

  const deadlineGraph = await staticDependencies("js/ui-deal-timeline.generated.js");
  assert.ok(
    deadlineGraph.size < 20,
    `ui-deal-timeline.generated.js static graph (${deadlineGraph.size}) stays under 20 assets`,
  );
  assert.deepEqual(
    [...deadlineGraph].filter((path) => /^js\/ui-shared-.*\.generated\.js$/.test(path)),
    [],
    "ui-deal-timeline.generated.js pulls no split React-island chunks through src/ui/js helpers",
  );

  const inboxBootGraph = await staticDependencies("js/ui-inbox.generated.js");
  assert.ok(
    !inboxBootGraph.has("js/ui-command-feedback.generated.js"),
    "ui-inbox.generated.js keeps command-feedback behind its lazy save boundary",
  );
  await staticDependencies("js/ui-private-session.generated.js", inboxBootGraph);
  await staticDependencies("js/ui-mcp-requests.generated.js", inboxBootGraph);
  assert.ok(inboxBootGraph.size < 64, `inbox live boot graph (${inboxBootGraph.size}) stays under 64 assets`);

  for (const helper of [
    "js/ui-auto-refresh.generated.js",
    "js/ui-change-receipts.generated.js",
    "js/ui-current-read.generated.js",
    "js/ui-field-write-reconciliation.generated.js",
    "js/ui-mcp-requests.generated.js",
  ]) {
    const [imports] = parse(required(assets.get(helper)).toString());
    const sharedChunks = imports.map((row) => row.n).filter((name) => name?.includes("ui-shared-"));
    assert.deepEqual(sharedChunks, [], `${helper} imports no split React-island chunk`);
  }

  const [contactReasonImports] = parse(required(assets.get("js/ui-contact-reasons.generated.js")).toString());
  assert.deepEqual(contactReasonImports.map((row) => row.n).sort(), [
    "./ui-auto-refresh.generated.js",
    "./ui-limit.generated.js",
    "./ui-reasons.generated.js",
  ]);

  const [reconciliationImports] = parse(
    required(assets.get("js/ui-field-write-reconciliation.generated.js")).toString(),
  );
  assert.ok(
    reconciliationImports.some((row) => row.d >= 0 && row.n === "./ui-automatic-phase-undo.generated.js"),
    "field-write-reconciliation keeps automatic-phase-undo lazy via its generated entry",
  );

  const [tourEditorImports] = parse(required(assets.get("js/ui-tour-app.generated.js")).toString());
  assert.ok(
    tourEditorImports.some((row) => row.d === -1 && row.n === "./ui-auto-refresh.generated.js"),
    "split UI entries externalize src/ui/js helpers to their generated entries",
  );

  const [appStatusImports] = parse(required(assets.get("js/ui-app-status.generated.js")).toString());
  assert.ok(
    !appStatusImports.some((row) => row.d === -1 && row.n === "./ui-current-read.generated.js") &&
      appStatusImports.some((row) => row.d >= 0 && row.n === "./ui-current-read.generated.js"),
    "app-status keeps current-read behind its lazy read boundary",
  );

  const [recoveryImports] = parse(required(assets.get("js/ui-phone-call-recovery.generated.js")).toString());
  assert.ok(
    !recoveryImports.some((row) => row.d === -1 && row.n === "./ui-read-on-resume.generated.js") &&
      recoveryImports.some((row) => row.d >= 0 && row.n === "./ui-read-on-resume.generated.js"),
    "phone-call-recovery keeps read-on-resume behind its lazy mount boundary",
  );

  const [portalImports] = parse(required(assets.get("js/ui-client-portal-deal.generated.js")).toString());
  assert.deepEqual(
    portalImports.map((row) => row.n).filter((name) => name?.includes("ui-")),
    [],
    "client portal deal bundle stays self-contained",
  );
});
