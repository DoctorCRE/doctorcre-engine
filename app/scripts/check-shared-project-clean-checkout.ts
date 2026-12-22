import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { temporaryDirectory } from "./temp-directory.ts";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const repository = process.argv[2] ?? pathToFileURL(root).href;
const branch = process.argv[3] ?? execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim();
const directory = temporaryDirectory("shared-project-clean-checkout-");
const app = resolve(directory, relative(root, resolve(".")));
try {
  execFileSync("git", ["clone", "--depth", "1", "--branch", branch, repository, directory], { stdio: "inherit" });
  execFileSync("npm", ["ci"], { cwd: app, stdio: "inherit" });
  assert.equal(existsSync(resolve(app, "out")), false, "Fresh clone must have no out directory");
  execFileSync("npm", ["run", "check:shared-lists"], {
    cwd: app,
    stdio: "inherit",
    timeout: 600_000,
  });
  console.log("Fresh shallow clone passed check:shared-lists without out/");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
