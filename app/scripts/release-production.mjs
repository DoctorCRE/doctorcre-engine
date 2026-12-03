import { appendFileSync, readFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";

import { credentialFreeEnv } from "./release-environment.mjs";
import { appVersionSource, liveAppVersion, shaPattern } from "./live-app-version.mts";
import { providerRelease } from "./provider-release.mjs";
import { promoteVersion, uploadedVersionId } from "./provider-version.mjs";

const cwd = new URL("../", import.meta.url);
const child = { cwd, encoding: "utf8", env: credentialFreeEnv() };
const run = (command, args) => execFileSync(command, args, child).trim();
const output = (key, value) => {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
};

function ancestor(older, newer) {
  const result = spawnSync("git", ["merge-base", "--is-ancestor", older, newer], child);
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  throw new Error("Git could not establish source ancestry");
}

const sourceCommit = run("git", ["rev-parse", "HEAD"]);
const mainCommit = run("git", ["rev-parse", "origin/main"]);
if (!shaPattern.test(sourceCommit) || !ancestor(sourceCommit, mainCommit)) {
  throw new Error("production releases must use a commit on origin/main");
}
if (run("git", ["status", "--porcelain", "--untracked-files=all", ":/"])) {
  throw new Error("production releases require a clean checkout");
}
// Preparation extracts the source-verified archive over dist/site before upload.
execFileSync("node", ["scripts/build-artifact.mjs", "prepare-deployment"], {...child, stdio: "inherit"});
const provider = providerRelease();

function predecessor() {
  const version = liveAppVersion(provider, "");
  const source = appVersionSource(provider, "", version);
  if ((process.env.APP_EXPECTED_SOURCE && source !== process.env.APP_EXPECTED_SOURCE) ||
      (process.env.APP_EXPECTED_VERSION && version !== process.env.APP_EXPECTED_VERSION)) {
    throw new Error("Live App differs from the verified production predecessor");
  }
  const exists = spawnSync("git", ["cat-file", "-e", `${source}^{commit}`], child);
  if (exists.status === 0) {
    if (!ancestor(source, sourceCommit)) throw new Error("Live App source is not an ancestor of candidate");
  } else {
    if (exists.error || exists.signal) throw new Error("Could not establish the live App source");
    const pin = [...readFileSync(new URL("IMPORT-SOURCE.md", cwd), "utf8")
      .matchAll(/^Legacy App source: ([0-9a-f]{40})$/gm)];
    if (pin.length !== 1 || pin[0][1] !== source || process.env.APP_LEGACY_SOURCE_SHA !== source ||
        process.env.APP_LEGACY_VERSION_ID !== version) {
      throw new Error("Live App does not match the frozen legacy SHA and version");
    }
  }
  return { source, version };
}

function receipt(disposition, version) {
  output("provider_version_id", version);
  output("disposition", disposition);
  output("publication_observed_at", new Date().toISOString());
}

const before = predecessor();
output("before_version", before.version);
output("before_source", before.source);
if (before.source === sourceCommit) {
  console.log(`Production already serves source ${sourceCommit}`);
  receipt("already-live", before.version);
} else {
  const versionTag = `production-${sourceCommit.slice(0, 12)}`;
  const message = `DoctorCRE production ${sourceCommit}`;
  const uploadOutput = provider(["versions", "upload", "--env", "", "--strict",
    "--tag", versionTag, "--message", message, "--var", `GIT_SHA:${sourceCommit}`], { capture: true });
  const providerVersionId = uploadedVersionId(uploadOutput);

  const promote = ["versions", "deploy", `${providerVersionId}@100%`, "--env", "", "--message", message, "--yes"];
  await promoteVersion((args, options) => {
    const current = predecessor();
    if (current.version !== before.version || current.source !== before.source) {
      throw new Error("Live App predecessor changed after upload");
    }
    output("attempted_version_id", providerVersionId);
    console.log(`Promoting App production version ${providerVersionId}`);
    return provider(args, options);
  }, promote);
  if (liveAppVersion(provider, "") !== providerVersionId) throw new Error("Production App promotion did not settle");
  receipt("published", providerVersionId);
}
