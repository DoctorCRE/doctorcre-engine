import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { before } from "node:test";
import { promisify } from "node:util";
import { expect } from "@playwright/test";
import type { Browser } from "playwright";
import { chromium } from "playwright";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.mjs";
import { prove } from "../scripts/prove-lead-research-source-dates.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { ensureBrowserAssets } from "./browser-assets.ts";
import { commandError, errorCode } from "./proof-cli-result.ts";

before(ensureBrowserAssets);

const run = promisify(execFile);
test("fixture proof CLI passes and rejects invalid origin", async () => {
  const pass = await run(process.execPath, ["scripts/prove-lead-research-source-dates.mjs", "--fixture"]);
  assert.equal(JSON.parse(pass.stdout).ok, true);
  await assert.rejects(
    run(process.execPath, ["scripts/prove-lead-research-source-dates.mjs", "--fixture", "--origin", "file:///bad"]),
    (failure) => {
      const error = commandError(failure);
      return error.code === 1 && JSON.parse(error.stdout).status === "assertion_failure";
    },
  );
});
for (const mode of ["late launch", "stalled evaluation"])
  test(`${mode} returns 78 and closes every acquired browser`, { timeout: 15000 }, async (t) => {
    const ready = Promise.withResolvers<{ acquired: Browser; ownedPids: number[] }>(),
      release = Promise.withResolvers<void>(),
      closed = Promise.withResolvers<void>();
    const engine = {
      launch: async () => {
        const acquired = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS], headless: true });
        const close = acquired.close.bind(acquired);
        let closing: Promise<void> | undefined;
        acquired.close = () => (closing ??= close().then(() => closed.resolve()));
        t.after(() => acquired.close());
        const session = await acquired.newBrowserCDPSession();
        const { processInfo } = await session.send("SystemInfo.getProcessInfo");
        const ownedPids = processInfo.map((process) => process.id);
        await session.detach();
        if (mode === "late launch") {
          ready.resolve({ acquired, ownedPids });
          await release.promise;
        } else {
          const newPage = acquired.newPage.bind(acquired);
          acquired.newPage = async (options) => {
            const page = await newPage(options);
            page.evaluate = () => {
              ready.resolve({ acquired, ownedPids });
              return new Promise(() => {});
            };
            return page;
          };
        }
        return acquired;
      },
    };
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const expired = assert.rejects(prove({ fixture: true, timeoutMs: 10000, engine }), { exitCode: 78 });
    const { acquired, ownedPids } = await ready.promise;
    t.mock.timers.tick(10000);
    await expired;
    t.mock.timers.reset();
    release.resolve();
    await closed.promise;
    assert.equal(acquired.isConnected(), false, "browser connection closed");
    assert.ok(ownedPids.length > 0, "owned process IDs recorded through browser CDP");
    const survivors = () =>
      ownedPids.filter((pid) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch (error) {
          if (errorCode(error) === "ESRCH") return false;
          throw error;
        }
      });
    // Chromium's close waits for the main process. The OS can still be reaping its helpers.
    await expect.poll(survivors, { timeout: 1000, message: "zero owned browser process survivors" }).toEqual([]);
  });
test("bounded CLI reports insufficient_evidence exit 78", async () => {
  await assert.rejects(
    run(process.execPath, ["scripts/prove-lead-research-source-dates.mjs", "--fixture", "--timeout-ms", "1"]),
    (failure) => {
      const error = commandError(failure);
      return error.code === 78 && JSON.parse(error.stdout).status === "insufficient_evidence";
    },
  );
});

test("changed recorded observation fails fixture assertions", async (t) => {
  const root = temporaryDirectory("lead-dates-failure-", t);
  const recording = JSON.parse(
    await readFile(new URL("./fixtures/lead-research-source-dates/recordings.json", import.meta.url), "utf8"),
  );
  recording.detail.research.evidence[0].observed_at = "2020-01-01T12:00:00Z";
  const file = join(root, "recordings.json");
  await writeFile(file, JSON.stringify(recording));
  await assert.rejects(
    run(process.execPath, ["scripts/prove-lead-research-source-dates.mjs", "--fixture", "--recording", file]),
    (failure) => {
      const error = commandError(failure);
      return error.code === 1 && JSON.parse(error.stdout).status === "assertion_failure";
    },
  );
});
