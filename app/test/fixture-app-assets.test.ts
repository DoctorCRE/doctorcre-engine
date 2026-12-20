import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { artifactInputFingerprint, buildArtifact } from "../scripts/artifact.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { cloneCommittedApp } from "./committed-app-fixture.ts";
import { proofAssetSnapshot } from "./proof-asset-snapshot.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CACHE_ROOT = join(ROOT, "node_modules", ".cache", "app-asset-snapshot");

test("appAssetSnapshot caches content-addressed builds on disk and isolates map mutations", async (t) => {
  const fingerprint = await artifactInputFingerprint(ROOT);
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
  const cachedSite = join(CACHE_ROOT, fingerprint);

  const builtDir = temporaryDirectory("app-asset-reference-", t);
  await buildArtifact({ root: ROOT, outDir: builtDir });
  const reference = await appAssetSnapshot(join(builtDir, "site"));

  const first = await appAssetSnapshot();
  assert.equal(existsSync(join(cachedSite, "artifact-manifest.json")), true, "disk cache is populated");
  assert.deepEqual([...first.keys()].sort(), [...reference.keys()].sort());
  for (const [key, entry] of reference) {
    const actual = first.get(key);
    assert.ok(actual, `missing ${key}`);
    assert.equal(actual.contentType, entry.contentType);
    assert.equal(actual.body.equals(entry.body), true, `bytes match for ${key}`);
  }

  first.set("/synthetic-mutation", { body: Buffer.from("mutated"), contentType: "text/plain" });
  first.delete("/workspace.html");

  const second = await appAssetSnapshot();
  assert.equal(second.has("/synthetic-mutation"), false, "caller Map.set does not leak into cache");
  assert.equal(second.has("/workspace.html"), true, "caller Map.delete does not leak into cache");

  const proof = await proofAssetSnapshot();
  const expectedJsKeys = [...reference.keys()].filter((key) => key.startsWith("/js/")).sort();
  assert.deepEqual([...proof.keys()].sort(), expectedJsKeys);
});

test("appAssetSnapshot isolates entry and buffer mutations across callers", async () => {
  const first = await appAssetSnapshot();
  const workspace = first.get("/workspace.html");
  const manifest = first.get("/artifact-manifest.json");
  assert.ok(workspace && workspace.body.length > 0);
  assert.ok(manifest && manifest.body.length > 0);

  const originalWorkspaceBody = Buffer.from(workspace.body);
  const originalWorkspaceType = workspace.contentType;
  const originalManifestBody = Buffer.from(manifest.body);
  const originalManifestType = manifest.contentType;

  workspace.body[0] = (workspace.body[0] ?? 0) ^ 0xff;
  workspace.contentType = "text/plain";
  manifest.body = Buffer.from("synthetic-replaced-body");
  manifest.contentType = "text/plain";

  const second = await appAssetSnapshot();
  const nextWorkspace = second.get("/workspace.html");
  const nextManifest = second.get("/artifact-manifest.json");
  assert.ok(nextWorkspace);
  assert.ok(nextManifest);
  assert.equal(nextWorkspace.body.equals(originalWorkspaceBody), true, "in-place Buffer write does not leak");
  assert.equal(nextWorkspace.contentType, originalWorkspaceType, "contentType write does not leak");
  assert.equal(nextManifest.body.equals(originalManifestBody), true, "entry.body replacement does not leak");
  assert.equal(nextManifest.contentType, originalManifestType, "manifest contentType write does not leak");
});

test("appAssetSnapshot invalidates when any tracked source input changes", async (t) => {
  const clone = cloneCommittedApp(ROOT, temporaryDirectory("app-asset-invalidation-", t));
  await symlink(join(ROOT, "node_modules"), join(clone, "node_modules"), "dir");

  const beforeHash = await artifactInputFingerprint(clone);
  const before = await appAssetSnapshot(undefined, clone);
  const marker = "<!-- synthetic-invalidation-marker -->";
  const pagePath = join(clone, "workspace.html");
  const original = await readFile(pagePath, "utf8");
  await writeFile(pagePath, `${original}\n${marker}`);

  const afterHash = await artifactInputFingerprint(clone);
  assert.notEqual(afterHash, beforeHash, "fingerprint changes when a source file changes");
  const after = await appAssetSnapshot(undefined, clone);
  t.after(() => rm(join(CACHE_ROOT, afterHash), { recursive: true, force: true }));

  const beforeHtml = before.get("/workspace.html")?.body.toString("utf8") ?? "";
  const afterHtml = after.get("/workspace.html")?.body.toString("utf8") ?? "";
  assert.equal(beforeHtml.includes(marker), false);
  assert.equal(afterHtml.includes(marker), true, "snapshot reflects edited source bytes");
});

test("appAssetSnapshot falls back to an in-memory build when the disk cache root is non-traversable", async (t) => {
  const lockedCache = temporaryDirectory("app-asset-locked-cache-", t);
  await chmod(lockedCache, 0o444);
  try {
    const snapshot = await appAssetSnapshot(undefined, ROOT, lockedCache);
    assert.ok((snapshot.get("/workspace.html")?.body.length ?? 0) > 0, "loads workspace HTML from fallback build");
    assert.ok(
      (snapshot.get("/artifact-manifest.json")?.body.length ?? 0) > 0,
      "loads artifact manifest from fallback build",
    );
  } finally {
    await chmod(lockedCache, 0o700);
  }
});

test("appAssetSnapshot falls back to an in-memory build when the disk cache root is read-only", async (t) => {
  const readOnlyCache = temporaryDirectory("app-asset-readonly-cache-", t);
  await chmod(readOnlyCache, 0o555);
  try {
    const snapshot = await appAssetSnapshot(undefined, ROOT, readOnlyCache);
    assert.ok((snapshot.get("/workspace.html")?.body.length ?? 0) > 0, "loads workspace HTML from fallback build");
    assert.ok(
      (snapshot.get("/artifact-manifest.json")?.body.length ?? 0) > 0,
      "loads artifact manifest from fallback build",
    );
  } finally {
    await chmod(readOnlyCache, 0o700);
  }
});

test("appAssetSnapshot builds once across concurrent cold processes sharing a disk cache", async (t) => {
  const sharedCache = temporaryDirectory("app-asset-single-flight-", t);
  const helper = `
import { registerHooks } from "node:module";
let builds = 0;
registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (url.endsWith("/scripts/artifact.ts")) {
      const source = typeof result.source === "string" ? result.source : Buffer.from(result.source).toString("utf8");
      return {
        ...result,
        source: source.replace(
          "export async function buildArtifact(",
          "export async function buildArtifact(...__args) { globalThis.__snapshotBuilds = (globalThis.__snapshotBuilds || 0) + 1; return __originalBuildArtifact(...__args); }\\nasync function __originalBuildArtifact(",
        ),
      };
    }
    return result;
  },
});
const { appAssetSnapshot } = await import(process.argv[1]);
process.send?.({ ready: true });
await new Promise((resolve) => process.once("message", resolve));
const snapshot = await appAssetSnapshot(undefined, process.argv[2], process.argv[3]);
const workspace = snapshot.get("/workspace.html")?.body.length ?? 0;
const manifest = snapshot.get("/artifact-manifest.json")?.body.length ?? 0;
builds = Number(globalThis.__snapshotBuilds || 0);
process.send?.({ builds, workspace, manifest });
`;
  const moduleUrl = pathToFileURL(join(ROOT, "scripts", "fixture-app-assets.ts")).href;
  const workers = Array.from({ length: 4 }, () => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", helper, moduleUrl, ROOT, sharedCache], {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    let resolveReady: () => void = () => {};
    let resolveDone: (value: { builds: number; workspace: number; manifest: number }) => void = () => {};
    let rejectAll: (error: Error) => void = () => {};
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectAll = reject;
    });
    const done = new Promise<{ builds: number; workspace: number; manifest: number }>((resolve, reject) => {
      resolveDone = resolve;
      const previousReject = rejectAll;
      rejectAll = (error) => {
        previousReject(error);
        reject(error);
      };
    });
    child.on("message", (message: unknown) => {
      if (typeof message !== "object" || message === null) return;
      if ("ready" in message) resolveReady();
      else if ("builds" in message && "workspace" in message && "manifest" in message) {
        resolveDone({
          builds: Number(message.builds),
          workspace: Number(message.workspace),
          manifest: Number(message.manifest),
        });
      }
    });
    child.once("exit", (code, signal) => {
      if (code !== 0) rejectAll(new Error(`worker exited ${code ?? signal}: ${stderr}`));
    });
    return { child, ready, done };
  });
  t.after(() => {
    for (const worker of workers) {
      if (worker.child.exitCode === null && worker.child.signalCode === null) worker.child.kill("SIGKILL");
    }
  });
  await Promise.all(workers.map((worker) => worker.ready));
  for (const worker of workers) worker.child.send({ go: true });
  const results = await Promise.all(workers.map((worker) => worker.done));
  assert.equal(
    results.reduce((total, row) => total + row.builds, 0),
    1,
    `expected a single cold build across 4 concurrent processes, got ${JSON.stringify(results)}`,
  );
  for (const row of results) {
    assert.ok(row.workspace > 0, "worker returned workspace HTML");
    assert.ok(row.manifest > 0, "worker returned artifact manifest");
    assert.equal(row.workspace, results[0]?.workspace, "workers returned identical workspace size");
    assert.equal(row.manifest, results[0]?.manifest, "workers returned identical manifest size");
  }
});

test("prepare-offline-tour warms the disk asset snapshot cache before browser shards start", async (t) => {
  const clone = cloneCommittedApp(ROOT, temporaryDirectory("app-asset-pretest-warm-", t));
  await mkdir(join(clone, "node_modules"), { recursive: true });
  for (const entry of await readdir(join(ROOT, "node_modules"))) {
    if (entry === ".cache") continue;
    await symlink(join(ROOT, "node_modules", entry), join(clone, "node_modules", entry));
  }
  for (const script of ["scripts/prepare-offline-tour.ts", "scripts/fixture-app-assets.ts"]) {
    await copyFile(join(ROOT, script), join(clone, script));
  }
  const pagePath = join(clone, "workspace.html");
  await writeFile(pagePath, `${await readFile(pagePath, "utf8")}\n<!-- synthetic-pretest-warm -->`);
  const fingerprint = await artifactInputFingerprint(clone);
  const cachedManifest = join(
    clone,
    "node_modules",
    ".cache",
    "app-asset-snapshot",
    fingerprint,
    "artifact-manifest.json",
  );
  assert.equal(existsSync(cachedManifest), false, "snapshot cache starts cold");
  execFileSync(process.execPath, ["scripts/prepare-offline-tour.ts"], { cwd: clone, stdio: "pipe" });
  assert.equal(existsSync(cachedManifest), true, "prepare-offline-tour populates the disk snapshot cache");
});

test("appAssetSnapshot serializes concurrent in-process builds for distinct fingerprints sharing a cache root", async (t) => {
  const sharedCache = temporaryDirectory("app-asset-in-process-queue-", t);
  const clone = cloneCommittedApp(ROOT, temporaryDirectory("app-asset-distinct-clone-", t));
  await symlink(join(ROOT, "node_modules"), join(clone, "node_modules"), "dir");
  const pagePath = join(clone, "workspace.html");
  const marker = "<!-- synthetic-distinct-fingerprint -->";
  await writeFile(pagePath, `${await readFile(pagePath, "utf8")}\n${marker}`);
  const [first, second] = await Promise.all([
    appAssetSnapshot(undefined, ROOT, sharedCache),
    appAssetSnapshot(undefined, clone, sharedCache),
  ]);
  assert.equal((first.get("/workspace.html")?.body.toString("utf8") ?? "").includes(marker), false);
  assert.equal((second.get("/workspace.html")?.body.toString("utf8") ?? "").includes(marker), true);
});
