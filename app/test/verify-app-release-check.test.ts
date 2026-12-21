import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Descriptor } from "../scripts/fixture-http.ts";
import { startFixture } from "../scripts/fixture-http.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";

type Environment = "staging" | "production";
type ReleaseModule = {
  verifyAppRelease(
    url: string,
    sha: string,
    environment: Environment,
    options: {
      fetchRelease?(url: string, options: RequestInit): Promise<Response>;
      pause?(milliseconds: number): unknown;
      random?(): number;
      providerVersion?: string;
    },
  ): Promise<{ source_commit: string; environment: Environment; provider_version_id: string }>;
  verifyAppPages(
    origin: string,
    options: {
      headers?: Record<string, string>;
      environment: Environment;
      fetchPage(url: URL, options: RequestInit): Promise<Response>;
      providerVersion?: string;
      pause?(milliseconds: number): unknown;
      random?(): number;
    },
  ): Promise<void>;
};
function isReleaseModule(value: unknown): value is ReleaseModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "verifyAppRelease" in value &&
    typeof value.verifyAppRelease === "function" &&
    "verifyAppPages" in value &&
    typeof value.verifyAppPages === "function"
  );
}
const releaseModule: unknown = await import(new URL("../scripts/verify-app-release.ts", import.meta.url).href);
if (!isReleaseModule(releaseModule)) throw new Error("Missing App release verification functions");
const { verifyAppPages, verifyAppRelease } = releaseModule;

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Expected a value");
  return value;
}

function commandFailure(error: unknown) {
  if (
    !(error instanceof Error) ||
    !("code" in error) ||
    !("stdout" in error) ||
    !("stderr" in error) ||
    typeof error.stderr !== "string"
  ) {
    throw new Error("Expected a subprocess error");
  }
  return { code: error.code, stdout: error.stdout, stderr: error.stderr };
}

const sha = "0123456789abcdef0123456789abcdef01234567";
const identity = {
  service: "doctorcre-app",
  source_commit: sha,
  environment: "staging",
  provider_version_id: "synthetic-version",
};

test("release readback waits for the exact deployed source and environment", async () => {
  const replies = [new Error("not yet reachable"), { ...identity, source_commit: "f".repeat(40) }, identity];
  const pauses: number[] = [];
  const result = await verifyAppRelease("https://staging.example/app-release", sha, "staging", {
    fetchRelease: async (url, options) => {
      assert.equal(url, "https://staging.example/app-release");
      assert.equal(options.cache, "no-store");
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return Response.json(reply);
    },
    random: () => 0.5,
    pause: async (milliseconds) => pauses.push(milliseconds),
  });
  assert.deepEqual(result, { source_commit: sha, environment: "staging", provider_version_id: "synthetic-version" });
  assert.deepEqual(pauses, [750, 1500]);
});

test("release readback refuses wrong source, wrong environment and malformed responses after the bounded reads", async () => {
  for (const reply of [
    { ...identity, source_commit: "f".repeat(40) },
    { ...identity, environment: "production" },
    {},
  ]) {
    let reads = 0;
    const pauses: number[] = [];
    await assert.rejects(
      verifyAppRelease("https://staging.example/app-release", sha, "staging", {
        fetchRelease: async () => {
          reads++;
          return Response.json(reply);
        },
        pause: async (ms) => pauses.push(ms),
        random: () => 0.5,
      }),
      /did not serve the expected staging source/,
    );
    assert.equal(reads, 12);
    assert.deepEqual(pauses, [750, 1500, 3000, ...Array(8).fill(6000)]);
  }
});

test("release readback honors Retry-After and stops on a permanent refusal", async () => {
  const replies = [
    new Response(null, { status: 429, headers: { "retry-after": "3" } }),
    new Response(null, { status: 403 }),
  ];
  const pauses: number[] = [];
  await assert.rejects(
    verifyAppRelease("https://app.example.test/app-release", sha, "production", {
      fetchRelease: async () => required(replies.shift()),
      pause: async (milliseconds) => pauses.push(milliseconds),
      random: () => 0,
    }),
    /HTTP 403/,
  );
  assert.deepEqual(pauses, [3000]);
  assert.equal(replies.length, 0);
});

const run = promisify(execFile);
const probe = fileURLToPath(new URL("../scripts/verify-app-release.ts", import.meta.url));
const accessEnv = {
  E2E_STAGING_ACCESS_CLIENT_ID: "synthetic-access-id",
  E2E_STAGING_ACCESS_CLIENT_SECRET: "synthetic-access-secret",
};

const releasePath = "/release";
const releaseResponse = (release: unknown) => ({ contentType: "application/json", body: JSON.stringify(release) });

async function serveRelease(t: TestContext, routes: [string, Descriptor][]) {
  const fixture = await startFixture({ routes: new Map(routes) });
  t.after(fixture.close);
  return { fixture, url: fixture.origin + releasePath };
}

function stagingProbe(url: string, credentials = accessEnv) {
  return run(process.execPath, [probe, url, sha, "staging"], {
    env: { ...process.env, ...credentials },
    timeout: 5000,
  });
}

test("staging probe sends the service-token pair from its environment", async (t) => {
  const release = { ...identity, provider_version_id: Object.values(accessEnv).join(" ") };
  const { fixture, url } = await serveRelease(t, [[releasePath, releaseResponse(release)]]);
  const { stdout, stderr } = await stagingProbe(url);
  const received = fixture.requests.map(({ headers }) => [
    headers["cf-access-client-id"],
    headers["cf-access-client-secret"],
  ]);
  assert.deepEqual(received, [Object.values(accessEnv)]);
  const observed: unknown = JSON.parse(stdout);
  if (typeof observed !== "object" || observed === null || !("source_commit" in observed)) {
    throw new Error("Expected the release source commit");
  }
  assert.equal(observed.source_commit, sha);
  for (const value of Object.values(accessEnv)) assert.ok(!`${stdout}${stderr}`.includes(value));
});

for (const [label, overrides, missing] of [
  ["id only", { E2E_STAGING_ACCESS_CLIENT_SECRET: "" }, "E2E_STAGING_ACCESS_CLIENT_SECRET"],
  ["secret only", { E2E_STAGING_ACCESS_CLIENT_ID: "" }, "E2E_STAGING_ACCESS_CLIENT_ID"],
  [
    "neither credential",
    { E2E_STAGING_ACCESS_CLIENT_ID: "", E2E_STAGING_ACCESS_CLIENT_SECRET: "" },
    "E2E_STAGING_ACCESS_CLIENT_ID, E2E_STAGING_ACCESS_CLIENT_SECRET",
  ],
] satisfies [string, Partial<typeof accessEnv>, string][]) {
  test(`staging probe with ${label} fails before making a request`, async (t) => {
    const { fixture, url } = await serveRelease(t, [[releasePath, releaseResponse(identity)]]);
    await assert.rejects(stagingProbe(url, { ...accessEnv, ...overrides }), (failure) => {
      const error = commandFailure(failure);
      assert.equal(error.code, 1);
      assert.equal(error.stdout, "");
      assert.equal(error.stderr.trim(), `Missing staging Access credentials: ${missing}`);
      return true;
    });
    assert.deepEqual(fixture.requests, []);
  });
}

test("staging probe refuses an Access redirect without visiting its destination or logging credentials", async (t) => {
  const { fixture, url } = await serveRelease(t, [
    [releasePath, { status: 302, headers: { location: "/login" }, body: Object.values(accessEnv).join(" ") }],
    ["/login", releaseResponse(identity)],
  ]);
  await assert.rejects(stagingProbe(url), (failure) => {
    const error = commandFailure(failure);
    assert.equal(error.code, 1);
    assert.equal(error.stdout, "");
    assert.equal(error.stderr.trim(), "Access refused the probe");
    return true;
  });
  assert.deepEqual(
    fixture.requests.map(({ path }) => path),
    [releasePath],
  );
});

test("staging probe reports Access authorization failures immediately", async (t) => {
  for (const status of [401, 403]) {
    const { url } = await serveRelease(t, [[releasePath, { status }]]);
    await assert.rejects(
      verifyAppRelease(url, sha, "staging", { pause: () => assert.fail("unexpected retry after an Access refusal") }),
      { message: "Access refused the probe" },
    );
  }
});

test("staging probe rejects an HTTP release response with the wrong SHA", async (t) => {
  const { url } = await serveRelease(t, [
    [releasePath, releaseResponse({ ...identity, source_commit: "f".repeat(40) })],
  ]);
  await assert.rejects(
    verifyAppRelease(url, sha, "staging", { pause: async () => {}, random: () => 0.5 }),
    /did not serve the expected staging source/,
  );
});

const before = "00000000-0000-4000-8000-000000000001";
const uploaded = "00000000-0000-4000-8000-000000000002";
const another = "00000000-0000-4000-8000-000000000003";
const repo = "Example/monorepo";
const repository = { full_name: repo };

type WorkflowRun = {
  id: number;
  run_attempt: number;
  head_sha: string;
  head_branch: string;
  event: string;
  status: string;
  conclusion: string | null;
  name: string;
  path: string;
  repository: typeof repository;
  head_repository: typeof repository;
};
type ReadbackReply = {
  traffic?: { version_id: string; percentage: number }[];
  raw?: string;
  status?: number;
  stderr?: string;
};
type ReleaseFixture = {
  latest: WorkflowRun;
  public: { service?: string; environment?: string; source_commit?: string; provider_version_id?: string };
  engine: { ok: boolean; version?: string; release?: string };
  traffic: { version_id: string; percentage: number }[];
  sources: Record<string, string>;
  switchOnUpload?: boolean;
  unavailable?: string;
  promoted?: boolean;
  readbackReplies?: ReadbackReply[];
};
type CommandResult = Omit<SpawnSyncReturns<string>, "output"> & { output: string };

function fixture(t: TestContext) {
  const dir = temporaryDirectory("doctorcre-production-release-", t);
  const root = join(dir, "repo");
  const app = join(root, "app");
  const bin = join(dir, "bin");
  const legacyRepo = join(dir, "old");
  const output = join(dir, "output");
  const config = join(dir, "state.json");
  const trace = join(dir, "trace");
  const eventPath = join(dir, "event.json");
  const put = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value));
  const runGit = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const git = (...args: string[]) => runGit(root, ...args);
  const install = (cwd: string) => {
    runGit(cwd, "init", "-b", "main");
    runGit(cwd, "config", "user.name", "Fixture");
    runGit(cwd, "config", "user.email", "fixture@example.invalid");
    runGit(cwd, "config", "commit.gpgSign", "false");
  };
  const wrangler = join(app, "node_modules/wrangler");
  for (const path of [join(app, "scripts"), wrangler, bin, legacyRepo]) mkdirSync(path, { recursive: true });
  install(legacyRepo);
  runGit(legacyRepo, "commit", "--allow-empty", "-m", "Legacy App history");
  const legacy = runGit(legacyRepo, "rev-parse", "HEAD");

  for (const entry of [
    "production-candidate.py",
    "release-production.ts",
    "release-staging.ts",
    "release-staging.py",
    "release-command.ts",
    "provider-version.ts",
    "provider-release.ts",
    "live-app-version.mts",
    "release-environment.ts",
  ]) {
    copyFileSync(new URL(`../scripts/${entry}`, import.meta.url), join(app, "scripts", entry));
  }
  for (const [key, row] of [
    [join(app, "package.json"), { devDependencies: { wrangler: "1.0.0" } }],
    [
      join(app, "package-lock.json"),
      {
        packages: {
          "": { devDependencies: { wrangler: "1.0.0" } },
          "node_modules/wrangler": { version: "1.0.0", bin: { wrangler: "./runner.cjs" } },
        },
      },
    ],
    [join(wrangler, "package.json"), { name: "wrangler", version: "1.0.0", bin: { wrangler: "./runner.cjs" } }],
  ] satisfies [string, unknown][])
    put(key, row);

  writeFileSync(join(root, ".gitignore"), "node_modules/\n");
  writeFileSync(join(app, "IMPORT-SOURCE.md"), `Legacy App source: ${legacy}\n`);
  writeFileSync(
    join(app, "scripts/build-artifact.ts"),
    `
    import assert from 'node:assert/strict';
    assert.equal(process.argv[2], 'prepare-deployment');
    for (const name of ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'EXTRA_CANARY']) assert.equal(process.env[name], undefined);
  `,
  );
  install(root);
  git("add", ".");
  git("commit", "-m", "Import App");
  const parent = git("rev-parse", "HEAD");
  git("commit", "--allow-empty", "-m", "First combined release");
  const candidate = git("rev-parse", "HEAD");
  git("commit", "--allow-empty", "-m", "Second combined release");
  const next = git("rev-parse", "HEAD");
  git("checkout", "--detach", parent);
  git("commit", "--allow-empty", "-m", "Off main");
  const unrelated = git("rev-parse", "HEAD");
  git("checkout", "--detach", candidate);
  git("remote", "add", "origin", root);
  git("fetch", "origin", "main");
  assert.equal(spawnSync("git", ["cat-file", "-e", `${legacy}^{commit}`], { cwd: root }).status, 128);

  for (const name of ["gh", "curl"]) {
    writeFileSync(
      join(bin, name),
      `#!${process.execPath}
const state = require(${JSON.stringify(config)});
const target = process.argv.at(-1);
if (process.env.CLOUDFLARE_ACCOUNT_ID || process.env.CLOUDFLARE_API_TOKEN) process.exit(97);
if (state.unavailable === '${name}') process.exit(96);
if ('${name}' === 'gh') {
  if (target !== 'repos/${repo}/actions/runs/23') process.exit(98);
  console.log(JSON.stringify(state.latest));
} else if (target.endsWith('/health')) {
  console.log(JSON.stringify(state.engine));
} else {
  if (target !== 'https://app.doctorcre.com/app-release') process.exit(99);
  console.log(JSON.stringify(state.public));
}
`,
      { mode: 0o755 },
    );
  }
  writeFileSync(
    join(wrangler, "runner.cjs"),
    `
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = ${JSON.stringify(config)};
const state = JSON.parse(fs.readFileSync(path));
const args = process.argv.slice(2);
assert.equal(process.env.CLOUDFLARE_ACCOUNT_ID, 'fixture-account');
assert.equal(process.env.CLOUDFLARE_API_TOKEN, 'fixture-token');
assert.equal(process.env.EXTRA_CANARY, undefined);
fs.appendFileSync(${JSON.stringify(trace)}, JSON.stringify(args) + '\\n');
const [group, action, target] = args;
if (group === 'deployments' && action === 'status') {
  if (state.promoted && Array.isArray(state.readbackReplies) && state.readbackReplies.length > 0) {
    const reply = state.readbackReplies.shift();
    fs.writeFileSync(path, JSON.stringify(state));
    if (reply.status) {
      if (reply.stderr) console.error(reply.stderr);
      process.exit(reply.status);
    }
    console.log(reply.raw !== undefined ? reply.raw : JSON.stringify({versions: reply.traffic}));
  } else {
    console.log(JSON.stringify({versions: state.traffic}));
  }
} else if (group === 'versions' && action === 'view') {
  console.log(JSON.stringify({ id: target, resources: {bindings: [{name: 'GIT_SHA', type: 'plain_text', text: state.sources[target]}]} }));
} else if (group === 'versions' && action === 'upload') {
  state.sources['${uploaded}'] = args.find(value => value.startsWith('GIT_SHA:')).slice(8);
  if (state.switchOnUpload) state.traffic = [{version_id: '${another}', percentage: 100}];
  fs.writeFileSync(path, JSON.stringify(state));
  console.log('Worker Version ID: ${uploaded}');
} else if (group === 'versions' && action === 'deploy') {
  state.promoted = true;
  state.traffic = [{version_id: target.split('@')[0], percentage: 100}];
  fs.writeFileSync(path, JSON.stringify(state));
} else {
  process.exit(99);
}
`,
  );
  const run = {
    id: 23,
    run_attempt: 1,
    head_sha: candidate,
    head_branch: "main",
    event: "push",
    status: "completed",
    conclusion: "success",
    name: "check",
    path: ".github/workflows/check.yml",
    repository,
    head_repository: repository,
  };
  const at = (version_id: string) => [{ version_id, percentage: 100 }];
  const state: ReleaseFixture = {
    latest: run,
    public: { service: "doctorcre-app", environment: "production", source_commit: parent, provider_version_id: before },
    engine: { ok: true, version: before },
    traffic: at(before),
    sources: { [before]: parent, [another]: parent },
  };
  put(eventPath, { action: "completed", repository, workflow_run: run });
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: dir,
    GITHUB_REPOSITORY: repo,
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_OUTPUT: output,
    // Staging starts a fresh Node adapter per command. Keep each V8 pool local to one worker.
    NODE_OPTIONS: "--v8-pool-size=1",
  };
  const providerEnv = {
    CLOUDFLARE_ACCOUNT_ID: "fixture-account",
    CLOUDFLARE_API_TOKEN: "fixture-token",
    EXTRA_CANARY: "extra",
  };
  writeFileSync(trace, "");
  const call = (command: string, args: string[], extra: NodeJS.ProcessEnv = {}): CommandResult => {
    writeFileSync(output, "");
    const value = spawnSync(command, args, { cwd: app, env: { ...env, ...extra }, encoding: "utf8", timeout: 10_000 });
    return { ...value, output: readFileSync(output, "utf8") };
  };
  const recordedCalls = () =>
    readFileSync(trace, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line): unknown => JSON.parse(line))
      .map((args): unknown[] => {
        if (!Array.isArray(args)) throw new Error("Expected recorded command arguments");
        return args;
      });
  return {
    app,
    git,
    parent,
    candidate,
    next,
    unrelated,
    legacy,
    state,
    at,
    save: () => put(config, state),
    event: (run: WorkflowRun, wrapper = {}) =>
      put(eventPath, { action: "completed", repository, ...wrapper, workflow_run: run }),
    select: (extra = {}, args: string[] = []) => call("python3", ["scripts/production-candidate.py", ...args], extra),
    publish: (extra = {}) => call(process.execPath, ["scripts/release-production.ts"], { ...providerEnv, ...extra }),
    staging: (extra = {}) =>
      call(process.execPath, ["scripts/release-staging.ts", "--source-sha", candidate], { ...providerEnv, ...extra }),
    stagingWithSleep: (extra: NodeJS.ProcessEnv = {}) => {
      const pausesPath = join(dir, "pauses.json");
      writeFileSync(pausesPath, "[]");
      const runner = [
        "import importlib.util, json, pathlib, sys",
        "spec = importlib.util.spec_from_file_location('release_staging', 'scripts/release-staging.py')",
        "mod = importlib.util.module_from_spec(spec)",
        "spec.loader.exec_module(mod)",
        "pauses = []",
        "try:",
        "    mod.release(sys.argv[1], sys.argv[2:], sleep=pauses.append)",
        "except mod.ReleaseFailure as error:",
        "    print(error, file=sys.stderr)",
        "    sys.exit(1)",
        "finally:",
        `    pathlib.Path(${JSON.stringify(pausesPath)}).write_text(json.dumps(pauses))`,
      ].join("\n");
      const result = call("python3", ["-B", "-c", runner, process.execPath, "--source-sha", candidate], {
        ...providerEnv,
        ...extra,
      });
      const pauses: unknown = JSON.parse(readFileSync(pausesPath, "utf8"));
      return { ...result, pauses };
    },
    capture: (lane: string) => call(process.execPath, ["scripts/live-app-version.mts", "capture", lane], providerEnv),
    restore: (...args: string[]) =>
      call(process.execPath, ["scripts/live-app-version.mts", "restore", ...args], providerEnv),
    statusCalls: () => recordedCalls().filter((args) => args[0] === "deployments" && args[1] === "status"),
    mutations: () =>
      recordedCalls().filter((args) => args[0] === "versions" && (args[1] === "upload" || args[1] === "deploy")),
  };
}

function assertExit({ error, signal, status, stderr, stdout }: CommandResult, expected: number) {
  const detail = `error=${error ?? "none"} signal=${signal} status=${status}\nstderr: ${stderr}\nstdout: ${stdout}`;
  assert.ok(!error && !signal, detail);
  assert.equal(status, expected, detail);
}

function passes(result: CommandResult, assertion?: RegExp) {
  assertExit(result, 0);
  if (assertion) assert.match(result.output, assertion);
}

function refuses(result: CommandResult, assertion: RegExp) {
  assertExit(result, 1);
  assert.match(result.stderr, assertion);
}

test("production advances from a monorepo ancestor and accepts the exact source on retry", (t) => {
  const f = fixture(t);
  f.save();
  passes(f.select(), /disposition=eligible/);
  passes(f.select({}, ["--authorize", "--engine-source", f.parent]), /disposition=eligible/);
  passes(f.publish({ APP_EXPECTED_SOURCE: f.parent, APP_EXPECTED_VERSION: before }), /disposition=published/);
  assert.deepEqual(
    f.mutations().map((args) => args[1]),
    ["upload", "deploy"],
  );
  assert.ok(required(f.mutations()[0]).includes(`GIT_SHA:${f.candidate}`));
  f.state.public.source_commit = f.candidate;
  f.state.public.provider_version_id = uploaded;
  f.state.traffic = f.at(uploaded);
  f.state.sources[uploaded] = f.candidate;
  f.save();
  passes(f.select(), /disposition=eligible/);
  passes(f.publish({ APP_EXPECTED_SOURCE: f.candidate, APP_EXPECTED_VERSION: uploaded }), /disposition=already-live/);
  assert.equal(f.mutations().length, 2);
});

test("production rejects the legacy App source even when pinned in the import", (t) => {
  const f = fixture(t);
  f.state.public.source_commit = f.legacy;
  f.state.sources[before] = f.legacy;
  f.save();
  refuses(f.select(), /could not establish source ancestry/);
  refuses(f.select({}, ["--authorize"]), /could not establish source ancestry/);
  refuses(
    f.publish({ APP_EXPECTED_SOURCE: f.legacy, APP_EXPECTED_VERSION: before }),
    /could not establish source ancestry/,
  );
  assert.deepEqual(f.mutations(), []);
});

test("production rejects a known source outside main", (t) => {
  const f = fixture(t);
  f.state.public.source_commit = f.unrelated;
  f.state.sources[before] = f.unrelated;
  f.save();
  refuses(f.select({}, ["--authorize"]), /unrelated to main/);
  refuses(f.publish(), /not an ancestor/);
  assert.deepEqual(f.mutations(), []);
});

test("split or mismatched provider traffic cannot pass production or staging", (t) => {
  const f = fixture(t);
  f.state.traffic = [
    { version_id: before, percentage: 75 },
    { version_id: another, percentage: 25 },
  ];
  f.save();
  refuses(f.publish(), /exactly one known version at 100%/);
  refuses(f.staging({ APP_EXPECTED_VERSION: before }), /does not serve the expected version at 100%/);
  f.state.traffic = f.at(another);
  f.save();
  refuses(f.publish({ APP_EXPECTED_VERSION: before }), /verified production predecessor/);
  assert.deepEqual(f.mutations(), []);
});

test("a different active version of the same source after upload stops promotion", (t) => {
  const f = fixture(t);
  f.state.switchOnUpload = true;
  f.save();
  refuses(f.publish(), /predecessor changed after upload/);
  assert.deepEqual(
    f.mutations().map((args) => args[1]),
    ["upload"],
  );
});

test("a rerun, merge group, fork, wrong workflow and mismatched checkout are rejected", (t) => {
  const f = fixture(t);
  const trusted = { ...f.state.latest };
  for (const untrusted of [
    { run_attempt: 2 },
    { event: "merge_group" },
    { head_repository: { full_name: "Example/fork" } },
    { path: ".github/workflows/other.yml" },
    { name: "other" },
    { head_sha: f.next },
    { status: "in_progress", conclusion: null },
    { conclusion: "failure" },
  ]) {
    f.state.latest = { ...trusted, ...untrusted };
    f.save();
    refuses(f.select(), /Latest check attempt/);
  }
  f.state.latest = trusted;
  f.save();
  f.git("checkout", "--detach", f.next);
  refuses(f.select(), /Checkout differs/);
});

test("only a completed same-repository main push check can select a source", (t) => {
  const f = fixture(t);
  const trusted = f.state.latest;
  f.save();
  for (const untrusted of [
    { event: "pull_request" },
    { event: "merge_group" },
    { head_branch: "feature" },
    { status: "in_progress" },
    { conclusion: "failure" },
    { conclusion: "cancelled" },
    { conclusion: "timed_out" },
    { repository: { full_name: "Example/fork" } },
    { head_repository: { full_name: "Example/fork" } },
  ]) {
    f.event({ ...trusted, ...untrusted });
    refuses(f.select(), /not a successful same-repository main push check/);
  }
  f.event(trusted, { repository: { full_name: "Example/fork" } });
  refuses(f.select(), /Invalid check completion identity/);

  f.git("checkout", "--detach", f.unrelated);
  f.state.latest = { ...trusted, head_sha: f.unrelated };
  f.save();
  f.event(f.state.latest);
  refuses(f.select(), /outside current main/);
});

test("candidate handles the recorded GitHub transport shape and fails closed without evidence", (t) => {
  const f = fixture(t);
  const recorded = JSON.parse(
    readFileSync(new URL("./fixtures/workflow-run-main-success.json", import.meta.url), "utf8"),
  );
  f.state.latest = { ...recorded.workflow_run, ...f.state.latest };
  f.event(f.state.latest);
  f.save();
  passes(f.select({}, ["--authorize"]), /disposition=eligible/);

  for (const unavailable of ["gh", "curl"]) {
    f.state.unavailable = unavailable;
    f.save();
    refuses(f.select(), /returned non-zero exit status/);
  }
  delete f.state.unavailable;
  for (const release of [{}, { ...f.state.public, source_commit: "unknown" }]) {
    f.state.public = release;
    f.save();
    refuses(f.select(), /Invalid App/);
  }
});

test("an older candidate is skipped when either production Worker has advanced", (t) => {
  const f = fixture(t);
  f.state.public.source_commit = f.next;
  f.state.sources[before] = f.next;
  f.save();
  passes(f.select(), /skipped-superseded/);
  refuses(f.select({}, ["--authorize"]), /superseded/);
  refuses(f.publish(), /not an ancestor/);
  f.state.public.source_commit = f.parent;
  f.state.engine.release = f.next;
  f.save();
  passes(f.select({}, ["--engine-source", f.parent]), /skipped-superseded/);
  assert.deepEqual(f.mutations(), []);
});

test("an unhealthy Engine defers its live ancestry proof to the authenticated provider check", (t) => {
  const f = fixture(t);
  f.state.engine = { ok: false };
  f.save();
  passes(f.select({}, ["--authorize", "--engine-source", f.parent]), /disposition=eligible/);
  passes(f.select({}, ["--engine-source", f.next]), /skipped-superseded/);
});

test("staging captures the promoted ID and can restore only a version it changed", (t) => {
  const f = fixture(t);
  f.save();
  const captured = f.capture("staging");
  passes(captured);
  assert.equal(captured.output, `version=${before}\nsource=${f.parent}\n`);
  passes(f.staging({ APP_EXPECTED_VERSION: before }), new RegExp(`provider_version_id=${uploaded}`));
  passes(f.restore("staging", before, uploaded));
  assert.deepEqual(
    f.mutations().map((args) => [args[1], args[args.indexOf("--env") + 1]]),
    [
      ["upload", "staging"],
      ["deploy", "staging"],
      ["deploy", "staging"],
    ],
  );
  f.state.traffic = f.at(another);
  f.save();
  refuses(f.restore("staging", before, uploaded), /outside this deployment/);
  assert.equal(f.mutations().length, 3);
});

test("staging readback retries briefly while Cloudflare still reports the expected predecessor", (t) => {
  const f = fixture(t);
  f.state.readbackReplies = [{ traffic: f.at(before) }, { traffic: f.at(before) }];
  f.save();
  const result = f.stagingWithSleep({ APP_EXPECTED_VERSION: before });
  passes(result, new RegExp(`provider_version_id=${uploaded}`));
  assert.match(result.output, new RegExp(`attempted_version_id=${uploaded}`));
  assert.deepEqual(result.pauses, [1, 2]);
  assert.equal(f.statusCalls().length, 5);
  assert.deepEqual(
    f.mutations().map((args) => args[1]),
    ["upload", "deploy"],
  );
});

test("staging readback fails without writing provider_version_id when predecessor stays active through all retries", (t) => {
  const f = fixture(t);
  f.state.readbackReplies = Array.from({ length: 6 }, () => ({ traffic: f.at(before) }));
  f.save();
  const result = f.stagingWithSleep({ APP_EXPECTED_VERSION: before });
  refuses(result, /release:staging failed at deployment-readback: staging does not serve the expected version at 100%/);
  assert.match(result.output, new RegExp(`attempted_version_id=${uploaded}`));
  assert.doesNotMatch(result.output, /provider_version_id=/);
  assert.deepEqual(result.pauses, [1, 2, 3, 4]);
  assert.equal(f.statusCalls().length, 7);
  assert.deepEqual(
    f.mutations().map((args) => args[1]),
    ["upload", "deploy"],
  );
});

test("staging readback fails immediately without retrying on third version, split traffic, malformed JSON, or provider error", (t) => {
  const cases: [string, ReadbackReply, RegExp][] = [
    [
      "unexpected third version",
      { traffic: [{ version_id: another, percentage: 100 }] },
      /release:staging failed at deployment-readback: staging does not serve the expected version at 100%/,
    ],
    [
      "split traffic",
      {
        traffic: [
          { version_id: before, percentage: 50 },
          { version_id: uploaded, percentage: 50 },
        ],
      },
      /release:staging failed at deployment-readback: staging does not serve the expected version at 100%/,
    ],
    [
      "malformed JSON",
      { raw: "{not-json" },
      /release:staging failed at deployment-readback: staging does not serve the expected version at 100%/,
    ],
    [
      "provider error",
      { status: 1, stderr: "synthetic readback error" },
      /release:staging failed at deployment-readback: command exited with 1/,
    ],
  ];
  for (const [label, reply, expectedError] of cases) {
    const f = fixture(t);
    f.state.readbackReplies = [reply];
    f.save();
    const result = f.staging({ APP_EXPECTED_VERSION: before });
    refuses(result, expectedError);
    assert.doesNotMatch(result.output, /provider_version_id=/, label);
    assert.equal(f.statusCalls().length, 3, label);
    assert.deepEqual(
      f.mutations().map((args) => args[1]),
      ["upload", "deploy"],
      label,
    );
  }
  const f = fixture(t);
  f.state.readbackReplies = [{ traffic: f.at(before) }, { status: 1, stderr: "synthetic readback error" }];
  f.save();
  const result = f.stagingWithSleep({ APP_EXPECTED_VERSION: before });
  refuses(result, /release:staging failed at deployment-readback: command exited with 1/);
  assert.doesNotMatch(result.output, /provider_version_id=/);
  assert.deepEqual(result.pauses, [1]);
  assert.equal(f.statusCalls().length, 4);
});

test("release verification requires the exact version and verifies status and a live signed-out Engine route", async () => {
  const origin = "https://app.example.invalid";
  const sha = "1".repeat(40);
  const release = { service: "doctorcre-app", environment: "staging", source_commit: sha, provider_version_id: before };
  let reads = 0;
  await assert.rejects(
    verifyAppRelease(`${origin}/app-release`, sha, "staging", {
      fetchRelease: async () => {
        reads++;
        return Response.json(release);
      },
      pause: async () => {},
      random: () => 0.5,
      providerVersion: another,
    }),
    /did not serve the expected/,
  );
  assert.equal(reads, 12);
  assert.equal(
    (
      await verifyAppRelease(`${origin}/app-release`, sha, "staging", {
        fetchRelease: async () => Response.json(release),
        providerVersion: before,
      })
    ).provider_version_id,
    before,
  );
  const pages: Record<string, Response> = {
    "/status": new Response("Status", { headers: { "content-type": "text/html" } }),
    "/deals": Response.redirect(`${origin}/auth/login?return_to=%2Fdeals`),
    "/auth/session": Response.json(
      { state: "sign_in_required" },
      {
        status: 401,
        headers: { "x-doctorcre-partner-sign-in": "engine" },
      },
    ),
  };
  await verifyAppPages(origin, {
    environment: "staging",
    fetchPage: async (url, options) => {
      assert.equal(url.origin, origin);
      assert.equal(options.redirect, "manual");
      assert.ok(pages[url.pathname]);
      return required(pages[url.pathname]);
    },
  });
});

function stagingRoutes(origin: string) {
  return {
    "/deals": () => Response.redirect(`${origin}/auth/login?return_to=%2Fdeals`),
    "/auth/session": () =>
      Response.json(
        { state: "sign_in_required" },
        { status: 401, headers: { "x-doctorcre-partner-sign-in": "engine" } },
      ),
  };
}

test("verifyAppPages retries /status until server-timing matches providerVersion and fails cleanly on stale version", async () => {
  const origin = "https://app.example.invalid";
  const routes = stagingRoutes(origin);
  const statusTimings = [`version;desc="${before}"`, `db;dur=4, version;desc="${uploaded}"`];
  const pauses: number[] = [];
  await verifyAppPages(origin, {
    environment: "staging",
    providerVersion: uploaded,
    random: () => 0.5,
    pause: async (ms) => pauses.push(ms),
    fetchPage: async (url) => {
      if (url.pathname === "/status") {
        const timing = required(statusTimings.shift());
        return new Response("Status", { headers: { "content-type": "text/html", "server-timing": timing } });
      }
      if (url.pathname === "/deals") return routes["/deals"]();
      if (url.pathname === "/auth/session") return routes["/auth/session"]();
      throw new Error(`Unexpected path ${url.pathname}`);
    },
  });
  assert.deepEqual(pauses, [750]);

  let staleReads = 0;
  const stalePauses: number[] = [];
  await assert.rejects(
    verifyAppPages(origin, {
      environment: "staging",
      providerVersion: uploaded,
      random: () => 0.5,
      pause: async (ms) => stalePauses.push(ms),
      fetchPage: async (url) => {
        assert.equal(url.pathname, "/status");
        staleReads++;
        return new Response("Status", {
          headers: { "content-type": "text/html", "server-timing": `version;desc="${before}"` },
        });
      },
    }),
    new RegExp(`${uploaded}.*${before}`),
  );
  assert.equal(staleReads, 12);
  assert.equal(stalePauses.length, 11);

  await assert.rejects(
    verifyAppPages(origin, {
      environment: "staging",
      providerVersion: uploaded,
      pause: () => assert.fail("unexpected retry after staging Access refusal"),
      fetchPage: async () => new Response(null, { status: 403 }),
    }),
    { message: "Access refused the probe" },
  );
});

test("verifyAppPages walks /status importmap and transitive static module imports and retries temporary 404s", async () => {
  const origin = "https://app.example.invalid";
  const routes = stagingRoutes(origin);
  const importMap = {
    imports: {
      "/js/status.js": "/js/status.js?v=st1",
      "/js/ui-a.generated.js": "/js/ui-a.generated.js?v=a1",
      "/js/ui-b.generated.js": "/js/ui-b.generated.js?v=b1",
      "/js/ui-dynamic.generated.js": "/js/ui-dynamic.generated.js?v=d1",
    },
  };
  const statusHtml = [
    `<!doctype html><html><head><script type="importmap" nonce="synthetic-nonce">${JSON.stringify(importMap)}</script>`,
    '<script src="/js/theme-boot.js?v=tb1"></script></head><body>',
    '<script type="module" src="/js/status.js?v=st1"></script>',
    '<script type="module" src="https://other.example.invalid/ignored.js"></script>',
    "</body></html>",
  ].join("");
  const assetBodies: Record<string, string> = {
    "/js/theme-boot.js?v=tb1": "window.__theme = 'dark';",
    "/js/status.js?v=st1": [
      'import { start } from "./ui-a.generated.js";',
      'import "unmapped-bare-specifier";',
      'export const loadLater = () => import("./ui-dynamic.generated.js");',
      "start();",
    ].join("\n"),
    "/js/ui-a.generated.js?v=a1": [
      'export { render } from "./ui-b.generated.js";',
      'import "./ui-shared-1234ABCD.generated.js";',
      "export function start() {}",
    ].join("\n"),
    "/js/ui-b.generated.js?v=b1": 'import "./ui-a.generated.js";\nexport function render() {}',
    "/js/ui-shared-1234ABCD.generated.js": "export const shared = 1;",
  };
  const attempts = new Map<string, number>();
  const pauses: number[] = [];
  await verifyAppPages(origin, {
    environment: "staging",
    providerVersion: uploaded,
    random: () => 0.5,
    pause: async (ms) => pauses.push(ms),
    fetchPage: async (url) => {
      assert.equal(url.origin, origin);
      const key = `${url.pathname}${url.search}`;
      attempts.set(key, (attempts.get(key) ?? 0) + 1);
      if (url.pathname === "/status") {
        return new Response(statusHtml, {
          headers: { "content-type": "text/html; charset=utf-8", "server-timing": `version;desc="${uploaded}"` },
        });
      }
      if (key === "/js/theme-boot.js?v=tb1" && attempts.get(key) === 1) {
        return new Response("warming", { status: 503 });
      }
      if (key === "/js/ui-b.generated.js?v=b1" && (attempts.get(key) ?? 0) <= 2) {
        return new Response("missing", { status: 404 });
      }
      if (key in assetBodies) {
        return new Response(assetBodies[key], { headers: { "content-type": "text/javascript; charset=utf-8" } });
      }
      if (url.pathname === "/deals") return routes["/deals"]();
      if (url.pathname === "/auth/session") return routes["/auth/session"]();
      throw new Error(`Unexpected asset request ${key}`);
    },
  });
  assert.equal(attempts.get("/js/theme-boot.js?v=tb1"), 2);
  assert.equal(attempts.get("/js/status.js?v=st1"), 1);
  assert.equal(attempts.get("/js/ui-a.generated.js?v=a1"), 1);
  assert.equal(attempts.get("/js/ui-b.generated.js?v=b1"), 3);
  assert.equal(attempts.get("/js/ui-shared-1234ABCD.generated.js"), 1);
  assert.equal(attempts.has("/js/ui-dynamic.generated.js?v=d1"), false);
  assert.equal(pauses.length, 3);
});

test("verifyAppPages rejects with the exact asset path and HTTP status when a status module stays 404 or returns HTML", async () => {
  const origin = "https://app.example.invalid";
  const importMap = {
    imports: {
      "/js/status.js": "/js/status.js?v=st1",
      "/js/ui-command-feedback.generated.js": "/js/ui-command-feedback.generated.js?v=cf1",
    },
  };
  const statusHtml = `<!doctype html><html><head><script type="importmap">${JSON.stringify(importMap)}</script></head><body><script type="module" src="/js/status.js?v=st1"></script></body></html>`;
  let missingReads = 0;
  await assert.rejects(
    verifyAppPages(origin, {
      environment: "production",
      providerVersion: uploaded,
      random: () => 0.5,
      pause: async () => {},
      fetchPage: async (url) => {
        const key = `${url.pathname}${url.search}`;
        if (url.pathname === "/status") {
          return new Response(statusHtml, {
            headers: { "content-type": "text/html", "server-timing": `version;desc="${uploaded}"` },
          });
        }
        if (key === "/js/status.js?v=st1") {
          return new Response('import "./ui-command-feedback.generated.js";', {
            headers: { "content-type": "text/javascript" },
          });
        }
        if (key === "/js/ui-command-feedback.generated.js?v=cf1") {
          missingReads++;
          return new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } });
        }
        throw new Error(`Unexpected request ${key}`);
      },
    }),
    /\/js\/ui-command-feedback\.generated\.js\?v=cf1.*HTTP 404/,
  );
  assert.equal(missingReads, 12);

  await assert.rejects(
    verifyAppPages(origin, {
      environment: "production",
      providerVersion: uploaded,
      random: () => 0.5,
      pause: async () => {},
      fetchPage: async (url) => {
        const key = `${url.pathname}${url.search}`;
        if (url.pathname === "/status") {
          return new Response(statusHtml, {
            headers: { "content-type": "text/html", "server-timing": `version;desc="${uploaded}"` },
          });
        }
        if (key === "/js/status.js?v=st1") {
          return new Response('import "./ui-command-feedback.generated.js";', {
            headers: { "content-type": "text/javascript" },
          });
        }
        if (key === "/js/ui-command-feedback.generated.js?v=cf1") {
          return new Response("<html>fallback</html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          });
        }
        throw new Error(`Unexpected request ${key}`);
      },
    }),
    /\/js\/ui-command-feedback\.generated\.js\?v=cf1.*text\/html/,
  );
});

test("verifyAppPages ignores commented-out scripts and parses script tags with quoted attributes and spaced closing tags", async () => {
  const origin = "https://app.example.invalid";
  const routes = stagingRoutes(origin);
  const importMap = {
    imports: {
      "/js/status.js": "/js/status.js?v=st2",
      "/js/ui-panel.generated.js": "/js/ui-panel.generated.js?v=p2",
    },
  };
  const statusHtml = [
    "<!doctype html><html><head>",
    '<!-- <script type="importmap">{broken json</script><script src="/js/commented.js"></script> -->',
    `<SCRIPT type="importmap" data-note="a>b">${JSON.stringify(importMap)}</SCRIPT >`,
    '<scripts src="/js/not-a-script.js"></scripts>',
    '</head><body><script type="module" src="/js/status.js?v=st2"></script\t\n>',
    '<!-- unclosed comment <script src="/js/unclosed.js"></script>',
  ].join("");
  const fetched: string[] = [];
  await verifyAppPages(origin, {
    environment: "staging",
    providerVersion: uploaded,
    fetchPage: async (url) => {
      const key = `${url.pathname}${url.search}`;
      fetched.push(key);
      if (url.pathname === "/status") {
        return new Response(statusHtml, {
          headers: { "content-type": "text/html; charset=utf-8", "server-timing": `version;desc="${uploaded}"` },
        });
      }
      if (key === "/js/status.js?v=st2") {
        return new Response('import "./ui-panel.generated.js";', {
          headers: { "content-type": "text/javascript; charset=utf-8" },
        });
      }
      if (key === "/js/ui-panel.generated.js?v=p2") {
        return new Response("export const ok = true;", {
          headers: { "content-type": "text/javascript; charset=utf-8" },
        });
      }
      if (url.pathname === "/deals") return routes["/deals"]();
      if (url.pathname === "/auth/session") return routes["/auth/session"]();
      throw new Error(`Unexpected request ${key}`);
    },
  });
  assert.deepEqual(fetched, [
    "/status",
    "/js/status.js?v=st2",
    "/js/ui-panel.generated.js?v=p2",
    "/deals",
    "/auth/session",
  ]);
});

const liveToken = "708bac1f0b0454f9";
const themeToken = "df19aae6c75edb1f";
const currentAssets: Record<string, string> = {
  [`/js/live.js?v=${liveToken}`]: "export const live = 2;",
  [`/js/theme-boot.js?v=${themeToken}`]: "window.__theme = 'dark';",
};
const previousAssets: Record<string, string> = {
  [`/js/live.js?v=${liveToken}`]: 'import "./deleted.js";\nexport const live = 1;',
  [`/js/theme-boot.js?v=${themeToken}`]: "window.__theme = 'light';",
};
const tokenStatusHtml = [
  `<!doctype html><html><head><script src="/js/theme-boot.js?v=${themeToken}"></script></head><body>`,
  `<script type="module" src="/js/live.js?v=${liveToken}"></script></body></html>`,
].join("");

function tokenAssetPages(origin: string, staleReads: number) {
  const routes = stagingRoutes(origin);
  const attempts = new Map<string, number>();
  const fetchPage = async (url: URL) => {
    const key = `${url.pathname}${url.search}`;
    const attempt = (attempts.get(key) ?? 0) + 1;
    attempts.set(key, attempt);
    if (url.pathname === "/status") {
      return new Response(tokenStatusHtml, {
        headers: { "content-type": "text/html", "server-timing": `version;desc="${uploaded}"` },
      });
    }
    if (key in currentAssets) {
      const body = attempt <= staleReads ? previousAssets[key] : currentAssets[key];
      return new Response(body, { headers: { "content-type": "text/javascript" } });
    }
    if (url.pathname === "/deals") return routes["/deals"]();
    if (url.pathname === "/auth/session") return routes["/auth/session"]();
    throw new Error(`Unexpected request ${key}`);
  };
  return { attempts, fetchPage };
}

test("verifyAppPages retries module and classic scripts whose bytes do not match their ?v= content token", async () => {
  const origin = "https://app.example.invalid";
  const { attempts, fetchPage } = tokenAssetPages(origin, 1);
  await verifyAppPages(origin, {
    environment: "staging",
    providerVersion: uploaded,
    random: () => 0.5,
    pause: async () => {},
    fetchPage,
  });
  assert.equal(attempts.get(`/js/live.js?v=${liveToken}`), 2);
  assert.equal(attempts.get(`/js/theme-boot.js?v=${themeToken}`), 2);
  assert.equal(attempts.has("/js/deleted.js"), false);
});

test("verifyAppPages names the expected and observed content token when a script stays stale", async () => {
  const origin = "https://app.example.invalid";
  const { attempts, fetchPage } = tokenAssetPages(origin, Number.POSITIVE_INFINITY);
  await assert.rejects(
    verifyAppPages(origin, {
      environment: "production",
      providerVersion: uploaded,
      random: () => 0.5,
      pause: async () => {},
      fetchPage,
    }),
    /\/js\/(live|theme-boot)\.js\?v=[0-9a-f]{16} .*expected content token [0-9a-f]{16}, observed (4bfcbb5c|6b6d1aa2)/,
  );
  assert.equal(attempts.get(`/js/live.js?v=${liveToken}`), 12);
  assert.equal(attempts.get(`/js/theme-boot.js?v=${themeToken}`), 12);
  assert.equal(attempts.has("/js/deleted.js"), false);
});

test("verifyAppPages retries an unversioned script served by another provider version", async () => {
  const origin = "https://app.example.invalid";
  const routes = stagingRoutes(origin);
  const statusHtml = '<script type="module" src="/js/ui-shared-1234ABCD.generated.js"></script>';
  const sharedTimings = [`version;desc="${before}"`, "asset"];
  const reads = (timing: () => string | undefined) => async (url: URL) => {
    if (url.pathname === "/status") {
      return new Response(statusHtml, {
        headers: { "content-type": "text/html", "server-timing": `version;desc="${uploaded}"` },
      });
    }
    if (url.pathname === "/js/ui-shared-1234ABCD.generated.js") {
      const headers = new Headers({ "content-type": "text/javascript" });
      const value = timing();
      if (value) headers.set("server-timing", value);
      return new Response("export const shared = 1;", { headers });
    }
    if (url.pathname === "/deals") return routes["/deals"]();
    if (url.pathname === "/auth/session") return routes["/auth/session"]();
    throw new Error(`Unexpected request ${url.pathname}`);
  };
  await verifyAppPages(origin, {
    environment: "staging",
    providerVersion: uploaded,
    random: () => 0.5,
    pause: async () => {},
    fetchPage: reads(() => sharedTimings.shift()),
  });
  assert.equal(sharedTimings.length, 0);

  let staleReads = 0;
  await assert.rejects(
    verifyAppPages(origin, {
      environment: "staging",
      providerVersion: uploaded,
      random: () => 0.5,
      pause: async () => {},
      fetchPage: reads(() => {
        staleReads++;
        return `version;desc="${before}"`;
      }),
    }),
    new RegExp(`ui-shared-1234ABCD\\.generated\\.js.*expected provider version ${uploaded}, observed ${before}`),
  );
  assert.equal(staleReads, 12);
});
