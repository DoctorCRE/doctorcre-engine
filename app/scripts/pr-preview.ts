import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { credentialFreeEnv } from "./release-environment.ts";
import { APP_REPOSITORY, isAppRepository } from "./repository-identity.ts";
import { temporaryDirectory } from "./temp-directory.ts";

type Command =
  | { command: "deploy"; number: string; dryRun: boolean }
  | { command: "clean"; number: string | null; dryRun: boolean };
type RunOptions = { cwd?: string; env?: NodeJS.ProcessEnv; capture?: boolean };
type Gh = (...args: string[]) => string;

// PR code runs only in hosted CI. Locally, download static assets and deploy
// them with main's Worker, config and lockfile-pinned Wrangler.
const root = fileURLToPath(new URL("../", import.meta.url));
const MARK = "<!-- doctorcre-pr-preview -->";
const SITE_LIMITS = { files: 5000, bytes: 200 * 1024 * 1024 };
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const field = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
export const workerName = (number: string | number): string => `doctorcre-app-pr-${number}`;

export const prNumber = (value: unknown): string => {
  const text = String(value);
  const number = /^\d{1,9}$/.test(text) ? String(Number(text)) : "0";
  if (number === "0") throw new Error(`not a PR number: ${text}`);
  return number;
};

export function parseArgs(argv: string[]): Command {
  const [command, ...rest] = argv;
  if (command !== "deploy" && command !== "clean") throw new Error(`unknown command: ${command ?? "(none)"}`);
  let dryRun = false;
  let number: string | null = null;
  for (const arg of rest) {
    if (arg === "--dry-run") dryRun = true;
    else if (/^\d+$/.test(arg) && number === null) number = prNumber(arg);
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (command === "clean") return { command, number, dryRun };
  if (number === null) throw new Error("deploy needs a PR number");
  return { command, number, dryRun };
}

export function previewConfig(base: unknown, name: string, sha: string) {
  return {
    name,
    main: "src/preview-worker.ts",
    compatibility_date: field(base, "compatibility_date"),
    compatibility_flags: field(base, "compatibility_flags"),
    workers_dev: true,
    preview_urls: false,
    assets: { directory: "./dist/site", binding: "ASSETS", run_worker_first: true },
    version_metadata: { binding: "CF_VERSION_METADATA" },
    vars: { GIT_SHA: sha },
  };
}

export function cleanTargets(prs: unknown[], number: string | null = null): string[] {
  const closed = prs.filter((pr) => field(pr, "state") !== "OPEN").map((pr) => String(field(pr, "number")));
  if (number === null) return closed;
  if (!closed.includes(number))
    throw new Error(`PR ${number} is open or unknown; previews are only removed for closed or merged PRs`);
  return [number];
}

export const liveComment = (url: string, sha: string): string => `${MARK}
**PR preview** (synthetic fixture data only, no production access): ${url}

Built from \`${sha}\`. Updated each time the preview is redeployed; removed when the PR closes.`;
export const removedComment = (): string => `${MARK}\nPreview removed.`;

export function checkedSiteFiles(siteDir: string, limits = SITE_LIMITS): string[] {
  const top = lstatSync(siteDir);
  if (top.isSymbolicLink() || !top.isDirectory()) throw new Error("build output dist/site must be a real directory");
  const base = resolve(siteDir);
  const files: string[] = [];
  let bytes = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const rel = relative(base, path);
      if (rel.startsWith("..") || rel.split(sep).includes(".."))
        throw new Error(`build output escapes dist/site: ${rel}`);
      if (entry.name.startsWith(".")) throw new Error(`build output has a dotfile: ${rel}`);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new Error(`build output has a symlink: ${rel}`);
      if (stat.isDirectory()) walk(path);
      else if (stat.isFile()) {
        bytes += stat.size;
        files.push(rel);
        if (files.length > limits.files || bytes > limits.bytes)
          throw new Error("build output is larger than a fixture preview should be");
      } else throw new Error(`build output has a non-regular file: ${rel}`);
    }
  };
  walk(base);
  if (!files.length) throw new Error("build output dist/site is empty");
  return files;
}

const run = (command: string, args: string[], { cwd = root, env = process.env, capture = false }: RunOptions = {}) =>
  execFileSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", capture ? "pipe" : "inherit", "inherit"],
  });
const gh: Gh = (...args) => run("gh", [...args], { capture: true }).trim();
const ghPr = (repository: string, ...args: string[]) => gh(...args, "-R", repository);
const git = (...args: string[]) => run("git", args, { capture: true }).trim();

export function previewRepository(origin = git("config", "--get", "remote.origin.url")): string {
  const repository =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(
      origin,
    )?.[1];
  if (!isAppRepository(repository)) throw new Error(`origin is ${origin}, not an admitted ${APP_REPOSITORY} remote`);
  return repository;
}

function assertRunningFromMain() {
  const origin = git("config", "--get", "remote.origin.url");
  const repository = previewRepository(origin);
  run("git", ["fetch", "--quiet", "origin", "main"]);
  const head = git("rev-parse", "HEAD");
  const main = git("rev-parse", "origin/main");
  if (head !== main)
    throw new Error(
      `this checkout is at ${head.slice(0, 12)}, not origin/main ${main.slice(0, 12)}; check out main, pull, and run again`,
    );
  // Untracked files cannot replace what runs here (the staging sources come from git, not the working tree).
  if (git("status", "--porcelain", "--untracked-files=no"))
    throw new Error("this checkout has uncommitted changes to tracked files; run from a clean main");
  return { head, origin, repository };
}

export function pinnedWrangler(trustedRoot = root): string {
  const lock: unknown = JSON.parse(readFileSync(join(trustedRoot, "package-lock.json"), "utf8"));
  const installed: unknown = JSON.parse(readFileSync(join(trustedRoot, "node_modules/wrangler/package.json"), "utf8"));
  const wanted = field(field(field(lock, "packages"), "node_modules/wrangler"), "version");
  const binary = realpathSync(join(trustedRoot, "node_modules/wrangler/bin/wrangler.js"));
  if (
    typeof wanted !== "string" ||
    field(installed, "version") !== wanted ||
    !binary.startsWith(realpathSync(trustedRoot) + sep)
  )
    throw new Error("Wrangler must come from this main checkout at its lockfile-pinned version; run npm ci here first");
  return binary;
}

const wrangler = (args: string[], { cwd = root, capture = false }: Omit<RunOptions, "env"> = {}) =>
  run(process.execPath, [pinnedWrangler(), ...args], {
    cwd,
    env: { ...credentialFreeEnv(), CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID, NO_COLOR: "1" },
    capture,
  });

export function downloadPreview(
  number: string,
  sha: string,
  directory: string,
  ghCall: Gh = gh,
  origin = git("config", "--get", "remote.origin.url"),
): void {
  const repository = previewRepository(origin);
  const runs: unknown = JSON.parse(
    ghCall(
      "run",
      "list",
      "--repo",
      repository,
      "--workflow",
      "ci.yml",
      "--commit",
      sha,
      "--event",
      "pull_request",
      "--limit",
      "1",
      "--json",
      "databaseId,headSha,status,conclusion",
    ),
  );
  const ciRun: unknown = Array.isArray(runs) ? runs[0] : undefined;
  if (
    !ciRun ||
    field(ciRun, "headSha") !== sha ||
    field(ciRun, "status") !== "completed" ||
    field(ciRun, "conclusion") !== "success"
  )
    throw new Error("preview needs the exact head SHA in a completed-success CI run");
  ghCall(
    "run",
    "download",
    String(field(ciRun, "databaseId")),
    "--repo",
    repository,
    "--name",
    `pr-preview-${number}-${sha}`,
    "--dir",
    directory,
  );
}

function deploy(number: string, dryRun: boolean) {
  const { head, origin, repository } = assertRunningFromMain();
  const pr: unknown = JSON.parse(
    ghPr(repository, "pr", "view", number, "--json", "state,headRefOid,isCrossRepository"),
  );
  const state = field(pr, "state");
  if (state !== "OPEN") throw new Error(`PR ${number} is ${state}; previews are for open PRs`);
  if (field(pr, "isCrossRepository"))
    throw new Error(`PR ${number} comes from a fork; previews require same-repository PRs`);
  const sha = field(pr, "headRefOid");
  if (typeof sha !== "string") throw new Error(`PR ${number} has no head commit`);

  const scratch = temporaryDirectory(`doctorcre-pr-${number}-`);
  const stage = join(scratch, "stage");
  const site = join(stage, "dist/site");
  mkdirSync(site, { recursive: true });
  try {
    downloadPreview(number, sha, site, gh, origin);
    checkedSiteFiles(site);
    execFileSync("tar", ["-x", "-C", stage], {
      input: execFileSync("git", ["archive", "--format=tar", head, "src", "js", "contracts"], {
        cwd: root,
        maxBuffer: 1 << 30,
      }),
    });
    const name = workerName(number);
    const base: unknown = JSON.parse(readFileSync(join(root, "wrangler.jsonc"), "utf8"));
    writeFileSync(join(stage, "wrangler.json"), JSON.stringify(previewConfig(base, name, sha), null, 2));

    const out = wrangler(["deploy", "--config", "wrangler.json", ...(dryRun ? ["--dry-run"] : [])], {
      cwd: stage,
      capture: true,
    });
    process.stdout.write(out);
    if (dryRun) {
      console.log(
        `\n[dry run] would post on PR ${number}:\n${liveComment(`https://${name}.<subdomain>.workers.dev`, sha)}`,
      );
      return;
    }
    const url = out.match(new RegExp(`https://${name}\\.[a-z0-9-]+\\.workers\\.dev`))?.[0];
    if (!url) throw new Error("deployed, but Wrangler printed no workers.dev URL");
    upsertComment(repository, number, liveComment(url, sha));
    console.log(`\npreview: ${url}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function ownComment(repository: string, number: string) {
  const me = gh("api", "user", "-q", ".login");
  const found = gh(
    "api",
    "--paginate",
    `repos/${repository}/issues/${number}/comments`,
    "-q",
    `.[] | select(.user.login == "${me}" and (.body | startswith("${MARK}"))) | [.id, (.body | contains("Preview removed"))] | @tsv`,
  );
  const [id, removed] = found.split("\n")[0]?.split("\t") ?? [];
  return id ? { id, removed: removed === "true" } : null;
}

function upsertComment(repository: string, number: string, body: string) {
  const own = ownComment(repository, number);
  if (own) gh("api", "-X", "PATCH", `repos/${repository}/issues/comments/${own.id}`, "-f", `body=${body}`);
  else gh("api", `repos/${repository}/issues/${number}/comments`, "-f", `body=${body}`);
}

function clean(number: string | null, dryRun: boolean) {
  const { repository } = assertRunningFromMain();
  const prs: unknown = JSON.parse(
    ghPr(repository, "pr", "list", "--state", "all", "--limit", "200", "--json", "number,state"),
  );
  if (!Array.isArray(prs)) throw new Error("gh returned no pull request list");
  for (const n of cleanTargets(prs, number)) {
    const own = ownComment(repository, n);
    if (!own || own.removed) {
      if (number) console.log(`PR ${n}: no live preview comment`);
      continue;
    }
    wrangler(["delete", workerName(n), "--force", ...(dryRun ? ["--dry-run"] : [])]);
    if (!dryRun)
      gh("api", "-X", "PATCH", `repos/${repository}/issues/comments/${own.id}`, "-f", `body=${removedComment()}`);
    console.log(`PR ${n}: ${dryRun ? "would remove" : "removed"} ${workerName(n)}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let parsed: Command;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${message(error)}\nusage: pr-preview.ts deploy <PR#> [--dry-run] | clean [<PR#>] [--dry-run]`);
    process.exit(2);
  }
  try {
    if (parsed.command === "deploy") deploy(parsed.number, parsed.dryRun);
    else clean(parsed.number, parsed.dryRun);
  } catch (error) {
    console.error(message(error));
    process.exit(1);
  }
}
