import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import vm from "node:vm";
import { build, transform } from "esbuild";
import type { Browser, ConnectOverCDPOptions, LaunchOptions, Page } from "playwright";
import { chromium as rawChromium } from "playwright";
import { z } from "zod";
import { buildArtifact } from "../scripts/artifact.ts";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { loadFixtureAssets } from "../scripts/fixture-assets.ts";
import type { Descriptor } from "../scripts/fixture-http.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { prove } from "../scripts/prove-historical-close-window.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { uiAssets } from "../scripts/ui-bundle.ts";
import { ownedCdpFixture } from "./owned-cdp-fixture.ts";
import { commandError } from "./proof-cli-result.ts";
import { required } from "./test-values.ts";

const exec = promisify(execFile);
const assets = await uiAssets((path) => readFile(path));
const runner = fileURLToPath(new URL("../scripts/prove-historical-close-window.ts", import.meta.url));
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
test("recordings use pinned registered producer and exact production parser", async () => {
  const fixture = new URL("./fixtures/historical-close-window/", import.meta.url);
  const pinned = (await readFile(new URL("producer.txt", fixture), "utf8")).split("\nAPP PARSER\n");
  const provenance = JSON.parse(await readFile(new URL("provenance.json", fixture), "utf8"));
  const source = await readFile(new URL("../src/ui/ideal-client-profile.tsx", import.meta.url), "utf8");
  assert.equal(pinned[1], source.split("export function mount")[0]);
  assert.equal(sha(required(pinned[0])), provenance.producer_sha256);
  assert.equal(sha(required(pinned[1])), provenance.parser_sha256);
  const parser = await transform(required(pinned[1]).replace(/^import .*\n/gm, "") + "\nparse;", { loader: "ts" });
  const parse = vm.runInNewContext(parser.code);
  const producer = await transform("const tools={" + pinned[0] + '}; tools["ideal-client-profile"].handler;', {
    loader: "ts",
  });
  const handler = vm.runInNewContext(producer.code, { marketFilters: {} });
  const recordingBytes = await readFile(new URL("recordings.json", fixture));
  assert.equal(sha(recordingBytes), provenance.recordings_sha256);
  const recordings = z.record(z.string(), z.unknown()).parse(JSON.parse(recordingBytes.toString("utf8")));
  const profile = z.looseObject({
    schema_version: z.string(),
    coverage: z.string(),
    profiles: z.array(z.looseObject({ hypothesis: z.unknown() })),
  });
  for (const recording of Object.values(recordings)) {
    const payload = profile.parse(recording);
    assert.equal(payload.schema_version, "ideal-client-profile.v1");
    assert.equal(payload.coverage, "recorded_closed_won_only");
    assert.ok(payload.profiles.length <= 1000);
    parse(recording);
    const rows = payload.profiles.map(({ hypothesis, ...row }) => row);
    const observed = await handler({ query: async () => ({ rows }) }, null, {});
    assert.equal(JSON.stringify(observed), JSON.stringify(recording));
  }
});

async function fixture(t: TestContext, mode = "equal") {
  const history = temporaryDirectory("close-window-history-", t);
  const git = async (...args: string[]) => (await exec("git", args, { cwd: history })).stdout.trim();
  await git("init");
  const commit = async (name: string) => {
    await writeFile(join(history, "revision"), name);
    await git("add", "revision");
    await git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      name,
    );
    return git("rev-parse", "HEAD");
  };
  const older = await commit("older"),
    expected = await commit("expected"),
    descendant = await commit("descendant");
  await git("checkout", "--orphan", "unrelated");
  const unrelated = await commit("unrelated");
  const releases: Record<string, string> = { older, descendant, unrelated, unknown: "f".repeat(40) };
  const released = releases[mode] || expected;
  const recorded = JSON.parse(
    await readFile(new URL("./fixtures/historical-close-window/recordings.json", import.meta.url), "utf8"),
  );
  if (mode === "padded-label") recorded.full.profiles[0].evidence[0].deal_name = "  Dental lease 1  ";
  const snapshot = new Map<string, Descriptor>([
    ...(await appAssetSnapshot()),
    ...[...assets].map(([path, body]): [string, Descriptor] => ["/" + path, { body, contentType: "text/javascript" }]),
  ]);
  if (mode === "assertion")
    snapshot.set("/js/ui-ideal-client-profile.generated.js", {
      body: required(assets.get("js/ui-ideal-client-profile.generated.js"))
        .toString()
        .replaceAll("Full-history wins", "Wrong heading"),
      contentType: "text/javascript",
    });
  const mutations: Record<string, [string, string]> = {
    "date-text": ["{entry.closed_on}</time>", "1{entry.closed_on}</time>"],
    "date-value": ["dateTime={entry.closed_on}", `dateTime={\`1\${entry.closed_on}\`}`],
    "deal-label": ['{entry.deal_name || "Won deal"}', '1{entry.deal_name || "Won deal"}'],
  };
  const mutation = mutations[mode];
  if (mutation) {
    const source = await readFile(new URL("../src/ui/ideal-client-profile.tsx", import.meta.url), "utf8");
    const [before, after] = mutation;
    assert.ok(source.includes(before));
    const output = await build({
      stdin: {
        contents: source.replace(before, after),
        loader: "tsx",
        resolveDir: fileURLToPath(new URL("../src/ui", import.meta.url)),
      },
      bundle: true,
      write: false,
      format: "esm",
      jsx: "automatic",
    });
    snapshot.set("/js/ui-ideal-client-profile.generated.js", {
      body: required(output.outputFiles[0]).contents,
      contentType: "text/javascript",
    });
  }
  const routes = new Map<string, Descriptor>([
    [
      "/",
      {
        contentType: "text/html",
        body: `<!doctype html><title>Natural fixture</title><main></main><script type="module">
    import { mountIdealClientProfile } from '/js/ui-ideal-client-profile.generated.js';
    mountIdealClientProfile(document.querySelector('main'),{ async getIdealClientProfile(){
      const response=await fetch('/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'ideal-client-profile',arguments:{}}})});
      return JSON.parse((await response.json()).result.content[0].text);
    }});
  </script>`,
      },
    ],
  ]);
  if (mode === "charts-route" || mode === "old-route") {
    const root = temporaryDirectory("close-window-charts-", t);
    const { manifest } = await buildArtifact({ root: process.cwd(), outDir: root });
    const built = await loadFixtureAssets({
      root: join(root, "site"),
      manifest: new Map(manifest.files.map((row) => ["/" + row.path, row.path])),
    });
    for (const [path, asset] of built) snapshot.set(path, asset);
    routes.clear();
    if (mode === "old-route") {
      routes.set("/", { status: 302, headers: { location: "/leads" } });
      // The real Leads page reads on mount, racing the proof's teardown into an unapproved-call exit.
      routes.set("/leads", { contentType: "text/html", body: "<!doctype html><title>Old Leads</title>" });
    }
  }
  const session = {
    actor: { slug: "joe", display: "Synthetic reviewer" },
    csrf_token: "synthetic-only-not-a-credential",
    reauth_required: false,
    reauth_url: "/auth/reauth?return_to=/",
    challenge_ttl_seconds: 60,
  };
  const server = await startWorkerFixture({
    assets: snapshot,
    routes,
    env: {
      GIT_SHA: released,
      APP_ENV: "production",
      PARTNER_APP: {
        fetch: async (request) => {
          assert.equal(request.method, "GET");
          const path = new URL(request.url).pathname;
          if (path === "/auth/session") return Response.json(session);
          if (path === "/api/engine/client-fit")
            return Response.json(mode === "empty" ? recorded.empty : recorded.full);
          if (path === "/api/engine/deals") return Response.json({ deals: [] });
          return Response.json({ error: "not_found" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  return { origin: server.origin, expected: mode === "unknown-expected" ? "e".repeat(40) : expected, history };
}
async function cli(t: TestContext, mode?: string, extra: string[] = []) {
  const f = await fixture(t, mode);
  try {
    const result = await exec(
      process.execPath,
      [runner, "--origin", f.origin, "--expected-commit", f.expected, "--timeout-ms", "15000", ...extra],
      { cwd: f.history, timeout: 25000 },
    );
    return { code: 0, receipt: JSON.parse(result.stdout) };
  } catch (failure) {
    const error = commandError(failure);
    return { code: error.code, receipt: JSON.parse(error.stdout) };
  }
}
for (const mode of ["equal", "descendant"])
  test(`CLI containing ${mode} release passes one-day fixture`, async (t) => {
    const result = await cli(t, mode, ["--fixture"]);
    assert.equal(result.code, 0, JSON.stringify(result));
    assert.equal(required(result.receipt.observation).evidence, 1);
  });
for (const mode of ["older", "unrelated", "unknown", "unknown-expected"])
  test(`CLI ${mode} release is insufficient evidence`, async (t) => {
    const result = await cli(t, mode, ["--fixture"]);
    assert.equal(result.code, 78, JSON.stringify(result));
  });
test("containing release with unreachable CDP exits 78", async (t) => {
  const result = await cli(t, "equal", ["--cdp-url", "http://127.0.0.1:1"]);
  assert.equal(result.code, 78, JSON.stringify(result));
});
test("containing release without signed-in session exits 78", async (t) => {
  assert.equal((await cli(t, "equal")).code, 78);
});
for (const mode of ["late launch", "stalled evaluation"])
  test(`deadline cleans owned browser after ${mode}`, async (t) => {
    const f = await fixture(t);
    const ready = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>(),
      closed = Promise.withResolvers<void>();
    let alive = 0;
    const engine = {
      async launch() {
        if (mode === "late launch") {
          ready.resolve();
          await release.promise;
        }
        alive++;
        return {
          close: async () => {
            alive = 0;
            closed.resolve();
          },
          newPage: async () => ({
            route: async () => {},
            goto: () => {
              ready.resolve();
              return new Promise(() => {});
            },
          }),
        };
      },
    };
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const expired = assert.rejects(
      prove({ origin: f.origin, expectedCommit: f.expected, timeoutMs: 5000, fixture: true, engine }),
      { exitCode: 78 },
    );
    await ready.promise;
    t.mock.timers.tick(5000);
    await expired;
    release.resolve();
    await closed.promise;
    assert.equal(alive, 0);
  });
test("containing release assertion failure exits 1 through CLI", async (t) => {
  const result = await cli(t, "assertion", ["--fixture"]);
  assert.equal(result.code, 1, JSON.stringify(result));
});
for (const mode of ["late launch", "stalled evaluation"])
  test(`real browser is disconnected after proof ${mode}`, async (t) => {
    const f = await fixture(t);
    const ready = Promise.withResolvers<{ owned: Browser; disconnected: Promise<void> }>(),
      release = Promise.withResolvers<void>();
    const engine = {
      async launch(options: LaunchOptions) {
        const owned = await rawChromium.launch({
          ...options,
          timeout: 10000,
          args: [...CHROMIUM_SAFETY_ARGS, ...(options.args || [])],
        });
        const disconnected = new Promise<void>((resolve) => owned.once("disconnected", () => resolve()));
        t.after(() => owned.close());
        if (mode === "late launch") {
          ready.resolve({ owned, disconnected });
          await release.promise;
        } else {
          const newPage = owned.newPage.bind(owned);
          owned.newPage = async () => {
            const page = await newPage();
            page.goto = () => {
              ready.resolve({ owned, disconnected });
              return new Promise(() => {});
            };
            return page;
          };
        }
        return owned;
      },
    };
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const expired = assert.rejects(
      prove({ origin: f.origin, expectedCommit: f.expected, timeoutMs: 10000, fixture: true, engine }),
      { exitCode: 78 },
    );
    const { owned, disconnected } = await ready.promise;
    t.mock.timers.tick(10000);
    await expired;
    release.resolve();
    await disconnected;
    assert.equal(owned.isConnected(), false);
  });

test("signed-in natural fixture passes normalized deal labels while borrowed browser survives", async (t) => {
  const f = await fixture(t, "padded-label");

  const borrowedFixture = await ownedCdpFixture();
  t.after(() => borrowedFixture.close());
  const borrowed = borrowedFixture.browser;
  t.after(() => borrowed.close());
  const context = await borrowed.newContext();
  const keeper = context.pages()[0] || (await context.newPage());
  const result = await prove({
    origin: f.origin,
    expectedCommit: f.expected,
    cdpUrl: borrowedFixture.endpoint,
    timeoutMs: 15000,
  });
  assert.equal(result.status, "passed");
  assert.equal(borrowed.isConnected(), true);
  assert.equal(keeper.isClosed(), false);
  const empty = await fixture(t, "empty");
  await assert.rejects(
    prove({ origin: empty.origin, expectedCommit: empty.expected, cdpUrl: borrowedFixture.endpoint, timeoutMs: 1200 }),
    { exitCode: 78 },
  );
  assert.equal(borrowed.isConnected(), true);
  assert.equal(keeper.isClosed(), false);
});

for (const mode of ["date-text", "date-value", "deal-label"])
  test(`CLI refuses near-miss evidence ${mode}`, async (t) => {
    const result = await cli(t, mode, ["--fixture"]);
    assert.equal(result.code, 1, JSON.stringify(result));
    assert.equal(result.receipt.status, "assertion_failure");
  });

for (const mode of ["connect", "newPage"])
  test(`rejected CDP ${mode} acquisition is insufficient evidence`, async (t) => {
    const f = await fixture(t);
    let disconnected = false;
    const engine = {
      async connectOverCDP() {
        if (mode === "connect") throw Error("Connection rejected");
        return {
          contexts: () => [
            {
              newPage: async () => {
                throw Error("Page rejected");
              },
            },
          ],
          close: async () => {
            disconnected = true;
          },
        };
      },
    };
    await assert.rejects(
      prove({ origin: f.origin, expectedCommit: f.expected, cdpUrl: "http://127.0.0.1:1", engine }),
      { exitCode: 78 },
    );
    assert.equal(disconnected, mode === "newPage");
  });

test("late borrowed CDP page closes before disconnect, preserving existing tabs", async (t) => {
  const f = await fixture(t);

  const borrowedFixture = await ownedCdpFixture();
  t.after(() => borrowedFixture.close());
  const borrowed = borrowedFixture.browser;
  const endpoint = borrowedFixture.endpoint;
  t.after(() => borrowed.close());
  const keeper = borrowedFixture.page;
  await keeper.setContent("<title>Existing signed-in tab</title>");
  const before = await rawChromium.connectOverCDP(endpoint);
  const count = required(before.contexts()[0]).pages().length;
  await before.close();
  const ready = Promise.withResolvers<Page>(),
    release = Promise.withResolvers<void>();
  const engine = {
    async connectOverCDP(endpoint: string, options: ConnectOverCDPOptions) {
      const connection = await rawChromium.connectOverCDP(endpoint, options);
      const context = required(connection.contexts()[0]),
        newPage = context.newPage.bind(context);
      context.newPage = async () => {
        const page = await newPage();
        ready.resolve(page);
        await release.promise;
        return page;
      };
      return connection;
    },
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const expired = assert.rejects(
    prove({ origin: f.origin, expectedCommit: f.expected, cdpUrl: endpoint, timeoutMs: 5000, engine }),
    { exitCode: 78 },
  );
  const latePage = await ready.promise;
  t.mock.timers.tick(5000);
  release.resolve();
  await expired;
  t.mock.timers.reset();
  assert.equal(latePage.isClosed(), true);
  const fresh = await rawChromium.connectOverCDP(endpoint);
  try {
    assert.equal(
      required(fresh.contexts()[0]).pages().length,
      count,
      "no proof-owned tab survives through fresh CDP connection",
    );
    assert.equal(await required(required(fresh.contexts()[0]).pages()[0]).title(), "Existing signed-in tab");
  } finally {
    await fresh.close();
  }
  assert.equal(borrowed.isConnected(), true);
  assert.equal(keeper.isClosed(), false);
});

for (const mode of ["charts-route", "old-route"])
  test(`CLI verifies real charts wiring against ${mode}`, async (t) => {
    const f = await fixture(t, mode);

    const browserFixture = await ownedCdpFixture();
    t.after(() => browserFixture.close());
    const browser = browserFixture.browser;
    const endpoint = browserFixture.endpoint;
    t.after(() => browser.close());
    const setup = await rawChromium.connectOverCDP(endpoint);
    t.after(() => setup.close());
    const context = required(setup.contexts()[0]);
    await context.addInitScript(() => {
      const url = new URL(location.href);
      url.searchParams.set("mode", "live");
      history.replaceState(null, "", url);
    });
    const receiptSchema = z.looseObject({
      status: z.string(),
      observation: z.looseObject({ evidence: z.number() }).optional(),
    });
    let result: { code: unknown; receipt: z.infer<typeof receiptSchema> };
    try {
      const output = await exec(
        process.execPath,
        [runner, "--origin", f.origin, "--expected-commit", f.expected, "--cdp-url", endpoint, "--timeout-ms", "15000"],
        { cwd: f.history, timeout: 25000 },
      );
      result = { code: 0, receipt: receiptSchema.parse(JSON.parse(output.stdout)) };
    } catch (failure) {
      const error = commandError(failure);
      result = { code: error.code, receipt: receiptSchema.parse(JSON.parse(error.stdout)) };
    }
    assert.equal(result.code, mode === "charts-route" ? 0 : 1, JSON.stringify(result));
    assert.equal(result.receipt.status, mode === "charts-route" ? "passed" : "assertion_failure");
    if (mode === "charts-route") assert.equal(required(result.receipt.observation).evidence, 1);
  });

for (const mode of ["extra read", "write", "retired tool", "cleanup write", "cleanup retired tool"])
  test(`Engine proof CLI ${mode}`, async (t) => {
    const f = await fixture(t, "equal");
    const scratch = temporaryDirectory("proof-read-cli-", t);
    const preload = join(scratch, "preload.mjs");
    const marker = join(scratch, "forwarded");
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
      "scripts/prove-historical-close-window.ts",
      "--origin",
      f.origin,
      "--expected-commit",
      f.expected,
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
