import { readFile, writeFile } from 'node:fs/promises';
import { offlineTourShell } from './offline-tour-shell.mjs';
import { prepareCheckoutUiAssets } from './checkout-ui-assets.ts';
const root = new URL('../', import.meta.url);
await prepareCheckoutUiAssets();
const shell = await offlineTourShell(path => readFile(new URL(path, root)));
await writeFile(new URL('tours/day-shell.generated.js', root), `self.TOUR_DAY_SHELL = ${JSON.stringify(shell)};\n`);
