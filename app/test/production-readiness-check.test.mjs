import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const config = JSON.parse(await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8"));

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
  assert.equal(config.vars.CLIENT_PORTAL_ORIGIN, "https://portal.doctorcre.com");
  assert.equal(config.vars.MARKETING_INQUIRY_ORIGIN, "https://go.doctorcre.com");
  assert.equal(config.vars.CLIENT_WEBSITE_ORIGIN, "https://share.doctorcre.com");
  assert.deepEqual(config.services, [
    { binding: "ENGINE", service: "doctorcre-engine" },
    { binding: "PARTNER_APP", service: "doctorcre-engine", entrypoint: "PartnerApp" },
    { binding: "CLIENT_PORTAL", service: "doctorcre-engine", entrypoint: "ClientPortal" },
    { binding: "MARKETING_INQUIRY", service: "doctorcre-engine", entrypoint: "MarketingInquiry" },
    { binding: "LEGACY_SHARE", service: "carr-share" },
  ]);
  assert.deepEqual(config.kv_namespaces, [{ binding: "ENGINE_ROUTING", id: "1b69f9569abb4f33b22356bd621349d4" }]);
  assert.equal(config.vars.APP_ENV, "production");
  assert.equal("PARTNER_SIGN_IN" in config.vars, false);
});

test("staging points only to staging services", () => {
  const staging = config.env.staging;
  assert.equal(staging.name, "doctorcre-app-staging");
  assert.equal(staging.workers_dev, true);
  assert.deepEqual(staging.routes, [
    { pattern: "portal-staging.doctorcre.com", custom_domain: true },
    { pattern: "client-staging.doctorcre.com", custom_domain: true },
    { pattern: "go-staging.doctorcre.com", custom_domain: true },
  ]);
  assert.equal(staging.vars.CLIENT_PORTAL_ORIGIN, "https://portal-staging.doctorcre.com");
  assert.equal(staging.vars.MARKETING_INQUIRY_ORIGIN, "https://go-staging.doctorcre.com");
  assert.deepEqual(staging.services, [
    { binding: "ENGINE", service: "doctorcre-engine-staging" },
    { binding: "PARTNER_APP", service: "doctorcre-engine-staging", entrypoint: "PartnerApp" },
    { binding: "CLIENT_PORTAL", service: "doctorcre-engine-staging", entrypoint: "ClientPortal" },
    { binding: "MARKETING_INQUIRY", service: "doctorcre-engine-staging", entrypoint: "MarketingInquiry" },
    { binding: "LEGACY_SHARE", service: "carr-share-staging" },
  ]);
  assert.deepEqual(staging.kv_namespaces.map(({ binding }) => binding), ["ENGINE_ROUTING"]);
  assert.notEqual(staging.kv_namespaces[0].id, config.kv_namespaces[0].id, "staging read switches must not flip production");
  assert.equal(staging.vars.APP_ENV, "staging");
  assert.equal("PARTNER_SIGN_IN" in staging.vars, false);
});

test("a CPU cap bounds every invocation in both environments", () => {
  // Workers Paid has no spend ceiling; without this each call may use the 30 s default.
  const cap = config.limits?.cpu_ms;
  assert.ok(Number.isInteger(cap) && cap > 0 && cap < 30_000, `limits.cpu_ms=${cap}`);
  const stagingCap = config.env.staging.limits?.cpu_ms ?? cap;
  assert.ok(stagingCap > 0 && stagingCap <= cap, `staging limits.cpu_ms=${stagingCap}`);
});

test("every Worker environment samples logs below full volume", () => {
  for (const [name, environment] of [['production', config], ...Object.entries(config.env)]) {
    const rate = environment.observability?.head_sampling_rate;
    assert.ok(typeof rate === 'number' && rate >= 0 && rate < 1,
      `${name} requires an explicit head_sampling_rate in [0, 1)`);
  }
  assert.equal(config.observability.head_sampling_rate, 0.1);
  assert.equal(config.env.staging.observability.head_sampling_rate, 0.01);
});

test("only the Access-gated staging Worker enables workers.dev and no environment enables previews", () => {
  for (const [name, environment] of [['production', config], ...Object.entries(config.env)]) {
    assert.equal("account_id" in environment, false, `${name} account comes from the environment`);
    assert.equal(environment.preview_urls, false, `${name} must explicitly disable preview_urls`);
    assert.equal(environment.observability.logs.invocation_logs, false);
    assert.equal(environment.workers_dev, name === 'staging', `${name} workers_dev must match the staging exception`);
    if (name === 'staging') {
      assert.equal(environment.name, 'doctorcre-app-staging');
    }
  }
});
