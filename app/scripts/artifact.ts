import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { Readable } from "node:stream";
import { parse as parseJavaScript } from "@babel/parser";
import { init, parse } from "es-module-lexer";
import { transform } from "esbuild";
import tarStream from "tar-stream";
import { assetBudget } from "./asset-budget.ts";
import { ASSET_VERSIONS, versionAssets } from "./asset-versions.ts";
import { offlineTourShell } from "./offline-tour-shell.ts";
import { APP_REPOSITORY, isAppRepository } from "./repository-identity.ts";
import {
  isSharedSource,
  isUiAsset,
  type ReadSource,
  SHARED_SOURCE,
  UI_SOURCE,
  UI_SOURCE_EXTRAS,
  uiAssets,
} from "./ui-bundle.ts";

type Statement = ReturnType<typeof parseJavaScript>["program"]["body"][number];
type Declarator = Extract<Statement, { type: "VariableDeclaration" }>["declarations"][number];
type ObjectExpression = Extract<NonNullable<Declarator["init"]>, { type: "ObjectExpression" }>;
type ObjectProperty = Extract<ObjectExpression["properties"][number], { type: "ObjectProperty" }>;
type ArtifactFile = { path: string; bytes: number; sha256: string };
export type ArtifactManifest = {
  schema: "doctorcre-static-artifact.v1";
  repository: string;
  source_commit: string;
  entrypoint: "workspace.html";
  route_contract: { path: string; schema: string; version: string; sha256: string };
  files: ArtifactFile[];
};
type Assembled = {
  archive: Buffer;
  archiveSha256: string;
  manifest: ArtifactManifest;
  manifestContent: Buffer;
  files: Map<string, Buffer>;
};

const ROOT_FILES = ["manifest.webmanifest", "contracts/client-needs.v1.json"];
const GENERATED_PATH = "tours/day-shell.generated.js";
const isGenerated = (path: string) => path === GENERATED_PATH || isUiAsset(path);
const ROOT_DIRECTORIES = ["css", "data", "js", "public-shell", "tours", "portal"];
const BUILDER_INPUTS = [
  "scripts/artifact.ts",
  "scripts/ui-bundle.ts",
  "scripts/offline-tour-shell.ts",
  "scripts/asset-budget.ts",
  "scripts/asset-versions.ts",
  "package-lock.json",
];
const ROUTE_CONTRACT = "src/ui/js/routes.ts";
const SHA = /^[0-9a-f]{64}$/;

const digest = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");

const errorCode = (error: unknown) =>
  error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;

const bufferChunk = (chunk: unknown): Buffer => {
  if (!Buffer.isBuffer(chunk)) throw new TypeError("tar stream yielded a non-buffer chunk");
  return chunk;
};

async function required(readSource: ReadSource, path: string): Promise<Buffer> {
  const content = await readSource(path);
  if (content == null) throw new Error(`artifact input missing: ${path}`);
  return typeof content === "string" ? Buffer.from(content) : content;
}

async function walk(root: string, directory: string): Promise<string[]> {
  const paths: string[] = [];
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    const path = posix.join(directory, entry.name);
    if (entry.isDirectory()) paths.push(...(await walk(root, path)));
    else if (entry.isFile()) paths.push(path);
    else throw new Error(`artifact input must be a regular file: ${path}`);
  }
  return paths;
}

function sourceCommit(root: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
}

async function tar(entries: { path: string; content: Buffer }[]): Promise<Buffer> {
  const pack = tarStream.pack();
  const chunks: Buffer[] = [];
  const collecting = (async () => {
    for await (const chunk of pack) chunks.push(bufferChunk(chunk));
  })();
  for (const { path, content } of entries) {
    await new Promise<void>((resolve, reject) =>
      pack.entry(
        { name: path, size: content.length, type: "file", mode: 0o644, mtime: new Date(0) },
        content,
        (error) => (error ? reject(error) : resolve()),
      ),
    );
  }
  pack.finalize();
  await collecting;
  return Buffer.concat(chunks);
}

async function parseTar(archive: Buffer): Promise<Map<string, Buffer>> {
  const entries = new Map<string, Buffer>();
  const extract = tarStream.extract();
  const input = Readable.from([archive]);
  input.pipe(extract);
  for await (const entry of extract) {
    const { name: path, type } = entry.header;
    if (!path || path.startsWith("/") || path.includes("\\") || path.split("/").includes("..") || type !== "file")
      throw new Error(`unsafe artifact entry: ${path}`);
    if (entries.has(path)) throw new Error(`duplicate artifact entry: ${path}`);
    const chunks: Buffer[] = [];
    for await (const chunk of entry) chunks.push(bufferChunk(chunk));
    entries.set(path, Buffer.concat(chunks));
  }
  return entries;
}

async function inputPaths(root: string, uiPaths: Iterable<string>): Promise<string[]> {
  const pages = (await readdir(root)).filter((path) => path.endsWith(".html"));
  const paths = [...ROOT_FILES, ...pages, GENERATED_PATH, ...uiPaths];
  for (const directory of ROOT_DIRECTORIES) {
    if (!(await lstat(join(root, directory))).isDirectory())
      throw new Error(`artifact input must be a directory: ${directory}`);
    paths.push(...(await walk(root, directory)).filter((path) => !isGenerated(path)));
  }
  return [...new Set(paths)].sort();
}

async function generatedShell(readSource: ReadSource): Promise<Buffer> {
  const shell = await offlineTourShell(readSource);
  return Buffer.from(`self.TOUR_DAY_SHELL = ${JSON.stringify(shell)};\n`);
}

// A page whose first read waits on deep module graphs lists every module up front, so the browser fetches them in one wave.
// Module scripts run in document order, so each page also preloads the shell graph ahead of its entry module.
const PRELOADED_ENTRIES: ReadonlyMap<string, string[]> = new Map([
  [
    "workspace.html",
    ["js/ui-home-boot-preload.generated.js", "js/ui-app-shell.generated.js", "js/ui-inbox.generated.js"],
  ],
  ["inbox.html", ["js/ui-app-shell.generated.js", "js/ui-inbox.generated.js"]],
  [
    "leads.html",
    ["js/ui-app-shell.generated.js", "js/ui-lead-management.generated.js", "js/ui-leads-workspace-app.generated.js"],
  ],
  [
    "pipeline.html",
    ["js/ui-deals-board-preload.generated.js", "js/ui-app-shell.generated.js", "js/ui-pipeline.generated.js"],
  ],
  ["business.html", ["js/ui-app-shell.generated.js", "js/ui-workspace-business.generated.js"]],
  ["doc-chats.html", ["js/ui-app-shell.generated.js", "js/ui-doc-chat.generated.js"]],
  ["calendar.html", ["js/ui-app-shell.generated.js", "js/ui-calendar.generated.js"]],
  ["invoices.html", ["js/ui-app-shell.generated.js", "js/ui-invoice-tracker.generated.js"]],
  ["search.html", ["js/ui-app-shell.generated.js", "js/ui-search-page.generated.js"]],
  ["marketing.html", ["js/ui-app-shell.generated.js", "js/ui-marketing.generated.js"]],
]);

function routeContractField(declaration: ObjectExpression, key: string): string {
  const fields = declaration.properties.filter(
    (node): node is ObjectProperty =>
      node.type === "ObjectProperty" &&
      ((node.key.type === "Identifier" && node.key.name === key) ||
        (node.key.type === "StringLiteral" && node.key.value === key)),
  );
  if (fields.length !== 1) throw new Error(`routeContract.${key} must occur once`);
  const [field] = fields;
  if (field?.value.type !== "StringLiteral") throw new Error(`routeContract.${key} must be a literal string`);
  return field.value.value;
}

function routeContractVersion(content: Buffer): { schema: string; version: string } {
  const ast = parseJavaScript(content.toString("utf8"), { sourceType: "module", plugins: ["typescript"] });
  const declaration = ast.program.body
    .flatMap((node) =>
      node.type === "ExportNamedDeclaration" && node.declaration?.type === "VariableDeclaration"
        ? node.declaration.declarations
        : [],
    )
    .find((node) => node.id.type === "Identifier" && node.id.name === "routeContract");
  const init = declaration?.init;
  if (
    init?.type !== "ObjectExpression" ||
    init.properties.some((node) => node.type === "SpreadElement" || ("computed" in node && node.computed))
  )
    throw new Error("routeContract must be declared as an object");
  return { schema: routeContractField(init, "schema"), version: routeContractField(init, "version") };
}

async function assembleArtifact(commit: string, paths: string[], readSource: ReadSource): Promise<Assembled> {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("source commit must be a full Git SHA");
  const built = new Map<string, Buffer>();
  for (const path of paths) {
    let content = await required(readSource, path);
    const preloaded = PRELOADED_ENTRIES.get(path);
    if (preloaded) {
      await init;
      const dependencies = new Set(preloaded);
      const visit = async (module: string) => {
        const [imports] = parse((await required(readSource, module)).toString());
        for (const { d, n } of imports) {
          if (d !== -1 || !n?.startsWith(".")) continue;
          const dependency = posix.normalize(posix.join(posix.dirname(module), n));
          if (dependencies.has(dependency)) continue;
          dependencies.add(dependency);
          await visit(dependency);
        }
      };
      for (const entry of preloaded) await visit(entry);
      const preload = [...dependencies].map((module) => `<link rel="modulepreload" href="/${module}">`).join("\n");
      content = Buffer.from(content.toString().replace("</head>", `${preload}\n</head>`));
    }
    if (path.startsWith("js/") && /\.m?js$/.test(path)) {
      const result = await transform(content.toString("utf8"), {
        target: "es2022",
        legalComments: "none",
        minify: true,
        charset: "utf8",
      });
      content = Buffer.from(result.code);
    }
    if (path.startsWith("css/") && path.endsWith(".css")) {
      const result = await transform(content.toString("utf8"), { loader: "css", minify: true, legalComments: "none" });
      content = Buffer.from(result.code);
    }
    built.set(path, content);
  }
  const { files, versions } = versionAssets(built);
  files.set(ASSET_VERSIONS, Buffer.from(`${JSON.stringify(Object.fromEntries([...versions].sort()), null, 2)}\n`));
  const ordered = [...files].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const payload = ordered.map(([path, bytes]) => ({ path, bytes: bytes.length, sha256: digest(bytes) }));

  const content = await required(readSource, ROUTE_CONTRACT);
  const parsed = routeContractVersion(content);
  const manifest: ArtifactManifest = {
    schema: "doctorcre-static-artifact.v1",
    repository: APP_REPOSITORY,
    source_commit: commit,
    entrypoint: "workspace.html",
    route_contract: { path: ROUTE_CONTRACT, schema: parsed.schema, version: parsed.version, sha256: digest(content) },
    files: payload,
  };
  assetBudget(payload.length);
  const manifestContent = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  const entries = [
    { path: "artifact-manifest.json", content: manifestContent },
    ...ordered.map(([path, content]) => ({ path, content })),
  ];
  entries.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  const archive = await tar(entries);
  const archiveSha256 = digest(archive);
  return { archive, archiveSha256, manifest, manifestContent, files };
}

export async function buildArtifact({
  root,
  outDir,
  commit = sourceCommit(root),
}: {
  root: string;
  outDir: string;
  commit?: string;
}): Promise<{ archive: Buffer; archiveSha256: string; manifest: ArtifactManifest }> {
  const ui = await uiAssets((path) => readFile(join(root, path)));
  const shell = await generatedShell(async (path) => ui.get(path) ?? readFile(join(root, path)));
  const paths = await inputPaths(root, ui.keys());
  const readSource = async (path: string) => {
    if (path === GENERATED_PATH) return shell;
    if (ui.has(path)) return ui.get(path);
    const sourcePath = join(root, path);
    if (!(await lstat(sourcePath)).isFile()) throw new Error(`artifact input is not a file: ${path}`);
    return readFile(sourcePath);
  };
  const { archive, archiveSha256, manifest, manifestContent, files } = await assembleArtifact(
    commit,
    paths,
    readSource,
  );
  const siteDir = join(outDir, "site");
  await rm(siteDir, { recursive: true, force: true });
  await mkdir(siteDir, { recursive: true });
  await writeFile(join(siteDir, "artifact-manifest.json"), manifestContent);
  for (const [path, content] of files) {
    const deploymentPath = join(siteDir, path);
    await mkdir(dirname(deploymentPath), { recursive: true });
    await writeFile(deploymentPath, content);
  }
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, "doctorcre-app.tar"), archive);
  await writeFile(join(outDir, "doctorcre-app.manifest.json"), manifestContent);
  await writeFile(join(outDir, "doctorcre-app.tar.sha256"), `${archiveSha256}  doctorcre-app.tar\n`);
  return { archive, archiveSha256, manifest };
}

const isFileRow = (value: unknown): value is ArtifactFile =>
  typeof value === "object" &&
  value !== null &&
  "path" in value &&
  typeof value.path === "string" &&
  value.path !== "artifact-manifest.json" &&
  !value.path.startsWith("/") &&
  !value.path.split("/").includes("..") &&
  "sha256" in value &&
  typeof value.sha256 === "string" &&
  SHA.test(value.sha256) &&
  "bytes" in value &&
  typeof value.bytes === "number" &&
  Number.isSafeInteger(value.bytes) &&
  value.bytes >= 0;

export async function verifyArtifact(archive: Buffer, expectedSha256: string | null = null) {
  const archiveSha256 = digest(archive);
  if (expectedSha256 && archiveSha256 !== expectedSha256) throw new Error("artifact archive digest mismatch");
  const entries = await parseTar(archive);
  const manifestContent = entries.get("artifact-manifest.json");
  if (!manifestContent) throw new Error("artifact manifest is missing");
  const manifest: unknown = JSON.parse(manifestContent.toString());
  if (
    typeof manifest !== "object" ||
    manifest === null ||
    !("repository" in manifest) ||
    !isAppRepository(manifest.repository) ||
    !("schema" in manifest) ||
    manifest.schema !== "doctorcre-static-artifact.v1" ||
    !("source_commit" in manifest) ||
    typeof manifest.source_commit !== "string" ||
    !/^[0-9a-f]{40}$/.test(manifest.source_commit)
  )
    throw new Error("artifact manifest identity is invalid");
  if (!("files" in manifest) || !Array.isArray(manifest.files) || manifest.files.length + 1 !== entries.size)
    throw new Error("artifact manifest file set is incomplete");
  const files: ArtifactFile[] = [];
  const manifestPaths = new Set<string>();
  for (const file of manifest.files) {
    if (!isFileRow(file)) throw new Error("artifact manifest file row is invalid");
    if (manifestPaths.has(file.path)) throw new Error(`duplicate artifact manifest path: ${file.path}`);
    manifestPaths.add(file.path);
    files.push(file);
    const content = entries.get(file.path);
    if (!content || content.length !== file.bytes || digest(content) !== file.sha256)
      throw new Error(`artifact payload mismatch: ${file.path}`);
  }
  return { archiveSha256, manifest: { ...manifest, files }, fileCount: files.length };
}

async function artifactSourcePaths(root: string): Promise<{ paths: string[]; sourcePaths: string[] }> {
  const [paths, uiPaths, sharedPaths] = await Promise.all([
    inputPaths(root, []),
    walk(root, UI_SOURCE),
    walk(root, SHARED_SOURCE),
  ]);
  return {
    paths,
    sourcePaths: [...new Set([...paths, ...uiPaths, ...sharedPaths.filter(isSharedSource), ...UI_SOURCE_EXTRAS])]
      .filter((path) => !isGenerated(path))
      .sort(),
  };
}

export async function artifactInputFingerprint(root: string): Promise<string> {
  const commit = sourceCommit(root);
  const { sourcePaths } = await artifactSourcePaths(root);
  const allPaths = [...new Set([...sourcePaths, ...BUILDER_INPUTS])].sort();
  const entries = await Promise.all(
    allPaths.map(async (path): Promise<[string, Buffer | null]> => {
      try {
        return [path, await readFile(join(root, path))];
      } catch (error) {
        if (errorCode(error) === "ENOENT" && BUILDER_INPUTS.includes(path)) return [path, null];
        throw error;
      }
    }),
  );
  const hash = createHash("sha256");
  hash.update(commit).update("\0");
  for (const [path, bytes] of entries) {
    if (bytes === null) continue;
    hash.update(path).update("\0").update(String(bytes.length)).update("\0").update(bytes).update("\0");
  }
  return hash.digest("hex");
}

function readCommittedBlobs(root: string, commit: string, paths: string[]): Map<string, Buffer> {
  const blobs = new Map<string, Buffer>();
  if (!paths.length) return blobs;
  for (const path of paths) {
    if (path.includes("\n") || path.includes("\r")) throw new Error(`invalid committed path: ${path}`);
  }
  const prefix = execFileSync("git", ["rev-parse", "--show-prefix"], { cwd: root, encoding: "utf8" }).trimEnd();
  const input = paths.map((path) => `${commit}:${posix.join(prefix, path)}\n`).join("");
  const output = execFileSync("git", ["cat-file", "--batch"], { cwd: root, input, maxBuffer: 256 * 1024 * 1024 });
  let offset = 0;
  for (const path of paths) {
    const newline = output.indexOf(0x0a, offset);
    if (newline === -1) throw new Error(`artifact source input missing: ${path}`);
    const header = output.subarray(offset, newline).toString("utf8");
    const match = header.match(/^[0-9a-f]{40} blob (\d+)$/);
    if (!match) throw new Error(`artifact source input mismatch: ${path}`);
    const size = Number(match[1]);
    const start = newline + 1;
    const end = start + size;
    if (end >= output.length || output[end] !== 0x0a) throw new Error(`artifact source stream truncated: ${path}`);
    blobs.set(path, output.subarray(start, end));
    offset = end + 1;
  }
  if (offset !== output.length) throw new Error("artifact source stream has trailing bytes");
  return blobs;
}

async function verifyCommittedSource(
  root: string,
  archive: Buffer,
  result: Awaited<ReturnType<typeof verifyArtifact>>,
): Promise<Assembled> {
  const commit = sourceCommit(root);
  if (result.manifest.source_commit !== commit) throw new Error("artifact source commit mismatch");
  const { paths, sourcePaths } = await artifactSourcePaths(root);
  const committedPaths = execFileSync("git", ["ls-tree", "-r", "--name-only", "-z", commit, "--", ".", SHARED_SOURCE], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter(
      (path) =>
        path &&
        !isGenerated(path) &&
        (ROOT_FILES.includes(path) ||
          UI_SOURCE_EXTRAS.has(path) ||
          isSharedSource(path) ||
          path.startsWith(`${UI_SOURCE}/`) ||
          ROOT_DIRECTORIES.some((directory) => path.startsWith(`${directory}/`)) ||
          (!path.includes("/") && path.endsWith(".html"))),
    )
    .sort();
  if (JSON.stringify(sourcePaths) !== JSON.stringify(committedPaths))
    throw new Error("artifact source input set mismatch");

  // Compare the bytes themselves, not Git's working-tree status/cache. A forged
  // archive and sidecars can agree internally while disagreeing with the commit.
  const source = readCommittedBlobs(root, commit, sourcePaths);
  await Promise.all(
    sourcePaths.map(async (path) => {
      const committed = source.get(path);
      const sourcePath = join(root, path);
      if (!committed || !(await lstat(sourcePath)).isFile() || !(await readFile(sourcePath)).equals(committed)) {
        throw new Error(`artifact source input mismatch: ${path}`);
      }
    }),
  );
  for (const [path, bytes] of await uiAssets(async (path) => source.get(path))) {
    source.set(path, bytes);
    paths.push(path);
  }
  paths.sort();
  source.set(GENERATED_PATH, await generatedShell(async (path) => source.get(path)));
  const expected = await assembleArtifact(commit, paths, async (path) => source.get(path));
  if (!archive.equals(expected.archive)) throw new Error("artifact does not match committed source");
  return expected;
}

async function verifySite(siteDir: string, { files, manifestContent }: Assembled): Promise<void> {
  if (!(await lstat(siteDir)).isDirectory()) throw new Error("deployment site must be a directory");
  const expected = new Map([...files, ["artifact-manifest.json", manifestContent]]);
  const paths = await walk(siteDir, "");
  if (paths.length !== expected.size || paths.some((path) => !expected.has(path))) {
    throw new Error("deployment site input set mismatch");
  }
  await Promise.all(
    paths.map(async (path) => {
      const bytes = expected.get(path);
      if (!bytes || !(await readFile(join(siteDir, path))).equals(bytes)) {
        throw new Error(`deployment site bytes mismatch: ${path}`);
      }
    }),
  );
}

async function verifiedHandoff(root: string, outDir: string) {
  if (!(await lstat(outDir)).isDirectory()) throw new Error("artifact output must be a directory, never a symlink");
  for (const name of ["doctorcre-app.tar", "doctorcre-app.tar.sha256", "doctorcre-app.manifest.json"]) {
    if (!(await lstat(join(outDir, name))).isFile()) throw new Error("artifact handoff must contain regular files");
  }
  const archive = await readFile(join(outDir, "doctorcre-app.tar"));
  const sidecar = await readFile(join(outDir, "doctorcre-app.tar.sha256"), "utf8");
  const match = sidecar.match(/^([0-9a-f]{64}) {2}doctorcre-app\.tar\n?$/);
  if (!match) throw new Error("artifact digest sidecar is invalid");
  const result = await verifyArtifact(archive, match[1]);
  const expected = await verifyCommittedSource(root, archive, result);
  if (!(await readFile(join(outDir, "doctorcre-app.manifest.json"))).equals(expected.manifestContent)) {
    throw new Error("published manifest mismatch");
  }
  return { result, expected };
}

// Use the reconstructed, committed source bytes, never a restored dist/site.
async function restoreSite(siteDir: string, { files, manifestContent }: Assembled): Promise<void> {
  await rm(siteDir, { recursive: true, force: true });
  await mkdir(siteDir, { recursive: true });
  await writeFile(join(siteDir, "artifact-manifest.json"), manifestContent);
  for (const [path, bytes] of files) {
    await mkdir(dirname(join(siteDir, path)), { recursive: true });
    await writeFile(join(siteDir, path), bytes);
  }
}

export async function runCli(root: string, args = process.argv.slice(2)): Promise<void> {
  const outDir = join(root, "dist");
  const command = args[0] || "build";
  if (command === "build") {
    const result = await buildArtifact({
      root,
      outDir,
      commit: process.env.DOCTORCRE_SOURCE_COMMIT || sourceCommit(root),
    });
    console.log(JSON.stringify({ staticAssets: assetBudget(result.manifest.files.length) }));
    console.log(`built doctorcre-app.tar: ${result.manifest.files.length} files, sha256:${result.archiveSha256}`);
    return;
  }
  if (command === "verify" || command === "prepare-deployment") {
    const { result, expected } = await verifiedHandoff(root, outDir);
    const siteDir = join(outDir, "site");
    if (command === "verify") await verifySite(siteDir, expected);
    else await restoreSite(siteDir, expected);
    console.log(`verified doctorcre-app.tar: ${result.fileCount} files, sha256:${result.archiveSha256}`);
    return;
  }
  throw new Error(`unknown artifact command: ${command}`);
}
