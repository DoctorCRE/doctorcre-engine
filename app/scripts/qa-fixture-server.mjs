import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appAssetSnapshot } from './fixture-app-assets.mjs';
import { createQaDispatcher } from './qa-fixture-dispatch.mjs';
import { startWorkerFixture } from './fixture-http.mjs';
import { v2StatesFixtureRoutes } from './v2-states-fixture.ts';
import { freezeClock } from './fixture-clock.ts';

const repository = fileURLToPath(new URL('../', import.meta.url));

export async function createQaServer({buildRoot} = {}) {
  const assets = await appAssetSnapshot(buildRoot);
  const routes = await v2StatesFixtureRoutes();
  const seed = JSON.parse(await readFile(resolve(repository,'data/board-seed.json'),'utf8'));
  // A QA server outlives one test: a lifetime request cap fails whichever test runs last.
  return {dispatch:createQaDispatcher({seed,assets}),start:({port=0}={}) => startWorkerFixture({assets,routes,qaSeed:seed,port,limits:{requests:Number.MAX_SAFE_INTEGER}})};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.env.QA_NOW) freezeClock(process.env.QA_NOW);
  const fixture = await createQaServer({buildRoot:process.env.QA_BUILD_ROOT || resolve(repository,'dist/site')});
  const server = await fixture.start({port:Number(process.env.PORT || 18997)});
  console.log(`Synthetic DoctorCRE QA server ${server.origin}`);
  for (const signal of ['SIGTERM','SIGINT']) process.on(signal, () => server.close().then(() => process.exit(0)));
}
