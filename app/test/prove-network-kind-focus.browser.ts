import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import type { Descriptor } from "../scripts/fixture-http.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { chromium } from "../scripts/proof-browser.ts";
import { prove } from "../scripts/prove-network-kind-focus.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { validNetwork } from "../src/ui/js/relationship-network-model.ts";
import { ownedCdpFixture } from "./owned-cdp-fixture.ts";
import { commandError } from "./proof-cli-result.ts";
import { required } from "./test-values.ts";
import { unreachableCdpEndpoint } from "./unreachable-cdp-fixture.ts";

const recording = JSON.parse(
  await readFile(new URL("./fixtures/network-kind-focus/recordings.json", import.meta.url), "utf8"),
);
assert.ok(validNetwork(recording));
const assets = await appAssetSnapshot();
async function fixture(t: TestContext, mode: string) {
  const history = temporaryDirectory("research-kind-history-", t);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: history, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init");
  const commit = async (text: string) => {
    await writeFile(resolve(history, "revision"), text);
    git("add", "revision");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      text,
    );
    return git("rev-parse", "HEAD");
  };
  const older = await commit("older"),
    expectedCommit = await commit("expected"),
    descendant = await commit("descendant");
  git("checkout", "--orphan", "unrelated");
  const unrelated = await commit("unrelated");
  const releases: Record<string, string> = { older, descendant, unrelated, unknown: "f".repeat(40) };
  const released = releases[mode] || expectedCommit;
  const snapshot = new Map<string, Descriptor>(
    [...assets].map(([path, value]) => [
      path,
      {
        ...value,
        body:
          mode === "failure" && path === "/js/ui-relationship-network.generated.js"
            ? value.body
                .toString()
                .replace(/(networkSummary"\)\.textContent=)\w+\(\w+\.nodes\.length\)/, '$1"12 records"')
            : value.body,
      },
    ]),
  );
  const server = await startWorkerFixture({
    assets: snapshot,
    env: {
      APP_ENV: "production",
      GIT_SHA: released,
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        fetch: async (request) => {
          const url = new URL(request.url);
          if (url.pathname === "/api/engine/relationships")
            return Response.json({
              ...recording,
              observed_at: new Date().toISOString(),
              valid_until: new Date(Date.now() + 120000).toISOString(),
            });
          if (url.pathname === "/auth/session")
            return Response.json({ actor: { slug: "example-partner" }, csrf_token: "synthetic-test-token" });
          return Response.json({ error: "not_found" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  return { origin: server.origin, expectedCommit, ancestryCwd: history };
}
for (const mode of ["equal", "descendant", "older", "unrelated", "unknown", "failure", "session"])
  test(`proof ${mode}`, async (t) => {
    const options = await fixture(t, mode);
    if (["older", "unrelated", "unknown", "session"].includes(mode)) {
      await assert.rejects(prove(options), { exitCode: 78 });
      return;
    }
    if (mode === "equal" || mode === "failure") {
      const browserFixture = await ownedCdpFixture();
      t.after(() => browserFixture.close());
      const browser = browserFixture.browser;
      t.after(() => browser.close());
      const args = [
        "scripts/prove-network-kind-focus.ts",
        "--origin",
        options.origin,
        "--expected-commit",
        options.expectedCommit,
        "--cdp-url",
        browserFixture.endpoint,
      ];
      if (mode === "failure")
        await assert.rejects(promisify(execFile)(process.execPath, args), (error) => {
          const { code, stdout } = commandError(error);
          assert.equal(code, 1);
          assert.match(stdout, /exact count/);
          return true;
        });
      else assert.equal(JSON.parse((await promisify(execFile)(process.execPath, args)).stdout).status, "passed");
      assert.ok(browser.isConnected(), "proof disconnect preserves acquired test browser");
      assert.equal((await browser.newContext()).pages().length, 0);
      return;
    }
    const browser = await chromium.launch();
    t.after(() => browser.close());
    await browser.newContext();
    const engine = { connectOverCDP: async () => browser };
    assert.equal((await prove({ ...options, engine, cdpUrl: "fixture" })).status, "passed");
  });

test("proof rejects reset when it restores every List record in the wrong order", async (t) => {
  const options = await fixture(t, "equal");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.addInitScript(() => {
    document.addEventListener("click", (event) => {
      if (!(event.target instanceof Element) || !event.target.closest("#networkReset")) return;
      const directory = document.querySelector("#networkNodes");
      if (!directory) throw Error("Network directory missing from fixture");
      directory.append(...Array.from(directory.children).reverse());
    });
  });
  const engine = { connectOverCDP: async () => browser };
  await assert.rejects(
    prove({ ...options, engine, cdpUrl: "fixture" }),
    /reset restores the exact initial connected-first List/,
  );
});

for (const mode of ["late connection", "stalled evaluation"])
  test(`proof deadline cleans ${mode}`, async (t) => {
    const options = await fixture(t, "equal");
    let closed = 0,
      pageClosed = 0;
    const ready = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const page = {
      on() {},
      setDefaultTimeout() {},
      route: async () => {},
      goto: async () => {},
      evaluate: () => {
        ready.resolve();
        return new Promise(() => {});
      },
      close: async () => pageClosed++,
    };
    const connection = { contexts: () => [{ newPage: async () => page }], close: async () => closed++ };
    const engine = {
      connectOverCDP: async () => {
        if (mode === "late connection") {
          ready.resolve();
          await release.promise;
        }
        return connection;
      },
    };
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const expired = assert.rejects(prove({ ...options, engine, cdpUrl: "fixture", timeoutMs: 5000 }), { exitCode: 78 });
    await ready.promise;
    t.mock.timers.tick(5000);
    release.resolve();
    await expired;
    assert.equal(closed, 1);
    assert.equal(pageClosed, mode === "late connection" ? 0 : 1);
  });

async function borrowedBrowser(t: TestContext) {
  const browserFixture = await ownedCdpFixture();
  t.after(() => browserFixture.close());
  const browser = browserFixture.browser;
  t.after(() => browser.close());
  const cdpUrl = browserFixture.endpoint;
  const { chromium: cdp } = await import("playwright");
  const connection = await cdp.connectOverCDP(cdpUrl);
  t.after(() => connection.close());
  return { browser, connection, cdp, cdpUrl };
}

test("proof CLI returns 78 when the context retires during page acquisition", async (t) => {
  const options = await fixture(t, "equal");
  const { browser, cdpUrl } = await borrowedBrowser(t);
  const scratch = temporaryDirectory("research-kind-retired-context-", t);
  const preload = resolve(scratch, "retire.mjs");
  const playwrightUrl = import.meta.resolve("playwright");
  await writeFile(
    preload,
    `
    import { chromium } from ${JSON.stringify(playwrightUrl)};
    const connect = chromium.connectOverCDP.bind(chromium);
    chromium.connectOverCDP = async (...args) => {
      const connection = await connect(...args);
      const context = connection.contexts()[0];
      const newPage = context.newPage.bind(context);
      context.newPage = async () => {
        await connection.close();
        return newPage();
      };
      return connection;
    };
  `,
  );
  await assert.rejects(
    promisify(execFile)(process.execPath, [
      "--import",
      preload,
      "scripts/prove-network-kind-focus.ts",
      "--origin",
      options.origin,
      "--expected-commit",
      options.expectedCommit,
      "--cdp-url",
      cdpUrl,
    ]),
    (failure) => {
      const error = commandError(failure);
      assert.equal(error.code, 78);
      assert.equal(JSON.parse(error.stdout).status, "insufficient_evidence");
      return true;
    },
  );
  assert.ok(browser.isConnected(), "borrowed browser remains connected");
});

test("proof deadline closes a late CDP page before disconnecting and preserves existing tabs", async (t) => {
  const options = await fixture(t, "equal");
  const { browser, connection, cdp, cdpUrl } = await borrowedBrowser(t);
  const context = required(connection.contexts()[0]);
  const existing = context.pages()[0] || (await context.newPage());
  await existing.goto("about:blank#existing");
  const newPage = context.newPage.bind(context);
  const ready = Promise.withResolvers<Page>(),
    release = Promise.withResolvers<void>();
  context.newPage = () =>
    newPage().then(async (page) => {
      ready.resolve(page);
      await release.promise;
      return page;
    });
  const engine = { connectOverCDP: async () => connection };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const expired = assert.rejects(prove({ ...options, engine, cdpUrl, timeoutMs: 5000 }), { exitCode: 78 });
  const latePage = await ready.promise;
  t.mock.timers.tick(5000);
  release.resolve();
  await expired;
  t.mock.timers.reset();
  assert.equal(latePage.isClosed(), true);
  const fresh = await cdp.connectOverCDP(cdpUrl);
  try {
    const pages = required(fresh.contexts()[0]).pages();
    assert.equal(pages.length, 1, "only the existing tab remains");
    assert.equal(required(pages[0]).url(), "about:blank#existing");
    assert.ok(browser.isConnected(), "borrowed browser remains connected");
  } finally {
    await fresh.close();
  }
});

test("proof CLI rejects a leading-digit near-miss count", async (t) => {
  const options = await fixture(t, "equal");
  const { cdpUrl } = await borrowedBrowser(t);
  const scratch = temporaryDirectory("network-kind-near-miss-", t);
  const preload = resolve(scratch, "corrupt-display.mjs");
  await writeFile(
    preload,
    `
    import { chromium } from ${JSON.stringify(import.meta.resolve("playwright"))};
    const connect = chromium.connectOverCDP.bind(chromium);
    chromium.connectOverCDP = async (...args) => {
      const connection = await connect(...args);
      await connection.contexts()[0].addInitScript(() => {
        new MutationObserver(() => {
          const element = document.querySelector('#networkSummary');
          if (element && element.textContent === '2 records') element.textContent = '12 records';
        }).observe(document, { childList: true, subtree: true });
      });
      return connection;
    };
  `,
  );
  await assert.rejects(
    promisify(execFile)(process.execPath, [
      "--import",
      preload,
      "scripts/prove-network-kind-focus.ts",
      "--origin",
      options.origin,
      "--expected-commit",
      options.expectedCommit,
      "--cdp-url",
      cdpUrl,
    ]),
    { code: 1 },
  );
});

for (const acquisition of ["unreachable", "connection rejection", "page rejection"])
  test(`proof CLI returns 78 for ${acquisition}`, async (t) => {
    const options = await fixture(t, "equal");
    const scratch = temporaryDirectory("research-kind-acquisition-", t);
    const preload = resolve(scratch, "reject-acquisition.mjs");
    await writeFile(
      preload,
      `
    import { chromium } from ${JSON.stringify(import.meta.resolve("playwright"))};
    ${
      acquisition === "unreachable"
        ? ""
        : `chromium.connectOverCDP = async () => {
      ${acquisition === "connection rejection" ? "throw Error('retired connection');" : "return { contexts: () => [{ newPage: async () => { throw Error('retired page'); } }], close: async () => {} };"}
    };`
    }
  `,
    );
    const cdpUrl = await unreachableCdpEndpoint();
    await assert.rejects(
      promisify(execFile)(process.execPath, [
        "--import",
        preload,
        "scripts/prove-network-kind-focus.ts",
        "--origin",
        options.origin,
        "--expected-commit",
        options.expectedCommit,
        "--cdp-url",
        cdpUrl,
      ]),
      (failure) => {
        const error = commandError(failure);
        assert.equal(error.code, 78);
        assert.equal(JSON.parse(error.stdout).status, "insufficient_evidence");
        return true;
      },
    );
  });

for (const mode of ["extra read", "write", "retired tool", "cleanup write", "cleanup retired tool"])
  test(`Engine proof CLI ${mode}`, async (t) => {
    const f = await fixture(t, "equal");
    const scratch = temporaryDirectory("proof-read-cli-", t);
    const preload = resolve(scratch, "preload.mjs");
    const marker = resolve(scratch, "forwarded");
    const request = mode.endsWith("write")
      ? { path: "/api/engine/leads/selection", method: "POST", body: "{}" }
      : mode.endsWith("tool")
        ? {
            path: "/mcp",
            method: "POST",
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 90,
              method: "tools/call",
              params: { name: "list-verbs", arguments: { names_only: true } },
            }),
          }
        : { path: "/api/engine/leads/counts?proof=1", method: "GET" };
    await writeFile(
      preload,
      `
    import { chromium } from ${JSON.stringify(import.meta.resolve("playwright"))};
    import { appendFile } from 'node:fs/promises';
    const probe = ${JSON.stringify(request)};
    const send = ({path,method,body}) => fetch(path, {method,body,headers:{'content-type':'application/json'}}).catch(() => {});
    const connect = chromium.connectOverCDP.bind(chromium);
    chromium.connectOverCDP = async (...args) => {
      const connection = await connect(...args), context = connection.contexts()[0];
      await context.route('**' + probe.path, async route => {
        if (route.request().method() !== probe.method || (route.request().postData() || undefined) !== probe.body)
          return route.fallback();
        await appendFile(${JSON.stringify(marker)}, probe.path);
        return route.fulfill({json:{}});
      });
      if (${JSON.stringify(mode.startsWith("cleanup"))}) {
        const newPage = context.newPage.bind(context);
        context.newPage = async (...args) => {
          const page = await newPage(...args), close = page.close.bind(page);
          page.close = async (...options) => {
            await page.evaluate(send, probe).catch(() => {});
            return close(...options);
          };
          return page;
        };
      } else {
        await context.addInitScript(({path,method,body}) => {
          document.addEventListener('DOMContentLoaded', () => {
            void fetch(path, {method,body,headers:{'content-type':'application/json'}}).catch(() => {});
          });
        }, probe);
      }
      return connection;
    };
  `,
    );

    const browserFixture = await ownedCdpFixture();
    t.after(() => browserFixture.close());
    const browser = browserFixture.browser;
    t.after(() => browser.close());
    const cliArgs = [
      "--import",
      preload,
      "scripts/prove-network-kind-focus.ts",
      "--origin",
      f.origin,
      "--expected-commit",
      f.expectedCommit,
      "--cdp-url",
      browserFixture.endpoint,
    ];
    const execution = promisify(execFile)(process.execPath, cliArgs);
    if (mode === "extra read") {
      assert.equal(JSON.parse((await execution).stdout).status, "passed");
      assert.equal(await readFile(marker, "utf8"), request.path);
    } else {
      await assert.rejects(execution, (failure) => {
        const error = commandError(failure);
        assert.equal(error.code, mode.endsWith("write") ? 1 : 78, error.stdout);
        assert.equal(
          JSON.parse(error.stdout).error,
          mode.endsWith("write") ? "no writes: non-MCP request" : "Unapproved MCP call: list-verbs",
        );
        return true;
      });
      await assert.rejects(readFile(marker), { code: "ENOENT" });
    }
    assert.ok(browser.isConnected());
  });
