import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { init, parse } from "es-module-lexer";
import { z } from "zod";
import { artifactInputFingerprint, buildArtifact as build } from "../scripts/artifact.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { uiBundle } from "../scripts/ui-bundle.ts";
import { cloneCommittedApp } from "./committed-app-fixture.ts";

const manifestSchema = z.looseObject({
  source_commit: z.string(),
  files: z.array(z.looseObject({ path: z.string() })),
});
const artifactSchema = z.object({ archive: z.instanceof(Buffer), archiveSha256: z.string(), manifest: manifestSchema });
async function buildArtifact(options: Parameters<typeof build>[0]) {
  return artifactSchema.parse(await build(options));
}

type ArtifactCommands = {
  runCli(root: string, args: string[]): Promise<unknown>;
  verifyArtifact(archive: Buffer, sha?: string): Promise<unknown>;
};
function isArtifactCommands(value: unknown): value is ArtifactCommands {
  return (
    typeof value === "object" &&
    value !== null &&
    "runCli" in value &&
    typeof value.runCli === "function" &&
    "verifyArtifact" in value &&
    typeof value.verifyArtifact === "function"
  );
}
const commands: unknown = await import("../scripts/artifact.ts");
if (!isArtifactCommands(commands)) throw new Error("Missing artifact commands");
const { runCli, verifyArtifact: verify } = commands;
const verification = z.object({ fileCount: z.number(), manifest: manifestSchema });
async function verifyArtifact(archive: Buffer, sha?: string) {
  return verification.parse(await (sha === undefined ? verify(archive) : verify(archive, sha)));
}

function flipByte(bytes: Buffer, index: number) {
  const byte = bytes[index];
  if (byte === undefined) throw new Error("Missing artifact byte");
  bytes[index] = byte ^ 1;
}

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const COMMIT = "1".repeat(40);
const sourcePage = (deployed: string) =>
  deployed
    .replace(/<script type="importmap">.*?<\/script>/, "")
    .replace(/<link rel="modulepreload"[^>]+>\n/g, "")
    .replace(/\?v=[0-9a-f]{16}"/g, '"');

test("Deal Room forms ship separately from the shared UI with one React runtime", async (t) => {
  const outDir = await temporaryDirectory("doctorcre-form-bundle-", t);
  await buildArtifact({ root: ROOT, outDir, commit: COMMIT });
  const shared = await readFile(join(outDir, "site/js/ui-lead.generated.js"), "utf8");
  const forms = await readFile(join(outDir, "site/js/ui-deal-room-forms.generated.js"), "utf8");
  assert.ok(!shared.includes("Research for the new organization or sub-client"));
  assert.ok(forms.includes("Research for the new organization or sub-client"));
  assert.match(shared, /ui-shared-[\w-]+\.generated\.js/);
  assert.match(forms, /ui-shared-[\w-]+\.generated\.js/);
  assert.ok(forms.length < 15000, "forms reuse React instead of bundling a second runtime");
});

test("the static artifact rebuild is byte-for-byte reproducible", async (t) => {
  const first = await temporaryDirectory("doctorcre-artifact-a-", t);
  const second = await temporaryDirectory("doctorcre-artifact-b-", t);
  const a = await buildArtifact({ root: ROOT, outDir: first, commit: COMMIT });
  const b = await buildArtifact({ root: ROOT, outDir: second, commit: COMMIT });
  assert.equal(a.archiveSha256, b.archiveSha256);
  assert.deepEqual(a.archive, b.archive);
  assert.deepEqual(Object.keys(a.manifest).sort(), [
    "entrypoint",
    "files",
    "repository",
    "route_contract",
    "schema",
    "source_commit",
  ]);
  assert.equal(
    a.manifest.files.some((file) => file.path === "js/ui-board-focus.generated.js"),
    true,
  );
  assert.equal(
    a.manifest.files.some((file) => file.path.startsWith("test/")),
    false,
  );
  assert.equal(
    a.manifest.files.some((file) => file.path === "data/board-seed.json"),
    true,
  );
  const home = await readFile(join(first, "site", "workspace.html"), "utf8");
  assert.match(home, /<link rel="modulepreload" href="\/js\/ui-shared-/);
  for (const [, module] of home.matchAll(/<link rel="modulepreload" href="\/([^"? ]+)(?:\?v=[0-9a-f]{16})?"/g))
    assert.ok(a.manifest.files.some((file) => file.path === module));
  assert.equal(sourcePage(home), await readFile(join(ROOT, "workspace.html"), "utf8"));
  const leads = await readFile(join(first, "site", "leads.html"), "utf8");
  for (const deep of [
    "js/ui-auto-refresh.generated.js",
    "js/ui-leads-client.generated.js",
    "js/ui-app-layout.generated.js",
  ])
    assert.match(
      leads,
      new RegExp(`<link rel="modulepreload" href="/${deep}\\?v=[0-9a-f]{16}">`),
      `Leads fetches ${deep} in the first wave`,
    );
  const shellCss = await readFile(join(first, "site", "css", "app-shell.css"), "utf8");
  assert.ok(
    shellCss.length < (await readFile(join(ROOT, "css", "app-shell.css"))).length * 0.9,
    "deployed stylesheets are minified",
  );
});

test("the deployment directory is rebuilt without stale files", async (t) => {
  const outDir = await temporaryDirectory("doctorcre-site-clean-", t);
  await buildArtifact({ root: ROOT, outDir, commit: COMMIT });
  await writeFile(join(outDir, "site", "stale-secret.txt"), "must disappear");
  await buildArtifact({ root: ROOT, outDir, commit: COMMIT });
  await assert.rejects(readFile(join(outDir, "site", "stale-secret.txt")), /ENOENT/);
});

test("verification binds every payload file and rejects changed bytes", async (t) => {
  const outDir = await temporaryDirectory("doctorcre-artifact-verify-", t);
  const built = await buildArtifact({ root: ROOT, outDir, commit: COMMIT });
  const verified = await verifyArtifact(built.archive, built.archiveSha256);
  assert.equal(verified.fileCount, built.manifest.files.length);
  assert.equal(verified.manifest.source_commit, COMMIT);

  const changed = Buffer.from(await readFile(join(outDir, "doctorcre-app.tar")));
  flipByte(changed, 520);
  await assert.rejects(() => verifyArtifact(changed, built.archiveSha256), /digest mismatch/);

  const badHeader = Buffer.from(built.archive);
  flipByte(badHeader, 0);
  await assert.rejects(() => verifyArtifact(badHeader), /tar header|checksum/i);
});

test("every contracted page is present in the deployment and archive", async (t) => {
  const routes = (await import("../src/ui/js/routes.ts")).routeContract;
  const outDir = await temporaryDirectory("doctorcre-route-artifact-", t);
  const built = await buildArtifact({ root: ROOT, outDir, commit: COMMIT });
  const verified = await verifyArtifact(built.archive, built.archiveSha256);
  assert.deepEqual(verified.manifest.route_contract, {
    path: "src/ui/js/routes.ts",
    schema: routes.schema,
    version: routes.version,
    sha256: createHash("sha256")
      .update(await readFile(join(ROOT, "src/ui/js/routes.ts")))
      .digest("hex"),
  });
  for (const path of new Set(Object.values(routes.routes))) {
    assert.ok(
      verified.manifest.files.some((file) => file.path === path),
      `missing deployed route: ${path}`,
    );
    const source = await readFile(join(ROOT, path));
    const deployed = await readFile(join(outDir, "site", path), "utf8");
    assert.equal(sourcePage(deployed), source.toString());
  }
});

async function committedFixture(t: TestContext) {
  const root = cloneCommittedApp(ROOT, temporaryDirectory("doctorcre-source-fixture-", t));
  const git = (args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
  await symlink(join(ROOT, "node_modules"), join(root, "node_modules"), "dir");
  // Exercise the code under test, including edits not yet committed by the maker.
  for (const path of [
    "scripts/artifact.ts",
    "scripts/build-artifact.ts",
    "scripts/ui-bundle.ts",
    "src/ui/index.tsx",
    "src/ui/node-host.tsx",
    "src/ui/js/navigation.ts",
    "src/ui/js/app-shell.ts",
    "src/ui/js/routes.ts",
    "package.json",
    "package-lock.json",
  ]) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await copyFile(join(ROOT, path), join(root, path));
  }
  git([
    "add",
    "scripts/artifact.ts",
    "scripts/build-artifact.ts",
    "scripts/ui-bundle.ts",
    "src/ui/index.tsx",
    "src/ui/node-host.tsx",
    "src/ui/js/navigation.ts",
    "src/ui/js/app-shell.ts",
    "src/ui/js/routes.ts",
    "package.json",
    "package-lock.json",
  ]);
  git([
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    "Synthetic verifier fixture",
  ]);
  const commit = git(["rev-parse", "HEAD"]);
  const outDir = join(root, "dist");
  const built = await buildArtifact({ root, outDir, commit });
  return { root, outDir, commit, built };
}

test("CLI verification accepts the exact committed artifact", async (t) => {
  const { root } = await committedFixture(t);
  await runCli(root, ["verify"]);
});

test("a retired UI bundle left by a previous build stays out of the verified artifact", async (t) => {
  const { root, outDir, commit } = await committedFixture(t);
  const retiredBundle = "js/ui-share-intake.generated.js";
  await writeFile(join(root, retiredBundle), "export {};");
  await buildArtifact({ root, outDir, commit });
  await runCli(root, ["verify"]);
  await assert.rejects(readFile(join(outDir, "site", retiredBundle)), { code: "ENOENT" });
});

test("publication stops when source bytes change after the build", async (t) => {
  const { root } = await committedFixture(t);
  await writeFile(join(root, "workspace.html"), "Synthetic changed source");
  const marker = join(root, "published");
  assert.throws(
    () =>
      execFileSync(
        "bash",
        [
          "-e",
          "-c",
          'node scripts/build-artifact.ts verify\nnode -e \'require("node:fs").writeFileSync("published", "published")\'',
        ],
        { cwd: root, env: { ...process.env, DOCTORCRE_SOURCE_COMMIT: "" }, stdio: "pipe" },
      ),
    /source input mismatch/,
  );
  await assert.rejects(readFile(marker), /ENOENT/, "publication never ran");
});

test("a coherently rehashed artifact still must match committed source bytes", async (t) => {
  const { root, outDir, commit } = await committedFixture(t);
  const path = join(root, "workspace.html");
  const original = await readFile(path);
  await writeFile(path, "Synthetic forged payload");
  const forged = await buildArtifact({ root, outDir, commit });
  assert.equal((await verifyArtifact(forged.archive, forged.archiveSha256)).manifest.source_commit, commit);
  await writeFile(path, original);
  await assert.rejects(runCli(root, ["verify"]), /artifact does not match committed source/);
  await rm(path);
  await buildArtifact({ root, outDir, commit });
  await assert.rejects(runCli(root, ["verify"]), /source input set mismatch/);
});

test("a valid-looking source SHA cannot substitute for HEAD", async (t) => {
  const { root, outDir } = await committedFixture(t);
  await buildArtifact({ root, outDir, commit: "f".repeat(40) });
  await assert.rejects(runCli(root, ["verify"]), /source commit mismatch/);
});

test("changed route contract source is refused after the build", async (t) => {
  const { root } = await committedFixture(t);
  const path = join(root, "src/ui/js/routes.ts");
  await writeFile(path, `${await readFile(path, "utf8")}\n`);
  await assert.rejects(runCli(root, ["verify"]), /source input mismatch/);
});

test("shared wire code changes browser bytes and must match the source commit", async (t) => {
  const { root, outDir, commit, built } = await committedFixture(t);
  const path = join(root, "../shared/lead-management-wire.ts");
  const source = await readFile(path, "utf8");
  const fingerprint = await artifactInputFingerprint(root);
  const originalVersion = "lead-daily-outreach.v1";
  const version = "lead-daily-outreach.synthetic";
  assert.ok(built.archive.includes(originalVersion));
  assert.ok(built.manifest.files.every((file) => !file.path.startsWith("../shared/")));

  await writeFile(path, source.replace(originalVersion, version));
  assert.notEqual(await artifactInputFingerprint(root), fingerprint);
  const changed = await buildArtifact({ root, outDir, commit });
  assert.ok(changed.archive.includes(version));
  await assert.rejects(runCli(root, ["verify"]), /source input mismatch: \.\.\/shared\/lead-management-wire\.ts/);

  await writeFile(path, source);
  await assert.rejects(runCli(root, ["verify"]), /artifact does not match committed source/);
});

test("an untracked artifact input cannot be smuggled into a source-bound build", async (t) => {
  const { root, outDir, commit } = await committedFixture(t);
  await writeFile(join(root, "js", "synthetic-extra.js"), "// synthetic extra input\n");
  await buildArtifact({ root, outDir, commit });
  await assert.rejects(runCli(root, ["verify"]), /source input set mismatch/);
});

test("the external manifest published beside the archive must be identical", async (t) => {
  const { root, outDir, built } = await committedFixture(t);
  await writeFile(
    join(outDir, "doctorcre-app.manifest.json"),
    JSON.stringify({ ...built.manifest, source_commit: "f".repeat(40) }),
  );
  await assert.rejects(runCli(root, ["verify"]), /published manifest mismatch/);
});

test("an empty or misnamed digest sidecar cannot turn off digest verification", async (t) => {
  const { root, outDir, built } = await committedFixture(t);
  for (const content of ["", `${built.archiveSha256}  different.tar\n`]) {
    await writeFile(join(outDir, "doctorcre-app.tar.sha256"), content);
    await assert.rejects(runCli(root, ["verify"]), /artifact digest sidecar is invalid/);
  }
});

test("verification refuses stale deployment output and provider preparation restores verified bytes", async (t) => {
  const { root, outDir } = await committedFixture(t);
  await writeFile(join(outDir, "site", "workspace.html"), "synthetic cache poison");
  await assert.rejects(runCli(root, ["verify"]), /deployment site bytes mismatch/);
  await writeFile(join(outDir, "site", "marker.sh"), "#!/bin/sh\nexit 99\n");
  await writeFile(join(outDir, "site", "workspace.html"), "synthetic cache poison");
  await writeFile(join(outDir, "site", "artifact-manifest.json"), "synthetic stale manifest");
  await assert.rejects(runCli(root, ["verify"]), /deployment site input set mismatch/);
  await runCli(root, ["prepare-deployment"]);
  assert.deepEqual(
    await readFile(join(outDir, "site", "artifact-manifest.json")),
    await readFile(join(outDir, "doctorcre-app.manifest.json")),
  );
  await assert.rejects(readFile(join(outDir, "site", "marker.sh")), /ENOENT/);
  assert.equal(
    sourcePage(await readFile(join(outDir, "site", "workspace.html"), "utf8")),
    await readFile(join(root, "workspace.html"), "utf8"),
  );
});

test("provider preparation refuses missing, empty, fork and changed artifacts", async (t) => {
  const { root, outDir, commit, built } = await committedFixture(t);
  await writeFile(join(outDir, "doctorcre-app.tar"), "");
  await assert.rejects(runCli(root, ["prepare-deployment"]), /digest mismatch/);
  await writeFile(join(outDir, "doctorcre-app.tar"), built.archive);
  await runCli(root, ["prepare-deployment"]);
  await buildArtifact({ root, outDir, commit: "f".repeat(40) });
  await assert.rejects(runCli(root, ["prepare-deployment"]), /source commit mismatch/);
  await buildArtifact({ root, outDir, commit });
  await rm(join(outDir, "doctorcre-app.manifest.json"));
  await assert.rejects(runCli(root, ["prepare-deployment"]), /ENOENT/);
});

test("the static artifact ships no unsupported diagnostic sender", async (t) => {
  const outDir = await temporaryDirectory("doctorcre-no-diagnostics-", t);
  const built = await buildArtifact({ root: ROOT, outDir, commit: COMMIT });
  assert.equal(built.manifest.runtime_errors, undefined);
  assert.equal(
    built.manifest.files.some((file) => /error-tracking/.test(file.path)),
    false,
  );
  for (const file of built.manifest.files.filter((file) => file.path.endsWith(".html"))) {
    assert.doesNotMatch(await readFile(join(outDir, "site", file.path), "utf8"), /error-tracking/);
  }
});

test("Home remains in the artifact while retired Work pages are gone", async (t) => {
  const outDir = await temporaryDirectory("doctorcre-home-retirement-", t);
  const built = await buildArtifact({ root: ROOT, outDir, commit: COMMIT });
  const { routeContract, isRetiredPage } = await import("../src/ui/js/routes.ts");
  assert.equal(routeContract.routes["/"], "workspace.html");
  const redirects = z.object({ redirects: z.record(z.string(), z.string()) }).parse(routeContract).redirects;
  assert.equal(redirects["/business"], "/");
  for (const path of ["/doc-chats/work", "/tasks", "/work"]) assert.ok(isRetiredPage(path), path);
  const paths = built.manifest.files.map((file) => file.path);
  for (const path of [
    "review-workflows.html",
    "js/workspace-command-center.js",
    "js/workspace-command-center-model.js",
    "business-workspace.html",
    "js/business-workspace.js",
    "js/business-workspace-model.js",
    "tasks.html",
    "js/task-records.js",
    "js/task-records-model.js",
    "js/local-drafts.mjs",
  ]) {
    assert.equal(paths.includes(path), false, `${path} is retired`);
  }
  for (const path of [
    "workspace.html",
    "review-workflows-moved.html",
    "js/ui-visual-system.generated.js",
    "js/ui-command-feedback.generated.js",
    "css/business-workspace.css",
  ]) {
    assert.equal(paths.includes(path), true, `${path} still serves live callers`);
  }
});

async function moduleGraph(siteDir: string, entries: readonly string[]) {
  await init;
  const staticDeps = new Set<string>(entries);
  const dynamicDeps = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const current = queue.pop();
    if (!current) continue;
    const source = await readFile(join(siteDir, current), "utf8");
    const [imports] = parse(source);
    for (const { d, n } of imports) {
      if (!n?.startsWith(".")) continue;
      const target = posix.normalize(posix.join(posix.dirname(current), n));
      if (d === -1) {
        if (!staticDeps.has(target)) {
          staticDeps.add(target);
          queue.push(target);
        }
      } else {
        dynamicDeps.add(target);
      }
    }
  }
  return { staticDeps, dynamicDeps };
}

test("Clients, Vendors, and Deals isolate shared notes from Leads, trim non-English Zod locales, and preload core partner screens", async (t) => {
  const outDir = await temporaryDirectory("doctorcre-cold-loads-", t);
  const built = await buildArtifact({ root: ROOT, outDir, commit: COMMIT });
  const siteDir = join(outDir, "site");
  const leadsAppAsset = "js/ui-leads-workspace-app.generated.js";
  const sharedNotesAsset = "js/ui-shared-notes.generated.js";

  await t.test(
    "Clients/Vendors and Deals depend on shared-notes instead of the Leads workspace controller",
    async () => {
      const businessGraph = await moduleGraph(siteDir, ["js/ui-workspace-business.generated.js"]);
      const pipelineGraph = await moduleGraph(siteDir, ["js/ui-pipeline.generated.js"]);
      const leadsGraph = await moduleGraph(siteDir, [leadsAppAsset]);

      assert.equal(
        businessGraph.staticDeps.has(leadsAppAsset),
        false,
        "business static graph excludes leads workspace",
      );
      assert.equal(
        businessGraph.dynamicDeps.has(leadsAppAsset),
        false,
        "business dynamic graph excludes leads workspace",
      );
      assert.equal(
        pipelineGraph.staticDeps.has(leadsAppAsset),
        false,
        "pipeline static graph excludes leads workspace",
      );
      assert.equal(
        pipelineGraph.dynamicDeps.has(leadsAppAsset),
        false,
        "pipeline dynamic graph excludes leads workspace",
      );
      assert.equal(businessGraph.staticDeps.has(sharedNotesAsset), true, "business imports shared-notes");
      assert.equal(pipelineGraph.dynamicDeps.has(sharedNotesAsset), true, "pipeline dynamically imports shared-notes");
      assert.equal(leadsGraph.staticDeps.has(sharedNotesAsset), true, "leads imports shared-notes");
    },
  );

  await t.test("browser Zod bundles ship only English locales and preserve English validation messages", async () => {
    for (const barrel of [
      "node_modules/zod/v4/classic/external.js",
      "node_modules/zod/v4/core/index.js",
      "node_modules/zod/v4/mini/external.js",
    ]) {
      const barrelSource = await readFile(join(ROOT, barrel), "utf8");
      assert.match(barrelSource, /from "\.\.\/locales\/index\.js"/, `${barrel} imports ../locales/index.js`);
    }
    const jsFiles = (await readdir(join(siteDir, "js"))).filter((file) => file.endsWith(".js"));
    let englishHits = 0;
    const nonEnglishMarkers = [
      ["de", "Ungültige Eingabe"],
      ["ja", "無効な入力"],
      ["fr", "Entrée invalide"],
      ["es", "Entrada inválida"],
      ["ar", "إدخال غير صالح"],
    ] as const;
    for (const file of jsFiles) {
      const content = await readFile(join(siteDir, "js", file), "utf8");
      if (content.includes("Invalid input: expected")) englishHits++;
      for (const [locale, marker] of nonEnglishMarkers) {
        assert.equal(content.includes(marker), false, `${file} must not ship Zod ${locale} locale`);
      }
    }
    assert.ok(englishHits > 0, "browser bundle retains English Zod validation errors");

    const probeSource = `
      import { z } from "zod";
      const result = z.string().safeParse(123);
      export const locales = Object.keys(z.locales);
      export const message = result.success ? "" : (result.error.issues[0]?.message ?? "");
    `;
    const probeBundle = await uiBundle(
      async (path) => (path === "src/ui/probe.ts" ? probeSource : null),
      "src/ui/probe.ts",
    );
    const probeModule: unknown = await import(`data:text/javascript;base64,${probeBundle.toString("base64")}`);
    const probeResult = z.object({ locales: z.array(z.string()), message: z.string() }).parse(probeModule);
    assert.deepEqual(probeResult.locales, ["en"]);
    assert.equal(probeResult.message, "Invalid input: expected string, received number");
  });

  await t.test(
    "core partner pages emit versioned modulepreload tags for their entry and transitive modules",
    async () => {
      const manifestPaths = new Set(built.manifest.files.map((file) => file.path));
      const preloadedPages: readonly [page: string, requiredPreloads: readonly string[]][] = [
        [
          "workspace.html",
          ["js/ui-app-shell.generated.js", "js/ui-app-layout.generated.js", "js/ui-inbox.generated.js"],
        ],
        ["inbox.html", ["js/ui-app-shell.generated.js", "js/ui-app-layout.generated.js", "js/ui-inbox.generated.js"]],
        [
          "pipeline.html",
          [
            "js/ui-deals-board-preload.generated.js",
            "js/ui-app-shell.generated.js",
            "js/ui-app-layout.generated.js",
            "js/ui-pipeline.generated.js",
            "js/ui-pipeline-model.generated.js",
          ],
        ],
        [
          "business.html",
          [
            "js/ui-app-shell.generated.js",
            "js/ui-app-layout.generated.js",
            "js/ui-workspace-business.generated.js",
            sharedNotesAsset,
          ],
        ],
        [
          "doc-chats.html",
          ["js/ui-app-shell.generated.js", "js/ui-app-layout.generated.js", "js/ui-doc-chat.generated.js"],
        ],
        [
          "calendar.html",
          [
            "js/ui-app-shell.generated.js",
            "js/ui-app-layout.generated.js",
            "js/ui-calendar.generated.js",
            "js/ui-calendar-model.generated.js",
          ],
        ],
        [
          "invoices.html",
          [
            "js/ui-app-shell.generated.js",
            "js/ui-app-layout.generated.js",
            "js/ui-invoice-tracker.generated.js",
            "js/ui-invoice-tracker-model.generated.js",
          ],
        ],
        [
          "search.html",
          [
            "js/ui-app-shell.generated.js",
            "js/ui-app-layout.generated.js",
            "js/ui-search-page.generated.js",
            "js/ui-search-model.generated.js",
          ],
        ],
        [
          "marketing.html",
          ["js/ui-app-shell.generated.js", "js/ui-app-layout.generated.js", "js/ui-marketing.generated.js"],
        ],
      ];
      for (const [page, requiredPreloads] of preloadedPages) {
        const html = await readFile(join(siteDir, page), "utf8");
        const preloads = new Set<string>();
        for (const [, module = ""] of html.matchAll(
          /<link rel="modulepreload" href="\/([^"? ]+)(?:\?v=[0-9a-f]{16})?">/g,
        )) {
          assert.ok(manifestPaths.has(module), `${page} preloads existing asset ${module}`);
          preloads.add(module);
        }
        for (const target of requiredPreloads) {
          assert.match(
            html,
            new RegExp(`<link rel="modulepreload" href="/${target}\\?v=[0-9a-f]{16}">`),
            `${page} preloads versioned ${target}`,
          );
          assert.ok(preloads.has(target), `${page} preloads ${target}`);
        }
        if (page === "business.html" || page === "pipeline.html") {
          assert.equal(preloads.has(leadsAppAsset), false, `${page} must not preload leads workspace`);
        }
        assert.equal(sourcePage(html), await readFile(join(ROOT, page), "utf8"), `${page} source preserved`);
      }
    },
  );
});
