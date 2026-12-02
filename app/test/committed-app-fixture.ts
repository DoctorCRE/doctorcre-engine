import { execFileSync } from "node:child_process";
import { join } from "node:path";

export function cloneCommittedApp(source: string, destination: string): string {
  const git = (argument: string) =>
    execFileSync("git", ["rev-parse", argument], { cwd: source, encoding: "utf8" }).trimEnd();
  execFileSync("git", ["clone", "--quiet", "--shared", "--no-hardlinks", git("--show-toplevel"), destination], {
    stdio: "pipe",
  });
  return join(destination, git("--show-prefix"));
}
