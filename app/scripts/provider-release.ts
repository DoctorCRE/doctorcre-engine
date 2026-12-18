import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { credentialFreeEnv } from "./release-environment.ts";

type Manifest = {
  name?: string;
  version?: string;
  bin?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
type RunOptions = { capture?: boolean; allowFailure?: boolean };

export interface ProviderRelease {
  (args: string[], options: { capture: true; allowFailure: true }): SpawnSyncReturns<string>;
  (args: string[], options?: { capture?: boolean; allowFailure?: false }): string;
}

// Both release lanes use this runner. Provider identity and credential routing
// stay together; no PATH/npx lookup can select the executable receiving a token.
export function providerRelease(): ProviderRelease {
  const cwd = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
  let entry: string;
  try {
    const manifest = (path: string): Manifest => JSON.parse(readFileSync(path, "utf8"));
    const pkg = manifest(resolve(cwd, "package.json"));
    const lock: { packages: Record<string, Manifest> } = JSON.parse(
      readFileSync(resolve(cwd, "package-lock.json"), "utf8"),
    );
    const locked = lock.packages["node_modules/wrangler"];
    const directory = resolve(cwd, "node_modules/wrangler");
    const metadata = resolve(directory, "package.json");
    const installed = manifest(metadata);
    if (
      !locked?.version ||
      pkg.devDependencies?.wrangler !== locked.version ||
      lock.packages[""]?.devDependencies?.wrangler !== locked.version ||
      installed.name !== "wrangler" ||
      installed.version !== locked.version ||
      typeof locked.bin?.wrangler !== "string" ||
      typeof installed.bin?.wrangler !== "string"
    )
      throw new Error("version/bin mismatch");
    entry = resolve(directory, locked.bin.wrangler);
    const within = relative(directory, entry);
    if (
      within.startsWith("..") ||
      isAbsolute(within) ||
      resolve(directory, installed.bin.wrangler) !== entry ||
      realpathSync(directory) !== directory ||
      realpathSync(metadata) !== metadata ||
      realpathSync(entry) !== entry ||
      !statSync(entry).isFile()
    )
      throw new Error("external/missing entrypoint");
  } catch {
    throw new Error("publication requires checkout-local locked Wrangler; run npm ci");
  }
  if (!process.env.CLOUDFLARE_API_TOKEN) throw new Error("publication requires CLOUDFLARE_API_TOKEN");
  if (!process.env.CLOUDFLARE_ACCOUNT_ID) throw new Error("publication requires CLOUDFLARE_ACCOUNT_ID");
  const env = {
    ...credentialFreeEnv(),
    CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
    CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
    NO_COLOR: "1",
  };
  function run(args: string[], options: { capture: true; allowFailure: true }): SpawnSyncReturns<string>;
  function run(args: string[], options?: { capture?: boolean; allowFailure?: false }): string;
  function run(args: string[], { capture = false, allowFailure = false }: RunOptions = {}) {
    const result = spawnSync(process.execPath, [entry, ...args], {
      cwd,
      env,
      encoding: "utf8",
      stdio: capture ? "pipe" : "inherit",
    });
    if (result.error) throw result.error;
    if (allowFailure) return result;
    if (result.status !== 0) throw new Error(`Wrangler failed (${result.signal || result.status})`);
    return result.stdout;
  }
  return run;
}
