import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appAssetSnapshot } from "./fixture-app-assets.ts";
import { freezeClock } from "./fixture-clock.ts";
import { startWorkerFixture } from "./fixture-http.ts";
import { createQaDispatcher } from "./qa-fixture-dispatch.ts";
import { v2StatesFixtureRoutes } from "./v2-states-fixture.ts";

const repository = fileURLToPath(new URL("../", import.meta.url));

export async function createQaServer({ buildRoot }: { buildRoot?: string } = {}) {
  const assets = await appAssetSnapshot(buildRoot);
  const routes = await v2StatesFixtureRoutes();
  const seed: unknown = JSON.parse(await readFile(resolve(repository, "data/board-seed.json"), "utf8"));
  // A QA server outlives one test: a lifetime request cap fails whichever test runs last.
  return {
    dispatch: createQaDispatcher({ seed, assets }),
    start: ({ port = 0 }: { port?: number } = {}) =>
      startWorkerFixture({ assets, routes, qaSeed: seed, port, limits: { requests: Number.MAX_SAFE_INTEGER } }),
  };
}

if (import.meta.main) {
  if (process.env.QA_NOW) freezeClock(process.env.QA_NOW);
  const fixture = await createQaServer({ buildRoot: process.env.QA_BUILD_ROOT || resolve(repository, "dist/site") });
  const server = await fixture.start({ port: Number(process.env.PORT || 18997) });
  console.log(`Synthetic DoctorCRE QA server ${server.origin}`);
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => server.close().then(() => process.exit(0)));
}
