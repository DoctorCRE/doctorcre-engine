import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("Expected Worker config object");
  return value;
}
function bindings(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error("Expected Worker bindings");
  return value.map(record);
}
const config = record(JSON.parse(await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8")));
const environments = record(config.env);
const staging = record(environments.staging);
const workerEnvironments: [string, Record<string, unknown>][] = [
  ["production", config],
  ...Object.entries(environments).map(([name, value]): [string, Record<string, unknown>] => [name, record(value)]),
];

test("production binds the portal, inquiry and share hosts to their named services", () => {
  assert.equal(config.name, "doctorcre-app");
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.routes, [
    { pattern: "portal.doctorcre.com", custom_domain: true },
    { pattern: "client.doctorcre.com", custom_domain: true },
    { pattern: "go.doctorcre.com", custom_domain: true },
    { pattern: "share.doctorcre.com/*", zone_name: "doctorcre.com" },
  ]);
  assert.equal(record(config.vars).CLIENT_PORTAL_ORIGIN, "https://portal.doctorcre.com");
  assert.equal(record(config.vars).MARKETING_INQUIRY_ORIGIN, "https://go.doctorcre.com");
  assert.equal(record(config.vars).CLIENT_WEBSITE_ORIGIN, "https://share.doctorcre.com");
  assert.deepEqual(config.services, [
    { binding: "ENGINE", service: "doctorcre-engine" },
    { binding: "PARTNER_APP", service: "doctorcre-engine", entrypoint: "PartnerApp" },
    { binding: "CLIENT_PORTAL", service: "doctorcre-engine", entrypoint: "ClientPortal" },
    { binding: "MARKETING_INQUIRY", service: "doctorcre-engine", entrypoint: "MarketingInquiry" },
    { binding: "LEGACY_SHARE", service: "carr-share" },
  ]);
  assert.deepEqual(config.kv_namespaces, [{ binding: "ENGINE_ROUTING", id: "1b69f9569abb4f33b22356bd621349d4" }]);
  assert.equal(record(config.vars).APP_ENV, "production");
  assert.equal("PARTNER_SIGN_IN" in record(config.vars), false);
});

test("staging points only to staging services", () => {
  assert.equal(staging.name, "doctorcre-app-staging");
  assert.equal(staging.workers_dev, true);
  assert.deepEqual(staging.routes, [
    { pattern: "portal-staging.doctorcre.com", custom_domain: true },
    { pattern: "client-staging.doctorcre.com", custom_domain: true },
    { pattern: "go-staging.doctorcre.com", custom_domain: true },
  ]);
  assert.equal(record(staging.vars).CLIENT_PORTAL_ORIGIN, "https://portal-staging.doctorcre.com");
  assert.equal(record(staging.vars).MARKETING_INQUIRY_ORIGIN, "https://go-staging.doctorcre.com");
  assert.deepEqual(staging.services, [
    { binding: "ENGINE", service: "doctorcre-engine-staging" },
    { binding: "PARTNER_APP", service: "doctorcre-engine-staging", entrypoint: "PartnerApp" },
    { binding: "CLIENT_PORTAL", service: "doctorcre-engine-staging", entrypoint: "ClientPortal" },
    { binding: "MARKETING_INQUIRY", service: "doctorcre-engine-staging", entrypoint: "MarketingInquiry" },
    { binding: "LEGACY_SHARE", service: "carr-share-staging" },
  ]);
  assert.deepEqual(
    bindings(staging.kv_namespaces).map(({ binding }) => binding),
    ["ENGINE_ROUTING"],
  );
  assert.notEqual(
    required(bindings(staging.kv_namespaces)[0]).id,
    required(bindings(config.kv_namespaces)[0]).id,
    "staging read switches must not flip production",
  );
  assert.equal(record(staging.vars).APP_ENV, "staging");
  assert.equal("PARTNER_SIGN_IN" in record(staging.vars), false);
});

test("a CPU cap bounds every invocation in both environments", () => {
  // Workers Paid has no spend ceiling; without this each call may use the 30 s default.
  const cap = record(config.limits).cpu_ms;
  assert.ok(typeof cap === "number" && Number.isInteger(cap) && cap > 0 && cap < 30_000, `limits.cpu_ms=${cap}`);
  const stagingCap = (staging.limits == null ? undefined : record(staging.limits).cpu_ms) ?? cap;
  assert.ok(Number(stagingCap) > 0 && Number(stagingCap) <= cap, `staging limits.cpu_ms=${stagingCap}`);
});

test("every Worker environment samples logs below full volume", () => {
  for (const [name, environment] of workerEnvironments) {
    const rate = record(environment.observability).head_sampling_rate;
    assert.ok(
      typeof rate === "number" && rate >= 0 && rate < 1,
      `${name} requires an explicit head_sampling_rate in [0, 1)`,
    );
  }
  assert.equal(record(config.observability).head_sampling_rate, 0.1);
  assert.equal(record(staging.observability).head_sampling_rate, 0.01);
});

test("only the Access-gated staging Worker enables workers.dev and no environment enables previews", () => {
  for (const [name, environment] of workerEnvironments) {
    assert.equal("account_id" in environment, false, `${name} account comes from the environment`);
    assert.equal(environment.preview_urls, false, `${name} must explicitly disable preview_urls`);
    assert.equal(record(record(environment.observability).logs).invocation_logs, false);
    assert.equal(environment.workers_dev, name === "staging", `${name} workers_dev must match the staging exception`);
    if (name === "staging") {
      assert.equal(environment.name, "doctorcre-app-staging");
    }
  }
});
