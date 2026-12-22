import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { prepareCheckoutUiAssets } from "./checkout-ui-assets.ts";
import { appAssetSnapshot } from "./fixture-app-assets.ts";
import { retiredTourShell } from "./offline-tour-shell.ts";

const root = new URL("../", import.meta.url);
await prepareCheckoutUiAssets();
await writeFile(new URL("tours/day-shell.generated.js", root), retiredTourShell);
await appAssetSnapshot(undefined, fileURLToPath(root));
