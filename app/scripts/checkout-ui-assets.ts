import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  isSharedSource,
  PORTAL_DEAL_ASSET,
  SHARED_SOURCE,
  UI_ENTRIES,
  UI_SOURCE,
  UI_SOURCE_EXTRAS,
  UI_WORKER_ASSETS,
  uiAssets,
} from "./ui-bundle.ts";

const root = new URL("../", import.meta.url);
const cache = new URL("node_modules/.cache/", root);
const stamp = new URL("checkout-ui-assets.sha256", cache);
const entries = new Set(Object.keys(UI_ENTRIES).map((name) => `js/${name}.generated.js`));
let preparation: Promise<void> | undefined;

export function prepareCheckoutUiAssets() {
  preparation ??= prepare().finally(() => {
    preparation = undefined;
  });
  return preparation;
}

async function readOptional(path: URL) {
  try {
    return await readFile(path);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    return undefined;
  }
}

async function sourcePaths(directory: string) {
  const files = await readdir(new URL(directory, root), { recursive: true, withFileTypes: true });
  return files
    .filter((entry) => entry.isFile() || entry.isSymbolicLink())
    .map((entry) => relative(fileURLToPath(root), join(entry.parentPath, entry.name)).split(sep).join("/"));
}

async function snapshotInputs() {
  const [ui, shared] = await Promise.all([sourcePaths(UI_SOURCE), sourcePaths(SHARED_SOURCE)]);
  const paths = [
    ...ui.filter((path) => /\.tsx?$/.test(path)),
    ...shared.filter(isSharedSource),
    ...UI_SOURCE_EXTRAS,
    "scripts/ui-bundle.ts",
    "package-lock.json",
  ];
  const inputs = new Map<string, Buffer>();
  await Promise.all(
    paths.map(async (path) => {
      const bytes = await readOptional(new URL(path, root));
      if (bytes !== undefined) inputs.set(path, bytes);
    }),
  );
  return inputs;
}

function fingerprint(files: ReadonlyMap<string, Buffer>) {
  const hash = createHash("sha256");
  for (const [path, bytes] of [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    hash.update(JSON.stringify([path, bytes.length])).update(bytes);
  }
  return hash.digest("hex");
}

async function publishedAssets() {
  const paths = new Set([...entries, PORTAL_DEAL_ASSET, ...UI_WORKER_ASSETS]);
  const assets = new Map<string, Buffer>();
  for (const path of paths) {
    const bytes = await readOptional(new URL(path, root));
    if (!bytes) return undefined;
    assets.set(path, bytes);
    for (const [chunk] of bytes.toString("utf8").matchAll(/\.\/ui-shared-[\w-]+\.generated\.js/g)) {
      paths.add(`js/${chunk.slice(2)}`);
    }
  }
  return assets;
}

async function matchesPublished(inputDigest: string) {
  const cached = (await readOptional(stamp))?.toString("utf8");
  if (!cached?.startsWith(`${inputDigest}\n`)) return false;
  const assets = await publishedAssets();
  return assets !== undefined && cached === `${inputDigest}\n${fingerprint(assets)}\n`;
}

type StagedAssets = { assets: ReadonlyMap<string, Buffer>; inputDigest: string };

async function publish({ assets, inputDigest }: StagedAssets) {
  const temporary = new URL(`checkout-ui-assets-${randomUUID()}.tmp`, cache);
  try {
    // Publish chunks before their importers and certify the snapshot last.
    for (const [path, bytes] of [...assets].sort(([a], [b]) => Number(entries.has(a)) - Number(entries.has(b)))) {
      await writeFile(temporary, bytes);
      await rename(temporary, new URL(path, root));
    }
    await writeFile(temporary, `${inputDigest}\n${fingerprint(assets)}\n`);
    await rename(temporary, stamp);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function reconcile(database: DatabaseSync, staged: StagedAssets | undefined) {
  // SQLite releases the publication lock even if the process dies.
  database.exec("BEGIN IMMEDIATE");
  try {
    const inputs = await snapshotInputs();
    const inputDigest = fingerprint(inputs);
    if (!(await matchesPublished(inputDigest))) {
      if (staged?.inputDigest !== inputDigest) return { inputs, inputDigest };
      await publish(staged);
    }

    const current = await snapshotInputs();
    const currentDigest = fingerprint(current);
    return currentDigest === inputDigest ? undefined : { inputs: current, inputDigest: currentDigest };
  } finally {
    database.exec("ROLLBACK");
  }
}

async function prepare() {
  await mkdir(cache, { recursive: true });
  using database = new DatabaseSync(new URL("checkout-ui-assets.sqlite", cache), { timeout: 30_000 });
  let staged: StagedAssets | undefined;
  while (true) {
    const snapshot = await reconcile(database, staged);
    if (!snapshot) return;
    const assets = await uiAssets(async (path) => snapshot.inputs.get(path));
    staged = { assets, inputDigest: snapshot.inputDigest };
  }
}
