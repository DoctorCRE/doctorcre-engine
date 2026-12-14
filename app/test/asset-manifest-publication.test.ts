import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { buildArtifact } from "../scripts/artifact.mjs";
import { type Descriptor, startFixture } from "../scripts/fixture-http.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";

const manifestSchema = z.looseObject({
  schema: z.string(),
  repository: z.string(),
  source_commit: z.string(),
  files: z.array(z.looseObject({ path: z.string(), bytes: z.number(), sha256: z.string() })),
});
const builtArtifact = z.object({ archive: z.instanceof(Buffer), manifest: manifestSchema });
const proofRequirement = z.object({
  assertions: z.tuple([z.object({ predicate: z.string() })], z.unknown()),
  safety: z.object({ max_requests: z.number() }),
});
const proofReceipt = z.object({
  status: z.string(),
  error: z.string().optional(),
  assets: z.array(z.object({ path: z.string() })).optional(),
  release: z.object({ source_commit: z.string() }).optional(),
});

type ArtifactVerifier = { verifyArtifact(archive: Buffer, digest?: string): Promise<{ manifest: unknown }> };
function isArtifactVerifier(value: unknown): value is ArtifactVerifier {
  return (
    typeof value === "object" &&
    value !== null &&
    "verifyArtifact" in value &&
    typeof value.verifyArtifact === "function"
  );
}
const artifact: unknown = await import("../scripts/artifact.mjs");
if (!isArtifactVerifier(artifact)) throw new Error("Missing artifact verifier");
const { verifyArtifact } = artifact;

type Binding = { fetch(request: Request): Promise<Response> };
type Worker = {
  handleDoctorcreRequest(
    request: Request,
    env: { ASSETS?: Binding; CARR?: Binding; GIT_SHA?: string; APP_ENV?: string },
  ): Promise<Response>;
};
function isWorker(value: unknown): value is Worker {
  return (
    typeof value === "object" &&
    value !== null &&
    "handleDoctorcreRequest" in value &&
    typeof value.handleDoctorcreRequest === "function"
  );
}
const worker: unknown = await import("../src/worker.js");
if (!isWorker(worker)) throw new Error("Missing App request handler");
const { handleDoctorcreRequest } = worker;

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Missing manifest fixture value");
  return value;
}

const root = fileURLToPath(new URL("../", import.meta.url));
const commit = "1".repeat(40);

test("the public manifest identifies the built commit and every deployed payload byte", async (t) => {
  const outDir = temporaryDirectory("doctorcre-public-manifest-", t);
  await buildArtifact({ root, outDir, commit });
  const bytes = await readFile(join(outDir, "site/artifact-manifest.json"));
  assert.deepEqual(bytes, await readFile(join(outDir, "doctorcre-app.manifest.json")));
  const manifest = manifestSchema.parse(JSON.parse(bytes.toString("utf8")));
  assert.equal(manifest.schema, "doctorcre-static-artifact.v1");
  assert.equal(manifest.repository, "DoctorCRE/doctorcre-app");
  assert.equal(manifest.source_commit, commit);
  for (const file of manifest.files) {
    assert.ok(!file.path.endsWith(".map"), "no source maps in the deployed inventory");
    const payload = await readFile(join(outDir, "site", file.path));
    assert.equal(payload.length, file.bytes, file.path);
    assert.equal(createHash("sha256").update(payload).digest("hex"), file.sha256, file.path);
  }
  const response = await handleDoctorcreRequest(new Request("https://app.example/artifact-manifest.json"), {
    ASSETS: {
      fetch: async (request) => {
        assert.equal(new URL(request.url).pathname, "/artifact-manifest.json");
        assert.equal(request.headers.get("cookie"), null);
        return new Response(bytes, { headers: { "content-type": "application/json" } });
      },
    },
    CARR: {
      fetch() {
        throw new Error("public build metadata must not require CARR");
      },
    },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(required(response.headers.get("content-type")), /application\/json/);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
});

test("manifest access is read-only and preserves HEAD, missing binding and missing file responses", async () => {
  const url = "https://app.example/artifact-manifest.json";
  let calls = 0;
  const env = {
    ASSETS: {
      fetch: async (request: Request) => {
        calls++;
        assert.equal(request.method, "HEAD");
        return new Response(null, { status: 404 });
      },
    },
  };
  assert.equal((await handleDoctorcreRequest(new Request(url, { method: "HEAD" }), env)).status, 404);
  assert.equal((await handleDoctorcreRequest(new Request(url, { method: "POST" }), env)).status, 405);
  assert.equal(calls, 1);
  assert.equal((await handleDoctorcreRequest(new Request(url), {})).status, 503);
});

test("declared production proof follows built and renamed assets and refuses conflicting evidence", async (t) => {
  const outDir = temporaryDirectory("doctorcre-manifest-proof-", t);
  const built = builtArtifact.parse(await buildArtifact({ root, outDir, commit }));
  const verified = await verifyArtifact(built.archive);
  assert.deepEqual(verified.manifest, built.manifest);
  const requirement = proofRequirement.parse(
    JSON.parse(await readFile(join(root, "proofs/requirements/asset-manifest-publication.json"), "utf8")),
  );
  assert.ok(requirement.assertions[0].predicate.includes("scripts/prove-asset-manifest-publication.mjs"));
  const payload = new Map(
    await Promise.all(
      built.manifest.files.map(
        async (row): Promise<[string, Buffer]> => [row.path, await readFile(join(outDir, "site", row.path))],
      ),
    ),
  );
  const history = temporaryDirectory("doctorcre-manifest-history-", t);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: history, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init");
  const record = async (value: string) => {
    await writeFile(join(history, "revision.txt"), value);
    git("add", "revision.txt");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      value,
    );
    return git("rev-parse", "HEAD");
  };
  const ancestor = await record("ancestor");
  const descendant = await record("descendant");
  git("checkout", "--orphan", "unrelated");
  const unrelated = await record("unrelated");
  const slowBin = join(history, "bin");
  const slowPid = join(history, "slow-git.pid");
  await mkdir(slowBin);
  await writeFile(
    join(slowBin, "git"),
    `#!/bin/sh
printf '%s\\n' "$$" > slow-git.pid
exec sleep 10
`,
    { mode: 0o755 },
  );
  for (const mode of [
    "ancestry-timeout",
    "descendant",
    "non-descendant",
    "unknown",
    "unknown-release",
    "descendant-identity",
    "built",
    "legacy",
    "unrelated",
    "renamed",
    "identity",
    "corrupt",
    "digest",
    "missing",
    "redirect",
    "cache",
    "unsafe",
    "timeout",
  ])
    await t.test(mode, async (t) => {
      const manifest = structuredClone(built.manifest),
        files = new Map(payload),
        seen: { path: string; method: string | undefined }[] = [];
      const requiredCommit =
        mode === "unknown"
          ? "f".repeat(40)
          : ["ancestry-timeout", "descendant", "non-descendant", "unknown-release", "descendant-identity"].includes(
                mode,
              )
            ? ancestor
            : commit;
      const released =
        mode === "non-descendant"
          ? unrelated
          : mode === "unknown-release"
            ? "f".repeat(40)
            : ["ancestry-timeout", "descendant", "descendant-identity"].includes(mode)
              ? descendant
              : commit;
      manifest.source_commit = mode === "descendant-identity" ? ancestor : released;
      if (mode === "renamed")
        for (const row of manifest.files.filter((row) => row.path.startsWith("js/") && row.path.endsWith(".js"))) {
          const next = row.path.replace("js/", "js/renamed-");
          files.set(next, required(files.get(row.path)));
          files.delete(row.path);
          row.path = next;
        }
      if (mode === "legacy") manifest.repository = "jbookout/doctorcre-app";
      if (mode === "unrelated") manifest.repository = "DoctorCRE/other";
      if (mode === "identity") manifest.source_commit = "2".repeat(40);
      if (mode === "unsafe") required(manifest.files[0]).path = "../private.js";
      const routes = new Map<string, Descriptor>();
      for (const name of ["app-release", "artifact-manifest.json", ...files.keys()]) {
        const response = await handleDoctorcreRequest(new Request("https://app.example/" + name), {
          GIT_SHA: released,
          APP_ENV: "production",
          ASSETS: {
            fetch: async (request) => {
              const key = new URL(request.url).pathname.slice(1);
              if (key === "artifact-manifest.json")
                return new Response(JSON.stringify(manifest), { headers: { "content-type": "application/json" } });
              if (mode === "redirect") return new Response(null, { status: 302, headers: { location: "/business" } });
              const data = files.get(key);
              if (!data || mode === "missing") return new Response(null, { status: 404 });
              const content = Buffer.from(data);
              if (mode === "digest") content[0] = required(content[0]) ^ 1;
              return new Response(mode === "corrupt" ? Buffer.from("corrupt") : content);
            },
          },
        });
        routes.set("/" + name, {
          status: response.status,
          body: Buffer.from(await response.arrayBuffer()),
          contentType: response.headers.get("content-type") || "application/octet-stream",
          headers: {
            ...Object.fromEntries(response.headers),
            ...(mode === "cache" ? { "cache-control": "public" } : {}),
          },
          ...(mode === "timeout" ? { hold: "timeout" } : {}),
          ...(mode === "ancestry-timeout" && name === "app-release" ? { delayMs: 1500 } : {}),
        });
      }
      const server = await startFixture({ routes });
      t.after(() => server.close());
      if (mode === "ancestry-timeout") assert.equal((await fetch(server.origin + "/app-release")).status, 403);
      const timeoutMs = mode === "timeout" ? 100 : mode === "ancestry-timeout" ? 3000 : 30000;
      const child = spawn(
        process.execPath,
        [
          join(root, "scripts/prove-asset-manifest-publication.mjs"),
          "--origin",
          server.origin,
          "--commit",
          requiredCommit,
          "--timeout-ms",
          String(timeoutMs),
        ],
        {
          cwd: history,
          env: { ...process.env, ...(mode === "ancestry-timeout" ? { PATH: slowBin + ":" + process.env.PATH } : {}) },
          stdio: ["ignore", "pipe", "pipe"],
          // Allow proof startup while keeping the cutoff below a fresh git deadline after the release delay.
          ...(mode === "ancestry-timeout" ? { timeout: 4250, killSignal: "SIGKILL" } : {}),
        },
      );
      let stdout = "",
        stderr = "";
      child.stdout.on("data", (data) => {
        stdout += data;
      });
      child.stderr.on("data", (data) => {
        stderr += data;
      });
      const [code, signal] = await once(child, "close");
      assert.equal(signal, null, "proof exits on its own deadline");
      seen.push(
        ...server.requests
          .filter((row) => row.headers["x-doctorcre-release-reader"] === "1")
          .map((row) => ({ method: row.method, path: row.target })),
      );
      assert.equal(
        code,
        ["built", "legacy", "renamed", "descendant"].includes(mode)
          ? 0
          : ["timeout", "ancestry-timeout", "unknown", "unknown-release"].includes(mode)
            ? 78
            : 1,
        stdout + stderr,
      );
      if (mode === "ancestry-timeout") {
        assert.deepEqual(
          seen.map((row) => row.path),
          ["/app-release"],
        );
        const pid = Number(await readFile(slowPid, "utf8"));
        assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
      }
      const receipt = proofReceipt.parse(JSON.parse(stdout));
      assert.equal(receipt.status, code === 0 ? "passed" : "failed");
      if (mode === "ancestry-timeout") assert.equal(receipt.error, "Proof deadline exceeded");
      if (!code) {
        assert.equal(required(receipt.assets).length, 2);
        assert.deepEqual(
          required(receipt.assets).map((row) => row.path),
          manifest.files
            .map((row) => row.path)
            .filter((path) => /^js\/.*\.js$/.test(path))
            .sort()
            .slice(0, 2),
        );
        assert.equal(required(receipt.release).source_commit, released);
        assert.equal(seen.length, requirement.safety.max_requests);
      }
      if (mode === "non-descendant") assert.match(required(receipt.error), /release commit mismatch/);
      if (["unknown", "unknown-release"].includes(mode))
        assert.match(required(receipt.error), /ancestry evidence unavailable/);
      if (mode === "descendant-identity") assert.match(required(receipt.error), /manifest commit mismatch/);
      assert.ok(seen.length <= requirement.safety.max_requests);
      assert.ok(seen.every((row) => row.method === "GET" && row.path !== "/business"));
      if (mode === "built")
        assert.equal(
          (await fetch(server.origin + "/%2e%2e%2fprivate", { headers: { "x-doctorcre-release-reader": "1" } })).status,
          400,
        );
    });
});

test("artifact verification preserves alias bytes and digest checks and refuses unrelated repositories", async () => {
  const { default: tar } = await import("tar-stream");
  for (const repository of ["jbookout/doctorcre-app", "DoctorCRE/doctorcre-app", "DoctorCRE/other"]) {
    const payload = Buffer.from("export const fixture = true;\n");
    const manifest = {
      schema: "doctorcre-static-artifact.v1",
      repository,
      source_commit: commit,
      files: [
        { path: "js/fixture.js", bytes: payload.length, sha256: createHash("sha256").update(payload).digest("hex") },
      ],
    };
    const pack = tar.pack(),
      chunks: Buffer[] = [];
    const reading = (async () => {
      for await (const chunk of pack) {
        if (!Buffer.isBuffer(chunk)) throw new Error("Expected archive bytes");
        chunks.push(chunk);
      }
    })();
    const entries: [string, Buffer][] = [
      ["artifact-manifest.json", Buffer.from(JSON.stringify(manifest))],
      ["js/fixture.js", payload],
    ];
    for (const [name, bytes] of entries)
      await new Promise<void>((resolve, reject) =>
        pack.entry({ name, size: bytes.length }, bytes, (error) => (error ? reject(error) : resolve())),
      );
    pack.finalize();
    await reading;
    const archive = Buffer.concat(chunks),
      before = Buffer.from(archive),
      digest = createHash("sha256").update(archive).digest("hex");
    if (repository === "DoctorCRE/other") await assert.rejects(verifyArtifact(archive, digest), /identity/);
    else {
      assert.deepEqual((await verifyArtifact(archive, digest)).manifest, manifest);
      await assert.rejects(verifyArtifact(archive, "0".repeat(64)), /digest|SHA|sha/);
      assert.deepEqual(archive, before);
    }
  }
});
