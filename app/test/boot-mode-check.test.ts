import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { resolveDealroomBoot } from "../src/ui/js/boot-mode.ts";

const bootMode: unknown = await import(import.meta.resolve("../src/ui/js/boot-mode.ts"));
// The boot mode declaration omits the deployment label helper.
const { deploymentIdentity } = bootMode as {
  deploymentIdentity: (mode: ReturnType<typeof resolveDealroomBoot>["mode"]) => {
    label: string;
    detail: string;
    mode: string;
  };
};

test("reviewed DoctorCRE hosts boot as live and identify the production surface", () => {
  for (const hostname of ["app.doctorcre.com", "doctorcre-app-staging.joe-bookout-carr-us.workers.dev"]) {
    const boot = resolveDealroomBoot({ hostname, search: "" });
    assert.equal(boot.mode, "live");
    assert.deepEqual(deploymentIdentity(boot.mode), {
      label: "LIVE · DoctorCRE",
      detail: "Connected to the live DoctorCRE Deal Room",
      mode: "live",
    });
  }
});

test("retired CARR hosts stay outside the live boot allowlist", () => {
  for (const hostname of ["dealroom.doctorcre.com", "carr-mcp-staging.joe-bookout-carr-us.workers.dev"]) {
    assert.equal(resolveDealroomBoot({ hostname, search: "" }).mode, "fixture");
  }
});

test("local and unknown hosts stay explicitly fixture-only", () => {
  for (const location of [
    { hostname: "localhost", search: "" },
    { hostname: "preview.example.test", search: "?mode=live" },
  ]) {
    const boot = resolveDealroomBoot(location);
    assert.equal(boot.mode, "fixture");
    assert.match(deploymentIdentity(boot.mode).label, /LOCAL FIXTURE/);
    assert.match(deploymentIdentity(boot.mode).detail, /not production records/);
  }
});

test("the shell does not call fixture connectivity live", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../src/ui/js/app.ts", import.meta.url), "utf8");
  assert.match(html, /id="deploymentBadge"/);
  assert.match(html, /Checking connection/);
  assert.doesNotMatch(app, /Fixture ready|Live sync/);
  assert.match(app, /deploymentIdentity/);
});
