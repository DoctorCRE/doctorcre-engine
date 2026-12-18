import assert from "node:assert/strict";
import type { ChildProcessByStdio } from "node:child_process";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Writable } from "node:stream";
import test from "node:test";
import { promisify } from "node:util";
import type { Browser, BrowserServer, LaunchOptions } from "playwright";
import { chromium } from "playwright";
import { expect } from "playwright/test";
import { buildArtifact } from "../scripts/artifact.ts";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.ts";
import { prove } from "../scripts/prove-email-source-disclosure-retention.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import { commandError, errorCode } from "./proof-cli-result.ts";
import { required } from "./test-values.ts";

const exec = promisify(execFile);

test("proof CLI working-tree pass and broken fixture", async (t) => {
  const outDir = temporaryDirectory("disclosure-proof-");
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root: process.cwd(), outDir });
  let server = await fixtureServer({ root: join(outDir, "site") });
  t.after(() => server.close());
  const args = [
    "scripts/prove-email-source-disclosure-retention.ts",
    "--origin",
    server.origin,
    "--timeout-ms",
    "30000",
    "--fixture",
  ];
  const passed = await exec(process.execPath, args, { timeout: 40000 });
  const receipt = JSON.parse(passed.stdout);
  assert.equal(receipt.status, "fixture_pass");
  assert.equal(receipt.deployed_asset_fixture.checks.length, 21);
  assert.equal(receipt.natural_authenticated_observation, "not_executed");
  const asset = join(outDir, "site/js/ui-email-followups.generated.js");
  const original = await readFile(asset);
  await writeFile(asset, 'export function mountEmailFollowups(){throw Error("Broken fixture behavior")}');
  await server.close();
  server = await fixtureServer({ root: join(outDir, "site") });
  args[2] = server.origin;
  await assert.rejects(exec(process.execPath, args, { timeout: 40000 }), (failure) => {
    const error = commandError(failure);
    assert.equal(error.code, 1);
    assert.equal(JSON.parse(error.stdout).status, "failed");
    return true;
  });
  await server.close();
  await writeFile(asset, original);
  server = await fixtureServer({ root: join(outDir, "site") });
  args[2] = server.origin;
  await assert.rejects(
    exec(
      process.execPath,
      args.map((value) => (value === "30000" ? "1" : value)),
      { timeout: 10000 },
    ),
    (failure) => {
      const error = commandError(failure);
      assert.equal(error.code, 78);
      assert.equal(JSON.parse(error.stdout).status, "insufficient_evidence");
      return true;
    },
  );
});

for (const mode of ["stalled evaluation", "late launch", "late launch with delayed process exit"])
  test(`proof deadline closes owned browser after ${mode}`, { timeout: 30000 }, async (t) => {
    const acquired: {
      browser?: Browser;
      server?: BrowserServer;
      descendant?: ChildProcessByStdio<Writable, null, null>;
    } = {};
    let evaluated = false;
    const ownedPids: number[] = [];
    const delivery = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    const deadline = new AbortController();
    t.mock.method(AbortSignal, "timeout", () => deadline.signal, { times: 1 });
    const expire = () => deadline.abort(new DOMException("Controlled proof deadline", "TimeoutError"));
    const engine = {
      async launch(options: LaunchOptions) {
        const server = await chromium.launchServer({ ...options, args: [...CHROMIUM_SAFETY_ARGS], timeout: 10000 });
        acquired.server = server;
        const owned = await chromium.connect(server.wsEndpoint());
        acquired.browser = owned;
        ownedPids.push(required(server.process().pid));
        if (mode === "late launch with delayed process exit") {
          const descendant = spawn(
            process.execPath,
            ["-e", "process.stdin.resume(); process.stdin.on('end', () => process.exit(0));"],
            { stdio: ["pipe", "ignore", "ignore"] },
          );
          acquired.descendant = descendant;
          ownedPids.push(required(descendant.pid));
        }
        const { stdout } = await exec("ps", ["-axo", "pid=,ppid="]);
        const processes = stdout
          .trim()
          .split("\n")
          .map((line) => line.trim().split(/\s+/).map(Number));
        for (let index = 0; index < ownedPids.length; index++) {
          ownedPids.push(
            ...processes.filter(([, parent]) => parent === ownedPids[index]).map(([pid]) => required(pid)),
          );
        }
        if (mode.startsWith("late launch")) {
          expire();
          await delivery.promise;
        }
        return {
          newPage: async () => ({
            route: async () => {},
            goto: async () => {},
            evaluate: () => {
              evaluated = true;
              expire();
              return new Promise(() => {});
            },
          }),
          close: async () => {
            await server.close();
            await owned.close();
            closed.resolve();
          },
        };
      },
    };
    try {
      await assert.rejects(
        prove({ origin: "http://127.0.0.1:1", fixture: true, timeoutMs: 10000, engine }),
        (error) => {
          if (!(error instanceof Error)) throw error;
          assert.equal(("exitCode" in error && error.exitCode) || (error.name === "TimeoutError" ? 78 : 1), 78);
          return true;
        },
      );
      delivery.resolve();
      await closed.promise;
      const { browser: owned, descendant } = acquired;
      if (descendant) {
        const exited = once(descendant, "exit");
        descendant.stdin.end();
        await exited;
      }
      const survivingPids = () =>
        ownedPids.filter((pid) => {
          try {
            process.kill(pid, 0);
            return true;
          } catch (error) {
            if (errorCode(error) === "ESRCH") return false;
            throw error;
          }
        });
      await expect.poll(survivingPids, { timeout: 15000 }).toEqual([]);
      if (mode === "stalled evaluation") assert.equal(evaluated, true);
      assert.ok(owned, "a real Chromium handle was acquired");
      assert.equal(owned.isConnected(), false);
      const server = required(acquired.server);
      assert.ok(
        server.process().exitCode !== null || server.process().signalCode !== null,
        "owned Chromium process exited",
      );
      assert.deepEqual(survivingPids(), [], "every recorded owned process exited before the cleanup bound");
      for (const pid of ownedPids) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
      t.diagnostic(`${mode}: exit 78; zero surviving owned browser processes (PID ${server.process().pid})`);
    } finally {
      delivery.resolve();
      acquired.descendant?.kill();
      await acquired.browser?.close();
      await acquired.server?.close();
    }
  });
