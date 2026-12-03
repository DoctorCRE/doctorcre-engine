import { fileURLToPath } from 'node:url';
import { realpath } from 'node:fs/promises';
import { homeReminder, homeReminderDashboard } from '../test/fixtures/home-reminder.ts';
import { businessDay } from '../js/business-date.js';
import { appAssetSnapshot } from './fixture-app-assets.mjs';
import { startWorkerFixture } from './fixture-http.mjs';

const repository = await realpath(fileURLToPath(new URL('../',import.meta.url)));
const selected = process.env.DOCTORCRE_FIXTURE_ROOT && await realpath(process.env.DOCTORCRE_FIXTURE_ROOT);
const assets = await appAssetSnapshot(selected && selected !== repository ? selected : undefined);
assets.set('/api/engine/home/today', { contentType: 'application/json', body: JSON.stringify({
  ok: true, schema_version: 'home-today.v1', today: businessDay(), viewer: 'joe',
  meetings: { state: 'empty', items: [] },
  reminders: { state: 'empty', late: [], upcoming: [] },
}) });
assets.set('/api/engine/home/inbox', { contentType: 'application/json', body: JSON.stringify({
  ...homeReminderDashboard, reminders: { count: 1, items: [{ ...homeReminder, due_on: null }] },
}) });
const server = await startWorkerFixture({routes:assets,demo:true,port:Number(process.env.PORT || 8787),
  env:{APP_ENV:'fixture',GIT_SHA:'0'.repeat(40),PARTNER_APP:{fetch:async () => new Response(null)},WORKSPACE_COMMAND_CENTER_READ_ENABLED:'true'}});
console.log(`DoctorCRE fixture server: ${server.origin}`);
for (const signal of ['SIGTERM','SIGINT']) process.on(signal,() => server.close().then(() => process.exit(0)));
