import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { artifactInputFingerprint, buildArtifact } from "./artifact.ts";
import { type FixtureAsset, loadFixtureAssets } from "./fixture-assets.ts";
import { temporaryDirectory } from "./temp-directory.ts";

type Snapshot = Map<string, FixtureAsset>;

const CACHE_ROOT = fileURLToPath(new URL("../node_modules/.cache/app-asset-snapshot", import.meta.url));
const memoryCache = new Map<string, Promise<Snapshot>>();
const cacheQueues = new Map<string, Promise<void>>();

const errorCode = (error: unknown) =>
  error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
const sqliteErrorCode = (error: unknown) =>
  error instanceof Error && "errcode" in error && typeof error.errcode === "number" ? error.errcode : undefined;
const isCacheAccessError = (error: unknown) =>
  ["EACCES", "EROFS"].includes(errorCode(error) ?? "") ||
  (errorCode(error) === "ERR_SQLITE_ERROR" && [8, 14].includes(sqliteErrorCode(error) ?? -1));

function cloneSnapshot(assets: Snapshot): Snapshot {
  return new Map([...assets].map(([key, entry]) => [key, { ...entry, body: Buffer.from(entry.body) }]));
}

async function withCacheQueue<T>(cacheRoot: string, task: () => Promise<T>): Promise<T> {
  const previous = cacheQueues.get(cacheRoot) ?? Promise.resolve();
  let release: () => void = () => {};
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  cacheQueues.set(cacheRoot, tail);
  await previous;
  try {
    return await task();
  } finally {
    release();
    if (cacheQueues.get(cacheRoot) === tail) cacheQueues.delete(cacheRoot);
  }
}

async function hasCachedSite(siteRoot: string): Promise<boolean> {
  try {
    await access(join(siteRoot, "artifact-manifest.json"));
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

async function loadFromSite(siteRoot: string): Promise<Snapshot> {
  const manifest: { files: { path: string }[] } = JSON.parse(
    await readFile(join(siteRoot, "artifact-manifest.json"), "utf8"),
  );
  return loadFixtureAssets({
    root: siteRoot,
    manifest: new Map([
      ...manifest.files.map((row): [string, string] => [`/${row.path}`, row.path]),
      ["/artifact-manifest.json", "artifact-manifest.json"],
    ]),
  });
}

async function buildAndLoadCached(sourceRoot: string, fingerprint: string, cacheRoot: string): Promise<Snapshot> {
  const cachedSite = join(cacheRoot, fingerprint);
  let staging: string | undefined;
  try {
    try {
      return await loadFromSite(cachedSite);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    await withCacheQueue(cacheRoot, async () => {
      if (await hasCachedSite(cachedSite)) return;
      await mkdir(cacheRoot, { recursive: true });
      // SQLite releases the build lock automatically if a worker dies mid-build.
      using database = new DatabaseSync(join(cacheRoot, ".build.sqlite"), { timeout: 30_000 });
      database.exec("BEGIN IMMEDIATE");
      try {
        if (await hasCachedSite(cachedSite)) return;
        staging = join(cacheRoot, `.tmp-${fingerprint}-${process.pid}-${randomUUID()}`);
        await buildArtifact({ root: sourceRoot, outDir: staging });
        try {
          await rename(join(staging, "site"), cachedSite);
        } catch (error) {
          if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(errorCode(error) ?? "")) throw error;
        }
      } finally {
        database.exec("ROLLBACK");
      }
    });
    return await loadFromSite(cachedSite);
  } catch (error) {
    if (!isCacheAccessError(error)) throw error;
    const scratch = temporaryDirectory("app-asset-snapshot-");
    try {
      await buildArtifact({ root: sourceRoot, outDir: scratch });
      return await loadFromSite(join(scratch, "site"));
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  } finally {
    if (staging) {
      await rm(staging, { recursive: true, force: true }).catch((error: unknown) => {
        if (!isCacheAccessError(error)) throw error;
      });
    }
  }
}

export async function appAssetSnapshot(
  builtRoot?: string,
  sourceRoot = process.cwd(),
  cacheRoot = CACHE_ROOT,
): Promise<Snapshot> {
  if (builtRoot) return loadFromSite(builtRoot);
  const fingerprint = await artifactInputFingerprint(sourceRoot);
  const cacheKey = `${cacheRoot}\0${fingerprint}`;
  let pending = memoryCache.get(cacheKey);
  if (!pending) {
    pending = buildAndLoadCached(sourceRoot, fingerprint, cacheRoot).catch((error: unknown) => {
      memoryCache.delete(cacheKey);
      throw error;
    });
    memoryCache.set(cacheKey, pending);
  }
  return cloneSnapshot(await pending);
}
