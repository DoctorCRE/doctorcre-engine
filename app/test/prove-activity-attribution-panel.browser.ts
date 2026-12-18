import assert from "node:assert/strict";
import test from "node:test";
import type { Browser, LaunchOptions } from "playwright";
import { z } from "zod";
import { type startFixture, startWorkerFixture } from "../scripts/fixture-http.ts";
import { ownedCdpFixture } from "./owned-cdp-fixture.ts";
import { proofAssetSnapshot } from "./proof-asset-snapshot.ts";
import { required } from "./test-values.ts";

const assets = await proofAssetSnapshot();

import { prove } from "../scripts/prove-activity-attribution-panel.ts";

const receiptSchema = z.looseObject({
  status: z.string(),
  natural: z.looseObject({ attribution: z.string(), credited_activity_count: z.number() }).optional(),
});
const expected = "a".repeat(40),
  descendant = "b".repeat(40);
function setup(overrides: Partial<Parameters<typeof prove>[0]> = {}) {
  let alive = 0,
    closed = 0;
  const browser = {
    newPage: async () => ({}),
    close: async () => {
      alive = 0;
      closed++;
    },
  };
  const engine = {
    launch: async () => {
      alive++;
      return browser;
    },
  };
  return {
    options: {
      origin: "http://localhost",
      expectedCommit: expected,
      timeoutMs: 1000,
      engine,
      readRelease: async () => ({ source_commit: expected }),
      observe: async () => ({ assertions: ["synthetic natural observation"] }),
      ...overrides,
    },
    alive: () => alive,
    closed: () => closed,
  };
}
for (const relation of ["equal", "descendant", "older", "unrelated", "unknown"])
  test(`proof requires ${relation} release containment`, async () => {
    const s = setup({
      readRelease: async () => ({ source_commit: relation === "equal" ? expected : descendant }),
      contains: async (a) => {
        assert.equal(a, expected);
        if (!["equal", "descendant"].includes(relation)) throw Error("No ancestry evidence");
      },
    });
    const result = await prove(s.options);
    assert.equal(result.exitCode, ["equal", "descendant"].includes(relation) ? 0 : 78);
    assert.equal(s.alive(), 0);
  });
test("real release ancestry accepts equal and descendant and refuses older unrelated unknown", async (t) => {
  const { requireContainingRelease } = await import("../scripts/containing-release.ts");
  const { temporaryDirectory } = await import("../scripts/temp-directory.ts");
  const { writeFile } = await import("node:fs/promises");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const exec = promisify(execFile),
    root = temporaryDirectory("attribution-ancestry-", t);
  const git = async (...args: string[]) => (await exec("git", args, { cwd: root })).stdout.trim();
  await git("init", "-q");
  await git("config", "user.name", "Synthetic");
  await git("config", "user.email", "synthetic@example.invalid");
  const commit = async (label: string) => {
    await writeFile(root + "/fixture", label);
    await git("add", "fixture");
    await git("commit", "-qm", label);
    return git("rev-parse", "HEAD");
  };
  const older = await commit("older"),
    equal = await commit("equal"),
    descendant = await commit("descendant");
  await git("checkout", "--orphan", "unrelated");
  const unrelated = await commit("unrelated");
  for (const [name, source, code] of [
    ["equal", equal, 0],
    ["descendant", descendant, 0],
    ["older", older, 78],
    ["unrelated", unrelated, 78],
    ["unknown", "f".repeat(40), 78],
  ] as const) {
    const s = setup({
      expectedCommit: equal,
      readRelease: async () => ({ source_commit: source }),
      contains: (a, b, options) => requireContainingRelease(a, b, { ...options, cwd: root }),
    });
    assert.equal((await prove(s.options)).exitCode, code, name);
    assert.equal(s.alive(), 0);
  }
});
test("containing release assertion failure exits 1 and closes acquired browser", async () => {
  const s = setup({
    contains: async () => {},
    observe: async () => {
      throw Error("synthetic incorrect credit");
    },
  });
  const result = await prove(s.options);
  assert.equal(result.exitCode, 1);
  assert.equal(s.alive(), 0);
});
test("missing session and missing subject are insufficient evidence", async () => {
  for (const reason of ["No session", "No activity"]) {
    const s = setup({
      contains: async () => {},
      observe: async () => {
        throw Object.assign(Error(reason), { exitCode: 78 });
      },
    });
    assert.equal((await prove(s.options)).exitCode, 78);
    assert.equal(s.alive(), 0);
  }
});
test("release change refuses a previously containing proof", async () => {
  let calls = 0;
  const s = setup({
    contains: async () => {},
    readRelease: async () => ({ source_commit: ++calls === 1 ? expected : descendant }),
  });
  assert.equal((await prove(s.options)).exitCode, 78);
  assert.equal(s.alive(), 0);
});
test("stalled evaluation exits 78 with no surviving acquired browser", async () => {
  const s = setup({ contains: async () => {}, timeoutMs: 25, observe: () => new Promise(() => {}) });
  assert.equal((await prove(s.options)).exitCode, 78);
  assert.equal(s.alive(), 0);
  assert.ok(s.closed() >= 1);
});
test("late launch exits 78 and closes the late acquired browser", async () => {
  let alive = 0;
  const { promise: pending, resolve: release } = Promise.withResolvers<{ close(): Promise<void> }>();
  const s = setup({ contains: async () => {}, timeoutMs: 25, engine: { launch: () => pending } });
  const result = await prove(s.options);
  assert.equal(result.exitCode, 78);
  const closed = Promise.withResolvers<void>();
  alive++;
  release({
    close: async () => {
      alive--;
      closed.resolve();
    },
  });
  await closed.promise;
  assert.equal(alive, 0);
});
test("release read shares the total deadline", async () => {
  const s = setup({ timeoutMs: 25, readRelease: () => new Promise(() => {}) });
  assert.equal((await prove(s.options)).exitCode, 78);
  assert.equal(s.alive(), 0);
});
test("actual stalled browser evaluation is closed at the total deadline", async () => {
  const { chromium } = await import("../scripts/proof-browser.ts");
  let acquired: Browser | undefined;
  const s = setup({
    timeoutMs: 3000,
    contains: async () => {},
    engine: { launch: async (options: LaunchOptions) => (acquired = await chromium.launch(options)) },
    observe: (page) => page.evaluate(() => new Promise(() => {})),
  });
  assert.equal((await prove(s.options)).exitCode, 78);
  assert.ok(acquired);
  assert.equal(acquired.isConnected(), false);
});
test("actual late browser acquisition closes after deadline without leaving its process alive", async () => {
  const { chromium } = await import("../scripts/proof-browser.ts");
  const acquired = await chromium.launch();
  const { promise: pending, resolve } = Promise.withResolvers<Browser>();
  try {
    const s = setup({ timeoutMs: 25, contains: async () => {}, engine: { launch: () => pending } });
    assert.equal((await prove(s.options)).exitCode, 78);
    const closed = new Promise((r) => acquired.once("disconnected", r));
    resolve(acquired);
    await closed;
    assert.equal(acquired.isConnected(), false);
  } finally {
    await acquired.close();
  }
});
test("real CLI fixture passes, detects incorrect credit and preserves the supplied browser", async (t) => {
  const { fileURLToPath } = await import("node:url");
  const { execFile } = await import("node:child_process");
  const root = fileURLToPath(new URL("../", import.meta.url));
  const commit = await new Promise<string>((yes, no) =>
    execFile("git", ["rev-parse", "HEAD"], { cwd: root }, (error, out) => (error ? no(error) : yes(out.trim()))),
  );
  const activityId = "11111111-1111-4111-8111-111111111111";
  const deal = { id: "22222222-2222-4222-8222-222222222222", name: "Synthetic <Practice> & Lease" };
  const credited = { kind: "credited", deal };
  const ambiguous = {
    kind: "ambiguous",
    candidates: [deal, { id: "33333333-3333-4333-8333-333333333333", name: "Demo Renewal" }],
  };
  let server: Awaited<ReturnType<typeof startFixture>> | undefined;
  const start = async (
    mutation?: readonly [string, string],
    response: typeof credited | typeof ambiguous | null = credited,
  ) => {
    await server?.close();
    server = await startWorkerFixture({
      assets,
      routes: new Map([
        [
          "/deals",
          {
            contentType: "text/html",
            body: `<!doctype html><div class="kanban-card" hidden><button class="card-open">Open synthetic deal</button></div><main hidden><form id="detailUpdateForm">Synthetic detail</form><div id="updates"></div></main><script type="module">
    import {renderDealUpdates,mountActivityAttribution} from '/js/ui-deal-timeline.generated.js';
    setTimeout(()=>document.querySelector('.kanban-card').hidden=false,100);
    const id=${JSON.stringify(activityId)};
    updates.innerHTML=renderDealUpdates({entries:[{id,kind:'note',summary:'Synthetic fixture activity',when:'2026-11-01T12:00:00Z'}],activities:[{id}]});
    mountActivityAttribution(updates,{engineSignIn:true});
    document.querySelector('.card-open').onclick=()=>document.querySelector('main').hidden=false;
    new MutationObserver(()=>{for(const p of updates.querySelectorAll('p,h4,a'))if(p.textContent===${JSON.stringify(mutation?.[0])})p.textContent=${JSON.stringify(mutation?.[1])};}).observe(updates,{subtree:true,childList:true,characterData:true});
   </script>`,
          },
        ],
      ]),
      env: {
        APP_ENV: "production",
        GIT_SHA: commit,
        PARTNER_APP: {
          fetch: async (request) => {
            assert.equal(request.method, "GET");
            assert.equal(new URL(request.url).pathname, `/api/engine/activities/${activityId}/deal-attribution`);
            return response ? Response.json(response) : Response.json({ error: "not_found" }, { status: 404 });
          },
        },
      },
    });
  };
  t.after(() => server?.close());
  await start();

  const browserFixture = await ownedCdpFixture();
  t.after(() => browserFixture.close());
  const browser = browserFixture.browser;
  t.after(() => browser.close());
  const existing = browserFixture.page;
  await existing.goto("about:blank");
  const run = () =>
    new Promise<{ code: number | string; receipt: z.infer<typeof receiptSchema> | null; stderr: string }>((resolve) =>
      execFile(
        process.execPath,
        [
          "scripts/prove-activity-attribution-panel.ts",
          "--origin",
          required(server).origin,
          "--expected-commit",
          commit,
          "--cdp-url",
          browserFixture.endpoint,
        ],
        { cwd: root, timeout: 35000 },
        (error, stdout, stderr) =>
          resolve({
            code: error?.code || 0,
            receipt: stdout.trim() ? receiptSchema.parse(JSON.parse(stdout.trim())) : null,
            stderr,
          }),
      ),
    );
  const passing = await run();
  assert.equal(passing.code, 0, JSON.stringify(passing));
  assert.equal(required(passing.receipt).status, "passed");
  assert.equal(browser.isConnected(), true);
  assert.equal(existing.isClosed(), false);
  for (const mutation of [
    ["1 credited activities", "0 credited activities"],
    ["1 credited activities", "11 credited activities"],
    ["Direct deal attribution", "Wrong direct deal attribution"],
    ["Synthetic <Practice> & Lease", "Synthetic <Practice> & Lease wrong"],
  ] as const) {
    await start(mutation);
    const failing = await run();
    assert.equal(failing.code, 1, JSON.stringify({ mutation, ...failing }));
    assert.equal(required(failing.receipt).status, "failed");
    assert.equal(browser.isConnected(), true);
    assert.equal(existing.isClosed(), false);
  }

  for (const [attribution, response] of [
    ["ambiguous", ambiguous],
    ["unknown", null],
  ] as const) {
    await start(undefined, response);
    const result = await run();
    assert.equal(result.code, 0, JSON.stringify({ attribution, ...result }));
    assert.equal(required(required(result.receipt).natural).attribution, attribution);
    assert.equal(required(required(result.receipt).natural).credited_activity_count, 0);
  }
  await start(
    [
      "Review candidates. These links receive no activity credit.",
      "Review candidates. These links receive no activity credit. Wrong.",
    ],
    ambiguous,
  );
  const wrongReview = await run();
  assert.equal(wrongReview.code, 1, JSON.stringify(wrongReview));
  assert.equal(browser.contexts().flatMap((c) => c.pages()).length, 1);
});

test("CLI acquisition failures refuse evidence and late CDP pages are closed before disconnect", async (t) => {
  const { writeFile } = await import("node:fs/promises");
  const { pathToFileURL, fileURLToPath } = await import("node:url");
  const { execFile } = await import("node:child_process");
  const { temporaryDirectory } = await import("../scripts/temp-directory.ts");
  const { chromium: cdp } = await import("playwright");
  const root = fileURLToPath(new URL("../", import.meta.url));
  const commit = await new Promise<string>((yes, no) =>
    execFile("git", ["rev-parse", "HEAD"], { cwd: root }, (error, out) => (error ? no(error) : yes(out.trim()))),
  );
  const server = await startWorkerFixture({ env: { APP_ENV: "production", GIT_SHA: commit } });
  t.after(() => server.close());
  const origin = server.origin;

  const browserFixture = await ownedCdpFixture();
  t.after(() => browserFixture.close());
  const endpoint = browserFixture.endpoint;
  const browser = browserFixture.browser;
  t.after(() => browser.close());
  const existing = browserFixture.page;
  const scratch = temporaryDirectory("attribution-acquisition-", t);
  const playwrightURL = import.meta.resolve("playwright");
  for (const mode of ["unreachable", "connect-rejection", "retired-context", "missing-context", "late-page"])
    await t.test(mode, async () => {
      const preload = `${scratch}/${mode}.mjs`;
      await writeFile(
        preload,
        `
   import {chromium} from ${JSON.stringify(playwrightURL)};
   const connect=chromium.connectOverCDP.bind(chromium);
   chromium.connectOverCDP=async(...args)=>{
    if(${JSON.stringify(mode)}==='connect-rejection')throw Error('Synthetic CDP rejection');
    const browser=await connect(...args);
    const context=browser.contexts()[0];
    const newPage=context.newPage.bind(context);
    if(${JSON.stringify(mode)}==='retired-context')context.newPage=async()=>{throw Error('Target page, context or browser has been closed');};
    if(${JSON.stringify(mode)}==='missing-context')browser.contexts=()=>[];
    if(${JSON.stringify(mode)}==='late-page')context.newPage=async()=>{const page=await newPage();await new Promise(r=>setTimeout(r,2000));return page;};
    return browser;
   };
  `,
      );
      const result = await new Promise<{ code: number | string; receipt: { status: string } | null; stderr: string }>(
        (resolve) =>
          execFile(
            process.execPath,
            [
              "--import",
              pathToFileURL(preload).href,
              "scripts/prove-activity-attribution-panel.ts",
              "--origin",
              origin,
              "--expected-commit",
              commit,
              "--cdp-url",
              mode === "unreachable" ? "http://127.0.0.1:1" : endpoint,
              "--timeout-ms",
              "1500",
            ],
            { cwd: root, timeout: 10000 },
            (error, stdout, stderr) =>
              resolve({
                code: error?.code || 0,
                receipt: stdout.trim() ? receiptSchema.parse(JSON.parse(stdout.trim())) : null,
                stderr,
              }),
          ),
      );
      assert.equal(result.code, 78, JSON.stringify(result));
      assert.equal(required(result.receipt).status, "insufficient_evidence");
      const fresh = await cdp.connectOverCDP(endpoint);
      try {
        assert.equal(fresh.contexts().flatMap((c) => c.pages()).length, 1, "only the pre-existing tab survives");
      } finally {
        await fresh.close();
      }
      assert.equal(existing.isClosed(), false);
      assert.equal(browser.isConnected(), true);
    });
});
