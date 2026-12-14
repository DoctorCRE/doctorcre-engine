import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import test from "node:test";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

test("temporary directory is removed at test completion while the process stays alive", async () => {
  let directory: string | undefined;
  await test("directory owner", (t) => {
    directory = temporaryDirectory("doctorcre-test-lifetime-", t);
    assert.equal(existsSync(required(directory)), true);
  });
  assert.equal(existsSync(required(directory)), false);
});

test("importing the browser harness without launching a browser creates no profile root", (t) => {
  const root = temporaryDirectory("doctorcre-unused-browser-", t);
  const harness = new URL("./browser-harness.mjs", import.meta.url).href;
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { readdirSync } from 'node:fs';
    await import(${JSON.stringify(harness)});
    console.log(JSON.stringify(readdirSync(${JSON.stringify(root)}).filter(name => name.startsWith('doctorcre-browser-'))));
  `,
    ],
    { encoding: "utf8", env: { ...process.env, TMPDIR: root, TEMP: root, TMP: root } },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(required(result.stdout.split("\n")[0])), []);
});
