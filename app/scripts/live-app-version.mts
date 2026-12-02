import { appendFileSync } from "node:fs";

import { type ProviderRelease, providerRelease } from "./provider-release.mjs";
import { promoteVersion } from "./provider-version.mjs";

export const shaPattern = /^[0-9a-f]{40}$/;
const versionPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type WorkerEnvironment = "" | "staging";

export function liveAppVersion(provider: ProviderRelease, environment: WorkerEnvironment): string {
  const deployment: unknown = JSON.parse(
    provider(["deployments", "status", "--env", environment, "--json"], { capture: true }),
  );
  const versions = object(deployment)?.versions;
  const active = Array.isArray(versions) && versions.length === 1 ? object(versions[0]) : undefined;
  if (active?.percentage !== 100 || typeof active.version_id !== "string" || !versionPattern.test(active.version_id)) {
    throw new Error("App must serve exactly one known version at 100%");
  }
  return active.version_id;
}

export function appVersionSource(provider: ProviderRelease, environment: WorkerEnvironment, id: string): string {
  const raw: unknown = JSON.parse(
    provider(["versions", "view", id, "--env", environment, "--json"], { capture: true }),
  );
  const version = object(raw);
  const bindings = object(version?.resources)?.bindings;
  if (version?.id !== id || !Array.isArray(bindings)) throw new Error("Invalid App version state");
  const sources = bindings.map(object).filter((binding) => binding?.name === "GIT_SHA");
  const source = sources[0];
  if (
    sources.length !== 1 ||
    source?.type !== "plain_text" ||
    typeof source.text !== "string" ||
    !shaPattern.test(source.text)
  ) {
    throw new Error("Active App version has no unique GIT_SHA source");
  }
  return source.text;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : undefined;
}

if (import.meta.main) {
  const [mode, lane, before, attempted] = process.argv.slice(2);
  if (lane !== "production" && lane !== "staging") throw new Error("Expected App production or staging");
  const env = lane === "staging" ? lane : "";
  const provider = providerRelease();
  const active = liveAppVersion(provider, env);
  if (mode === "capture") {
    const source = appVersionSource(provider, env, active);
    const output = process.env.GITHUB_OUTPUT;
    if (!output) throw new Error("Capture requires GITHUB_OUTPUT");
    appendFileSync(output, `version=${active}\nsource=${source}\n`);
  } else if (
    mode === "restore" &&
    before &&
    attempted &&
    versionPattern.test(before) &&
    versionPattern.test(attempted)
  ) {
    if (active !== before) {
      if (active !== attempted) throw new Error("App active version changed outside this deployment");
      await promoteVersion(provider, [
        "versions",
        "deploy",
        `${before}@100%`,
        "--env",
        env,
        "--message",
        `Restore App ${lane} after a failed verification`,
        "--yes",
      ]);
    }
    if (liveAppVersion(provider, env) !== before) throw new Error("App rollback did not restore the previous version");
    console.log(`App ${lane} provider serves the restored version ${before}`);
  } else {
    throw new Error("Expected capture or restore with explicit prior and attempted versions");
  }
}
