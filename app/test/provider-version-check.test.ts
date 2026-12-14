import assert from "node:assert/strict";
import test from "node:test";

import { uploadedVersionId } from "../scripts/provider-version.mjs";

test("staging promotion uses one exact provider version ID", () => {
  assert.equal(
    uploadedVersionId("Worker Version ID: B9122521-99A1-42F5-BCC5-6D78B4B89DD3\n"),
    "b9122521-99a1-42f5-bcc5-6d78b4b89dd3",
  );
  assert.throws(() => uploadedVersionId("upload complete"), /no unique Worker Version ID/);
  assert.throws(
    () =>
      uploadedVersionId(
        "Worker Version ID: 11111111-1111-4111-8111-111111111111\nWorker Version ID: 22222222-2222-4222-8222-222222222222",
      ),
    /no unique Worker Version ID/,
  );
});

type ProviderResult = { status: number; stdout: string; stderr: string };
type ProviderOptions = { capture: true; allowFailure: true };
type Provider = (args: string[], options: ProviderOptions) => ProviderResult;

type ProviderVersionModule = {
  promoteVersion(provider: Provider, args: string[], options: { wait(ms: number): Promise<void> }): Promise<void>;
};
function isProviderVersionModule(value: unknown): value is ProviderVersionModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "promoteVersion" in value &&
    typeof value.promoteVersion === "function"
  );
}
const providerVersion: unknown = await import(import.meta.resolve("../scripts/provider-version.mjs"));
if (!isProviderVersionModule(providerVersion))
  throw new Error("Missing expected exports from ../scripts/provider-version.mjs");
const { promoteVersion } = providerVersion;
function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

const notFound = { status: 1, stdout: "", stderr: "The requested Worker version could not be found [code: 100146]\n" };
const promoted = { status: 0, stdout: "Deployed\n", stderr: "" };

function recordingProvider(results: ProviderResult[]) {
  const calls: { args: string[]; options: ProviderOptions }[] = [];
  const waits: number[] = [];
  const provider: Provider = (args, options) => {
    calls.push({ args, options });
    return required(results[calls.length - 1]);
  };
  return {
    provider,
    calls,
    waits,
    wait: async (ms: number) => {
      waits.push(ms);
    },
  };
}

test("promotion retries the same version every 10 seconds while Cloudflare cannot find it yet", async () => {
  const fake = recordingProvider([notFound, notFound, promoted]);
  await promoteVersion(fake.provider, ["versions", "deploy", "v@100%"], { wait: fake.wait });
  assert.equal(fake.calls.length, 3);
  assert.ok(fake.calls.every((call) => call.args.join(" ") === "versions deploy v@100%"));
  assert.deepEqual(fake.waits, [10_000, 10_000]);
});

test("promotion stops after six tries of code 100146", async () => {
  const fake = recordingProvider(Array<ProviderResult>(7).fill(notFound));
  await assert.rejects(
    promoteVersion(fake.provider, ["versions", "deploy", "v@100%"], { wait: fake.wait }),
    /Wrangler failed \(1\)/,
  );
  assert.equal(fake.calls.length, 6);
  assert.equal(fake.waits.length, 5);
});

test("promotion stops at once on any other provider error", async () => {
  const fake = recordingProvider([{ status: 1, stdout: "", stderr: "Authentication error [code: 10000]\n" }, promoted]);
  await assert.rejects(
    promoteVersion(fake.provider, ["versions", "deploy", "v@100%"], { wait: fake.wait }),
    /Wrangler failed \(1\)/,
  );
  assert.equal(fake.calls.length, 1);
  assert.deepEqual(fake.waits, []);
});
