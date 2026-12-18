import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { providerRelease } from "./provider-release.ts";
import { uploadedVersionId } from "./provider-version.ts";
import { credentialFreeEnv } from "./release-environment.ts";

type Request = { command: string; args: string[] };
type Result = {
  status: number | null;
  stdout: string;
  stderr?: string;
  signal?: NodeJS.Signals | null;
  error?: Error | undefined;
};

try {
  const { command, args }: Request = JSON.parse(readFileSync(0, "utf8"));
  const result: Result =
    command === "uploaded-version"
      ? { status: 0, stdout: uploadedVersionId(args[0] ?? "") }
      : command === "provider"
        ? providerRelease()(args, { capture: true, allowFailure: true })
        : spawnSync(command, args, {
            cwd: new URL("../", import.meta.url),
            env: credentialFreeEnv(),
            encoding: "utf8",
            stdio: "pipe",
          });
  process.stdout.write(
    JSON.stringify({
      status: result.status,
      signal: result.signal,
      stdout: result.stdout || "",
      stderr: result.stderr || "",
      error: result.error ? "command could not start" : undefined,
    }),
  );
} catch (error) {
  const known = [
    "publication requires checkout-local locked Wrangler; run npm ci",
    "publication requires CLOUDFLARE_API_TOKEN",
    "publication requires CLOUDFLARE_ACCOUNT_ID",
    "Cloudflare returned no unique Worker Version ID",
  ];
  process.stdout.write(
    JSON.stringify({
      status: 1,
      error: error instanceof Error && known.includes(error.message) ? error.message : "command could not start",
    }),
  );
}
