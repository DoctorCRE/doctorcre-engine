import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import test from "node:test";
import { promisify } from "node:util";
import { chromium as driver } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { prove } from "../scripts/prove-vendor-meetings.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.ts";
import { ownedCdpFixture } from "./owned-cdp-fixture.ts";
import { assertProofDeadlineCleanup } from "./proof-browser-harness.ts";

const exec = promisify(execFile);
const commit = "1".repeat(40);
const recordings = JSON.parse(
  await readFile(new URL("./fixtures/vendor-meetings/recordings.json", import.meta.url), "utf8"),
);
const assets = await appAssetSnapshot();
async function fixture(t: import("node:test").TestContext, mode = "ready", source = commit) {
  const snapshot = new Map(
    [...assets].map(([path, value]) => [
      path,
      {
        ...value,
        body:
          mode === "near-miss" && path === "/js/ui-vendor-meetings.generated.js"
            ? Buffer.from(value.body.toString().replace("A verified office is needed", "An office is needed"))
            : mode === "theme-reset-failure" && path === "/js/ui-workspace-business.generated.js"
              ? Buffer.concat([
                  value.body,
                  Buffer.from(
                    ';document.documentElement.setAttribute("data-theme","bogus");new MutationObserver(()=>{if(document.documentElement.getAttribute("data-theme")!=="bogus")document.documentElement.setAttribute("data-theme","bogus")}).observe(document.documentElement,{attributes:true,attributeFilter:["data-theme"]});',
                  ),
                ])
              : value.body,
      },
    ]),
  );
  const server = await startWorkerFixture({
    assets:
      mode === "throttled-reloads"
        ? new Map([...snapshot].filter(([path]) => path !== "/js/ui-workspace-business.generated.js"))
        : snapshot,
    routes:
      mode === "throttled-reloads"
        ? new Map([
            [
              "/js/ui-workspace-business.generated.js",
              {
                sequence: [
                  snapshot.get("/js/ui-workspace-business.generated.js"),
                  snapshot.get("/js/ui-workspace-business.generated.js"),
                  snapshot.get("/js/ui-workspace-business.generated.js"),
                  { status: 429, body: "Too many requests" },
                ],
              },
            ],
          ])
        : new Map(),
    env: {
      APP_ENV: "production",
      GIT_SHA: source,
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        async fetch(request: Request) {
          const url = new URL(request.url);
          if (url.pathname === "/auth/session")
            return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
          if (url.pathname.startsWith("/api/engine/vendors")) {
            url.pathname = url.pathname.replace("/api/engine", "/api/v1/business");
            return Response.json(directoryFixture(url.href));
          }
          if (url.pathname === "/api/engine/vendor-meetings") {
            const view = url.searchParams.get("view");
            if (mode === "research-429" && view === "research")
              return new Response("Too many requests", { status: 429 });
            if (view === "research" || view === "suggested") return Response.json(recordings[view]);
          }
          return Response.json({ error: "not_found" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  return server;
}
test("proof covers both themes and widths without reloading into the asset rate limit", async (t) => {
  const server = await fixture(t, "throttled-reloads");
  const result = await prove({ origin: server.origin, expectedCommit: commit, fixture: true, timeoutMs: 12000 });
  assert.equal(result.status, "passed");
  assert.deepEqual(
    result.observations,
    [1440, 390].flatMap((width) =>
      ["light", "dark"].map((theme) => ({ width, theme, view: "research", total: 1, count: 1 })),
    ),
  );
  assert.equal(server.requests.filter((r) => r.path === "/vendors").length, 1);
});
test("proof CLI passes exact values and rejects near-miss rendered values", async (t) => {
  const server = await fixture(t);
  const result = await exec(process.execPath, [
    "scripts/prove-vendor-meetings.ts",
    "--origin",
    server.origin,
    "--expected-commit",
    commit,
    "--fixture",
  ]);
  assert.equal(JSON.parse(result.stdout).status, "passed");
  t.diagnostic("CLI fixture pass exit 0");
  const broken = await fixture(t, "near-miss");
  await assert.rejects(
    exec(process.execPath, [
      "scripts/prove-vendor-meetings.ts",
      "--origin",
      broken.origin,
      "--expected-commit",
      commit,
      "--fixture",
    ]),
    (error) => {
      assert.ok(error && typeof error === "object" && "code" in error);
      assert.equal(error.code, 1);
      return true;
    },
  );
  t.diagnostic("CLI near-miss failure exit 1");
});

test("proof release gate admits equality and descendants and refuses old unrelated and unknown releases", async (t) => {
  const root = temporaryDirectory("vendor-meetings-ancestry-", t);
  const git = async (...args: string[]) => (await exec("git", args, { cwd: root })).stdout.trim();
  await git("init", "-q");
  await git("config", "user.name", "Synthetic");
  await git("config", "user.email", "synthetic@example.invalid");
  await writeFile(`${root}/file`, "one");
  await git("add", "file");
  await git("commit", "-qm", "one");
  const first = await git("rev-parse", "HEAD");
  await writeFile(`${root}/file`, "two");
  await git("commit", "-qam", "two");
  const second = await git("rev-parse", "HEAD");
  await git("checkout", "--orphan", "unrelated");
  await git("commit", "-qm", "unrelated");
  const unrelated = await git("rev-parse", "HEAD");
  const previous = process.cwd();
  try {
    process.chdir(root);
    for (const [expected, released, passes] of [
      [first, first, true],
      [first, second, true],
      [second, first, false],
      [first, unrelated, false],
      [first, "f".repeat(40), false],
    ] satisfies [string, string, boolean][]) {
      const server = await fixture(t, "ready", released);
      if (passes)
        assert.equal(
          (await prove({ origin: server.origin, expectedCommit: expected, fixture: true })).status,
          "passed",
        );
      else
        await assert.rejects(prove({ origin: server.origin, expectedCommit: expected, fixture: true }), {
          exitCode: 78,
        });
    }
  } finally {
    process.chdir(previous);
  }
});
test("containing release with unreachable CDP is insufficient evidence", async (t) => {
  const server = await fixture(t);
  await assert.rejects(
    prove({ origin: server.origin, expectedCommit: commit, cdpUrl: "http://127.0.0.1:1", timeoutMs: 3000 }),
    { exitCode: 78 },
  );
});

for (const mode of ["late launch", "stalled evaluation"])
  test(`proof deadline cleans ${mode}`, async (t) => {
    const server = await fixture(t);
    await assertProofDeadlineCleanup(t, {
      entry: "scripts/prove-vendor-meetings.ts",
      args: ["--origin", server.origin, "--expected-commit", commit, "--fixture"],
      mode,
      timeoutMs: 3000,
    });
  });

test("real CDP deadline closes delayed page and preserves the original tab", async (t) => {
  const contextFixture = await ownedCdpFixture();
  t.after(() => contextFixture.close());
  const context = contextFixture.context;
  t.after(() => context.close());
  const originalTab = context.pages()[0];
  assert.ok(originalTab);
  const before = context.pages().length;
  const cdpUrl = contextFixture.endpoint;
  const connect = driver.connectOverCDP.bind(driver);
  let delayedTab: import("playwright").Page | undefined;
  const deadline = new AbortController();
  t.mock.method(driver, "connectOverCDP", async (...args: Parameters<typeof connect>) => {
    const browser = await connect(...args);
    const borrowed = browser.contexts()[0];
    assert.ok(borrowed);
    const newPage = borrowed.newPage.bind(borrowed);
    t.mock.method(borrowed, "newPage", async () => {
      delayedTab = await newPage();
      if (!deadline.signal.aborted) {
        await new Promise<Event>((resolve) => deadline.signal.addEventListener("abort", resolve, { once: true }));
      }
      return delayedTab;
    });
    return browser;
  });
  const server = await fixture(t);
  function proofController() {
    return deadline;
  }
  const controller = t.mock.method(globalThis, "AbortController", proofController, { times: 1 });
  const proof = prove({ origin: server.origin, expectedCommit: commit, cdpUrl, timeoutMs: 3000 });
  assert.equal(controller.mock.callCount(), 1);
  await assert.rejects(proof, {
    exitCode: 78,
  });
  assert.ok(delayedTab, "newPage acquired a real tab before its delayed return");
  assert.equal(delayedTab.isClosed(), true);
  const fresh = await connect(cdpUrl);
  try {
    const remainingContext = fresh.contexts()[0];
    assert.ok(remainingContext);
    assert.equal(remainingContext.pages().length, before);
    assert.equal(originalTab.isClosed(), false);
    assert.equal(await originalTab.evaluate(() => 1), 1);
  } finally {
    await fresh.close();
  }
  t.diagnostic(
    `exit 78; tabs before ${before}; tabs after ${context.pages().length}; delayed tab closed; original tab usable`,
  );
});

for (const [mode, expectedExit] of [
  ["research-429", 78],
  ["theme-reset-failure", 1],
] as const)
  test(`proof CLI classifies ${mode} on a containing release`, async (t) => {
    const server = await fixture(t, mode);
    await assert.rejects(
      exec(process.execPath, [
        "scripts/prove-vendor-meetings.ts",
        "--origin",
        server.origin,
        "--expected-commit",
        commit,
        "--fixture",
        "--timeout-ms",
        "10000",
      ]),
      (error) => {
        assert.ok(error && typeof error === "object" && "code" in error && "stdout" in error);
        t.diagnostic(JSON.stringify({ mode, code: error.code, stdout: error.stdout }));
        assert.equal(error.code, expectedExit);
        assert.match(String(error.stdout), mode === "research-429" ? /Too many requests|429/ : /bogus/);
        return true;
      },
    );
  });
