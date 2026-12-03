import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { UI_ENTRIES, UI_SOURCE, UI_SOURCE_EXTRAS, uiAssets } from "../scripts/ui-bundle.mjs";

const root = new URL("../", import.meta.url);
const entries = new Set(Object.keys(UI_ENTRIES).map((name) => `js/${name}.generated.js`));
let preparation: Promise<void> | undefined;

export function ensureBrowserAssets() {
  preparation ??= prepare().catch((error: unknown) => {
    preparation = undefined;
    throw error;
  });
  return preparation;
}

async function latestInputChange() {
  const directory = new URL(`${UI_SOURCE}/`, root);
  const sources = await readdir(directory, { recursive: true, withFileTypes: true });
  const inputs = [
    directory,
    ...sources
      .filter((entry) => entry.isDirectory() || /\.tsx?$/.test(entry.name))
      .map((entry) => join(entry.parentPath, entry.name)),
    ...[...UI_SOURCE_EXTRAS, "scripts/ui-bundle.mjs", "package-lock.json"].map((path) => new URL(path, root)),
  ];
  return Math.max(...(await Promise.all(inputs.map(async (path) => (await stat(path)).mtimeMs))));
}

async function assetsAreFresh(latestInput: number) {
  try {
    const pending = new Set([...entries, "public-shell/sw.js"]);
    for (const path of pending) {
      const asset = new URL(path, root);
      if ((await stat(asset)).mtimeMs < latestInput) return false;
      const source = await readFile(asset, "utf8");
      for (const [chunk] of source.matchAll(/\.\/ui-shared-[\w-]+\.generated\.js/g)) {
        pending.add(`js/${chunk.slice(2)}`);
      }
    }
    return true;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    return false;
  }
}

async function prepare() {
  if (await assetsAreFresh(await latestInputChange())) return;
  const assets = await uiAssets((path) => readFile(new URL(path, root), "utf8"));
  const cache = new URL("node_modules/.cache/", root);
  await mkdir(cache, { recursive: true });
  const temporary = new URL(`browser-assets-${randomUUID()}.tmp`, cache);
  try {
    // Publish shared chunks before the entries that import them.
    for (const [path, bytes] of [...assets].sort(([a], [b]) => Number(entries.has(a)) - Number(entries.has(b)))) {
      await writeFile(temporary, bytes);
      await rename(temporary, new URL(path, root));
    }
  } finally {
    await rm(temporary, { force: true });
  }
}
